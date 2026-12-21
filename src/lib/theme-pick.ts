import "server-only";
import { getServerSupabase } from "@/lib/supabase/server";
import { getPublishedThemeId } from "@/lib/theme-render-service";

/**
 * The theme Translate & Adapt works on: the one the merchant picked, or the
 * published theme when none was (or the pick isn't a theme of this store).
 * A draft is translated under its lineage, so a copy of the live theme shares
 * the live theme's translations.
 */
export async function resolveThemeId(themeId?: string | null): Promise<string | null> {
  const want = String(themeId ?? "").trim();
  if (want && /^[0-9a-f-]{8,64}$/i.test(want)) {
    const { data, error } = await getServerSupabase().from("themes").select("id").eq("id", want).maybeSingle();
    if (!error && data?.id) return String(data.id);
  }
  return getPublishedThemeId();
}

export type ThemeChoice = { id: string; name: string; published: boolean; lineage: string | null };

/** Every theme of the store, the published one first. */
export async function listThemeChoices(): Promise<ThemeChoice[]> {
  const sb = getServerSupabase();
  let res: { data: unknown[] | null; error: unknown } = await sb
    .from("themes")
    .select("id, name, is_current, lineage, created_at")
    .order("created_at", { ascending: false });
  // Without 0096 there is no lineage column.
  if (res.error) res = await sb.from("themes").select("id, name, is_current, created_at").order("created_at", { ascending: false });
  if (res.error) return [];
  const published = await getPublishedThemeId();
  return ((res.data ?? []) as Record<string, unknown>[])
    .map((r) => ({
      id: String(r.id),
      name: String(r.name ?? ""),
      published: String(r.id) === published,
      lineage: (r.lineage as string | null | undefined) ?? null,
    }))
    .sort((a, b) => Number(b.published) - Number(a.published));
}
