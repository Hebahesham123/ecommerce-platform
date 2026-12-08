"use client";

import { useCallback, useEffect, useState, type ChangeEvent } from "react";
import { Card, Badge } from "@/components/ui";
import { IcCopy } from "@/components/icons";
import { checkMetaSetup, getMetaSetup, resetMetaSetup, saveMetaSetup, type HealthItem, type MetaSetupInput, type MetaSetupView } from "./setup-actions";

/**
 * The Meta business this store reports to, in one place: the links to paste
 * into Meta, the ids and the token to paste back here, and a check that says
 * what works and what to fix. Switching to another business is "Clear all",
 * then the new values, then "Check everything".
 */

const input =
  "h-10 w-full rounded-xl border border-line bg-surface-page px-3 text-sm text-ink outline-none transition focus:border-brand-600 focus:bg-surface";

const ERR: Record<string, { ar: string; en: string }> = {
  invalid_app_id: { ar: "App ID أرقام فقط.", en: "App ID is digits only." },
  invalid_app_secret: { ar: "App secret يتكون من ٣٢ حرفاً/رقماً.", en: "App secret is 32 letters/digits." },
  invalid_login_config_id: { ar: "Configuration ID أرقام فقط.", en: "Configuration ID is digits only." },
  invalid_ad_account_id: { ar: "رقم الحساب الإعلاني أرقام فقط (act_ اختياري).", en: "Ad account ID is digits (act_ optional)." },
  invalid_catalog_id: { ar: "رقم الكتالوج أرقام فقط.", en: "Catalog ID is digits only." },
  invalid_pixel_id: { ar: "رقم البكسل أرقام فقط.", en: "Pixel ID is digits only." },
  invalid_token: { ar: "الرمز يبدأ بـ EAA.", en: "The token starts with EAA." },
  invalid_domain_code: { ar: "الصقي كود التوثيق أو وسم meta كاملاً.", en: "Paste the verification code or the whole meta tag." },
  migration_missing: { ar: "قاعدة البيانات تحتاج تحديثاً. أخبري Claude.", en: "The database needs an update. Tell Claude." },
};

function CopyRow({ label, value, ar }: { label: string; value: string; ar: boolean }) {
  const [done, setDone] = useState(false);
  return (
    <div className="flex items-center gap-2 py-1.5">
      <div className="w-40 shrink-0 text-xs text-ink-soft">{label}</div>
      <code className="min-w-0 flex-1 truncate rounded-lg bg-surface-page px-2 py-1.5 font-mono text-[11px] text-ink" dir="ltr">
        {value}
      </code>
      <button
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          } catch {
            /* copy by hand */
          }
        }}
        className="btn-ghost h-8 shrink-0 gap-1 px-2 text-xs text-ink-muted"
      >
        <IcCopy className="h-3.5 w-3.5" />
        {done ? (ar ? "نُسخ" : "Copied") : ar ? "نسخ" : "Copy"}
      </button>
    </div>
  );
}

const DOT: Record<HealthItem["status"], string> = {
  ok: "bg-emerald-500",
  warn: "bg-amber-400",
  fail: "bg-rose-500",
  skip: "bg-slate-300",
};

