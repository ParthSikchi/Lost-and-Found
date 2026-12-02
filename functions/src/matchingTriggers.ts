import { FieldValue, getFirestore, type DocumentData, type Transaction } from "firebase-admin/firestore";
import { onDocumentCreated, onDocumentUpdated } from "firebase-functions/v2/firestore";
import { assetIdFromImageUrl } from "./images.js";
import { scoreReports } from "./reportMatching.js";
export { scoreReports } from "./reportMatching.js";

async function readImageSha256(tx: Transaction, imageUrl: unknown): Promise<string | null> {
  const assetId = assetIdFromImageUrl(imageUrl);
  if (!assetId) return null;
  const snap = await tx.get(getFirestore().collection("imageAssets").doc(assetId));
  const sha256 = snap.get("sha256");
  return typeof sha256 === "string" && sha256.length > 0 ? sha256 : null;
}

/** Read current reports inside the transaction, never stale trigger event data. */
export async function reconcileMatch(lostItemId: string, foundItemId: string, existingId?: string): Promise<string | null> {
  const db = getFirestore();
  const matchId = existingId ?? `match_${lostItemId}_${foundItemId}`;
  const ref = db.collection("matches").doc(matchId);
  let createdMatchId: string | null = null;
  await db.runTransaction(async (tx) => {
    const lostSnap = await tx.get(db.collection("lostItems").doc(lostItemId));
    const foundSnap = await tx.get(db.collection("foundItems").doc(foundItemId));
    const matchSnap = await tx.get(ref);
    const existing = matchSnap.data();
    // Ownership verification and completed returns must never be undone by matching.
    if (existing?.status === "verified" || existing?.status === "resolved") return;
    const lost = lostSnap.data();
    const found = foundSnap.data();
    const [lostImageSha256, foundImageSha256] =
      lost?.imageUrl && found?.imageUrl
        ? await Promise.all([readImageSha256(tx, lost.imageUrl), readImageSha256(tx, found.imageUrl)])
        : [null, null];
    const result = scoreReports(lost ?? {}, found ?? {}, { lostImageSha256, foundImageSha256 });
    const available = lost?.status === "active" && found?.status === "active";
    const status = available && result.score >= 50 ? "pending" : "rejected";
    if (!existing) {
      if (status !== "pending") return;
      tx.create(ref, { id: matchId, lostItemId, foundItemId, ...result, status,
        createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      createdMatchId = matchId;
    } else if (existing.status !== status || existing.score !== result.score ||
      existing.imageMatch !== result.imageMatch ||
      JSON.stringify(existing.matchingFactors) !== JSON.stringify(result.matchingFactors)) {
      tx.update(ref, { ...result, status, updatedAt: FieldValue.serverTimestamp() });
    }
  });
  return createdMatchId;
}

export async function reconcileReport(kind: "lost" | "found", itemId: string): Promise<string[]> {
  const db = getFirestore();
  const ownCollection = kind === "lost" ? "lostItems" : "foundItems";
  const otherCollection = kind === "lost" ? "foundItems" : "lostItems";
  const ownField = kind === "lost" ? "lostItemId" : "foundItemId";
  const otherField = kind === "lost" ? "foundItemId" : "lostItemId";
  const current = await db.collection(ownCollection).doc(itemId).get();
  const existing = await db.collection("matches").where(ownField, "==", itemId).get();
  const candidates = new Set<string>();
  const alreadyMatched = new Set<string>();
  const createdMatchIds: string[] = [];
  for (const match of existing.docs) {
    const otherId = match.get(otherField) as string;
    alreadyMatched.add(otherId);
    await reconcileMatch(kind === "lost" ? itemId : otherId, kind === "lost" ? otherId : itemId, match.id);
  }
  const currentData = current.data();
  if (currentData?.status === "active") {
    const active = await db.collection(otherCollection).where("status", "==", "active").get();
    for (const item of active.docs) {
      if (alreadyMatched.has(item.id)) continue;
      const otherData = item.data();
      const lostData = kind === "lost" ? currentData : otherData;
      const foundData = kind === "lost" ? otherData : currentData;
      const pair = scoreReports(lostData, foundData);
      const bothHavePhotos = typeof lostData.imageUrl === "string" && lostData.imageUrl.trim().length > 0 &&
        typeof foundData.imageUrl === "string" && foundData.imageUrl.trim().length > 0;
      if (pair.score >= 50 || bothHavePhotos) candidates.add(item.id);
    }
  }
  for (const otherId of candidates) {
    const createdId = await reconcileMatch(kind === "lost" ? itemId : otherId, kind === "lost" ? otherId : itemId);
    if (createdId) createdMatchIds.push(createdId);
  }
  return createdMatchIds;
}

function matchingChanged(before: DocumentData, after: DocumentData, location: string) {
  return ["dateLost", "dateFound", "itemName", "brand", "color", "category", "keywords", "imageUrl", location, "status"].some((key) =>
    JSON.stringify(before[key]) !== JSON.stringify(after[key]));
}

export const onLostItemCreated = onDocumentCreated("lostItems/{lostItemId}", async (event) => {
  if (event.data) await reconcileReport("lost", event.params.lostItemId);
});
export const onFoundItemCreated = onDocumentCreated("foundItems/{foundItemId}", async (event) => {
  if (event.data) await reconcileReport("found", event.params.foundItemId);
});
export const onLostItemUpdated = onDocumentUpdated("lostItems/{lostItemId}", async (event) => {
  if (event.data && matchingChanged(event.data.before.data(), event.data.after.data(), "locationLost")) {
    await reconcileReport("lost", event.params.lostItemId);
  }
});
export const onFoundItemUpdated = onDocumentUpdated("foundItems/{foundItemId}", async (event) => {
  if (event.data && matchingChanged(event.data.before.data(), event.data.after.data(), "locationFound")) {
    await reconcileReport("found", event.params.foundItemId);
  }
});
