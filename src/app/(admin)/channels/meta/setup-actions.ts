"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin, requireWrite } from "@/lib/admin-guard";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { getMetaConfig, invalidateMetaConfig, publicSiteUrl } from "@/lib/meta-config";
import { sendConversionEvent } from "@/lib/meta";
import { writeAudit } from "@/lib/audit";

/**
 * Channels -> Meta, "Setup": everything that connects this store to a Meta
 * business, entered in the dashboard so that moving to another business (a
 * test one now, the owner's real one when the Shopify store closes) is typing
 * the new values in and pressing "Check everything" — no server file, no
 * restart.
 *
 * Secrets (the app secret, the System User token) are write-only: the page
 * is only ever told whether one is saved and where it came from.
 */

type R<T = void> = { ok: true; data: T } | { ok: false; error: string };

export type HealthItem = {
  key: string;
  status: "ok" | "warn" | "fail" | "skip";
  title: { ar: string; en: string };
  detail: string;
  fix?: { ar: string; en: string };
};

export type MetaSetupView = {
  siteUrl: string;
  urls: {
    oauthRedirect: string;
    privacyPolicy: string;
    dataDeletion: string;
    terms: string;
    catalogFeed: string;
    siteDomain: string;
  };
  appId: string;
  appIdFromServerFile: boolean;
  appSecretSet: boolean;
  appSecretFromServerFile: boolean;
  loginConfigFromServerFile: boolean;
  loginConfigId: string;
  adAccountId: string;
  adAccountFromServerFile: boolean;
  systemTokenSet: boolean;
  systemTokenFromServerFile: boolean;
  domainVerification: string;
  catalogId: string;
  pixelId: string;
  capiEnabled: boolean;
  health: HealthItem[] | null;
  healthCheckedAt: string | null;
};

async function row(): Promise<Record<string, unknown>> {
  const { data } = await getServerSupabase().from("meta_connection").select("*").eq("id", "default").maybeSingle();
  return (data ?? {}) as Record<string, unknown>;
}

const str = (v: unknown) => (v == null ? "" : String(v).trim());

