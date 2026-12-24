import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Sidebar } from "@/components/sidebar";
import { Topbar } from "@/components/topbar";
import { BottomNav } from "@/components/bottom-nav";
import { CommandPaletteProvider } from "@/components/command-palette";
import { ViewerProvider } from "@/components/viewer-context";
import { currentViewer } from "@/lib/admin-guard";
import { allowedSections, canOpenPath, canManageUsers } from "@/lib/permissions";
import { PATH_HEADER } from "@/middleware";

/**
 * Every dashboard page passes through here, so this is where a page nobody
 * remembered to guard is still guarded.
 *
 * Three layers protect a page, on purpose:
 *
 *   1. Caddy asks /api/admin-auth/verify before Next is reached — the outer
 *      one, and the only one that works for an address Next never routes;
 *   2. this layout, which holds whether or not the proxy is configured for
 *      the first, and is the one that runs in development;
 *   3. the action's own requireAdmin(section) / requireWrite(section), which
 *      is the only one that matters for a button, because a button is a POST
 *      to a URL and not a page at all.
 *
 * The path comes from middleware (PATH_HEADER): a layout is not told which
 * page it is wrapping, and asking the client would be asking the thing being
 * restricted where it thinks it is.
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const h = await headers();
  const path = h.get(PATH_HEADER) ?? "/";
  const viewer = await currentViewer();

  if (!viewer) redirect(`/admin-login?next=${encodeURIComponent(path)}`);

  // A password somebody else chose is not a password yet. Until it is changed,
  // the only dashboard page that opens is the one that changes it.
  if (viewer.mustChangePassword) redirect("/account/password?first=1");

  if (!canOpenPath(viewer, path)) redirect(`/no-permission?from=${encodeURIComponent(path)}`);

  return (
    <ViewerProvider
      value={{
        username: viewer.username,
        name: viewer.name,
        role: viewer.role,
        sections: allowedSections(viewer),
        canManageUsers: canManageUsers(viewer),
      }}
    >
      <CommandPaletteProvider>
        <div className="admin-ui flex min-h-screen bg-surface-page">
          {/* no-print: a printed page should be the thing, not a picture of
              the dashboard it was read in. */}
          <aside className="no-print sticky top-0 hidden h-screen w-64 shrink-0 bg-[#1c1a33] lg:block">
            <Sidebar />
          </aside>
          <div className="flex min-w-0 flex-1 flex-col">
            <Topbar />
            {/* Room at the foot of a phone for the bottom bar, and for a page's
                own main action sitting above it. */}
            <main className="flex-1 px-4 py-5 pb-32 md:px-6 md:py-6 lg:pb-6">{children}</main>
          </div>
          <BottomNav />
        </div>
      </CommandPaletteProvider>
    </ViewerProvider>
  );
}
