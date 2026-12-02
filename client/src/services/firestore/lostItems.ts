import type { Auth } from "firebase/auth";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Firestore,
  type QueryConstraint,
} from "firebase/firestore";
import type {
  CreateLostItemInput,
  LostItem,
  LostItemStatus,
  UpdateLostItemInput,
} from "../../types/lostItem.js";
import { getAuthorizationContext } from "../authorizationContext.js";
import { callBackend, isApiBackendEnabled } from "../backend.js";
import { ServiceError, withDataLayerError } from "../serviceError.js";
import {
  validateCreateLostItem,
  validateLostItemId,
  validateLostItemStatus,
  validateUpdateLostItem,
} from "./itemValidation.js";

const COLLECTION_NAME = "lostItems";

export async function createLostItem(
  db: Firestore,
  auth: Auth,
  input: CreateLostItemInput,
): Promise<string> {
  const authContext = await getAuthorizationContext(auth);
  if (!authContext.isAuthenticated) {
    throw new ServiceError("unauthorized", "Authentication is required.");
  }
  validateCreateLostItem(input);

  const newRef = doc(collection(db, COLLECTION_NAME));
  const timestamp = serverTimestamp();

  const itemData = {
    ...input,
    id: newRef.id,
    ownerId: authContext.uid,
    status: "active" as const,
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  await withDataLayerError(setDoc(newRef, itemData));
  if (isApiBackendEnabled()) {
    void callBackend("reconcileReport", { kind: "lost", itemId: newRef.id }).catch(() => undefined);
  }
  return newRef.id;
}

export async function getLostItem(
  db: Firestore,
  itemId: string,
): Promise<LostItem | null> {
  validateLostItemId(itemId);
  const docRef = doc(db, COLLECTION_NAME, itemId);
  const snap = await withDataLayerError(getDoc(docRef));

  if (!snap.exists()) {
    return null;
  }

  return snap.data() as LostItem;
}

export async function updateLostItem(
  db: Firestore,
  itemId: string,
  input: UpdateLostItemInput,
): Promise<void> {
  validateLostItemId(itemId);
  validateUpdateLostItem(input);
  const docRef = doc(db, COLLECTION_NAME, itemId);

  // Omit immutable fields even if supplied in input
  const { ownerId, status, createdAt, id, ...allowedUpdates } = input as Record<
    string,
    unknown
  >;

  await withDataLayerError(updateDoc(docRef, {
    ...allowedUpdates,
    updatedAt: serverTimestamp(),
  }));
  if (isApiBackendEnabled()) {
    void callBackend("reconcileReport", { kind: "lost", itemId }).catch(() => undefined);
  }
}

export async function archiveLostItem(db: Firestore, itemId: string): Promise<void> {
  validateLostItemId(itemId);
  // Rules require the current report to be active and the caller to own it (or be admin).
  await withDataLayerError(updateDoc(doc(db, COLLECTION_NAME, itemId), {
    status: "archived",
    updatedAt: serverTimestamp(),
  }));
  if (isApiBackendEnabled()) {
    void callBackend("reconcileReport", { kind: "lost", itemId }).catch(() => undefined);
  }
}

export async function getMyLostItems(
  db: Firestore,
  auth: Auth,
  statusFilter?: LostItemStatus,
): Promise<LostItem[]> {
  const authContext = await getAuthorizationContext(auth);
  if (!authContext.isAuthenticated) {
    throw new ServiceError("unauthorized", "Authentication is required.");
  }
  if (statusFilter !== undefined) validateLostItemStatus(statusFilter);

  const colRef = collection(db, COLLECTION_NAME);
  const constraints: QueryConstraint[] = [where("ownerId", "==", authContext.uid)];

  if (statusFilter) {
    constraints.push(where("status", "==", statusFilter));
  }

  constraints.push(orderBy("createdAt", "desc"));

  const q = query(colRef, ...constraints);
  const snap = await withDataLayerError(getDocs(q));

  return snap.docs.map((docSnap) => docSnap.data() as LostItem);
}
