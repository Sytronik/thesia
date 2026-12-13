import Control from "@thesia/viewer/prototypes/Control/Control";
import "pixi.js/unsafe-eval";
import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { createRoot } from "react-dom/client";
import type {
  AudioRenderMetadata,
  ViewerHost,
  TimelinePosition,
  TrackSummary,
} from "@thesia/viewer/api/host";
import { decodeSpectrogramTile, decodeWaveformTile } from "@thesia/viewer/api/tiles";
import { initWasm } from "@thesia/viewer/api/wasm-wrapper";
import { TileHostContext } from "@thesia/viewer/contexts";
import { COLORMAP_RGBA8 } from "@thesia/viewer/prototypes/constants/colors";
import {
  MAX_TILE_REQUESTS,
  UPLOAD_CHUNK_BYTES,
  type HostMessage,
  type ImportError,
  type Request,
  type Snapshot,
  type UserSettingsPatch,
  type WebviewMessage,
  type ViewerAction,
} from "@thesia/vscode-protocol";
import MainViewer from "./MainViewer";
import "./webview.scss";

declare function acquireVsCodeApi(): {
  postMessage(message: WebviewMessage): void;
  getState(): TimelinePosition | undefined;
  setState(state: TimelinePosition): void;
};

const vscode = acquireVsCodeApi();
const client = crypto.randomUUID();
const startedAt = performance.now();
let requestId = 0;
const pending = new Map<
  number,
  {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    tileStarted?: number;
  }
>();
let roundTrips = 0;
let roundTripMs = 0;

function send<T = void>(request: Request): Promise<T> {
  const id = ++requestId;
  return new Promise((resolve, reject) => {
    pending.set(id, {
      resolve: (value) => resolve(value as T),
      reject,
      tileStarted:
        request.kind === "waveform" || request.kind === "spectrogram"
          ? performance.now()
          : undefined,
    });
    vscode.postMessage({ client, requestId: id, request });
  });
}

const channelIds = (idChannel: string) => {
  const [, id, channel] = /^(\d+)_(\d+)$/.exec(idChannel) ?? [];
  return { id: Number(id), channel: Number(channel) };
};

const host: ViewerHost<string, number[] | undefined, UserSettingsPatch> = {
  getLimiterGainSeq: async (id) => {
    const values = await send<number[] | null>({ kind: "limiterGain", id });
    return values ? Float32Array.from(values) : null;
  },
  maxConcurrentTiles: MAX_TILE_REQUESTS,
  addTracks: (uris) => send({ kind: "importUris", uris }),
  removeTracks: async (ids) => {
    for (const id of ids) await send({ kind: "remove", id });
  },
  updateUserSettings: (config) => send({ kind: "config", ...config }),
  getAudioRenderMetadata: (idChannel) =>
    send<AudioRenderMetadata | null>({ kind: "metadata", ...channelIds(idChannel) }),
  getWaveformTile: async (idChannel, level, tileIndex) =>
    decodeWaveformTile(
      await send<ArrayBuffer>({ kind: "waveform", ...channelIds(idChannel), level, tileIndex }),
    ),
  getSpectrogramTile: async (idChannel, levelX, levelY, tileX, tileY) =>
    decodeSpectrogramTile(
      await send<ArrayBuffer>({
        kind: "spectrogram",
        ...channelIds(idChannel),
        levelX,
        levelY,
        tileX,
        tileY,
      }),
    ),
};

const codeUriListType = "application/vnd.code.uri-list";
const uriListType = "text/uri-list";
const resourceUrlsType = "resourceurls";
const fileDropTypes = new Set(["Files", resourceUrlsType, codeUriListType, uriListType]);

function explorerUris(transfer: DataTransfer, isRemote: boolean): string[] {
  const hasFiles = transfer.files.length > 0;
  const lines = transfer.getData(codeUriListType).split(/\r?\n/);
  if (!hasFiles) lines.push(...transfer.getData(uriListType).split(/\r?\n/));
  const resources = transfer.getData(resourceUrlsType);
  if (resources) {
    try {
      const parsed: unknown = JSON.parse(resources);
      if (Array.isArray(parsed))
        lines.push(...parsed.filter((entry): entry is string => typeof entry === "string"));
    } catch {
      // Other VS Code versions can omit or use a different representation for this type.
    }
  }
  // A file URI can point to the local machine even when the extension host is remote.
  const supportedUris = isRemote && hasFiles ? /^vscode-remote:/ : /^(file|vscode-remote):/;
  return [...new Set(lines.map((line) => line.trim()).filter((line) => supportedUris.test(line)))];
}

