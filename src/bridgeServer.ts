import * as http from "http";
import * as vscode from "vscode";

export interface BridgeOptions {
  /** Preferred TCP port. If busy, the next free port is used (multi-window). */
  preferredPort: number;
  /** Shared secret required in the X-Proofwait-Secret header. */
  secret: string;
  /** Called with the event name ("thinking_start" | "thinking_stop"). */
  onEvent: (event: string) => void;
  /** Called with the port actually bound, so the caller can publish it. */
  onListening?: (port: number) => void;
}

const SECRET_HEADER = "x-proofwait-secret";
const MAX_BODY_BYTES = 1024;
const MAX_PORT_TRIES = 16;

/**
 * Local bridge so Claude Code hooks (which run in non-interactive shells and
 * can't touch the status bar) can drive the UI. The extension is the server;
 * the hook is a tiny HTTP client. Bound strictly to 127.0.0.1 — never exposed
 * off the machine.
 *
 * Multi-window safe: if the preferred port is taken (another Cursor window), it
 * walks to the next free port instead of failing, and reports the bound port via
 * `onListening` so the hook can be routed to the right window.
 *
 * Returns a Disposable that closes the server (call in deactivate / via
 * context.subscriptions) so the port is always released.
 */
export function startBridge(opts: BridgeOptions): vscode.Disposable {
  const handler = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    if (req.method !== "POST" || req.url !== "/event") {
      res.writeHead(404);
      res.end();
      return;
    }

    // Shared-secret gate: requests without the matching secret are ignored.
    const provided = req.headers[SECRET_HEADER];
    if (typeof provided !== "string" || provided !== opts.secret) {
      res.writeHead(401);
      res.end();
      return;
    }

    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
      if (body.length > MAX_BODY_BYTES) {
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        const json = JSON.parse(body || "{}");
        if (typeof json.event === "string") {
          opts.onEvent(json.event);
        }
        res.writeHead(204);
        res.end();
      } catch {
        res.writeHead(400);
        res.end();
      }
    });
  };

  let current: http.Server | undefined;
  let disposed = false;

  // Fresh server per attempt: a server that errored with EADDRINUSE can't be
  // reliably re-listened, so we make a new one for each port we try.
  const attempt = (tries: number): void => {
    if (disposed) return;
    const server = http.createServer(handler);
    current = server;
    server.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE" && tries < MAX_PORT_TRIES) {
        attempt(tries + 1); // another window owns this port — walk to the next
      } else {
        console.error("[proofwait] bridge server error:", err);
      }
    });
    server.once("listening", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : opts.preferredPort + tries;
      console.log(`[proofwait] bridge listening on 127.0.0.1:${port}`);
      opts.onListening?.(port);
    });
    server.listen(opts.preferredPort + tries, "127.0.0.1");
  };

  attempt(0);

  return new vscode.Disposable(() => {
    disposed = true;
    current?.close();
  });
}
