// Source fetcher (static HTTP + optional headless browser rendering). Server-only.
import "server-only";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { htmlToText, sha256 } from "./text";

export const SYNC_UA_TOKEN = "kinaiauto-dealer-sync/1.0 (+https://www.kinaiauto.com)";
// Browser-like UA that still identifies the tool: some dealer CMSs 403 bare bot UAs.
export const BROWSER_UA = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36 ${SYNC_UA_TOKEN}`;
const FETCH_TIMEOUT_MS = 25_000;

export type Fetched = { url: string; finalUrl: string; status: number; contentType: string; body: string; text: string; hash: string };

export class NeedsAdapterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NeedsAdapterError";
  }
}

function assertHttpUrl(url: string): URL {
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) throw new Error("Csak http(s) URL támogatott");
  return u;
}

export async function fetchRaw(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; accept?: string } = {},
): Promise<{ finalUrl: string; status: number; contentType: string; body: string }> {
  const u = assertHttpUrl(url);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(u.toString(), {
      method: init.method ?? "GET",
      headers: {
        "User-Agent": BROWSER_UA,
        Accept: init.accept ?? "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
        "Accept-Language": "hu-HU,hu;q=0.9,en;q=0.6",
        ...(init.headers ?? {}),
      },
      body: init.body,
      redirect: "follow",
      signal: ctrl.signal,
    });
    const body = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status} (${u.host})`);
    return { finalUrl: res.url || u.toString(), status: res.status, contentType: res.headers.get("content-type") ?? "", body };
  } catch (e) {
    if ((e as Error).name === "AbortError") throw new Error(`Időtúllépés (${FETCH_TIMEOUT_MS / 1000} s): ${u.host}`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** Static fetch → HTML + text + content hash (hash of the extracted text, stable across cache-busters). */
export async function fetchPage(url: string): Promise<Fetched> {
  const r = await fetchRaw(url);
  const text = htmlToText(r.body);
  return { url, ...r, text, hash: sha256(text) };
}

// ─── Headless browser ────────────────────────────────────────────────────────
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean) as string[];

async function renderWithPlaywright(url: string, waitMs: number): Promise<string | null> {
  try {
    const modName = "playwright";
    // Optional dependency: only present on local/worker machines, never bundled.
    const pw = (await import(/* webpackIgnore: true */ modName)) as {
      chromium: { launch: (o: object) => Promise<{ newPage: (o: object) => Promise<{ goto: (u: string, o: object) => Promise<unknown>; waitForTimeout: (ms: number) => Promise<void>; content: () => Promise<string> }>; close: () => Promise<void> }> };
    };
    const browser = await pw.chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ userAgent: BROWSER_UA, locale: "hu-HU" });
      await page.goto(url, { waitUntil: "networkidle", timeout: 45_000 });
      await page.waitForTimeout(Math.min(waitMs, 8_000));
      return await page.content();
    } finally {
      await browser.close();
    }
  } catch (e) {
    if (/Cannot find (module|package)|ERR_MODULE_NOT_FOUND|Executable doesn't exist/i.test(String(e))) return null;
    throw e;
  }
}

function renderWithChrome(url: string, waitMs: number): Promise<string | null> {
  const bin = CHROME_CANDIDATES.find((p) => existsSync(p));
  if (!bin) return Promise.resolve(null);
  const profile = mkdtempSync(join(tmpdir(), "kinai-dsync-"));
  const args = [
    "--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--mute-audio",
    `--user-data-dir=${profile}`, `--user-agent=${BROWSER_UA}`, "--lang=hu-HU",
    `--virtual-time-budget=${waitMs}`, "--dump-dom", url,
  ];
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: 90_000, maxBuffer: 40 * 1024 * 1024 }, (err, stdout) => {
      try { rmSync(profile, { recursive: true, force: true }); } catch {}
      if (err && !stdout) return reject(new Error(`Chrome renderelési hiba: ${err.message.slice(0, 200)}`));
      resolve(stdout);
    });
  });
}

/**
 * Render a JS-driven page. Uses Playwright when installed, otherwise a local
 * Chrome/Chromium binary (--dump-dom). In serverless (Vercel) neither exists →
 * NeedsAdapterError, which the sync logs as `dynamic_source_needs_adapter`.
 */
export async function renderPage(url: string, waitMs = 15_000): Promise<Fetched> {
  assertHttpUrl(url);
  if (process.env.DEALER_SYNC_DISABLE_BROWSER === "1") throw new NeedsAdapterError("Böngészős renderelés letiltva.");
  const html = (await renderWithPlaywright(url, waitMs)) ?? (await renderWithChrome(url, waitMs));
  if (html == null) {
    throw new NeedsAdapterError(
      "Dinamikus oldal: ezen a szerveren nincs headless böngésző (Playwright/Chrome). Futtasd helyben a CLI-vel, vagy állíts be json_api forrást.",
    );
  }
  if (/<h1>\s*403 Forbidden/i.test(html) && html.length < 500) throw new Error("A renderelt oldal 403-at adott.");
  const text = htmlToText(html);
  return { url, finalUrl: url, status: 200, contentType: "text/html", body: html, text, hash: sha256(text) };
}
