import {
  DEFAULT_GLOSSARY_CONFIG,
  GLOSSARY_STARTER_PRESETS,
  prepareGlossaryForText,
  sanitizeGlossaryConfig,
  upsertGlossaryEntry,
  type GlossaryConfig,
  type GlossaryEntry,
  type GlossaryEntryInput,
  type GlossaryTranslationPlan,
} from "./glossaryEngine";

export const GLOSSARY_STORAGE_KEY = "hibi:glossary:v1";

type GlossaryListener = () => void;

class LocalGlossaryStore {
  private config: GlossaryConfig = { ...DEFAULT_GLOSSARY_CONFIG, entries: [] };
  private hydrated = false;
  private storageListenerAttached = false;
  private listeners = new Set<GlossaryListener>();

  private hydrate(): void {
    if (typeof window === "undefined") {
      this.hydrated = true;
      return;
    }

    try {
      const raw = window.localStorage.getItem(GLOSSARY_STORAGE_KEY);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        this.config = sanitizeGlossaryConfig(parsed);
      } else {
        this.config = { version: 1, enabled: true, entries: [] };
      }
    } catch {
      this.config = { version: 1, enabled: true, entries: [] };
    }

    this.hydrated = true;

    if (!this.storageListenerAttached) {
      this.storageListenerAttached = true;
      window.addEventListener("storage", (ev) => {
        if (ev.key === GLOSSARY_STORAGE_KEY) {
          this.hydrated = false;
          this.hydrate();
          this.notify();
        }
      });
    }
  }

  private ensureHydrated(): void {
    if (!this.hydrated) this.hydrate();
  }

  private persist(): void {
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(GLOSSARY_STORAGE_KEY, JSON.stringify(this.config));
      } catch {
        // Ignore quota errors cleanly
      }
    }
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  subscribe(listener: GlossaryListener): () => void {
    this.ensureHydrated();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getConfig(): GlossaryConfig {
    this.ensureHydrated();
    return this.config;
  }

  getActiveCount(): number {
    this.ensureHydrated();
    if (!this.config.enabled) return 0;
    return this.config.entries.filter((e) => e.enabled).length;
  }

  setEnabled(enabled: boolean): GlossaryConfig {
    this.ensureHydrated();
    this.config = { ...this.config, enabled };
    this.persist();
    return this.config;
  }

  upsertEntry(input: GlossaryEntryInput): GlossaryConfig {
    this.ensureHydrated();
    const entries = upsertGlossaryEntry(this.config.entries, input);
    this.config = { ...this.config, entries };
    this.persist();
    return this.config;
  }

  toggleEntry(id: string, enabled: boolean): GlossaryConfig {
    this.ensureHydrated();
    this.config = {
      ...this.config,
      entries: this.config.entries.map((e) => (e.id === id ? { ...e, enabled } : e)),
    };
    this.persist();
    return this.config;
  }

  deleteEntry(id: string): GlossaryConfig {
    this.ensureHydrated();
    this.config = {
      ...this.config,
      entries: this.config.entries.filter((e) => e.id !== id),
    };
    this.persist();
    return this.config;
  }

  importEntries(entries: readonly GlossaryEntry[]): { addedOrUpdated: number; config: GlossaryConfig } {
    this.ensureHydrated();
    let next = [...this.config.entries];
    for (const entry of entries) {
      next = upsertGlossaryEntry(next, entry);
    }
    this.config = { ...this.config, entries: next };
    this.persist();
    return { addedOrUpdated: entries.length, config: this.config };
  }

  applyStarterPreset(presetId: string): { count: number; config: GlossaryConfig } {
    this.ensureHydrated();
    const preset = GLOSSARY_STARTER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return { count: 0, config: this.config };
    let next = [...this.config.entries];
    for (const item of preset.entries) {
      next = upsertGlossaryEntry(next, item);
    }
    this.config = { ...this.config, enabled: true, entries: next };
    this.persist();
    return { count: preset.entries.length, config: this.config };
  }

  clearAll(): GlossaryConfig {
    this.ensureHydrated();
    this.config = { ...this.config, entries: [] };
    this.persist();
    return this.config;
  }

  restoreConfig(
    incoming: unknown,
    strategy: "merge" | "replace"
  ): { importedCount: number; config: GlossaryConfig } {
    this.ensureHydrated();
    const sanitized = sanitizeGlossaryConfig(incoming);
    if (strategy === "replace") {
      this.config = {
        version: 1,
        enabled: sanitized.enabled,
        entries: sanitized.entries.map((entry) => ({ ...entry })),
      };
      this.persist();
      return { importedCount: this.config.entries.length, config: this.config };
    }

    let next = [...this.config.entries];
    for (const entry of sanitized.entries) {
      next = upsertGlossaryEntry(next, entry);
    }
    this.config = {
      version: 1,
      enabled: sanitized.enabled || this.config.enabled,
      entries: next,
    };
    this.persist();
    return { importedCount: sanitized.entries.length, config: this.config };
  }

  prepareForTranslation(params: {
    text: string;
    fromLang: number;
    toLang: number;
  }): GlossaryTranslationPlan {
    this.ensureHydrated();
    return prepareGlossaryForText(params.text, this.config, {
      fromLang: params.fromLang,
      toLang: params.toLang,
    });
  }
}

export type { GlossaryConfig, GlossaryEntry };
export const glossaryStore = new LocalGlossaryStore();