export async function getMetaSetup(): Promise<R<MetaSetupView>> {
  await requireAdmin("channels");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const r = await row();
    const cfg = await getMetaConfig();
    const site = publicSiteUrl();
    return {
      ok: true,
      data: {
        siteUrl: site,
        urls: {
          oauthRedirect: `${site}/api/meta/callback`,
          privacyPolicy: `${site}/store/privacy-policy`,
          dataDeletion: `${site}/store/data-deletion`,
          terms: `${site}/store/privacy-policy#terms`,
          catalogFeed: `${site}/api/catalog-feed`,
          siteDomain: site.replace(/^https?:\/\//, ""),
        },
        appId: cfg.appId,
        appIdFromServerFile: !str(r.app_id) && Boolean(cfg.appId),
        appSecretSet: Boolean(cfg.appSecret),
        appSecretFromServerFile: !str(r.app_secret) && Boolean(cfg.appSecret),
        loginConfigFromServerFile: !str(r.login_config_id) && Boolean(cfg.loginConfigId),
        loginConfigId: cfg.loginConfigId,
        adAccountId: cfg.adAccountId,
        adAccountFromServerFile: !str(r.ad_account_id) && Boolean(cfg.adAccountId),
        systemTokenSet: Boolean(str(r.system_token) || process.env.META_ADS_ACCESS_TOKEN),
        systemTokenFromServerFile: !str(r.system_token) && Boolean(process.env.META_ADS_ACCESS_TOKEN),
        domainVerification: cfg.domainVerification,
        catalogId: cfg.catalogId,
        pixelId: cfg.pixelId,
        capiEnabled: cfg.capiEnabled,
        health: (r.health as HealthItem[]) ?? null,
        healthCheckedAt: (r.health_checked_at as string) ?? null,
      },
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export type MetaSetupInput = {
  appId?: string;
  /** Empty keeps the saved one. */
  appSecret?: string;
  loginConfigId?: string;
  adAccountId?: string;
  /** Empty keeps the saved one. */
  systemToken?: string;
  domainVerification?: string;
  catalogId?: string;
  pixelId?: string;
};

const digits = (v: string | undefined, min: number, max: number) => {
  const d = str(v).replace(/^act_/, "");
  if (!d) return { ok: true as const, v: null };
  return new RegExp(`^\\d{${min},${max}}$`).test(d) ? { ok: true as const, v: d } : { ok: false as const, v: null };
};

export async function saveMetaSetup(input: MetaSetupInput): Promise<R> {
  await requireWrite("channels");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const cur = await row();
    const update: Record<string, unknown> = {};
    const check = (key: string, field: keyof MetaSetupInput, min: number, max: number, err: string) => {
      if (input[field] === undefined) return null;
      const r = digits(input[field], min, max);
      if (!r.ok) return err;
      update[key] = r.v;
      return null;
    };
    const bad =
      check("app_id", "appId", 10, 20, "invalid_app_id") ||
      check("login_config_id", "loginConfigId", 10, 20, "invalid_login_config_id") ||
      check("ad_account_id", "adAccountId", 6, 20, "invalid_ad_account_id") ||
      check("catalog_id", "catalogId", 8, 20, "invalid_catalog_id") ||
      check("pixel_id", "pixelId", 8, 20, "invalid_pixel_id");
    if (bad) return { ok: false, error: bad };

    if (input.appSecret && input.appSecret.trim()) {
      if (!/^[a-f0-9]{32}$/i.test(input.appSecret.trim())) return { ok: false, error: "invalid_app_secret" };
      update.app_secret = input.appSecret.trim();
    }
    if (input.systemToken && input.systemToken.trim()) {
      if (!/^EA[A-Za-z0-9]{40,}$/.test(input.systemToken.trim())) return { ok: false, error: "invalid_token" };
      update.system_token = input.systemToken.trim();
    }
    if (input.domainVerification !== undefined) {
      // Accept the whole <meta ...> tag as pasted from Meta, or just its code.
      const raw = str(input.domainVerification);
      const code = (raw.match(/content=["']?([a-z0-9]+)/i)?.[1] ?? raw).trim();
      if (code && !/^[a-z0-9]{10,64}$/i.test(code)) return { ok: false, error: "invalid_domain_code" };
      update.domain_verification = code || null;
    }
    if ("pixel_id" in update) {
      update.pixel_enabled = Boolean(update.pixel_id);
      update.pixel_name = update.pixel_id ? str(cur.pixel_name) || "Pixel" : null;
      // A Conversions API token and a test code are made for one pixel. Kept
      // after the pixel changes, the old pixel's token would be used first and
      // every server event would be refused ("object does not exist").
      if (update.pixel_id !== str(cur.pixel_id)) {
        update.capi_token = null;
        update.test_event_code = null;
      }
    }
    if ("catalog_id" in update && update.catalog_id !== str(cur.catalog_id)) update.catalog_name = null;

    // Server events go on as soon as there is a pixel and a token to send them with.
    const pixel = "pixel_id" in update ? update.pixel_id : cur.pixel_id;
    const token = update.system_token ?? cur.system_token ?? cur.capi_token ?? cur.access_token;
    if (pixel && token) update.capi_enabled = true;
    update.connected = Boolean(pixel || cur.app_dataset_id);

    const { error } = await getServerSupabase().from("meta_connection").update(update).eq("id", "default");
    if (error) return { ok: false, error: /column/i.test(error.message) ? "migration_missing" : error.message };
    invalidateMetaConfig();
    await writeAudit({
      action: "meta.setup_update",
      subject: "meta",
      summary: `Meta settings changed: ${Object.keys(update).filter((k) => !/secret|token/.test(k)).join(", ")}${update.app_secret ? ", app secret" : ""}${update.system_token ? ", system token" : ""}`,
    }).catch(() => {});
    revalidatePath("/channels/meta");
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * For moving to another Meta business: forget every id and token stored in
 * the dashboard. The pixel stops firing on the next page view. Values in the
 * server file (if any) still apply until they are replaced here.
 */
export async function resetMetaSetup(): Promise<R> {
  await requireWrite("channels");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const clear = {
    connected: false,
    app_id: null,
    app_secret: null,
    login_config_id: null,
    ad_account_id: null,
    system_token: null,
    domain_verification: null,
    health: null,
    health_checked_at: null,
    pixel_id: null,
    pixel_name: null,
    pixel_enabled: false,
    capi_token: null,
    capi_enabled: false,
    test_event_code: null,
    catalog_id: null,
    catalog_name: null,
    access_token: null,
    token_expires_at: null,
    fb_user_id: null,
    fb_user_name: null,
    business_id: null,
    business_name: null,
    available: {},
  };
  const { error } = await getServerSupabase().from("meta_connection").update(clear).eq("id", "default");
  if (error) return { ok: false, error: error.message };
  invalidateMetaConfig();
  await writeAudit({ action: "meta.setup_reset", subject: "meta", summary: "All Meta settings cleared (switching business)" }).catch(() => {});
  revalidatePath("/channels/meta");
  return { ok: true, data: undefined };
}

/* ------------------------------------------------------------------ */
/* Check everything                                                    */
/* ------------------------------------------------------------------ */

async function graph(cfg: { graphVersion: string }, path: string, params: Record<string, string>): Promise<{ ok: boolean; j: Record<string, unknown> }> {
  try {
    const r = await fetch(`https://graph.facebook.com/${cfg.graphVersion}/${path}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(15000) });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: r.ok && !j.error, j };
  } catch (e) {
    return { ok: false, j: { error: { message: (e as Error).message } } };
  }
}
const errOf = (j: Record<string, unknown>) => String((j.error as { message?: string } | undefined)?.message ?? "unknown error");

export async function checkMetaSetup(): Promise<R<HealthItem[]>> {
  await requireAdmin("channels");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const cfg = await getMetaConfig();
  const out: HealthItem[] = [];
  const push = (h: HealthItem) => out.push(h);

  // 1. Site address
  const site = publicSiteUrl();
  push(
    /^https:\/\//.test(site)
      ? { key: "site", status: "ok", title: { ar: "عنوان الموقع", en: "Site address" }, detail: site }
      : {
          key: "site",
          status: "fail",
          title: { ar: "عنوان الموقع", en: "Site address" },
          detail: site || "not set",
          fix: { ar: "يجب أن يكون الموقع على https. اطلبي من Claude ضبط NEXT_PUBLIC_SITE_URL.", en: "The site must be on https. Ask Claude to set NEXT_PUBLIC_SITE_URL." },
        },
  );

  // 2. The Meta app
  let appToken = "";
  if (!cfg.appId || !cfg.appSecret) {
    push({
      key: "app",
      status: "warn",
      title: { ar: "تطبيق ميتا", en: "Meta app" },
      detail: "App ID / App secret not entered",
      fix: { ar: "مطلوب فقط لزر «الاتصال بفيسبوك». البكسل والأحداث والإعلانات تعمل بدونه.", en: "Only needed for “Connect with Facebook”. Pixel, events and ads work without it." },
    });
  } else {
    const t = await graph(cfg, "oauth/access_token", { client_id: cfg.appId, client_secret: cfg.appSecret, grant_type: "client_credentials" });
    if (!t.ok) {
      push({
        key: "app",
        status: "fail",
        title: { ar: "تطبيق ميتا", en: "Meta app" },
        detail: errOf(t.j),
        fix: { ar: "App ID أو App secret غير صحيح. انسخيهما من developers.facebook.com ← التطبيق ← Settings ← Basic.", en: "App ID or App secret is wrong. Copy both from developers.facebook.com → your app → Settings → Basic." },
      });
    } else {
      appToken = String(t.j.access_token ?? "");
      const a = await graph(cfg, cfg.appId, { fields: "name", access_token: appToken });
      push({ key: "app", status: "ok", title: { ar: "تطبيق ميتا", en: "Meta app" }, detail: `${String(a.j.name ?? "app")} (${cfg.appId})` });
    }
  }

  // 3. The token everything server-side uses
  const token = cfg.systemToken || cfg.capiToken;
  let scopes: string[] = [];
  if (!token) {
    push({
      key: "token",
      status: "fail",
      title: { ar: "رمز الوصول (System User)", en: "Access token (System User)" },
      detail: "no token",
      fix: {
        ar: "Business settings ← Users ← System users ← Generate new token، مع الصلاحيات: ads_read, ads_management, catalog_management, business_management.",
        en: "Business settings → Users → System users → Generate new token, with: ads_read, ads_management, catalog_management, business_management.",
      },
    });
  } else if (appToken) {
    const d = await graph(cfg, "debug_token", { input_token: token, access_token: appToken });
    const data = (d.j.data ?? {}) as { is_valid?: boolean; expires_at?: number; scopes?: string[]; app_id?: string; error?: { message?: string } };
    scopes = data.scopes ?? [];
    if (!d.ok || !data.is_valid) {
      push({
        key: "token",
        status: "fail",
        title: { ar: "رمز الوصول", en: "Access token" },
        detail: data.error?.message || errOf(d.j),
        fix: { ar: "الرمز منتهي أو أُلغي. أنشئي رمزاً جديداً للـ System User والصقيه هنا.", en: "The token expired or was revoked. Generate a new System User token and paste it here." },
      });
    } else {
      const never = !data.expires_at;
      const need = ["ads_read", "catalog_management", "business_management"];
      const missing = need.filter((x) => !scopes.includes(x));
      push({
        key: "token",
        status: missing.length ? "warn" : never ? "ok" : "warn",
        title: { ar: "رمز الوصول", en: "Access token" },
        detail: `${never ? "never expires" : "expires " + new Date((data.expires_at ?? 0) * 1000).toISOString().slice(0, 10)} · ${scopes.join(", ") || "no scopes"}`,
        fix: missing.length
          ? { ar: `صلاحيات ناقصة: ${missing.join(", ")}. أعيدي إنشاء الرمز واختاريها.`, en: `Missing permissions: ${missing.join(", ")}. Generate the token again and tick them.` }
          : never
            ? undefined
            : { ar: "هذا رمز شخصي سينتهي. رمز الـ System User لا ينتهي.", en: "This is a personal token that will expire. A System User token does not." },
      });
    }
  } else {
    const me = await graph(cfg, "me", { fields: "id,name", access_token: token });
    push(
      me.ok
        ? { key: "token", status: "ok", title: { ar: "رمز الوصول", en: "Access token" }, detail: `works (${String(me.j.name ?? me.j.id)}) · add the App ID + secret to see its permissions and expiry` }
        : { key: "token", status: "fail", title: { ar: "رمز الوصول", en: "Access token" }, detail: errOf(me.j), fix: { ar: "أنشئي رمزاً جديداً.", en: "Generate a new token." } },
    );
  }

  // 4. Pixel (dataset)
  if (!cfg.pixelId) {
    push({
      key: "pixel",
      status: "fail",
      title: { ar: "البكسل", en: "Pixel (dataset)" },
      detail: "no pixel id",
      fix: { ar: "Events Manager ← Data sources ← اختاري البكسل ← انسخي رقم الـ ID.", en: "Events Manager → Data sources → pick the pixel → copy its ID." },
    });
  } else if (cfg.appId && cfg.pixelId === cfg.appId) {
    // Meta lists an app as a data source too, with the app's id: an easy mix-up.
    push({
      key: "pixel",
      status: "fail",
      title: { ar: "البكسل", en: "Pixel (dataset)" },
      detail: `${cfg.pixelId} is the App ID, not a website pixel`,
      fix: {
        ar: "استخدمي رقم بكسل الموقع: Events Manager ← Data sources ← البكسل من نوع Web (ليس التطبيق).",
        en: "Use the website pixel's ID: Events Manager → Data sources → the Web pixel (not the app).",
      },
    });
  } else if (token) {
    const p = await graph(cfg, cfg.pixelId, { fields: "name,last_fired_time,is_unavailable", access_token: token });
    push(
      p.ok
        ? {
            key: "pixel",
            status: "ok",
            title: { ar: "البكسل", en: "Pixel (dataset)" },
            detail: `${String(p.j.name ?? "")} (${cfg.pixelId}) · last event ${p.j.last_fired_time ? String(p.j.last_fired_time).slice(0, 16).replace("T", " ") : "never"}`,
          }
        : {
            key: "pixel",
            status: "fail",
            title: { ar: "البكسل", en: "Pixel (dataset)" },
            detail: errOf(p.j),
            fix: { ar: "أضيفي البكسل للـ System User: Business settings ← Data sources ← Datasets ← Assign people.", en: "Give the System User the pixel: Business settings → Data sources → Datasets → Assign people." },
          },
    );
  }

  // 5. Server events (Conversions API)
  if (cfg.pixelId && token) {
    if (cfg.testEventCode) {
      try {
        await sendConversionEvent(
          cfg.pixelId,
          cfg.capiToken || token,
          { event_name: "PageView", event_id: `check-${Date.now()}`, action_source: "website", event_source_url: `${site}/shop`, user_data: { client_user_agent: "Store setup check", client_ip_address: "127.0.0.1" } },
          cfg.testEventCode,
        );
        push({ key: "capi", status: cfg.capiEnabled ? "ok" : "warn", title: { ar: "أحداث الخادم (CAPI)", en: "Server events (CAPI)" }, detail: `test PageView accepted (code ${cfg.testEventCode})${cfg.capiEnabled ? "" : " · but server events are switched off"}` });
      } catch (e) {
        push({ key: "capi", status: "fail", title: { ar: "أحداث الخادم (CAPI)", en: "Server events (CAPI)" }, detail: (e as Error).message, fix: { ar: "الرمز لا يملك صلاحية على هذا البكسل.", en: "The token has no access to this pixel." } });
      }
    } else {
      push({
        key: "capi",
        status: cfg.capiEnabled ? "ok" : "warn",
        title: { ar: "أحداث الخادم (CAPI)", en: "Server events (CAPI)" },
        detail: cfg.capiEnabled ? "on" : "off",
        fix: { ar: "لإرسال حدث تجريبي: انسخي Test code من Events Manager ← Test events والصقيه في قسم الموقع بالأسفل.", en: "To send a test event: copy the Test code from Events Manager → Test events into the Website section below." },
      });
    }
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    const { data: errs } = await getServerSupabase().from("meta_events").select("event_name,response,created_at").eq("status", "error").gte("created_at", since).order("created_at", { ascending: false }).limit(1);
    const { count: okCount } = await getServerSupabase().from("meta_events").select("id", { count: "exact", head: true }).eq("status", "sent").gte("created_at", since);
    if (errs?.length) {
      const msg = String(((errs[0].response as { error?: string }) ?? {}).error ?? "");
      push({ key: "capi_errors", status: "warn", title: { ar: "أخطاء آخر ٢٤ ساعة", en: "Errors in the last 24h" }, detail: `${errs[0].event_name}: ${msg}`.slice(0, 300) });
    } else {
      push({ key: "capi_errors", status: "ok", title: { ar: "أحداث آخر ٢٤ ساعة", en: "Events in the last 24h" }, detail: `${okCount ?? 0} sent, no errors` });
    }
  }

  // 6. Catalog
  if (!cfg.catalogId) {
    push({
      key: "catalog",
      status: "warn",
      title: { ar: "كتالوج المنتجات", en: "Product catalog" },
      detail: "no catalog id",
      fix: { ar: "Commerce Manager ← أنشئي كتالوج ← Data sources ← Data feed ← Scheduled ← الصقي رابط الكتالوج من الأعلى. ثم الصقي رقم الكتالوج هنا.", en: "Commerce Manager → create a catalog → Data sources → Data feed → Scheduled → paste the catalog feed link above. Then paste the catalog ID here." },
    });
  } else if (token) {
    const c = await graph(cfg, cfg.catalogId, { fields: "name,product_count", access_token: token });
    push(
      c.ok
        ? { key: "catalog", status: "ok", title: { ar: "كتالوج المنتجات", en: "Product catalog" }, detail: `${String(c.j.name ?? "")} · ${String(c.j.product_count ?? 0)} products` }
        : { key: "catalog", status: "fail", title: { ar: "كتالوج المنتجات", en: "Product catalog" }, detail: errOf(c.j), fix: { ar: "أضيفي الكتالوج للـ System User (Business settings ← Data sources ← Catalogs ← Assign people).", en: "Give the System User the catalog (Business settings → Data sources → Catalogs → Assign people)." } },
    );
  }

  // 7. Ad account
  if (!cfg.adAccountId) {
    push({
      key: "ads",
      status: "warn",
      title: { ar: "الحساب الإعلاني", en: "Ad account" },
      detail: "no ad account id",
      fix: { ar: "Business settings ← Accounts ← Ad accounts ← انسخي رقم الحساب.", en: "Business settings → Accounts → Ad accounts → copy the account ID." },
    });
  } else if (token) {
    const a = await graph(cfg, `act_${cfg.adAccountId}`, { fields: "name,account_status,currency,timezone_name", access_token: token });
    const active = Number(a.j.account_status) === 1;
    push(
      a.ok
        ? {
            key: "ads",
            status: active ? "ok" : "warn",
            title: { ar: "الحساب الإعلاني", en: "Ad account" },
            detail: `${String(a.j.name ?? "")} · ${String(a.j.currency ?? "")} · ${String(a.j.timezone_name ?? "")}${active ? "" : ` · status ${String(a.j.account_status)}`}`,
            fix: active ? undefined : { ar: "الحساب غير نشط (تحققي من طريقة الدفع أو القيود).", en: "The account isn't active (check its payment method or restrictions)." },
          }
        : { key: "ads", status: "fail", title: { ar: "الحساب الإعلاني", en: "Ad account" }, detail: errOf(a.j), fix: { ar: "أضيفي الحساب الإعلاني للـ System User مع صلاحية View performance على الأقل.", en: "Give the System User the ad account, with at least “View performance”." } },
    );
    if (a.ok && cfg.pixelId && String(a.j.currency ?? "") && String(a.j.currency) !== "EGP")
      push({ key: "currency", status: "warn", title: { ar: "عملة الحساب الإعلاني", en: "Ad account currency" }, detail: `${String(a.j.currency)} (the store reports EGP)`, fix: { ar: "مقبول، لكن العائد على الإنفاق سيظهر بعملتين.", en: "Allowed, but return on ad spend will mix two currencies." } });
  }

  // 8. Domain verification
  push(
    cfg.domainVerification
      ? { key: "domain", status: "ok", title: { ar: "توثيق النطاق", en: "Domain verification" }, detail: `meta tag is on every page (${cfg.domainVerification.slice(0, 6)}…). Press “Verify” in Meta.` }
      : {
          key: "domain",
          status: "warn",
          title: { ar: "توثيق النطاق", en: "Domain verification" },
          detail: "not set",
          fix: { ar: "Business settings ← Brand safety ← Domains ← Add ← Meta-tag ← انسخي الكود والصقيه هنا.", en: "Business settings → Brand safety → Domains → Add → Meta-tag → copy the code and paste it here." },
        },
  );

  await getServerSupabase().from("meta_connection").update({ health: out, health_checked_at: new Date().toISOString() }).eq("id", "default");
  return { ok: true, data: out };
}
