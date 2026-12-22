/**
 * Spreadsheet → inventory import.
 *
 * Pure helpers shared by the import UI and the server action: which columns a
 * sheet can supply, how to guess the mapping from its header row, and how to
 * turn a raw row into something safe to write.
 *
 * No assumption is made about column names — the guess is only a starting
 * point that the merchant can override.
 */

export type ImportField =
  | "productName"
  | "variantTitle"
  | "sku"
  | "barcode"
  | "category"
  | "vendor"
  | "productType"
  | "tags"
  | "price"
  | "compareAtPrice"
  | "cost"
  | "imageUrl"
  | "images"
  | "status"
  | "quantity";

export type FieldSpec = {
  field: ImportField;
  label: string;
  /** Lower-cased header names that map here automatically. */
  aliases: string[];
  required?: boolean;
  hint?: string;
};

export const IMPORT_FIELDS: FieldSpec[] = [
  {
    field: "productName",
    label: "Product name",
    required: true,
    aliases: ["product name", "product", "name", "title", "product title", "item", "item name", "اسم المنتج", "المنتج"],
    hint: "Rows sharing a name become one product with several variants.",
  },
  {
    field: "variantTitle",
    label: "Variant",
    aliases: ["variant", "variant title", "option", "option1 value", "option 1", "size", "color", "colour", "اللون", "المقاس"],
  },
  { field: "sku", label: "SKU", aliases: ["sku", "variant sku", "code", "item code", "barcode sku", "كود"] },
  { field: "barcode", label: "Barcode", aliases: ["barcode", "variant barcode", "ean", "upc", "gtin"] },
  {
    field: "category",
    label: "Category",
    aliases: ["category", "collection", "product category", "type", "group", "التصنيف", "الفئة"],
    hint: "Used to group products into collections.",
  },
  { field: "vendor", label: "Vendor", aliases: ["vendor", "brand", "supplier", "manufacturer", "الماركة", "المورد"] },
  { field: "productType", label: "Product type", aliases: ["product type", "producttype", "product_type"] },
  { field: "tags", label: "Tags", aliases: ["tags", "tag", "labels", "keywords", "وسوم"], hint: "Comma separated." },
  {
    field: "price",
    label: "Price",
    required: true,
    aliases: ["price", "variant price", "selling price", "sale price", "retail price", "amount", "السعر"],
    hint: "Products without a price stay hidden on the storefront.",
  },
  {
    field: "compareAtPrice",
    label: "Compare-at price",
    aliases: ["compare at price", "compare-at price", "compare_at_price", "original price", "was price", "rrp", "msrp", "السعر قبل الخصم"],
  },
  { field: "cost", label: "Cost", aliases: ["cost", "cost per item", "unit cost", "buy price", "التكلفة"] },
  { field: "imageUrl", label: "Main image URL", aliases: ["image", "image url", "image src", "main image", "photo", "picture", "صورة"] },
  {
    field: "images",
    label: "More image URLs",
    aliases: ["images", "gallery", "image urls", "additional images", "other images"],
    hint: "Comma or newline separated.",
  },
  { field: "status", label: "Status", aliases: ["status", "published", "active", "الحالة"], hint: "active, draft or archived." },
  {
    field: "quantity",
    label: "Quantity",
    aliases: ["quantity", "qty", "stock", "inventory", "on hand", "variant inventory qty", "available", "الكمية", "المخزون"],
  },
];

export const REQUIRED_FIELDS: ImportField[] = IMPORT_FIELDS.filter((f) => f.required).map(
  (f) => f.field,
);

/** field → column index in the sheet, or null when unmapped. */
export type Mapping = Partial<Record<ImportField, number | null>>;

function normalizeHeader(h: unknown): string {
  return String(h ?? "")
    .trim()
    .toLowerCase()
    .replace(/[_\-.]+/g, " ")
    .replace(/\s+/g, " ");
}

