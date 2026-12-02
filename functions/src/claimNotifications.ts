import { createHash } from "node:crypto";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { onDocumentWritten } from "firebase-functions/v2/firestore";

/** Reviewer notifications are separate from the claimant's transactional decisions.
 * Event-derived IDs make delivery retries idempotent.
 */
export async function notifyClaimReviewRecipients(
  claimId: string,
  after: FirebaseFirestore.DocumentData,
  eventKey: string,
): Promise<void> {
  if (after.status !== "pending") return;
  const db = getFirestore(), recipients = new Set<string>();
  if (after.reviewMode === "finder" && !after.dispute) {
    if (typeof after.finderId === "string") recipients.add(after.finderId);
  } else {
    let token: string | undefined;
    do {
      const page = await getAuth().listUsers(1000, token);
      for (const user of page.users) if (!user.disabled && user.customClaims?.admin === true) {
        const access = await db.doc(`adminAccess/${user.uid}`).get();
        if (!access.exists || access.get("active") === true) recipients.add(user.uid);
      }
      token = page.pageToken;
    } while (token);
  }
  if (typeof after.claimantId === "string") recipients.delete(after.claimantId);
  for (const uid of recipients) {
    const id = `review_${createHash("sha256").update(JSON.stringify([eventKey, uid])).digest("hex")}`;
    const ref = db.doc(`notifications/${id}`);
    await db.runTransaction(async tx => {
      if ((await tx.get(ref)).exists) return;
      const current = (await tx.get(db.doc(`claims/${claimId}`))).data();
      if (!current || current.status !== "pending" || Boolean(current.dispute) !== Boolean(after.dispute)) return;
      tx.create(ref, { id, recipientId: uid, type: "CLAIM_REVIEW_REQUIRED", title: "Ownership review needed",
        message: after.dispute ? "A disputed claim needs administrator review." : "A student submitted ownership evidence for review.",
        relatedClaimId: claimId, relatedItemId: after.foundItemId ?? null, relatedMatchId: after.matchId ?? null,
        read: false, createdAt: FieldValue.serverTimestamp() });
    });
  }
}

export const onClaimReviewNeeded = onDocumentWritten("claims/{claimId}", async event => {
  const before = event.data?.before.data(), after = event.data?.after.data();
  if (!after || after.status !== "pending" || (before?.status === "pending" && Boolean(before?.dispute) === Boolean(after.dispute))) return;
  await notifyClaimReviewRecipients(event.params.claimId, after, event.id);
});
