import type { Metadata } from "next";
import { BlogArticle, blogArticleMetadata } from "../blog-views";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  return blogArticleMetadata(null, (await params).slug);
}

export default async function BlogArticlePage({ params }: { params: Promise<{ slug: string }> }) {
  return <BlogArticle prefix={null} slug={(await params).slug} />;
}
