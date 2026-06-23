import * as vscode from "vscode";
import * as os from "node:os";
import { randomBytes } from "node:crypto";
import { startBridge } from "./bridgeServer";
import { capture } from "./telemetry";
import { writePort, removePort } from "./portRegistry";
import { getNextCreative, getBalance, postAttest, postClick, postContext, postInstall, deviceStart, deviceToken, isOnline, type WinningAd } from "./backend";
import {
  initStatusBar,
  renderIdle,
  renderAd,
  renderNoConnection,
  renderUnauthorized,
  OPEN_AD_COMMAND,
  AUTHORIZE_COMMAND,
} from "./statusBar";

const TOKEN_KEY = "proofwait.token"; // SecretStorage: the extension JWT
const BRIDGE_SECRET_KEY = "proofwait.bridgeSecret"; // SecretStorage: local-bridge secret
const ADDRESS_KEY = "proofwait.address"; // globalState: the authorized wallet
const POLL_MS = 2000; // how often we re-check the backend's current ad slot

/** The ad slot currently displayed (mirrors the backend slot clock). */
interface Slot {
  creativeId: string;
  slotId: number;
  url?: string;
}

interface ProofwaitState {
  token: string | undefined;
  address: string | undefined;
  earnings: number;
  thinking: boolean;
  /** The slot currently on screen (from the last /next-creative poll). */
  shown: Slot | undefined;
  /** Whether the window was focused during the currently-shown slot (= watched). */
  shownFocused: boolean;
  /** Whether any full slot has been attested this thinking session. */
  attestedAnySlot: boolean;
  /** Landing URL of the showing ad (opened on click). */
  currentAdUrl: string | undefined;
  pollTimer: NodeJS.Timeout | undefined;
}

let state: ProofwaitState;
let context: vscode.ExtensionContext;
let output: vscode.OutputChannel;

export async function activate(ctx: vscode.ExtensionContext): Promise<void> {
  context = ctx;
  const cfg = vscode.workspace.getConfiguration("proofwait");
  state = {
    token: undefined,
    address: undefined,
    earnings: 0,
    thinking: false,
    shown: undefined,
    shownFocused: false,
    attestedAnySlot: false,
    currentAdUrl: undefined,
    pollTimer: undefined,
  };

  output = vscode.window.createOutputChannel("Proofwait");
  ctx.subscriptions.push(output);

  initStatusBar();
  renderUnauthorized();
  void loadSession();
  const balanceTimer = setInterval(() => void refreshBalance(), 15_000);
  ctx.subscriptions.push({ dispose: () => clearInterval(balanceTimer) });

  // Bridge for Claude Code hooks. Each window publishes its bound port for its
  // workspace so the hook reaches the right window (multi-window safe).
  const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  let portFile: string | undefined;
  const bridgeSecret = await resolveBridgeSecret(ctx, cfg);
  const bridge = startBridge({
    preferredPort: cfg.get<number>("port", 7777),
    secret: bridgeSecret,
    onEvent: (event) => {
      if (event === "thinking_start") {
        startThinking();
      } else if (event === "thinking_stop") {
        stopThinking();
      }
    },
    onListening: (port) => {
      // Publish port + secret together so the hook reaches THIS window's bridge
      // with the matching secret (the file is owner-only, see portRegistry).
      if (workspaceFolder) portFile = writePort(workspaceFolder, port, bridgeSecret);
    },
  });

  ctx.subscriptions.push(
    bridge,
    { dispose: () => removePort(portFile) },
    vscode.commands.registerCommand(AUTHORIZE_COMMAND, authorize),
    vscode.commands.registerCommand(OPEN_AD_COMMAND, openAd),
  );

  // Ping activation at most once/day per machine (reloads + multi-window would
  // otherwise spam the event) — unique machines still count as installs.
  const ACTIVATED_KEY = "proofwait.activatedPingAt";
  const last = ctx.globalState.get<number>(ACTIVATED_KEY) ?? 0;
  if (Date.now() - last > 86_400_000) {
    capture("extension_activated");
    void ctx.globalState.update(ACTIVATED_KEY, Date.now());
  }

  // Install ping (counts unique devices) — independent of the daily gate above.
  // Fires on a version change (so updates re-count) or if not pinged in 12h.
  // The server dedups by machineId, so re-pings only refresh last-seen.
  const INSTALL_AT = "proofwait.installPingAt";
  const INSTALL_VER = "proofwait.installPingVersion";
  const version = (vscode.extensions.getExtension("proofwait.proofwait-extension")?.packageJSON?.version as string) ?? "0";
  const pingedAt = ctx.globalState.get<number>(INSTALL_AT) ?? 0;
  const pingedVer = ctx.globalState.get<string>(INSTALL_VER) ?? "";
  if (version !== pingedVer || Date.now() - pingedAt > 43_200_000) {
    void postInstall(vscode.env.machineId, vscode.env.appName, osLabel());
    void ctx.globalState.update(INSTALL_AT, Date.now());
    void ctx.globalState.update(INSTALL_VER, version);
  }
}

