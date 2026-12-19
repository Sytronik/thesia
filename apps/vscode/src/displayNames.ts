import { dirname, join, parse, sep } from "node:path";
import type { AudioTrack } from "@thesia/viewer/api/host";

export function withDisplayNames(tracks: AudioTrack[], uploads: ReadonlyMap<number, string>) {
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
