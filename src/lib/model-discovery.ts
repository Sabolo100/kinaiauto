// server-only — research logic for auto-discovering NEW car models that a brand
// has started (or is about to start) selling in Hungary but which are not yet in
// our `models` table.
//
// v2 (2026-10) — three complementary signals per brand:
//   a) OFFICIAL LINEUP: the importer's Hungarian site is fetched and its current
//      model list extracted (deterministic, cheap) → new models not in our DB, and
//      DB models no longer offered (→ "discontinued" proposals, never automatic).
//   b) NEWS / ANNOUNCEMENTS: web-grounded research within a configurable window.
//      Providers, in order: Perplexity (sonar) → OpenAI (web_search) → Serper + Claude.
//   c) NEW BRANDS: Chinese brands that started official sales in Hungary.
// If no research key is configured, callers get a clear `provider: "none"` result.
import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import {
  ANTHROPIC_API_KEY,
  HAS_ANTHROPIC,
  HAS_PERPLEXITY,
  HAS_SERPER,
  PERPLEXITY_API_KEY,
  SERPER_API_KEY,
} from "./env";
import { aiJson, aiWebResearch, clampText, HAS_AI } from "./ai";

export type DiscoverySource = {
  url: string;
  title: string | null;
  date: string | null;
  kind: "official" | "news" | "other";
};

export type DiscoveredCandidate = {
  name: string;
  category_guess: string | null;
  drive_guess: string | null;
  reason: string | null;
  sources: DiscoverySource[];
  confidence: "high" | "medium" | "low";
};

export type DiscoveryResult = {
  provider: "perplexity" | "openai" | "serper+claude" | "none";
  candidates: DiscoveredCandidate[];
  error?: string;
};

export type DiscoveryBrandInput = {
  name: string;
  importer_site: string | null; // e.g. "byd.com/hu"
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Normalize a model name for duplicate comparison: lowercase, strip accents and
 *  non-alphanumerics. "Atto 3" and "atto-3" both become "atto3". */
export function normalizeModelName(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "");
}

/** Strip protocol/path from a domain string → bare hostname. */
function cleanDomain(site: string): string {
  return site
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0]
    .trim();
}

/** Is this URL on the brand's official importer domain? */
function classifyKind(url: string, importerDomain: string | null): DiscoverySource["kind"] {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    if (importerDomain && host.includes(importerDomain)) return "official";
    // Common Hungarian auto-news / generic news hosts
    if (/vezess|totalcar|automotor|autonavigator|villanyautosok|zoldauto|hipermotor|az[eé]rt|hvg|index|portfolio|origo|24\.hu|telex|autopro|autoszektor/i.test(host))
      return "news";
    return "other";
  } catch {
    return "other";
  }
}

/** Keep only sources that are official pages OR news no older than `maxAgeDays`.
 *  Sources with an unknown date are kept (we can't prove they're stale). */
function filterRecentSources(sources: DiscoverySource[], maxAgeDays = 31): DiscoverySource[] {
  if (maxAgeDays <= 0) return sources;
  const cutoff = Date.now() - maxAgeDays * 86_400_000;
  return sources.filter((s) => {
    if (s.kind === "official") return true;
    if (!s.date) return true;
    const t = Date.parse(s.date);
    if (Number.isNaN(t)) return true;
    return t >= cutoff;
  });
}

/** Pull the first balanced JSON object/array out of a model's text response. */
function extractJson(raw: string): unknown | null {
  const trimmed = raw.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  // Try direct parse first
  try {
    return JSON.parse(trimmed);
  } catch {}
  const match = trimmed.match(/\{[\s\S]*\}/);
  if (match) {
    try {
      return JSON.parse(match[0]);
    } catch {}
  }
  return null;
}

type RawModel = {
  name?: unknown;
  category?: unknown;
  drive?: unknown;
  reason?: unknown;
  confidence?: unknown;
  sources?: unknown;
};

