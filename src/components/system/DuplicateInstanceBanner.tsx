import { ArrowUpRight, Layers, X } from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { useI18n } from "@/lib/i18n/useI18n";
import { Button } from "@/components/ui/Button";

/**
 * Rendered only in browser runtime when a second tab detects an already-active primary Hibi tab
 * holding the Web Lock. Lets the user promote this tab to primary or dismiss the notice.
 */
export function DuplicateInstanceBanner() {
  const { t } = useI18n();
  const role = useHibiStore((s) => s.singleInstanceRole);
  const dismissed = useHibiStore((s) => s.secondaryBannerDismissed);
  const handoffAcked = useHibiStore((s) => s.secondaryHandoffAcked);
  const claimPrimaryInstance = useHibiStore((s) => s.claimPrimaryInstance);
  const dismissSecondaryBanner = useHibiStore((s) => s.dismissSecondaryBanner);

  if (role !== "secondary" || dismissed) {
    return null;
  }

  return (
    <div
      role="region"
      aria-label={t("windows.secondary_banner_aria")}
      data-testid="secondary-instance-banner"
      className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--hibi-border-strong)] bg-[var(--hibi-elevated)] px-4 py-2 text-xs text-[var(--hibi-text)]"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <Layers className="h-4 w-4 shrink-0 text-[var(--hibi-accent-text)]" aria-hidden="true" />
        <div className="min-w-0">
          <span className="font-semibold text-[var(--hibi-text)]">
            {t("windows.secondary_banner_title")}
          </span>{" "}
          <span className="text-[var(--hibi-text-muted)]">
            {handoffAcked
              ? t("windows.secondary_banner_forwarded")
              : t("windows.secondary_banner_active")}
          </span>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          onClick={() => void claimPrimaryInstance()}
          data-testid="claim-primary-btn"
        >
          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t("windows.secondary_claim_primary")}</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={dismissSecondaryBanner}
          aria-label={t("windows.secondary_continue_here")}
          data-testid="dismiss-secondary-btn"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t("windows.secondary_continue_here")}</span>
        </Button>
      </div>
    </div>
  );
}
