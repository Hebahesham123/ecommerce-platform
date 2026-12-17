import "server-only";
import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { notFound, permanentRedirect } from "next/navigation";
import { getPublishedPost, listPublishedPosts, localizedPosts } from "@/lib/blog";
import { readSeoSettings } from "@/lib/seo-settings";
import { jsonForScript, safeBlogHtml } from "@/lib/safe-html";
import { getStoreLanguages } from "@/lib/theme-i18n-server";
import { defaultLanguage, pickLanguage, publishedLanguages } from "@/lib/theme-i18n";
import { getLocalizedHandles } from "@/lib/localized-handles-server";
import { blogPath, tableFor } from "@/lib/localized-urls";

/**
 * The blog in one language (localized URLs). The default language at
 * /store/blog[/<slug>] answers to the cookie as before; every other published
 * language at /store/<code>/blog[/<slug>], with the post's translated slug
 * (the hub's "handle" field). Shared by the four route files.
 */

type Ctx = {
  /** The language subfolder (null: the default language's plain addresses). */
  prefix: string | null;
  /** The language the page shows. */
  language: string;
  /** Default language → null, else the code: the subfolder this language's links use. */
  linkPrefix: string | null;
  /** original slug → this language's slug */
  local: (slug: string) => string;
  /** a slug as asked → the original (translated or earlier translated slugs too) */
  original: (slug: string) => string;
  /** every published language → its subfolder (null for the default) and slug map */
  languages: { code: string; prefix: string | null; local: (slug: string) => string }[];
  defaultCode: string;
};

/** The language of a blog request; a subfolder that is not a published, non-default language → 404. */
async function blogContext(prefix: string | null): Promise<Ctx> {
  const languages = await getStoreLanguages();
  const def = defaultLanguage(languages);
  const published = publishedLanguages(languages).map((l) => l.code);
  if (prefix !== null && (!published.includes(prefix) || prefix === def)) notFound();
  const language = prefix ?? pickLanguage((await cookies()).get("sf_locale")?.value, languages);
  const handles = await getLocalizedHandles().catch(() => null);
  const mapFor = (code: string) => {
    const t = tableFor(handles, "blog_post", code);
    return { local: (s: string) => t.toLocal.get(s) ?? s, original: (s: string) => t.toOrig.get(s) ?? t.moved.get(s) ?? s };
  };
  const mine = mapFor(language);
  return {
    prefix,
    language,
    linkPrefix: language === def ? null : language,
    local: mine.local,
    original: mine.original,
    languages: published.map((code) => ({ code, prefix: code === def ? null : code, local: mapFor(code).local })),
    defaultCode: def,
  };
}

/** canonical + hreflang alternates (x-default: the default language's address). */
function alternatesFor(ctx: Ctx, slug: string | null): Metadata["alternates"] {
  const languages: Record<string, string> = {};
  for (const l of ctx.languages) languages[l.code] = blogPath(l.prefix, slug ? l.local(slug) : null);
  languages["x-default"] = blogPath(null, slug);
  return { canonical: blogPath(ctx.linkPrefix, slug ? ctx.local(slug) : null), languages };
}

function fmtDate(iso: string | null, ar: boolean, month: "short" | "long" = "short"): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString(ar ? "ar-EG" : "en-GB", {
    day: "numeric",
    month,
    year: "numeric",
  });
}

const isAr = (language: string) => language.split("-")[0] === "ar";

export async function blogIndexMetadata(prefix: string | null): Promise<Metadata> {
  const ctx = await blogContext(prefix);
  const seo = await readSeoSettings();
  const site = seo.siteName || "Store";
  const description = seo.defaultDescription || "Stories, guides and news from our team.";
  return {
    title: `Blog · ${site}`,
    description,
    openGraph: { title: `Blog · ${site}`, description, type: "website" },
    alternates: alternatesFor(ctx, null),
  };
}

