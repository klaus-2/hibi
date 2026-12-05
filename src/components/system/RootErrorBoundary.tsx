import React from "react";
import { translateNow } from "@/lib/i18n/useI18n";
import { isChunkLoadError } from "@/lib/runtime/chunkError";

export { isChunkLoadError };

export interface RootErrorBoundaryProps {
  windowLabel: string;
  children: React.ReactNode;
}

interface RootErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  isChunkError: boolean;
  retrySeq: number;
}

export class RootErrorBoundary extends React.Component<
  RootErrorBoundaryProps,
  RootErrorBoundaryState
> {
  constructor(props: RootErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      isChunkError: false,
      retrySeq: 0,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<RootErrorBoundaryState> {
    return {
      hasError: true,
      error,
      isChunkError: isChunkLoadError(error),
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(
      "[Hibi ErrorBoundary]",
      {
        window: this.props.windowLabel,
        chunkError: isChunkLoadError(error),
        message: error.message,
        componentStack: info.componentStack,
      },
      error
    );
  }

  private handleRetry = (): void => {
    this.setState((prev) => ({
      hasError: false,
      error: null,
      isChunkError: false,
      retrySeq: prev.retrySeq + 1,
    }));
  };

  private handleReload = (): void => {
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return <React.Fragment key={this.state.retrySeq}>{this.props.children}</React.Fragment>;
    }

    const title = this.state.isChunkError
      ? translateNow("error_boundary.chunk_title", undefined, "Failed to load window module")
      : translateNow("error_boundary.title", undefined, "Something went wrong");

    const description = this.state.isChunkError
      ? translateNow(
          "error_boundary.chunk_description",
          undefined,
          "A lazy-loaded bundle could not be fetched. Retry loading or reload the window."
        )
      : translateNow(
          "error_boundary.description",
          undefined,
          "An unexpected rendering error interrupted this window. You can retry or reload safely."
        );

    const retryLabel = translateNow("error_boundary.retry", undefined, "Try again");
    const reloadLabel = translateNow("error_boundary.reload", undefined, "Reload window");
    const detailsLabel = translateNow("error_boundary.details", undefined, "Technical details");
    const errorMessage = this.state.error?.message || "Unknown error";

    return (
      <div
        role="alert"
        data-testid="root-error-boundary"
        className="hibi-shell flex min-h-screen w-full items-center justify-center bg-[var(--hibi-bg)] p-6 text-[var(--hibi-text)]"
      >
        <div className="w-full max-w-md rounded-2xl border border-[var(--hibi-border-strong)] bg-[var(--hibi-surface)] p-6 shadow-xl">
          <div className="space-y-2">
            <p className="font-mono text-[11px] uppercase tracking-wider text-rose-400">
              {this.props.windowLabel}
            </p>
            <h1 className="text-base font-semibold text-[var(--hibi-text)]">{title}</h1>
            <p className="text-xs leading-relaxed text-[var(--hibi-text-muted)]">{description}</p>
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={this.handleRetry}
              className="cursor-pointer rounded-lg bg-[var(--hibi-accent)] px-3.5 py-2 text-xs font-semibold text-white transition hover:opacity-90"
            >
              {retryLabel}
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="cursor-pointer rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-bg)] px-3.5 py-2 text-xs font-medium text-[var(--hibi-text)] transition hover:border-[var(--hibi-border-strong)]"
            >
              {reloadLabel}
            </button>
          </div>

          <details className="mt-4 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-bg)] px-3 py-2 text-xs text-[var(--hibi-text-muted)]">
            <summary className="cursor-pointer select-none font-medium text-[var(--hibi-text)]">
              {detailsLabel}
            </summary>
            <pre className="mt-2 max-h-36 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] text-rose-300">
              {errorMessage}
            </pre>
          </details>
        </div>
      </div>
    );
  }
}
