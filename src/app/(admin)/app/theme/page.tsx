import { ThemeEditor } from "./theme-editor";

/**
 * `?theme=<id>` says which theme to edit. Left off it means the default app's
 * live theme, which is what this page meant when a store had one of each — so
 * the sidebar link and every bookmark still open what they always did.
 */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ theme?: string }>;
}) {
  const sp = await searchParams;
  return <ThemeEditor themeId={sp.theme} />;
}