/** Best-effort match of sheet headers onto import fields. */
export function autoMap(headers: unknown[]): Mapping {
  const norm = headers.map(normalizeHeader);
  const used = new Set<number>();
  const mapping: Mapping = {};

  // Exact alias matches first, so "price" never loses to "compare at price".
  for (const spec of IMPORT_FIELDS) {
    const i = norm.findIndex((h, idx) => !used.has(idx) && h && spec.aliases.includes(h));
    if (i !== -1) {
      mapping[spec.field] = i;
      used.add(i);
    }
  }
  // Then loose contains-matching for anything still unmapped.
  for (const spec of IMPORT_FIELDS) {
    if (mapping[spec.field] != null) continue;
    const i = norm.findIndex(
      (h, idx) => !used.has(idx) && h && spec.aliases.some((a) => h.includes(a)),
    );
    if (i !== -1) {
      mapping[spec.field] = i;
      used.add(i);
    }
  }
  return mapping;
}

// ---- Row parsing ------------------------------------------------------------
export type ImportRow = {
  productName: string;
  variantTitle: string | null;
  sku: string | null;
  barcode: string | null;
  category: string | null;
  vendor: string | null;
  productType: string | null;
  tags: string[];
  price: number | null;
  compareAtPrice: number | null;
  cost: number | null;
  imageUrl: string | null;
  images: string[];
  status: "active" | "draft" | "archived";
  quantity: number;
};

const text = (v: unknown): string => (v == null ? "" : String(v)).trim();
const orNull = (v: unknown): string | null => text(v) || null;

/**
 * Parse a spreadsheet money cell. Copes with "1,200.50", "EGP 1200", "1.200,50"
 * and stray currency symbols, because sheets are rarely clean.
 */
