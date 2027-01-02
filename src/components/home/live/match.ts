// Pure filter logic of the home page, shared by the live view and the list view
// so both always agree on which cars match. No React, no DOM.
import type { ModelRow, PriceBand } from "@/lib/types";

// ── the numbers we filter and rank by (best engine option wins) ──────────────
export type Facts = {
  isBev: boolean;
  trunk: number | null;
  seats: number | null;
  power: number | null;
  /** 0–100 km/h in seconds, fastest option */
  accel: number | null;
  /** WLTP range, battery-electric cars only: hybrids mix electric and total range in the data */
  bevRange: number | null;
  dc: number | null;
};

// ── promos ───────────────────────────────────────────────────────────────────
// List prices live in the price columns; the promo is a sentence such as
// "Akciós ár: 11,49 M Ft-tól – 2026.12.31-ig".
export function dealPrice(text: string | null | undefined): number | null {
  const hit = text?.match(/(\d+(?:,\d+)?)\s*M Ft/);
  return hit ? Number(hit[1].replace(",", ".")) : null;
}
/** True once the last day named in the promo text is over. `today` is YYYY-MM-DD. */
export function dealExpired(text: string | null | undefined, today: string): boolean {
  const hit = text?.match(/(\d{4})\.\s?(\d{1,2})\.\s?(\d{1,2})\.?-?ig/);
  if (!hit) return false;
  return `${hit[1]}-${hit[2].padStart(2, "0")}-${hit[3].padStart(2, "0")}` < today;
}

type NumKey = "trunk_l" | "seats" | "power_hp" | "acceleration_s" | "range_km" | "charging_dc_kw";

function values(m: ModelRow, key: NumKey): number[] {
  const own = m[key] as number | null;
  const fromOptions = (m.engine_options ?? []).map((o) => o[key] as number | null);
  return [own, ...fromOptions].filter((v): v is number => v != null);
}
const best = (v: number[]) => (v.length ? Math.max(...v) : null);

export function factsOf(m: ModelRow): Facts {
  const isBev = m.drive_slug === "elektromos";
  const accel = values(m, "acceleration_s");
  return {
    isBev,
    trunk: best([...values(m, "trunk_l"), ...(m.trunk_l_max != null ? [m.trunk_l_max] : [])]),
    seats: best([...values(m, "seats"), ...(m.seats_max != null ? [m.seats_max] : [])]),
    power: best([...values(m, "power_hp"), ...(m.power_hp_max != null ? [m.power_hp_max] : [])]),
    accel: accel.length ? Math.min(...accel) : null,
    bevRange: isBev ? best([...values(m, "range_km"), ...(m.range_km_max != null ? [m.range_km_max] : [])]) : null,
    dc: best(values(m, "charging_dc_kw")),
  };
}

// ── "Mire kell?" ─────────────────────────────────────────────────────────────
export const NEED_IDS = ["parkolas", "csomagter", "hetszemelyes", "hosszuut", "villamtoltes", "sportos", "akcios"] as const;
export type NeedId = (typeof NEED_IDS)[number];

type Verdict = "yes" | "near" | "unknown" | "no";
type Need = {
  label: string;
  /** What the label means, in numbers. Shown next to the group title. */
  rule: string;
  test: (m: ModelRow, f: Facts) => Verdict;
  /** What this car offers for the need, for "why it fits" and "almost" texts. */
  says: (m: ModelRow, f: Facts) => string;
};

const upTo = (v: number | null, limit: number, near: number): Verdict =>
  v == null ? "unknown" : v <= limit ? "yes" : v <= near ? "near" : "no";
const atLeast = (v: number | null, limit: number, near: number): Verdict =>
  v == null ? "unknown" : v >= limit ? "yes" : v >= near ? "near" : "no";
const metres = (mm: number) => `${(mm / 1000).toFixed(2).replace(".", ",")} m`;
const dec = (v: number) => String(Math.round(v * 10) / 10).replace(".", ",");

