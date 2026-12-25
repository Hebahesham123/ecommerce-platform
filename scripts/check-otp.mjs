// Sign-in codes: the server makes them, stores only a hash, and n8n only
// delivers. The first half runs the real otp-code.ts; the second reads the
// two actions, because the bug this exists for was a wiring bug (n8n storing
// codes in the retired Supabase while verifyOtp read the new database).
import fs from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8").split("\r\n").join("\n");

const { generateOtp, hashOtp, sameOtpHash, looksLikeOtp, OTP_TTL_MS } =
  await import(pathToFileURL(path.join(ROOT, "src/lib/otp-code.ts")).href);

let pass = 0, fail = 0;
const is = (name, ok) => {
  if (ok) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name); }
};

console.log("otp-code.ts");
const codes = Array.from({ length: 2000 }, () => generateOtp());
is("every code is exactly 6 digits", codes.every((c) => /^\d{6}$/.test(c)));
is("codes vary (not a constant)", new Set(codes).size > 1900);
is("leading zeros are possible and kept", Array.from({ length: 20000 }, () => generateOtp()).some((c) => c.startsWith("0")));
const h = hashOtp("+201000000000", "123456");
is("the hash is not the code", h !== "123456" && !h.includes("123456"));
is("the hash is sha256 hex", /^[0-9a-f]{64}$/.test(h));
is("same phone + code = same hash", hashOtp("+201000000000", "123456") === h);
is("a typed code with spaces still matches", hashOtp("+201000000000", " 123456 ") === h);
is("another phone with the same code = different hash", hashOtp("+201000000001", "123456") !== h);
is("a different code = different hash", hashOtp("+201000000000", "123457") !== h);
is("sameOtpHash: equal", sameOtpHash(h, h));
is("sameOtpHash: different", !sameOtpHash(h, hashOtp("+201000000000", "000000")));
is("sameOtpHash: different length is false, not a throw", !sameOtpHash(h, "abc"));
is("looksLikeOtp: 6 digits", looksLikeOtp("004213"));
is("looksLikeOtp: refuses 5 digits / letters / empty", !looksLikeOtp("12345") && !looksLikeOtp("12a456") && !looksLikeOtp(""));
is("codes live 10 minutes", OTP_TTL_MS === 10 * 60 * 1000);

console.log("otp-delivery.ts / actions.ts / sign-in wiring");
const a = read("src/app/store/actions.ts");
const d = read("src/lib/otp-delivery.ts");
const auth = read("src/app/store/auth-actions.ts");
const send = d.slice(d.indexOf("export async function deliverOtp"));
const sendOtpFn = a.slice(a.indexOf("export async function sendOtp"), a.indexOf("export async function verifyOtp"));
is("sendOtp sends through deliverOtp", /return deliverOtp\(ph, channel\);/.test(sendOtpFn));
is("one code per number per minute", /otp-gap:phone:/.test(send) && /resend_too_soon/.test(send));
is("deliverOtp is not a server action", !/^"use server"/m.test(d) && /^import "server-only";/m.test(d));
is("no phone-only sign-in left", !/loginWithPhone/.test(auth));
is("startLogin sends a code, never a session", /export async function startLogin[\s\S]*?return deliverOtp\(ph, channel\);/.test(auth) && !/export async function startLogin[\s\S]*?setSession[\s\S]*?export async function logout/.test(auth));
const loginRoute = read("src/app/api/storefront/auth/login/route.ts");
is("app phone-only login refuses", /fail\("code_required"/.test(loginRoute) && !/issueToken/.test(loginRoute));
const rc = read("src/app/api/storefront/auth/request-code/route.ts");
is("app is never told already_verified", !/status: "already_verified"/.test(rc));
const verify = a.slice(a.indexOf("export async function verifyOtp"), a.indexOf("// ---- Passwordless customer profiles"));
is("sendOtp refuses to send without OTP_WEBHOOK_SECRET", /const secret = process\.env\.OTP_WEBHOOK_SECRET;\s*\n\s*if \(!secret\) return \{ ok: false/.test(send));
is("sendOtp generates the code itself", /const code = generateOtp\(\);/.test(send));
is("sendOtp stores the hash, not the code", /code: hashOtp\(ph, code\)/.test(send) && !/code: code[,\s]/.test(send));
is("sendOtp stores before it sends", send.indexOf('from("otp_codes").upsert') > -1 && send.indexOf('from("otp_codes").upsert') < send.indexOf("fetch(OTP_WEBHOOK_URL"));
is("sendOtp sends the secret header", /"x-otp-secret": secret/.test(send));
is("sendOtp sends phone, code and channel to n8n", /body: JSON\.stringify\(\{ phone: ph, code, channel: ch \}\)/.test(send));
is("sendOtp never returns the code", !/data: \{[^}]*\bcode\b/.test(send) && !/devCode/.test(send));
is("sendOtp never logs", !/console\./.test(send));
is("default webhook is the delivery-only one, not the old send-otp", /webhook\/send-otp-server"/.test(d) && !/webhook\/send-otp"/.test(d));
is("verifyOtp compares hashes in constant time", /sameOtpHash\(String\(data\.code\), hashOtp\(ph, code\)\)/.test(verify));
is("verifyOtp no longer compares the plain code", !/String\(data\.code\) !== code/.test(verify));
is("verifyOtp never logs", !/console\./.test(verify));

console.log("migration");
const m = read("supabase/migrations/0080_otp_codes_lockdown.sql");
is("0080 is one transaction", /^begin;/m.test(m) && /^commit;/m.test(m));
is("0080 turns on RLS", /alter table public\.otp_codes enable row level security;/.test(m));
is("0080 revokes anon and authenticated", /revoke all on table public\.otp_codes from public, anon, authenticated;/.test(m));
is("0080 has a self-test", /0080 self-test/.test(m));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
