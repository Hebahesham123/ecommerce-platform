import { redirect } from "next/navigation";
import { requireViewer } from "@/lib/admin-guard";
import { canSeeSettingsSection } from "@/lib/permissions";
import { SettingsSectionClient } from "./section-client";

// Settings is one allowed section, but three of its cards are the owner's
// alone: who the staff are, what plan the shop is on, and what it pays. The
// menu already hides them; this is the refusal that does not depend on the
// menu, for anyone who types the address. The save action refuses as well —
// a server action is a POST endpoint, not a page.
export default async function SettingsSectionPage({
  params,
}: {
  params: Promise<{ section: string }>;
}) {
  const { section } = await params;
  const viewer = await requireViewer();
  if (!canSeeSettingsSection(viewer, section)) {
    redirect(`/no-permission?from=${encodeURIComponent(`/settings/${section}`)}`);
  }
  return <SettingsSectionClient section={section} />;
}
