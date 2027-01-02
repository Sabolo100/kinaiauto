import { test } from "node:test";
import assert from "node:assert/strict";
import type { Brand, Category, Drive, ModelRow, PriceBand } from "@/lib/types";
import { activeCount, bandsToRange, dealExpired, dealPrice, factsOf, failures, fullName, matches, mft, nearMisses, closest, optionCounts, priceBounds, rankBy, reliefs, without, type FinderState } from "../match";
import { priceScale } from "../price-scale";
import { decodeState, encodeState, hasState, type Vocabulary } from "../url-state";

let id = 0;
const car = (o: Partial<ModelRow>): ModelRow =>
  ({
    id: `m${++id}`, slug: `s${id}`, name: `Modell ${id}`, brand_name: "BYD", brand_slug: "byd", category: "Kompakt SUV", category_slug: "kompakt-suv",
    drive: "Elektromos", drive_slug: "elektromos", price_min_m_ft: 12, price_max_m_ft: 15, length_mm: 4450, trunk_l: 440, trunk_l_max: null,
    seats: 5, seats_max: null, power_hp: 200, power_hp_max: null, acceleration_s: 7.5, range_km: 420, range_km_max: null, charging_dc_kw: 100,
    is_deal: false, engine_options: [], ...o,
  }) as ModelRow;

const none: FinderState = { cats: new Set(), drv: new Set(), brSel: new Set(), prices: new Set(), priceRange: null, needs: new Set(), dismissed: new Set() };
const bands: PriceBand[] = [
  { id: "a", label_hu: "10 M Ft alatt", min_m_ft: 0, max_m_ft: 10, sort_order: 1 },
  { id: "b", label_hu: "10–15 M Ft", min_m_ft: 10, max_m_ft: 15, sort_order: 2 },
];
const fleet = [
  car({ name: "A", price_min_m_ft: 8, price_max_m_ft: 9.5, drive: "Benzin", drive_slug: "benzin", trunk_l: 470, length_mm: 4300 }),
  car({ name: "B", price_min_m_ft: 12, price_max_m_ft: 15, trunk_l: 430 }),
  car({ name: "C", price_min_m_ft: 13.2, price_max_m_ft: 16, trunk_l: 500, range_km: 460, seats: null }),
  car({ name: "D", brand_name: "NIO", price_min_m_ft: 25, price_max_m_ft: 30, trunk_l: null, acceleration_s: 4, charging_dc_kw: 180 }),
  car({ name: "E", brand_name: "MG", price_min_m_ft: 10.9, price_max_m_ft: 12, drive: "Plug-in hibrid", drive_slug: "plug-in-hibrid", range_km: 1100, category: "Nagy SUV", seats: 7 }),
];
const facts = fleet.map(factsOf);
const found = (s: FinderState) => fleet.filter((m, i) => matches(m, facts[i], s, bands)).map((m) => m.name).join("");

/** The filter as the list view had it before the live view existed. */
function oldFilter(s: FinderState): string {
  return fleet.filter((m) => {
    if (s.cats.size && !s.cats.has(m.category)) return false;
    if (s.brSel.size && !s.brSel.has(m.brand_name)) return false;
    if (s.drv.size && !s.drv.has(m.drive)) return false;
    const pmin = m.price_min_m_ft ?? 0, pmax = m.price_max_m_ft ?? 0;
    if (s.priceRange) return !(pmin > s.priceRange.max || pmax < s.priceRange.min);
    if (s.prices.size) return [...s.prices].some((x) => { const b = bands.find((y) => y.id === x); return !!b && pmin <= b.max_m_ft && pmax >= b.min_m_ft; });
    return true;
  }).map((m) => m.name).join("");
}

