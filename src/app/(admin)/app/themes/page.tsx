"use client";

import { useEffect, useState } from "react";
import { useI18n, type DictKey } from "@/lib/i18n";
import type { Brand, ThemeRow } from "@/lib/app-brands";
import { isBadBundleId } from "@/lib/app-brands";
import { APP_PRESETS, PRESET_KEYS, type PresetKey } from "@/lib/app-theme-presets";
import {
  addBrand,
  addTheme,
  loadAppThemes,
  makeDefaultBrand,
  publishAppTheme,
  removeAppTheme,
  removeBrand,
  renameAppBrand,
  renameAppTheme,
  setAppBundleId,
} from "./actions";
import { PageHeader } from "@/components/page-header";
import { Card, Badge } from "@/components/ui";
import { IcPlus, IcTheme, IcEye, IcTrash, IcCode, IcAlert, IcMobile } from "@/components/icons";

/**
 * App → Themes.
 *
 * Two levels, laid out as two levels: each app is a section, and its themes
 * are rows inside it. The website side has had this since 0003; the app side
 * had one of each until 0094, which is why this screen is new rather than an
 * extra tab on the editor.
 *
 * The editor itself stays where it is, at /app/theme, and takes ?theme=<id>.
 * Customize is a link rather than a nested route for exactly that reason: the
 * editor is four and a half thousand lines and moving it is the one change
 * here that could break something a merchant uses every day.
 */

/**
 * The refusals, in words.
 *
 * Each one is a rule from `@/lib/app-brands` rather than a failure, so it is
 * worth saying why: "this is the only app" is a sentence, "last_brand" is not.
 */
const ERRORS: Record<string, DictKey> = {
  last_brand: "app_brand_err_last",
  default_brand: "app_brand_err_default",
  live_theme: "app_theme_err_live",
  last_theme: "app_theme_err_last",
  bad_bundle_id: "app_bundle_err",
  migration_missing: "app_brands_migration_missing",
};

