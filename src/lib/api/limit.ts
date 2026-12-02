import "server-only";
import { clientIp, hit } from "@/lib/rate-limit";

/**
 * Security step 2.8c: rate limits on the public write routes (reviews, requests, returns,
 * tracking, offers, reels, nudges).
 *
 * Per IP the limits are generous: Egyptian mobile networks put many customers behind one shared
 * address. Per signed-in phone they are tighter, where a phone is known. Like `hit`, this fails
 * OPEN: if the limiter's database call breaks, the request goes through, so a limiter problem
 * never blocks a customer. It only slows down scripts.
 */
const BUCKETS = {
  review: { ip: [20, 60 * 60], phone: [5, 60 * 60] },
  request: { ip: [10, 60 * 60], phone: [5, 60 * 60] },
  return: { ip: [20, 60 * 60], phone: [5, 60 * 60] },
  track: { ip: [600, 10 * 60], phone: null },
  offer: { ip: [120, 10 * 60], phone: [30, 60 * 60] },
  reel: { ip: [600, 10 * 60], phone: null },
  nudge: { ip: [120, 10 * 60], phone: null },
} as const satisfies Record<string, { ip: readonly [number, number]; phone: readonly [number, number] | null }>;

export type Bucket = keyof typeof BUCKETS;

/** True when this caller may go on. `phone` is the signed-in phone, when there is one. */
export async function allowed(bucket: Bucket, phone?: string | null): Promise<boolean> {
  const b = BUCKETS[bucket];
  const ip = await clientIp();
  if (ip && !(await hit(`rl:${bucket}:ip:${ip}`, b.ip[0], b.ip[1]))) return false;
  if (phone && b.phone && !(await hit(`rl:${bucket}:phone:${phone}`, b.phone[0], b.phone[1]))) return false;
  return true;
}

/** For route handlers: a 429 response when over the limit, otherwise null. */
export async function limited(bucket: Bucket, phone?: string | null): Promise<Response | null> {
  if (await allowed(bucket, phone)) return null;
  return Response.json(
    { ok: false, error: "too_many_requests" },
    { status: 429, headers: { "Retry-After": "600" } },
  );
}
