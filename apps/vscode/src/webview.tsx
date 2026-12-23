import { useBlend } from "@thesia/viewer/hooks/useBlend";
import type { UserSettingsPatch } from "@thesia/viewer/api/host";
import Control from "@thesia/viewer/prototypes/Control/Control";
import "pixi.js/unsafe-eval";
import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { createRoot } from "react-dom/client";
import {
  decodeBounds,
  decodeSummary,
  type ViewerHost,
  type TimelinePosition,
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
  type Responses,
  type WebviewMessage,
  type ViewerAction,
} from "@thesia/vscode-protocol";
import MainViewer, { type DropTarget } from "./MainViewer";
import { reconcileTracks, type ViewerSnapshot } from "./viewerTracks";
import "@thesia/viewer/styles/App.scss";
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

function send<R extends Request>(request: R): Promise<Responses[R["kind"]]> {
  const id = ++requestId;
  return new Promise((resolve, reject) => {
    pending.set(id, {
      resolve: (value) => resolve(value as Responses[R["kind"]]),
      reject,
      tileStarted:
        request.kind === "getWaveformTile" || request.kind === "getSpectrogramTile"
          ? performance.now()
          : undefined,
    });
    vscode.postMessage({ client, requestId: id, request });
  });
}

const readPlaybackChunk = (trackId: number, startFrame: number) =>
  send({ kind: "getPlaybackChunk", trackId, startFrame });

const host: ViewerHost<string, number[] | undefined> = {
  getLimiterGainEnvelope: async (trackId) => {
    const values = await send({ kind: "getLimiterGainEnvelope", trackId });
    return values ? Float32Array.from(values) : null;
  },
  maxConcurrentTiles: MAX_TILE_REQUESTS,
  addTracks: (uris) => send({ kind: "importUris", uris }),
  removeTracks: async (ids) => {
    for (const trackId of ids) await send({ kind: "removeTrack", trackId });
  },
  updateUserSettings: (config) => send({ kind: "updateUserSettings", ...config }),
  getAudioRenderMetadata: (channels) => send({ kind: "getAudioRenderMetadata", channels }),
  getWaveformTile: async (request) => {
    const tile = await send({ kind: "getWaveformTile", ...request });
    return tile && decodeWaveformTile(tile);
  },
  getSpectrogramTile: async (request) => {
    const tile = await send({ kind: "getSpectrogramTile", ...request });
    return tile && decodeSpectrogramTile(tile);
  },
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
    return await send({ kind: "uploadFinish", upload });
  } catch (error) {
    await send({ kind: "uploadCancel", upload });
    throw error;
  }
}

