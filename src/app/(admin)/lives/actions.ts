"use server";

import {
  deleteLive,
  getLive,
  hideMessage,
  listLives,
  attachRecording,
  collectionProducts,
  createRecordingUpload,
  deleteRecording,
  listLiveCollections,
  listMessages,
  postMessage,
  pinLiveProduct,
  prepareLive,
  providerConfigured,
  providerMissing,
  refreshRecording,
  saveLive,
  setLiveProducts,
  setLiveStatus,
  useTestStream,
  type LiveCollection,
  checkProvider,
  type ProviderCheck,
  type ReplayState,
  type LiveProductInput,
  type Result,
} from "@/lib/live-service";
import type { LiveMessage, LiveStream } from "@/lib/live";
import { requireAdmin } from "@/lib/admin-guard";

/**
 * The dashboard's door onto live shopping.
 *
 * Thin on purpose: every rule lives in live-service, which the app's API calls
 * too, so the two surfaces cannot drift on what "live" means.
 */

export async function listLivesAction(): Promise<Result<LiveStream[]>> {
  await requireAdmin();
  // Videos uploaded as reels are managed under App, Reels; they never went on air.
  const res = await listLives();
  return res.ok ? { ok: true, data: res.data.filter((l) => l.kind !== "upload") } : res;
}

export async function getLiveAction(id: string): Promise<Result<LiveStream>> {
  await requireAdmin();
  return getLive(id);
}

export async function saveLiveAction(input: {
  id?: string;
  title: string;
  subtitle?: string | null;
  hostName?: string | null;
  coverUrl?: string | null;
  scheduledAt?: string | null;
  replayEnabled?: boolean;
  notes?: string | null;
}): Promise<Result<LiveStream>> {
  await requireAdmin();
  return saveLive(input);
}

/** Create the broadcast credentials. The only call that needs Cloudflare. */
export async function prepareLiveAction(id: string): Promise<Result<LiveStream>> {
  await requireAdmin();
  return prepareLive(id);
}

export async function setLiveStatusAction(
  id: string,
  status: "scheduled" | "live" | "ended" | "cancelled",
): Promise<Result<LiveStream>> {
  await requireAdmin();
  return setLiveStatus(id, status);
}

export async function setLiveProductsAction(
  liveId: string,
  products: LiveProductInput[],
): Promise<Result<LiveStream>> {
  await requireAdmin();
  return setLiveProducts(liveId, products);
}

export async function pinLiveProductAction(
  liveId: string,
  productId: string | null,
): Promise<Result<LiveStream>> {
  await requireAdmin();
  return pinLiveProduct(liveId, productId);
}

/** Can the server reach the video provider, and what does it say if not. */
export async function checkProviderAction(): Promise<ProviderCheck> {
  await requireAdmin();
  return checkProvider();
}

export async function refreshRecordingAction(id: string): Promise<Result<ReplayState>> {
  await requireAdmin();
  return refreshRecording(id);
}

export async function deleteLiveAction(id: string): Promise<Result<void>> {
  await requireAdmin();
  return deleteLive(id);
}

export async function listLiveMessagesAction(liveId: string): Promise<Result<LiveMessage[]>> {
  await requireAdmin();
  return listMessages(liveId);
}

/** The shop's collections, so a live can be stocked from one she curates. */
export async function listLiveCollectionsAction(): Promise<Result<LiveCollection[]>> {
  await requireAdmin();
  return listLiveCollections();
}

/** Everything in a collection, resolved to products for this live. */
export async function collectionProductsAction(
  collectionId: string,
): Promise<Result<LiveProductInput[]>> {
  await requireAdmin();
  return collectionProducts(collectionId);
}

/** Somewhere for the browser to upload the recording it made. */
export async function createRecordingUploadAction(
  liveId: string,
  extension: string,
) {
  await requireAdmin();
  return createRecordingUpload(liveId, extension);
}

/** Throw the replay away, and the file with it. */
export async function deleteRecordingAction(liveId: string): Promise<Result<LiveStream>> {
  await requireAdmin();
  return deleteRecording(liveId);
}

/** Point the live at the recording once it is uploaded. */
export async function attachRecordingAction(liveId: string, url: string): Promise<Result<LiveStream>> {
  await requireAdmin();
  return attachRecording(liveId, url);
}

/** The host speaking in her own chat, marked as the host. */
export async function postHostMessageAction(
  liveId: string,
  authorName: string,
  body: string,
): Promise<Result<LiveMessage>> {
  await requireAdmin();
  return postMessage({ liveId, authorName, body, isHost: true });
}

export async function hideLiveMessageAction(id: string, hidden: boolean): Promise<Result<void>> {
  await requireAdmin();
  return hideMessage(id, hidden);
}

/** Walk the whole flow on a sample video, while there is no account yet. */
export async function useTestStreamAction(id: string): Promise<Result<LiveStream>> {
  await requireAdmin();
  // eslint-disable-next-line react-hooks/rules-of-hooks -- a server action named use…, not a React hook
  return useTestStream(id);
}

/** Whether the streaming account is wired up, so the page can say what to do. */
export async function providerStatusAction(): Promise<{
  configured: boolean;
  missing: string[];
}> {
  await requireAdmin();
  return { configured: providerConfigured(), missing: providerMissing() };
}