export function MetaSetupPanel({ ar, onChanged }: { ar: boolean; onChanged?: () => void }) {
  const [v, setV] = useState<MetaSetupView | null>(null);
  const [f, setF] = useState<MetaSetupInput>({});
  const [busy, setBusy] = useState<"" | "save" | "check" | "reset">("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [health, setHealth] = useState<HealthItem[] | null>(null);

  const load = useCallback(async () => {
    const r = await getMetaSetup();
    if (!r.ok) return;
    setV(r.data);
    setHealth(r.data.health);
    setF({
      appId: r.data.appId,
      loginConfigId: r.data.loginConfigId,
      adAccountId: r.data.adAccountId,
      catalogId: r.data.catalogId,
      pixelId: r.data.pixelId,
      domainVerification: r.data.domainVerification,
      appSecret: "",
      systemToken: "",
    });
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const set = (k: keyof MetaSetupInput) => (e: ChangeEvent<HTMLInputElement>) => setF((p) => ({ ...p, [k]: e.target.value }));

  async function save() {
    setBusy("save");
    setNote(null);
    const r = await saveMetaSetup(f);
    setBusy("");
    if (!r.ok) return setNote({ ok: false, text: ERR[r.error]?.[ar ? "ar" : "en"] ?? r.error });
    setNote({ ok: true, text: ar ? "تم الحفظ. اضغطي «فحص كل شيء»." : "Saved. Now press “Check everything”." });
    await load();
    onChanged?.();
  }
  async function check() {
    setBusy("check");
    setNote(null);
    const r = await checkMetaSetup();
    setBusy("");
    if (r.ok) setHealth(r.data);
    else setNote({ ok: false, text: r.error });
  }
  async function reset() {
    if (
      !window.confirm(
        ar
          ? "مسح كل إعدادات ميتا (البكسل، الرموز، الكتالوج، الحساب الإعلاني، التطبيق)؟ سيتوقف التتبع حتى تضيفي إعدادات الحساب الجديد."
          : "Clear every Meta setting (pixel, tokens, catalog, ad account, app)? Tracking stops until you enter the new business's values.",
      )
    )
      return;
    setBusy("reset");
    const r = await resetMetaSetup();
    setBusy("");
    if (!r.ok) return setNote({ ok: false, text: r.error });
    setNote({ ok: true, text: ar ? "تم المسح." : "Cleared." });
    await load();
    onChanged?.();
  }

  if (!v) return <div className="card mb-4 h-40 animate-pulse" />;

  const counts = (health ?? []).reduce(
    (a, h) => ({ ...a, [h.status]: (a[h.status] ?? 0) + 1 }),
    {} as Record<string, number>,
  );
  const label = (en: string, ar_: string) => (ar ? ar_ : en);

  return (
    <div className="mb-6 space-y-4">
      {/* ---- 1. Links to paste into Meta ---- */}
      <Card className="p-4">
        <div className="mb-1 text-sm font-semibold text-ink">{label("1 · Links to paste into Meta", "١ · روابط تُلصق في ميتا")}</div>
        <p className="mb-2 text-xs text-ink-soft">
          {label(
            "developers.facebook.com → your app → App settings → Basic, and Facebook Login → Settings.",
            "developers.facebook.com ← التطبيق ← App settings ← Basic، وFacebook Login ← Settings.",
          )}
        </p>
        <CopyRow ar={ar} label={label("App domain", "نطاق التطبيق")} value={v.urls.siteDomain} />
        <CopyRow ar={ar} label={label("Site URL", "رابط الموقع")} value={v.siteUrl} />
        <CopyRow ar={ar} label={label("Privacy policy URL", "رابط سياسة الخصوصية")} value={v.urls.privacyPolicy} />
        <CopyRow ar={ar} label={label("Terms of service URL", "رابط الشروط")} value={v.urls.terms} />
        <CopyRow ar={ar} label={label("Data deletion URL", "رابط حذف البيانات")} value={v.urls.dataDeletion} />
        <CopyRow ar={ar} label={label("Valid OAuth redirect URI", "OAuth redirect URI")} value={v.urls.oauthRedirect} />
        <CopyRow ar={ar} label={label("Catalog data feed", "رابط الكتالوج (Data feed)")} value={v.urls.catalogFeed} />
      </Card>

      {/* ---- 2. Values from Meta ---- */}
      <Card className="p-4">
        <div className="mb-3 text-sm font-semibold text-ink">{label("2 · Values from Meta", "٢ · قيم من ميتا")}</div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs text-ink-muted">
            Pixel / Dataset ID
            <input value={f.pixelId ?? ""} onChange={set("pixelId")} className={`${input} mt-1`} dir="ltr" placeholder="Events Manager → Data sources" />
          </label>
          <label className="text-xs text-ink-muted">
            {label("Ad account ID", "رقم الحساب الإعلاني")}
            {v.adAccountFromServerFile && <span className="ms-1 text-[10px] text-amber-600">({label("from server file", "من ملف الخادم")})</span>}
            <input value={f.adAccountId ?? ""} onChange={set("adAccountId")} className={`${input} mt-1`} dir="ltr" placeholder="act_123… or 123…" />
          </label>
          <label className="text-xs text-ink-muted sm:col-span-2">
            {label("System User access token", "رمز الـ System User")}
            {v.systemTokenSet && (
              <Badge className="ms-2 bg-emerald-50 text-emerald-700">
                {v.systemTokenFromServerFile ? label("saved in server file", "محفوظ في ملف الخادم") : label("saved", "محفوظ")}
              </Badge>
            )}
            <input
              type="password"
              autoComplete="new-password"
              value={f.systemToken ?? ""}
              onChange={set("systemToken")}
              className={`${input} mt-1`}
              dir="ltr"
              placeholder={v.systemTokenSet ? label("Leave empty to keep the saved token", "اتركيه فارغاً للإبقاء على المحفوظ") : "EAA…"}
            />
            <span className="mt-1 block text-[11px] text-ink-soft">
              {label(
                "Business settings → Users → System users → Generate new token. Permissions: ads_read, ads_management, catalog_management, business_management. Used for ads results, the catalog, and server events.",
                "Business settings ← Users ← System users ← Generate new token. الصلاحيات: ads_read, ads_management, catalog_management, business_management. يُستخدم لنتائج الإعلانات والكتالوج وأحداث الخادم.",
              )}
            </span>
          </label>
          <label className="text-xs text-ink-muted">
            {label("Catalog ID", "رقم الكتالوج")}
            <input value={f.catalogId ?? ""} onChange={set("catalogId")} className={`${input} mt-1`} dir="ltr" placeholder="Commerce Manager → Catalog" />
          </label>
          <label className="text-xs text-ink-muted">
            {label("Domain verification (meta-tag)", "توثيق النطاق (meta-tag)")}
            <input value={f.domainVerification ?? ""} onChange={set("domainVerification")} className={`${input} mt-1`} dir="ltr" placeholder='<meta name="facebook-domain-verification" content="…">' />
          </label>
          <label className="text-xs text-ink-muted">
            App ID
            {v.appIdFromServerFile && <span className="ms-1 text-[10px] text-amber-600">({label("from server file", "من ملف الخادم")})</span>}
            <input value={f.appId ?? ""} onChange={set("appId")} className={`${input} mt-1`} dir="ltr" placeholder="developers.facebook.com → App settings → Basic" />
          </label>
          <label className="text-xs text-ink-muted">
            App secret
            {v.appSecretSet && (v.appSecretFromServerFile ? <span className="ms-1 text-[10px] text-amber-600">({label("from server file", "من ملف الخادم")})</span> : <Badge className="ms-2 bg-emerald-50 text-emerald-700">{label("saved", "محفوظ")}</Badge>)}
            <input
              type="password"
              autoComplete="new-password"
              value={f.appSecret ?? ""}
              onChange={set("appSecret")}
              className={`${input} mt-1`}
              dir="ltr"
              placeholder={v.appSecretSet ? label("Leave empty to keep", "اتركيه فارغاً للإبقاء") : "32 characters"}
            />
          </label>
          <label className="text-xs text-ink-muted sm:col-span-2">
            {label("Facebook Login for Business — Configuration ID (optional)", "Facebook Login for Business — Configuration ID (اختياري)")}
            {v.loginConfigFromServerFile && <span className="ms-1 text-[10px] text-amber-600">({label("from server file", "من ملف الخادم")})</span>}
            <input value={f.loginConfigId ?? ""} onChange={set("loginConfigId")} className={`${input} mt-1`} dir="ltr" />
          </label>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button onClick={save} disabled={busy !== ""} className="btn-primary h-9 px-4 text-sm">
            {busy === "save" ? label("Saving…", "جارٍ الحفظ…") : label("Save", "حفظ")}
          </button>
          <button onClick={check} disabled={busy !== ""} className="btn-outline h-9 px-4 text-sm">
            {busy === "check" ? label("Checking…", "جارٍ الفحص…") : label("Check everything", "فحص كل شيء")}
          </button>
          <button onClick={reset} disabled={busy !== ""} className="btn-ghost ms-auto h-9 px-3 text-xs text-rose-600">
            {label("Clear all Meta settings", "مسح كل إعدادات ميتا")}
          </button>
        </div>
        {note && <p className={`mt-3 text-sm ${note.ok ? "text-emerald-700" : "text-rose-600"}`}>{note.text}</p>}
      </Card>

      {/* ---- 3. The check ---- */}
      {health && (
        <Card className="p-4">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <div className="text-sm font-semibold text-ink">{label("3 · Connection check", "٣ · فحص الاتصال")}</div>
            {counts.ok ? <Badge className="bg-emerald-50 text-emerald-700">{counts.ok} OK</Badge> : null}
            {counts.warn ? <Badge className="bg-amber-50 text-amber-700">{counts.warn} {label("to look at", "للمراجعة")}</Badge> : null}
            {counts.fail ? <Badge className="bg-rose-50 text-rose-700">{counts.fail} {label("to fix", "للإصلاح")}</Badge> : null}
            {v.healthCheckedAt && (
              <span className="ms-auto text-[11px] text-ink-soft">{new Date(v.healthCheckedAt).toLocaleString(ar ? "ar-EG" : "en-GB")}</span>
            )}
          </div>
          <ul className="divide-y divide-line">
            {health.map((h) => (
              <li key={h.key} className="flex gap-3 py-2.5">
                <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT[h.status]}`} />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-ink">{ar ? h.title.ar : h.title.en}</div>
                  <div className="break-words text-xs text-ink-muted" dir="ltr">{h.detail}</div>
                  {h.fix && <div className="mt-0.5 text-xs text-amber-700">{ar ? h.fix.ar : h.fix.en}</div>}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