/** Coerce a parsed `{ models: [...] }` payload into typed candidates. */
function coerceCandidates(
  parsed: unknown,
  importerDomain: string | null,
  fallbackCitations: string[],
  maxAgeDays = 31,
): DiscoveredCandidate[] {
  const list =
    parsed && typeof parsed === "object" && Array.isArray((parsed as { models?: unknown }).models)
      ? ((parsed as { models: RawModel[] }).models)
      : Array.isArray(parsed)
        ? (parsed as RawModel[])
        : [];

  const out: DiscoveredCandidate[] = [];
  for (const m of list) {
    const name = typeof m.name === "string" ? m.name.trim() : "";
    if (!name) continue;

    let sources: DiscoverySource[] = Array.isArray(m.sources)
      ? (m.sources as unknown[])
          .map((s) => {
            const obj = s as { url?: unknown; title?: unknown; date?: unknown };
            const url = typeof obj.url === "string" ? obj.url.trim() : "";
            if (!url || !/^https?:\/\//.test(url)) return null;
            return {
              url,
              title: typeof obj.title === "string" ? obj.title : null,
              date: typeof obj.date === "string" && obj.date !== "null" ? obj.date : null,
              kind: classifyKind(url, importerDomain),
            } as DiscoverySource;
          })
          .filter((x): x is DiscoverySource => x !== null)
      : [];

    // If the model gave no per-item sources, attach the response-level citations.
    if (sources.length === 0 && fallbackCitations.length > 0) {
      sources = fallbackCitations.slice(0, 3).map((url) => ({
        url,
        title: null,
        date: null,
        kind: classifyKind(url, importerDomain),
      }));
    }

    sources = filterRecentSources(sources, maxAgeDays);

    const conf = typeof m.confidence === "string" ? m.confidence.toLowerCase() : "";
    out.push({
      name,
      category_guess: typeof m.category === "string" ? m.category : null,
      drive_guess: typeof m.drive === "string" ? m.drive : null,
      reason: typeof m.reason === "string" ? m.reason : null,
      sources,
      confidence: conf === "high" || conf === "low" ? conf : "medium",
    });
  }
  return out;
}

function windowLabel(days: number): string {
  if (days <= 31) return "egy hónapnál";
  return `${Math.round(days / 30)} hónapnál`;
}

function buildPrompt(brandName: string, existingNames: string[], maxAgeDays = 31): string {
  const known = existingNames.length ? existingNames.join(", ") : "(egyelőre egy sincs az adatbázisban)";
  return `Autópiaci kutató feladat. Keresd meg a(z) ${brandName} márka azon SZEMÉLYGÉPKOCSI-modelljeit, amelyeket mostanában vezettek be vagy hamarosan bevezetnek a MAGYAR piacon, és amelyek MÉG NINCSENEK az alábbi listánkon.

Már ismert ${brandName} modellek (ezeket NE sorold fel, és a változataikat se — pl. ha "Tiggo 7" szerepel, a "Tiggo 7 Pro" külön modellnek számít, de a puszta "Tiggo 7" nem): ${known}

Szigorú szabályok:
- Csak olyan modell kerülhet be, amely ténylegesen elérhető vagy hivatalosan bejelentették a magyar piacra.
- Csak ${windowLabel(maxAgeDays)} nem régebbi hír vagy a gyártó/importőr hivatalos magyar oldala számít forrásnak.
- Magyar nyelvű forrásokat részesíts előnyben (gyártó hivatalos magyar oldala, magyar autós hírportálok).
- Ha bizonytalan vagy egy modell magyar piaci elérhetőségében, inkább hagyd ki.

Válasz KIZÁRÓLAG érvényes JSON, minden más szöveg nélkül, ebben a formában:
{"models":[{"name":"modell neve márka nélkül","category":"kategória magyarul vagy null","drive":"benzin|dízel|önttöltő hibrid|plug-in hibrid|elektromos vagy null","reason":"max 15 szavas indok magyarul","confidence":"high|medium|low","sources":[{"url":"https://...","title":"cím","date":"YYYY-MM-DD vagy null"}]}]}

Ha nincs ilyen új modell: {"models":[]}`;
}

// ─── Provider 1: Perplexity ───────────────────────────────────────────────────
async function discoverViaPerplexity(
  brand: DiscoveryBrandInput,
  existingNames: string[],
  maxAgeDays = 31,
): Promise<DiscoveryResult> {
  const importerDomain = brand.importer_site ? cleanDomain(brand.importer_site) : null;
  let res: Response;
  try {
    res = await fetch("https://api.perplexity.ai/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${PERPLEXITY_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "sonar",
        messages: [
          {
            role: "system",
            content:
              "Pontos, tényszerű autópiaci kutató vagy. Kizárólag érvényes JSON-t adsz vissza, magyarázó szöveg nélkül. Nem találsz ki modelleket.",
          },
          { role: "user", content: buildPrompt(brand.name, existingNames, maxAgeDays) },
        ],
        temperature: 0.1,
        max_tokens: 1300,
        search_recency_filter: maxAgeDays <= 31 ? "month" : "year",
      }),
      cache: "no-store",
    });
  } catch (e) {
    return { provider: "perplexity", candidates: [], error: `fetch failed: ${e}` };
  }

  const text = await res.text();
  if (!res.ok) {
    return { provider: "perplexity", candidates: [], error: `HTTP ${res.status}: ${text.slice(0, 300)}` };
  }

  let json: {
    choices?: Array<{ message?: { content?: string } }>;
    citations?: string[];
  };
  try {
    json = JSON.parse(text);
  } catch {
    return { provider: "perplexity", candidates: [], error: `non-JSON response: ${text.slice(0, 200)}` };
  }

  const content = json.choices?.[0]?.message?.content ?? "";
  const citations = Array.isArray(json.citations) ? json.citations.filter((c) => typeof c === "string") : [];
  const parsed = extractJson(content);
  if (parsed === null) {
    return { provider: "perplexity", candidates: [], error: "could not parse model JSON" };
  }
  return { provider: "perplexity", candidates: coerceCandidates(parsed, importerDomain, citations, maxAgeDays) };
}

