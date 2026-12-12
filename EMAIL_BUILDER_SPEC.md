# Email Builder — Implementation Spec

Build a drag-and-drop **marketing email editor** inside our dashboard, modeled on Shopify Messaging's email editor. Merchants (our users) create, style and send marketing emails to customer segments.

> **Before coding:** explore this repo first. Reuse the existing stack, UI library, auth, data layer, product/collection/discount/customer models and routing conventions. Where this spec names a library, it is a suggestion — prefer what the project already uses. If something in this spec has no backing data in the project (e.g. gift cards, segments), stub it behind an interface and tell me.

---

## 0. Delivery phases

Implement in this order; each phase must be usable on its own.

1. **Core editor:** layout, email details, block system (select / add / delete / duplicate / reorder / hide), blocks: Header, Text, Button, Image, Divider, Spacer, Footer. Live preview. Autosave. HTML renderer. Send test.
2. **Commerce blocks:** Product, Discount, Collection, Express checkout, Gift card + pickers. Validation banner. Undo/Redo. Brand settings.
3. **Layout & extras:** Image with text, Multicolumn, Video, Countdown, Custom HTML/Liquid. Templates, UTM, Review & Schedule.

---

## 1. Screen layout

```
┌───────────────────────────────────────────────────────────────────────┐
│ ← [icon] Email name ✎  [Draft]      [AI]  [↶][↷]  [⋯]  [Send test] [Review] │  Top bar
├──────────────┬────────────────────────────────────────────────────────┤
│ Settings     │  ┌ Validation banner (errors) ────────────────────┐     │
│ panel        │  ┌ Email details (collapsible) ───────────────────┐     │
│ (left,       │  │ To / Subject / Preview text / From             │     │
│  ~320px,     │  └────────────────────────────────────────────────┘     │
│  scrollable) │        ┌──────── Email canvas (600px) ────────┐        │
│              │   ⠿    │  [Block label]                        │  ⧉ 🗑  │
│              │        │  block content…                       │        │
│              │        └───────────────────────────────────────┘        │
│  (+) add     │                                                         │
└──────────────┴────────────────────────────────────────────────────────┘
```

- Canvas renders the email at a fixed **600px** width, centered, on a light gray workspace.
- Every panel change updates the canvas **instantly** (single source of truth: the email JSON in state).
- Floating round **(+)** button bottom-left of the canvas area opens the block library.

---

## 2. Email-level features

### 2.1 Top bar
| Element | Behavior |
|---|---|
| Back/exit icon | Returns to email list |
| Email name | Inline-editable |
| Status badge | `draft` / `scheduled` / `sent` |
| AI helper icon | Optional; placeholder button is fine |
| Undo / Redo | History stack of email JSON snapshots (debounce text typing). Disabled when stack empty. Keyboard: Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z |
| ⋯ menu | Duplicate email · Save as template · Change template (confirm dialog, replaces blocks) · Edit UTM parameters · Apply template branding |
| Send test | Modal: email input(s) → sends rendered email to those addresses |
| Review | Review page: summary + errors + Send now / Schedule (date + time) |

- **Autosave:** debounce ~1s after any change; no Save button. Show subtle "Saving… / Saved" state.
- **Toast** on block add: "Section added." (auto-dismiss).

### 2.2 Email details card (collapsible)
| Field | Type | Rules |
|---|---|---|
| To | Segment dropdown | Required to send |
| Subject | Text, emoji allowed | Required |
| Preview text | Text | Optional; inbox preheader |
| From | `Store name – sender@domain` | Name editable; address from store settings |

### 2.3 Email colors (panel content when **no block is selected**)
- Content background (default `#FFFFFF`)
- Border (default `#FAFAFA`)

Clicking empty workspace deselects the block and shows this panel.

### 2.4 Validation
Run on every change; return `{ errors: [], warnings: [] }`, each with `blockId` and message.

- **Errors block sending** → red banner above Email details: "To send this email, N changes need to be made." with a clickable list (scrolls to + selects the block). The block itself gets a red border and an inline red notice.
- **Warnings don't block** → yellow inline notice on the block.

