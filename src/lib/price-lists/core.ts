// Price-list tool — pure helpers (no I/O, no "server-only": the CMS client
// components and the unit tests import this file too).
//
// ─── PRICE POLICY (what models.price_min_m_ft / price_max_m_ft mean) ─────────
//   • min / max = the LOWEST / HIGHEST official gross LIST price (bruttó listaár,
//     VAT included) across all versions of the model that are on the current
//     official Hungarian price list — in million HUF, 2 decimals
//     (12 990 000 Ft → 12.99).
//   • Time-limited official promo prices ("akciós ár", "kedvezményes ár",
//     "kampányár", "most csak …") never go into min/max. They are proposed as
//     is_deal = true + deal_text, e.g. "Akciós ár: 10,99 M Ft-tól – 2026.12.31-ig".
//   • Options, accessories, packages, fleet / net (nettó) prices, lease
//     instalments are ignored.
//   • A version that only has a promo price and no list price contributes to the
//     deal suggestion only.
// The tool PROPOSES; the editor approves per model on the snapshot review page.

// ─── Hungarian price parsing ─────────────────────────────────────────────────

/**
 * Parse a Hungarian price expression to whole HUF.
 *   "12 990 000 Ft" · "12.990.000,- Ft" · "12 990 000,00 Ft" · "12,99 M Ft"
 *   "12.99 millió Ft" · "11 990 eFt" · "bruttó listaár: 9 490 000 Ft" · 12990000 · 12.99
 * Returns null when nothing sensible is found.
 */