export default function AppThemesPage() {
  const { t, lang } = useI18n();
  const ar = lang === "ar";

  const [brands, setBrands] = useState<Brand[]>([]);
  const [themes, setThemes] = useState<ThemeRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function load() {
    const res = await loadAppThemes();
    if (res.ok) {
      setBrands(res.data.brands);
      setThemes(res.data.themes);
      setError(null);
    } else {
      setError(res.error);
    }
    setLoading(false);
  }
  useEffect(() => {
    load();
  }, []);

  /** Every action answers the same way, so every call site reads the same. */
  async function run(key: string, fn: () => Promise<{ ok: boolean; error?: string }>) {
    setBusy(key);
    setError(null);
    const res = await fn();
    setBusy(null);
    if (!res.ok) {
      const code = String(res.error ?? "");
      setError(ERRORS[code] ? t(ERRORS[code]) : code);
      return false;
    }
    await load();
    return true;
  }

  function onAddBrand() {
    const name = window.prompt(ar ? "اسم التطبيق الجديد" : "Name of the new app", "");
    if (!name?.trim()) return;
    run("add-brand", () => addBrand(name.trim(), null));
  }

  /**
   * A new app that starts as the preset's brand rather than as a copy of this
   * one. The name is offered, not demanded: a second brand already has a name.
   */
  function onAddPresetBrand(key: PresetKey) {
    const suggested = APP_PRESETS[key][ar ? "ar" : "en"];
    const name = window.prompt(ar ? "اسم التطبيق الجديد" : "Name of the new app", suggested);
    if (!name?.trim()) return;
    run("add-brand", () => addBrand(name.trim(), key));
  }

  function onRenameBrand(b: Brand) {
    const name = window.prompt(ar ? "اسم التطبيق" : "App name", b.name);
    if (!name?.trim() || name.trim() === b.name) return;
    run(`brand:${b.id}`, () => renameAppBrand(b.id, name.trim()));
  }

  function onBundleId(b: Brand) {
    const value = window.prompt(t("app_bundle_id_hint"), b.bundleId ?? "");
    if (value === null) return;
    const trimmed = value.trim();
    // Said before the round trip as well as after it: the server refuses the
    // same input, and hearing it immediately is the difference between a typo
    // and a mystery.
    if (isBadBundleId(trimmed)) {
      setError(t("app_bundle_err"));
      return;
    }
    run(`brand:${b.id}`, () => setAppBundleId(b.id, trimmed));
  }

  function onDeleteBrand(b: Brand) {
    if (!window.confirm(t("delete_app_confirm"))) return;
    run(`brand:${b.id}`, () => removeBrand(b.id));
  }

  function onRenameTheme(th: ThemeRow) {
    const name = window.prompt(t("theme_name"), th.name);
    if (!name?.trim() || name.trim() === th.name) return;
    run(`theme:${th.id}`, () => renameAppTheme(th.id, name.trim()));
  }

  function onDeleteTheme(th: ThemeRow) {
    if (!window.confirm(t("delete_app_theme_confirm"))) return;
    run(`theme:${th.id}`, () => removeAppTheme(th.id));
  }

  return (
    <>
      <PageHeader
        title={t("nav_app_theme")}
        subtitle={t("app_themes_subtitle")}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              className="btn-primary disabled:opacity-60"
              onClick={onAddBrand}
              disabled={busy === "add-brand"}
            >
              <IcPlus className="h-4 w-4" /> {t("add_app")}
            </button>
            {/*
              One button per ready-made brand, rather than a picker nobody
              opens. "Add app" copies what this shop already shows, which is
              right for a second theme and wrong for a second brand.
            */}
            {PRESET_KEYS.map((key) => (
              <button
                key={key}
                className="btn-outline disabled:opacity-60"
                onClick={() => onAddPresetBrand(key)}
                disabled={busy === "add-brand"}
                title={t("app_preset_hint")}
              >
                <IcPlus className="h-4 w-4" /> {APP_PRESETS[key][ar ? "ar" : "en"]}
              </button>
            ))}
          </div>
        }
      />

      {error && (
        <Card className="mb-4 flex items-center gap-3 bg-amber-50/60 p-3.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface text-amber-600 shadow-card">
            <IcAlert className="h-4 w-4" />
          </span>
          <span className="text-sm font-medium text-amber-800">{error}</span>
        </Card>
      )}

      {loading ? (
        <Card className="p-12 text-center text-sm text-ink-soft">{t("loading")}</Card>
      ) : (
        <div className="flex flex-col gap-5">
          {brands.map((b) => {
            const mine = themes.filter((th) => th.appId === b.id);
            return (
              <Card key={b.id} className="overflow-hidden">
                {/* ---- the app ---- */}
                <div className="flex flex-wrap items-center gap-3 border-b border-line bg-surface-page/60 p-4">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                    <IcMobile className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="truncate font-bold text-ink">{b.name}</h3>
                      {b.isDefault && (
                        <Badge className="bg-brand-50 text-brand-700">
                          {t("app_default_brand")}
                        </Badge>
                      )}
                    </div>
                    <p className="mt-0.5 truncate text-xs text-ink-soft">
                      {t("app_bundle_id")}: {b.bundleId ?? (ar ? "تلقائي" : "auto")}
                    </p>
                  </div>
                  <div className="ms-auto flex flex-wrap items-center gap-2">
                    <button
                      className="btn-outline h-8 px-3 text-xs"
                      onClick={() => run(`brand:${b.id}`, () => addTheme(b.id, null))}
                      disabled={busy === `brand:${b.id}`}
                    >
                      <IcPlus className="h-3.5 w-3.5" /> {t("add_app_theme")}
                    </button>
                    {PRESET_KEYS.map((key) => (
                      <button
                        key={key}
                        className="btn-ghost h-8 px-2 text-xs"
                        onClick={() => run(`brand:${b.id}`, () => addTheme(b.id, key))}
                        disabled={busy === `brand:${b.id}`}
                        title={t("app_preset_hint")}
                      >
                        <IcPlus className="h-3.5 w-3.5" /> {APP_PRESETS[key][ar ? "ar" : "en"]}
                      </button>
                    ))}
                    <button className="btn-ghost h-8 px-2 text-xs" onClick={() => onRenameBrand(b)}>
                      {t("rename")}
                    </button>
                    <button className="btn-ghost h-8 px-2 text-xs" onClick={() => onBundleId(b)}>
                      {t("app_bundle_id")}
                    </button>
                    {!b.isDefault && (
                      <button
                        className="btn-ghost h-8 px-2 text-xs"
                        onClick={() => run(`brand:${b.id}`, () => makeDefaultBrand(b.id))}
                        disabled={busy === `brand:${b.id}`}
                      >
                        {t("app_make_default")}
                      </button>
                    )}
                    {/* Hidden for the two cases the server refuses anyway: the
                        last app, and the default one. The guard is there, not
                        here — this only avoids offering a button that cannot
                        work. */}
                    {!b.isDefault && brands.length > 1 && (
                      <button
                        className="btn-ghost h-8 px-2 text-xs text-rose-600 hover:bg-rose-50 disabled:opacity-60"
                        onClick={() => onDeleteBrand(b)}
                        disabled={busy === `brand:${b.id}`}
                      >
                        <IcTrash className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* ---- its themes ---- */}
                {mine.length === 0 ? (
                  <div className="p-6 text-center text-sm text-ink-soft">{t("no_app_themes")}</div>
                ) : (
                  <ul className="divide-y divide-line">
                    {mine.map((th) => (
                      <li key={th.id} className="flex flex-wrap items-center gap-3 p-4">
                        <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-surface-page text-ink-soft">
                          <IcTheme className="h-4 w-4" />
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-semibold text-ink">{th.name}</span>
                            <Badge
                              className={
                                th.isLive
                                  ? "bg-emerald-50 text-emerald-700"
                                  : "bg-slate-100 text-slate-600"
                              }
                            >
                              {th.isLive ? t("app_theme_live") : t("app_theme_draft")}
                            </Badge>
                          </div>
                        </div>
                        <div className="ms-auto flex flex-wrap items-center gap-2">
                          {!th.isLive && (
                            <button
                              className="btn-primary h-8 px-3 text-xs disabled:opacity-60"
                              onClick={() => run(`theme:${th.id}`, () => publishAppTheme(th.id))}
                              disabled={busy === `theme:${th.id}`}
                            >
                              {t("publish")}
                            </button>
                          )}
                          <a
                            className="btn-outline h-8 px-3 text-xs"
                            href={`/app/theme?theme=${encodeURIComponent(th.id)}`}
                          >
                            <IcTheme className="h-3.5 w-3.5" /> {t("app_theme_customize")}
                          </a>
                          {/* The preview reaches the storefront only through
                              fetch, so a draft is shown by naming it on the
                              endpoint rather than by handing the page a
                              theme. */}
                          <a
                            className="btn-ghost h-8 px-2 text-xs"
                            href={`/app-preview?app=${encodeURIComponent(b.id)}&theme=${encodeURIComponent(th.id)}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <IcEye className="h-3.5 w-3.5" /> {t("preview")}
                          </a>
                          <a
                            className="btn-ghost h-8 px-2 text-xs"
                            href={`/app/theme/code?theme=${encodeURIComponent(th.id)}`}
                          >
                            <IcCode className="h-3.5 w-3.5" /> {ar ? "كود" : "Code"}
                          </a>
                          <button
                            className="btn-ghost h-8 px-2 text-xs"
                            onClick={() => onRenameTheme(th)}
                          >
                            {t("rename")}
                          </button>
                          {!th.isLive && mine.length > 1 && (
                            <button
                              className="btn-ghost h-8 px-2 text-xs text-rose-600 hover:bg-rose-50 disabled:opacity-60"
                              onClick={() => onDeleteTheme(th)}
                              disabled={busy === `theme:${th.id}`}
                            >
                              <IcTrash className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}
