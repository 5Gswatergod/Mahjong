import type { GuestAuthResponse } from "@taiwan-mahjong/shared";

const sessionStorageKey = "mahjong.guestSession";

export class AuthExpiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthExpiredError";
  }
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    if (code) {
      this.code = code;
    }
  }
}

export async function api<T>(path: string, token: string, init: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`
  };
  if (init.body) {
    headers["Content-Type"] = "application/json";
  }

  const response = await fetch(path, {
    ...init,
    headers: {
      ...(init.headers ?? {}),
      ...headers
    }
  });
  const payload = await readJson(response);
  if (!response.ok) {
    const message = errorMessage(payload, "請求未完成，請稍後再試。");
    if (response.status === 401) {
      throw new AuthExpiredError(message);
    }
    throw new ApiError(message, response.status, errorCode(payload));
  }
  return payload as T;
}

export async function requestGuestSession(name: string | undefined): Promise<GuestAuthResponse> {
  const response = await fetch("/api/auth/guest", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: name || undefined })
  });
  const payload = await readJson(response);
  if (!response.ok) {
    throw new Error(errorMessage(payload, "建立訪客身分失敗。"));
  }
  return payload as GuestAuthResponse;
}

export async function updateGuestSessionName(token: string, name: string): Promise<GuestAuthResponse> {
  return api<GuestAuthResponse>("/api/auth/guest", token, {
    method: "PATCH",
    body: JSON.stringify({ name })
  });
}

export function saveSession(session: GuestAuthResponse): void {
  try { localStorage.setItem(sessionStorageKey, JSON.stringify(session)); } catch { /* In-memory React session remains usable. */ }
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

function errorMessage(payload: unknown, fallback: string): string {
  if (payload && typeof payload === "object" && "message" in payload && typeof payload.message === "string") {
    return payload.message;
  }
  return fallback;
}

function errorCode(payload: unknown): string | undefined {
  if (payload && typeof payload === "object" && "code" in payload && typeof payload.code === "string") {
    return payload.code;
  }
  return undefined;
}

export function readSession(): GuestAuthResponse | null {
  try {
    const raw = localStorage.getItem(sessionStorageKey);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === "object" && "playerId" in value && typeof value.playerId === "string" && "name" in value && typeof value.name === "string" && "token" in value && typeof value.token === "string") return value as GuestAuthResponse;
  } catch { /* Storage is optional. */ }
  clearSession(); return null;
}

export function clearSession(): void {
  try { localStorage.removeItem(sessionStorageKey); } catch { /* Storage is optional. */ }
}
