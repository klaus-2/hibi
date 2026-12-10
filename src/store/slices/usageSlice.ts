import type { StateCreator } from "zustand";
import type { HibiStoreState, UsageSlice } from "@/store/types";
import {
  createEmptyUsageLedger,
  hasAnyQuotaLimit,
  loadUsageLedgerFromStorage,
  normalizeQuotaConfig,
  recordUsageInLedger,
  saveUsageLedgerToStorage,
  type ProviderQuotaConfig,
  type UsageEventInput,
} from "@/lib/usage/usageTracker";
import { translateNow } from "@/lib/i18n/i18nEngine";

export const createUsageSlice: StateCreator<HibiStoreState, [], [], UsageSlice> = (set, get) => ({
  usageLedger: loadUsageLedgerFromStorage(),
  usageVersion: 1,
  servicesSubTab: "providers",

  setServicesSubTab: (tab) => set({ servicesSubTab: tab }),

  openUsagePanel: () =>
    set({
      activeTab: "settings",
      settingsPage: 2,
      servicesSubTab: "usage",
    }),

  languagesSubTab: "ui",

  setLanguagesSubTab: (tab) => set({ languagesSubTab: tab }),

  openGlossaryPanel: () =>
    set({
      activeTab: "settings",
      settingsPage: 3,
      languagesSubTab: "glossary",
    }),

  recordProviderUsage: (event: UsageEventInput) => {
    const current = get().usageLedger;
    const { nextLedger, triggeredAlerts } = recordUsageInLedger(current, event);
    saveUsageLedgerToStorage(nextLedger);
    set((state) => ({
      usageLedger: nextLedger,
      usageVersion: state.usageVersion + 1,
    }));

    const firstAlert = triggeredAlerts[0];
    if (firstAlert) {
      const isExceeded = firstAlert.severity === "exceeded";
      const title = isExceeded
        ? translateNow(
            "usage_panel.toast_exceeded_title",
            { provider: firstAlert.providerName },
            `Limite atingido: ${firstAlert.providerName}`
          )
        : translateNow(
            "usage_panel.toast_warning_title",
            { provider: firstAlert.providerName },
            `Cota próxima do limite: ${firstAlert.providerName}`
          );
      const detail = translateNow(
        "usage_panel.toast_quota_detail",
        {
          percent: firstAlert.percent,
          used: firstAlert.used.toLocaleString(),
          limit: firstAlert.limit.toLocaleString(),
        },
        `${firstAlert.percent}% (${firstAlert.used.toLocaleString()} / ${firstAlert.limit.toLocaleString()})`
      );
      get().showToast(title, detail, isExceeded ? "error" : "info");
    }
  },

  setProviderQuota: (providerKey: string, quotaInput: Partial<ProviderQuotaConfig>) => {
    const normalized = normalizeQuotaConfig(quotaInput);
    const current = get().usageLedger;
    const nextQuotas = { ...current.quotas };
    if (hasAnyQuotaLimit(normalized)) {
      nextQuotas[providerKey] = normalized;
    } else {
      delete nextQuotas[providerKey];
    }
    // Clear old alert notifications for this provider so updated limits re-evaluate cleanly
    const nextNotified: Record<string, string> = {};
    for (const [k, v] of Object.entries(current.notifiedAlerts)) {
      if (!k.startsWith(`${providerKey}:`)) {
        nextNotified[k] = v;
      }
    }
    const nextLedger = {
      ...current,
      quotas: nextQuotas,
      notifiedAlerts: nextNotified,
    };
    saveUsageLedgerToStorage(nextLedger);
    set((state) => ({
      usageLedger: nextLedger,
      usageVersion: state.usageVersion + 1,
    }));
  },

  clearProviderQuota: (providerKey: string) => {
    const current = get().usageLedger;
    const nextQuotas = { ...current.quotas };
    delete nextQuotas[providerKey];
    const nextLedger = {
      ...current,
      quotas: nextQuotas,
    };
    saveUsageLedgerToStorage(nextLedger);
    set((state) => ({
      usageLedger: nextLedger,
      usageVersion: state.usageVersion + 1,
    }));
  },

  resetProviderUsage: (providerKey?: string) => {
    const current = get().usageLedger;
    let nextLedger = current;
    if (!providerKey) {
      nextLedger = {
        ...createEmptyUsageLedger(),
        quotas: current.quotas,
      };
    } else {
      const nextRecords = { ...current.records };
      delete nextRecords[providerKey];
      const nextNotified: Record<string, string> = {};
      for (const [k, v] of Object.entries(current.notifiedAlerts)) {
        if (!k.startsWith(`${providerKey}:`)) nextNotified[k] = v;
      }
      nextLedger = {
        ...current,
        records: nextRecords,
        notifiedAlerts: nextNotified,
      };
    }
    saveUsageLedgerToStorage(nextLedger);
    set((state) => ({
      usageLedger: nextLedger,
      usageVersion: state.usageVersion + 1,
    }));
  },
});