// ─── Provider 2: Serper + Claude ──────────────────────────────────────────────
type SerperOrganic = { link: string; title: string; snippet?: string; date?: string };

async function serperOrganic(query: string): Promise<SerperOrganic[]> {
  try {
    const res = await fetch("https://google.serper.dev/search", {
      method: "POST",
      headers: { "X-API-KEY": SERPER_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ q: query, gl: "hu", hl: "hu", num: 10, tbs: "qdr:m" }),
      cache: "no-store",
    });
    if (!res.ok) return [];
    const json = (await res.json()) as { organic?: SerperOrganic[] };
    return json.organic ?? [];
  } catch {
    return [];
  }
}

async function discoverViaSerperClaude(
  brand: DiscoveryBrandInput,
  existingNames: string[],
): Promise<DiscoveryResult> {
  const importerDomain = brand.importer_site ? cleanDomain(brand.importer_site) : null;
  const year = new Date().getFullYear();
  const queries = [
    `${brand.name} új modell ${year} Magyarország ár`,
    `${brand.name} ${year} bemutató teszt Magyarország`,
  ];
  if (importerDomain) queries.push(`${brand.name} modellek site:${importerDomain}`);

  const resultsArr = await Promise.all(queries.map(serperOrganic));
  const seen = new Set<string>();
  const organic: SerperOrganic[] = [];
  for (const arr of resultsArr) {
    for (const r of arr) {
      if (!r.link || seen.has(r.link)) continue;
      seen.add(r.link);
      organic.push(r);
    }
  }

  if (organic.length === 0) {
    return { provider: "serper+claude", candidates: [], error: "no search results" };
  }

  const known = existingNames.length ? existingNames.join(", ") : "(egyelőre egy sincs)";
  const resultsBlock = organic
    .slice(0, 18)
    .map((r, i) => `[${i + 1}] ${r.title}\n${r.link}${r.date ? `\n(dátum: ${r.date})` : ""}\n${(r.snippet ?? "").slice(0, 220)}`)
    .join("\n\n");

  const client = new Anthropic({ apiKey: ANTHROPIC_API_KEY });
  let content = "";
  try {
    const msg = await client.messages.create({
      model: "claude-haiku-4-5",
      max_tokens: 1300,
      messages: [
        {
          role: "user",
          content: `Autópiaci elemző feladat. Az alábbi Google-találatok a(z) ${brand.name} márkáról szólnak. Azonosítsd azokat a SZEMÉLYGÉPKOCSI-modelleket, amelyek a magyar piacon újak, és NINCSENEK az alábbi listánkon.

Már ismert ${brand.name} modellek (ezeket NE add vissza): ${known}

Google-találatok:
${resultsBlock}

Szabályok:
- Csak valódi, a magyar piacon elérhető vagy bejelentett modellek.
- Egy hónapnál régebbi hírt ne vegyél figyelembe.
- A forrás URL-t a fenti találatok közül válaszd.

Válasz KIZÁRÓLAG érvényes JSON, más szöveg nélkül:
{"models":[{"name":"modell neve márka nélkül","category":"kategória vagy null","drive":"hajtás vagy null","reason":"max 15 szó","confidence":"high|medium|low","sources":[{"url":"...","title":"...","date":"YYYY-MM-DD vagy null"}]}]}
Ha nincs új modell: {"models":[]}`,
        },
      ],
    });
    content = (msg.content[0] as { type: string; text: string }).text ?? "";
  } catch (e) {
    return { provider: "serper+claude", candidates: [], error: `Claude failed: ${e}` };
  }

  const parsed = extractJson(content);
  if (parsed === null) {
    return { provider: "serper+claude", candidates: [], error: "could not parse model JSON" };
  }
  return { provider: "serper+claude", candidates: coerceCandidates(parsed, importerDomain, []) };
}


