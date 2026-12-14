/**
 * Translate & Adapt, phase 2: the text a merchant typed into the theme's
 * settings (headings, announcement bars, button labels in blocks…).
 *
 * Only the settings whose type holds words are translatable: text, textarea,
 * richtext and inline_richtext. Links, images, colours, numbers, ranges,
 * selects and checkboxes never are.
 *
 * Values are resolved exactly as the renderer resolves them (schema default →
 * the theme's saved value → the merchant's customizer override), so the
 * dashboard lists the text that is actually on the page. The renderer then
 * swaps a value by the hash of its text (theme-i18n byHash), so a setting
 * that changes shows its new English rather than an old translation.
 */
import {
  collectSectionInstances,
  globalSettingTypes,
  parseSectionSchema,
  sectionHidden,
  sectionKey,
  themeSettingsData,
  tryJSON,
  type ThemeCustomization,
} from "@/lib/theme-schema";

export type FileMap = Record<string, string>;

export const TEXT_SETTING_TYPES: ReadonlySet<string> = new Set(["text", "textarea", "richtext", "inline_richtext"]);

/** A value worth translating: words, not a URL, a number or a bare Liquid expression. */
export function translatableSettingText(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const s = v.trim();
  if (!s) return false;
  if (/^(https?:|mailto:|tel:|\/\/|\/[\w-])/i.test(s) && !/\s/.test(s)) return false;
  const words = s.replace(/<[^>]*>/g, " ").replace(/\{\{[^}]*\}\}|\{%[^%]*%\}/g, " ");
  return /\p{L}/u.test(words);
}

/** Only the text-typed keys of `values`, translated through `swap`. */
export function swapTextSettings(
  values: Record<string, unknown>,
  types: Record<string, string>,
  swap: (text: string) => string,
): Record<string, unknown> {
  let out: Record<string, unknown> | null = null;
  for (const [id, type] of Object.entries(types)) {
    if (!TEXT_SETTING_TYPES.has(type)) continue;
    const v = values[id];
    if (typeof v !== "string" || !v) continue;
    const t = swap(v);
    if (t !== v) (out ??= { ...values })[id] = t;
  }
  return out ?? values;
}

/**
 * Every translatable text setting of the theme, field → text.
 *   settings.<id>                                 global settings
 *   <scope>::<section>.<setting>                   a section's own settings
 *   <scope>::<section>.blocks.<block>.<setting>    its blocks
 * Sections the merchant hid or removed are left out: nobody sees them.
 */
export function extractSettingTexts(files: FileMap, customization?: ThemeCustomization): Record<string, string> {
  const out: Record<string, string> = {};
  const custom = customization ?? { settings: {}, sections: {}, links: [] };

  // Global settings (config/settings_schema.json).
  const gTypes = globalSettingTypes(files);
  const schema = tryJSON<any[]>(files["config/settings_schema.json"]);
  const gDefaults: Record<string, unknown> = {};
  if (Array.isArray(schema))
    for (const panel of schema) for (const s of panel?.settings ?? []) if (s?.id) gDefaults[s.id] = s.default ?? "";
  const global = { ...gDefaults, ...themeSettingsData(files), ...custom.settings };
  for (const [id, type] of Object.entries(gTypes))
    if (TEXT_SETTING_TYPES.has(type) && translatableSettingText(global[id])) out[`settings.${id}`] = String(global[id]);

  // Sections and their blocks, wherever they are placed.
  for (const inst of collectSectionInstances(files)) {
    const src = files[`sections/${inst.type}.liquid`];
    if (!src) continue;
    const key = sectionKey(inst.scope, inst.instanceId);
    const override = custom.sections[key] ?? {};
    if (sectionHidden(override, inst.disabled)) continue;
    const sc = parseSectionSchema(src);
    const values = { ...sc.allDefaults, ...inst.settings, ...(override.settings ?? {}) };
    for (const [id, type] of Object.entries(sc.types))
      if (TEXT_SETTING_TYPES.has(type) && translatableSettingText(values[id])) out[`${key}.${id}`] = String(values[id]);

    const order = inst.blockOrder.length ? inst.blockOrder : Object.keys(inst.blocks);
    const blocks: { id: string; type: string; settings: Record<string, unknown> }[] = order.length
      ? order.map((bid) => ({ id: bid, type: inst.blocks[bid]?.type ?? "", settings: inst.blocks[bid]?.settings ?? {} }))
      : // No saved blocks: the renderer falls back to the schema preset (ids <section>-<n>).
        sc.presetBlocks.map((b, i) => ({ id: `${inst.instanceId}-${i}`, type: b.type, settings: b.settings }));
    for (const b of blocks) {
      const bt = sc.blockTypes[b.type];
      if (!bt) continue;
      const bv = { ...bt.defaults, ...b.settings, ...(override.blocks?.[b.id] ?? {}) };
      for (const [id, type] of Object.entries(bt.types))
        if (TEXT_SETTING_TYPES.has(type) && translatableSettingText(bv[id])) out[`${key}.blocks.${b.id}.${id}`] = String(bv[id]);
    }
  }
  return out;
}