test("same result as the old list filter for every old filter group", () => {
  const states: FinderState[] = [
    none,
    { ...none, drv: new Set(["Elektromos"]) },
    { ...none, drv: new Set(["Elektromos", "Benzin"]), brSel: new Set(["BYD"]) },
    { ...none, cats: new Set(["Nagy SUV"]) },
    { ...none, prices: new Set(["a"]) },
    { ...none, prices: new Set(["a", "b"]) },
    { ...none, priceRange: { min: 9, max: 12 } },
    { ...none, priceRange: { min: 15.5, max: 26 }, drv: new Set(["Elektromos"]) },
  ];
  for (const s of states) assert.equal(found(s), oldFilter(s));
});

test("price bands of the list become the same choice on the slider, or stay bands", () => {
  const five: PriceBand[] = [[0, 9], [9, 12], [12, 16], [16, 20], [20, 999]].map(([min, max], i) => ({ id: String(i), label_hu: "", min_m_ft: min, max_m_ft: max, sort_order: i }));
  const ends = priceBounds(fleet);
  assert.deepEqual(ends, [8, 30]);
  for (const ids of [["0"], ["1"], ["1", "2"], ["2", "3", "4"], ["0", "1", "2", "3", "4"]]) {
    const priceRange = bandsToRange(new Set(ids), five, ends);
    assert.ok(priceRange, ids.join());
    const byBands = fleet.filter((m, i) => matches(m, facts[i], { ...none, prices: new Set(ids) }, five));
    const byRange = fleet.filter((m, i) => matches(m, facts[i], { ...none, priceRange }, five));
    assert.deepEqual(byRange, byBands, ids.join());
  }
  assert.equal(bandsToRange(new Set(["0", "3"]), five, ends), null, "a hole in between");
  assert.equal(bandsToRange(new Set(), five, ends), null);
});

test("budget slider: fine steps where the cars are, and every stop finds itself again", () => {
  const { stops, at } = priceScale(6.7, 75.17);
  assert.equal(stops[0], 6.5);
  assert.equal(stops.at(-1), 76);
  assert.ok(stops.every((s, i) => !i || s > stops[i - 1]));
  stops.forEach((s, i) => assert.equal(at(s), i));
  assert.ok(stops.includes(10) && stops.includes(15) && stops.includes(20), "round budgets can be set");
  assert.equal(at(1), 0);
  assert.equal(at(1000), stops.length - 1);
});

test("needs narrow the choice, and a missing number is never counted as a yes", () => {
  assert.equal(found({ ...none, needs: new Set(["csomagter"]) }), "AC");
  assert.equal(found({ ...none, needs: new Set(["csomagter", "parkolas"]) }), "A");
  assert.equal(found({ ...none, needs: new Set(["hetszemelyes"]) }), "E");
  assert.equal(found({ ...none, needs: new Set(["hosszuut"]) }), "ACE");
  assert.deepEqual(failures(fleet[3], facts[3], { ...none, needs: new Set(["csomagter"]) }, bands), ["csomagter"]);
});

test("range is only used for battery-electric cars, hybrids mix two meanings in that field", () => {
  assert.equal(facts[4].bevRange, null);
  assert.equal(facts[2].bevRange, 460);
});

test("the best engine option counts", () => {
  const m = car({ trunk_l: 300, acceleration_s: 9, engine_options: [{ trunk_l: 480, acceleration_s: 5.9, power_hp: 313 }] as never });
  const f = factsOf(m);
  assert.deepEqual([f.trunk, f.accel, f.power], [480, 5.9, 313]);
});

test("every option count equals what you get after tapping it", () => {
  const s: FinderState = { ...none, drv: new Set(["Elektromos"]), priceRange: { min: 6, max: 14 } };
  const c = optionCounts(fleet, facts, s, bands);
  for (const drive of ["Benzin", "Plug-in hibrid", "Elektromos"]) {
    assert.equal(c.drv[drive] ?? 0, found({ ...s, drv: new Set([drive]) }).length, drive);
  }
  for (const cat of ["Kompakt SUV", "Nagy SUV"]) assert.equal(c.cats[cat] ?? 0, found({ ...s, cats: new Set([cat]) }).length);
  for (const n of ["csomagter", "hosszuut", "sportos"] as const) assert.equal(c.needs[n], found({ ...s, needs: new Set([n]) }).length);
});

