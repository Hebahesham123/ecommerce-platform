"use client";

import { use, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { EmailEditor } from "@/components/email/email-editor";
import { useI18n } from "@/lib/i18n";
import type { EmailTemplate } from "@/lib/email";
import { getTemplateAction } from "../../actions";

/** Edit one template. Templates live on the server, so any device opens the same one. */
export default function EmailEditorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { lang } = useI18n();
  const ar = lang === "ar";
  const [template, setTemplate] = useState<EmailTemplate | null>(null);
  const [missing, setMissing] = useState(false);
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

  if (missing) {
    return (
      <div className="flex flex-col items-center gap-3 py-24 text-center">
        <div className="text-lg font-semibold text-ink">{ar ? "القالب مش موجود" : "Template not found"}</div>
        <p className="max-w-sm text-sm text-ink-soft">
          {error ? `${ar ? "ما اتحملش" : "Could not load it"}: ${error}` : ar ? "ممكن يكون اتمسح." : "It may have been deleted."}
        </p>
        <button onClick={() => router.push("/email?tab=templates")} className="btn-outline">{ar ? "الرجوع للقوالب" : "Back to templates"}</button>
      </div>
    );
  }
  if (!template) return <div className="py-24 text-center text-sm text-ink-soft">{ar ? "جاري التحميل…" : "Loading…"}</div>;

  return <EmailEditor initial={template} ar={ar} />;
}