export function parseNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  let s = text(v).replace(/[^\d.,-]/g, "");
  if (!s) return null;
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma > -1 && lastDot > -1) {
    // Whichever separator comes last is the decimal point.
    s = lastComma > lastDot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (lastComma > -1) {
    // A lone comma is a decimal separator only when it isn't grouping digits.
    s = /,\d{3}(\D|$)/.test(s) ? s.replace(/,/g, "") : s.replace(",", ".");
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function parseList(v: unknown): string[] {
  return text(v)
    .split(/[\n,;|]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseStatus(v: unknown): ImportRow["status"] {
  const s = text(v).toLowerCase();
  if (!s) return "active";
  if (["draft", "unpublished", "hidden", "false", "no", "0", "مسودة"].includes(s)) return "draft";
  if (["archived", "archive", "deleted"].includes(s)) return "archived";
  return "active";
}

/**
 * Fields that describe the PRODUCT rather than the variant.
 *
 * Exports from Shopify (and most catalogue tools) print these only on a
 * product's first row and leave them blank on its remaining variant rows, so
 * they are the ones safe to carry downwards. Variant-level cells — sku, price,
 * quantity, barcode, the variant name itself — are never inherited, or every
 * variant would end up a copy of the first.
 */
const PRODUCT_LEVEL_FIELDS: ImportField[] = [
  "productName",
  "category",
  "vendor",
  "productType",
  "tags",
  "status",
];

type Cells = Partial<Record<ImportField, unknown>>;

function readCells(row: unknown[], mapping: Mapping): Cells {
  const cells: Cells = {};
  for (const spec of IMPORT_FIELDS) {
    const i = mapping[spec.field];
    if (i != null) cells[spec.field] = row[i];
  }
  return cells;
}

function cellsToImport(cells: Cells): ImportRow {
  const at = (f: ImportField): unknown => cells[f];
  const primary = orNull(at("imageUrl"));
  const gallery = parseList(at("images"));
  return {
    productName: text(at("productName")),
    variantTitle: orNull(at("variantTitle")),
    sku: orNull(at("sku")),
    barcode: orNull(at("barcode")),
    category: orNull(at("category")),
    vendor: orNull(at("vendor")),
    productType: orNull(at("productType")),
    tags: parseList(at("tags")),
    price: parseNumber(at("price")),
    compareAtPrice: parseNumber(at("compareAtPrice")),
    cost: parseNumber(at("cost")),
    imageUrl: primary ?? gallery[0] ?? null,
    images: [...new Set([...(primary ? [primary] : []), ...gallery])],
    status: parseStatus(at("status")),
    quantity: Math.max(0, Math.round(parseNumber(at("quantity")) ?? 0)),
  };
}

// ---- Damaged text -----------------------------------------------------------
/**
 * Text that was written as UTF-8 and then read back as if it were Windows-1252.
 *
 * Excel on Windows does this every time a sheet with Arabic or curly quotes in
 * it is saved as plain "CSV" instead of "CSV UTF-8", and the damage is not
 * reversible from the sheet alone: "منتج" arrives as "Ù…Ù†ØªØ¬". Importing it
 * would put that in the catalogue, on the storefront, in search, on invoices
 * and in every WhatsApp message the shop sends, and the only fix afterwards is
 * to find and re-import every affected row.
 *
 * So a sheet carrying it is refused, with the one instruction that fixes it.
 *
 * Each pattern is a two-character sequence, never a single letter: a lone "Ø"
 * is a perfectly good Danish letter and the diameter sign a hardware sheet
 * uses, while "Ø" followed by a continuation byte in the 0x80-0xBF range is
 * Arabic that has been through the wrong decoder.
 */
const MOJIBAKE = [
  // The second character is the euro sign when the file went through
  // Windows-1252 and an invisible control character when it went through
  // Latin-1. Both happen, so both are caught.
  /\u00e2(\u20ac|[\u0080-\u009f])/,
  /\u00c3[\u0080-\u00bf]/, //  Ã© — an accented Latin letter
  /[\u00d8\u00d9\u00da\u00db][\u0080-\u00bf]/, //  Ø§ Ù„ — Arabic
  /\u00ef\u00bb\u00bf/, //  ï»¿ — a byte-order mark read as text
  /\u00c2[\u00a0-\u00bf]/, //  Â  — a non-breaking space or symbol
];

// ---- Reading any CSV ---------------------------------------------------------
/**
 * The text of a CSV file, whatever it was saved as.
 *
 * UTF-8 first (with or without the byte-order mark Excel adds to "CSV UTF-8",
 * and the form Shopify and Google Sheets export), then UTF-16 (Excel's
 * "Unicode text"), then Windows-1256 for an Arabic sheet saved as plain "CSV"
 * on Arabic Windows, then Windows-1252. Left to guess, the sheet reader takes
 * UTF-8 without a mark for Windows-1252, and every curly quote or Arabic
 * letter in it arrives garbled.
 */
export function decodeCsvBytes(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  const start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(start));
  } catch {
    /* not UTF-8 */
  }
  // Arabic letters live in 0xC1-0xFE in Windows-1256; a sheet that is mostly
  // those bytes is Arabic, otherwise it is a Western sheet.
  let high = 0;
  let arabicish = 0;
  for (const b of bytes) {
    if (b >= 0x80) {
      high += 1;
      if (b >= 0xc1 && b <= 0xfe) arabicish += 1;
    }
  }
  for (const enc of arabicish > high * 0.6 ? ["windows-1256", "windows-1252"] : ["windows-1252"]) {
    try {
      return new TextDecoder(enc).decode(bytes);
    } catch {
      /* this browser lacks the decoder; try the next */
    }
  }
  return new TextDecoder("utf-8").decode(bytes.subarray(start));
}

// Windows-1252's characters in 0x80-0x9F, by code point, back to their byte.
const CP1252_BACK: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87,
  0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91,
  0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98,
  0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
};

/**
 * Undo the damage when it can be undone: text that was UTF-8, read as
 * Windows-1252 (or Latin-1), is turned back into its bytes and read again as
 * UTF-8. "Ù…Ù†ØªØ¬" becomes "منتج" and "itâ€™s" becomes "it’s". Text that
 * does not go back cleanly is returned as it was.
 */
export function repairMojibake(v: string): string {
  if (!hasMojibake(v)) return v;
  const out: number[] = [];
  for (const ch of v) {
    const cp = ch.codePointAt(0)!;
    if (cp <= 0xff) out.push(cp);
    else if (CP1252_BACK[cp] != null) out.push(CP1252_BACK[cp]);
    else return v;
  }
  try {
    const fixed = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(out));
    return hasMojibake(fixed) ? v : fixed;
  } catch {
    return v;
  }
}

/** Every cell of a sheet, repaired where it can be. */
export function repairRows(rows: unknown[][]): unknown[][] {
  return rows.map((row) => (row ?? []).map((c) => (typeof c === "string" ? repairMojibake(c) : c)));
}

