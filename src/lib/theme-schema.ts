/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Reads a theme's `{% schema %}` blocks and template JSON to work out every
 * place the merchant can point a link — section settings, block settings and
 * global theme settings.
 *
 * Pure (no database, no `server-only`) so the admin client can share the types
 * and the renderer can reuse the same parsing and override keys.
 */

export type FileMap = Record<string, string>;

/** Setting types we expose in the customizer. Everything else is left alone. */
export const LINKABLE_TYPES = [
  "url",
  "collection",
  "product",
  "collection_list",
  "product_list",
] as const;

export type LinkableType = (typeof LINKABLE_TYPES)[number];
/**
 * `text` = button captions; `image_picker` = uploadable section images;
 * `checkbox`/`select` = the layout-mode toggles themes expose.
 */
export type EditableType = LinkableType | "text" | "image_picker" | "checkbox" | "select";

export type SettingDef = {
  id: string;
  type: EditableType;
  label: string;
  info?: string;
  default: unknown;
  /** Choices for a `select` setting. */
  options?: { value: string; label: string }[];
};

export type BlockDef = {
  id: string;
  type: string;
  label: string;
  settings: SettingDef[];
  values: Record<string, unknown>;
};

export type SectionDef = {
  /** Stable override key: "<scope>::<instanceId>". */
  key: string;
  scope: string;
  instanceId: string;
  type: string;
  name: string;
  settings: SettingDef[];
  values: Record<string, unknown>;
  blocks: BlockDef[];
  /**
   * The THEME's own `"disabled": true` in the template JSON — the author
   * shipped this section switched off. It is the starting position the eye
   * toggles away from, not the answer: see `sectionHidden`.
   */
  disabled: boolean;
};

export type ThemeMap = {
  global: { settings: SettingDef[]; values: Record<string, unknown> };
  sections: SectionDef[];
  /** Template names the theme actually ships, for the preview switcher. */
  templates: string[];
};

/** One stored override set for a single section instance. */
export type SectionOverride = {
  settings?: Record<string, unknown>;
  blocks?: Record<string, Record<string, unknown>>;
  /**
   * Shopify's eye: off the storefront, still in the customizer.
   *
   * Three-valued on purpose. `undefined` means "whatever the theme said",
   * which is how a section the author shipped with `"disabled": true` stays
   * off without the merchant having touched it — and `false` is how she turns
   * such a section back on. A plain boolean could not tell "she hid it" from
   * "she has not decided", and the theme's own choice would win forever.
   */
  hidden?: boolean;
  /**
   * Shopify's bin: out of the page and out of the list.
   *
   * Recorded as an override rather than carried out, because the customizer
   * never writes theme files — the code editor does. So a removal here is a
   * decision the merchant can take back, from the "Removed" list, long after
   * saving. Shopify cannot do that, and the difference is in her favour.
   */
  removed?: boolean;
};

/**
 * Is this section off the storefront?
 *
 * The one place the precedence lives, called by the renderer and by the
 * customizer, so the preview can never disagree with the switch that produced
 * it. Removed implies hidden: a section in the bin does not render, whatever
 * the eye says about it.
 */
export function sectionHidden(
  override: SectionOverride | undefined,
  themeDisabled?: boolean,
): boolean {
  if (override?.removed) return true;
  return override?.hidden ?? Boolean(themeDisabled);
}

/** Is this section in the bin — gone from the page and from the section list? */
export function sectionRemoved(override: SectionOverride | undefined): boolean {
  return Boolean(override?.removed);
}

export type LinkOverride = { from: string; to: string; label?: string };

export type ThemeCustomization = {
  settings: Record<string, unknown>;
  sections: Record<string, SectionOverride>;
  links: LinkOverride[];
};

export const EMPTY_CUSTOMIZATION: ThemeCustomization = {
  settings: {},
  sections: {},
  links: [],
};

export function sectionKey(scope: string, instanceId: string): string {
  return `${scope}::${instanceId}`;
}

// ---- Schema parsing ---------------------------------------------------------
export function tryJSON<T = any>(txt: string | undefined): T | null {
  if (!txt) return null;
  try {
    return JSON.parse(txt) as T;
  } catch {
    return null;
  }
}

/** A text setting only counts as editable when it reads like a button caption. */
const BUTTON_TEXT_RE = /(label|button|cta|link_text|btn)/i;

