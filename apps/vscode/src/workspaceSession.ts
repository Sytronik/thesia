import type { AudioTrack, TimelinePosition } from "@thesia/viewer/api/host";

export interface WorkspaceSession {
  uris: string[];
  position?: TimelinePosition;
}

export interface WebviewState {
  sessionId: string;
  position: TimelinePosition;
}

// Track IDs survive a hidden tab's Webview being recreated, but not a new native session.
export function restorePosition(
  host: { sessionId: string; position?: TimelinePosition },
  local?: WebviewState,
): TimelinePosition {
  if (local?.sessionId === host.sessionId) return local.position;
  return host.position ?? { startSec: 0, zoom: 1, scrollTop: 0 };
}

export const sessionKey = "thesia.session";

export function restoreUris(saved: WorkspaceSession | undefined, inputs: readonly string[]) {
  return [...new Set([...(saved?.uris ?? []), ...inputs])];
}

export function serializeSession(
  tracks: ReadonlyMap<string, AudioTrack>,
  uploads: ReadonlyMap<number, string>,
  current?: TimelinePosition,
): WorkspaceSession | undefined {
  const files = new Map<number, string>();
  for (const [uri, track] of tracks) {
    if (!uploads.has(track.trackId)) files.set(track.trackId, uri);
  }
  // Track IDs are local to the N-API session. Persist display order as URIs.
  const uris: string[] = [];
  for (const trackId of current?.trackOrder ?? []) {
    const uri = files.get(trackId);
    if (uri && files.delete(trackId)) uris.push(uri);
  }
  uris.push(...files.values());
  const position = current && { ...current };
  if (position) {
    delete position.trackOrder;
    delete position.selectedTrackIds;
    delete position.selectionAnchorId;
  }
  return uris.length ? { uris, position } : undefined;
}

// Selection is session-local. A busy transition may re-emit the same order or
// selection without changing any durable position data.
export function positionChanged(before: TimelinePosition, after: TimelinePosition) {
  return Object.keys(after).some((key) => {
    if (key === "selectionAnchorId" || key === "selectedTrackIds") return false;
    const field = key as keyof TimelinePosition;
    const a = before[field],
      b = after[field];
    return Array.isArray(a) && Array.isArray(b)
      ? a.length !== b.length || a.some((value, idx) => value !== b[idx])
      : a !== b;
  });
}