export function deactivate(): void {
  clearPoll();
}

/**
 * The secret for the LOCAL hook bridge. We avoid a shipped constant default (the
 * source is public): if the user explicitly set `proofwait.secret`, honor it;
 * otherwise generate a stable per-install random secret kept in SecretStorage.
 * Either way it's published to the per-workspace registry (owner-only) for the
 * hook — it never leaves the machine and is unrelated to the backend.
 */
async function resolveBridgeSecret(ctx: vscode.ExtensionContext, cfg: vscode.WorkspaceConfiguration): Promise<string> {
  const configured = cfg.get<string>("secret", "");
  // Treat the legacy shipped default as "not set" so it never gates anything.
  if (configured && configured !== "proofwait-dev-secret") return configured;
  let secret = await ctx.secrets.get(BRIDGE_SECRET_KEY);
  if (!secret) {
    secret = randomBytes(24).toString("hex");
    await ctx.secrets.store(BRIDGE_SECRET_KEY, secret);
  }
  return secret;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ---- session --------------------------------------------------------------

async function loadSession(): Promise<void> {
  state.token = await context.secrets.get(TOKEN_KEY);
  state.address = context.globalState.get<string>(ADDRESS_KEY) ?? undefined;
  if (state.token && state.address) {
    renderIdle(state.earnings);
    void refreshBalance();
    void reportContext();
  } else {
    renderUnauthorized();
  }
}

/** Report passive targeting context (locale/editor/os/timezone). Best-effort. */
/** Human OS label for context/install telemetry. */
function osLabel(): string {
  const p = os.platform();
  return p === "darwin" ? "macOS" : p === "win32" ? "Windows" : p === "linux" ? "Linux" : p;
}

function reportContext(): void {
  if (!state.token) return;
  const osName = osLabel();
  let timezone: string | undefined;
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    /* ignore */
  }
  void postContext({ locale: vscode.env.language, editor: vscode.env.appName, os: osName, timezone }, state.token);
}

async function clearSession(): Promise<void> {
  await context.secrets.delete(TOKEN_KEY);
  await context.globalState.update(ADDRESS_KEY, undefined);
  state.token = undefined;
  state.address = undefined;
  state.earnings = 0;
}

/** Authorize in one navigation: open the website with the pairing code. */
async function authorize(): Promise<void> {
  const label = `${vscode.env.appName} · ${os.hostname()}`;
  const start = await deviceStart(label);
  if (!start) {
    void vscode.window.showErrorMessage("Proofwait: couldn't reach the backend to sign in.");
    return;
  }

  const url = `${start.verificationUri}?code=${encodeURIComponent(start.userCode)}`;
  void vscode.env.openExternal(vscode.Uri.parse(url));

  const result = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: "Proofwait: authorizing in your browser…", cancellable: true },
    async (_p, cancel) => {
      const deadline = Date.parse(start.expiresAt);
      const interval = Math.max(2, start.interval) * 1000;
      while (Date.now() < deadline && !cancel.isCancellationRequested) {
        await sleep(interval);
        if (cancel.isCancellationRequested) return undefined;
        const r = await deviceToken(start.deviceCode);
        if (!r) continue;
        if (r.status === "approved") return r;
        if (r.status === "expired") return "expired" as const;
      }
      return undefined;
    },
  );

  if (result === undefined || result === "expired") {
    void vscode.window.showWarningMessage("Proofwait: authorization expired or was cancelled. Click to try again.");
    renderUnauthorized();
    return;
  }

  await context.secrets.store(TOKEN_KEY, result.token);
  await context.globalState.update(ADDRESS_KEY, result.address);
  state.token = result.token;
  state.address = result.address;
  state.earnings = 0;
  renderIdle(state.earnings);
  void refreshBalance();
  reportContext();
  capture("extension_authorized");
  void vscode.window.showInformationMessage(`Proofwait: authorized. Earnings go to ${result.address.slice(0, 10)}….`);
}

// ---- ad lifecycle (backend slot clock) ------------------------------------

function clearPoll(): void {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = undefined;
  }
}

/** Open the landing URL of the currently shown ad (fired by clicking the line).
 *  Reports the click to the backend (billed + profiled) and appends UTM params,
 *  but NEVER lets either step block opening the link. */
function openAd(): void {
  const slot = state.shown;
  const raw = slot?.url ?? state.currentAdUrl;
  if (!raw) {
    return;
  }
  const base = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;

  // Report the click so it can be billed/attributed. Fire-and-forget.
  if (slot && state.token) void reportClick(slot, state.token);

  // Tag the outbound link so the advertiser sees the source in their analytics.
  let target = base;
  try {
    const u = new URL(base);
    u.searchParams.set("utm_source", "proofwait");
    u.searchParams.set("utm_medium", "ide_statusbar");
    if (slot?.creativeId) u.searchParams.set("utm_campaign", slot.creativeId);
    target = u.toString();
  } catch {
    /* malformed URL — open it as-is rather than dropping the click-through */
  }
  void vscode.env.openExternal(vscode.Uri.parse(target));
}

