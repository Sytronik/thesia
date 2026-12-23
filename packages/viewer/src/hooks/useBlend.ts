import { useRef, useMemo, useState, useEffect } from "react";
import useEvent from "react-use-event-hook";
import { blendWriter } from "../api/settings";

export function useBlend(effective: number, save: (value: number) => Promise<unknown>) {
  const [draft, setDraft] = useState<number>();
  const generation = useRef(0);
  const commit = useEvent((value: number) => {
    const version = generation.current;
    void save(value).finally(() => {
      if (version === generation.current) setDraft(undefined);
    });
  });
  const writer = useMemo(() => blendWriter(commit), [commit]);
  useEffect(() => {
    const hide = () => {
      if (document.hidden) writer.flush();
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", writer.flush);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", writer.flush);
      writer.flush();
    };
  }, [writer]);
  return {
    blend: draft ?? effective,
    setBlend: (value: number) => {
      generation.current++;
      setDraft(value);
      writer.edit(value);
    },
    flushBlend: writer.flush,
  };
}