| Condition | Level | Message |
|---|---|---|
| No segment selected | error | Select who receives this email |
| Empty subject | error | Add a subject |
| Product deleted/unavailable in Product block | error | A product is no longer available in your store. Choose a new product. |
| Product set partially unavailable | warning | A product is no longer available in your store. Review your email content before sending. |
| Discount edited / expired since added | warning | Changes to a discount in your store. Review activity. |
| Button/Image link empty | warning | (optional) |
| Footer unsubscribe hidden | error | Unsubscribe link is required |

### 2.5 Brand settings (separate settings page, used as defaults)
Logo, store name, brand colors, fonts, shop info (name, address, phone, email), social links (Instagram, TikTok, Pinterest, YouTube, Facebook, Snapchat). "Apply template branding" pushes these onto all blocks of the current email.

### 2.6 UTM
Email-level `utm_source`, `utm_medium`, `utm_campaign`, appended automatically to every outbound link at render time.

---

## 3. Block system (applies to every block)

### Canvas interactions
- **Hover:** thin outline.
- **Click:** blue outline + blue tag label above-left with block type name; panel shows that block's settings.
- **Left of selected block:** ⠿ drag handle → drag to reorder (use `dnd-kit` or project equivalent).
- **Right of selected block:** ⧉ Duplicate, 🗑 Delete.
- **Hidden blocks** (`hidden: true`): stay in editor as a gray strip "👁‍🗨 <Type> hidden"; excluded from the sent email. Header has an eye toggle next to it.
- **Inline editing:** text inside Text/Title/Button labels is edited directly on the canvas (contenteditable / TipTap). Clicking an inner element (e.g. a Discount's header line) selects that **sub-element** and opens its panel.
- **Footer** is always last, cannot be deleted or moved.
- **New block insertion:** after the selected block; if none selected, just above the Footer. New block becomes selected.

### Panel patterns
- **Panel header:** block name. Sub-element panels show `‹ Back` + sub-element name.
- **Sections** inside panel separated by dividers: e.g. "Content", "Style", "Layout".
- **Sub-element list ("Content")**: rows with icon + name + 👁 toggle + `›`. Hidden rows are grayed and **cannot be opened** until shown.

### Reusable controls (build once)
| Control | Spec |
|---|---|
| FontPicker | Select: Sans-serif, Serif, Futura, … (web-safe + fallbacks). Info tooltip: some fonts fall back in certain inboxes |
| FontSize | Slider + numeric input with `px` suffix |
| ColorField | Swatch circle + label + hex value; click opens color picker with hex input |
| Alignment | Segmented: left / center / right |
| Padding | Two inputs (vertical, horizontal) accepting `Auto` or px; toggle button to expand to 4 sides. Info tooltip |
| Segmented | Generic (Solid/Outline, Logo/Store name, Left/Right, Top/Bottom, Compact/Expanded, Dynamic/Static) |
| ShapePicker | 3 options: square / rounded / pill |
| LinkInput | "Paste a link or search" — accepts URL or searches products, collections, pages |
| SliderPercent | Slider + `%` input |
| DatePicker / TimePicker | Store timezone shown in label, e.g. "End time (EET)" |
| CodeEditor | Line numbers (Monaco/CodeMirror) |

### Common "Layout" group (most blocks)
Alignment · Padding · Background color.

---

## 4. Block library (+ menu)

Popover with a search input "Search sections" and collapsible groups:

- **Elements:** Text, Button, Image, Video, Countdown, Divider
- **Product:** Product, Collection *(badge "New")*, Express checkout, Gift card, Discount
- **Layout:** Image with text, Multicolumn, Spacer
- **Custom:** Custom Liquid (Custom HTML)

Each item: icon + label. Search filters across groups.

---

## 5. Blocks — settings & defaults

Notation: **[sub]** = sub-element with its own panel and visibility toggle.

### 5.1 Header
- Store branding: Segmented **Logo / Store name**
- Typography: Font (Sans-serif), Font size (25px), Text color
- Layout: Alignment (center), Padding, Background (#FFFFFF)
- Can be hidden.

### 5.2 Text
- Content edited inline (rich text: bold, italic, link).
- Style: Font, Font size (16), Text color, Link color
- Layout: Alignment, Padding, Background

### 5.3 Button
- Label edited inline. URL (LinkInput).
- Style: Font, Font size (16), Text color (#FFFFFF), Button color, Fill (Solid/Outline), Shape, Width (Auto / Full)
- Layout: Alignment, Padding, Background

### 5.4 Image
- File: upload / choose from library / **Explore free images** (stock library — stub OK). Shows thumbnail + filename once set.
- Alt text (optional), URL
- Style: Image shape (None / Square / Rounded / Circle)
- Layout: Padding, Background
- Empty state: gray placeholder with image icon.

### 5.5 Video
- URL (`https://`), helper text "Accepts YouTube or Vimeo links"
- Layout: Padding, Background (#FFFFFF)
- Canvas/email: video thumbnail with ▶ overlay, linked to the video (fetch thumbnail via YouTube/Vimeo oEmbed; generate overlay server-side or with CSS-free composited image).

### 5.6 Countdown
- **Fixed timer** (info tooltip: same end time for all recipients)
- End date (default: tomorrow), End time (store TZ), URL
- Style: Font (Futura), Text color (#000000), **Hide labels** checkbox
- Layout: Padding (0px), Background (#FFFFFF)
- Display: `DD : HH : MM : SS` with labels Days / Hours / Minutes / Seconds.
- **Implementation:** server endpoint that renders an **animated GIF** on each open: `GET /api/email/countdown.gif?end=…&font=…&color=…&bg=…&labels=…`. Email embeds it as `<img>`. Show "expired" state (00s) after end.

### 5.7 Divider
- Stroke: Select (solid / dashed / dotted, shown as line previews)
- Thickness: slider px (2)
- Width: slider % (100)
- Divider color (#A1A1A1)
- Layout: Alignment (center), Padding (Auto / 0px), Background

### 5.8 Spacer
- Height: slider px (30)
- Background color (#FFFFFF)

### 5.9 Product
- Mode: Segmented **Dynamic / Static**
  - Static: "N products selected ›" row (opens list to reorder/remove) + **Add products** button → Product picker.
  - Dynamic: rule selector (e.g. best sellers / newest / from collection) + count — resolved at send time.
- Content:
  - **[Image]** Alt text, Image shape (None / Square / Circle)
  - **[Title]** Font, size, color (default hidden in our sample, but default visible for new block)
  - **[Price]** Font, size, Price color; **Compare at price** → "Show price strikethrough" checkbox + Compare-at price color
  - **[Description]** Font, size, color
  - **[Button]** Button settings (Add to cart / View product)
- Layout: Columns (1 / 2 / 3), Alignment, Padding, **Show column spacing** checkbox, Background
- Data is always fetched live (price, image, availability). Unavailable product → validation error (see 2.4). Empty placeholder: gray product icon + "E£0.00".

### 5.10 Collection
- Adding the block **immediately opens the Collection picker**.
- **Add collections** button (reopens picker)
- Content: **[Title]** Font, size (20), color · **[Button]** (hidden by default)
- Layout: Columns (1 default / 2 / 3), Alignment, Padding, Show column spacing, Background
- Display: collection image + title. Placeholder: tag icon + "Collection title".

### 5.11 Express checkout
- Adding the block **immediately opens the Product picker (max 1)**.
- Product: Add product
- Content: **[Title]**, **[Price]**, **Checkout buttons ›**
  - Standard checkout → **[Checkout button]**: note "This button will add the product to cart and link the customer to a checkout page." Font, Text color (#FFFFFF), Button color (#000000), Fill.
  - Express wallet (Shop Pay equivalent): "Add <wallet> button" — only if a wallet payment method is enabled; link to payment settings. Stub if none.
  - Button styles: Shape (square default), Width (Wide default)
- Layout: Alignment, Padding, Background
- Display: image, title, price, "Select a product to feature." placeholder, black "Check out now" button.
- Link format: a cart permalink that adds variant ×1 and goes to checkout (use our store's equivalent).

### 5.12 Gift card
- Adding the block opens panel view **"Select gift card"** (with **Done**): list of store gift card products; empty state "No results found" + "Create a gift card" link.
- Gift card: **Select gift card** button
- Content: **[Image]**, **[Title]** (hidden), **[Description]** (hidden), **[Button]** "Buy a gift card"
- Layout: Alignment, Padding, Background

### 5.13 Discount
- Discount: selected code card (icon + code) + **Change** button → Discount picker
- Content:
  - **[Header]** small eyebrow line, e.g. "SPECIAL OFFER" — Font, size (14), Text color, Link color
  - **[Title]** auto-generated from discount (e.g. "Buy 1 item, get 1 item at 50% off") — size (28)
  - **[Description]** (hidden by default)
  - **[Button]** "Apply discount" — note: "This button will link to the store homepage. The discount code will be applied at checkout when customers use this link." → URL `/discount/{CODE}?redirect=/`. Full Button styling (font, size, colors, fill, shape, width).
  - **[Requirements]** auto-generated (e.g. "Offer valid from Oct 26, 2025", minimums) — size (12)
- Layout: Alignment, Padding, Background
- If the discount changes after being added → warning (2.4).

### 5.14 Image with text
- **[Image]** File (Select + Explore free images), Alt text, URL, Image shape (Square default)
- Content: **[Text]**, **[Button]** ("Learn more")
- Layout: **Position** Left / Right (image side on desktop; stacks image-on-top on mobile), Alignment (left), Padding, Background
- Placeholder text: "This is a text field. Add and edit content here."

### 5.15 Multicolumn
- Columns: **Column one ›**, **Column two ›** (fixed 2 columns). Each column panel: **[Image]** (eye toggle), **[Text]**, **[Button]**
- Layout: **Position** Top / Bottom (image above/below text), Alignment (left), Padding, Show column spacing, Background
- Stack to 1 column on mobile.

### 5.16 Custom Liquid → Custom HTML
- Code editor with line numbers
- Help text: "Add a custom section with HTML and template variables." + docs link
- Canvas: render sanitized preview; placeholder `{/}` illustration when empty.
- Support merge variables (e.g. `{{customer.first_name}}`, `{{shop.name}}`) via the project's template engine (Liquid/Handlebars).

### 5.17 Footer (required, always last)
- Content:
  - **Shop information ›** note "To change default shop information settings on all footers, go to template branding." Toggles: Name, Address, Phone number, Email. Style: Font, size (12), Links color, Text color.
  - **Social media ›** note "Your social media accounts are linked from your shop brand settings." Read-only inputs per network (Instagram, TikTok, Pinterest, YouTube, Facebook, Snapchat) with placeholder URLs. Show icons only for filled networks.
  - **Additional information ›** Toggles: Unsubscribe details (must stay on), Copyright, Legal details. Style: Font, size (12), Links color, Text color.
- Style: Layout **Compact / Expanded**, Alignment (left), Padding, Background
- Renders e.g. "Montre · Address…", "No longer want to receive these emails? Unsubscribe", "© 2026 Montre".

---

## 6. Pickers (modals)

| Picker | Used by | Spec |
|---|---|---|
| **Product picker** "Add product(s)" | Product, Express checkout | Search input + **Search by** select (All / Product title / Product ID / Barcode / SKU) + **Add filter +** · rows: checkbox, thumbnail, title, **Draft** badge for unpublished · footer "x/N products selected" · Cancel / Add (disabled until valid). Max = configurable per block (Express checkout = 1). |
| **Collection picker** "Add collections" | Collection | Search · rows: checkbox, image, name, product count (right column "Products") · "x/9 collections selected" · Cancel / Add |
| **Discount picker** | Discount | Search active discounts; show code + summary |
| **Gift card picker** | Gift card | Inline panel list with empty state + "Create a gift card" link |
| **Image picker** | Image, Image with text, Multicolumn | Upload, existing files, free stock images |

Cancelling a picker on a freshly added block keeps the block in its empty/placeholder state.

---

## 7. Data model

```ts
type Email = {
  id: string;
  name: string;
  status: 'draft' | 'scheduled' | 'sent';
  segmentId: string | null;
  subject: string;
  previewText: string;
  fromName: string;
  scheduledAt?: string;
  utm?: { source?: string; medium?: string; campaign?: string };
  colors: { contentBackground: string; border: string };
  blocks: Block[];               // Footer always last
  createdAt: string; updatedAt: string;
};

type Block = {
  id: string;
  type:
    | 'header' | 'text' | 'button' | 'image' | 'video' | 'countdown' | 'divider'
    | 'product' | 'collection' | 'express_checkout' | 'gift_card' | 'discount'
    | 'image_with_text' | 'multicolumn' | 'spacer' | 'custom_html' | 'footer';
  hidden: boolean;
  settings: Record<string, unknown>;                 // block-level (layout, data refs)
  elements?: Record<string, ElementSettings>;        // sub-elements
  columns?: { elements: Record<string, ElementSettings> }[]; // multicolumn
};

type ElementSettings = {
  visible: boolean;
  text?: string;          // inline-edited content (HTML for rich text)
  font?: string; size?: number;
  color?: string; linkColor?: string;
  // button-like
  url?: string; buttonColor?: string; fill?: 'solid' | 'outline';
  shape?: 'square' | 'rounded' | 'pill'; width?: 'auto' | 'full' | 'wide';
  // image-like
  src?: string; alt?: string; imageShape?: 'none' | 'square' | 'rounded' | 'circle';
  // price
  strikethrough?: boolean; compareColor?: string;
};
```

Example (excerpt):

```json
{
  "id": "b2", "type": "discount", "hidden": false,
  "settings": { "discountId": "BF", "alignment": "center", "padding": "auto", "background": "#0C0C0C" },
  "elements": {
    "header": { "visible": true, "text": "SPECIAL OFFER", "font": "sans-serif", "size": 14, "color": "#E5302C", "linkColor": "#000000" },
    "title": { "visible": true, "size": 28, "color": "#FFFFFF" },
    "description": { "visible": false },
    "button": { "visible": true, "text": "Apply discount", "size": 16, "color": "#FFFFFF", "buttonColor": "#C60000", "fill": "solid", "shape": "rounded", "width": "auto" },
    "requirements": { "visible": true, "size": 12, "color": "#E5302C" }
  }
}
```

Keep a `blockDefaults` registry: `{ type → { label, icon, group, defaultSettings, defaultElements, panelSchema } }` so adding a new block type = one registry entry + one renderer.

---

## 8. Rendering & sending (backend)

- **Renderer:** `renderEmail(email, { recipient, preview }) → html` producing email-safe HTML (tables, inline CSS, 600px, mobile media queries). Suggest **MJML** or **react-email**. The same renderer powers canvas preview (preview mode) and sending.
- **Live data at send time:** products (price, compare-at, image, availability), collections, discounts (title/requirements), gift cards.
- **Links:** append UTM; discount button → `/discount/{CODE}?redirect=/`; express checkout → cart permalink.
- **Unsubscribe:** unique tokenized link per recipient; mandatory.
- **Countdown GIF** endpoint (5.6).
- **Video thumbnail** generation (5.5).
- **Validation API** shared by editor and send/schedule endpoints (refuse to send on errors).
- **Send pipeline:** queue per segment, via the project's email provider (or SES / SendGrid / Postmark). Send test bypasses segment.
- **Templates:** save/load `blocks` + `colors` as reusable templates; "Change template" replaces them.

---

## 9. Acceptance checklist

- [ ] Add each of the 16 block types from the + menu; it appears above the Footer, selected, with defaults and a toast.
- [ ] Select, duplicate, delete, drag-reorder, hide/show any block; Footer can't be removed/moved.
- [ ] Every setting listed in §5 edits the canvas live.
- [ ] Sub-element panels open with Back navigation; hidden sub-elements can't be opened.
- [ ] Clicking empty workspace shows Email colors.
- [ ] Undo/Redo covers all changes; autosave persists and survives reload.
- [ ] Pickers enforce their max selection and search modes.
- [ ] Validation banner lists errors, clicking one jumps to the block; send/schedule refuses while errors exist.
- [ ] Send test delivers an email that matches the canvas in Gmail, Outlook and Apple Mail (desktop + mobile).
- [ ] Countdown GIF updates on each open; unsubscribe link works per recipient.