// ─── Provider 3: OpenAI Responses API + web_search ────────────────────────────
async function discoverViaOpenAI(
  brand: DiscoveryBrandInput,
  existingNames: string[],
  maxAgeDays: number,
): Promise<DiscoveryResult> {
  const importerDomain = brand.importer_site ? cleanDomain(brand.importer_site) : null;
  try {
    const { text, citations } = await aiWebResearch({
      instructions:
        "Pontos, tényszerű autópiaci kutató vagy. Keress a weben (magyar források előnyben). A végén KIZÁRÓLAG a kért JSON-t add vissza. Nem találsz ki modelleket.",
      input:
        `Mai dátum: ${new Date().toISOString().slice(0, 10)}. ` +
        (importerDomain ? `A márka hivatalos magyar oldala: ${importerDomain}. ` : "") +
        buildPrompt(brand.name, existingNames, maxAgeDays),
    });
    const parsed = extractJson(text);
    if (parsed === null) return { provider: "openai", candidates: [], error: "could not parse model JSON" };
    return {
      provider: "openai",
      candidates: coerceCandidates(parsed, importerDomain, citations.map((c) => c.url), maxAgeDays),
    };
  } catch (e) {
    return { provider: "openai", candidates: [], error: `OpenAI failed: ${(e as Error).message}` };
  }
}

// ─── Official lineup (importer site) ─────────────────────────────────────────
export type LineupModel = { name: string; url: string | null; price_text: string | null; cargo_van?: boolean };
export type OfficialLineup = {
  models: LineupModel[];
  pages: string[]; // URLs actually read
  method: "site" | "web" | "none";
  error?: string;
};

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140 Safari/537.36";

/** Page → compact text that keeps link targets (model names usually live in nav links). */
async function fetchPageWithLinks(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "text/html,*/*", "Accept-Language": "hu-HU,hu;q=0.9" },
      redirect: "follow",
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return null;
    const html = await res.text();
    const base = res.url || url;
    const links: string[] = [];
    for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      const label = m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      let href = m[1];
      try {
        href = new URL(href, base).toString();
      } catch {
        continue;
      }
      if (label && label.length < 80) links.push(`${label} -> ${href}`);
    }
    const body = html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return `URL: ${base}\nLINKEK:\n${[...new Set(links)].slice(0, 400).join("\n")}\n\nSZÖVEG:\n${body.slice(0, 20_000)}`;
  } catch {
    return null;
  }
}

/**
 * Current passenger-car lineup on the brand's official Hungarian site. Reads the
 * homepage (+ a model-overview page if linked); falls back to web research
 * restricted to the official domain when the site is JS-rendered.
 */
export async function getOfficialLineup(brand: DiscoveryBrandInput): Promise<OfficialLineup> {
  if (!brand.importer_site) return { models: [], pages: [], method: "none", error: "nincs importer_site" };
  if (!HAS_AI) return { models: [], pages: [], method: "none", error: "OPENAI_API_KEY hiányzik" };
  const root = /^https?:\/\//.test(brand.importer_site) ? brand.importer_site : `https://${brand.importer_site.replace(/^www\./, "www.")}`;
  const pages: string[] = [];
  const texts: string[] = [];
  const home = (await fetchPageWithLinks(root)) ?? (await fetchPageWithLinks(root.replace("://www.", "://")));
  if (home) {
    pages.push(root);
    texts.push(home);
    // A dedicated model overview page often lists everything incl. prices.
    const overview = home
      .split("\n")
      .map((l) => l.split(" -> ")[1])
      .find((h) => h && /\/(modellek|models?|modelek|kinalat|osszes-modell)\/?$/i.test(h));
    if (overview) {
      const t = await fetchPageWithLinks(overview);
      if (t) {
        pages.push(overview);
        texts.push(t);
      }
    }
  }

  const system = `Egy autómárka hivatalos magyar weboldalának tartalmából kinyered a JELENLEG kínált SZEMÉLYAUTÓ-modelleket (haszonjármű csak ha a márka fő terméke, pl. pickup).
JSON: {"complete": true|false, "models":[{"name":"modell neve márka nélkül, a hajtásváltozat jelölésével ha külön modellként szerepel (pl. DM-i, PHEV, EV, Hybrid+)","url":"modelloldal URL vagy null","price_text":"ár szövegesen ha látszik, különben null","cargo_van":true|false}]}
"complete" = true, ha a tartalom láthatóan a teljes modellkínálatot tartalmazza (menü / modellválasztó).
Szabályok: ne találj ki modellt; ne sorold fel külön a felszereltségi szinteket; "hamarosan"/előrendelés jelölésű modell bekerülhet, de a price_text-be írd: "hamarosan".
"cargo_van" = true a tisztán áruszállító haszonjárműveknél (furgon, kisteherautó, áruszállító / dobozos kivitel); személyautónál, egyterűnél, pickupnál false.`;

  if (texts.length > 0) {
    try {
      const { data } = await aiJson<{ complete?: boolean; models?: LineupModel[] }>({
        system,
        user: `Márka: ${brand.name}\n\n${clampText(texts.join("\n\n=====\n\n"), 60_000)}`,
      });
      const models = (data.models ?? []).filter((m) => m && typeof m.name === "string" && m.name.trim() && !m.cargo_van);
      if (models.length >= 2 && data.complete !== false) return { models, pages, method: "site" };
    } catch {}
  }

  // JS-rendered site → web research restricted to the official domain.
  try {
    const domain = cleanDomain(brand.importer_site);
    const { text, citations } = await aiWebResearch({
      instructions: "Hivatalos weboldalak alapján dolgozol. A végén KIZÁRÓLAG a kért JSON-t add vissza.",
      input: `Mai dátum: ${new Date().toISOString().slice(0, 10)}. Sorold fel a(z) ${brand.name} márka MOST a magyar piacon kínált személyautó-modelljeit KIZÁRÓLAG a hivatalos magyar oldal (${domain}) alapján.\n${system}`,
    });
    const parsed = extractJson(text) as { complete?: boolean; models?: LineupModel[] } | null;
    const models = (parsed?.models ?? []).filter((m) => m && typeof m.name === "string" && m.name.trim() && !m.cargo_van);
    return {
      models,
      pages: citations.map((c) => c.url).filter((u) => u.includes(domain)).slice(0, 5),
      method: models.length ? "web" : "none",
      error: models.length ? undefined : "a hivatalos kínálat nem olvasható ki",
    };
  } catch (e) {
    return { models: [], pages, method: "none", error: (e as Error).message };
  }
}

