import { loadAxisFonts } from "@thesia/viewer/prototypes/constants/tracks";
import { desktopViewerHost } from "./api/viewer-host";
import "./assets/fonts/pretendard/pretendard.css";
import { TileHostContext } from "@thesia/viewer/contexts";
import ReactDOM from "react-dom/client";
import BackendAPI, { WasmAPI } from "./api";
import { COLORMAP_RGBA8 } from "@thesia/viewer/prototypes/constants/colors";
import App from "./App";
import { BackendConstantsProvider } from "./context-providers";

// Initialize WASM module
try {
  await Promise.all([WasmAPI.initWasm(), loadAxisFonts()]);
} catch (error) {
  console.error("Error occurred during WASM module initialization:", error);
}

const container = document.getElementById("root") as HTMLElement;
const root = ReactDOM.createRoot(container);

const { constants, userSettings } = await BackendAPI.init(COLORMAP_RGBA8);

root.render(
  <BackendConstantsProvider constants={constants}>
    <TileHostContext.Provider value={desktopViewerHost}>
      <App userSettings={userSettings} />
    </TileHostContext.Provider>
  </BackendConstantsProvider>,
);
