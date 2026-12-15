/**
 * Tree-shakeable public facade for the modular Hibi AI engine.
 *
 * Protocol implementations live under `src/lib/ai/adapters/*` (openai, gemini,
 * anthropic, azure, deepl, ollamaCohere, webSearch, ocrMedia, customHttp) and
 * share the unified auth, retry, timeout, circuit-breaker, and streaming core
 * in `src/lib/ai/core.ts` and `src/lib/ai/streaming.ts`.
 *
 * Consumers that only need a single provider can import directly from
 * `@/lib/ai/adapters/<provider>` for optimal bundle tree-shaking.
 */
export * from "./ai/index";
