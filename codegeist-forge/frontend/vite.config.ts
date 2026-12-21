import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig({
  plugins: [react()],
  // Forge Custom UI is served under a nested CDN path (including a per-session
  // _ctx_ segment). Root-absolute /assets/... URLs resolve to the CDN root and
  // fail with 422, so emit document-relative asset URLs instead.
  base: "./",
  root: path.resolve(__dirname, "src"),
  publicDir: path.resolve(__dirname, "public"),
  build: {
    outDir: path.resolve(__dirname, "dist"),
    emptyOutDir: true,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
});
