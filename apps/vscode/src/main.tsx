import { createRoot } from "react-dom/client";
import { initWasm } from "@thesia/viewer/api/wasm-wrapper";
import { Webview } from "./webview";
import { client, nextRequestId, vscode } from "./webviewClient";

const root = createRoot(document.getElementById("root")!);
void Promise.all([initWasm(), document.fonts.load("10.5px Pretendard").catch(console.warn)])
  .then(() => root.render(<Webview />))
  .catch((error: unknown) => {
    vscode.postMessage({
      client,
      requestId: nextRequestId(),
      request: { kind: "viewerError", message: String(error) },
    });
    root.render(<p role="alert">Unable to initialize the Thesia viewer. {String(error)}</p>);
  });
