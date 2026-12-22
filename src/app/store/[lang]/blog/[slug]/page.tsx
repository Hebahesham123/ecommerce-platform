import type { Metadata } from "next";
import { BlogArticle, blogArticleMetadata } from "../../../blog/blog-views";

// A post in another published language: /store/<code>/blog/<its slug in that language>.
export const dynamic = "force-dynamic";

type P = { params: Promise<{ lang: string; slug: string }> };

export async function generateMetadata({ params }: P): Promise<Metadata> {
  const { lang, slug } = await params;
  return blogArticleMetadata(lang.toLowerCase(), slug);
}

export default async function LocalizedBlogArticlePage({ params }: P) {
  const { lang, slug } = await params;
  return <BlogArticle prefix={lang.toLowerCase()} slug={slug} />;
}