test("almost: one miss only, close to the limit, closest first, with a reason", () => {
  const s: FinderState = { ...none, drv: new Set(["Elektromos"]), priceRange: { min: 6, max: 12 } };
  assert.equal(found(s), "B");
  const near = nearMisses(fleet, facts, s, bands);
  assert.deepEqual(near.map((n) => [fleet[n.index].name, n.reason]), [["C", "1,2 M Ft-tal drágább"], ["A", "de benzin"], ["E", "de plug-in hibrid"]]);
  const t = nearMisses(fleet, facts, { ...none, needs: new Set(["csomagter"]) }, bands);
  assert.deepEqual(t.map((n) => n.reason), ["440 literes csomagtartó", "430 literes csomagtartó", "a csomagtartóról nincs adat"]);
  assert.equal(nearMisses(fleet, facts, none, bands).length, 0);
});

test("a car above the budget whose running promo fits is the first almost", () => {
  const list = [car({ name: "P", price_min_m_ft: 13.5, price_max_m_ft: 15, is_deal: true, deal_text: "Akciós ár: 11,99 M Ft-tól" }), car({ name: "Q", price_min_m_ft: 12.1, price_max_m_ft: 13 })];
  const near = nearMisses(list, list.map(factsOf), { ...none, priceRange: { min: 6, max: 12 } }, bands);
  assert.deepEqual(near.map((n) => n.reason), ["akciósan belefér: 11,99 M Ft-tól", "0,1 M Ft-tal drágább"]);
});

test("promo text: price and last day", () => {
  assert.equal(dealPrice("Magánszemélyeknek: 7,49 M Ft-tól"), 7.49);
  assert.equal(dealPrice("Akciós ár: 12,00 M Ft-tól – 2026.12.31-ig"), 12);
  assert.equal(dealPrice(null), null);
  const text = "Akciós ár: 10,99 M Ft-tól (Life ProMax, Villámsárga) – 2026.12.31-ig";
  assert.equal(dealExpired(text, "2026-12-31"), false);
  assert.equal(dealExpired(text, "2027-01-01"), true);
  assert.equal(dealExpired("Akciós ár: 8,70 M Ft-tól", "2030-01-01"), false);
});

test("prices read the Hungarian way", () => {
  assert.deepEqual([mft(13.9), mft(14), mft(20), mft(11.99, 2), mft(12, 2), mft(11.5, 2)], ["13,9", "14", "20", "11,99", "12", "11,5"]);
});

test("dead end: says which single condition to let go", () => {
  const s: FinderState = { ...none, drv: new Set(["Dízel"]), priceRange: { min: 6, max: 14 } };
  assert.equal(found(s), "");
  const r = reliefs(fleet, facts, s, bands);
  assert.deepEqual(r, [{ criterion: "hajtas", gain: 4 }]);
  assert.equal(found(without(s, "hajtas")).length, 4);
});

test("thrown-out cars stay out of results, counts and near misses", () => {
  const s: FinderState = { ...none, dismissed: new Set([fleet[0].id]) };
  assert.equal(found(s), "BCDE");
  assert.equal(optionCounts(fleet, facts, s, bands).drv["Benzin"] ?? 0, 0);
  assert.equal(activeCount(s), 0);
});

test("ranking: best first, cars without the number get no place", () => {
  const all = fleet.map((_, i) => i);
  const byPrice = rankBy("ar", fleet, facts, all);
  assert.equal(byPrice.get(0), 0);
  assert.equal(byPrice.get(3), 4);
  const byRange = rankBy("hatotav", fleet, facts, all);
  assert.equal(byRange.get(2), 0);
  assert.equal(byRange.get(0), null);
});