export const NEEDS: Record<NeedId, Need> = {
  parkolas: {
    label: "Jól parkolható",
    rule: "legfeljebb 4,4 m hosszú",
    test: (m) => upTo(m.length_mm, 4400, 4520),
    says: (m) => (m.length_mm ? `${metres(m.length_mm)} hosszú` : "a hosszáról nincs adat"),
  },
  csomagter: {
    label: "Nagy csomagtér",
    rule: "legalább 450 liter",
    test: (_, f) => atLeast(f.trunk, 450, 410),
    says: (_, f) => (f.trunk ? `${f.trunk} literes csomagtartó` : "a csomagtartóról nincs adat"),
  },
  hetszemelyes: {
    label: "6–7 személyes",
    rule: "legalább 6 ülés",
    test: (_, f) => (f.seats == null ? "unknown" : f.seats >= 6 ? "yes" : "no"),
    says: (_, f) => (f.seats ? `${f.seats} ülés` : "az ülésekről nincs adat"),
  },
  hosszuut: {
    label: "Hosszú utakra",
    rule: "tankolható, vagy 450 km felett bír",
    test: (_, f) => (f.isBev ? atLeast(f.bevRange, 450, 405) : "yes"),
    says: (_, f) => (f.isBev ? (f.bevRange ? `${f.bevRange} km hatótáv` : "a hatótávról nincs adat") : "bárhol tankolható"),
  },
  villamtoltes: {
    label: "Villámtöltés",
    rule: "legalább 150 kW",
    test: (_, f) => atLeast(f.dc, 150, 130),
    says: (_, f) => (f.dc ? `${dec(f.dc)} kW-os töltés` : "a töltésről nincs adat"),
  },
  sportos: {
    label: "Sportos",
    rule: "6 másodperc alatt 100-on",
    test: (_, f) => upTo(f.accel, 6, 6.9),
    says: (_, f) => (f.accel ? `${dec(f.accel)} mp alatt 100-on` : "a gyorsulásról nincs adat"),
  },
  akcios: {
    label: "Most akciós",
    rule: "érvényes akciós árral",
    test: (m) => (m.is_deal ? "yes" : "no"),
    says: (m) => (m.is_deal ? "akciós áron kapható" : "most nincs akció rá"),
  },
};

// ── state and matching ───────────────────────────────────────────────────────
export type PriceRange = { min: number; max: number };
export type FinderState = {
  cats: ReadonlySet<string>;
  drv: ReadonlySet<string>;
  brSel: ReadonlySet<string>;
  prices: ReadonlySet<string>;
  priceRange: PriceRange | null;
  needs: ReadonlySet<NeedId>;
  /** ids of models the visitor threw out */
  dismissed: ReadonlySet<string>;
};

/** One thing a car can fail on. Every need counts on its own. */
export type Criterion = "ar" | "hajtas" | "tipus" | "marka" | NeedId;

export function inBudget(m: ModelRow, s: Pick<FinderState, "prices" | "priceRange">, bands: PriceBand[]): boolean {
  const pmin = m.price_min_m_ft ?? 0;
  const pmax = m.price_max_m_ft ?? 0;
  if (s.priceRange) return !(pmin > s.priceRange.max || pmax < s.priceRange.min);
  if (s.prices.size) {
    return [...s.prices].some((id) => {
      const b = bands.find((x) => x.id === id);
      return b ? pmin <= b.max_m_ft && pmax >= b.min_m_ft : false;
    });
  }
  return true;
}

/** Ends of the budget slider: half a million below the cheapest at most, a whole million above the dearest. */
export function priceBounds(models: ModelRow[]): [number, number] {
  return [
    Math.floor(Math.min(...models.map((m) => m.price_min_m_ft ?? 1e9)) * 2) / 2,
    Math.ceil(Math.max(...models.map((m) => m.price_max_m_ft ?? 0))),
  ];
}

/**
 * The list view picks price bands, the slider one range. Neighbouring bands are
 * exactly the same thing as a range; bands with a hole between them are not (null).
 */
export function bandsToRange(prices: ReadonlySet<string>, bands: PriceBand[], [lo, hi]: [number, number]): PriceRange | null {
  const on = bands.map((b, i) => ({ b, i })).filter((x) => prices.has(x.b.id));
  if (!on.length || on[on.length - 1].i - on[0].i !== on.length - 1) return null;
  return { min: Math.max(lo, on[0].b.min_m_ft), max: Math.min(hi, on[on.length - 1].b.max_m_ft) };
}

/** Criteria the car fails, in the order the panel shows them. Empty = it matches. */
export function failures(m: ModelRow, f: Facts, s: FinderState, bands: PriceBand[]): Criterion[] {
  const out: Criterion[] = [];
  if (!inBudget(m, s, bands)) out.push("ar");
  if (s.drv.size && !s.drv.has(m.drive)) out.push("hajtas");
  if (s.cats.size && !s.cats.has(m.category)) out.push("tipus");
  for (const n of s.needs) if (NEEDS[n].test(m, f) !== "yes") out.push(n);
  if (s.brSel.size && !s.brSel.has(m.brand_name)) out.push("marka");
  return out;
}

