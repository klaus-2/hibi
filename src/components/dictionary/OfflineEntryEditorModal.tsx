import { useEffect, useState } from "react";
import { Save } from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import type {
  OfflineCsvDictionaryRecord,
  OfflineDictEntry,
} from "@/lib/offlineDict/offlineDictTypes";
import { ModalDialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/useI18n";

export function OfflineEntryEditorModal({
  open,
  dictionary,
  editingEntry,
  initialTerm,
  onClose,
}: {
  open: boolean;
  dictionary: OfflineCsvDictionaryRecord | null;
  editingEntry: OfflineDictEntry | null;
  initialTerm?: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const upsertOfflineDictionaryEntry = useHibiStore((s) => s.upsertOfflineDictionaryEntry);

  const [term, setTerm] = useState("");
  const [definition, setDefinition] = useState("");
  const [reading, setReading] = useState("");
  const [partOfSpeech, setPartOfSpeech] = useState("");
  const [example, setExample] = useState("");
  const [synonymsText, setSynonymsText] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (editingEntry) {
      setTerm(editingEntry.term);
      setDefinition(editingEntry.definition);
      setReading(editingEntry.reading ?? "");
      setPartOfSpeech(editingEntry.partOfSpeech ?? "");
      setExample(editingEntry.example ?? "");
      setSynonymsText(editingEntry.synonyms.join("; "));
      setTagsText(editingEntry.tags.join("; "));
    } else {
      setTerm(initialTerm ?? "");
      setDefinition("");
      setReading("");
      setPartOfSpeech("");
      setExample("");
      setSynonymsText("");
      setTagsText("");
    }
  }, [editingEntry, initialTerm, open]);

  if (!dictionary) return null;

  const canSave = !saving && term.trim().length > 0 && definition.trim().length > 0;

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      await upsertOfflineDictionaryEntry(
        dictionary.id,
        {
          term: term.trim(),
          definition: definition.trim(),
          reading: reading.trim() || undefined,
          partOfSpeech: partOfSpeech.trim() || undefined,
          example: example.trim() || undefined,
          synonyms: synonymsText
            .split(/[;|,]/)
            .map((s) => s.trim())
            .filter(Boolean),
          tags: tagsText
            .split(/[;|,]/)
            .map((t) => t.trim())
            .filter(Boolean),
          extras: editingEntry?.extras ?? [],
        },
        editingEntry?.rowIndex
      );
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !saving) onClose();
      }}
      title={
        editingEntry
          ? t("ui_dictionary.editar_verbete", { name: dictionary.name })
          : t("ui_dictionary.novo_verbete_offline", { name: dictionary.name })
      }
      className="w-[min(94vw,540px)]"
    >
      <div className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor="entry-term" className="text-[11px] font-medium text-[var(--hibi-text)]">
              {t("ui_dictionary.termo")} </label>
            <input
              id="entry-term"
              data-testid="entry-term-input"
              type="text"
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              placeholder={t("ui_dictionary.ex_resiliencia")}
              className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 py-1.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="entry-reading" className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
              {t("ui_dictionary.leitura_ipa_opcional")} </label>
            <input
              id="entry-reading"
              type="text"
              value={reading}
              onChange={(e) => setReading(e.target.value)}
              placeholder={t("ui_dictionary.ex_e_zi_li_e_sj")}
              className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 py-1.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
            />
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="entry-def" className="text-[11px] font-medium text-[var(--hibi-text)]">
            {t("csv_wizard.col_definition")} </label>
          <textarea
            id="entry-def"
            data-testid="entry-definition-input"
            value={definition}
            onChange={(e) => setDefinition(e.target.value)}
            rows={3}
            placeholder={t("ui_dictionary.descreva_o_significado_ou_traducao_do_term")}
            className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 py-2 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor="entry-pos" className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
              {t("csv_wizard.col_pos")} </label>
            <input
              id="entry-pos"
              type="text"
              value={partOfSpeech}
              onChange={(e) => setPartOfSpeech(e.target.value)}
              placeholder={t("ui_dictionary.substantivo_verbo_adjetivo")}
              className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 py-1.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="entry-syn" className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
              {t("ui_dictionary.sinonimos_separados_por")} </label>
            <input
              id="entry-syn"
              type="text"
              value={synonymsText}
              onChange={(e) => setSynonymsText(e.target.value)}
              placeholder={t("ui_dictionary.sinonimo_1_sinonimo_2")}
              className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 py-1.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
            />
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="entry-example" className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
            {t("csv_wizard.col_example")} </label>
          <input
            id="entry-example"
            type="text"
            value={example}
            onChange={(e) => setExample(e.target.value)}
            placeholder={t("ui_dictionary.frase_demonstrando_o_termo_em_contexto")}
            className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 py-1.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="entry-tags" className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
            {t("ui_dictionary.tags_area_separadas_por")} </label>
          <input
            id="entry-tags"
            type="text"
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            placeholder={t("ui_dictionary.engenharia_tecnologia")}
            className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 py-1.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
          />
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--hibi-border)] pt-3">
          <Button type="button" variant="secondary" size="sm" disabled={saving} onClick={onClose}>
            {t("common.cancel")} </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={!canSave}
            onClick={() => void handleSave()}
            data-testid="entry-save-btn"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{t("ui_dictionary.salvar_no_csv")}</span>
          </Button>
        </div>
      </div>
    </ModalDialog>
  );
}
