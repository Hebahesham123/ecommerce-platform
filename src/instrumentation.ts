/**
 * Runs once when the server starts.
 *
 * Email campaigns send in the background: a scheduled campaign has to start
 * at its time with nobody on the dashboard, and a send interrupted by a
 * restart or a deploy has to carry on. Once a minute this asks the server's
 * own /api/email/dispatch to start whatever is due and work through queued
 * recipients (lib/email-campaigns). Nothing happens while there is nothing to
 * send.
 *
 * Once a minute it also asks /api/app-notifications/dispatch to send the
 * scheduled app notifications that are due (lib/app-notifications).
 *
 * Every five minutes it also asks /api/translations/dispatch to run the
 * automatic translation sweep (lib/translation-sweep), which does nothing
 * until it is switched on in Products → Translations.
 *
 * It goes through a request rather than importing the sender because the
 * sender is server-only code, which only loads inside the app's server
 * layer. Each request carries a key made up here at start-up and known to
 * nothing outside this process, so nobody else can trigger it.
 */
function makeKey(): string {
  // Web Crypto: this file is also compiled for the edge runtime, which has no "crypto" module.
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function every(path: string, key: string, firstMs: number, periodMs: number) {
  const port = process.env.PORT || "3000";
  const tick = () => {
    fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "x-dispatch-key": key } }).catch(() => {
      /* the server is still starting, or stopping: the next tick tries again */
    });
  };
  setTimeout(tick, firstMs);
  setInterval(tick, periodMs).unref?.();
}

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.EMAIL_DISPATCHER !== "off") {
    const key = makeKey();
    process.env.EMAIL_DISPATCH_KEY = key;
    every("/api/email/dispatch", key, 30_000, 60_000);
  }
  if (process.env.NOTIFICATION_DISPATCHER !== "off") {
    const key = makeKey();
    process.env.NOTIFICATION_DISPATCH_KEY = key;
    every("/api/app-notifications/dispatch", key, 45_000, 60_000);
  }
  if (process.env.TRANSLATION_SWEEP !== "off") {
    const key = makeKey();
    process.env.TRANSLATE_DISPATCH_KEY = key;
    every("/api/translations/dispatch", key, 90_000, 5 * 60_000);
  }
}