export function matches(m: ModelRow, f: Facts, s: FinderState, bands: PriceBand[]): boolean {
  return !s.dismissed.has(m.id) && failures(m, f, s, bands).length === 0;
}

export function activeCount(s: FinderState): number {
  return (s.priceRange || s.prices.size ? 1 : 0) + s.drv.size + s.cats.size + s.brSel.size + s.needs.size;
}

// ── live counts next to every option ─────────────────────────────────────────
export type OptionCounts = {
  drv: Record<string, number>;
  cats: Record<string, number>;
  brands: Record<string, number>;
  needs: Record<NeedId, number>;
};

/**
 * How many cars you would see after tapping an option. Options inside a group
 * widen the choice (this OR that), groups and needs narrow it (this AND that).
 */
export function optionCounts(models: ModelRow[], facts: Facts[], s: FinderState, bands: PriceBand[]): OptionCounts {
  const out: OptionCounts = { drv: {}, cats: {}, brands: {}, needs: {} as Record<NeedId, number> };
  for (const n of NEED_IDS) out.needs[n] = 0;
  models.forEach((m, i) => {
    if (s.dismissed.has(m.id)) return;
    const fail = failures(m, facts[i], s, bands);
    const only = (c: Criterion) => fail.every((x) => x === c);
    if (only("hajtas")) out.drv[m.drive] = (out.drv[m.drive] ?? 0) + 1;
    if (only("tipus")) out.cats[m.category] = (out.cats[m.category] ?? 0) + 1;
    if (only("marka")) out.brands[m.brand_name] = (out.brands[m.brand_name] ?? 0) + 1;
    if (!fail.length) for (const n of NEED_IDS) if (NEEDS[n].test(m, facts[i]) === "yes") out.needs[n]++;
  });
  return out;
}

// ── "majdnem jó": cars that miss on exactly one thing, and not by much ───────
export type NearMiss = { index: number; criterion: Criterion; reason: string; distance: number };

/** 13.9 → "13,9", 14 → "14"; two digits only where the source has them (promo prices). */
export const mft = (v: number, digits = 1) => v.toFixed(digits).replace(/\.?0+$/, "").replace(".", ",");

/** How far a car is from one criterion, and the words for it. `close`: worth showing next to the real matches. */
function miss(m: ModelRow, f: Facts, s: FinderState, c: Criterion): { reason: string; distance: number; close: boolean } {
  if (c === "ar") {
    const r = s.priceRange;
    if (!r) return { reason: `${mft(m.price_min_m_ft ?? 0)} M Ft-tól`, distance: 0.5, close: false };
    const over = (m.price_min_m_ft ?? 0) - r.max;
    if (over > 0) {
      const promo = m.is_deal ? dealPrice(m.deal_text) : null;
      if (promo != null && promo <= r.max && promo >= r.min) return { reason: `akciósan belefér: ${mft(promo, 2)} M Ft-tól`, distance: 0, close: true };
      return { reason: `${mft(Math.max(over, 0.1))} M Ft-tal drágább`, distance: over / r.max, close: over / r.max <= 0.16 };
    }
    const under = r.min - (m.price_max_m_ft ?? 0);
    return { reason: `${mft(Math.max(under, 0.1))} M Ft-tal olcsóbb`, distance: under / r.min, close: under / r.min <= 0.16 };
  }
  if (c === "hajtas") return { reason: `de ${m.drive.toLowerCase()}`, distance: 0.3, close: true };
  if (c === "tipus") return { reason: `de ${m.category.toLowerCase().replace("suv", "SUV").replace("mpv", "MPV")}`, distance: 0.35, close: true };
  if (c === "marka") return { reason: `de ${m.brand_name}`, distance: 0.45, close: true };
  const verdict = NEEDS[c].test(m, f);
  return { reason: NEEDS[c].says(m, f), distance: verdict === "near" ? 0.08 : verdict === "unknown" ? 0.25 : 0.6, close: verdict !== "no" };
}

const byDistance = (models: ModelRow[]) => (a: NearMiss, b: NearMiss) =>
  a.distance - b.distance || (models[a.index].price_min_m_ft ?? 0) - (models[b.index].price_min_m_ft ?? 0);

