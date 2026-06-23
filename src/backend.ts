import * as vscode from "vscode";
import type { AdView } from "./statusBar";

// Tiny client for the Proofwait backend. Everything is fail-safe: a down /
// non-2xx / timed-out backend resolves to undefined/false and NEVER throws, so
// the editor UX is never affected.

function cfg() {
  return vscode.workspace.getConfiguration("proofwait");
}
function base() {
  return cfg().get<string>("backendUrl", "https://api.proofwait.com");
}

// Connectivity: true once a request reaches the backend (any HTTP status),
// false when the fetch throws (no network / backend down / timed out). The
// status bar reads this to show "No connection".
let online = true;
export function isOnline(): boolean {
  return online;
}

async function call(path: string, init: RequestInit, timeoutMs = 1500): Promise<Response | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${base()}${path}`, {
      ...init,
      signal: controller.signal,
      headers: { ...(init.headers ?? {}) },
    });
    online = true;
    return res;
  } catch {
    online = false;
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export type WinningAd = AdView & { creativeId: string; slotId: number };

/** Ask the auction (at display time) which ad to show. Passing the JWT lets the
 *  backend pick a TARGETED ad for this user; without it, the global slot ad is
 *  served. undefined if unavailable. */
export async function getNextCreative(token?: string): Promise<WinningAd | undefined> {
  const res = await call("/next-creative", {
    method: "GET",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res || !res.ok) return undefined;
  try {
    return (await res.json()) as WinningAd;
  } catch {
    return undefined;
  }
}

/** Anonymous install ping — counts unique devices (dedup by VS Code machineId)
 *  for the public install metric. No auth, best-effort, never throws. */
export async function postInstall(machineId: string, editor: string, os: string): Promise<void> {
  await call("/installs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ machineId, editor, os }),
  });
}

export interface ClientContext {
  locale?: string;
  editor?: string;
  os?: string;
  timezone?: string;
}

/** Report passive context (locale/editor/os/timezone) for targeting. Best-effort:
 *  never throws, ignored if it fails. Country is derived server-side from the IP. */
export async function postContext(ctx: ClientContext, token: string): Promise<void> {
  await call("/me/context", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(ctx),
  });
}

/** Real accrued+paid balance (USD) for the AUTHORIZED wallet. The backend reads
 *  the address from the JWT — the endpoint never exposes another user's balance. */
export async function getBalance(token: string): Promise<number | undefined> {
  const res = await call("/balance", { method: "GET", headers: { Authorization: `Bearer ${token}` } });
  if (!res || !res.ok) return undefined;
  try {
    const d = (await res.json()) as { totalUsd: number };
    return d.totalUsd;
  } catch {
    return undefined;
  }
}

// ---- auth: OAuth-style device login ---------------------------------------

export interface DeviceStart {
  userCode: string;
  deviceCode: string;
  verificationUri: string;
  interval: number;
  expiresAt: string;
}

/** Begin a device pairing. `label` is shown on the web approval page so the user
 *  can recognise this device (anti-phishing). Returns the codes. */
export async function deviceStart(label: string): Promise<DeviceStart | undefined> {
  const res = await call("/auth/device/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ label }),
  });
  if (!res || !res.ok) return undefined;
  try {
    return (await res.json()) as DeviceStart;
  } catch {
    return undefined;
  }
}

export type DeviceTokenResult =
  | { status: "pending" }
  | { status: "expired" }
  | { status: "approved"; token: string; address: string }
  | undefined;

/** Poll once for the pairing result. undefined on a transport error (retry). */
export async function deviceToken(deviceCode: string): Promise<DeviceTokenResult> {
  const res = await call("/auth/device/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ deviceCode }),
  });
  if (!res || !res.ok) return undefined;
  try {
    return (await res.json()) as DeviceTokenResult;
  } catch {
    return undefined;
  }
}

export interface ClickPayload {
  slotId: number;
  creativeId?: string;
}

/**
 * POST a click on the displayed ad. Authenticated with the extension's JWT — the
 * backend resolves the recipient from the authorized wallet, bills the advertiser
 * MULTIPLIER x the view price, and caps one click per (user, creative, slot).
 * Fire-and-forget from the caller's side: it must never delay opening the link.
 */
export async function postClick(body: ClickPayload, token: string): Promise<string | undefined> {
  const res = await call("/click", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  if (!res) return undefined;
  if (!res.ok) return `http_${res.status}`;
  try {
    const d = (await res.json()) as { status: string };
    return d.status;
  } catch {
    return "ok";
  }
}

export interface AttestPayload {
  slotId: number;
  creativeId?: string;
}

/**
 * POST one viewed ad SLOT. Authenticated with the extension's JWT — the backend
 * resolves WHERE the earnings go from the authorized wallet AND caps one
 * impression per (user, slot), so the client never decides the recipient and
 * multiple windows can't multiply earnings. Returns the status string.
 */
export async function postAttest(body: AttestPayload, token: string): Promise<string | undefined> {
  const res = await call("/attest", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  if (!res) return undefined;
  if (!res.ok) return `http_${res.status}`;
  try {
    const d = (await res.json()) as { status: string };
    return d.status;
  } catch {
    return "ok";
  }
}
