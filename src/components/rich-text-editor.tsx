"use client";

import { useEffect, useRef, useState } from "react";

/**
 * A small rich-text editor (headings, bold, italic, underline, lists, links)
 * with an HTML view, for long text such as the store's policies. The HTML it
 * produces is cleaned on the server when saved; this only edits it.
 */
export function RichTextEditor({
  value,
  onChange,
  ar,
  dir,
  label,
  minHeight = 220,
}: {
  value: string;
  onChange: (html: string) => void;
  /** The dashboard's language, for the toolbar's labels. */
  ar: boolean;
  /** The text's direction (the language it is written in). */
  dir: "rtl" | "ltr";
  label: string;
  minHeight?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [source, setSource] = useState(false);

  // A value set from outside (a template, a reload) replaces what is shown;
  // the editor's own typing already matches and is left alone.
  useEffect(() => {
    const el = ref.current;
    if (el && !source && el.innerHTML !== value) el.innerHTML = value;
  }, [value, source]);

  const emit = () => onChange(ref.current?.innerHTML ?? "");
  const run = (name: string, arg?: string) => {
    ref.current?.focus();
    document.execCommand(name, false, arg);
    emit();
  };
  const link = () => {
    const url = window.prompt(ar ? "الرابط (https:// أو mailto: أو tel:)" : "Link (https://, mailto: or tel:)", "https://");
    if (url && /^(https?:\/\/|mailto:|tel:|\/)/i.test(url.trim())) run("createLink", url.trim());
  };

  const B = ({ t, title, on }: { t: string; title: string; on: () => void }) => (
    <button
      type="button"
      className="h-7 min-w-7 rounded px-1.5 text-xs font-medium text-ink hover:bg-slate-100 disabled:opacity-40"
      title={title}
      aria-label={title}
      disabled={source}
      onMouseDown={(e) => e.preventDefault()}
      onClick={on}
    >
      {t}
    </button>
  );

  return (
    <div className="rounded-lg border border-line bg-surface">
      <div className="flex flex-wrap items-center gap-0.5 border-b border-line p-1" role="toolbar" aria-label={label}>
        <B t="¶" title={ar ? "فقرة" : "Paragraph"} on={() => run("formatBlock", "<p>")} />
        <B t="H2" title={ar ? "عنوان" : "Heading"} on={() => run("formatBlock", "<h2>")} />
        <B t="H3" title={ar ? "عنوان فرعي" : "Subheading"} on={() => run("formatBlock", "<h3>")} />
        <B t="B" title={ar ? "عريض" : "Bold"} on={() => run("bold")} />
        <B t="I" title={ar ? "مائل" : "Italic"} on={() => run("italic")} />
        <B t="U" title={ar ? "تسطير" : "Underline"} on={() => run("underline")} />
        <B t="•" title={ar ? "قائمة نقطية" : "Bulleted list"} on={() => run("insertUnorderedList")} />
        <B t="1." title={ar ? "قائمة مرقّمة" : "Numbered list"} on={() => run("insertOrderedList")} />
        <B t="🔗" title={ar ? "رابط" : "Link"} on={link} />
        <B t="⌫🔗" title={ar ? "إزالة الرابط" : "Remove link"} on={() => run("unlink")} />
        <button
          type="button"
          className={`ms-auto h-7 rounded px-2 text-xs ${source ? "bg-brand-50 text-brand-700" : "text-ink-muted hover:bg-slate-100"}`}
          onClick={() => setSource((s) => !s)}
          aria-pressed={source}
        >
          {"</>"} HTML
        </button>
      </div>
      {source ? (
        <textarea
          className="block w-full rounded-b-lg bg-surface p-3 font-mono text-xs"
          style={{ minHeight }}
          dir="ltr"
          aria-label={label}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <div
          ref={ref}
          role="textbox"
          aria-multiline="true"
          aria-label={label}
          contentEditable
          suppressContentEditableWarning
          dir={dir}
          className="rte-edit max-w-none overflow-auto p-3 text-sm leading-relaxed outline-none [&_a]:text-brand-700 [&_a]:underline [&_h2]:mt-3 [&_h2]:text-base [&_h2]:font-semibold [&_h3]:mt-2 [&_h3]:font-semibold [&_li]:ms-5 [&_mark]:rounded [&_mark]:bg-amber-200 [&_mark]:px-0.5 [&_mark]:text-amber-950 [&_mark]:ring-1 [&_mark]:ring-amber-400 [&_ol]:list-decimal [&_p]:my-1.5 [&_ul]:list-disc"
          style={{ minHeight }}
          onFocus={() => document.execCommand("defaultParagraphSeparator", false, "p")}
          onInput={emit}
          onBlur={emit}
        />
      )}
    </div>
  );
}
