import { randomUUID } from "node:crypto";
import cors from "cors";
import express, { type Request, type Response } from "express";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth, type DecodedIdToken } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

import {
  confirmItemReturn,
  getChatContact,
  initializeProfile,
  reportClaimDispute,
  reviewItemClaim,
  saveContactPreferences,
  sendChatMessage,
  setAdministrator,
  submitClaim,
  syncMyConversations,
  uploadReportImage,
} from "../../functions/lib/index.js";
import { notifyClaimReviewRecipients } from "../../functions/lib/claimNotifications.js";
import { reconcileReport } from "../../functions/lib/matchingTriggers.js";
import { handleMatchCreated } from "../../functions/lib/notificationTriggers.js";

function initFirebaseAdmin(): void {
  if (getApps().length > 0) return;
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (raw && raw.trim().length > 0) {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    initializeApp({ credential: cert(parsed) });
    return;
  }
  initializeApp();
}

initFirebaseAdmin();

const app = express();
const allowedOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(",").map((v) => v.trim()).filter(Boolean)
  : true;

app.use(cors({ origin: allowedOrigins, credentials: true }));
app.use(express.json({ limit: "6mb" }));

const ERROR_HTTP_STATUS: Record<string, number> = {
  "invalid-argument": 400,
  "unauthenticated": 401,
  "permission-denied": 403,
  "not-found": 404,
  "already-exists": 409,
  "failed-precondition": 412,
  "resource-exhausted": 429,
  "unavailable": 503,
};

class ApiError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function sendError(res: Response, err: unknown): void {
  if (err && typeof err === "object" && "code" in err && "message" in err && typeof (err as { code: unknown }).code === "string") {
    const code = (err as { code: string }).code;
    const message = String((err as { message: unknown }).message);
    if (code in ERROR_HTTP_STATUS) {
      res.status(ERROR_HTTP_STATUS[code] ?? 500).json({ error: { code, message } });
      return;
    }
  }
  const message = err instanceof Error ? err.message : "Internal server error.";
  console.error("[render-api]", err);
  res.status(500).json({ error: { code: "internal", message } });
}

async function verifyBearerToken(req: Request): Promise<{ uid: string; token: DecodedIdToken }> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    throw new ApiError("unauthenticated", "Authentication is required.");
  }
  const idToken = header.slice("Bearer ".length).trim();
  if (!idToken) {
    throw new ApiError("unauthenticated", "Authentication is required.");
  }
  try {
    const decoded = await getAuth().verifyIdToken(idToken, true);
    return { uid: decoded.uid, token: decoded };
  } catch {
    throw new ApiError("unauthenticated", "Invalid or expired authentication token.");
  }
}

type RunnableCallable = {
  run: (request: { auth: { uid: string; token: DecodedIdToken }; data: unknown; rawRequest: unknown; acceptsStreaming: boolean }) => Promise<unknown>;
};

function mountCallable(
  path: string,
  fn: RunnableCallable,
  afterSuccess?: (result: unknown, auth: { uid: string; token: DecodedIdToken }, body: unknown) => Promise<void>,
): void {
  app.post(path, async (req, res) => {
    try {
      const auth = await verifyBearerToken(req);
      const result = await fn.run({ auth, data: req.body ?? {}, rawRequest: {}, acceptsStreaming: false });
      if (afterSuccess) {
        await afterSuccess(result, auth, req.body ?? {});
      }
      res.status(200).json({ result: result ?? null });
    } catch (err) {
      sendError(res, err);
    }
  });
}

app.get("/health", (_req, res) => {
  res.status(200).json({ status: "ok", service: "render-express-api" });
});

app.get("/api/healthCheck", (_req, res) => {
  res.status(200).json({ status: "ok", service: "render-express-api" });
});

