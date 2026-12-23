import { settingsDiff } from "@thesia/viewer/api/settings";
import { RequestScheduler } from "./requestScheduler";
import * as vscode from "vscode";
import { rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { UploadManager } from "./uploads";
import { hostname, tmpdir } from "node:os";
import { basename } from "node:path";
import { execute, openSession } from "./addon";
import { performance } from "node:perf_hooks";
import type { AudioTrack, TimelinePosition } from "@thesia/viewer/api/host";
import {
  VIEWER_ACTIONS,
  type ViewerAction,
  type HostMessage,
  type ImportError,
  type NapiOperation,
  type TileOperation,
  type Request,
  type WebviewMessage,
} from "@thesia/vscode-protocol";
import { withDisplayNames } from "./displayNames";
import {
  defaultUserSettings,
  globalUserSettings,
  mergeUserSettings,
  migrateUserSettings,
  validateUserSettings,
} from "./userSettings";
import {
  restoreUris,
  serializeSession,
  sessionKey,
  type WorkspaceSession,
} from "./workspaceSession";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

class ThesiaPanel implements vscode.Disposable {
  readonly #tracks = new Map<string, AudioTrack>();
  readonly #tempTracks = new Map<number, string>();
  readonly #uploads = new UploadManager();
  readonly #errors: ImportError[] = [];
  readonly #reloadErrors: Record<number, string> = {};
  readonly #startedAt = performance.now();
  #napi: ReturnType<typeof openSession> | undefined;
  #resolveReady!: (error: string | null) => void;
  readonly #ready = new Promise<string | null>((resolve) => {
    this.#resolveReady = resolve;
  });
  #client = "";
  #closed = false;
  #nextId = 0;
  #revision = 0;
  #analysisRevision = 0;
  #opening = true;
  #position: TimelinePosition | undefined;
  readonly #scheduler = new RequestScheduler(
    () => this.#closed,
    () => this.#publish(),
  );
  #tileBytes = 0;
  #tileCount = 0;
  #tileLatency = 0;
  #firstRendered = false;
  #userSettings = defaultUserSettings;
  #persisted = defaultUserSettings;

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
        void this.#uploads.cancelAll().catch((error) => output.appendLine(errorText(error)));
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
    const uris = restoreUris(
      saved,
      inputs.map((uri) => uri.toString()),
    );
    try {
      await this.append(uris, new Set(saved?.uris));
    } finally {
      this.#opening = false;
      this.#publish();
    }
  }

  async #saveSession() {
    if (this.#closed) return;
    await this.workspace.update(
      this.key,
      serializeSession(this.#tracks, this.#tempTracks, this.#position),
    );
  }

  #publish() {
    // Apply the initial zoom only once the full timeline durationSec is known.
    if (this.#opening) return;
    this.#post({
      client: this.#client,
      snapshot: {
        tracks: withDisplayNames([...this.#tracks.values()], this.#tempTracks),
        reloadErrors: { ...this.#reloadErrors },
        position: this.#position,
        userSettings: this.#userSettings,
        revision: this.#revision,
        analysisRevision: this.#analysisRevision,
        busy: this.#scheduler.busy,
        isRemote: Boolean(vscode.env.remoteName),
      },
    });
  }

  append(uris: (vscode.Uri | string)[], restoring?: ReadonlySet<string>) {
    return this.#scheduler.enqueue(async () => {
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
              trackId: this.#nextId++,
              name: basename(uri.fsPath),
              source: uri.fsPath,
              channels: 0,
              durationSec: 0,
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
    const trackId = this.#nextId++;
    const {
      added: [track],
      analysisChanged,
    } = await this.#execute({ kind: "addTrack", trackId, path });
    if (this.#closed) return;
    if (analysisChanged) this.#analysisRevision++;
    this.#tracks.set(key, { ...track, name, source });
    if (directory) this.#tempTracks.set(trackId, directory);
    this.#revision += 1;
    this.#publish();
    return trackId;
  }

  async #reload(key: string, track: AudioTrack) {
    const { trackId } = track;
    try {
      // A failed restore has no native track to reload. Reuse its ID on retry.
      const data = await this.#execute(
        track.channels ? { kind: "reloadTrack", trackId } : { kind: "addTrack", trackId, path: track.source },
      );
      if (this.#closed) return;
      if (data.failedIds.length || data.invalidPaths.length) throw Error("Could not reload audio");
      delete this.#reloadErrors[trackId];
      const info = data.updated[0] ?? data.added[0];
      if (!info) return;
      if (data.analysisChanged) this.#analysisRevision++;
      this.#tracks.set(key, { ...track, ...info });
      this.#revision += 1;
    } catch (error) {
      this.#reloadErrors[trackId] = errorText(error);
    }
  }

  #execute<R extends NapiOperation>(operation: R) {
    return execute(this.#napi, operation);
  }

  async #receive({ client, requestId, request }: WebviewMessage) {
    if (this.#closed) return;
    try {
      if (request.kind === "ready") {
        if (!this.#napi) {
          this.#napi = openSession(request.colormap);
          const saved = this.settingsStore.read();
          if (saved) {
            try {
              const config = mergeUserSettings(defaultUserSettings, saved);
              validateUserSettings(config);
              this.#userSettings = await this.#applySettings(config);
              this.#persisted = this.#userSettings;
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

  #hasChannel(trackId: number, channel = 0) {
    for (const track of this.#tracks.values()) {
      if (track.trackId === trackId) return channel < track.channels;
    }
    return false;
  }

  async #reloadTrack(request: Extract<Request, { kind: "reloadTrack" }>) {
    await this.#scheduler.enqueue(async () => {
      const entry = [...this.#tracks].find(([, track]) => track.trackId === request.trackId);
      if (!entry) return;
      try {
        await this.#reload(...entry);
      } catch (error) {
        this.#reloadErrors[request.trackId] = errorText(error);
      }
    });
  }

  async #removeTrack(request: Extract<Request, { kind: "removeTrack" }>) {
    await this.#scheduler.enqueue(async () => {
      const entry = [...this.#tracks].find(([, track]) => track.trackId === request.trackId);
      if (!entry) return;
      if (entry[1].channels && (await this.#execute(request)).analysisChanged) this.#analysisRevision++;
      this.#tracks.delete(entry[0]);
      delete this.#reloadErrors[request.trackId];
      this.#revision += 1;
      const directory = this.#tempTracks.get(request.trackId);
      if (directory) {
        await rm(directory, { recursive: true, force: true });
        this.#tempTracks.delete(request.trackId);
      } else {
        await this.#saveSession();
      }
    });
  }

  async #applySettings(config: typeof defaultUserSettings) {
    const { blend, ...analysis } = settingsDiff(this.#userSettings, config);
    if (!Object.keys(analysis).length) return blend === undefined ? this.#userSettings : config;
    const effective = await this.#execute({ kind: "updateUserSettings", ...analysis });
    return { ...effective, blend: config.blend };
  }

  async #configure(request: Extract<Request, { kind: "updateUserSettings" }>) {
    const affectsAudio =
      request.commonNormalize !== undefined || request.commonGuardClipping !== undefined;
    return this.#scheduler.enqueue(async () => {
      const config = mergeUserSettings(this.#userSettings, request);
      validateUserSettings(config);
      const effective = await this.#applySettings(config);
      const diff = settingsDiff(this.#userSettings, effective);
      if (diff.commonNormalize || diff.commonGuardClipping) {
        for (const [key, track] of this.#tracks)
          this.#tracks.set(key, { ...track, audioRevision: track.audioRevision + 1 });
      }
      if (
        diff.commonNormalize ||
        diff.commonGuardClipping ||
        diff.dBRange !== undefined ||
        diff.specSetting
      ) {
        this.#analysisRevision++;
        this.#revision++;
      }
      this.#userSettings = effective;
      const dirty = settingsDiff(this.#persisted, effective);
      if (Object.keys(dirty).length) {
        await this.settingsStore.update(dirty);
        this.#persisted = effective;
      }
      return effective;
    }, affectsAudio);
  }

  async #read(
    request: Extract<
      Request,
      {
        kind:
          | "getAnalysisBounds"
          | "getPlaybackChunk"
          | "getLimiterGainEnvelope"
          | "getTrackSummary"
          | "getAudioRenderMetadata";
      }
    >,
    client: string,
  ) {
    await this.#scheduler.barrier(request.kind === "getPlaybackChunk");
    if (this.#closed || !this.panel.visible || this.#client !== client) return null;
    // A read queued before a removal can resume after the track has gone.
    if ("trackId" in request && !this.#hasChannel(request.trackId)) return null;
    return this.#execute(request);
  }

  async #tile(request: TileOperation, client: string) {
    return this.#scheduler.tile(async (start) => {
      if (this.#closed || !this.panel.visible || this.#client !== client) return null;
      if (!this.#hasChannel(request.trackId, request.channel)) return null;
      const tile = await this.#execute(request);
      if (tile instanceof ArrayBuffer && this.panel.visible && this.#client === client) {
        this.#tileBytes += tile.byteLength;
        this.#tileCount += 1;
        this.#tileLatency += performance.now() - start;
        if (this.#tileCount % 32 === 0) this.#logMetrics();
      }
      return tile;
    });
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
      case "uploadStart":
        return this.#uploads.start(
          request,
          () => !this.#closed && this.panel.visible && this.#client === client,
        );
      case "uploadChunk":
        return this.#uploads.chunk(request);
      case "uploadFinish":
        return this.#uploads.finish(request.upload, (upload) =>
          this.#scheduler.enqueue(() =>
            this.#add(
              `upload:${request.upload}`,
              upload.path,
              upload.name,
              `Uploaded from this computer · ${upload.name}`,
              upload.directory,
            ),
          ),
        );
      case "uploadCancel":
        await this.#uploads.cancel(request.upload);
        return;
      case "ignoreReloadError":
        if (!this.#hasChannel(request.trackId)) return;
        delete this.#reloadErrors[request.trackId];
        this.#publish();
        return;
      case "reloadTrack":
        return this.#reloadTrack(request);
      case "removeTrack":
        return this.#removeTrack(request);
      case "updateUserSettings":
        return this.#configure(request);
      case "getAnalysisBounds":
      case "getPlaybackChunk":
      case "getLimiterGainEnvelope":
      case "getTrackSummary":
      case "getAudioRenderMetadata":
        return this.#read(request, client);
      case "getWaveformTile":
      case "getSpectrogramTile":
        return this.#tile(request, client);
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
    request satisfies never;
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
      this.#uploads.cancelAll(),
      this.#scheduler
        .barrier()
        .then(() =>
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
  await migrateUserSettings(globalState, workspaceState);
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