function toSettingDef(s: any): SettingDef | null {
  if (!s?.id) return null;
  const type = String(s.type ?? "");
  if ((LINKABLE_TYPES as readonly string[]).includes(type))
    return {
      id: String(s.id),
      type: type as LinkableType,
      label: String(s.label ?? s.id),
      info: s.info ? String(s.info) : undefined,
      default: s.default ?? "",
    };
  if (type === "image_picker" || type === "image")
    return {
      id: String(s.id),
      type: "image_picker",
      label: String(s.label ?? s.id),
      info: s.info ? String(s.info) : undefined,
      default: typeof s.default === "string" ? s.default : "",
    };
  if (type === "text" && BUTTON_TEXT_RE.test(String(s.id)))
    return {
      id: String(s.id),
      type: "text",
      label: String(s.label ?? s.id),
      info: s.info ? String(s.info) : undefined,
      default: s.default ?? "",
    };
  if (type === "checkbox")
    return {
      id: String(s.id),
      type: "checkbox",
      label: String(s.label ?? s.id),
      info: s.info ? String(s.info) : undefined,
      default: s.default ?? false,
    };
  if (type === "select" && Array.isArray(s.options))
    return {
      id: String(s.id),
      type: "select",
      label: String(s.label ?? s.id),
      info: s.info ? String(s.info) : undefined,
      default: s.default ?? "",
      options: s.options
        .filter((o: any) => o?.value !== undefined)
        .map((o: any) => ({ value: String(o.value), label: String(o.label ?? o.value) })),
    };
  return null;
}

export type ParsedSchema = {
  name: string;
  /** Editable (linkable) settings only. */
  settings: SettingDef[];
  /** Defaults for EVERY setting, so rendering keeps its current behaviour. */
  allDefaults: Record<string, unknown>;
  /**
   * Declared type of every setting ("collection", "link_list", …). Themes are
   * handed an OBJECT for these, not the stored handle, so the renderer needs
   * the type to know what to look up.
   */
  types: Record<string, string>;
  blockTypes: Record<
    string,
    {
      name: string;
      settings: SettingDef[];
      defaults: Record<string, unknown>;
      types: Record<string, string>;
    }
  >;
  presetBlocks: { type: string; settings: Record<string, unknown> }[];
};

/** Setting types that resolve to a Shopify object rather than a plain value. */
export const OBJECT_SETTING_TYPES = new Set([
  "collection",
  "product",
  "link_list",
  "collection_list",
  "product_list",
]);

/**
 * Read a theme's JSON list without trusting it to be a list.
 *
 * Every array here comes out of a file the merchant uploaded, and the shapes
 * in the wild are not uniform: `blocks` is an array in a section's schema but
 * an object keyed by id in a JSON template, and themes exported from Shopify
 * carry hand-edited files besides. `for (const x of obj)` on an object throws,
 * and because these run outside the per-section try/catch, one such file took
 * the WHOLE page down with "object is not iterable" rather than losing one
 * section.
 *
 * An object becomes its values, which is what an id-keyed map of blocks or an
 * accidentally-objectified `order` means. Anything else becomes empty.
 */
export function asList<T = any>(v: unknown): T[] {
  if (Array.isArray(v)) return v as T[];
  if (v && typeof v === "object") return Object.values(v as Record<string, T>);
  return [];
}

/** Parse the `{% schema %}` block out of a section's Liquid source. */
export function parseSectionSchema(src: string): ParsedSchema {
  const empty: ParsedSchema = {
    name: "",
    settings: [],
    allDefaults: {},
    types: {},
    blockTypes: {},
    presetBlocks: [],
  };
  const m = src.match(/\{%-?\s*schema\s*-?%\}([\s\S]*?)\{%-?\s*endschema\s*-?%\}/);
  if (!m) return empty;
  const schema = tryJSON<any>(m[1]);
  if (!schema) return empty;

  const out: ParsedSchema = {
    ...empty,
    name: String(schema.name ?? ""),
    settings: [],
    allDefaults: {},
    types: {},
    blockTypes: {},
    presetBlocks: [],
  };

  for (const s of asList(schema.settings)) {
    if (!s?.id) continue;
    out.allDefaults[s.id] = s.default ?? "";
    out.types[s.id] = String(s.type ?? "");
    const def = toSettingDef(s);
    if (def) out.settings.push(def);
  }

  for (const b of asList(schema.blocks)) {
    if (!b?.type) continue;
    const defaults: Record<string, unknown> = {};
    const types: Record<string, string> = {};
    const settings: SettingDef[] = [];
    for (const s of asList(b.settings)) {
      if (!s?.id) continue;
      defaults[s.id] = s.default ?? "";
      types[s.id] = String(s.type ?? "");
      const def = toSettingDef(s);
      if (def) settings.push(def);
    }
    out.blockTypes[b.type] = { name: String(b.name ?? b.type), settings, defaults, types };
  }

  const preset = asList<any>(schema.presets)[0] ?? null;
  for (const b of asList<any>(preset?.blocks)) {
    if (!b?.type) continue;
    out.presetBlocks.push({
      type: b.type,
      settings: { ...(out.blockTypes[b.type]?.defaults ?? {}), ...(b.settings ?? {}) },
    });
  }
  return out;
}