mountCallable("/api/initializeProfile", initializeProfile as unknown as RunnableCallable);
mountCallable("/api/setAdministrator", setAdministrator as unknown as RunnableCallable);
mountCallable("/api/reviewItemClaim", reviewItemClaim as unknown as RunnableCallable);
mountCallable("/api/confirmItemReturn", confirmItemReturn as unknown as RunnableCallable);
mountCallable("/api/uploadReportImage", uploadReportImage as unknown as RunnableCallable);
mountCallable("/api/syncMyConversations", syncMyConversations as unknown as RunnableCallable);
mountCallable("/api/saveContactPreferences", saveContactPreferences as unknown as RunnableCallable);
mountCallable("/api/getChatContact", getChatContact as unknown as RunnableCallable);
mountCallable("/api/sendChatMessage", sendChatMessage as unknown as RunnableCallable);

mountCallable(
  "/api/submitClaim",
  submitClaim as unknown as RunnableCallable,
  async (result) => {
    const claimId = (result as { claimId?: string } | null)?.claimId;
    if (!claimId) return;
    const snap = await getFirestore().doc(`claims/${claimId}`).get();
    const data = snap.data();
    if (data) {
      await notifyClaimReviewRecipients(claimId, data, `submit_${claimId}_${randomUUID()}`);
    }
  },
);

mountCallable(
  "/api/reportClaimDispute",
  reportClaimDispute as unknown as RunnableCallable,
  async (_result, _auth, body) => {
    const claimId = (body as { claimId?: string } | null)?.claimId;
    if (!claimId) return;
    const snap = await getFirestore().doc(`claims/${claimId}`).get();
    const data = snap.data();
    if (data) {
      await notifyClaimReviewRecipients(claimId, data, `dispute_${claimId}_${randomUUID()}`);
    }
  },
);

// Replaces Firestore onDocumentCreated/Updated triggers on Firebase Spark
app.post("/api/reconcileReport", async (req, res) => {
  try {
    const auth = await verifyBearerToken(req);
    const { kind, itemId } = (req.body ?? {}) as { kind?: unknown; itemId?: unknown };
    if ((kind !== "lost" && kind !== "found") || typeof itemId !== "string" || itemId.length === 0) {
      throw new ApiError("invalid-argument", "Expected kind ('lost' | 'found') and itemId.");
    }
    const collection = kind === "lost" ? "lostItems" : "foundItems";
    const ownerField = kind === "lost" ? "ownerId" : "finderId";
    const snap = await getFirestore().collection(collection).doc(itemId).get();
    if (!snap.exists) {
      throw new ApiError("not-found", "Report not found.");
    }
    const isAdmin = auth.token.admin === true;
    if (!isAdmin && snap.get(ownerField) !== auth.uid) {
      throw new ApiError("permission-denied", "Only the report owner or an admin can reconcile this report.");
    }
    const createdMatchIds = await reconcileReport(kind, itemId);
    for (const matchId of createdMatchIds) {
      await handleMatchCreated(matchId);
    }
    res.status(200).json({ result: { createdMatchIds } });
  } catch (err) {
    sendError(res, err);
  }
});

app.post("/api/notifyClaimReview", async (req, res) => {
  try {
    const auth = await verifyBearerToken(req);
    const { claimId } = (req.body ?? {}) as { claimId?: unknown };
    if (typeof claimId !== "string" || claimId.length === 0) {
      throw new ApiError("invalid-argument", "Expected claimId.");
    }
    const snap = await getFirestore().doc(`claims/${claimId}`).get();
    const data = snap.data();
    if (!data) {
      throw new ApiError("not-found", "Claim not found.");
    }
    const isAdmin = auth.token.admin === true;
    if (!isAdmin && data.claimantId !== auth.uid) {
      throw new ApiError("permission-denied", "Only the claimant or an admin can trigger claim review notifications.");
    }
    await notifyClaimReviewRecipients(claimId, data, `resubmit_${claimId}_${randomUUID()}`);
    res.status(200).json({ result: { notified: true } });
  } catch (err) {
    sendError(res, err);
  }
});

const port = Number(process.env.PORT ?? 3001);
app.listen(port, () => {
  console.log(`[render-api] Listening on port ${port}`);
});
