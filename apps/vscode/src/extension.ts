import * as vscode from "vscode";
import { mkdtemp, open, rm, type FileHandle } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { basename, dirname, extname, join, parse, sep } from "node:path";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import type { UserSettings, AudioTrack, TimelinePosition } from "@thesia/viewer/api/host";
import {
  MAX_TILE_REQUESTS,
  VIEWER_ACTIONS,
  type ViewerAction,
  UPLOAD_CHUNK_BYTES,
  type HostMessage,
  type ImportError,
  type NapiOperation,
  type Request,
  type UserSettingsPatch,
  type WebviewMessage,
} from "@thesia/vscode-protocol";

function withDisplayNames(tracks: AudioTrack[], uploads: ReadonlyMap<number, string>) {
  const groups = new Map<string, AudioTrack[]>();
  for (const track of tracks) {
    const group = groups.get(track.name);
    if (group) group.push(track);
    else groups.set(track.name, [track]);
  }

  const labels = new Map<number, string>();
  for (const [name, group] of groups) {
    if (group.length < 2) continue;

    const directories = new Map(
      group
        .filter(({ id }) => !uploads.has(id))
        .map(({ id, source }) => {
          const directory = dirname(source);
          const root = parse(directory).root;
          const parts = directory.slice(root.length).split(sep).filter(Boolean);
          return [id, { directory, parts }] as const;
        }),
    );
    let uploadIndex = 0;
    for (const { id } of group) {
      const path = directories.get(id);
      if (!path) {
        labels.set(id, `${name} (${++uploadIndex})`);
        continue;
      }

      let displayName = join(path.directory, name);
      for (let depth = 1; depth <= path.parts.length; depth++) {
        const suffix = path.parts.slice(-depth).join(sep);
        const matches = [...directories.values()].filter(
          ({ parts }) => parts.slice(-depth).join(sep) === suffix,
        );
        if (matches.length === 1) {
          displayName = join(suffix, name);
          break;
        }
      }
      labels.set(id, displayName);
    }
  }
  return tracks.map((track) => ({ ...track, displayName: labels.get(track.id) }));
}

const napiOperationKinds = {
  add: "addTrack",
  remove: "removeTrack",
  reload: "reloadTrack",
  summary: "getTrackSummary",
  limiterGain: "getLimiterGain",
  analysisBounds: "getAnalysisBounds",
  metadata: "getMetadata",
  playbackChunk: "getPlaybackChunk",
  waveform: "getWaveform",
  spectrogram: "getSpectrogram",
} as const satisfies Record<Exclude<NapiOperation["kind"], "config">, string>;

function toNapiOperation(operation: NapiOperation, current: UserSettings) {
  if (operation.kind === "config") {
    return {
      kind: "setUserSettings" as const,
      specSetting: operation.specSetting,
      dBRange: operation.dBRange,
      commonNormalize:
        operation.commonNormalize !== current.commonNormalize
          ? operation.commonNormalize
          : undefined,
      commonGuardClipping:
        operation.commonGuardClipping !== current.commonGuardClipping
          ? operation.commonGuardClipping
          : undefined,
    };
  }
  return { ...operation, kind: napiOperationKinds[operation.kind] };
}

interface NapiSession {
  execute(operation: ReturnType<typeof toNapiOperation>): Promise<string | Buffer>;
  close(): void;
}

type Upload = {
  directory: string;
  path: string;
  name: string;
  size: number;
  received: number;
  file: FileHandle;
};

const settingsKey = "thesia.userSettings";

const defaultUserSettings: UserSettings = {
  specSetting: { winMillisec: 40, tOverlap: 4, fOverlap: 1, freqScale: "Mel" },
  dBRange: 100,
  blend: 0.5,
  commonNormalize: { type: "Off" },
  commonGuardClipping: "ReduceGlobalLevel",
};

function mergeUserSettings(current: UserSettings, patch: UserSettingsPatch): UserSettings {
  return {
    specSetting: { ...current.specSetting, ...patch.specSetting },
    dBRange: patch.dBRange ?? current.dBRange,
    blend: patch.blend ?? current.blend,
    commonNormalize: patch.commonNormalize ?? current.commonNormalize,
    commonGuardClipping: patch.commonGuardClipping ?? current.commonGuardClipping,
  };
}