/** Normalized model key without the brand prefix ("BYD Atto 2" ≡ "Atto 2", "MGS5 EV" ≡ "MG S5 EV"). */
export function modelKey(name: string, brandName: string): string {
  const n = normalizeModelName(name);
  for (const b of brandName.split(/[\s/]+/).map(normalizeModelName).filter((x) => x.length >= 2)) {
    if (n.startsWith(b) && n.length > b.length) return n.slice(b.length);
  }
  return n;
}

/**
 * Semantic match of official lineup names → DB models. Sites name things
 * differently ("T5 EVO" ≡ "Forthing T5 EVO", "BOX E1" ≡ "Box") and sometimes
 * list a sister brand's models (Voyah on dongfengmotor.hu), so the matcher sees
 * every brand's models. Returns, per lineup index, the matched model id (or
 * null) and whether the item belongs to the current brand at all.
 */
async function aiMatchLineup(
  brandName: string,
  lineup: LineupModel[],
  dbModels: { id: string; name: string; brand: string; archived: boolean }[],
): Promise<{ modelId: string | null; ownBrand: boolean }[] | null> {
  if (!HAS_AI || lineup.length === 0) return null;
  try {
    const { data } = await aiJson<{ items?: { i: number; model_id: string | null; brand: string | null }[] }>({
      system: `Autómodell-neveket párosítasz. Egy hivatalos magyar márkaoldal modelllistáját kell az adatbázis modelljeihez rendelni.
Ugyanaz a modell, ha csak írásmódban, márkanév-előtagban (pl. "Forthing T5 EVO" = "T5 EVO") vagy a változatjelölés apró eltérésében különbözik (pl. "Box" = "BOX E1" ha nincs más Box; "S7" = "S7 REEV" ha nincs más S7).
KÜLÖN modell, ha a név olyan kiegészítést tartalmaz, ami önálló modellt jelöl (pl. "MG4 Urban" ≠ "MG4 Electric", "Dolphin G" ≠ "Dolphin", "Seal 6 Touring" ≠ "Seal 6", Pro / Max / Plus / L / GT), kivéve ha nyilvánvalóan ugyanaz az autó.
KÜLÖN modell az is, ha más hajtásváltozatként külön szerepel (pl. "Seal U" ≠ "Seal U DM-i", "HS" ≠ "HS PHEV", "U-TOUR" ≠ "U-TOUR HEV"), ha az adatbázisban is külön sorok vannak.
Egy adatbázis-modellhez LEGFELJEBB EGY tétel tartozhat (a legpontosabban egyező); pl. "Dolphin G DM-i" NEM a "Dolphin", ha a "Dolphin" is szerepel a listán.
Minden tételhez add meg a márkáját is (pl. a dongfengmotor.hu oldalán szereplő VOYAH modellek márkája "Voyah").
JSON: {"items":[{"i":<tétel indexe>,"model_id":"<adatbázis id vagy null>","brand":"<márkanév>"}]}`,
      user: `Vizsgált márka: ${brandName}
Hivatalos oldal tételei:
${lineup.map((m, i) => `${i}. ${normalizeModelName(m.name).includes(normalizeModelName(brandName)) ? m.name : `${brandName} ${m.name}`}${m.url ? ` (${m.url})` : ""}`).join("\n")}

Adatbázis modellek (id | márka | név | archivált?):
${dbModels.map((m) => `${m.id} | ${m.brand} | ${m.name}${m.archived ? " | archivált" : ""}`).join("\n")}`,
    });
    const ids = new Set(dbModels.map((m) => m.id));
    const out = lineup.map(() => ({ modelId: null as string | null, ownBrand: true }));
    const nameOf = new Map(dbModels.map((m) => [m.id, m.name]));
    for (const it of data.items ?? []) {
      if (typeof it.i !== "number" || !out[it.i]) continue;
      out[it.i] = {
        modelId: it.model_id && ids.has(it.model_id) ? it.model_id : null,
        ownBrand: !it.brand || normalizeModelName(it.brand) === normalizeModelName(brandName) ||
          normalizeModelName(brandName).includes(normalizeModelName(it.brand)),
      };
    }
    // Enforce one-to-one: if several items claim the same model, keep the one
    // whose name is closest (fewest extra characters) — the rest become "new".
    const claims = new Map<string, number[]>();
    out.forEach((o, i) => o.modelId && claims.set(o.modelId, [...(claims.get(o.modelId) ?? []), i]));
    for (const [id, idxs] of claims) {
      if (idxs.length < 2) continue;
      const target = modelKey(nameOf.get(id) ?? "", brandName);
      const dist = (i: number) => Math.abs(modelKey(lineup[i].name, brandName).length - target.length) +
        (modelKey(lineup[i].name, brandName) === target ? -100 : 0);
      const keep = [...idxs].sort((a, b) => dist(a) - dist(b))[0];
      for (const i of idxs) if (i !== keep) out[i].modelId = null;
    }
    return out;
  } catch {
    return null;
  }
}

