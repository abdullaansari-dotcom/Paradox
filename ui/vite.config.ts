import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The Python API (uvicorn) runs on :8000. In development Vite forwards these
// paths to it, so the browser talks to ONE address and no CORS is needed.
const API = process.env.SS_API ?? "http://127.0.0.1:8000";
const paths = ["/state", "/events", "/alerts", "/attack", "/attacks", "/command",
  "/breaker", "/link", "/sim", "/bench", "/health", "/gateway", "/cases", "/demo", "/caught", "/final", "/emergency", "/casefiles"];

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      ...Object.fromEntries(paths.map((p) => [p, { target: API, changeOrigin: true }])),
      "/live": { target: API.replace("http", "ws"), ws: true },
    },
  },
});
