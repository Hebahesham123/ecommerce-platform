# Email Builder — Phase 4: Shopify parity + fast sending

Addendum to `EMAIL_BUILDER_SPEC.md`. Put both in the repo root.

Everything in section 2 was checked by hand in the live Shopify Messaging editor on 8 Dec 2026. Where this file and the original spec disagree, this file wins.

**Workflow (same as before):** new branch `feat/email-builder-phase4` from `feat/email-builder-phase3`. Small commits, typecheck + lint, a browser test on 3001, an Egyptian Arabic checklist, then wait for review. Don't merge.

**Copy behaviour, not branding.** Match Shopify's layout, labels and defaults. Don't use Shopify's name, logo, icons or the words "Shop Pay" or "Sidekick" anywhere in our UI.

---

## 1. Already at parity (don't redo)

Section library and groups, the selected-section toolbar (drag, duplicate, delete), sub-element rows with eye toggles, the Discount and Gift card panels, Video, the Multicolumn column pages, the Collection picker (with product counts, max 9), Email colors, Undo/Redo, Duplicate / Save as template / Change template / Apply template branding, the countdown GIF, and the video thumbnail.

---

## 2. Parity gaps (editor)

### 2.1 Font picker → its own page
- Clicking the Font field opens a sub-page titled **"Select font"** with a **Done** link at the top right. Back/Done returns to the panel.
- Note under the title: *"These fonts appear in most email providers. Otherwise, a similar font will show."*
- The list is scrollable. Each row is rendered **in its own font**, and the selected row shows a check. The current font is shown large at the bottom, as a preview.
- The font list, in this order: Baskerville, Courier New, Futura, Garamond, Georgia, Gill Sans, Impact, Lucida Grande, Monaco, Palatino, Rockwell, Sans-serif, Segoe UI, System Font, Tahoma, Times New Roman, Trebuchet MS, Verdana.
- Give each one a sensible CSS fallback stack. Keep "Default" for older sections only; don't show it in the list.
- Use this picker everywhere a Font field exists.

### 2.2 Text: inline toolbar
Selecting text on the canvas shows a floating toolbar with:
- **B**, *I*, Link
- Bulleted list and Numbered list (new: lists must survive the email renderer and inline editing)
- A **{x} Personalization** menu: First name, Last name, Email, City, State/Province, Country. It inserts the merge tag at the caret. Add `last_name`, `email`, `city`, `governorate` and `country` to the merge context from `store_customers`.
- Shopify also has an AI "Ask for content changes" box here. Add the button as a stub ("Coming soon"). Don't build AI now.

### 2.3 Button width
Width is a **select**: **Auto / Narrow / Wide**, replacing Auto / Full. Map old `buttonFull: true` to Wide. This applies to every button: Button, Discount, Gift card, Image with text, Multicolumn, Product and Express checkout.

### 2.4 Image shape
Image shape is a **select with an icon per option**: **None, Square, Rounded corners, Arch, Circle**.
- **Arch** is new: the top corners are fully rounded (a half circle over the width) and the bottom is square. The crop endpoint `/api/email/image` must support `shape=arch`.
- Applies to Image (default None), Image with text (default Square) and the Multicolumn images.

### 2.5 Image with text
- Adding the section opens its **Image** sub-page directly. Back goes to the section.
- The section panel has three groups:
  - **Image**: an Image row with no eye toggle (the image is always shown).
  - **Content**: Text and Button rows, each with an eye toggle.
  - **Layout**: Position (Left/Right), Alignment, Padding, Background color.
