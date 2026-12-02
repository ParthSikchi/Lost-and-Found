import type { Auth } from "firebase/auth";
import { callBackend, isApiBackendEnabled } from "../backend.js";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  where,
  type Firestore,
  type QueryConstraint,
} from "firebase/firestore";
import type {
  Claim,
  ClaimStatus,
  CreateClaimInput,
} from "../../types/claim.js";

const COLLECTION_NAME = "claims";

export async function resubmitClaim(
  db: Firestore,
  auth: Auth,
  claimId: string,
  proofText: string,
): Promise<void> {
  if (!auth.currentUser) throw new Error("User is not authenticated.");
  const proof = proofText.trim();
  if (!proof) throw new Error("Please provide ownership proof.");

  // Rules enforce ownership, the current review state, and item eligibility.
  await updateDoc(doc(db, COLLECTION_NAME, claimId), {
    proofText: proof,
    status: "pending",
    reviewedBy: null,
    reviewedAt: null,
    rejectionReason: null,
    updatedAt: serverTimestamp(),
  });
  if (isApiBackendEnabled()) {
    void callBackend("notifyClaimReview", { claimId }).catch(() => undefined);
  }
}

export async function createClaim(
  _db: Firestore,
  auth: Auth,
  input: CreateClaimInput,
): Promise<string> {
  if (!auth.currentUser) throw new Error("User is not authenticated.");
  const result = await callBackend<CreateClaimInput, { claimId: string }>("submitClaim", input);
  return result.claimId;
}
export async function getClaim(
  db: Firestore,
  claimId: string,
): Promise<Claim | null> {
  const docRef = doc(db, COLLECTION_NAME, claimId);
  const snap = await getDoc(docRef);

  if (!snap.exists()) {
    return null;
  }

  return snap.data() as Claim;
}

export async function getMyClaims(
  db: Firestore,
  auth: Auth,
  statusFilter?: ClaimStatus,
): Promise<Claim[]> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error("User is not authenticated.");
  }

  const colRef = collection(db, COLLECTION_NAME);
  const constraints: QueryConstraint[] = [where("claimantId", "==", user.uid)];

  if (statusFilter) {
    constraints.push(where("status", "==", statusFilter));
  }

  constraints.push(orderBy("createdAt", "desc"));

  const q = query(colRef, ...constraints);
  const snap = await getDocs(q);

  return snap.docs.map((docSnap) => docSnap.data() as Claim);
}

export async function getAllClaims(
  db: Firestore,
): Promise<Claim[]> {
  const colRef = collection(db, COLLECTION_NAME);

  const q = query(
    colRef,
    orderBy("createdAt", "desc"),
  );

  const snap = await getDocs(q);

  return snap.docs.map(
    (docSnap) => docSnap.data() as Claim,
  );
}

export async function reviewClaim(
  _db: Firestore,
  auth: Auth,
  claimId: string,
  status: Extract<ClaimStatus, "approved" | "rejected" | "more_proof_required">,
  rejectionReason?: string,
  matchId?: string,
  verification?: { identityChecked: boolean; ownershipChecked: boolean; note: string },
): Promise<void> {
  if (!auth.currentUser) throw new Error("User is not authenticated.");
  await callBackend("reviewItemClaim", { claimId, status, rejectionReason: rejectionReason ?? null, matchId: matchId ?? null, verification: verification ?? null });
}

export async function confirmReturn(claimId: string, matchId?: string): Promise<void> {
  await callBackend("confirmItemReturn", { claimId, matchId: matchId ?? null });
}