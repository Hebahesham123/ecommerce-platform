import type { Metadata } from "next";
import { BlogIndex, blogIndexMetadata } from "./blog-views";

// Always fresh: a post published in the admin should appear here on the next
// visit, not after a rebuild.
export const dynamic = "force-dynamic";

/** The blog in the default language (or the cookie's, as before); other languages: /store/<code>/blog. */
export async function generateMetadata(): Promise<Metadata> {
  return blogIndexMetadata(null);
}

export default async function StoreBlogPage() {
  return <BlogIndex prefix={null} />;
}
