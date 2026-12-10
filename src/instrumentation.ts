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
 * It goes through a request rather than importing the sender because the
 * sender is server-only code, which only loads inside the app's server
 * layer. The request carries a key made up here at start-up and known to
 * nothing outside this process, so nobody else can trigger it.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.EMAIL_DISPATCHER === "off") return;
  // Web Crypto: this file is also compiled for the edge runtime, which has no "crypto" module.
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(24));
  const key = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  process.env.EMAIL_DISPATCH_KEY = key;
  const port = process.env.PORT || "3000";
  const tick = () => {
    fetch(`http://127.0.0.1:${port}/api/email/dispatch`, { method: "POST", headers: { "x-dispatch-key": key } }).catch(() => {
      /* the server is still starting, or stopping: the next minute tries again */
    });
  };
  setTimeout(tick, 30_000);
  setInterval(tick, 60_000).unref?.();
}