// ---- Where section instances live -------------------------------------------
export type SectionInstance = {
  scope: string;
  instanceId: string;
  type: string;
  settings: Record<string, unknown>;
  blocks: Record<string, { type: string; settings: Record<string, unknown> }>;
  blockOrder: string[];
  disabled?: boolean;
};

function instancesFromJson(scope: string, json: any): SectionInstance[] {
  if (!json?.order) return [];
  const out: SectionInstance[] = [];
  for (const id of asList(json.order)) {
    const inst = json.sections?.[id];
    if (!inst?.type) continue;
    const blocks: SectionInstance["blocks"] = {};
    for (const [bid, b] of Object.entries<any>(inst.blocks ?? {}))
      blocks[bid] = { type: String(b?.type ?? ""), settings: b?.settings ?? {} };
    out.push({
      scope,
      instanceId: String(id),
      type: String(inst.type),
      settings: inst.settings ?? {},
      blocks,
      blockOrder: inst.block_order ?? Object.keys(inst.blocks ?? {}),
      disabled: Boolean(inst.disabled),
    });
  }
  return out;
}

/**
 * Every section instance the theme renders: template JSON files, section
 * groups, and bare `{% section 'x' %}` tags in the layout.
 */
export function collectSectionInstances(files: FileMap): SectionInstance[] {
  const out: SectionInstance[] = [];

  for (const path of Object.keys(files)) {
    const tpl = path.match(/^templates\/([\w.-]+)\.json$/);
    if (tpl) out.push(...instancesFromJson(`templates/${tpl[1]}`, tryJSON(files[path])));
    const grp = path.match(/^sections\/([\w.-]+)\.json$/);
    if (grp) out.push(...instancesFromJson(`sections/${grp[1]}`, tryJSON(files[path])));
  }

  // A bare {% section 'name' %} has no JSON instance of its own. It can appear
  // in the layout, in a .liquid template or inside a snippet — and the renderer
  // keys all of them as "layout::<type>", so every .liquid file must be scanned
  // or the section would render with no way to override it.
  const seen = new Set(out.map((i) => `${i.scope}::${i.instanceId}`));
  for (const [path, src] of Object.entries(files)) {
    if (!path.endsWith(".liquid") || typeof src !== "string") continue;
    for (const m of src.matchAll(/\{%-?\s*section\s+['"]([\w.-]+)['"]\s*-?%\}/g)) {
      const type = m[1];
      const key = `layout::${type}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        scope: "layout",
        instanceId: type,
        type,
        settings: {},
        blocks: {},
        blockOrder: [],
      });
    }
  }
  return out;
}

// ---- The customizer's view of a theme ---------------------------------------
function globalDefs(files: FileMap): { settings: SettingDef[]; defaults: Record<string, unknown> } {
  const schema = tryJSON<any[]>(files["config/settings_schema.json"]);
  const settings: SettingDef[] = [];
  const defaults: Record<string, unknown> = {};
  if (Array.isArray(schema))
    for (const panel of asList<any>(schema))
      for (const s of asList<any>(panel?.settings)) {
        if (!s?.id) continue;
        defaults[s.id] = s.default ?? "";
        const def = toSettingDef(s);
        if (def) settings.push({ ...def, label: `${panel?.name ? `${panel.name} · ` : ""}${def.label}` });
      }
  return { settings, defaults };
}

/** Declared type of every GLOBAL theme setting, keyed by id. */
export function globalSettingTypes(files: FileMap): Record<string, string> {
  const schema = tryJSON<any[]>(files["config/settings_schema.json"]);
  const types: Record<string, string> = {};
  if (Array.isArray(schema))
    for (const panel of asList<any>(schema))
      for (const s of asList<any>(panel?.settings)) if (s?.id) types[s.id] = String(s.type ?? "");
  return types;
}

/** Values saved in config/settings_data.json (the theme author's own choices). */
export function themeSettingsData(files: FileMap): Record<string, unknown> {
  const data = tryJSON<any>(files["config/settings_data.json"]);
  let current: any = data?.current;
  if (typeof current === "string") current = data?.presets?.[current] ?? {};
  return (current ?? {}) as Record<string, unknown>;
}

/**
 * Build the full editable map of a theme, with each setting's *effective*
 * value: schema default → theme's saved value → merchant override.
 */
export function buildThemeMap(
  files: FileMap,
  customization: ThemeCustomization = EMPTY_CUSTOMIZATION,
): ThemeMap {
  const g = globalDefs(files);
  const globalValues: Record<string, unknown> = {
    ...g.defaults,
    ...themeSettingsData(files),
    ...customization.settings,
  };

  const sections: SectionDef[] = [];
  for (const inst of collectSectionInstances(files)) {
    const src = files[`sections/${inst.type}.liquid`];
    if (!src) continue;
    const schema = parseSectionSchema(src);
    const key = sectionKey(inst.scope, inst.instanceId);
    const override = customization.sections[key] ?? {};

    const values: Record<string, unknown> = {
      ...schema.allDefaults,
      ...inst.settings,
      ...(override.settings ?? {}),
    };

    // Saved blocks, or the schema preset when the theme ships none.
    const order = inst.blockOrder.length
      ? inst.blockOrder
      : schema.presetBlocks.map((_, i) => `${inst.instanceId}-${i}`);
    const blocks: BlockDef[] = order.map((bid, i) => {
      const saved = inst.blocks[bid];
      const type = saved?.type ?? schema.presetBlocks[i]?.type ?? "";
      const def = schema.blockTypes[type];
      return {
        id: bid,
        type,
        label: def?.name ?? type ?? "Block",
        settings: def?.settings ?? [],
        values: {
          ...(def?.defaults ?? {}),
          ...(schema.presetBlocks[i]?.settings ?? {}),
          ...(saved?.settings ?? {}),
          ...(override.blocks?.[bid] ?? {}),
        },
      };
    });

    sections.push({
      key,
      scope: inst.scope,
      instanceId: inst.instanceId,
      type: inst.type,
      name: schema.name || inst.type,
      settings: schema.settings,
      values,
      blocks: blocks.filter((b) => b.settings.length > 0 || b.type),
      disabled: Boolean(inst.disabled),
    });
  }

  const templates = Object.keys(files)
    .map((p) => p.match(/^templates\/([\w.-]+)\.(json|liquid)$/)?.[1])
    .filter((n): n is string => Boolean(n));

  return {
    global: { settings: g.settings, values: globalValues },
    sections,
    templates: [...new Set(templates)].sort(),
  };
}

/** True when the theme exposes nothing schema-driven to re-point. */
export function hasEditableSettings(map: ThemeMap): boolean {
  return (
    map.global.settings.length > 0 ||
    map.sections.some((s) => s.settings.length > 0 || s.blocks.some((b) => b.settings.length > 0))
  );
}

// ---- Hardcoded links --------------------------------------------------------
export type FoundLink = {
  href: string;
  label: string;
  count: number;
};

const SKIP_HREF_RE = /^(#|javascript:|mailto:|tel:|data:)/i;

/**
 * Pull the anchors out of rendered (pre-URL-rewrite) HTML so the customizer can
 * offer to re-point buttons the theme hardcodes instead of exposing as settings.
 */
const ANCHOR_RE = /<a\b([^>]*?)href\s*=\s*(?:"([^"]*)"|'([^']*)')([^>]*)>([\s\S]*?)<\/a>/gi;

/** Anchor text, flattened — this is what scoped overrides match on. */
function anchorLabel(inner: string): string {
  return inner
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
}

export function scanLinks(html: string): FoundLink[] {
  const found = new Map<string, FoundLink>();
  for (const m of html.matchAll(ANCHOR_RE)) {
    const href = (m[2] ?? m[3] ?? "").trim();
    if (!href || SKIP_HREF_RE.test(href)) continue;
    // External destinations are the merchant's own business — leave them out.
    if (/^(https?:)?\/\//i.test(href)) continue;
    const label = anchorLabel(m[5]);
    // Keyed by href AND label so two buttons sharing a destination stay
    // separate rows and can be re-pointed independently.
    const key = `${href} ${label}`;
    const hit = found.get(key);
    if (hit) hit.count++;
    else found.set(key, { href, label, count: 1 });
  }
  return [...found.values()].sort(
    (a, b) => b.count - a.count || a.href.localeCompare(b.href),
  );
}

/**
 * Apply the merchant's link rewrites to raw theme hrefs.
 *
 * An override carrying a `label` only moves anchors whose text matches, so
 * re-pointing a "Complete your cart" button leaves genuine cart links alone.
 * An override without a label moves every anchor with that href.
 */
export function applyLinkOverrides(html: string, links: LinkOverride[]): string {
  const valid = links.filter((l) => l.from && l.to);
  if (!valid.length) return html;

  const byHref = new Map<string, LinkOverride[]>();
  for (const l of valid) {
    const list = byHref.get(l.from);
    if (list) list.push(l);
    else byHref.set(l.from, [l]);
  }

  return html.replace(
    ANCHOR_RE,
    (whole, pre: string, dq: string | undefined, sq: string | undefined, post: string, inner: string) => {
      const href = (dq ?? sq ?? "").trim();
      const candidates = byHref.get(href);
      if (!candidates) return whole;
      const label = anchorLabel(inner);
      const hit =
        candidates.find((c) => c.label && c.label === label) ??
        candidates.find((c) => !c.label);
      if (!hit) return whole;
      return `<a${pre}href="${hit.to.replace(/"/g, "&quot;")}"${post}>${inner}</a>`;
    },
  );
}
