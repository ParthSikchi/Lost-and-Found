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
  CreateFoundItemInput,
  FoundItem,
  FoundItemStatus,
  UpdateFoundItemInput,
} from "../../types/foundItem.js";
import { getAuthorizationContext } from "../authorizationContext.js";
import { callBackend, isApiBackendEnabled } from "../backend.js";
import { ServiceError, withDataLayerError } from "../serviceError.js";
import {
  validateCreateFoundItem,
  validateFoundItemId,
  validateFoundItemStatus,
  validateUpdateFoundItem,
} from "./itemValidation.js";

const COLLECTION_NAME = "foundItems";

export async function createFoundItem(
  db: Firestore,
  auth: Auth,
  input: CreateFoundItemInput,
): Promise<string> {
  const authContext = await getAuthorizationContext(auth);
  if (!authContext.isAuthenticated) {
    throw new ServiceError("unauthorized", "Authentication is required.");
  }
  validateCreateFoundItem(input);

  const newRef = doc(collection(db, COLLECTION_NAME));
  const timestamp = serverTimestamp();

  const itemData = {
    ...input,
    id: newRef.id,
    finderId: authContext.uid,
    status: "active" as const,
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  await withDataLayerError(setDoc(newRef, itemData));
  if (isApiBackendEnabled()) {
    void callBackend("reconcileReport", { kind: "found", itemId: newRef.id }).catch(() => undefined);
  }
  return newRef.id;
}

export async function getFoundItem(
  db: Firestore,
  itemId: string,
): Promise<FoundItem | null> {
  validateFoundItemId(itemId);
  const docRef = doc(db, COLLECTION_NAME, itemId);
  const snap = await withDataLayerError(getDoc(docRef));

  if (!snap.exists()) {
    return null;
  }

  return snap.data() as FoundItem;
}

export async function updateFoundItem(
  db: Firestore,
  itemId: string,
  input: UpdateFoundItemInput,
): Promise<void> {
  validateFoundItemId(itemId);
  validateUpdateFoundItem(input);
  const docRef = doc(db, COLLECTION_NAME, itemId);

  // Omit immutable fields even if supplied in input
  const { finderId, status, createdAt, id, ...allowedUpdates } = input as Record<
    string,
    unknown
  >;

  await withDataLayerError(updateDoc(docRef, {
    ...allowedUpdates,
    updatedAt: serverTimestamp(),
  }));
  if (isApiBackendEnabled()) {
    void callBackend("reconcileReport", { kind: "found", itemId }).catch(() => undefined);
  }
}

export async function archiveFoundItem(db: Firestore, itemId: string): Promise<void> {
  validateFoundItemId(itemId);
  // Rules require the current report to be active and the caller to own it (or be admin).
  await withDataLayerError(updateDoc(doc(db, COLLECTION_NAME, itemId), {
    status: "archived",
    updatedAt: serverTimestamp(),
  }));
  if (isApiBackendEnabled()) {
    void callBackend("reconcileReport", { kind: "found", itemId }).catch(() => undefined);
  }
}

export async function getMyFoundItems(
  db: Firestore,
  auth: Auth,
  statusFilter?: FoundItemStatus,
): Promise<FoundItem[]> {
  const authContext = await getAuthorizationContext(auth);
  if (!authContext.isAuthenticated) {
    throw new ServiceError("unauthorized", "Authentication is required.");
  }
  if (statusFilter !== undefined) validateFoundItemStatus(statusFilter);

  const colRef = collection(db, COLLECTION_NAME);
  const constraints: QueryConstraint[] = [where("finderId", "==", authContext.uid)];

  if (statusFilter) {
    constraints.push(where("status", "==", statusFilter));
  }

  constraints.push(orderBy("createdAt", "desc"));

  const q = query(colRef, ...constraints);
  const snap = await withDataLayerError(getDocs(q));

  return snap.docs.map((docSnap) => docSnap.data() as FoundItem);
}
