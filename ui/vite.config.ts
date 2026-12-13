import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// v5: the Python API (uvicorn) runs on :8001 and this site on :5174, so v4 (8000 / 5173)
// can run at the same time. In development Vite forwards these
// paths to it, so the browser talks to ONE address and no CORS is needed.
const API = process.env.SS_API ?? "http://127.0.0.1:8001";
const paths = ["/state", "/events", "/alerts", "/attack", "/attacks", "/command",
  "/breaker", "/link", "/sim", "/bench", "/health", "/gateway", "/cases", "/demo", "/caught", "/final", "/emergency", "/casefiles", "/keys"];

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5174,
    strictPort: true,
    proxy: {
      ...Object.fromEntries(paths.map((p) => [p, { target: API, changeOrigin: true }])),
      "/live": { target: API.replace("http", "ws"), ws: true },
    },
  },
});
