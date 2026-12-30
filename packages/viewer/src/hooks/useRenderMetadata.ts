import { useEffect, useMemo, useState } from "react";
import type { TrackInfo } from "../api/host";
import { useTileHost } from "../contexts";
import { RenderMetadata, metadataForRender, type MetadataResult } from "../modules/renderMetadata";

export function useRenderMetadata(
  tracks: ReadonlyMap<number, TrackInfo>,
  analysisRevision: number,
) {
  const host = useTileHost();
  const cache = useMemo(() => new RenderMetadata(), []);
  const [result, setResult] = useState<MetadataResult>();
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let numRetries = 0;
    const load = async () => {
      const values = await cache.read(host, tracks, analysisRevision);
      if (cancelled) return;
      setResult({ tracks, analysisRevision, metadata: values });
      let numExpectedChannels = 0;
      for (const track of tracks.values()) numExpectedChannels += track.numChannels;
      if (
        (values.size < numExpectedChannels ||
          [...values.values()].some((v) => !v.spectrogramWidth || !v.spectrogramHeight)) &&
        numRetries++ < 20
      )
        timer = setTimeout(() => void load(), 100);
    };
    void load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [tracks, analysisRevision, cache, host]);
  return useMemo(
    () => metadataForRender(result, tracks, analysisRevision),
    [result, tracks, analysisRevision],
  );
}
