import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

export function initFirebaseAdmin(): void {
  if (getApps().length > 0) return;
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (raw && raw.trim().length > 0) {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.private_key === "string") {
      parsed.private_key = parsed.private_key.replace(/\\n/g, "\n");
    }
    const projectId = typeof parsed.project_id === "string" ? parsed.project_id : undefined;
    initializeApp({
      credential: cert(parsed),
      ...(projectId ? { projectId } : {}),
    });
    return;
  }
  initializeApp();
}

export { getAuth, getFirestore };