export function nearMisses(models: ModelRow[], facts: Facts[], s: FinderState, bands: PriceBand[], limit = 8): NearMiss[] {
  if (!activeCount(s)) return [];
  const out: NearMiss[] = [];
  models.forEach((m, index) => {
    if (s.dismissed.has(m.id)) return;
    const fail = failures(m, facts[index], s, bands);
    if (fail.length !== 1) return;
    const { close, ...rest } = miss(m, facts[index], s, fail[0]);
    if (close) out.push({ index, criterion: fail[0], ...rest });
  });
  return out.sort(byDistance(models)).slice(0, limit);
}

/** For an empty result: whatever fails on the fewest things, nearest first. */
export function closest(models: ModelRow[], facts: Facts[], s: FinderState, bands: PriceBand[], limit = 6): NearMiss[] {
  const left = models.map((m, index) => ({ m, index, fail: s.dismissed.has(m.id) ? [] : failures(m, facts[index], s, bands) })).filter((x) => x.fail.length);
  const fewest = Math.min(...left.map((x) => x.fail.length));
  return left
    .filter((x) => x.fail.length === fewest)
    .map(({ m, index, fail }) => {
      const all = fail.map((c) => miss(m, facts[index], s, c));
      const more = fail.length > 2 ? ` és még ${fail.length - 2} dolog` : "";
      return { index, criterion: fail[0], reason: all.slice(0, 2).map((x) => x.reason).join(", ") + more, distance: all.reduce((sum, x) => sum + x.distance, 0) };
    })
    .sort(byDistance(models))
    .slice(0, limit);
}

// ── when nothing matches: which single condition brings back the most cars ───
export type Relief = { criterion: Criterion; gain: number };

export function reliefs(models: ModelRow[], facts: Facts[], s: FinderState, bands: PriceBand[]): Relief[] {
  const gain = new Map<Criterion, number>();
  models.forEach((m, i) => {
    if (s.dismissed.has(m.id)) return;
    const fail = failures(m, facts[i], s, bands);
    if (fail.length === 1) gain.set(fail[0], (gain.get(fail[0]) ?? 0) + 1);
  });
  return [...gain].map(([criterion, g]) => ({ criterion, gain: g })).sort((a, b) => b.gain - a.gain);
}

export function without(s: FinderState, c: Criterion): FinderState {
  const empty: ReadonlySet<string> = new Set();
  if (c === "ar") return { ...s, priceRange: null, prices: empty };
  if (c === "hajtas") return { ...s, drv: empty };
  if (c === "tipus") return { ...s, cats: empty };
  if (c === "marka") return { ...s, brSel: empty };
  return { ...s, needs: new Set([...s.needs].filter((n) => n !== c)) };
}

// ── ranking ──────────────────────────────────────────────────────────────────
export const PRIO_IDS = ["ar", "hatotav", "csomagter", "ero"] as const;
export type PrioId = (typeof PRIO_IDS)[number];

export const PRIOS: Record<PrioId, { label: string; value: (m: ModelRow, f: Facts) => number | null; show: (v: number) => string; lowIsBest?: boolean }> = {
  ar: { label: "Ár", value: (m) => m.price_min_m_ft, show: (v) => `${v.toFixed(1).replace(".", ",")} M Ft`, lowIsBest: true },
  hatotav: { label: "Hatótáv", value: (_, f) => f.bevRange, show: (v) => `${v} km` },
  csomagter: { label: "Csomagtér", value: (_, f) => f.trunk, show: (v) => `${v} l` },
  ero: { label: "Teljesítmény", value: (_, f) => f.power, show: (v) => `${v} LE` },
};

/** Position of every given model in the ranking (0 = best). Cars without the number come last and get null. */
export function rankBy(prio: PrioId, models: ModelRow[], facts: Facts[], indexes: number[]): Map<number, number | null> {
  const { value, lowIsBest } = PRIOS[prio];
  const withValue = indexes
    .map((i) => ({ i, v: value(models[i], facts[i]) }))
    .filter((x): x is { i: number; v: number } => x.v != null)
    .sort((a, b) => (lowIsBest ? a.v - b.v : b.v - a.v) || (models[a.i].price_min_m_ft ?? 0) - (models[b.i].price_min_m_ft ?? 0));
  const out = new Map<number, number | null>(indexes.map((i) => [i, null]));
  withValue.forEach((x, rank) => out.set(x.i, rank));
  return out;
}

/** "MG HS", "BYD Seal", "Omoda 5": the brand is added only when the name does not start with it. */
export function fullName(brand: string, name: string): string {
  return name.toLowerCase().startsWith(brand.toLowerCase()) ? name : `${brand} ${name}`;
}
