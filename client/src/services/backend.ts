import { httpsCallable, type Functions } from "firebase/functions";

function apiBaseUrl(): string {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const raw = env?.VITE_API_URL?.trim() ?? "";
  return raw.replace(/\/+$/, "");
}

export function isApiBackendEnabled(): boolean {
  return apiBaseUrl().length > 0;
}

class BackendApiError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "BackendApiError";
    this.code = code.startsWith("functions/") ? code : `functions/${code}`;
  }
}

export async function callBackend<TReq = unknown, TRes = unknown>(
  name: string,
  payload?: TReq,
  functionsInstance?: Functions,
): Promise<TRes> {
  const { auth: defaultAuth, functions: defaultFunctions } = await import("../firebase.js");
  const baseUrl = apiBaseUrl();
  if (!baseUrl) {
    const callable = httpsCallable<TReq, TRes>(functionsInstance ?? defaultFunctions, name);
    const response = await callable((payload ?? {}) as TReq);
    return response.data;
  }

  const user = defaultAuth.currentUser;
  const token = user ? await user.getIdToken() : "";
  const response = await fetch(`${baseUrl}/api/${name}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload ?? {}),
  });

  const body = (await response.json().catch(() => ({}))) as {
    result?: TRes;
    error?: { code?: string; message?: string };
  };

  if (!response.ok) {
    throw new BackendApiError(
      body.error?.code ?? "internal",
      body.error?.message ?? `Request failed with status ${response.status}.`,
    );
  }

  return body.result as TRes;
}
