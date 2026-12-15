import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { createAiRouter } from "./server/routes/ai";
import { createHealthRouter } from "./server/routes/health";
import { createI18nRouter } from "./server/routes/i18n";
import { createOcrRouter } from "./server/routes/ocr";
import { createPluginsRouter } from "./server/routes/plugins";
import {
  createJsonErrorHandler,
  resolveServerPaths,
  type ServerRouteContext,
} from "./server/routes/shared";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface CreateApiAppOptions {
  rootDir?: string;
  serverStartedAt?: number;
}

/**
 * Builds the Express API application by composing all domain routers
 * (`health`, `ai`, `ocr`, `plugins`, `i18n`) without binding a TCP port or
 * mounting Vite middleware—ideal for isolated router integration tests.
 */
export function createApiApp(options?: CreateApiAppOptions): express.Express {
  const app = express();
  const ctx: ServerRouteContext = {
    paths: resolveServerPaths(options?.rootDir ?? __dirname),
    serverStartedAt: options?.serverStartedAt ?? Date.now(),
  };

  app.disable("x-powered-by");
  app.use(express.json({ limit: "28mb" }));

  app.use(createHealthRouter(ctx));
  app.use(createAiRouter(ctx));
  app.use(createOcrRouter(ctx));
  app.use(createPluginsRouter(ctx));
  app.use(createI18nRouter(ctx));

  app.use(createJsonErrorHandler());

  return app;
}

export async function createServer() {
  const isProd = process.env.NODE_ENV === "production";
  const port = Number(process.env.PORT || 3000);
  const paths = resolveServerPaths(__dirname);
  const app = createApiApp({ rootDir: __dirname });

  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(paths.distDir));
    app.get("/{*splat}", (_req, res) => {
      res.sendFile(path.join(paths.distDir, "index.html"));
    });
  }

  return app.listen(port, "0.0.0.0", () => {
    console.log(`Hibi BYOK full-stack server running at http://localhost:${port}`);
  });
}

const isDirectEntry =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectEntry) {
  createServer().catch((err) => {
    console.error("Failed to start Hibi server:", err);
    process.exit(1);
  });
}
