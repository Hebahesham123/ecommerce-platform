import { InboxView } from "./inbox-view";

// Read when the page is opened, not when the site is built: one build serves
// every store on the platform, and each store has its own inbox (or none).
export const dynamic = "force-dynamic";

/** The Command Center (inbox) app, framed. Address: NEXT_PUBLIC_INBOX_EMBED_URL in web.env. */
export default function InboxPage() {
  return <InboxView embedUrl={(process.env["NEXT_PUBLIC_INBOX_EMBED_URL"] ?? "").trim()} />;
}
