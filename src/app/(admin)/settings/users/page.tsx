"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/lib/i18n";
import {
  ROLES,
  ROLE_HINTS,
  ROLE_LABELS,
  SECTIONS,
  SECTION_HINTS,
  SECTION_LABELS,
  DEFAULT_STAFF_SECTIONS,
  type Role,
  type Section,
} from "@/lib/permissions";
import {
  addMember,
  editMember,
  loadUsers,
  newPasswordSuggestion,
  removeMember,
  resetMemberPassword,
  setMemberActive,
  type MemberView,
} from "./actions";
import { PageHeader } from "@/components/page-header";
import { Card, Badge } from "@/components/ui";
import { IcPlus, IcTrash, IcAlert, IcCustomers, IcLock } from "@/components/icons";

/**
 * Settings → Users and permissions.
 *
 * Two levels, as the model has: a member has a role, and a role either means
 * "everything" (owner, admin) or "the sections ticked below" (staff, limited).
 * The ticks appear only for the two roles they mean something for, because a
 * grid of twelve checkboxes that is ignored is worse than no grid.
 *
 * Nothing here is the security. Every button's action starts with
 * requireOwner() and re-checks the same rules from @/lib/permissions; this
 * screen hides what would be refused so that the dashboard is not full of
 * things that answer "no permission" when clicked.
 */

const ERRORS: Record<string, { ar: string; en: string }> = {
  username_short: { ar: "اسم المستخدم قصير (٣ أحرف على الأقل).", en: "That username is too short (3 characters or more)." },
  username_long: { ar: "اسم المستخدم طويل جداً.", en: "That username is too long." },
  username_chars: { ar: "حروف إنجليزية صغيرة وأرقام و . _ - فقط.", en: "Use lower-case letters, digits and . _ - only." },
  username_taken: { ar: "اسم المستخدم مستخدم بالفعل.", en: "That username is already taken." },
  username_is_owner: { ar: "ده اسم مستخدم المالك الأساسي للمتجر.", en: "That is the main owner's username." },
  password_short: { ar: "كلمة المرور لازم تكون ١٠ أحرف على الأقل.", en: "The password needs at least 10 characters." },
  password_long: { ar: "كلمة المرور طويلة جداً.", en: "That password is too long." },
  password_weak: { ar: "كلمة المرور لازم تحتوي على حروف وأرقام.", en: "The password needs letters and numbers." },
  name_required: { ar: "اكتبي اسم العضو.", en: "Give the member a name." },
  bad_role: { ar: "دور غير معروف.", en: "That is not a role." },
  user_not_found: { ar: "العضو مش موجود.", en: "That member no longer exists." },
  last_owner: { ar: "ده آخر مالك للمتجر — لازم يفضل مالك واحد على الأقل.", en: "This is the last owner — the store must keep at least one." },
  self_role: { ar: "مش ممكن تغيّري دورك بنفسك.", en: "You cannot change your own role." },
  self_sections: { ar: "مش ممكن تغيّري صلاحياتك بنفسك.", en: "You cannot change your own permissions." },
  self_disable: { ar: "مش ممكن توقفي حسابك بنفسك.", en: "You cannot disable your own account." },
  self_delete: { ar: "مش ممكن تحذفي حسابك بنفسك.", en: "You cannot delete your own account." },
  not_allowed: { ar: "ليس لديكِ صلاحية لهذا.", en: "You do not have permission for this." },
  not_authorised: { ar: "لازم تسجلي الدخول.", en: "Please sign in." },
};

type Draft = {
  username: string;
  name: string;
  email: string;
  role: Role;
  sections: Section[];
  password: string;
};

const EMPTY_DRAFT: Draft = {
  username: "",
  name: "",
  email: "",
  role: "staff",
  sections: [...DEFAULT_STAFF_SECTIONS],
  password: "",
};

/** Only staff and limited are given particular sections; the rest get all. */
function picksSections(role: Role): boolean {
  return role === "staff" || role === "limited";
}