export async function BlogIndex({ prefix }: { prefix: string | null }) {
  const ctx = await blogContext(prefix);
  const all = await listPublishedPosts();
  const posts = await localizedPosts(all, ctx.language);
  const ar = isAr(ctx.language);
  const local = ctx.local;
  const linkPrefix = ctx.linkPrefix;
  return (
    <div dir={ar ? "rtl" : "ltr"} className="py-8">
      <div className="mx-auto max-w-2xl text-center">
        <h1 className="font-serif text-3xl font-bold tracking-tight text-ink sm:text-4xl">
          {ar ? "المدونة" : "Blog"}
        </h1>
        <p className="mt-2 text-sm text-ink-muted">
          {ar ? "قصص وأدلة وأخبار من فريقنا." : "Stories, guides and news from our team."}
        </p>
      </div>

      {posts.length === 0 ? (
        <div className="mx-auto mt-12 max-w-lg rounded-2xl border border-line p-10 text-center">
          <p className="text-sm text-ink-muted">
            {ar ? "لا توجد مقالات منشورة بعد." : "No posts published yet — check back soon."}
          </p>
        </div>
      ) : (
        <ul className="mt-10 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {posts.map((p) => (
            <li key={p.id}>
              <Link
                href={blogPath(linkPrefix, local(p.slug))}
                className="group flex h-full flex-col overflow-hidden rounded-2xl border border-line bg-white transition-shadow hover:shadow-pop"
              >
                <div className="relative aspect-[16/10] overflow-hidden bg-gradient-to-br from-brand-50 to-slate-50">
                  {p.coverImage ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={p.coverImage}
                      alt={p.title}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                    />
                  ) : (
                    <span className="flex h-full w-full items-center justify-center text-4xl">📝</span>
                  )}
                </div>
                <div className="flex flex-1 flex-col p-4">
                  {p.tags.length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {p.tags.slice(0, 2).map((tag) => (
                        <span key={tag} className="rounded-full bg-surface-page px-2 py-0.5 text-[11px] font-medium text-ink-muted">
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}
                  <h2 className="font-serif text-lg font-semibold leading-snug text-ink group-hover:text-brand-700">
                    {p.title}
                  </h2>
                  {p.excerpt && <p className="mt-1.5 line-clamp-3 flex-1 text-sm text-ink-muted">{p.excerpt}</p>}
                  <div className="mt-3 flex items-center gap-2 text-xs text-ink-soft">
                    {p.author && <span>{p.author}</span>}
                    {p.author && p.publishedAt && <span aria-hidden>·</span>}
                    <time dateTime={p.publishedAt ?? undefined}>{fmtDate(p.publishedAt, ar)}</time>
                  </div>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** One post by the slug asked: its translated slug in this language, or the original (→ 301), or 404. */
async function findPost(ctx: Ctx, asked: string) {
  const slug = decodeURIComponent(asked);
  const orig = ctx.original(slug);
  const found = await getPublishedPost(orig);
  if (!found) return null;
  // Under a subfolder the address is the one in that language (an original or
  // an earlier slug, shared before, moves there for good).
  const want = ctx.local(found.slug);
  if (ctx.prefix && want !== slug) permanentRedirect(blogPath(ctx.prefix, want));
  return found;
}

export async function blogArticleMetadata(prefix: string | null, asked: string): Promise<Metadata> {
  const ctx = await blogContext(prefix);
  const found = await findPost(ctx, asked);
  if (!found) return { title: "Not found" };
  const [post] = await localizedPosts([found], ctx.language);
  const seo = await readSeoSettings();
  const site = seo.siteName || "Store";
  const title = post.seoTitle || post.title;
  const description = post.seoDescription || post.excerpt || seo.defaultDescription || "";
  const images = post.coverImage ? [post.coverImage] : seo.socialImage ? [seo.socialImage] : [];
  return {
    title: `${title} · ${site}`,
    description,
    openGraph: {
      title,
      description,
      type: "article",
      images,
      publishedTime: post.publishedAt ?? undefined,
    },
    alternates: alternatesFor(ctx, found.slug),
  };
}

export async function BlogArticle({ prefix, slug: asked }: { prefix: string | null; slug: string }) {
  const ctx = await blogContext(prefix);
  const found = await findPost(ctx, asked);
  const post = found ? (await localizedPosts([found], ctx.language))[0] : null;
  if (!post) notFound();
  const ar = isAr(ctx.language);
  const prefixLink = ctx.linkPrefix;

  const seo = await readSeoSettings();
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    ...(post.coverImage ? { image: [post.coverImage] } : {}),
    ...(post.publishedAt ? { datePublished: post.publishedAt } : {}),
    ...(post.updatedAt ? { dateModified: post.updatedAt } : {}),
    ...(post.author ? { author: { "@type": "Person", name: post.author } } : {}),
    ...(post.excerpt || post.seoDescription ? { description: post.seoDescription || post.excerpt } : {}),
    publisher: { "@type": "Organization", name: seo.siteName || "Store" },
  };

  return (
    <article dir={ar ? "rtl" : "ltr"} className="py-8">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonForScript(jsonLd) }} />

      <div className="mx-auto max-w-2xl">
        <Link href={blogPath(prefixLink, null)} className="text-sm text-ink-muted hover:text-ink">
          {ar ? "→ كل المقالات" : "← All posts"}
        </Link>

        <header className="mt-4">
          {post.tags.length > 0 && (
            <div className="mb-3 flex flex-wrap gap-1.5">
              {post.tags.map((tag) => (
                <span key={tag} className="rounded-full bg-surface-page px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                  {tag}
                </span>
              ))}
            </div>
          )}
          <h1 className="font-serif text-3xl font-bold leading-tight tracking-tight text-ink sm:text-4xl">
            {post.title}
          </h1>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-ink-soft">
            {post.author && <span className="font-medium text-ink-muted">{post.author}</span>}
            {post.author && post.publishedAt && <span aria-hidden>·</span>}
            {post.publishedAt && <time dateTime={post.publishedAt}>{fmtDate(post.publishedAt, ar, "long")}</time>}
          </div>
        </header>

        {post.coverImage && (
          <div className="mt-6 overflow-hidden rounded-2xl border border-line bg-surface-page">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={post.coverImage} alt={post.title} className="max-h-[480px] w-full object-cover" />
          </div>
        )}

        {post.body ? (
          <div
            className="prose prose-neutral mt-8 max-w-none text-[16px] leading-relaxed text-ink [&_a]:text-brand-700 [&_a]:underline [&_blockquote]:border-s-4 [&_blockquote]:border-line [&_blockquote]:ps-4 [&_blockquote]:text-ink-muted [&_h2]:mt-8 [&_h2]:font-serif [&_h2]:text-2xl [&_h2]:font-semibold [&_h3]:mt-6 [&_h3]:text-xl [&_h3]:font-semibold [&_img]:my-6 [&_img]:rounded-xl [&_li]:my-1 [&_ol]:ps-6 [&_ol]:list-decimal [&_p]:my-4 [&_ul]:ps-6 [&_ul]:list-disc"
            dangerouslySetInnerHTML={{ __html: safeBlogHtml(post.body) }}
          />
        ) : post.excerpt ? (
          <p className="mt-8 text-[16px] leading-relaxed text-ink">{post.excerpt}</p>
        ) : null}
      </div>
    </article>
  );
}