function globalUserSettings(store: vscode.Memento) {
  const read = () => store.get<UserSettings>(settingsKey);
  let pending = Promise.resolve();

  return {
    read,
    update(patch: UserSettingsPatch) {
      const write = pending.then(() =>
        store.update(settingsKey, mergeUserSettings(read() ?? defaultUserSettings, patch)),
      );
      pending = write.catch(() => {});
      return write;
    },
  };
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

interface WorkspaceSession {
  uris: string[];
  position?: TimelinePosition;
}

const sessionKey = "thesia.session";

class ThesiaPanel implements vscode.Disposable {
  readonly #tracks = new Map<string, AudioTrack>();
  readonly #tempTracks = new Map<number, string>();
  readonly #uploads = new Map<string, Upload>();
  readonly #errors: ImportError[] = [];
  readonly #reloadErrors: Record<number, string> = {};
  readonly #startedAt = performance.now();
  #napi: NapiSession | undefined;
  #resolveReady!: (error: string | null) => void;
  readonly #ready = new Promise<string | null>((resolve) => {
    this.#resolveReady = resolve;
  });
  #client = "";
  #closed = false;
  #nextId = 0;
  #revision = 0;
  #opening = true;
  #position: TimelinePosition | undefined;
  #mutations = Promise.resolve();
  #audioMutations = this.#mutations;
  #pendingMutations = 0;
  readonly #activeTiles = new Set<Promise<unknown>>();
  #tileBytes = 0;
  #tileCount = 0;
  #tileLatency = 0;
  #firstRendered = false;
  #userSettings = defaultUserSettings;

  constructor(
    readonly panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    readonly output: vscode.OutputChannel,
    readonly settingsStore: ReturnType<typeof globalUserSettings>,
    readonly workspace: vscode.Memento,
    readonly key = sessionKey,
  ) {
    const webview = panel.webview;
    const root = vscode.Uri.joinPath(extensionUri, "dist", "webview");
    webview.options = { enableScripts: true, localResourceRoots: [root] };
    webview.onDidReceiveMessage((message: WebviewMessage) => {
      void this.#receive(message).catch((error) => output.appendLine(errorText(error)));
    });
    panel.onDidChangeViewState(() => {
      if (!panel.visible) {
        void this.#cancelUploads().catch((error) => output.appendLine(errorText(error)));
      } else {
        this.#publish();
      }
    });
    panel.onDidDispose(() => this.dispose());
    const html = readFileSync(vscode.Uri.joinPath(root, "index.html").fsPath, "utf8");
    webview.html = html
      .replace(
        "<!-- csp -->",
        `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${webview.cspSource} 'wasm-unsafe-eval'; connect-src ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource}; img-src ${webview.cspSource} data: blob:;">`,
      )
      .replaceAll(
        /(src|href)="\.\/([^"]+)"/g,
        (_, attribute: string, asset: string) =>
          `${attribute}="${webview.asWebviewUri(vscode.Uri.joinPath(root, asset))}"`,
      );
  }

  runAction(action: ViewerAction) {
    this.#post({ client: this.#client, action });
  }

  #post(message: HostMessage) {
    if (!this.#closed && this.#client === message.client) {
      void this.panel.webview.postMessage(message);
    }
  }

  async open(inputs: vscode.Uri[]) {
    const saved = this.workspace.get<WorkspaceSession>(this.key);
    this.#position = saved?.position;
    const restoring = new Set(saved?.uris);
    const uris = new Set(restoring);
    for (const uri of inputs) uris.add(uri.toString());
    try {
      await this.append([...uris], restoring);
    } finally {
      this.#opening = false;
      this.#publish();
    }
  }

  async #saveSession() {
    if (this.#closed) return;
    const files = new Map<number, string>();
    for (const [uri, track] of this.#tracks) {
      if (!this.#tempTracks.has(track.id)) files.set(track.id, uri);
    }
    // Track IDs are local to the N-API session. Persist display order as URIs.
    const uris: string[] = [];
    for (const id of this.#position?.trackOrder ?? []) {
      const uri = files.get(id);
      if (uri && files.delete(id)) uris.push(uri);
    }
    uris.push(...files.values());
    const position = this.#position && { ...this.#position };
    if (position) {
      delete position.trackOrder;
      delete position.selectedTrackIds;
      delete position.selectionAnchorId;
    }
    await this.workspace.update(this.key, uris.length ? { uris, position } : undefined);
  }

  #publish() {
    // Apply the initial zoom only once the full timeline duration is known.
    if (this.#opening) return;
    this.#post({
      client: this.#client,
      snapshot: {
        tracks: withDisplayNames([...this.#tracks.values()], this.#tempTracks),
        reloadErrors: { ...this.#reloadErrors },
        position: this.#position,
        userSettings: this.#userSettings,
        revision: this.#revision,
        busy: this.#pendingMutations > 0,
        isRemote: Boolean(vscode.env.remoteName),
      },
    });
  }

  #enqueue<Result>(work: () => Promise<Result>, affectsAudio = true) {
    this.#pendingMutations += 1;
    this.#publish();
    const task = this.#mutations
      .then(async () => {
        if (!this.#closed) return work();
      })
      .finally(() => {
        this.#pendingMutations -= 1;
        this.#publish();
      });
    this.#mutations = task.then(
      () => {},
      () => {},
    );
    // Spectrogram updates and playback both take a shared read lock on the tracks.
    if (affectsAudio) this.#audioMutations = this.#mutations;
    return task;
  }

  append(uris: (vscode.Uri | string)[], restoring?: ReadonlySet<string>) {
    return this.#enqueue(async () => {
      const addedIds: number[] = [];
      const initializationError = await this.#ready;
      for (const input of uris) {
        if (this.#closed) break;
        const source = input.toString();
        try {
          const uri = typeof input === "string" ? vscode.Uri.parse(input, true) : input;
          if (!["file", "vscode-remote"].includes(uri.scheme)) {
            throw new Error("Select an audio file accessible to the extension host.");
          }
          if (restoring?.has(source)) {
            // Reserve the saved row and its position even if the file is currently offline.
            this.#tracks.set(source, {
              id: this.#nextId++,
              name: basename(uri.fsPath),
              source: uri.fsPath,
              channels: 0,
              duration: 0,
              sampleRate: 0,
              audioRevision: 0,
            });
          }
          const existing = this.#tracks.get(source);
          if (existing) {
            await this.#reload(source, existing);
            continue;
          }
          if (initializationError) throw new Error(initializationError);
          const id = await this.#add(source, uri.fsPath, basename(uri.fsPath), uri.fsPath);
          if (id !== undefined) addedIds.push(id);
        } catch (error) {
          this.#report({ source, message: errorText(error) });
        }
      }
      if (addedIds.length) await this.#saveSession();
      return addedIds;
    });
  }

  #report(error: ImportError) {
    if (this.#closed) return;
    this.#errors.push(error);
    if (this.#errors.length > 100) this.#errors.shift();
    this.#post({ client: this.#client, errors: [...this.#errors] });
    this.output.appendLine(`${error.source}: ${error.message}`);
  }

  async #add(key: string, path: string, name: string, source: string, directory?: string) {
    if (this.#tracks.has(key)) return;
    const id = this.#nextId++;
    const track = (await this.#execute({ kind: "add", id, path })) as Pick<
      AudioTrack,
      "channels" | "duration" | "sampleRate"
    >;
    if (this.#closed) return;
    this.#tracks.set(key, { ...track, id, name, source, audioRevision: 0 });
    if (directory) this.#tempTracks.set(id, directory);
    this.#revision += 1;
    this.#publish();
    return id;
  }

  async #reload(key: string, track: AudioTrack) {
    const { id } = track;
    try {
      // A failed restore has no native track to reload. Reuse its ID on retry.
      const data = (await this.#execute(
        track.channels ? { kind: "reload", id } : { kind: "add", id, path: track.source },
      )) as Pick<AudioTrack, "channels" | "duration" | "sampleRate">;
      if (this.#closed) return;
      this.#tracks.set(key, { ...track, ...data, audioRevision: track.audioRevision + 1 });
      delete this.#reloadErrors[id];
      this.#revision += 1;
    } catch (error) {
      this.#reloadErrors[id] = errorText(error);
    }
  }

  async #execute(operation: NapiOperation) {
    if (!this.#napi) throw new Error("The thesia session is still starting.");
    const result = await this.#napi.execute(toNapiOperation(operation, this.#userSettings));
    if (typeof result === "string") return JSON.parse(result) as unknown;
    return Uint8Array.from(result).buffer;
  }

  async #receive({ client, requestId, request }: WebviewMessage) {
    if (this.#closed) return;
    try {
      if (request.kind === "ready") {
        if (!this.#napi) {
          // The addon is loaded by the workspace extension host, including on Remote SSH.
          const addon = createRequire(__filename)("./thesia.node") as {
            NapiSession: new (colormap: Buffer) => NapiSession;
          };
          this.#napi = new addon.NapiSession(Buffer.from(request.colormap));
          const saved = this.settingsStore.read();
          if (saved) {
            try {
              await this.#execute({ kind: "config", ...saved });
              this.#userSettings = saved;
            } catch (error) {
              this.#report({ source: "Saved settings", message: errorText(error) });
            }
          }
        }
        this.#resolveReady(null);
        this.#client = client;
        this.#publish();
        this.#post({ client, errors: [...this.#errors] });
      } else if (request.kind !== "viewerError" && this.#client !== client) {
        return;
      }
      const value = await this.#dispatch(request, client);
      this.#post({ client, requestId, value });
    } catch (error) {
      if (request.kind === "ready") {
        this.#client = client;
        this.#resolveReady(errorText(error));
      }
      this.#post({ client, requestId, error: errorText(error) });
    }
  }

  #hasChannel(id: number, channel = 0) {
    for (const track of this.#tracks.values()) {
      if (track.id === id) return channel < track.channels;
    }
    return false;
  }

  async #dispatch(request: Request, client: string) {
    switch (request.kind) {
      case "ready":
        return;
      case "position":
        this.#position = request.position;
        return this.#saveSession();
      case "viewerError":
        this.#resolveReady(request.message);
        return;
      case "pickFiles": {
        const selected = await vscode.window.showOpenDialog({
          canSelectMany: true,
          openLabel: "Open in Thesia",
        });
        if (selected) await this.append(selected);
        return;
      }
      case "importUris":
        return this.append(request.uris);
      case "confirmUpload": {
        const files = request.count === 1 ? "1 local file" : `${request.count} local files`;
        const choice = await vscode.window.showWarningMessage(
          `Upload ${files} to ${hostname()}?`,
          {
            modal: true,
            detail: `Thesia will store temporary copies under ${tmpdir()} on the remote host for analysis. Closing this tab removes the copies.`,
          },
          "Upload",
        );
        return (
          choice === "Upload" && !this.#closed && this.panel.visible && this.#client === client
        );
      }
      case "uploadStart": {
        if (
          this.#uploads.has(request.upload) ||
          !Number.isSafeInteger(request.size) ||
          request.size <= 0
        ) {
          throw new Error("Invalid audio upload.");
        }
        const directory = await mkdtemp(join(tmpdir(), "thesia-"));
        const path = join(directory, `audio${extname(basename(request.name))}`);
        try {
          const file = await open(path, "wx", 0o600);
          if (this.#closed || !this.panel.visible || this.#client !== client) {
            await file.close();
            throw new Error("The upload was cancelled.");
          }
          this.#uploads.set(request.upload, {
            directory,
            path,
            name: request.name,
            file,
            size: request.size,
            received: 0,
          });
        } catch (error) {
          await rm(directory, { recursive: true, force: true });
          throw error;
        }
        return;
      }
      case "uploadChunk": {
        const upload = this.#uploads.get(request.upload);
        if (!upload) throw new Error("Upload cancelled.");
        try {
          if (request.base64.length > Math.ceil(UPLOAD_CHUNK_BYTES / 3) * 4)
            throw new Error("Upload chunk is too large.");
          const chunk = Buffer.from(request.base64, "base64");
          if (chunk.length > UPLOAD_CHUNK_BYTES || upload.received + chunk.length > upload.size) {
            throw new Error("Invalid upload size.");
          }
          let offset = 0;
          while (offset < chunk.length) {
            const { bytesWritten } = await upload.file.write(chunk, offset, chunk.length - offset);
            if (!bytesWritten) throw new Error("The upload could not be written.");
            offset += bytesWritten;
          }
          upload.received += chunk.length;
        } catch (error) {
          await this.#cancelUpload(request.upload);
          throw error;
        }
        return;
      }
      case "uploadFinish": {
        const upload = this.#uploads.get(request.upload);
        if (!upload) throw new Error("Upload cancelled.");
        this.#uploads.delete(request.upload);
        let imported = false;
        try {
          await upload.file.close();
          if (upload.received !== upload.size) throw new Error("Upload is incomplete.");
          return await this.#enqueue(async () => {
            const id = await this.#add(
              `upload:${request.upload}`,
              upload.path,
              upload.name,
              `Uploaded from this computer · ${upload.name}`,
              upload.directory,
            );
            imported = id !== undefined;
            return id;
          });
        } finally {
          if (!imported) await rm(upload.directory, { recursive: true, force: true });
        }
      }
      case "uploadCancel":
        await this.#cancelUpload(request.upload);
        return;
      case "ignoreReloadError":
        if (!this.#hasChannel(request.id)) return;
        delete this.#reloadErrors[request.id];
        this.#publish();
        return;
      case "reload":
        await this.#enqueue(async () => {
          const entry = [...this.#tracks].find(([, track]) => track.id === request.id);
          if (entry) await this.#reload(...entry);
        });
        return;
      case "remove":
        await this.#enqueue(async () => {
          const entry = [...this.#tracks].find(([, track]) => track.id === request.id);
          if (!entry) return;
          if (entry[1].channels) await this.#execute(request);
          this.#tracks.delete(entry[0]);
          delete this.#reloadErrors[request.id];
          this.#revision += 1;
          const directory = this.#tempTracks.get(request.id);
          if (directory) {
            await rm(directory, { recursive: true, force: true });
            this.#tempTracks.delete(request.id);
          } else {
            await this.#saveSession();
          }
        });
        return;
      case "config": {
        const affectsAudio =
          request.commonNormalize !== undefined || request.commonGuardClipping !== undefined;
        await this.#enqueue(async () => {
          const config = mergeUserSettings(this.#userSettings, request);
          if (!Number.isFinite(config.blend) || config.blend < 0 || config.blend > 1) {
            throw new Error("Blend must be between 0 and 1.");
          }
          const normalization = config.commonNormalize;
          if (
            normalization.type !== "Off" &&
            (!Number.isFinite(normalization.target) || normalization.target > 0)
          ) {
            throw new Error("The normalization target must be finite and at most 0 dB.");
          }
          if (request.specSetting || request.dBRange !== undefined || affectsAudio) {
            await this.#execute({ kind: "config", ...config });
            if (affectsAudio) {
              for (const track of this.#tracks.values()) track.audioRevision++;
            }
            this.#revision += 1;
          }
          this.#userSettings = config;
          await this.settingsStore.update(request);
        }, affectsAudio);
        return;
      }
      case "analysisBounds":
      case "playbackChunk":
      case "limiterGain":
      case "summary":
      case "metadata":
        await (request.kind === "playbackChunk" ? this.#audioMutations : this.#mutations);
        if (this.#closed || !this.panel.visible || this.#client !== client) return null;
        // A read queued before a removal can resume after the track has gone.
        if (
          "id" in request &&
          !this.#hasChannel(request.id, "channel" in request ? request.channel : 0)
        )
          return null;
        return this.#execute(request);
      case "waveform":
      case "spectrogram": {
        while (this.#activeTiles.size >= MAX_TILE_REQUESTS) {
          await Promise.race([...this.#activeTiles].map((work) => work.catch(() => {})));
        }
        const start = performance.now();
        const work = this.#mutations.then(async () => {
          if (this.#closed || !this.panel.visible || this.#client !== client) return null;
          if (!this.#hasChannel(request.id, request.channel)) return null;
          const tile = await this.#execute(request);
          if (tile instanceof ArrayBuffer && this.panel.visible && this.#client === client) {
            this.#tileBytes += tile.byteLength;
            this.#tileCount += 1;
            this.#tileLatency += performance.now() - start;
            if (this.#tileCount % 32 === 0) this.#logMetrics();
          }
          return tile;
        });
        this.#activeTiles.add(work);
        try {
          return await work;
        } finally {
          this.#activeTiles.delete(work);
        }
      }
      case "tileTiming":
        this.output.appendLine(
          `Webview tile round trip: ${(request.milliseconds / request.count).toFixed(1)} ms mean across ${request.count} replies.`,
        );
        return;
      case "firstRender":
        if (!this.#firstRendered) {
          this.#firstRendered = true;
          this.output.appendLine(
            `First tile rendered at ${request.milliseconds.toFixed(1)} ms after webview startup (${(performance.now() - this.#startedAt).toFixed(1)} ms since tab opened).`,
          );
          this.#logMetrics();
        }
        return;
    }
  }

  async #cancelUpload(key: string) {
    const upload = this.#uploads.get(key);
    if (!upload) return;
    this.#uploads.delete(key);
    try {
      await upload.file.close();
    } finally {
      await rm(upload.directory, { recursive: true, force: true });
    }
  }

  async #cancelUploads() {
    await Promise.all([...this.#uploads.keys()].map((key) => this.#cancelUpload(key)));
  }

  #logMetrics() {
    const rssMiB = process.memoryUsage().rss / 1024 ** 2;
    this.output.appendLine(
      `Tiles: ${this.#tileCount}, binary bytes: ${this.#tileBytes}, mean host response: ${(this.#tileLatency / Math.max(1, this.#tileCount)).toFixed(1)} ms, extension host RSS: ${rssMiB.toFixed(1)} MiB.`,
    );
  }

  dispose() {
    if (this.#closed) return;
    this.#logMetrics();
    this.#closed = true;
    this.#resolveReady("Thesia session closed");
    this.#napi?.close();
    this.#napi = undefined;
    void Promise.all([
      this.#cancelUploads(),
      this.#mutations.then(() =>
        Promise.all(
          [...this.#tempTracks.values()].map((directory) =>
            rm(directory, { recursive: true, force: true }),
          ),
        ),
      ),
    ]).catch((error) => this.output.appendLine(errorText(error)));
    this.#tracks.clear();
  }
}

export async function activate(context: vscode.ExtensionContext) {
  const output = vscode.window.createOutputChannel("Thesia");
  let thesiaPanel: ThesiaPanel | undefined;
  const panels = new Set<ThesiaPanel>();
  const { globalState, workspaceState } = context;
  const legacy = workspaceState.get<UserSettings>(settingsKey);
  if (legacy) {
    if (!globalState.get(settingsKey)) await globalState.update(settingsKey, legacy);
    await workspaceState.update(settingsKey, undefined);
  }
  const settingsStore = globalUserSettings(globalState);
  function registerPanel(editor: ThesiaPanel) {
    panels.add(editor);
    editor.panel.onDidDispose(() => panels.delete(editor));
    return editor;
  }
  function openPanel(panel: vscode.WebviewPanel, uris: vscode.Uri[]) {
    const editor = registerPanel(
      new ThesiaPanel(panel, context.extensionUri, output, settingsStore, workspaceState),
    );
    thesiaPanel = editor;
    panel.onDidDispose(() => {
      if (thesiaPanel === editor) thesiaPanel = undefined;
    });
    return editor.open(uris);
  }
  context.subscriptions.push(
    output,
    ...VIEWER_ACTIONS.map((action) =>
      vscode.commands.registerCommand(`thesia.${action}`, () => {
        const active = [...panels].find((editor) => editor.panel.active);
        active?.runAction(action);
      }),
    ),
    vscode.window.registerWebviewPanelSerializer("thesia.panel", {
      async deserializeWebviewPanel(panel) {
        if (thesiaPanel) {
          panel.dispose();
          return;
        }
        // Finish wiring up the panel before waiting for the webview's ready message.
        void openPanel(panel, []).catch((error) => output.appendLine(errorText(error)));
      },
    }),
    vscode.window.registerCustomEditorProvider("thesia.panel", {
      openCustomDocument(uri) {
        return { uri, dispose() {} };
      },
      resolveCustomEditor(document, panel) {
        const editor = registerPanel(
          new ThesiaPanel(
            panel,
            context.extensionUri,
            output,
            settingsStore,
            workspaceState,
            `${sessionKey}:${document.uri}`,
          ),
        );
        // The webview must be shown before it can initialize the napi session.
        void editor.open([document.uri]).catch((error) => output.appendLine(errorText(error)));
      },
    } satisfies vscode.CustomReadonlyEditorProvider),
    vscode.commands.registerCommand(
      "thesia.open",
      async (uri?: vscode.Uri, selection?: vscode.Uri[]) => {
        const uris = selection?.length
          ? selection
          : uri
            ? [uri]
            : !thesiaPanel && workspaceState.get<WorkspaceSession>(sessionKey)?.uris.length
              ? []
              : await vscode.window.showOpenDialog({ canSelectMany: true });
        if (!uris) return;
        if (!thesiaPanel) {
          const panel = vscode.window.createWebviewPanel(
            "thesia.panel",
            "Thesia",
            vscode.ViewColumn.Active,
          );
          return openPanel(panel, uris);
        }
        thesiaPanel.panel.reveal();
        await thesiaPanel.append(uris);
      },
    ),
    { dispose: () => thesiaPanel?.panel.dispose() },
  );
}
