import type { EmailProduct } from "./email";

/** A product as the email editor's pickers list it (see lib/email-catalog). Safe on both sides. */
export type PickerVariant = { id: string; title: string; sku: string; barcode: string; available: boolean };
export type PickerProduct = {
  /** The first variant's id: the key the store and the email use for the product. */
  id: string;
  title: string;
  image: string;
  status: string;
  price: number | null;
  compareAt: number | null;
  description: string;
  productType: string;
  /** For the picker's filters (Add filter +). */
  category?: string;
  vendor?: string;
  tags?: string[];
  /** Titles of the collections it is in. */
  collections?: string[];
  variants: PickerVariant[];
  availability: "available" | "partial" | "unavailable";
  href: string;
};

export const emailMoney = (n: number | null) => (n == null ? "" : `${Math.round(n).toLocaleString("en-US")} EGP`);

/** As an email product card. */
export function toEmailProduct(p: PickerProduct): EmailProduct {
  return {
    id: p.id,
    variantId: p.variants.find((v) => v.available)?.id ?? p.variants[0]?.id,
    title: p.title,
    price: emailMoney(p.price),
    compareAt: emailMoney(p.compareAt),
    image: p.image,
    href: p.href,
    description: p.description,
  };
}