// ─── Public entry point ───────────────────────────────────────────────────────
export type DiscontinuedCandidate = { model_id: string; name: string; reason: string; official_url: string | null };

export type BrandDiscovery = DiscoveryResult & {
  discontinued: DiscontinuedCandidate[];
  lineup: OfficialLineup;
  /** DB model ids (any brand) confirmed on this official site — lets a job
   *  cancel "discontinued" proposals of a sister brand (Voyah on dongfengmotor.hu). */
  seenModelIds: string[];
};

/**
 * Researches one brand: official lineup diff + news research. Filters out
 * candidates already in the DB (live or archived names), and proposes
 * discontinuation for live models missing from a complete official lineup.
 */
export async function discoverNewModelsForBrand(
  brand: DiscoveryBrandInput,
  existing: { id: string; name: string; archived: boolean }[] | string[],
  opts: {
    maxAgeDays?: number;
    officialCheck?: boolean;
    research?: boolean;
    /** every brand's models — enables semantic lineup matching (recommended) */
    allModels?: { id: string; name: string; brand: string; archived: boolean }[];
  } = {},
): Promise<BrandDiscovery> {
  const maxAgeDays = opts.maxAgeDays ?? 31;
  const rows = (existing as unknown[]).map((e) =>
    typeof e === "string" ? { id: "", name: e, archived: false } : (e as { id: string; name: string; archived: boolean }),
  );
  const live = rows.filter((r) => !r.archived);
  const liveNames = live.map((r) => r.name);
  const keyOf = (n: string) => modelKey(n, brand.name);
  const existingKeys = new Set(rows.map((r) => keyOf(r.name)));
  const importerDomain = brand.importer_site ? cleanDomain(brand.importer_site) : null;

  // a) official lineup
  const lineup: OfficialLineup =
    opts.officialCheck === false ? { models: [], pages: [], method: "none" } : await getOfficialLineup(brand);
  const candidates: DiscoveredCandidate[] = [];
  const discontinued: DiscontinuedCandidate[] = [];
  // Which lineup items correspond to which DB model: AI matcher, else name keys.
  const matches =
    (opts.allModels && (await aiMatchLineup(brand.name, lineup.models, opts.allModels))) ||
    lineup.models.map((m) => ({ modelId: rows.find((r) => keyOf(r.name) === keyOf(m.name))?.id || null, ownBrand: true }));
  const matchedIds = new Set(matches.map((m) => m.modelId).filter(Boolean) as string[]);
  lineup.models.forEach((m, i) => {
    const hit = matches[i];
    if (!hit.ownBrand) return; // sister brand's model listed on the same site
    const row = hit.modelId ? rows.find((r) => r.id === hit.modelId) : rows.find((r) => keyOf(r.name) === keyOf(m.name));
    if (row && !row.archived) return; // already live in our DB
    if (hit.modelId && !row) return; // matched another brand's model
    candidates.push({
      name: m.name.trim(),
      category_guess: null,
      drive_guess: null,
      reason: row?.archived
        ? `Archivált modell (${row.name}), de újra szerepel a hivatalos oldalon`
        : `Szerepel a hivatalos magyar oldalon${m.price_text ? ` (${m.price_text})` : ""}`,
      sources: [{ url: m.url ?? lineup.pages[0] ?? `https://${importerDomain}`, title: "Hivatalos magyar oldal", date: null, kind: "official" }],
      confidence: lineup.method === "site" ? "high" : "medium",
    });
  });
  // Discontinued proposals only when the lineup is trustworthy: read from the
  // site itself, ≥3 models, and it recognises at least half of our live models.
  const isMatched = (r: { id: string; name: string }) =>
    matchedIds.has(r.id) || lineup.models.some((m) => keyOf(m.name) === keyOf(r.name));
  const matchedLive = live.filter(isMatched).length;
  if (lineup.method === "site" && lineup.models.length >= 3 && matchedLive >= Math.ceil(live.length / 2)) {
    for (const r of live) {
      if (!r.id || isMatched(r)) continue;
      discontinued.push({
        model_id: r.id,
        name: r.name,
        reason: "Nem szerepel a hivatalos magyar oldal modellkínálatában — ellenőrizd, kapható-e még",
        official_url: lineup.pages[0] ?? null,
      });
    }
  }

  // b) news research
  let research: DiscoveryResult = { provider: "none", candidates: [] };
  if (opts.research !== false) {
    const known = [...liveNames, ...candidates.map((c) => c.name)];
    if (HAS_PERPLEXITY) {
      research = await discoverViaPerplexity(brand, known, maxAgeDays);
      if (research.error && HAS_AI) research = await discoverViaOpenAI(brand, known, maxAgeDays);
    } else if (HAS_AI) {
      research = await discoverViaOpenAI(brand, known, maxAgeDays);
    } else if (HAS_SERPER && HAS_ANTHROPIC) {
      research = await discoverViaSerperClaude(brand, known);
    } else if (lineup.method === "none") {
      research = {
        provider: "none",
        candidates: [],
        error:
          "Nincs kutatási API beállítva. Adj meg OPENAI_API_KEY-t (ajánlott), PERPLEXITY_API_KEY-t, vagy SERPER_API_KEY + ANTHROPIC_API_KEY párost.",
      };
    }
  }

  // News results name models loosely ("Box EV", "Forthing T5") → semantic dedupe
  // against the DB and against what the official lineup already produced.
  if (opts.allModels && research.candidates.length > 0) {
    const pool = [
      ...opts.allModels,
      ...candidates.map((c, i) => ({ id: `lineup-${i}`, name: c.name, brand: brand.name, archived: false })),
    ];
    const m = await aiMatchLineup(
      brand.name,
      research.candidates.map((c) => ({ name: c.name, url: c.sources[0]?.url ?? null, price_text: null })),
      pool.map((p) => ({ ...p })),
    );
    if (m) {
      const poolIds = new Set(pool.map((p) => p.id));
      research.candidates = research.candidates.filter((c, i) => {
        const hit = m[i];
        if (!hit.ownBrand) return false;
        if (!hit.modelId) return true;
        const row = opts.allModels!.find((r) => r.id === hit.modelId);
        if (row?.archived) {
          c.reason = `${c.reason ?? ""} (archivált: ${row.name})`.trim();
          return true;
        }
        return !poolIds.has(hit.modelId);
      });
    }
  }

  // Research hits without a source, or low-confidence ones without an official
  // source, are guesses — drop them.
  research.candidates = research.candidates.filter(
    (c) => c.sources.length > 0 && (c.confidence !== "low" || c.sources.some((x) => x.kind === "official")),
  );

  const seen = new Set(live.map((r) => keyOf(r.name)));
  const merged: DiscoveredCandidate[] = [];
  for (const c of [...candidates, ...research.candidates]) {
    const k = keyOf(c.name);
    if (seen.has(k)) {
      // same model from both signals → merge sources into the first one
      const first = merged.find((x) => keyOf(x.name) === k);
      if (first) first.sources = [...first.sources, ...c.sources.filter((s) => !first.sources.some((f) => f.url === s.url))];
      continue;
    }
    seen.add(k);
    merged.push(c);
  }

  return {
    provider: research.provider !== "none" ? research.provider : lineup.method !== "none" ? "openai" : "none",
    candidates: merged,
    discontinued,
    lineup,
    seenModelIds: [...matchedIds],
    error: research.error ?? (lineup.method === "none" ? lineup.error : undefined),
  };
}

