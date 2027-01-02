// The finder state as a readable, shareable address:
//   /?ar=8-15&hajtas=elektromos,plug-in-hibrid&tipus=kompakt-suv&igeny=csomagter&marka=byd&fontos=ar&ki=byd/seal
// Only our own parameters are touched; utm_*, gclid etc. stay as they were.
import type { Brand, Category, Drive, ModelRow, PriceBand } from "@/lib/types";
import { NEED_IDS, PRIO_IDS, type FinderState, type NeedId, type PrioId } from "./match";

export type HomeView = "elo" | "lista";
type Name = Pick<ModelRow, "id" | "slug" | "brand_slug">;
export type Vocabulary = { categories: Category[]; drives: Drive[]; brands: Brand[]; bands: PriceBand[]; models: Name[] };
export type Shared = FinderState & { prio: PrioId | null; view: HomeView | null };

const KEYS = ["ar", "sav", "hajtas", "tipus", "igeny", "marka", "fontos", "ki", "nezet"] as const;
const num = (v: number) => String(Math.round(v * 10) / 10);
const path = (m: Name) => `${m.brand_slug}/${m.slug}`;

export function encodeState(s: Omit<Shared, "view"> & { view: HomeView }, voc: Vocabulary, current: string): string {
  const q = new URLSearchParams(current);
  for (const k of KEYS) q.delete(k);
  const put = (k: string, v: string[]) => { if (v.length) q.set(k, v.join(",")); };
  if (s.priceRange) q.set("ar", `${num(s.priceRange.min)}-${num(s.priceRange.max)}`);
  else put("sav", voc.bands.filter((b) => s.prices.has(b.id)).map((b) => b.id));
  put("hajtas", voc.drives.filter((d) => s.drv.has(d.label_hu)).map((d) => d.slug));
  put("tipus", voc.categories.filter((c) => s.cats.has(c.label_hu)).map((c) => c.slug));
  put("igeny", NEED_IDS.filter((n) => s.needs.has(n)));
  put("marka", voc.brands.filter((b) => s.brSel.has(b.name)).map((b) => b.slug));
  if (s.prio) q.set("fontos", s.prio);
  put("ki", voc.models.filter((m) => s.dismissed.has(m.id)).map(path));
  if (s.view === "lista") q.set("nezet", "lista");
  // commas and slashes are legal in a query string and far easier to read than %2C and %2F
  return q.toString().replace(/%2C/gi, ",").replace(/%2F/gi, "/");
}

export function decodeState(search: string, voc: Vocabulary): Shared {
  const q = new URLSearchParams(search);
  const list = (k: string) => (q.get(k) ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const pick = <T,>(k: string, all: T[], slug: (t: T) => string, out: (t: T) => string) => {
    const want = new Set(list(k));
    return new Set(all.filter((x) => want.has(slug(x))).map(out));
  };
  const range = (q.get("ar") ?? "").match(/^(\d+(?:\.\d)?)-(\d+(?:\.\d)?)$/);
  const min = range ? Number(range[1]) : 0;
  const max = range ? Number(range[2]) : 0;
  const prio = q.get("fontos") as PrioId;
  const view = q.get("nezet");
  return {
    priceRange: range && min <= max ? { min, max } : null,
    prices: range ? new Set() : pick("sav", voc.bands, (b) => b.id, (b) => b.id),
    drv: pick("hajtas", voc.drives, (d) => d.slug, (d) => d.label_hu),
    cats: pick("tipus", voc.categories, (c) => c.slug, (c) => c.label_hu),
    brSel: pick("marka", voc.brands, (b) => b.slug, (b) => b.name),
    needs: new Set(list("igeny").filter((n): n is NeedId => (NEED_IDS as readonly string[]).includes(n))),
    dismissed: pick("ki", voc.models, path, (m) => m.id),
    prio: (PRIO_IDS as readonly string[]).includes(prio) ? prio : null,
    view: view === "lista" || view === "elo" ? view : null,
  };
}

/** True when the address carries any finder setting at all. */
export function hasState(search: string): boolean {
  const q = new URLSearchParams(search);
  return KEYS.some((k) => q.has(k));
}
