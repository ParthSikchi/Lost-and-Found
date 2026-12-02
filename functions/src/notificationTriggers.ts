import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { onDocumentCreated } from "firebase-functions/v2/firestore";

export async function handleMatchCreated(matchId: string): Promise<void> {
  const db = getFirestore();
  const snap = await db.collection("matches").doc(matchId).get();
  if (!snap.exists) {
    return;
  }

  const matchData = snap.data();
  if (!matchData) {
    return;
  }

  const lostItemId =
    typeof matchData.lostItemId === "string" ? matchData.lostItemId : null;
  const foundItemId =
    typeof matchData.foundItemId === "string" ? matchData.foundItemId : null;
  const score = typeof matchData.score === "number" ? matchData.score : 0;

  if (!lostItemId || !foundItemId) {
    console.warn(
      `[onMatchCreated] Missing lostItemId or foundItemId on match ${matchId}`,
    );
    return;
  }

  const [lostSnap, foundSnap] = await Promise.all([
    db.collection("lostItems").doc(lostItemId).get(),
    db.collection("foundItems").doc(foundItemId).get(),
  ]);

  if (!lostSnap.exists) {
    console.warn(
      `[onMatchCreated] Referenced lostItem ${lostItemId} not found for match ${matchId}`,
    );
    return;
  }

  if (!foundSnap.exists) {
    console.warn(
      `[onMatchCreated] Referenced foundItem ${foundItemId} not found for match ${matchId}`,
    );
    return;
  }

  const lostData = lostSnap.data();
  const foundData = foundSnap.data();

  const ownerId =
    typeof lostData?.ownerId === "string" && lostData.ownerId.length > 0
      ? lostData.ownerId
      : null;
  const finderId =
    typeof foundData?.finderId === "string" && foundData.finderId.length > 0
      ? foundData.finderId
      : null;

  if (ownerId && ownerId === finderId) return;

  const rawRecipients = [ownerId, finderId].filter(
    (id): id is string => id !== null,
  );
  const uniqueRecipients = Array.from(new Set(rawRecipients));

  for (const recipientId of uniqueRecipients) {
    const notificationId = `notif_${matchId}_${recipientId}`;
    const notifRef = db.collection("notifications").doc(notificationId);

    try {
      await notifRef.create({
        id: notificationId,
        recipientId,
        type: "MATCH_FOUND",
        title: "Potential Match Found",
        message: `A potential match (similarity score: ${score}/100) was found for your item.`,
        relatedItemId: null,
        relatedMatchId: matchId,
        relatedClaimId: null,
        read: false,
        createdAt: FieldValue.serverTimestamp(),
      });
    } catch (err: unknown) {
      const isAlreadyExists =
        err !== null &&
        typeof err === "object" &&
        (("code" in err && (err as { code: unknown }).code === 6) ||
          ("code" in err && (err as { code: unknown }).code === "already-exists") ||
          ("message" in err &&
            typeof (err as { message: unknown }).message === "string" &&
            (err as { message: string }).message.includes("ALREADY_EXISTS")));

      if (isAlreadyExists) {
        continue;
      }

      throw err;
    }
  }
}

export const onMatchCreated = onDocumentCreated(
  "matches/{matchId}",
  async (event) => {
    const snap = event.data;
    if (!snap) {
      return;
    }
    await handleMatchCreated(snap.id);
  },
);