export function parseHufAmount(input: string | number | null | undefined): number | null {
  if (input == null) return null;
  if (typeof input === "number") {
    if (!Number.isFinite(input) || input <= 0) return null;
    if (input < 1000) return Math.round(input * 1_000_000); // already million HUF
    if (input < 100_000) return null; // ambiguous (thousand HUF?) — refuse
    return Math.round(input);
  }
  const s = String(input).replace(/[    ]/g, " ").trim();
  if (!s) return null;

  let mult = 1;
  if (/\d\s*(m\.?\s*ft|mft|millió|millio|m\s*huf)\b/i.test(s) || /\bmillió\b/i.test(s)) mult = 1_000_000;
  else if (/\d\s*(e\s*ft|eft|ezer)\b/i.test(s)) mult = 1_000;

  const m = s.match(/\d[\d .,']*/);
  if (!m) return null;
  let num = m[0].trim().replace(/[ ']/g, "");
  num = num.replace(/[.,]-?$/, ""); // "12.990.000,-" / trailing separator
  if (!num) return null;

  const dots = (num.match(/\./g) ?? []).length;
  const commas = (num.match(/,/g) ?? []).length;
  let value: number;
  if (dots && commas) {
    // the separator that comes last is the decimal one
    const dec = num.lastIndexOf(",") > num.lastIndexOf(".") ? "," : ".";
    const thou = dec === "," ? "." : ",";
    value = parseFloat(num.split(thou).join("").replace(dec, "."));
  } else if (dots + commas > 0) {
    const sep = dots ? "." : ",";
    const parts = num.split(sep);
    const allThousands = parts.length > 1 && parts.slice(1).every((p) => p.length === 3);
    if (parts.length > 2 || (allThousands && mult === 1)) {
      value = parseFloat(parts.join(""));
    } else {
      value = parseFloat(parts.join("."));
    }
  } else {
    value = parseFloat(num);
  }
  if (!Number.isFinite(value) || value <= 0) return null;
  // "12,99" without a unit word is almost certainly million HUF on a car price list
  if (mult === 1 && value < 1000) mult = 1_000_000;
  const out = Math.round(value * mult);
  return out >= 100_000 ? out : null;
}

/** Car prices outside this range are parsing errors (options, lease rates, typos). */
export function isPlausibleCarPrice(huf: number | null | undefined): huf is number {
  return typeof huf === "number" && huf >= 2_000_000 && huf <= 400_000_000;
}

/** 12 990 000 → 12.99 (million HUF, 2 decimals, half-up). */
export function hufToMFt(huf: number): number {
  return Math.round(huf / 10_000) / 100;
}

/** 12.99 → "12,99" */
export function fmtMFtHu(m: number | null | undefined): string {
  if (m == null) return "—";
  return m.toFixed(2).replace(".", ",");
}

/** 12990000 → "12 990 000 Ft" */
export function fmtHuf(huf: number | null | undefined): string {
  if (huf == null) return "—";
  return `${Math.round(huf).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ")} Ft`;
}

/** "2026-12-31" → "2026.12.31" */
export function fmtDateHu(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = iso.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d.replace(/-/g, ".") : iso;
}

/** Loose date → "YYYY-MM-DD" (accepts 2026.12.31., 2026-12-31, 31.12.2026, 2026. december 31.). */
export function normalizeDate(input: string | null | undefined): string | null {
  if (!input) return null;
  const s = String(input).trim().toLowerCase();
  let m = s.match(/(20\d{2})[.\-/ ]\s*(\d{1,2})[.\-/ ]\s*(\d{1,2})/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/(\d{1,2})[.\-/](\d{1,2})[.\-/](20\d{2})/);
  if (m) return iso(+m[3], +m[2], +m[1]);
  const months = ["január", "február", "március", "április", "május", "június", "július",
    "augusztus", "szeptember", "október", "november", "december"];
  m = s.match(/(20\d{2})\.?\s*([a-záéíóöőúüű]+)\s*(\d{1,2})/);
  if (m) {
    const mi = months.findIndex((x) => m![2].startsWith(x.slice(0, 3)));
    if (mi >= 0) return iso(+m[1], mi + 1, +m[3]);
  }
  return null;
}
/**
 * Best-effort date from a document URL / file name, used to tell which of two
 * versions of the same list is newer when the AI found no printed date.
 *   "…_2026-10-15-074712_x.pdf" · "Seal 06012026.pdf" (DDMMYYYY) · "SEAL 02172026" (MMDDYYYY)
 *   "Dolphin 3312026" (MDDYYYY) · "arlista_202610" (YYYYMM) · "Arlista-MAGE-04-2026" · "04-26"
 */
export function dateFromText(input: string | null | undefined): string | null {
  if (!input) return null;
  let s = input;
  try { s = decodeURIComponent(input); } catch {}
  let m = s.match(/(20[2-3]\d)-(\d{2})-(\d{2})/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/(?<!\d)(\d{1,2})(\d{2})(20[2-3]\d)(?!\d)/);
  if (m) {
    const a = +m[1], b = +m[2], y = +m[3];
    if (m[1].length === 1) return iso(y, a, b); // MDDYYYY
    if (a > 12 && b <= 12) return iso(y, b, a);
    if (b > 12 && a <= 12) return iso(y, a, b);
    return iso(y, b, a); // ambiguous → Hungarian DDMM
  }
  m = s.match(/(?<!\d)(20[2-3]\d)(0[1-9]|1[0-2])(?!\d)/);
  if (m) return iso(+m[1], +m[2], 1);
  m = s.match(/(?<!\d)(0?[1-9]|1[0-2])[-_.](20[2-3]\d)(?!\d)/);
  if (m) return iso(+m[2], +m[1], 1);
  m = s.match(/(?<!\d)(0[1-9]|1[0-2])[-_](2[3-9])(?!\d)/);
  if (m) return iso(2000 + +m[2], +m[1], 1);
  m = s.match(/(?<!\d)(20[2-3]\d)(?!\d)/);
  if (m) return iso(+m[1], 1, 1);
  return null;
}
function iso(y: number, mo: number, d: number): string | null {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// ─── Model-name matching ─────────────────────────────────────────────────────

const FILLER = new Set(["new", "uj", "az", "a", "the", "all", "modell", "model", "a", "teljesen"]);

/** Lower-case, accent-free tokens; "+" → "plus", "hibrid" → "hybrid". */
export function rawTokens(s: string): string[] {
  const t = s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\+/g, " plus ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return t
    ? t.split(" ").map((x) => (x === "hibrid" ? "hybrid" : x === "hibridek" ? "hybrid" : x))
    : [];
}

/** Drop leading filler words and brand-name prefixes (unless nothing would remain). */
export function stripPrefixes(tokens: string[], prefixes: string[][]): string[] {
  let t = tokens.slice();
  let changed = true;
  while (changed && t.length > 1) {
    changed = false;
    if (FILLER.has(t[0])) { t = t.slice(1); changed = true; continue; }
    for (const p of prefixes) {
      if (p.length > 0 && p.length < t.length && p.every((x, i) => t[i] === x)) {
        t = t.slice(p.length);
        changed = true;
        break;
      }
    }
  }
  return t;
}

/** Compact form ("atto2dmi") + the character offsets where tokens end. */
export function compactForm(tokens: string[]): { s: string; ends: Set<number>; starts: Set<number> } {
  let s = "";
  const ends = new Set<number>();
  const starts = new Set<number>();
  for (const tok of tokens) {
    starts.add(s.length);
    s += tok;
    ends.add(s.length);
  }
  return { s, ends, starts };
}

export type MatchModel = { id: string; name: string; brandId: string; brandName: string };
export type MatchResult = {
  model: MatchModel | null;
  confidence: "exact" | "fuzzy" | "none";
  reason: string;
};

/** Normalized key used to group unmatched items / dedupe discovery candidates. */
export function modelKey(name: string, brandNames: string[] = []): string {
  return stripPrefixes(rawTokens(name), brandNames.map(rawTokens)).join(" ");
}

/**
 * Match one price-list line to a DB model.
 *   exact — a DB model name (brand prefix optional) is a token-boundary prefix of
 *           "<model_name> <variant>"; the longest such model wins
 *           ("BYD ATTO 2 DM-i Boost" → "Atto 2 DM-i", not "Atto 2";
 *            "MG ZS Hybrid+" → "MG ZS Hybrid+", not "MG ZS").
 *   fuzzy — the DB name appears inside the line at token boundaries, the line's
 *           model name is a token-suffix of a DB name ("T5 EVO HEV" →
 *           "Forthing T5 EVO HEV"), or the AI's db_model_hint names a DB model.
 *   none  — anything else (→ new-model candidate).
 * `models` may contain several brands (joint importer price lists, e.g. Omoda +
 * Jaecoo); models of `primaryBrandId` win ties.
 */
export function matchModel(
  item: { model_name: string; variant?: string | null; db_model_hint?: string | null },
  models: MatchModel[],
  primaryBrandId: string,
): MatchResult {
  const brandPrefixes = Array.from(new Set(models.map((m) => m.brandName))).map(rawTokens);
  const nameToks = rawTokens(item.model_name);
  const fullToks = rawTokens(`${item.model_name} ${item.variant ?? ""}`);
  const itemForms = [
    compactForm(stripPrefixes(fullToks, brandPrefixes)),
    compactForm(fullToks),
  ];
  const nameForm = compactForm(stripPrefixes(nameToks, brandPrefixes));

  type Cand = { m: MatchModel; len: number; how: string };
  const exact: Cand[] = [];
  const fuzzy: Cand[] = [];
  for (const m of models) {
    const own = [rawTokens(m.brandName)];
    const mToks = rawTokens(m.name);
    const mStripped = compactForm(stripPrefixes(mToks, own));
    const mFull = compactForm(rawTokens(`${m.brandName} ${stripPrefixes(mToks, own).join(" ")}`));
    const forms = [mStripped.s, mFull.s].filter(Boolean);
    let hit = false;
    for (const f of forms) {
      for (const it of itemForms) {
        if (it.s.startsWith(f) && it.ends.has(f.length)) {
          exact.push({ m, len: mStripped.s.length, how: "prefix" });
          hit = true;
          break;
        }
      }
      if (hit) break;
    }
    if (hit) continue;
    // fuzzy (a): DB name inside the line at token boundaries
    for (const it of itemForms) {
      const i = it.s.indexOf(mStripped.s);
      if (mStripped.s.length >= 2 && i > 0 && it.starts.has(i) && it.ends.has(i + mStripped.s.length)) {
        fuzzy.push({ m, len: mStripped.s.length, how: "contains" });
        hit = true;
        break;
      }
    }
    if (hit) continue;
    // fuzzy (b): the line's model name is a token-suffix of the DB name
    if (nameForm.s.length >= 3 && mStripped.s.length > nameForm.s.length && mStripped.s.endsWith(nameForm.s)
        && mStripped.starts.has(mStripped.s.length - nameForm.s.length)) {
      fuzzy.push({ m, len: nameForm.s.length, how: "suffix" });
    }
  }

  const pick = (cands: Cand[]): Cand | null => {
    if (cands.length === 0) return null;
    return cands.slice().sort((a, b) =>
      b.len - a.len || Number(b.m.brandId === primaryBrandId) - Number(a.m.brandId === primaryBrandId),
    )[0];
  };

  // AI hint: must name a DB model exactly (normalized)
  let hinted: MatchModel | null = null;
  if (item.db_model_hint) {
    const hk = compactForm(rawTokens(item.db_model_hint)).s;
    hinted = models.find((m) => compactForm(rawTokens(m.name)).s === hk)
      ?? models.find((m) => compactForm(rawTokens(`${m.brandName} ${m.name}`)).s === hk)
      ?? null;
  }

  const best = pick(exact);
  if (best) {
    // The line's MODEL NAME (not its trim) is longer than the DB name by a
    // model-like token ("DOLPHIN G DM-i" vs "Dolphin", "Tiggo 7 HEV" vs "Tiggo 7"):
    // probably a different / new model unless the AI vouches for this one.
    const extra = extraNameTokens(nameForm, best.m);
    if (extra.some((t) => MODEL_LIKE.has(t) || /^[a-z]$/.test(t))) {
      if (hinted && hinted.id === best.m.id) {
        return { model: best.m, confidence: "fuzzy", reason: `bővebb modellnév („${extra.join(" ")}”), AI-javaslat alapján` };
      }
      if (hinted && hinted.id !== best.m.id) {
        return { model: hinted, confidence: "fuzzy", reason: "AI-javaslat" };
      }
      return { model: null, confidence: "none", reason: `bővebb modellnév („${extra.join(" ")}”) — új modell?` };
    }
    if (hinted && hinted.id !== best.m.id) {
      const bestS = compactForm(stripPrefixes(rawTokens(best.m.name), [rawTokens(best.m.brandName)])).s;
      const hintS = compactForm(stripPrefixes(rawTokens(hinted.name), [rawTokens(hinted.brandName)])).s;
      if (hintS.startsWith(bestS) && hintS.length > bestS.length) {
        // AI recognised a more specific sibling (e.g. "C10 REEV" → "C10 Hibrid-EV")
        return { model: hinted, confidence: "fuzzy", reason: `AI-javaslat (pontosabb, mint „${best.m.name}”)` };
      }
      return { model: best.m, confidence: "fuzzy", reason: `névegyezés, de az AI „${hinted.name}”-t javasolta` };
    }
    return { model: best.m, confidence: "exact", reason: "névegyezés" };
  }
  const fz = pick(fuzzy);
  if (fz) {
    if (hinted && hinted.id !== fz.m.id) {
      return { model: hinted, confidence: "fuzzy", reason: "AI-javaslat" };
    }
    return { model: fz.m, confidence: "fuzzy", reason: fz.how === "suffix" ? "részleges név (utótag)" : "részleges név" };
  }
  if (hinted) return { model: hinted, confidence: "fuzzy", reason: "AI-javaslat" };
  return { model: null, confidence: "none", reason: "nincs egyező modell" };
}

const MODEL_LIKE = new Set([
  "dm", "dmi", "emi", "ev", "bev", "phev", "hev", "reev", "erev", "hybrid", "plus", "touring", "evo", "surf",
  "sedan", "cross", "gs", "coupe", "sportback", "pickup", "shs",
]);

/** Tokens of the line's model name left over after the DB model's name. */
function extraNameTokens(nameForm: ReturnType<typeof compactForm>, m: MatchModel): string[] {
  const own = [rawTokens(m.brandName)];
  const mS = compactForm(stripPrefixes(rawTokens(m.name), own)).s;
  if (!nameForm.s.startsWith(mS) || !nameForm.ends.has(mS.length) || nameForm.s.length === mS.length) return [];
  // rebuild tokens after the boundary
  const out: string[] = [];
  const ends = Array.from(nameForm.ends).sort((a, b) => a - b);
  let prev = 0;
  for (const e of ends) {
    if (prev >= mS.length) out.push(nameForm.s.slice(prev, e));
    prev = e;
  }
  return out;
}

// ─── Proposal (current vs price list) ────────────────────────────────────────

export type ProposalItem = {
  list_price_huf: number | null;
  promo_price_huf: number | null;
  decision?: string | null;
  valid_until?: string | null;
};
export type CurrentPrice = {
  price_min_m_ft: number | null;
  price_max_m_ft: number | null;
  is_deal: boolean;
  deal_text: string | null;
};
export type Proposal = {
  min: number | null;
  max: number | null;
  minPct: number | null;
  maxPct: number | null;
  priceChanged: boolean;
  suspicious: boolean; // > ±35 % change → double-check
  listCount: number;
  promo: { minPromoMFt: number; validUntil: string | null; dealText: string; expired: boolean } | null;
  dealChanged: boolean;
};

export function pctChange(oldV: number | null, newV: number | null): number | null {
  if (oldV == null || newV == null || oldV === 0) return null;
  return Math.round(((newV - oldV) / oldV) * 1000) / 10;
}

export function dealTextFor(minPromoMFt: number, validUntil: string | null): string {
  return `Akciós ár: ${fmtMFtHu(minPromoMFt)} M Ft-tól${validUntil ? ` – ${fmtDateHu(validUntil)}-ig` : ""}`;
}

/** Items of ONE model (ignored items are skipped) → proposed min/max + promo. */
export function computeProposal(
  items: ProposalItem[],
  current: CurrentPrice,
  docValidUntil: string | null = null,
  today: string = new Date().toISOString().slice(0, 10),
): Proposal {
  const live = items.filter((i) => i.decision !== "ignore");
  const lists = live.map((i) => i.list_price_huf).filter(isPlausibleCarPrice);
  const min = lists.length ? hufToMFt(Math.min(...lists)) : null;
  const max = lists.length ? hufToMFt(Math.max(...lists)) : null;

  const promos = live.filter(
    (i) => isPlausibleCarPrice(i.promo_price_huf) &&
      (!isPlausibleCarPrice(i.list_price_huf) || (i.promo_price_huf as number) < (i.list_price_huf as number)),
  );
  let promo: Proposal["promo"] = null;
  if (promos.length) {
    const minPromoHuf = Math.min(...promos.map((i) => i.promo_price_huf as number));
    const at = promos.filter((i) => i.promo_price_huf === minPromoHuf);
    const until = at.map((i) => i.valid_until).filter(Boolean).sort()[0] ?? docValidUntil ?? null;
    const minPromoMFt = hufToMFt(minPromoHuf);
    promo = { minPromoMFt, validUntil: until, dealText: dealTextFor(minPromoMFt, until), expired: !!until && until < today };
  }

  const minPct = pctChange(current.price_min_m_ft, min);
  const maxPct = pctChange(current.price_max_m_ft, max);
  const priceChanged = min != null && (min !== current.price_min_m_ft || max !== current.price_max_m_ft);
  const suspicious = [minPct, maxPct].some((p) => p != null && Math.abs(p) > 35);
  // an already-expired campaign is shown but never proposed
  const dealChanged = promo != null && !promo.expired && (!current.is_deal || current.deal_text !== promo.dealText);
  return { min, max, minPct, maxPct, priceChanged, suspicious, listCount: lists.length, promo, dealChanged };
}

/** "11,99–13,49 M Ft" for new-model candidates. */
export function priceHint(hufs: number[]): string | null {
  const v = hufs.filter(isPlausibleCarPrice);
  if (!v.length) return null;
  const lo = hufToMFt(Math.min(...v));
  const hi = hufToMFt(Math.max(...v));
  return lo === hi ? `${fmtMFtHu(lo)} M Ft` : `${fmtMFtHu(lo)}–${fmtMFtHu(hi)} M Ft`;
}

/**
 * Does a document look like the brand's COMPLETE price list? Only then are DB
 * models missing from it flagged as possible discontinuations.
 */
export function looksComplete(aiSaysComplete: boolean | null | undefined, matchedModels: number, brandModels: number): boolean {
  if (brandModels === 0 || matchedModels === 0) return false;
  if (aiSaysComplete && matchedModels >= Math.min(2, brandModels)) return true;
  return matchedModels >= 3 && matchedModels / brandModels >= 0.6;
}

// ─── Finder ranking (pure part) ──────────────────────────────────────────────

const POS_STRONG = /(árlist|arlist|ar-list|árjegyzék|arjegyzek|pricelist|price-list|price_list|preislist|cenik|árak\b|arak\b|listaár|listaar)/i;
const POS_WEAK = /(letölt|letolt|download|dokumentum|ajánlat|ajanlat|akci)/i;
const NEG = /(katal[oó]g|catalog|bros[uú]r|brochure|szórólap-only|m[uű]szaki[ -_]?adat|adatlap|\btds\b|_tds|tds_|techspec|tech-spec|spec-?sheet|specsheet|technische|daten|preisliste|germany|austria|deutschland|österreich|osterreich|cennik|prijslijst|\btarif|adatkezel|privacy|gdpr|cookie|garanci|warranty|kezelési|kezelesi|manual|szerviz|service|aszf|ászf|felhasználási|impresszum|tanúsítvány|certificate|homologiz|wltp-only|recall|visszahív|nyilatkozat|szabályzat|szabalyzat|munkatárs|karrier|job)/i;

/** Score a candidate link; higher = more likely the current official price list. */
export function scorePriceLink(
  link: { url: string; text?: string | null; isPdf: boolean; lastModified?: string | null },
  opts: { now?: Date; modelNames?: string[] } = {},
): { score: number; reasons: string[] } {
  const now = opts.now ?? new Date();
  let hay = `${link.url} ${link.text ?? ""}`;
  try { hay = decodeURIComponent(link.url) + " " + (link.text ?? ""); } catch {}
  const reasons: string[] = [];
  let score = 0;
  if (POS_STRONG.test(hay)) { score += 6; reasons.push("árlista kulcsszó"); }
  else if (POS_WEAK.test(hay)) { score += 1; reasons.push("letöltés/ajánlat kulcsszó"); }
  if (link.isPdf) { score += 2; reasons.push("PDF"); }
  if (NEG.test(hay)) { score -= 6; reasons.push("nem árlista jellegű (katalógus/egyéb)"); }
  const y = now.getFullYear();
  // "2026", "Arlista-04-2026", "02172026" / "18052026" (date-stamped file names)
  const years = Array.from(hay.matchAll(/(?<!\d)(?:\d{4})?(20[1-3]\d)(?!\d)/g)).map((m) => Number(m[1]));
  const yy = String(y).slice(2);
  const modelYear = new RegExp(`(?:my|ym)${yy}|${yy}(?:my|ym)`, "i").test(hay);
  const maxYear = years.length ? Math.max(...years) : modelYear ? y : null;
  if (maxYear != null) {
    if (maxYear >= y) { score += 2; reasons.push(String(maxYear)); }
    else if (maxYear <= y - 2) { score -= 2; reasons.push(`régi évszám (${maxYear})`); }
  }
  const lowHay = hay.toLowerCase();
  if (opts.modelNames?.some((n) => n.length >= 2 && lowHay.includes(n.toLowerCase()))) { score += 1; reasons.push("modellnév"); }
  if (link.lastModified) {
    const t = Date.parse(link.lastModified);
    if (!Number.isNaN(t)) {
      const days = (now.getTime() - t) / 86_400_000;
      if (days <= 183) { score += 2; reasons.push("friss (Last-Modified)"); }
      else if (days > 540) { score -= 2; reasons.push("régi (Last-Modified)"); }
    }
  }
  return { score, reasons };
}

/** Count HUF price-looking amounts in a text (to tell price pages from others). */
export function countHufAmounts(text: string): number {
  const re = /\d{1,3}(?:[ .  ]\d{3}){2}(?:,-|,00)?\s*(?:Ft|HUF)|\d{1,3}[.,]\d{1,2}\s*(?:M\s*Ft|millió)/gi;
  return (text.match(re) ?? []).length;
}
