"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/lib/i18n";
import { PageHeader } from "@/components/page-header";
import { Card, Badge } from "@/components/ui";
import { IcFile, IcTrash, IcEye, IcAlert, IcLink } from "@/components/icons";
import {
  KIND_PREFIX,
  SUGGESTED,
  normalizeHandle,
  pagePath,
  type PageKind,
  type StorePage,
} from "@/lib/store-pages";
import { listPages, savePage, deletePage, setPagePublished } from "./actions";

type Draft = {
  id?: string;
  kind: PageKind;
  handle: string;
  title: string;
  body: string;
  published: boolean;
};

const BLANK: Draft = { kind: "page", handle: "", title: "", body: "", published: true };

/** Refusals from pageProblem and the actions, in words. */
const ERRORS: Record<string, string> = {
  title_required: "Give the page a title.",
  handle_required: "Give the page an address.",
  handle_reserved: "That address is already one of the shop's own pages.",
  handle_taken: "Another page already uses that address.",
  migration_missing: "Run migration 0100 on the server, then reload.",
  not_configured: "The database is not configured.",
};

export default function PagesScreen() {
  const { t } = useI18n();
  const [pages, setPages] = useState<StorePage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    setLoading(true);
    const res = await listPages();
    if (res.ok) {
      setPages(res.data);
      setError(null);
    } else {
      setError(res.error);
    }
    setLoading(false);
  }
  useEffect(() => {
    void load();
  }, []);

  async function save() {
    if (!draft) return;
    setBusy(true);
    const res = await savePage(draft);
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError(null);
    setDraft(null);
    await load();
  }

  async function remove(p: StorePage) {
    if (!confirm(`Delete "${p.title}"? The shop will show Page not found at ${pagePath(p.kind, p.handle)}.`))
      return;
    setBusy(true);
    const res = await deletePage(p.id);
    setBusy(false);
    if (!res.ok) setError(res.error);
    await load();
  }

  async function togglePublished(p: StorePage) {
    setBusy(true);
    const res = await setPagePublished(p.id, !p.published);
    setBusy(false);
    if (!res.ok) setError(res.error);
    await load();
  }

  const taken = new Set(pages.map((p) => `${p.kind}:${p.handle}`));
  const missing = SUGGESTED.filter((s) => !taken.has(`${s.kind}:${s.handle}`));

  return (
    <div className="space-y-4">
      <PageHeader
        title={t("store_pages_title")}
        subtitle={t("store_pages_subtitle")}
        actions={
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setDraft({ ...BLANK })}
          >
            Add page
          </button>
        }
      />

      {error && (
        <Card className="flex items-start gap-2 border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
          <IcAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{ERRORS[error] ?? error}</span>
        </Card>
      )}

      {/*
        The handles a Shopify theme links to without being told. Offered as
        one-click starting points because the address is what the theme needs
        and getting it slightly wrong still 404s; the words are hers, so
        nothing is written until she saves.
      */}
      {!loading && missing.length > 0 && (
        <Card className="p-3">
          <p className="mb-2 text-sm text-ink-soft">
            Your theme probably links to these. Adding one opens it ready to write.
          </p>
          <div className="flex flex-wrap gap-2">
            {missing.map((s) => (
              <button
                key={`${s.kind}:${s.handle}`}
                type="button"
                className="btn btn-ghost text-xs"
                onClick={() =>
                  setDraft({ ...BLANK, kind: s.kind, handle: s.handle, title: s.title })
                }
              >
                <IcLink className="mr-1 h-3 w-3" />
                {s.title}
                <span className="ml-1 text-ink-soft">{pagePath(s.kind, s.handle)}</span>
              </button>
            ))}
          </div>
        </Card>
      )}

      {loading ? (
        <Card className="p-6 text-sm text-ink-soft">Loading…</Card>
      ) : pages.length === 0 ? (
        <Card className="p-6 text-center text-sm text-ink-soft">
          No pages yet. Until you add one, your theme&apos;s links to
          {" "}<code>/pages/…</code> and <code>/policies/…</code> show Page not found.
        </Card>
      ) : (
        <Card className="divide-y">
          {pages.map((p) => (
            <div key={p.id} className="flex items-center gap-3 p-3">
              <IcFile className="h-4 w-4 shrink-0 text-ink-soft" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate font-medium">{p.title}</span>
                  <Badge className={p.published ? "bg-emerald-50 text-emerald-700" : "bg-surface-page text-ink-soft"}>
                    {p.published ? "Live" : "Hidden"}
                  </Badge>
                </div>
                <code className="text-xs text-ink-soft">{pagePath(p.kind, p.handle)}</code>
              </div>
              <button type="button" className="btn btn-ghost text-xs" disabled={busy}
                onClick={() => setDraft({ ...p })}>
                Edit
              </button>
              <button type="button" className="btn btn-ghost text-xs" disabled={busy}
                onClick={() => void togglePublished(p)}>
                <IcEye className="mr-1 h-3 w-3" />
                {p.published ? "Hide" : "Publish"}
              </button>
              <button type="button" className="btn btn-ghost text-xs text-rose-600" disabled={busy}
                onClick={() => void remove(p)}>
                <IcTrash className="h-3 w-3" />
              </button>
            </div>
          ))}
        </Card>
      )}

      {draft && (
        <Card className="space-y-3 p-4">
          <h2 className="font-medium">{draft.id ? "Edit page" : "New page"}</h2>

          <label className="block text-sm">
            <span className="mb-1 block text-ink-soft">Title</span>
            <input
              className="input w-full"
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              placeholder="Refund policy"
            />
          </label>

          <div className="flex gap-3">
            <label className="block text-sm">
              <span className="mb-1 block text-ink-soft">Section</span>
              <select
                className="input"
                value={draft.kind}
                onChange={(e) => setDraft({ ...draft, kind: e.target.value as PageKind })}
              >
                <option value="page">{KIND_PREFIX.page}</option>
                <option value="policy">{KIND_PREFIX.policy}</option>
              </select>
            </label>
            <label className="block flex-1 text-sm">
              <span className="mb-1 block text-ink-soft">Address</span>
              <input
                className="input w-full"
                value={draft.handle}
                onChange={(e) => setDraft({ ...draft, handle: e.target.value })}
                onBlur={(e) => setDraft({ ...draft, handle: normalizeHandle(e.target.value) })}
                placeholder="refund-policy"
              />
            </label>
          </div>

          <p className="text-xs text-ink-soft">
            The shop will serve it at{" "}
            <code>{pagePath(draft.kind, draft.handle || normalizeHandle(draft.title))}</code>.
            This has to match what your theme links to.
          </p>

          <label className="block text-sm">
            <span className="mb-1 block text-ink-soft">Content (HTML)</span>
            <textarea
              className="input min-h-[220px] w-full font-mono text-xs"
              value={draft.body}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
              placeholder="<p>We accept returns within 14 days…</p>"
            />
          </label>

          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={draft.published}
              onChange={(e) => setDraft({ ...draft, published: e.target.checked })}
            />
            Show it on the shop
          </label>

          <div className="flex gap-2">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>
              {busy ? "Saving…" : "Save"}
            </button>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setDraft(null)}>
              Cancel
            </button>
          </div>
        </Card>
      )}
    </div>
  );
}
