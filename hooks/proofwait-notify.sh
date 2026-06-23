#!/usr/bin/env bash
# Proofwait hook — tells the VS Code extension when Claude starts/stops thinking.
#
# Auditable on purpose: this is ONE fire-and-forget POST and nothing else.
# Runs with the user's full privileges, so it stays trivially reviewable.
#
# Privacy: it does NOT read stdin, so the prompt text (delivered to the hook on
# stdin) never leaves Claude Code. We only signal "start"/"stop".
#
# Multi-window: each Cursor window's extension publishes its bridge port to
#   ~/.proofwait/bridges/<sha256(project dir)>
# so this hook reaches THIS window's bridge. Falls back to $PROOFWAIT_PORT / 7777.
#
# Robustness: short timeout; if the port is down (VS Code not running) the curl
# fails and we still `exit 0` — Claude Code must never be blocked by this hook.
#
# Installed to ~/.claude/hooks/proofwait-notify.sh by install.sh.

EVENT="$1"

# Resolve this window's bridge port + secret from the per-workspace registry. The
# extension writes "port\nsecret" (owner-only) so the hook reaches THIS window's
# bridge with the matching per-install secret.
DIR="${CLAUDE_PROJECT_DIR:-$PWD}"
DIR="${DIR%/}"
HASH="$(printf '%s' "$DIR" | { shasum -a 256 2>/dev/null || sha256sum; } | cut -c1-16)"
PORT_FILE="$HOME/.proofwait/bridges/$HASH"

PORT=""
FILE_SECRET=""
if [ -f "$PORT_FILE" ]; then
  PORT="$(sed -n 1p "$PORT_FILE" 2>/dev/null)"
  FILE_SECRET="$(sed -n 2p "$PORT_FILE" 2>/dev/null)"
fi
PORT="${PORT:-${PROOFWAIT_PORT:-7777}}"
# Registry secret wins (it's what the running extension actually uses); fall back
# to the env override, then the legacy default for older installs.
SECRET="${FILE_SECRET:-${PROOFWAIT_SECRET:-proofwait-dev-secret}}"

curl -s -m 0.3 -o /dev/null \
  -X POST "http://127.0.0.1:${PORT}/event" \
  -H "X-Proofwait-Secret: ${SECRET}" \
  -H "Content-Type: application/json" \
  -d "{\"event\":\"${EVENT}\"}" 2>/dev/null || true

exit 0
