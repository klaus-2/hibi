import React from "react";
import { openExternalUrl } from "@/lib/tauri";
import {
  isSafeExternalHref,
  isSafeRelativeDocLink,
  parseChangelogMarkdown,
  type ChangelogInlineNode,
} from "@/lib/githubUpdater";
import { useI18n } from "@/lib/i18n/useI18n";

function renderInlines(
  nodes: ChangelogInlineNode[],
  keyPrefix: string,
  onInternalLinkClick?: (href: string) => void
): React.ReactNode {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case "bold":
        return (
          <strong key={key} className="font-semibold text-[var(--hibi-text)]">
            {node.text}
          </strong>
        );
      case "italic":
        return (
          <em key={key} className="italic text-[var(--hibi-text)]/90">
            {node.text}
          </em>
        );
      case "code":
        return (
          <code
            key={key}
            className="rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--hibi-accent-text)]"
          >
            {node.text}
          </code>
        );
      case "issue":
        return (
          <span
            key={key}
            className="inline-flex items-center rounded-md border border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--hibi-accent-text)]"
          >
            {node.ref}
          </span>
        );
      case "link": {
        const weightClass = node.bold ? "font-semibold" : "font-medium";
        if (onInternalLinkClick && isSafeRelativeDocLink(node.href)) {
          return (
            <button
              key={key}
              type="button"
              onClick={() => onInternalLinkClick(node.href)}
              className={`cursor-pointer ${weightClass} text-[var(--hibi-accent-text)] underline decoration-[var(--hibi-accent-pill-border)] underline-offset-2 transition-colors hover:opacity-85`}
            >
              {node.label}
            </button>
          );
        }
        if (!isSafeExternalHref(node.href)) {
          return <span key={key}>{node.label}</span>;
        }
        return (
          <button
            key={key}
            type="button"
            onClick={() => void openExternalUrl(node.href)}
            className={`cursor-pointer ${weightClass} text-[var(--hibi-accent-text)] underline decoration-[var(--hibi-accent-pill-border)] underline-offset-2 transition-colors hover:opacity-85`}
          >
            {node.label}
          </button>
        );
      }
      case "text":
      default:
        return <React.Fragment key={key}>{node.text}</React.Fragment>;
    }
  });
}

export function ChangelogRenderer({
  markdown,
  compact = false,
  onInternalLinkClick,
}: {
  markdown: string;
  compact?: boolean;
  onInternalLinkClick?: (href: string) => void;
}) {
  const { t } = useI18n();
  const blocks = parseChangelogMarkdown(
    markdown,
    onInternalLinkClick ? { allowRelativeDocLinks: true } : undefined
  );

  if (blocks.length === 0) {
    return (
      <p className="text-xs italic text-[var(--hibi-text-muted)]">
        {t("ui_updates.nenhuma_nota_de_lancamento_informada_para_")} </p>
    );
  }

  return (
    <div className={compact ? "space-y-2.5 text-xs" : "space-y-3.5 text-[12.5px]"}>
      {blocks.map((block, idx) => {
        const key = `blk-${idx}`;
        switch (block.type) {
          case "heading": {
            if (block.level === 1) {
              return (
                <h3
                  key={key}
                  className="text-sm font-semibold tracking-tight text-[var(--hibi-text)]"
                >
                  {renderInlines(block.inlines, key, onInternalLinkClick)}
                </h3>
              );
            }
            if (block.level === 2) {
              return (
                <h4
                  key={key}
                  className="flex items-center gap-2 pt-1 text-xs font-semibold uppercase tracking-wider text-[var(--hibi-accent-text)]"
                >
                  <span className="h-3.5 w-1 shrink-0 rounded-full bg-[var(--hibi-accent)]" />
                  <span>{renderInlines(block.inlines, key, onInternalLinkClick)}</span>
                </h4>
              );
            }
            return (
              <h5 key={key} className="pt-0.5 text-xs font-semibold text-[var(--hibi-text)]">
                {renderInlines(block.inlines, key, onInternalLinkClick)}
              </h5>
            );
          }

          case "list":
            if (block.ordered) {
              return (
                <ol
                  key={key}
                  className="list-decimal space-y-1.5 pl-5 leading-relaxed text-[var(--hibi-text-muted)]"
                >
                  {block.items.map((item, itemIdx) => (
                    <li key={`${key}-li-${itemIdx}`}>
                      {renderInlines(item, `${key}-li-${itemIdx}`, onInternalLinkClick)}
                    </li>
                  ))}
                </ol>
              );
            }
            return (
              <ul
                key={key}
                className="space-y-1.5 pl-1 leading-relaxed text-[var(--hibi-text-muted)]"
              >
                {block.items.map((item, itemIdx) => (
                  <li key={`${key}-li-${itemIdx}`} className="flex items-start gap-2">
                    <span
                      aria-hidden="true"
                      className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--hibi-accent)]/75"
                    />
                    <span className="min-w-0 flex-1">
                      {renderInlines(item, `${key}-li-${itemIdx}`, onInternalLinkClick)}
                    </span>
                  </li>
                ))}
              </ul>
            );

          case "blockquote":
            return (
              <blockquote
                key={key}
                className="rounded-r-lg border-l-2 border-[var(--hibi-accent)] bg-[var(--hibi-input-bg)] px-3 py-2 text-xs leading-relaxed text-[var(--hibi-text-muted)]"
              >
                {renderInlines(block.inlines, key, onInternalLinkClick)}
              </blockquote>
            );

          case "codeblock":
            return (
              <pre
                key={key}
                className="hibi-scroll overflow-x-auto rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-3 font-mono text-[11px] leading-relaxed text-[var(--hibi-text)]"
              >
                <code>{block.code}</code>
              </pre>
            );

          case "divider":
            return <hr key={key} className="border-[var(--hibi-border)]" />;

          case "paragraph":
          default:
            return (
              <p key={key} className="leading-relaxed text-[var(--hibi-text-muted)]">
                {renderInlines(block.inlines, key, onInternalLinkClick)}
              </p>
            );
        }
      })}
    </div>
  );
}
