import * as vscode from "vscode";

/** Minimal ad shape the status bar renders (from the backend `/next-creative`). */
export interface AdView {
  /** Emoji "logo" — renders in full color in the status bar. */
  logo: string;
  /** The ad copy (what the advertiser wrote). This is the line that's shown. */
  text: string;
  /** Landing URL — clicking the line opens it. Never shown as text. */
  url?: string;
  /** Internal campaign name (tooltip/analytics only; never shown in the line). */
  advertiser?: string;
  /** Public brand label — present only at the Spotlight tier (badge + rich card). */
  brand?: string;
  /** Text color (only honored for campaigns >= $10 CPM; white otherwise). */
  brandColor?: string;
  /** CPM in USD, when known. */
  cpmUsd?: number;
  /** Bid tier id (floor | color | spotlight). */
  tier?: string;
}

/** Our brand logo — money emoji, full color. */
const OUR_LOGO = "💰";

/** Command ids fired by clicking the line. */
export const OPEN_AD_COMMAND = "proofwait.openAd";
export const AUTHORIZE_COMMAND = "proofwait.authorize";

let item: vscode.StatusBarItem | undefined;

/** Clamp a string to `max` chars with an ellipsis (status-bar safety). */
function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** "https://www.proofwait.com/foo" -> "proofwait.com". */
function hostOf(url: string): string {
  return url
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .replace(/\/.*$/, "");
}

/** Create the single status-bar item. Call once on activation. */
export function initStatusBar(): vscode.StatusBarItem {
  item = vscode.window.createStatusBarItem("proofwait.sponsored", vscode.StatusBarAlignment.Right, 10000);
  item.name = "Proofwait";
  return item;
}

/** Not-signed-in state: one click opens the site and authorizes in a single step. */
export function renderUnauthorized(): void {
  if (!item) {
    return;
  }
  item.text = `$(account) Proofwait: Not authorized — click to sign in`;
  item.color = new vscode.ThemeColor("statusBarItem.warningForeground");
  item.command = AUTHORIZE_COMMAND;
  item.tooltip = "Proofwait: click to authorize. Your wallet decides where the earnings go.";
  item.show();
}

/** Idle state: our logo + accrued earnings for the authorized wallet. */
export function renderIdle(earnings: number): void {
  if (!item) {
    return;
  }
  item.text = `${OUR_LOGO} Proofwait: $${earnings.toFixed(2)}`;
  item.color = undefined;
  item.command = undefined;

  const tip = new vscode.MarkdownString(undefined, true);
  tip.appendMarkdown(`**Proofwait** — ads only show while the assistant is working\n\n`);
  tip.appendMarkdown(`- Earned: **$${earnings.toFixed(2)}**\n`);
  tip.appendMarkdown(`- Earnings go to your authorized wallet (set the destination on the website).\n`);
  item.tooltip = tip;
  item.show();
}

/** Offline state: backend/internet unreachable. */
export function renderNoConnection(): void {
  if (!item) {
    return;
  }
  item.text = `$(debug-disconnect) Proofwait: No connection`;
  item.color = new vscode.ThemeColor("statusBarItem.warningForeground");
  item.command = undefined;
  item.tooltip = "Proofwait: backend unreachable (no internet, or the server isn't running).";
  item.show();
}

/**
 * "Thinking" state: the advertiser's emoji logo + their ad copy, in the brand
 * text color. Clicking the line opens the campaign's landing URL.
 */
export function renderAd(creative: AdView): void {
  if (!item) {
    return;
  }
  // Spotlight tier earns a brand badge in the line itself: "logo Brand · copy".
  // Hard cap the line so the status bar never eats half the editor; `clean`
  // neutralizes codicon markup so advertiser copy can't inject status-bar icons.
  const badge = creative.brand ? `${clean(creative.brand)} · ` : "";
  item.text = `${creative.logo} ${clip(`${badge}${clean(creative.text)}`, 40)}`.trim();
  item.color = creative.brandColor;
  item.command = creative.url ? OPEN_AD_COMMAND : undefined;
  item.tooltip = creative.brand ? richCard(creative) : plainTip(creative);
  item.show();
}

/** Plain hover for Floor/Color tiers. Advertiser-controlled fields go through
 *  `appendText` (escapes markdown/links) — never `appendMarkdown` — and HTML is
 *  off, so ad copy can't inject a clickable link, image, or any markup. */
function plainTip(creative: AdView): vscode.MarkdownString {
  const tip = new vscode.MarkdownString(undefined, true);
  tip.appendMarkdown(`**Sponsored**\n\n`);
  tip.appendText(clean(creative.text));
  tip.appendMarkdown(`\n\n`);
  if (creative.url) tip.appendMarkdown(`Opens: \`${hostOf(creative.url)}\`\n\n`);
  if (creative.cpmUsd !== undefined) tip.appendMarkdown(`Bid: $${creative.cpmUsd.toFixed(2)} CPM`);
  return tip;
}

/** Rich hover card for the Spotlight tier. Same rule: advertiser text via
 *  `appendText`, no `supportHtml`, only our own static markup as markdown. */
function richCard(creative: AdView): vscode.MarkdownString {
  const tip = new vscode.MarkdownString(undefined, true);
  tip.appendMarkdown(`### `);
  tip.appendText(`${creative.logo}  ${clean(creative.brand ?? "")}`);
  tip.appendMarkdown(`\n\n`);
  tip.appendText(clean(creative.text));
  tip.appendMarkdown(`\n\n`);
  if (creative.url) tip.appendMarkdown(`---\n\nOpens: \`${hostOf(creative.url)}\` →\n\n`);
  tip.appendMarkdown(`_Sponsored · pays for your AI wait time_`);
  return tip;
}

/** Neutralize VS Code codicon markup ("$(icon)") in advertiser-controlled copy. */
function clean(s: string): string {
  return s.replace(/\$\(/g, "$ (");
}
