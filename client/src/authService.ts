import {
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type Auth,
  type User,
} from "firebase/auth";
import type { Functions } from "firebase/functions";

import { auth as defaultAuth, functions as defaultFunctions } from "./firebase.js";
import { callBackend } from "./services/backend.js";

export type AuthService = {
  readonly currentUser: User | null;
  onStateChanged(listener: (user: User | null) => void): () => void;
  signIn(): Promise<User | null>;
  completeRedirectSignIn(): Promise<User | null>;
  initializeProfile(): Promise<void>;
  signOut(): Promise<void>;
};

const REDIRECT_FALLBACK_CODES = new Set([
  "auth/popup-blocked",
  "auth/operation-not-supported-in-this-environment",
]);

/**
 * Authentication establishes identity. AuthProvider gates application access
 * until profile initialization succeeds, including for restored sessions.
 */
export function createAuthService(auth: Auth, functions: Functions): AuthService {
  const googleProvider = new GoogleAuthProvider();

  return {
    get currentUser() {
      return auth.currentUser;
    },
    onStateChanged(listener) {
      return onAuthStateChanged(auth, listener);
    },
    async signIn() {
      try {
        const result = await signInWithPopup(auth, googleProvider);
        return result.user;
      } catch (error) {
        const code = typeof error === "object" && error !== null && "code" in error
          ? String((error as { code?: unknown }).code)
          : "";
        if (REDIRECT_FALLBACK_CODES.has(code)) {
          await signInWithRedirect(auth, googleProvider);
          return null;
        }
        throw error;
      }
    },
    async completeRedirectSignIn() {
      const result = await getRedirectResult(auth);
      return result?.user ?? null;
    },
    async initializeProfile() {
      await callBackend("initializeProfile", {}, functions);
    },
    signOut: () => signOut(auth),
  };
}

export const authService = createAuthService(defaultAuth, defaultFunctions);
