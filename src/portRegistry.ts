import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs";
import { createHash } from "node:crypto";

// Per-workspace bridge port registry. Each window writes its bound port to
// ~/.proofwait/bridges/<hash(workspaceFolder)> so the hook (which knows its
// CLAUDE_PROJECT_DIR) can reach THIS window's bridge — letting multiple Cursor
// windows each run their own bridge on their own port.

const REG_DIR = path.join(os.homedir(), ".proofwait", "bridges");

/** Hash a folder path the SAME way the hook does (sha256 hex, first 16 chars). */
function keyFor(folder: string): string {
  const norm = folder.replace(/\/+$/, "");
  return createHash("sha256").update(norm).digest("hex").slice(0, 16);
}

/** Publish this window's bridge port + secret for its workspace. Returns the file
 *  path. Format is two lines — `port\nsecret` — so the hook reaches THIS window's
 *  bridge with the matching secret. Written 0600 (owner-only) so other local users
 *  can't read the secret; the directory is 0700 for the same reason. */
export function writePort(folder: string, port: number, secret: string): string | undefined {
  try {
    fs.mkdirSync(REG_DIR, { recursive: true, mode: 0o700 });
    const file = path.join(REG_DIR, keyFor(folder));
    fs.writeFileSync(file, `${port}\n${secret}\n`, { mode: 0o600 });
    return file;
  } catch {
    return undefined;
  }
}

/** Remove the registry file on shutdown so a stale port isn't left behind. */
export function removePort(file: string | undefined): void {
  if (!file) return;
  try {
    fs.unlinkSync(file);
  } catch {
    /* ignore */
  }
}
