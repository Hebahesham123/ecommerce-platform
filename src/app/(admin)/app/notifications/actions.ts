"use server";

import { revalidatePath } from "next/cache";
import {
  appIdFor,
  audienceSize,
  cancelNotification,
  deleteNotification,
  listNotifications,
  sendNotification,
  type AppNotification,
  type Audience,
  type NotificationLink,
  type Result,
} from "@/lib/app-notifications";
import { getCatalog } from "@/lib/storefront-data";
import { requireAdmin, requireWrite } from "@/lib/admin-guard";
import { listBrands } from "@/lib/app-theme-service";

/** Notifications as the dashboard writes and follows them. */

/** The shop's collections, as the link picker lists them (it finds products itself). */
export type CollectionOption = { handle: string; title: string; count: number; image: string | null };

const AUDIENCES: Audience[] = ["all", "signed_in", "buyers", "cart", "phones"];
const audienceOf = (a: string): Audience => (AUDIENCES.includes(a as Audience) ? (a as Audience) : "all");

/** Pasted phone numbers: one per line, or separated by commas — a number may have spaces inside it. */
const phonesOf = (text: string) => text.split(/[\n\r,;]+/).map((s) => s.trim()).filter(Boolean);

/** The store's apps, default first: each sends and sees only its own notifications. */
export type AppOption = { id: string; name: string; isDefault: boolean };

export async function appsAction(): Promise<AppOption[]> {
  await requireAdmin("app");
  try {
    return (await listBrands()).map((b) => ({ id: b.id, name: b.name, isDefault: b.isDefault }));
  } catch {
    return [{ id: "default", name: "App", isDefault: true }];
  }
}

export async function listNotificationsAction(appId: string): Promise<Result<AppNotification[]>> {
  await requireAdmin("app");
  return listNotifications(await appIdFor(appId));
}

export async function audienceSizeAction(appId: string, audience: string, phones: string): Promise<Result<{ installs: number; popups: number }>> {
  await requireAdmin("app");
  return audienceSize(await appIdFor(appId), audienceOf(audience), phonesOf(phones));
}

export async function collectionsAction(): Promise<CollectionOption[]> {
  await requireAdmin("app");
  try {
    const catalog = await getCatalog();
    return catalog.collections.map((c) => ({ handle: c.handle, title: c.title, count: c.products_count ?? 0, image: null }));
  } catch {
    return [];
  }
}

export async function sendNotificationAction(input: {
  appId: string;
  title: string;
  body: string;
  imageUrl: string;
  link: NotificationLink;
  audience: string;
  phones: string;
  /** ISO time to send at; empty = now. */
  scheduledAt?: string;
  keyEvents?: string[];
  analyticsLabel?: string;
}): Promise<Result<AppNotification>> {
  await requireWrite("app");
  // Only to an app that exists. An id from a tab left open on an app deleted
  // since would otherwise resolve to the default app, and a message written
  // for one brand's customers would reach another's.
  const appId = await appIdFor(input.appId);
  if (appId !== input.appId) return { ok: false, error: "app_not_found" };
  const res = await sendNotification({
    appId,
    title: input.title,
    body: input.body,
    imageUrl: input.imageUrl || null,
    link: input.link,
    audience: audienceOf(input.audience),
    audiencePhones: phonesOf(input.phones),
    scheduledAt: input.scheduledAt || null,
    keyEvents: Array.isArray(input.keyEvents) ? input.keyEvents.map(String) : undefined,
    analyticsLabel: input.analyticsLabel || null,
  });
  revalidatePath("/app/notifications");
  return res;
}

export async function cancelNotificationAction(id: string): Promise<Result<{ cancelled: true }>> {
  await requireWrite("app");
  const res = await cancelNotification(id);
  revalidatePath("/app/notifications");
  return res;
}

export async function deleteNotificationAction(id: string): Promise<Result<{ deleted: true }>> {
  await requireWrite("app");
  const res = await deleteNotification(id);
  revalidatePath("/app/notifications");
  return res;
}
