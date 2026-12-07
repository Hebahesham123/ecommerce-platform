"use client";

import { use, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { BlockEditor } from "@/components/email/block-editor";
import type { EmailTemplate } from "@/lib/email";
import { getTemplateAction, saveTemplateAction } from "../../actions";

/** Edit one template. Templates live on the server, so any device opens the same one. */
export default function EmailEditorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [template, setTemplate] = useState<EmailTemplate | null>(null);
  const [missing, setMissing] = useState(false);
  const [saved, setSaved] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getTemplateAction(id).then((r) => {
      if (r.ok && r.data) setTemplate(r.data);
      else {
        setMissing(true);
        if (!r.ok) setError(r.error);
      }
    });
  }, [id]);

  function onChange(next: EmailTemplate) {
    setTemplate(next);
    setSaved(false);
  }
  async function persist(t: EmailTemplate): Promise<boolean> {
    const r = await saveTemplateAction(t);
    if (!r.ok) {
      setError(r.error);
      return false;
    }
    setError(null);
    return true;
  }
  async function onSave() {
    if (!template) return;
    if (await persist(template)) setSaved(true);
  }
  async function onBack() {
    if (!saved && template && !(await persist(template))) return;
    router.push("/email?tab=templates");
  }

  if (missing) {
    return (
      <div className="flex flex-col items-center gap-3 py-24 text-center">
        <div className="text-lg font-semibold text-ink">Template not found</div>
        <p className="max-w-sm text-sm text-ink-soft">{error ? `Could not load it: ${error}` : "It may have been deleted."}</p>
        <button onClick={() => router.push("/email?tab=templates")} className="btn-outline">Back to templates</button>
      </div>
    );
  }
  if (!template) return <div className="py-24 text-center text-sm text-ink-soft">Loading…</div>;

  return (
    <>
      {error && <div className="mb-3 rounded-xl bg-rose-50 px-4 py-2 text-sm text-rose-700">Not saved: {error}</div>}
      <BlockEditor value={template} onChange={onChange} onSave={onSave} onBack={onBack} saved={saved} />
    </>
  );
}
