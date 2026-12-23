import type { AudioTrack, TimelinePosition } from "@thesia/viewer/api/host";

export interface WorkspaceSession {
  uris: string[];
  position?: TimelinePosition;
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