/** Send the click to the backend; sign out if the token was rejected. */
async function reportClick(slot: Slot, token: string): Promise<void> {
  const result = await postClick({ slotId: slot.slotId, creativeId: slot.creativeId }, token);
  if (result === "http_401") {
    output.appendLine(`[click] token rejected — signing out`);
    await clearSession();
    if (!state.thinking) renderUnauthorized();
    return;
  }
  if (result === undefined) {
    output.appendLine(`[click] not sent (backend offline?); ignored`);
  } else if (result.startsWith("http_")) {
    output.appendLine(`[click] backend replied ${result.slice(5)} — ignored`);
  } else {
    output.appendLine(`click slot ${slot.slotId} sent: status ${result}`);
    void refreshBalance();
  }
}

/**
 * The assistant began working. Poll the backend's slot clock: every window shows
 * the SAME ad for a slot, and the backend caps one impression per (user, slot),
 * so multiple windows never multiply a single viewing.
 */
function startThinking(): void {
  clearPoll();
  if (!state.token) {
    renderUnauthorized(); // must authorize to earn
    return;
  }
  state.thinking = true;
  state.attestedAnySlot = false;
  state.shown = undefined;
  state.shownFocused = false;

  if (!isOnline()) {
    renderNoConnection();
  }
  void poll();
  state.pollTimer = setInterval(() => void poll(), POLL_MS);
}

/** Re-check the backend's current ad slot; rotate display + attest on slot change. */
async function poll(): Promise<void> {
  if (!state.thinking) {
    return;
  }
  const ad = await getNextCreative(state.token);
  if (!state.thinking) {
    return;
  }
  if (!ad) {
    if (!isOnline()) {
      renderNoConnection();
    } else {
      renderIdle(state.earnings); // no eligible advertiser this slot
    }
    return;
  }
  // Only "watched" slots count: the window must be focused (not backgrounded /
  // alt-tabbed away) at some point during the slot.
  const focused = vscode.window.state.focused;
  if (state.shown && ad.slotId !== state.shown.slotId) {
    // slot ended -> count the previous slot only if it was actually watched
    if (state.shownFocused) {
      void attestSlot(state.shown);
      state.attestedAnySlot = true;
    }
    state.shownFocused = false; // reset for the new slot
  }
  state.shownFocused = state.shownFocused || focused;
  state.shown = { creativeId: ad.creativeId, slotId: ad.slotId, url: ad.url };
  state.currentAdUrl = ad.url;
  renderAd(ad as WinningAd);
}

/**
 * The assistant stopped. The current slot counts only if NO full slot has been
 * attested yet (first-slot rule: < one slot of work still earns once); otherwise
 * the partial slot is discarded so a 6s request counts 1, not 2.
 */
function stopThinking(): void {
  clearPoll();
  const shown = state.shown;
  const attestedAny = state.attestedAnySlot;
  const shownFocused = state.shownFocused || vscode.window.state.focused;
  const wasThinking = state.thinking;
  state.thinking = false;
  state.shown = undefined;
  state.currentAdUrl = undefined;

  if (!state.token) {
    renderUnauthorized();
    return;
  }
  if (isOnline()) {
    renderIdle(state.earnings);
  } else {
    renderNoConnection();
  }
  // First-slot rule, but still only if the window was actually watched.
  if (wasThinking && shown && !attestedAny && shownFocused) {
    void attestSlot(shown);
  }
}

/**
 * Attest one viewed slot. The backend caps one impression per (user, slot), so
 * if other windows already attested this slot it's a harmless no-op.
 */
async function attestSlot(slot: Slot): Promise<void> {
  if (!state.token) {
    return;
  }
  const result = await postAttest({ slotId: slot.slotId, creativeId: slot.creativeId }, state.token);
  if (result === "http_401") {
    output.appendLine(`[attest] token rejected — signing out`);
    await clearSession();
    if (!state.thinking) renderUnauthorized();
    return;
  }
  if (result === undefined) {
    output.appendLine(`[attest] not sent (backend offline?); ignored`);
  } else if (result.startsWith("http_")) {
    output.appendLine(`[attest] backend replied ${result.slice(5)} — ignored`);
  } else {
    output.appendLine(`slot ${slot.slotId} sent: status ${result}`);
  }
  void refreshBalance();
}

/** Pull the real accrued+paid balance for the authorized wallet. */
async function refreshBalance(): Promise<void> {
  if (!state.token || !state.address) {
    if (!state.thinking) renderUnauthorized();
    return;
  }
  const balance = await getBalance(state.token);
  if (typeof balance === "number") {
    state.earnings = balance;
    if (!state.thinking) {
      renderIdle(state.earnings);
    }
  } else if (!isOnline() && !state.thinking) {
    renderNoConnection();
  }
}
