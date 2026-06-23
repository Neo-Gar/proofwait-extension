# Proofwait — VS Code / Cursor extension

**Get paid in USDC for the seconds your AI thinks.** While your AI assistant is
working, Proofwait shows a single sponsored, on-topic line in the status bar.
When the assistant is idle, the line shows your logo and accrued earnings. Each
viewed slot is attested on [Sui](https://sui.io) and the revenue is split 50/50
between you and the protocol — or donated, your choice.

This repository is the **client** (the editor extension + the local hook). It is
open for audit on purpose: it runs in your editor, so you should be able to read
exactly what it does. The backend (auction, targeting, payouts) and the on-chain
contract are separate and not part of this repository.

## What it does

| State             | Status bar                                     |
| ----------------- | ---------------------------------------------- |
| Not authorized    | `Proofwait: Not authorized — click to sign in` |
| Idle (authorized) | `💰 Proofwait: $5.55`                          |
| Thinking          | `🐳 Walrus · Store blobs on Walrus`            |
| Offline           | `Proofwait: No connection`                     |

The assistant's busy/idle signal comes from Claude Code hooks, so ads only ever
show while the assistant is actively working.

## Privacy

This is the whole point of open-sourcing the client — you can verify it:

- **It never reads your code, files, prompts, or assistant output.** The hook
  ([`hooks/proofwait-notify.sh`](hooks/proofwait-notify.sh)) does not read stdin,
  so prompt text never leaves Claude Code. The extension only learns _start_ /
  _stop_.
- **Telemetry is opt-in via the editor's own setting** (`vscode.env.isTelemetryEnabled`).
  When enabled, it sends only VS Code's stable, anonymized `machineId` — never a
  wallet address, prompt, or code ([`src/telemetry.ts`](src/telemetry.ts)).
- **Your wallet is yours.** The extension stores only a long-lived JWT (in the
  editor's encrypted `SecretStorage`) and your public address. It can never spend
  from your wallet — authorization grants impression attestation only.

## Build & run

Requires Node ≥ 20 and [Bun](https://bun.sh) (or npm).

```sh
bun install          # or: npm install
bun run compile      # tsc -> out/
```

**Run in the Extension Development Host:** open this folder in VS Code / Cursor
and press **F5**.

**Package a `.vsix`:**

```sh
bunx @vscode/vsce package --no-dependencies
```

## Install

The extension talks to the hosted backend at `https://api.proofwait.com` by
default. After installing the `.vsix`, install the Claude Code hook so the status
bar knows when the assistant is working — copy
[`hooks/proofwait-notify.sh`](hooks/proofwait-notify.sh) to
`~/.claude/hooks/proofwait-notify.sh`, make it executable, and register it in
`~/.claude/settings.json` for the `UserPromptSubmit`, `PostToolUse`,
`Notification`, and `Stop` events.

Then click **"Not authorized — click to sign in"** in the status bar and sign in
with your Sui wallet. Your wallet decides where earnings go (Earn or Donate).

## Configuration

| Setting                | Default                     | Description                                                                                                   |
| ---------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `proofwait.backendUrl` | `https://api.proofwait.com` | Backend base URL. Point at `http://127.0.0.1:8788` for local dev.                                             |
| `proofwait.port`       | `7777`                      | Preferred loopback port for the local hook bridge. Walks to the next free port if taken.                      |
| `proofwait.secret`     | _(auto)_                    | Optional override for the local bridge secret. Leave unset — a unique random secret is generated per install. |

## Security

Found a vulnerability? Please report it privately to hello@proofwait.com
rather than opening a public issue.

## License

[PolyForm Shield 1.0.0](LICENSE.md) — source-available. You may read, run,
modify, and contribute to this software for any purpose **except** building a
product that competes with Proofwait. See [`LICENSE.md`](LICENSE.md) for the full
terms.

Copyright © 2026 Nikita Vatletsov.
