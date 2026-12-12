"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { EmailTemplate } from "@/lib/email";
import type { Segment } from "@/lib/segments";
import {
  deleteSegmentAction,
  deleteTemplateAction,
  listSegmentsAction,
  listTemplatesAction,
  saveSegmentAction,
  saveTemplateAction,
} from "@/app/(admin)/email/actions";

/**
 * Templates and saved audiences, kept on the server (email_templates,
 * email_segments) so every computer and every staff member sees the same
 * ones. They used to live in one browser's localStorage, which is why a
 * template opened from another device said "Template not found".
 *
 * The hooks keep the old shape — [list, set, ready] — so the page can update
 * a list in place; each set saves what changed and removes what was taken out.
 */

type Item = { id: string };

function useServerCollection<T extends Item>(
  load: () => Promise<{ ok: true; data: T[] } | { ok: false; error: string }>,
  save: (item: T) => Promise<{ ok: boolean; error?: string }>,
  remove: (id: string) => Promise<{ ok: boolean; error?: string }>,
): [T[], (next: T[] | ((p: T[]) => T[])) => void, boolean, string | null] {
  const [items, setItems] = useState<T[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = useRef<T[]>([]);

  useEffect(() => {
    let live = true;
    load().then((r) => {
      if (!live) return;
      if (r.ok) {
        current.current = r.data;
        setItems(r.data);
      } else setError(r.error);
      setReady(true);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = useCallback(
    (next: T[] | ((p: T[]) => T[])) => {
      const prev = current.current;
      const resolved = typeof next === "function" ? (next as (p: T[]) => T[])(prev) : next;
      current.current = resolved;
      setItems(resolved);
      const before = new Map(prev.map((x) => [x.id, JSON.stringify(x)]));
      const after = new Set(resolved.map((x) => x.id));
      const jobs: Promise<{ ok: boolean; error?: string }>[] = [];
      for (const x of resolved) if (before.get(x.id) !== JSON.stringify(x)) jobs.push(save(x));
      for (const id of before.keys()) if (!after.has(id)) jobs.push(remove(id));
      Promise.all(jobs).then((rs) => {
        const bad = rs.find((r) => !r.ok);
        setError(bad ? bad.error ?? "save_failed" : null);
      });
    },
    [save, remove],
  );

  return [items, set, ready, error];
}

export function useTemplates() {
  return useServerCollection<EmailTemplate>(listTemplatesAction, saveTemplateAction, deleteTemplateAction);
}

export function useSegments() {
  return useServerCollection<Segment>(listSegmentsAction, saveSegmentAction, deleteSegmentAction);
}
