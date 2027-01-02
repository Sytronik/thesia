import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "./",
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5174,
    strictPort: true,
    origin: "http://127.0.0.1:5174",
    cors: { origin: /^vscode-webview:\/\/[a-z0-9-]+$/ },
  },
  build: {
    outDir: "dist/webview",
    assetsInlineLimit: 0,
  },
});