async function uploadFile(file: File, signal: AbortSignal, progress: (bytes: number) => void) {
  const upload = crypto.randomUUID();
  signal.throwIfAborted();
  await send({ kind: "uploadStart", upload, name: file.name, size: file.size });
  try {
    for (let offset = 0; offset < file.size; offset += UPLOAD_CHUNK_BYTES) {
      signal.throwIfAborted();
      const slice = file.slice(offset, offset + UPLOAD_CHUNK_BYTES);
      const bytes = new Uint8Array(await slice.arrayBuffer());
      let binary = "";
      for (let start = 0; start < bytes.length; start += 8192) {
        binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
      }
      signal.throwIfAborted();
      await send({ kind: "uploadChunk", upload, base64: btoa(binary) });
      progress(offset + bytes.length);
    }
    signal.throwIfAborted();
    return await send<number | undefined>({ kind: "uploadFinish", upload });
  } catch (error) {
    await send({ kind: "uploadCancel", upload });
    throw error;
  }
}

export function Webview() {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [hostErrors, setHostErrors] = useState<ImportError[]>([]);
  const [reloadErrors, setReloadErrors] = useState<Record<number, string>>({});
  const [notice, setNotice] = useState("");
  const [dragging, setDragging] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    name: string;
    done: number;
    total: number;
  }>();
  const [position, setPosition] = useState(
    () => vscode.getState() ?? { startSec: 0, zoom: 1, scrollTop: 0 },
  );
  const currentUpload = useRef<AbortController | null>(null);
  const restored = useRef(false);
  const report = useCallback(
    (error: unknown) => setNotice(error instanceof Error ? error.message : String(error)),
    [],
  );

  useEffect(() => {
    const receive = (event: MessageEvent<HostMessage>) => {
      const message = event.data;
      if (message.client !== client) return;
      if ("snapshot" in message) {
        if (!restored.current) {
          restored.current = true;
          const savedPosition = vscode.getState() ?? message.snapshot.position;
          if (savedPosition) setPosition(savedPosition);
        }
        setSnapshot(message.snapshot);
      } else if ("action" in message) {
        window.dispatchEvent(
          new CustomEvent<ViewerAction>("thesia:action", { detail: message.action }),
        );
      } else if ("errors" in message) setHostErrors(message.errors);
      else {
        const entry = pending.get(message.requestId);
        pending.delete(message.requestId);
        if ("error" in message) entry?.reject(new Error(message.error));
        else {
          if (entry?.tileStarted !== undefined) {
            roundTrips += 1;
            roundTripMs += performance.now() - entry.tileStarted;
            if (roundTrips % 16 === 0) {
              void send({ kind: "tileTiming", count: roundTrips, milliseconds: roundTripMs }).catch(
                report,
              );
            }
          }
          entry?.resolve(message.value);
        }
      }
    };
    window.addEventListener("message", receive);
    void send({ kind: "ready", colormap: Array.from(COLORMAP_RGBA8) }).catch(report);
    return () => window.removeEventListener("message", receive);
  }, [report]);

  useEffect(() => {
    if (!restored.current) return;
    const timer = window.setTimeout(() => {
      void send({ kind: "position", position }).catch(report);
    }, 100);
    return () => window.clearTimeout(timer);
  }, [position, report]);

  const onPosition = useCallback((next: TimelinePosition) => {
    setPosition(next);
    vscode.setState(next);
  }, []);
  const getAnalysisBounds = useCallback(
    () =>
      send<{ min: number | null; max: number | null } | null>({ kind: "analysisBounds" }).catch(
        (error: unknown) => {
          report(error);
          return null;
        },
      ),
    [report],
  );
  const onFirstRender = useCallback(() => {
    void send({ kind: "firstRender", milliseconds: performance.now() - startedAt }).catch(report);
  }, [report]);

  const dismissReloadError = (id: number) => {
    setReloadErrors((current) => {
      if (!(id in current)) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
  };

  const reloadTracks = (ids: number[]) => {
    for (const id of ids) {
      void send({ kind: "reload", id }).then(
        () => dismissReloadError(id),
        (error: unknown) =>
          setReloadErrors((current) => ({
            ...current,
            [id]: error instanceof Error ? error.message : String(error),
          })),
      );
    }
  };

  function acceptFileDrag(event: DragEvent<HTMLElement>) {
    if (!snapshot || !event.dataTransfer.types.some((type) => fileDropTypes.has(type))) {
      return false;
    }
    // Keep VS Code's webview wrapper from redirecting the drag to the editor area.
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  async function drop(event: DragEvent<HTMLElement>) {
    if (!acceptFileDrag(event)) return;
    setDragging(false);
    setNotice("");
    const transfer = event.dataTransfer;
    const target =
      event.target instanceof Element ? event.target.closest<HTMLElement>("[data-track-id]") : null;
    const anchor = target ? Number(target.dataset.trackId) : undefined;
    const insert = (ids: number[]) => {
      if (anchor === undefined || !ids.length) return;
      const latest = vscode.getState() ?? position;
      const previous = latest.trackOrder ?? [];
      const order = [
        ...new Set([...previous, ...(snapshot?.tracks.map((track) => track.id) ?? [])]),
      ];
      const index = order.indexOf(anchor);
      if (index < 0) return;
      order.splice(index, 0, ...ids);
      onPosition({ ...latest, trackOrder: order });
    };
    const uris = explorerUris(transfer, snapshot?.isRemote ?? false);
    if (uris.length) {
      insert((await host.addTracks(uris)) ?? []);
      return;
    }
    const files = Array.from(transfer.files);
    if (!files.length) {
      setNotice(
        "VS Code did not provide files for this drop. Select the files in Explorer and choose Open in Thesia.",
      );
      return;
    }
    if (currentUpload.current) {
      setNotice("An upload is already in progress.");
      return;
    }
    const controller = new AbortController();
    currentUpload.current = controller;
    const errors: string[] = [];
    try {
      for (const file of files) {
        if (controller.signal.aborted) break;
        setUploadProgress({ name: file.name, done: 0, total: file.size });
        try {
          const id = await uploadFile(file, controller.signal, (done) =>
            setUploadProgress({ name: file.name, done, total: file.size }),
          );
          if (id !== undefined) insert([id]);
        } catch (error) {
          if (!controller.signal.aborted)
            errors.push(`${file.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      setNotice(errors.join("\n"));
    } finally {
      currentUpload.current = null;
      setUploadProgress(undefined);
    }
  }

  return (
    // A drop target supplements the Open files button.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <main
      className={dragging ? "dragging" : undefined}
      onDragEnter={(event) => {
        if (acceptFileDrag(event)) setDragging(true);
      }}
      onDragOver={(event) => {
        if (!acceptFileDrag(event)) return;
        event.dataTransfer.dropEffect = "copy";
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(event) => {
        void drop(event).catch(report);
      }}
    >
      <header>
        <button onClick={() => void send({ kind: "pickFiles" }).catch(report)} disabled={!snapshot}>
          Open files
        </button>
      </header>
      {snapshot && (
        <p className="upload-destination">
          Files dropped from your computer are uploaded to {snapshot.uploadDestination}.
        </p>
      )}
      {uploadProgress && (
        <div className="upload">
          <span>
            {uploadProgress.done === uploadProgress.total ? "Analyzing" : "Uploading"}{" "}
            {uploadProgress.name}
          </span>
          <progress max={uploadProgress.total || 1} value={uploadProgress.done} />
          {uploadProgress.done < uploadProgress.total && (
            <button onClick={() => currentUpload.current?.abort()}>Cancel upload</button>
          )}
        </div>
      )}
      {(notice || hostErrors.length > 0) && (
        <details className="errors" open>
          <summary>Thesia messages</summary>
          {notice && <p>{notice}</p>}
          {hostErrors.map(({ source, message }, index) => (
            <p key={`${source}:${index}`}>
              {source} · {message}
            </p>
          ))}
        </details>
      )}
      {snapshot && snapshot.tracks.length === 0 && (
        <p className="empty">
          {snapshot.busy
            ? "Analyzing audio…"
            : "Drop audio files here or select them in Explorer and choose Open in Thesia."}
        </p>
      )}
      {snapshot && (
        <div className="viewer-layout">
          <Control
            {...snapshot.userSettings}
            isLoading={snapshot.busy}
            setSpecSetting={(specSetting) => host.updateUserSettings({ specSetting }).catch(report)}
            setBlend={(blend) => void host.updateUserSettings({ blend }).catch(report)}
            setdBRange={(dBRange) => void host.updateUserSettings({ dBRange }).catch(report)}
            setCommonNormalize={(commonNormalize) =>
              host.updateUserSettings({ commonNormalize }).catch(report)
            }
            setCommonGuardClipping={(commonGuardClipping) =>
              host.updateUserSettings({ commonGuardClipping }).catch(report)
            }
          />
          <TileHostContext.Provider value={host}>
            <MainViewer
              tracks={snapshot.tracks}
              userSettings={snapshot.userSettings}
              revision={snapshot.revision}
              busy={snapshot.busy}
              position={position}
              onPosition={onPosition}
              onRemove={(ids) => void host.removeTracks(ids).catch(report)}
              onReload={reloadTracks}
              reloadErrors={reloadErrors}
              onIgnoreReloadError={dismissReloadError}
              getAnalysisBounds={getAnalysisBounds}
              getSummary={(id) =>
                send<TrackSummary | null>({ kind: "summary", id }).catch((error: unknown) => {
                  report(error);
                  return null;
                })
              }
              onFirstRender={onFirstRender}
            />
          </TileHostContext.Provider>
        </div>
      )}
    </main>
  );
}

const root = createRoot(document.getElementById("root")!);
void initWasm()
  .then(() => root.render(<Webview />))
  .catch((error: unknown) => {
    vscode.postMessage({
      client,
      requestId: ++requestId,
      request: { kind: "viewerError", message: String(error) },
    });
    root.render(<p role="alert">Unable to initialize the Thesia viewer. {String(error)}</p>);
  });
