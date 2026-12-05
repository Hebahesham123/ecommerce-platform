// One-time sign-in codes: made, stored and checked on the server.
//
// n8n used to generate the code AND write it to otp_codes. After the move off
// Supabase its "Create OTP row" node kept writing to the old project while
// verifyOtp read the new database, so every code came back "no_code". The
// server now owns the code end to end and n8n only delivers it, which also
// means n8n needs no database key at all.
//
// Only a hash is stored. Someone who can read otp_codes (a leaked backup, a
// mis-granted role) still can't sign in as the customers who have a code
// waiting. The phone is part of the hash so one code can't be replayed
// against another number.
//
// Imports only node:crypto, so the check script runs the real module.
import { createHash, randomInt, timingSafeEqual } from "node:crypto";

export const OTP_LENGTH = 6;
export const OTP_TTL_MS = 10 * 60 * 1000;

/** A uniformly random 6-digit code, leading zeros kept ("004213"). */
export function generateOtp(): string {
  return String(randomInt(0, 10 ** OTP_LENGTH)).padStart(OTP_LENGTH, "0");
}

/** What goes in otp_codes.code: never the code itself. */
export function hashOtp(phone: string, code: string): string {
  return createHash("sha256").update(`otp:${phone}:${code.trim()}`).digest("hex");
}

/** Constant-time comparison of two stored/computed hashes. */
export function sameOtpHash(a: string, b: string): boolean {
  const x = Buffer.from(String(a), "utf8");
  const y = Buffer.from(String(b), "utf8");
  if (x.length !== y.length) return false;
  return timingSafeEqual(x, y);
}

/** A code as the customer typed it is only ever 6 digits; anything else is wrong without a lookup. */
export function looksLikeOtp(code: string): boolean {
  return new RegExp(`^\\d{${OTP_LENGTH}}$`).test(String(code).trim());
}