/** Does this cell's text show the damage? */
export function hasMojibake(v: unknown): boolean {
  const s = typeof v === "string" ? v : v == null ? "" : String(v);
  if (!s) return false;
  return MOJIBAKE.some((re) => re.test(s));
}

export type Mojibake = {
  /** 1-based, counting the header as row 1, so it matches the spreadsheet. */
  row: number;
  /** 1-based column, likewise. */
  column: number;
  /** The damaged text itself, trimmed, so the merchant recognises the cell. */
  text: string;
};

/**
 * The first damaged cell in a sheet, header row included, or null.
 *
 * Only the first is reported: the encoding is a property of the whole file,
 * so one cell is proof enough and a list of three thousand would not help.
 */
export function findMojibake(rows: unknown[][]): Mojibake | null {
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] ?? [];
    for (let c = 0; c < row.length; c++) {
      if (hasMojibake(row[c])) {
        return { row: r + 1, column: c + 1, text: String(row[c]).trim().slice(0, 60) };
      }
    }
  }
  return null;
}

/** The same check once the rows are parsed — the server's own backstop. */
export function rowsHaveMojibake(rows: ImportRow[]): boolean {
  return rows.some(
    (r) =>
      hasMojibake(r.productName) ||
      hasMojibake(r.variantTitle) ||
      hasMojibake(r.category) ||
      hasMojibake(r.vendor) ||
      hasMojibake(r.productType) ||
      hasMojibake(r.sku) ||
      r.tags.some(hasMojibake),
  );
}

export type RowIssue = { row: number; problem: string };

export type ParsedSheet = {
  rows: ImportRow[];
  /** Rows dropped because they can't produce a usable product. */
  skipped: RowIssue[];
  /** Rows imported but that will not show on the storefront. */
  warnings: RowIssue[];
  /** Rows rescued by inheriting product-level cells from the row above. */
  filledDown: number;
};

/** Single row conversion, kept for callers that don't need fill-down. */
export function rowToImport(row: unknown[], mapping: Mapping): ImportRow {
  return cellsToImport(readCells(row, mapping));
}

/**
 * Turn raw sheet rows into import rows, separating the unusable ones.
 *
 * With `fillDown` (the default), a row whose product-level cells are blank
 * continues the product above it — which is how multi-variant exports are
 * shaped. Without it those rows have no product name and are dropped.
 */
export function prepareRows(
  raw: unknown[][],
  mapping: Mapping,
  opts: { fillDown?: boolean } = {},
): ParsedSheet {
  const fillDown = opts.fillDown !== false;
  const rows: ImportRow[] = [];
  const skipped: RowIssue[] = [];
  const warnings: RowIssue[] = [];
  let filledDown = 0;

  const carried: Cells = {};

  raw.forEach((r, i) => {
    // +2 = one for the header row, one for 1-based spreadsheet numbering.
    const line = i + 2;
    if (r.every((c) => text(c) === "")) return; // blank row

    const cells = readCells(r, mapping);

    if (fillDown) {
      const hadName = text(cells.productName) !== "";
      if (hadName) {
        // A named row starts a new product: it becomes the source to inherit
        // from, and stale values from the previous product are dropped.
        for (const f of PRODUCT_LEVEL_FIELDS) carried[f] = cells[f];
      } else {
        for (const f of PRODUCT_LEVEL_FIELDS)
          if (text(cells[f]) === "" && text(carried[f]) !== "") cells[f] = carried[f];
        if (text(cells.productName) !== "") filledDown++;
      }
    }

    const parsed = cellsToImport(cells);
    if (!parsed.productName) {
      skipped.push({ row: line, problem: "no product name" });
      return;
    }
    if (parsed.price == null || parsed.price <= 0)
      warnings.push({ row: line, problem: `"${parsed.productName}" has no price — it stays hidden` });
    rows.push(parsed);
  });

  return { rows, skipped, warnings, filledDown };
}

/** Products (grouped by name) and variants a prepared sheet would produce. */
export function importStats(rows: ImportRow[]): { products: number; variants: number; withImages: number } {
  const names = new Set(rows.map((r) => r.productName.trim().toLowerCase()));
  return {
    products: names.size,
    variants: rows.length,
    withImages: rows.filter((r) => r.images.length > 0).length,
  };
}