test("names carry the brand once", () => {
  assert.equal(fullName("MG", "MG HS"), "MG HS");
  assert.equal(fullName("MG", "MGS5 EV"), "MGS5 EV");
  assert.equal(fullName("BYD", "Seal U"), "BYD Seal U");
});

const voc: Vocabulary = {
  categories: [{ id: 1, slug: "kompakt-suv", label_hu: "Kompakt SUV", sort_order: 1 }, { id: 2, slug: "nagy-suv", label_hu: "Nagy SUV", sort_order: 2 }] as Category[],
  drives: [{ id: 1, slug: "elektromos", label_hu: "Elektromos", short_code: "EV", sort_order: 1 }, { id: 2, slug: "benzin", label_hu: "Benzin", short_code: "B", sort_order: 2 }] as Drive[],
  brands: [{ id: "1", slug: "byd", name: "BYD" }, { id: "2", slug: "mg", name: "MG" }] as Brand[],
  bands,
  models: fleet,
};

test("address round trip, ad parameters survive", () => {
  const s = { ...none, drv: new Set(["Benzin", "Elektromos"]), cats: new Set(["Nagy SUV"]), brSel: new Set(["MG"]), needs: new Set(["sportos", "csomagter"] as const), priceRange: { min: 8, max: 12.5 }, dismissed: new Set([fleet[3].id, fleet[1].id]), prio: "ero" as const, view: "elo" as const };
  const url = encodeState(s, voc, "?utm_source=google&gclid=x1&hajtas=regi");
  assert.equal(url, "utm_source=google&gclid=x1&ar=8-12.5&hajtas=elektromos,benzin&tipus=nagy-suv&igeny=csomagter,sportos&marka=mg&fontos=ero&ki=byd/s2,byd/s4");
  const back = decodeState(`?${url}`, voc);
  assert.deepEqual(back.priceRange, s.priceRange);
  assert.deepEqual([...back.drv].sort(), ["Benzin", "Elektromos"]);
  assert.deepEqual([...back.needs].sort(), ["csomagter", "sportos"]);
  assert.deepEqual([...back.dismissed], [fleet[1].id, fleet[3].id]);
  assert.equal(back.prio, "ero");
  assert.equal(back.view, null);
  assert.equal(encodeState({ ...none, prio: null, view: "elo" }, voc, "?utm_source=google"), "utm_source=google");
});

test("nonsense in the address is ignored", () => {
  const back = decodeState("?ar=99-1&hajtas=gozos,benzin&igeny=repul&fontos=x&nezet=y&sav=zz&ki=byd/nincs,byd/s1,s2", voc);
  assert.equal(back.priceRange, null);
  assert.deepEqual([...back.drv], ["Benzin"]);
  assert.equal(back.needs.size, 0);
  assert.deepEqual([...back.dismissed], [fleet[0].id]);
  assert.equal(back.prio, null);
  assert.equal(back.view, null);
  assert.equal(hasState("?utm_source=a"), false);
  assert.equal(hasState("?nezet=lista"), true);
  assert.equal(hasState("?ki=byd/s1"), true);
});

test("an empty result still shows the cars that miss the least, with reasons", () => {
  const s: FinderState = { ...none, drv: new Set(["Elektromos"]), needs: new Set(["hetszemelyes", "parkolas"]), priceRange: { min: 1, max: 2 } };
  const facts = fleet.map(factsOf);
  assert.equal(fleet.filter((m, i) => matches(m, facts[i], s, bands)).length, 0);
  const c = closest(fleet, facts, s, bands);
  assert.ok(c.length > 0);
  const fewest = Math.min(...fleet.map((m, i) => failures(m, facts[i], s, bands).length));
  for (const x of c) {
    assert.equal(failures(fleet[x.index], facts[x.index], s, bands).length, fewest);
    assert.ok(x.reason.length > 3);
  }
  // everything thrown out: nothing to show, and no crash
  assert.deepEqual(closest(fleet, facts, { ...s, dismissed: new Set(fleet.map((m) => m.id)) }, bands), []);
});
