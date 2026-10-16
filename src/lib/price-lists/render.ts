// Optional headless-browser harvesting for JS-rendered price-list pages
// (e.g. the Carussel widget used by omodajaecoo.hu, nio-auto.hu, xpeng-hungary.hu:
// the PDF list only exists after the widget calls its JSON API).
//
// Works where Playwright + Chromium are installed (the editor's Mac / CLI runs).
// On Vercel the import or the browser launch fails and this returns [] — the
// finder then simply falls back to its other strategies.
import "server-only";
import { BROWSER_UA, looksLikePdfUrl } from "./http";

export type RenderedLink = { url: string; text: string; foundOn: string };

const PDF_IN_TEXT = /https?:\/\/[^\s"'<>\\]+?\.pdf(?:\?[^\s"'<>\\]*)?/gi;

export async function renderHarvestPdfLinks(pages: string[], opts: { waitMs?: number } = {}): Promise<RenderedLink[]> {
  if (pages.length === 0) return [];
  let chromium: { launch: (o?: object) => Promise<any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    const modName = "playwright"; // variable → not bundled by Next
    chromium = (await import(/* webpackIgnore: true */ modName)).chromium;
  } catch {
    return [];
  }
  let browser;
  try {
    browser = await chromium.launch();
  } catch {
    return [];
  }
  const out = new Map<string, RenderedLink>();
  try {
    for (const pageUrl of pages) {
      const ctx = await browser.newContext({ userAgent: BROWSER_UA, locale: "hu-HU", viewport: { width: 1440, height: 1200 } });
      const page = await ctx.newPage();
      // PDF URLs inside any JSON/JS response (widget APIs)
      page.on("response", async (r: { headers: () => Record<string, string>; text: () => Promise<string> }) => {
        const ct = r.headers()["content-type"] || "";
        if (!/json|javascript|text\/plain/.test(ct)) return;
        try {
          const body = await r.text();
          for (const m of body.matchAll(PDF_IN_TEXT)) {
            const u = m[0].replace(/\\\//g, "/");
            if (!out.has(u)) out.set(u, { url: u, text: "", foundOn: pageUrl });
          }
        } catch {}
      });
      try {
        await page.goto(pageUrl, { waitUntil: "domcontentloaded", timeout: 45_000 });
        await page.waitForTimeout(opts.waitMs ?? 8_000);
        for (let i = 0; i < 6; i++) {
          await page.mouse.wheel(0, 900);
          await page.waitForTimeout(400);
        }
        const links: { href: string; text: string }[] = await page.evaluate(() =>
          Array.from(document.querySelectorAll("a[href]")).map((a) => ({
            href: (a as HTMLAnchorElement).href,
            text: ((a as HTMLElement).innerText || a.getAttribute("title") || "").trim().slice(0, 120),
          })),
        );
        for (const l of links) {
          if (!looksLikePdfUrl(l.href)) continue;
          const prev = out.get(l.href);
          out.set(l.href, { url: l.href, text: l.text || prev?.text || "", foundOn: pageUrl });
        }
      } catch {
        // one page failing must not lose the others
      } finally {
        await ctx.close().catch(() => {});
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }
  return Array.from(out.values());
}
