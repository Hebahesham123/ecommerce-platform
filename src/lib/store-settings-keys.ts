/**
 * Settings kept as keys inside the one store_settings row.
 *
 * On the server store_settings has a `single_row` check constraint: the only
 * row allowed is id = 'default'. Features that saved a row of their own
 * (translation_sweep, theme_translation_status, machine_translation, ...)
 * failed there with "violates check constraint single_row" while they worked
 * on a database without it. So each of them is now a key of the default
 * row's data, written as a merge that never touches the other keys.
 *
 * A row of its own written before this change is still read as a fallback,
 * until the key is saved once.
 *
 * No "server-only" import: the checks run this against a real database.
 */

export const SETTINGS_ROW_ID = "default";

type Sb = { from: (table: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any

type Row = { data: Record<string, unknown> | null; updated_at: string | null } | null;

async function readDefault(sb: Sb): Promise<Row> {
  const { data, error } = await sb.from("store_settings").select("data, updated_at").eq("id", SETTINGS_ROW_ID).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as Row) ?? null;
}

/** data[key] of the default row; else the old row of its own (id = key); else null. */
export async function readSettingKey(sb: Sb, key: string): Promise<unknown> {
  const row = await readDefault(sb);
  const all = row?.data && typeof row.data === "object" ? row.data : {};
  if (Object.prototype.hasOwnProperty.call(all, key)) return all[key] ?? null;
  try {
    const { data } = await sb.from("store_settings").select("data").eq("id", key).maybeSingle();
    return (data as { data?: unknown } | null)?.data ?? null;
  } catch {
    return null;
  }
}

/**
 * Sets data[key] in the default row and keeps every other key. The write only
 * lands if the row has not changed since it was read (updated_at), else it
 * reads again and retries, so two saves at once never drop each other's key.
 */
export async function writeSettingKey(sb: Sb, key: string, value: unknown): Promise<void> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const row = await readDefault(sb);
    if (!row) {
      const { error } = await sb.from("store_settings").insert({ id: SETTINGS_ROW_ID, data: { [key]: value } });
      if (!error) return;
      if (!/duplicate|23505/i.test(`${error.code ?? ""} ${error.message ?? ""}`)) throw new Error(error.message);
      continue; // somebody created it first: merge into theirs
    }
    const all = row.data && typeof row.data === "object" ? row.data : {};
    let q = sb.from("store_settings").update({ data: { ...all, [key]: value } }).eq("id", SETTINGS_ROW_ID);
    q = row.updated_at ? q.eq("updated_at", row.updated_at) : q.is("updated_at", null);
    const { data, error } = await q.select("id");
    if (error) throw new Error(error.message);
    if (Array.isArray(data) && data.length) return;
  }
  throw new Error(`store_settings: could not save ${key} (the row kept changing)`);
}