export function Webview() {
  const [controlRevision, resetControls] = useState(0);
  const [snapshot, setSnapshot] = useState<ViewerSnapshot>();
  const [hostErrors, setHostErrors] = useState<ImportError[]>([]);
  const [notice, setNotice] = useState("");
  const dropTargetRef = useRef<DropTarget | null>(null);
  const [uploadProgress, setUploadProgress] = useState<{
    name: string;
    done: number;
    total: number;
  }>();
  const [initialPosition, setInitialPosition] = useState(
    () => vscode.getState() ?? { startSec: 0, zoom: 1, scrollTop: 0 },
  );
  const currentUpload = useRef<AbortController | null>(null);
  const restored = useRef(false);
  const report = useCallback(
    (error: unknown) => setNotice(error instanceof Error ? error.message : String(error)),
    [],
  );

  const update = useCallback(
    async (patch: UserSettingsPatch) => {
      try {
        await host.updateUserSettings(patch);
      } catch (error) {
        report(error);
        resetControls((n) => n + 1);
      }
    },
    [report],
  );
  const { blend, setBlend, flushBlend } = useBlend(snapshot?.userSettings.blend ?? 0.5, (value) =>
    update({ blend: value }),
  );
  useEffect(() => {
    const readSummary = (trackId: number) =>
      send({ kind: "getTrackSummary", trackId })
        .then((value) => value && decodeSummary(value))
        .catch((error: unknown) => {
          report(error);
          return null;
        });
    const receive = (event: MessageEvent<HostMessage>) => {
      const message = event.data;
      if (message.client !== client) return;
      if ("snapshot" in message) {
        if (!restored.current) {
          restored.current = true;
          // A restored tab may still hold track IDs from the previous native session.
          const savedPosition = message.snapshot.position ?? vscode.getState();
          if (savedPosition) {
            setInitialPosition(savedPosition);
            vscode.setState(savedPosition);
          }
        }
        // A busy-state or blend update does not invalidate the track metadata.
        const next = message.snapshot;
        setSnapshot((current) => {
          if (current?.revision === next.revision)
            return {
              ...next,
              tracks: current.tracks,
              userSettings: { ...current.userSettings, blend: next.userSettings.blend },
            };
          const tracks = reconcileTracks(current?.tracks ?? [], next.tracks, readSummary);
          return { ...next, tracks };
        });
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

  const saveTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(saveTimer.current), []);
  const onPosition = useCallback(
    (patch: Partial<TimelinePosition>) => {
      const position = { ...(vscode.getState() ?? initialPosition), ...patch };
      vscode.setState(position);
      window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => {
        void send({ kind: "position", position }).catch(report);
      }, 100);
    },
    [initialPosition, report],
  );
  const getAnalysisBounds = useCallback(
    () =>
      send({ kind: "getAnalysisBounds" })
        .then((bounds) => bounds && decodeBounds(bounds))
        .catch((error: unknown) => {
          report(error);
          return null;
        }),
    [report],
  );
  const onFirstRender = useCallback(() => {
    void send({ kind: "firstRender", milliseconds: performance.now() - startedAt }).catch(report);
  }, [report]);

  const reloadTracks = (ids: number[]) => {
    for (const trackId of ids) void send({ kind: "reloadTrack", trackId }).catch(report);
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
    const target = dropTargetRef.current;
    let index = target?.dragOver(event.clientY) ?? 0;
    target?.dragLeave();
    setNotice("");
    const transfer = event.dataTransfer;
    const insert = (ids: number[]) => {
      if (!ids.length) return;
      target?.insert(ids, index);
      index += ids.length;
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
      // Confirm the whole drop before sending even the first filename to the host.
      if (snapshot?.isRemote) {
        const confirmed = await send({ kind: "confirmUpload", count: files.length });
        if (!confirmed) return;
      }
      for (const file of files) {
        if (controller.signal.aborted) break;
        setUploadProgress({ name: file.name, done: 0, total: file.size });
        try {
          const trackId = await uploadFile(file, controller.signal, (done) =>
            setUploadProgress({ name: file.name, done, total: file.size }),
          );
          if (trackId !== undefined) insert([trackId]);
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
    // The entire viewer accepts file drops.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <main
      id="App"
      className="App"
      onDragEnter={(event) => {
        if (acceptFileDrag(event)) dropTargetRef.current?.dragOver(event.clientY);
      }}
      onDragOver={(event) => {
        if (!acceptFileDrag(event)) return;
        event.dataTransfer.dropEffect = "copy";
        dropTargetRef.current?.dragOver(event.clientY);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          dropTargetRef.current?.dragLeave();
      }}
      onDrop={(event) => {
        void drop(event).catch(report);
      }}
    >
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
      {snapshot && (
        <TileHostContext.Provider value={host}>
          <MainViewer
            snapshot={{ ...snapshot, userSettings: { ...snapshot.userSettings, blend } }}
            initialPosition={initialPosition}
            dropTargetRef={dropTargetRef}
            onPosition={onPosition}
            onOpenFiles={() => void send({ kind: "pickFiles" }).catch(report)}
            onRemove={(ids) => void host.removeTracks(ids).catch(report)}
            onReload={reloadTracks}
            onIgnoreReloadError={(trackId) =>
              void send({ kind: "ignoreReloadError", trackId }).catch(report)
            }
            getAnalysisBounds={getAnalysisBounds}
            readPlaybackChunk={readPlaybackChunk}
            onPlaybackError={report}
            onFirstRender={onFirstRender}
          >
            <Control
              key={controlRevision}
              {...snapshot.userSettings}
              blend={blend}
              isLoading={snapshot.busy}
              setBlend={setBlend}
              flushBlend={flushBlend}
              setSpecSetting={(specSetting) => update({ specSetting })}
              setdBRange={(dBRange) => update({ dBRange })}
              setCommonNormalize={(commonNormalize) => update({ commonNormalize })}
              setCommonGuardClipping={(commonGuardClipping) => update({ commonGuardClipping })}
            />
          </MainViewer>
        </TileHostContext.Provider>
      )}
    </main>
  );
}

const root = createRoot(document.getElementById("root")!);
void Promise.all([initWasm(), document.fonts.load("10.5px Pretendard").catch(console.warn)])
  .then(() => root.render(<Webview />))
  .catch((error: unknown) => {
    vscode.postMessage({
      client,
      requestId: ++requestId,
      request: { kind: "viewerError", message: String(error) },
    });
    root.render(<p role="alert">Unable to initialize the Thesia viewer. {String(error)}</p>);
  });