- Text sub-page: Font, Font size (16), Text color (#000000), Link color (#000000).
- Button sub-page: URL, Font, Font size (**14**), Text color (#FFFFFF), Button color (#000000), Fill, Shape (rounded), Width. The label is edited **only on the canvas**: remove the label text field.
- Button defaults in Multicolumn are the same.

### 2.6 Countdown
- Default end time is **now + 24 hours**, in the store timezone and rounded to the minute, instead of tomorrow 12:00.
- Labels are Title Case: **Days / Hours / Minutes / Seconds**.
- **The GIF must use the chosen font.** Commercial fonts (Futura, Gill Sans, Rockwell…) can't be bundled. Ship OFL-licensed look-alikes as TTF under `src/assets/email-fonts/` and map each picker font to one. For example: Futura → Jost, Baskerville → Libre Baskerville, Garamond → EB Garamond, Palatino → TeX Gyre Pagella, Rockwell → Roboto Slab, Georgia → Gelasio, Gill Sans → Lato. Fonts with no look-alike fall back to Noto Sans.
- Say which font is used for which in the report.

### 2.7 Product: Dynamic mode
Match Shopify exactly:
- A radio: **All products** / **Collection**. Collection shows a **Select collection** dropdown under it.
- **Display** select: **Best sellers, Recently published, Similar products, Complementary products, Similar and complementary**.
- **Product count**: a slider plus a number input (default 3).
- A blue info notice on the section: *"Products shown depend on availability in your store and may differ at send time."*
- A **Description** row appears in Content.
- **Similar / Complementary are per recipient**, resolved at send time from that customer's orders:
  - *Similar*: available products from the same collections or product type as what they bought, excluding what they already bought.
  - *Complementary*: products most often bought in the same orders as theirs (from `store_order_items`).
  - When a customer has no orders, fall back to Best sellers.
  - In the editor preview, show Best sellers and say so in the notice.

### 2.8 Product picker
- Add an **"Add filter +"** menu: **Categories, Collection, Status, Types, Tags, Vendors**. Each adds a removable filter chip.
- Keep the Draft badge, the "x/N products selected" footer and Search by.

### 2.9 Express checkout
- Content rows: **Title, Price, Checkout buttons ›**. There is no Image row: the image is always shown.
- Checkout buttons page:
  - **Standard checkout** → Checkout button row.
  - A wallet section: "Add a [wallet] button to your email by activating [wallet]. **Manage payment methods**" plus an "Add [wallet] button" button. Keep it a stub until we have a wallet.
  - **Button styles**: Shape (default **square**), Width select (default **Wide**).
- Empty placeholder: product icon, "Product title", E£0.00, "Select a product to feature.", and a black "Check out now" button.

### 2.10 Custom Liquid
- Rename to **Custom Liquid**, both in the library and on the panel.
- The panel has only **Code**: the editor with line numbers, and the help text *"Add a custom section with HTML and Liquid."* plus a docs link. **No Layout group.**
- Render with a real Liquid engine, **liquidjs** (MIT), not regex replacement:
  - Objects: `customer` (first_name, last_name, email, orders_count, total_spent), `shop` (name, email, phone, address, url), `discount.code`, `unsubscribe_url`.
  - Filters: liquidjs built-ins plus `money`.
  - Disable file includes and set render time and length limits.
  - Escape output by default (`outputEscape: "escape"`).
- Keep the canvas sanitising.

### 2.11 ⋯ menu
Exactly these 5 items, in this order, with icons: **Duplicate email, Save as template, Change template, Edit UTM parameters, Apply template branding.**
- Move "Brand settings" to the Email page header.
- Drop "Save now", "Rename", "Email colors" and "Back to templates" from the menu (they already exist elsewhere).

### 2.12 Edit UTM parameters dialog
- No on/off checkbox.
- The three fields come **pre-filled with the real values** that will be used, each with a **counter "n/200"** and a 200-character max.
- Note at the top: *"Editing the UTM values affects this email only. To change default UTMs for all emails, visit email settings."* The link goes to a new **default UTMs** card on the Email page's settings (Sender tab is fine). Store those defaults in `store_settings.data.email_utm`.
- Default `utm_campaign` is `<email name>_<campaign id>`. Defaults are utm_source `email` and utm_medium `email`, unless the store changed them.
- Cancel / Save. Save is disabled until something changes.

### 2.13 Send test
- A centered **modal**, not a popover: title "Send test email", a label "Email addresses", and a **chip input** (Enter or comma makes a chip, × removes one).
- Pre-filled with the **signed-in staff member's email** if we have it.
- Help text "Send up to 5 emails at once". Buttons: Cancel / Send.

### 2.14 Review button and validation
- Clicking **Review** first runs a **strict validation**. If anything fails, **don't open Review**: scroll to the red banner and refresh it.
- Strict validation adds:
  - **"Select a segment"**: also shown inline under **To**, in red.
  - **"Add a button link"**: an empty button URL is an *error* at review time, not a warning.
  - **"Select a product"**: a Product section with no product.
- The banner **groups identical errors with a count**, e.g. *"Add a button link (2)"*. Clicking one jumps to the first matching section, and clicking again goes to the next.
- Only when there are no errors does Review open. Keep our current Review dialog.

### 2.15 Smaller things
- **Product grid**: when the last row has fewer items than columns, centre them. Shopify does this.
- **Hidden header strip**: "Header hidden" with an eye-off icon. Check that ours matches.
- **Don't copy this Shopify bug**: after Undo, its validation banner can show stale errors. Ours must re-validate after Undo and Redo.

---

## 3. Sending speed

### 3.1 The problem
Campaigns go out over the store's own SMTP mailbox at 30 emails a minute. That means about 5.5 hours for 10,000 recipients.

Mailbox providers also don't allow bulk sending. Microsoft 365, for example, limits each mailbox per day and says bulk mail should go through a dedicated bulk provider. A store with a real list will hit those limits or get blocked.

### 3.2 The fix: a sending-provider layer, with Amazon SES as the default
1. **Transport interface** `src/lib/email-transport.ts`: `send(message) → { ok, providerId, error, retryable }` plus `maxRate()`. Drivers:
   - `smtp`: today's mailbox. Keep it for small stores and for invoices.
   - `ses`: Amazon SES via the **SESv2 API** (`@aws-sdk/client-sesv2`), not SMTP.
   - Leave room for `resend` later. Don't build it now.
2. **One SES account owned by the platform** (us). Each store is an **SES tenant**, so a store with bad bounces or complaints can't hurt the other stores' deliverability. Send with the store's tenant name on every call.
3. **Per-store domain**:
   - In the Sender tab, the store enters its domain. We call SES to create the identity and show the **DKIM CNAME records** to add, plus the SPF and DMARC records.
   - A **Check** button shows verified or pending.
   - The From address must be on the verified domain.
   - Until it's verified, the store can only use SMTP.
4. **Queue and speed**:
   - Replace the 30/min loop with a worker that sends at the SES account's max rate (read it with `GetAccount`), split fairly between stores that are sending at the same time.
   - Render in parallel batches.
   - On throttling, retry with backoff. Never resend a message that SES accepted.
5. **Bounces and complaints**:
   - SES event destination → SNS → `POST /api/email/ses-events`, with the SNS signature verified.
   - Hard bounces and complaints go into `email_suppressions` for that store.
   - Show delivered, bounced and complained counts per campaign.
6. **Bulk-sender rules (Gmail and Yahoo)**:
   - SPF + DKIM + DMARC on the store's domain.
   - One-click unsubscribe. We already send `List-Unsubscribe` + `List-Unsubscribe-Post`. Keep it.
   - Keep the complaint rate low.
   - The Sender tab shows a checklist of these.
7. **Warm-up**: a new store domain starts with a daily cap that grows over the first 2 weeks. Campaigns over the cap continue the next day automatically, and the campaign shows it.
8. **Settings**: `store_settings.data.email_transport = { driver: "smtp" | "ses", domain, tenant, verifiedAt }`. Platform AWS keys live only in server env (`SES_REGION`, `SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY`), never in store settings.

### 3.3 Things I need to do (not code)
- Create the AWS account and SES in a region (e.g. eu-central-1).
- Verify our platform domain.
- Request production access (marketing use case). New accounts are in a sandbox with very low limits until then.

Build everything so it runs against the SES **mailbox simulator** addresses, so it can be tested before production access.

---

## 4. Order of work
1. **4a, editor parity:** 2.1–2.6, 2.8, 2.9, 2.11–2.15.
2. **4b, sending:** all of section 3.
3. **4c, content:** 2.7 (dynamic Similar / Complementary) and 2.10 (Liquid).

Stop for review after each of 4a, 4b and 4c.
