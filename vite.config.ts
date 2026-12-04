import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";

const tauriDevHost = process.env.TAURI_DEV_HOST;
const tauriPlatform = process.env.TAURI_ENV_PLATFORM;
const tauriDebug = Boolean(process.env.TAURI_ENV_DEBUG);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@brand": fileURLToPath(new URL("./brand-assets/react/src", import.meta.url)),
      "@plugin-docs": fileURLToPath(new URL("./docs/plugins", import.meta.url)),
    },
  },
  clearScreen: false,
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  server: {
    port: tauriPlatform ? 1420 : 3000,
    strictPort: Boolean(tauriPlatform),
    host: tauriDevHost || false,
    hmr: tauriDevHost
      ? {
          protocol: "ws",
          host: tauriDevHost,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    target:
      tauriPlatform === "windows"
        ? "chrome110"
        : tauriPlatform
          ? "safari15"
          : "chrome110",
    minify: !tauriDebug,
    sourcemap: tauriDebug,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("/react/") || id.includes("/react-dom/") || id.includes("/scheduler/")) {
            return "vendor-react";
          }
          if (id.includes("/zustand/")) return "vendor-zustand";
          if (id.includes("/remotion/") || id.includes("/@remotion/")) {
            return "vendor-remotion";
          }
          if (
            id.includes("/pdfjs-dist/") ||
            id.includes("/pdf-lib/") ||
            id.includes("/@pdf-lib/") ||
            id.includes("/jszip/")
          ) {
            return "vendor-pdf";
          }
          if (id.includes("/tesseract.js/")) return "vendor-ocr";
          if (id.includes("/motion/") || id.includes("/framer-motion/")) {
            return "vendor-motion";
          }
          if (
            id.includes("/radix-ui/") ||
            id.includes("/@radix-ui/") ||
            id.includes("/@base-ui/") ||
            id.includes("/@ark-ui/")
          ) {
            return "vendor-ui";
          }
          if (id.includes("/lucide-react/")) return "vendor-icons";
          return undefined;
        },
      },
    },
  },
});
