import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const brandRoot = path.resolve(__dirname, "..");

export default defineConfig({
  root: __dirname,
  plugins: [react()],
  resolve: {
    alias: {
      "@hibi-brand": path.resolve(brandRoot, "react/src"),
    },
  },
  server: {
    port: 4173,
    open: false,
    fs: {
      allow: [brandRoot],
    },
  },
  build: {
    outDir: path.resolve(brandRoot, ".dist-showcase"),
    emptyOutDir: true,
    assetsInlineLimit: 0,
  },
});
