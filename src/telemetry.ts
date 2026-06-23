import * as vscode from "vscode";

// Anonymous activation telemetry. Respects the editor's telemetry setting
// (vscode.env.isTelemetryEnabled) and sends only a stable, anonymized machine id
// (vscode.env.machineId) — never a wallet address, prompt, or code. The public
// PostHog key is fetched from the backend's /config

const POLL_TIMEOUT_MS = 2000;

function backendBase(): string {
  return vscode.workspace.getConfiguration("proofwait").get<string>("backendUrl", "https://api.proofwait.com");
}

interface PhConfig {
  key: string;
  host: string;
}
let configPromise: Promise<PhConfig | null> | undefined;

async function loadConfig(): Promise<PhConfig | null> {
  try {
    const res = await fetch(`${backendBase()}/config`, { signal: AbortSignal.timeout(POLL_TIMEOUT_MS) });
    if (!res.ok) return null;
    const d = (await res.json()) as { posthogKey?: string; posthogHost?: string };
    if (!d.posthogKey) return null;
    return { key: d.posthogKey, host: d.posthogHost || "https://us.i.posthog.com" };
  } catch {
    return null;
  }
}

/** Fire-and-forget capture. No-ops when telemetry is disabled or unconfigured. */
export function capture(event: string, properties: Record<string, unknown> = {}): void {
  if (!vscode.env.isTelemetryEnabled) return;
  configPromise ??= loadConfig();
  void configPromise.then((cfg) => {
    if (!cfg) return;
    void fetch(`${cfg.host}/capture/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: cfg.key,
        event,
        distinct_id: vscode.env.machineId, // anonymized, stable, non-PII
        properties: {
          ...properties,
          editor: vscode.env.appName,
          $process_person_profile: false, // don't create person profiles for anon ids
        },
      }),
    }).catch(() => {});
  });
}
