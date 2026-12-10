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
        codeSplitting: {
          includeDependenciesRecursively: false,
          groups: [
            {
              name: "vendor-react",
              priority: 40,
              test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
            },
            {
              name: "vendor-zustand",
              priority: 30,
              test: /[\\/]node_modules[\\/]zustand[\\/]/,
            },
            {
              name: "vendor-ui",
              priority: 30,
              test: /[\\/]node_modules[\\/](radix-ui|@radix-ui)[\\/]/,
            },
            {
              name: "vendor-icons",
              priority: 25,
              test: /[\\/]node_modules[\\/]lucide-react[\\/]/,
            },
            {
              name: "vendor-motion",
              priority: 20,
              test: /[\\/]node_modules[\\/](motion|framer-motion|motion-dom|motion-utils)[\\/]/,
            },
            {
              name: "vendor-zip",
              priority: 22,
              test: /[\\/]node_modules[\\/]jszip[\\/]/,
            },
            {
              name: "vendor-pdf",
              priority: 20,
              test: /[\\/]node_modules[\\/](pdfjs-dist|pdf-lib|@pdf-lib|pako)[\\/]/,
            },
            {
              name: "vendor-ocr",
              priority: 20,
              test: /[\\/]node_modules[\\/]tesseract\.js[\\/]/,
            },
          ],
        },
      },
    },
  },
});
