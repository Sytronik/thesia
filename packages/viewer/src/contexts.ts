import { createContext, useContext } from "react";
import type { TileHost } from "./api/host";

export const DevicePixelRatioContext = createContext(1);
export const TileHostContext = createContext<TileHost | null>(null);

export function useTileHost() {
  const host = useContext(TileHostContext);
  if (!host) throw new Error("Missing tile host");
  return host;
}
