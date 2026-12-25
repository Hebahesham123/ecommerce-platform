"use client";

import { useEffect, useRef, useState } from "react";
import { listFiles, uploadFile } from "@/app/(admin)/content/files/actions";
import type { FileAsset } from "@/lib/content";
import { IcX, IcUpload, IcImage, IcLink, IcSearch } from "@/components/icons";

/**
 * Choosing a picture, the three ways anyone expects to.
 *
 * From the pictures already uploaded, from this computer, or by pasting a link.
 * Only the last of those existed, which meant a merchant who had just uploaded
 * an image in Content had to go and find its URL to use it again.
 *
 * Uploads go through the same action the Files page uses, so a picture chosen
 * here also lands in the library and can be used again.
 */
export function ImagePicker({
  value,
  onChange,
  onClose,
  ar,
  title,
  libraryOnly = false,
  multiple = false,
  onChangeMany,
}: {
  value: string;
  onChange: (url: string) => void;
  onClose: () => void;
  ar: boolean;
  title?: string;
  /** Only the pictures already in Content → Files: no upload, no pasted link. */
  libraryOnly?: boolean;
  /**
   * Several pictures at once: many files from the device, or several library
   * pictures ticked and then added together. They arrive through
   * onChangeMany, in the order they were chosen. Off by default, so every
   * other caller stays one picture at a time.
   */
  multiple?: boolean;
  onChangeMany?: (urls: string[]) => void;
}) {
  const [tab, setTab] = useState<"library" | "link">("library");
  const [files, setFiles] = useState<FileAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [url, setUrl] = useState(value);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Library pictures ticked in multiple mode, in the order they were ticked. */
  const [picked, setPicked] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const many = multiple && !!onChangeMany;
  const give = (urls: string[]) => {
    if (!urls.length) return;
    if (many) onChangeMany!(urls);
    else onChange(urls[0]);
  };

  useEffect(() => {
    listFiles()
      .then((res) => {
        if (res.ok) setFiles(res.data.filter((f) => f.kind === "image"));
        else setError(res.error);
      })
      .finally(() => setLoading(false));
  }, []);

  async function upload(list: FileList | null) {
    // One at a time and in the order chosen, so the gallery keeps that order.
    const chosen = Array.from(list ?? []).slice(0, many ? undefined : 1);
    if (!chosen.length) return;
    setUploading(true);
    setError(null);
    const done: string[] = [];
    const failed: string[] = [];
    let lastError = "";
    for (const file of chosen) {
      const form = new FormData();
      form.append("file", file);
      const res = await uploadFile(form);
      if (!res.ok) {
        failed.push(file.name);
        lastError = res.error;
        continue;
      }
      const asset = res.data;
      setFiles((cur) => [asset, ...cur]);
      done.push(asset.url);
    }
    setUploading(false);
    // What uploaded is kept even when another file failed.
    give(done);
    if (failed.length) {
      setError(
        chosen.length === 1
          ? lastError
          : ar
            ? `لم يُرفع: ${failed.join("، ")} (${lastError}).${done.length ? ` أُضيفت الصور الأخرى (${done.length}).` : ""}`
            : `Not uploaded: ${failed.join(", ")} (${lastError}).${done.length ? ` The other ${done.length} were added.` : ""}`,
      );
      return;
    }
    onClose();
  }

  const shown = (() => {
    const needle = q.trim().toLowerCase();
    const list = needle ? files.filter((f) => f.name.toLowerCase().includes(needle)) : files;
    return list.slice(0, 60);
  })();

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div
        className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-2xl bg-surface p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-bold text-ink">
            {title ?? (ar ? "اختاري صورة" : "Choose an image")}
          </h2>
          <button onClick={onClose} className="btn-ghost h-8 w-8 p-0">
            <IcX className="h-4 w-4" />
          </button>
        </div>

        {libraryOnly ? (
          <p className="mb-3 text-xs text-ink-soft">
            {ar ? "الصور الموجودة في المحتوى ← الملفات." : "The images in Content → Files."}
          </p>
        ) : (
        <div className="mb-3 flex gap-1.5">
          <button
            onClick={() => setTab("library")}
            className={`badge px-3 py-1.5 text-sm ${tab === "library" ? "bg-brand text-white" : "bg-surface-page text-ink-muted"}`}
          >
            <IcImage className="h-3.5 w-3.5" /> {ar ? "الصور المرفوعة" : "Media"}
          </button>
          <button
            onClick={() => inputRef.current?.click()}
            disabled={uploading}
            className="badge bg-surface-page px-3 py-1.5 text-sm text-ink-muted disabled:opacity-60"
          >
            <IcUpload className="h-3.5 w-3.5" />
            {uploading ? (ar ? "جارٍ الرفع…" : "Uploading…") : ar ? "من الجهاز" : "From this device"}
          </button>
          <button
            onClick={() => setTab("link")}
            className={`badge px-3 py-1.5 text-sm ${tab === "link" ? "bg-brand text-white" : "bg-surface-page text-ink-muted"}`}
          >
            <IcLink className="h-3.5 w-3.5" /> {ar ? "رابط" : "Link"}
          </button>
        </div>
        )}

        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          multiple={many}
          className="hidden"
          onChange={(e) => {
            upload(e.target.files);
            e.target.value = "";
          }}
        />

        {error && (
          <p className="mb-2 rounded-xl bg-rose-50 p-2.5 text-xs text-rose-700">{error}</p>
        )}

        {tab === "link" ? (
          <div className="space-y-3">
            <div className="relative">
              <IcLink className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft" />
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://…"
                dir="ltr"
                className="h-11 w-full rounded-xl border border-line bg-surface-page ps-9 pe-3 text-sm outline-none focus:border-brand-600"
              />
            </div>
            {url && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={url} alt="" className="h-40 w-full rounded-xl border border-line object-cover" />
            )}
            <button
              onClick={() => {
                give([url.trim()]);
                onClose();
              }}
              className="btn-primary h-11 w-full justify-center text-sm"
            >
              {ar ? "استخدام هذا الرابط" : "Use this link"}
            </button>
          </div>
        ) : (
          <>
            <div className="relative mb-2">
              <IcSearch className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder={ar ? "ابحثي في الصور…" : "Search images…"}
                className="h-10 w-full rounded-xl border border-line bg-surface-page ps-9 pe-3 text-sm outline-none focus:border-brand-600"
              />
            </div>

            <div className="flex-1 overflow-y-auto">
              {loading ? (
                <p className="py-10 text-center text-sm text-ink-soft">{ar ? "جارٍ التحميل…" : "Loading…"}</p>
              ) : shown.length === 0 ? (
                <div className="py-10 text-center">
                  <p className="text-sm text-ink-soft">
                    {ar ? "لا توجد صور بعد" : "No images yet"}
                  </p>
                  {libraryOnly ? (
                    <p className="mt-1 text-xs text-ink-soft">
                      {ar ? "ارفعي الصور من المحتوى ← الملفات أولاً." : "Upload images in Content → Files first."}
                    </p>
                  ) : (
                  <button
                    onClick={() => inputRef.current?.click()}
                    className="btn-outline mt-3 h-9 px-3 text-xs"
                  >
                    <IcUpload className="h-3.5 w-3.5" /> {ar ? "ارفعي صورة" : "Upload one"}
                  </button>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                  {shown.map((f) => {
                    const order = picked.indexOf(f.url);
                    return (
                      <button
                        key={f.id}
                        onClick={() => {
                          if (many) {
                            setPicked((p) => (p.includes(f.url) ? p.filter((u) => u !== f.url) : [...p, f.url]));
                            return;
                          }
                          onChange(f.url);
                          onClose();
                        }}
                        className={`relative overflow-hidden rounded-xl border-2 transition ${
                          (many ? order >= 0 : value === f.url) ? "border-brand-600" : "border-transparent hover:border-line"
                        }`}
                        title={f.name}
                        aria-pressed={many ? order >= 0 : undefined}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={f.url} alt={f.alt ?? f.name} className="aspect-square w-full object-cover" />
                        {many && order >= 0 && (
                          <span className="absolute end-1 top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-brand-600 px-1 text-[11px] font-bold text-white">
                            {order + 1}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            {many && (
              <div className="mt-3 flex items-center justify-between gap-2 border-t border-line pt-3">
                <span className="text-xs text-ink-soft">
                  {ar
                    ? `المحدد: ${picked.length} — تُضاف بنفس ترتيب التحديد`
                    : `Selected: ${picked.length} — added in the order ticked`}
                </span>
                <button
                  onClick={() => {
                    give(picked);
                    onClose();
                  }}
                  disabled={!picked.length}
                  className="btn-primary h-9 px-4 text-sm disabled:opacity-50"
                >
                  {ar ? `إضافة (${picked.length})` : `Add (${picked.length})`}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