export default function UsersPage() {
  const { lang } = useI18n();
  const ar = lang === "ar";

  const [members, setMembers] = useState<MemberView[]>([]);
  const [envOwner, setEnvOwner] = useState("");
  const [migrationMissing, setMigrationMissing] = useState(false);
  const [meId, setMeId] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [editing, setEditing] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Draft>(EMPTY_DRAFT);
  /** Shown once, right after it is set. Never read back from the database. */
  const [shownPassword, setShownPassword] = useState<{ username: string; password: string } | null>(null);

  async function load() {
    const res = await loadUsers();
    if (res.ok) {
      setMembers(res.data.members);
      setEnvOwner(res.data.environmentOwner);
      setMigrationMissing(res.data.migrationMissing);
      setMeId(res.data.me.id);
      setError(null);
    } else {
      setError(say(res.error));
    }
    setLoading(false);
  }
  useEffect(() => {
    load();
  }, []);

  function say(code: string): string {
    const known = ERRORS[code];
    return known ? (ar ? known.ar : known.en) : code;
  }

  async function run(key: string, fn: () => Promise<{ ok: boolean; error?: string }>) {
    setBusy(key);
    setError(null);
    const res = await fn();
    setBusy(null);
    if (!res.ok) {
      setError(say(String(res.error ?? "")));
      return false;
    }
    await load();
    return true;
  }

  async function onSuggest(into: "add" | "edit") {
    const res = await newPasswordSuggestion();
    if (!res.ok) return;
    if (into === "add") setDraft((d) => ({ ...d, password: res.data.password }));
    else setEditDraft((d) => ({ ...d, password: res.data.password }));
  }

  async function onAdd() {
    setBusy("add");
    setError(null);
    const res = await addMember({
      username: draft.username,
      name: draft.name,
      email: draft.email || null,
      role: draft.role,
      sections: draft.sections,
      password: draft.password,
    });
    setBusy(null);
    if (!res.ok) {
      setError(say(res.error));
      return;
    }
    setShownPassword({ username: draft.username.trim().toLowerCase(), password: draft.password });
    setDraft(EMPTY_DRAFT);
    setAdding(false);
    await load();
  }

  function startEdit(m: MemberView) {
    setEditing(m.id);
    setEditDraft({
      username: m.username,
      name: m.name,
      email: m.email ?? "",
      role: m.role,
      sections: m.sections.length ? m.sections : [...DEFAULT_STAFF_SECTIONS],
      password: "",
    });
  }

  async function onSaveEdit(m: MemberView) {
    const ok = await run(`m:${m.id}`, () =>
      editMember({
        id: m.id,
        name: editDraft.name,
        email: editDraft.email || null,
        // Your own role and sections are never sent: the server refuses them
        // anyway, and sending them would mean the only thing standing between
        // a member and their own permissions is a disabled input.
        role: m.isSelf ? undefined : editDraft.role,
        sections: m.isSelf ? undefined : picksSections(editDraft.role) ? editDraft.sections : [],
      }),
    );
    if (ok) setEditing(null);
  }

  async function onReset(m: MemberView) {
    if (!window.confirm(ar
      ? `إعادة تعيين كلمة مرور ${m.username}؟ هيتم تسجيل خروجه من كل الأجهزة فوراً.`
      : `Reset ${m.username}'s password? They will be signed out everywhere at once.`)) return;
    setBusy(`m:${m.id}`);
    setError(null);
    const res = await resetMemberPassword(m.id, null);
    setBusy(null);
    if (!res.ok) {
      setError(say(res.error));
      return;
    }
    setShownPassword({ username: m.username, password: res.data.password });
    await load();
  }

  function onDelete(m: MemberView) {
    if (!window.confirm(ar
      ? `حذف ${m.username} نهائياً؟`
      : `Permanently remove ${m.username}?`)) return;
    run(`m:${m.id}`, () => removeMember(m.id));
  }

  const input =
    "h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink outline-none transition focus:border-brand-600 focus:ring-1 focus:ring-brand-600";

  return (
    <>
      <PageHeader
        title={ar ? "المستخدمون والصلاحيات" : "Users and permissions"}
        subtitle={
          ar
            ? "مين يقدر يدخل لوحة التحكم، وأي أقسام يشوف"
            : "Who can sign in to the dashboard, and which parts of it they see"
        }
        actions={
          <button className="btn-primary disabled:opacity-60" onClick={() => setAdding((v) => !v)} disabled={migrationMissing}>
            <IcPlus className="h-4 w-4" /> {ar ? "إضافة عضو" : "Add member"}
          </button>
        }
      />

      {migrationMissing && (
        <Card className="mb-4 flex items-start gap-3 bg-amber-50/60 p-3.5">
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface text-amber-600 shadow-card">
            <IcAlert className="h-4 w-4" />
          </span>
          <div className="text-sm text-amber-800">
            <div className="font-semibold">
              {ar ? "لازم تشغّلي الترحيل 0103 على السيرفر الأول" : "Run migration 0103 on the server first"}
            </div>
            <p className="mt-1 leading-6">
              {ar
                ? "الجدول اللي بيحفظ الحسابات لسه مش موجود. الدخول بحساب المالك الأساسي شغال عادي لحد ما تشغّليه."
                : "The table that holds the accounts is not there yet. The main owner's sign-in keeps working until you run it."}
            </p>
          </div>
        </Card>
      )}

      {error && (
        <Card className="mb-4 flex items-center gap-3 bg-rose-50 p-3.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface text-rose-600 shadow-card">
            <IcAlert className="h-4 w-4" />
          </span>
          <span className="text-sm font-medium text-rose-800">{error}</span>
        </Card>
      )}

      {/* The one place a password is ever shown. It was generated a moment ago
          and is not stored in a readable form, so this is the only chance to
          read it — which is why it says so. */}
      {shownPassword && (
        <Card className="mb-4 border-emerald-200 bg-emerald-50 p-4">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface text-emerald-700 shadow-card">
              <IcLock className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-emerald-900">
                {ar ? `كلمة المرور المؤقتة لـ ${shownPassword.username}` : `Temporary password for ${shownPassword.username}`}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <code className="select-all rounded-lg bg-surface px-3 py-2 text-base font-semibold tracking-wide text-ink shadow-card" dir="ltr">
                  {shownPassword.password}
                </code>
                <button
                  className="btn-outline h-9 px-3 text-xs"
                  onClick={() => navigator.clipboard?.writeText(shownPassword.password)}
                >
                  {ar ? "نسخ" : "Copy"}
                </button>
                <button className="btn-ghost h-9 px-3 text-xs" onClick={() => setShownPassword(null)}>
                  {ar ? "تم" : "Done"}
                </button>
              </div>
              <p className="mt-2 text-sm leading-6 text-emerald-900">
                {ar
                  ? "ابعتيها له دلوقتي — مش هتظهر تاني. هيتطلب منه يغيّرها أول ما يدخل."
                  : "Pass it on now — it will not be shown again. They will be asked to change it at their first sign-in."}
              </p>
            </div>
          </div>
        </Card>
      )}

      {/* ---- add ---- */}
      {adding && !migrationMissing && (
        <Card className="mb-5 p-5">
          <h3 className="mb-4 font-bold text-ink">{ar ? "عضو جديد" : "New member"}</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-ink-soft">{ar ? "الاسم" : "Name"}</span>
              <input className={input} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-ink-soft">{ar ? "اسم المستخدم" : "Username"}</span>
              <input className={input} dir="ltr" value={draft.username} onChange={(e) => setDraft({ ...draft, username: e.target.value })} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-ink-soft">{ar ? "البريد (اختياري)" : "Email (optional)"}</span>
              <input className={input} dir="ltr" type="email" value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-ink-soft">{ar ? "الدور" : "Role"}</span>
              <select
                className={input}
                value={draft.role}
                onChange={(e) => setDraft({ ...draft, role: e.target.value as Role })}
              >
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r][ar ? "ar" : "en"]}
                  </option>
                ))}
              </select>
            </label>
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-xs font-medium text-ink-soft">
                {ar ? "كلمة المرور المؤقتة" : "Temporary password"}
              </span>
              <div className="flex gap-2">
                <input className={input} dir="ltr" value={draft.password} onChange={(e) => setDraft({ ...draft, password: e.target.value })} />
                <button className="btn-outline h-10 shrink-0 px-3 text-xs" onClick={() => onSuggest("add")}>
                  {ar ? "اقترحي واحدة" : "Suggest one"}
                </button>
              </div>
            </label>
          </div>

          <p className="mt-2 text-xs leading-5 text-ink-soft">{ROLE_HINTS[draft.role][ar ? "ar" : "en"]}</p>

          {picksSections(draft.role) && (
            <SectionPicker
              ar={ar}
              value={draft.sections}
              onChange={(sections) => setDraft({ ...draft, sections })}
            />
          )}

          <div className="mt-4 flex gap-2">
            <button className="btn-primary disabled:opacity-60" onClick={onAdd} disabled={busy === "add"}>
              {ar ? "إضافة" : "Add member"}
            </button>
            <button className="btn-ghost" onClick={() => { setAdding(false); setDraft(EMPTY_DRAFT); }}>
              {ar ? "إلغاء" : "Cancel"}
            </button>
          </div>
        </Card>
      )}

      {/* ---- the owner in the server's settings ---- */}
      {envOwner && (
        <Card className="mb-5 flex flex-wrap items-center gap-3 p-4">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
            <IcLock className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold text-ink" dir="ltr">{envOwner}</span>
              <Badge className="bg-brand-50 text-brand-700">{ROLE_LABELS.owner[ar ? "ar" : "en"]}</Badge>
            </div>
            <p className="mt-0.5 text-xs leading-5 text-ink-soft">
              {ar
                ? "حساب المالك الأساسي، محفوظ في إعدادات السيرفر — مش ممكن يتوقف ولا يتحذف من هنا، وده اللي بيضمن إنك مش هتتقفلي بره لوحتك."
                : "The main owner, kept in the server's settings — it cannot be disabled or removed from here, which is what makes it the way back in."}
            </p>
          </div>
        </Card>
      )}

      {/* ---- members ---- */}
      {loading ? (
        <Card className="p-12 text-center text-sm text-ink-soft">{ar ? "جارٍ التحميل…" : "Loading…"}</Card>
      ) : members.length === 0 ? (
        <Card className="flex flex-col items-center gap-3 py-16 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-brand-600">
            <IcCustomers className="h-6 w-6" />
          </span>
          <div>
            <div className="font-semibold text-ink">{ar ? "لا يوجد أعضاء بعد" : "No members yet"}</div>
            <p className="mt-1 text-sm text-ink-soft">
              {ar ? "أضيفي عضواً ليقدر يدخل لوحة التحكم باسمه وكلمة مروره." : "Add a member so they can sign in with their own username and password."}
            </p>
          </div>
        </Card>
      ) : (
        <div className="flex flex-col gap-3">
          {members.map((m) => (
            <Card key={m.id} className="overflow-hidden">
              <div className="flex flex-wrap items-center gap-3 p-4">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-surface-page font-semibold text-ink-soft">
                  {(m.name || m.username).charAt(0).toUpperCase()}
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-bold text-ink">{m.name || m.username}</span>
                    <span className="text-xs text-ink-soft" dir="ltr">@{m.username}</span>
                    <Badge className={m.role === "owner" ? "bg-brand-50 text-brand-700" : "bg-slate-100 text-slate-600"}>
                      {ROLE_LABELS[m.role][ar ? "ar" : "en"]}
                    </Badge>
                    {!m.active && (
                      <Badge className="bg-rose-50 text-rose-700">{ar ? "موقوف" : "Disabled"}</Badge>
                    )}
                    {!m.hasPassword && (
                      <Badge className="bg-amber-50 text-amber-700">{ar ? "بدون كلمة مرور" : "No password yet"}</Badge>
                    )}
                    {m.hasPassword && m.mustChangePassword && (
                      <Badge className="bg-amber-50 text-amber-700">{ar ? "كلمة مرور مؤقتة" : "Temporary password"}</Badge>
                    )}
                  </div>
                  <p className="mt-0.5 truncate text-xs text-ink-soft">
                    {picksSections(m.role)
                      ? m.sections.map((s) => SECTION_LABELS[s][ar ? "ar" : "en"]).join("، ") ||
                        (ar ? "لا أقسام" : "no sections")
                      : ar
                        ? "كل الأقسام"
                        : "every section"}
                  </p>
                </div>

                <div className="ms-auto flex flex-wrap items-center gap-2">
                  <button className="btn-ghost h-8 px-2 text-xs" onClick={() => (editing === m.id ? setEditing(null) : startEdit(m))}>
                    {ar ? "تعديل" : "Edit"}
                  </button>
                  <button
                    className="btn-ghost h-8 px-2 text-xs disabled:opacity-60"
                    onClick={() => onReset(m)}
                    disabled={busy === `m:${m.id}`}
                  >
                    {ar ? "كلمة مرور جديدة" : "Reset password"}
                  </button>
                  {!m.isSelf && (
                    <button
                      className="btn-ghost h-8 px-2 text-xs disabled:opacity-60"
                      onClick={() => run(`m:${m.id}`, () => setMemberActive(m.id, !m.active))}
                      disabled={busy === `m:${m.id}`}
                    >
                      {m.active ? (ar ? "إيقاف" : "Disable") : ar ? "تفعيل" : "Enable"}
                    </button>
                  )}
                  {!m.isSelf && (
                    <button
                      className="btn-ghost h-8 px-2 text-xs text-rose-600 hover:bg-rose-50 disabled:opacity-60"
                      onClick={() => onDelete(m)}
                      disabled={busy === `m:${m.id}`}
                    >
                      <IcTrash className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {editing === m.id && (
                <div className="border-t border-line bg-surface-page/50 p-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="block">
                      <span className="mb-1 block text-xs font-medium text-ink-soft">{ar ? "الاسم" : "Name"}</span>
                      <input className={input} value={editDraft.name} onChange={(e) => setEditDraft({ ...editDraft, name: e.target.value })} />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-xs font-medium text-ink-soft">{ar ? "البريد" : "Email"}</span>
                      <input className={input} dir="ltr" type="email" value={editDraft.email} onChange={(e) => setEditDraft({ ...editDraft, email: e.target.value })} />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-xs font-medium text-ink-soft">{ar ? "الدور" : "Role"}</span>
                      <select
                        className={input}
                        value={editDraft.role}
                        disabled={m.isSelf}
                        onChange={(e) => setEditDraft({ ...editDraft, role: e.target.value as Role })}
                      >
                        {ROLES.map((r) => (
                          <option key={r} value={r}>
                            {ROLE_LABELS[r][ar ? "ar" : "en"]}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {m.isSelf && (
                    <p className="mt-2 text-xs leading-5 text-ink-soft">
                      {ar
                        ? "ده حسابك — مش ممكن تغيّري دورك ولا صلاحياتك بنفسك."
                        : "This is your own account — you cannot change your own role or permissions."}
                    </p>
                  )}
                  {!m.isSelf && <p className="mt-2 text-xs leading-5 text-ink-soft">{ROLE_HINTS[editDraft.role][ar ? "ar" : "en"]}</p>}

                  {!m.isSelf && picksSections(editDraft.role) && (
                    <SectionPicker ar={ar} value={editDraft.sections} onChange={(sections) => setEditDraft({ ...editDraft, sections })} />
                  )}

                  <div className="mt-4 flex gap-2">
                    <button className="btn-primary h-9 px-4 text-sm disabled:opacity-60" onClick={() => onSaveEdit(m)} disabled={busy === `m:${m.id}`}>
                      {ar ? "حفظ" : "Save"}
                    </button>
                    <button className="btn-ghost h-9 px-4 text-sm" onClick={() => setEditing(null)}>
                      {ar ? "إلغاء" : "Cancel"}
                    </button>
                  </div>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}

      <p className="mt-6 text-xs leading-6 text-ink-soft">
        {ar
          ? "تغيير الدور أو الصلاحيات، أو إيقاف العضو، أو إعادة تعيين كلمة مروره — كل واحدة فيهم بتسجّل خروجه من كل أجهزته فوراً."
          : "Changing a role or its sections, disabling a member, and resetting a password each sign that member out everywhere, at once."}
      </p>
      <input type="hidden" value={meId} readOnly />
    </>
  );
}

function SectionPicker({
  ar,
  value,
  onChange,
}: {
  ar: boolean;
  value: Section[];
  onChange: (next: Section[]) => void;
}) {
  function toggle(s: Section) {
    onChange(value.includes(s) ? value.filter((x) => x !== s) : [...value, s]);
  }
  return (
    <div className="mt-4">
      <div className="mb-2 text-xs font-medium text-ink-soft">{ar ? "الأقسام المسموح بها" : "Allowed sections"}</div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {SECTIONS.map((s) => (
          <label
            key={s}
            className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 transition ${
              value.includes(s) ? "border-brand-600 bg-brand-50/50" : "border-line bg-surface hover:bg-surface-page"
            }`}
          >
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 shrink-0 rounded border-line accent-brand-600"
              checked={value.includes(s)}
              onChange={() => toggle(s)}
            />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-ink">{SECTION_LABELS[s][ar ? "ar" : "en"]}</span>
              <span className="block text-[11px] leading-4 text-ink-soft">{SECTION_HINTS[s][ar ? "ar" : "en"]}</span>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}
