import type { Metadata } from "next";
import { BlogIndex, blogIndexMetadata } from "../../blog/blog-views";

// The blog in another published language (localized URLs): /store/<code>/blog.
// Any other first segment (or the default language's code) is a 404.
export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ lang: string }> }): Promise<Metadata> {
  return blogIndexMetadata((await params).lang.toLowerCase());
}

export default async function LocalizedBlogPage({ params }: { params: Promise<{ lang: string }> }) {
  return <BlogIndex prefix={(await params).lang.toLowerCase()} />;
}