// ─── New brands ───────────────────────────────────────────────────────────────
export type BrandCandidate = { name: string; importer: string | null; site: string | null; reason: string | null; sources: DiscoverySource[]; confidence: "high" | "medium" | "low" };

export async function discoverNewBrands(existingBrandNames: string[], maxAgeDays = 183): Promise<{ brands: BrandCandidate[]; error?: string }> {
  if (!HAS_AI) return { brands: [], error: "OPENAI_API_KEY hiányzik" };
  try {
    // One call per run → use the stronger research model for recall.
    const { text, citations } = await aiWebResearch({
      model: process.env.OPENAI_RESEARCH_MODEL_STRONG || "gpt-5.5",
      instructions: "Pontos autópiaci kutató vagy, magyar forrásokat előnyben részesítesz (hivatalos importőri oldalak, magyar autós sajtó, forgalomba helyezési statisztikák). A végén KIZÁRÓLAG a kért JSON-t add vissza.",
      input: `Mai dátum: ${new Date().toISOString().slice(0, 10)}.
Gyűjtsd össze az ÖSSZES kínai (kínai tulajdonú / Kínában alapított) személyautó-márkát, amely jelenleg HIVATALOSAN kapható Magyarországon (hivatalos importőr vagy márkakereskedés), illetve amely az elmúlt ${Math.round(maxAgeDays / 30)} hónapban bejelentette a magyar piaci indulását. Gondolj a kevésbé ismert márkákra is (pl. Changan, Deepal, Avatr, Zeekr, Lynk & Co, GWM / Ora / Wey / Tank, Hongqi, Aiways, Skywell, Seres, DR, Jetour, Exeed, iCaur, SWM, Forthing, Livan stb.) — de csak akkor add vissza, ha hivatalos magyar jelenlét igazolható.
NE add vissza egy ismert márkánk almárkáját / modellcsaládját, ha azt ugyanaz a magyar importőr forgalmazza az ismert márka kínálatában (pl. Forthing és M-Hero a Dongfeng alatt) — az a modellkeresés része.
Már ismert márkáink (ezeket NE add vissza): ${existingBrandNames.join(", ")}.
Ne add vissza: európai/japán/koreai márkákat akkor sem, ha kínai tulajdonban vannak (Volvo, Polestar, Lotus, smart, MG már ismert), szürkeimportot, csak külföldön kapható márkákat.
JSON: {"brands":[{"name":"...","importer":"magyar importőr neve vagy null","site":"hivatalos magyar weboldal domain vagy null","reason":"max 20 szó","confidence":"high|medium|low","sources":[{"url":"https://...","title":"...","date":"YYYY-MM-DD vagy null"}]}]}
Ha nincs ilyen: {"brands":[]}`,
    });
    const parsed = extractJson(text) as { brands?: unknown[] } | null;
    const known = new Set(existingBrandNames.map(normalizeModelName));
    const out: BrandCandidate[] = [];
    for (const raw of parsed?.brands ?? []) {
      const b = raw as Record<string, unknown>;
      const name = typeof b.name === "string" ? b.name.trim() : "";
      if (!name || known.has(normalizeModelName(name))) continue;
      const site = typeof b.site === "string" && b.site !== "null" ? b.site : null;
      let sources = Array.isArray(b.sources)
        ? (b.sources as Record<string, unknown>[])
            .filter((s) => typeof s.url === "string" && /^https?:\/\//.test(s.url as string))
            .map((s) => ({
              url: s.url as string,
              title: typeof s.title === "string" ? s.title : null,
              date: typeof s.date === "string" && s.date !== "null" ? s.date : null,
              kind: classifyKind(s.url as string, site ? cleanDomain(site) : null),
            }))
        : [];
      if (sources.length === 0) sources = citations.slice(0, 3).map((c) => ({ url: c.url, title: c.title, date: null, kind: "other" as const }));
      const conf = typeof b.confidence === "string" ? b.confidence : "medium";
      out.push({
        name,
        importer: typeof b.importer === "string" && b.importer !== "null" ? b.importer : null,
        site,
        reason: typeof b.reason === "string" ? b.reason : null,
        sources,
        confidence: conf === "high" || conf === "low" ? conf : "medium",
      });
    }
    return { brands: out };
  } catch (e) {
    return { brands: [], error: (e as Error).message };
  }
}

export const DISCOVERY_PROVIDER: DiscoveryResult["provider"] = HAS_PERPLEXITY
  ? "perplexity"
  : HAS_AI
    ? "openai"
    : HAS_SERPER && HAS_ANTHROPIC
      ? "serper+claude"
      : "none";
