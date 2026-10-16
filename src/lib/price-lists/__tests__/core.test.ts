// Unit tests for the pure price-list helpers.
//   npx tsx --test src/lib/price-lists/__tests__/core.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeProposal,
  countHufAmounts,
  dealTextFor,
  hufToMFt,
  looksComplete,
  matchModel,
  modelKey,
  normalizeDate,
  dateFromText,
  parseHufAmount,
  priceHint,
  scorePriceLink,
  type MatchModel,
} from "../core";

test("parseHufAmount — Hungarian formats", () => {
  assert.equal(parseHufAmount("12 990 000 Ft"), 12_990_000);
  assert.equal(parseHufAmount("12.990.000,- Ft"), 12_990_000);
  assert.equal(parseHufAmount("12 990 000,00 Ft"), 12_990_000);
  assert.equal(parseHufAmount("12 990 000 Ft"), 12_990_000);
  assert.equal(parseHufAmount("12 990 000 Ft"), 12_990_000);
  assert.equal(parseHufAmount("12,990,000 HUF"), 12_990_000);
  assert.equal(parseHufAmount("bruttó listaár: 9 490 000 Ft"), 9_490_000);
  assert.equal(parseHufAmount("kedvezményes ár 8.590.000 Ft-tól"), 8_590_000);
  assert.equal(parseHufAmount("12,99 M Ft"), 12_990_000);
  assert.equal(parseHufAmount("12.99 millió Ft"), 12_990_000);
  assert.equal(parseHufAmount("11 990 eFt"), 11_990_000);
  assert.equal(parseHufAmount("11 990 ezer Ft"), 11_990_000);
  assert.equal(parseHufAmount("Ft 24 119 000"), 24_119_000);
  assert.equal(parseHufAmount(12_990_000), 12_990_000);
  assert.equal(parseHufAmount(12.99), 12_990_000);
  assert.equal(parseHufAmount("12,99"), 12_990_000);
  assert.equal(parseHufAmount(""), null);
  assert.equal(parseHufAmount("nincs ár"), null);
  assert.equal(parseHufAmount(null), null);
  assert.equal(parseHufAmount(45_000), null); // ambiguous
});

test("hufToMFt rounds half-up to 2 decimals", () => {
  assert.equal(hufToMFt(12_990_000), 12.99);
  assert.equal(hufToMFt(10_754_000), 10.75);
  assert.equal(hufToMFt(10_755_000), 10.76);
  assert.equal(hufToMFt(71_196_200), 71.2);
});

test("normalizeDate", () => {
  assert.equal(normalizeDate("2026.12.31."), "2026-12-31");
  assert.equal(normalizeDate("2026-10-01"), "2026-10-01");
  assert.equal(normalizeDate("31.12.2026"), "2026-12-31");
  assert.equal(normalizeDate("2026. december 31."), "2026-12-31");
  assert.equal(normalizeDate("visszavonásig"), null);
});

const BYD = "byd";
const MG = "mg";
const OMODA = "omoda";
const JAECOO = "jaecoo";
const DF = "dongfeng";
const LEAP = "leap";
const m = (id: string, name: string, brandId: string, brandName: string): MatchModel => ({ id, name, brandId, brandName });
const models: MatchModel[] = [
  m("atto2", "Atto 2", BYD, "BYD"),
  m("atto2dmi", "Atto 2 DM-i", BYD, "BYD"),
  m("atto3", "Atto 3", BYD, "BYD"),
  m("atto3evo", "Atto 3 EVO", BYD, "BYD"),
  m("dolphin", "Dolphin", BYD, "BYD"),
  m("surf", "Dolphin Surf", BYD, "BYD"),
  m("seal", "Seal", BYD, "BYD"),
  m("seal6", "Seal 6 DM-i", BYD, "BYD"),
  m("seal6t", "Seal 6 DM-i Touring", BYD, "BYD"),
  m("sealu", "Seal U", BYD, "BYD"),
  m("sealudmi", "Seal U DM-i", BYD, "BYD"),
  m("sealion7", "Sealion 7", BYD, "BYD"),
  m("mgzs", "MG ZS", MG, "MG"),
  m("mgzsh", "MG ZS Hybrid+", MG, "MG"),
  m("mg3", "MG3", MG, "MG"),
  m("mg3h", "MG3 Hybrid+", MG, "MG"),
  m("mghs", "MG HS", MG, "MG"),
  m("mghsphev", "MG HS PHEV", MG, "MG"),
  m("o5", "Omoda 5", OMODA, "Omoda"),
  m("oe5", "Omoda E5", OMODA, "Omoda"),
  m("j7", "Jaecoo 7", JAECOO, "Jaecoo"),
  m("j7p", "Jaecoo 7 SHS-P", JAECOO, "Jaecoo"),
  m("j5", "Jaecoo 5", JAECOO, "Jaecoo"),
  m("j5ev", "Jaecoo 5 ev", JAECOO, "Jaecoo"),
  m("t5", "Forthing T5 EVO", DF, "Dongfeng"),
  m("t5hev", "Forthing T5 EVO HEV", DF, "Dongfeng"),
  m("t5ev", "T5 EVO EV", DF, "Dongfeng"),
  m("c10", "C10", LEAP, "Leapmotor"),
  m("c10h", "C10 Hibrid-EV", LEAP, "Leapmotor"),
];

test("matchModel — BYD variants pick the most specific model", () => {
  const r = matchModel({ model_name: "BYD ATTO 2 DM-i", variant: "Boost" }, models, BYD);
  assert.equal(r.model?.id, "atto2dmi");
  assert.equal(r.confidence, "exact");
  assert.equal(matchModel({ model_name: "ATTO 2", variant: "Comfort 64 kWh" }, models, BYD).model?.id, "atto2");
  assert.equal(matchModel({ model_name: "BYD ATTO 2 DM-i Boost" }, models, BYD).model?.id, "atto2dmi");
  assert.equal(matchModel({ model_name: "Seal U", variant: "DM-i Design" }, models, BYD).model?.id, "sealudmi");
  assert.equal(matchModel({ model_name: "SEAL U", variant: "Comfort" }, models, BYD).model?.id, "sealu");
  assert.equal(matchModel({ model_name: "Seal 6 DM-i Touring", variant: "Boost" }, models, BYD).model?.id, "seal6t");
  assert.equal(matchModel({ model_name: "Dolphin Surf", variant: "Active" }, models, BYD).model?.id, "surf");
  assert.equal(matchModel({ model_name: "Új BYD Dolphin", variant: "Comfort" }, models, BYD).model?.id, "dolphin");
  assert.equal(matchModel({ model_name: "ATTO 3 Evo", variant: "Excellence" }, models, BYD).model?.id, "atto3evo");
});

test("matchModel — longer model names are new models (Dolphin G DM-i ≠ Dolphin)", () => {
  const r = matchModel({ model_name: "DOLPHIN G DM-i", variant: "Boost" }, models, BYD);
  assert.equal(r.model, null);
  assert.equal(r.confidence, "none");
  const h = matchModel({ model_name: "Dolphin G DM-i", variant: "Boost", db_model_hint: "Dolphin" }, models, BYD);
  assert.equal(h.model?.id, "dolphin");
  assert.equal(h.confidence, "fuzzy");
  // a trim word inside the model name is fine
  assert.equal(matchModel({ model_name: "Dolphin Comfort" }, models, BYD).confidence, "exact");
});

test("matchModel — token boundaries (Seal ≠ Sealion 8)", () => {
  const r = matchModel({ model_name: "Sealion 8", variant: "DM-i" }, models, BYD);
  assert.equal(r.model, null);
  assert.equal(r.confidence, "none");
  assert.equal(matchModel({ model_name: "Sealion 7", variant: "AWD" }, models, BYD).model?.id, "sealion7");
});

test("matchModel — MG Hybrid+ vs plain", () => {
  assert.equal(matchModel({ model_name: "MG ZS Hybrid+", variant: "Comfort" }, models, MG).model?.id, "mgzsh");
  assert.equal(matchModel({ model_name: "MG ZS", variant: "1.5 VTi-Tech Comfort" }, models, MG).model?.id, "mgzs");
  assert.equal(matchModel({ model_name: "ZS", variant: "Hybrid+ Luxury" }, models, MG).model?.id, "mgzsh");
  assert.equal(matchModel({ model_name: "MG3 HYBRID+", variant: "" }, models, MG).model?.id, "mg3h");
  assert.equal(matchModel({ model_name: "MG 3 Hybrid +", variant: "Luxury" }, models, MG).model?.id, "mg3h");
  assert.equal(matchModel({ model_name: "MG HS", variant: "PHEV Luxury" }, models, MG).model?.id, "mghsphev");
  // no "HS Hybrid+" in this list → a longer model name is a NEW model, not "MG HS"
  assert.equal(matchModel({ model_name: "MG HS Hibrid+" }, models, MG).model, null);
  assert.equal(matchModel({ model_name: "MG HS Hibrid+", db_model_hint: "MG HS" }, models, MG).confidence, "fuzzy");
});

test("matchModel — joint importer lists and brand-named models", () => {
  assert.equal(matchModel({ model_name: "JAECOO 7", variant: "SHS-P Exclusive" }, models, OMODA).model?.id, "j7p");
  assert.equal(matchModel({ model_name: "JAECOO 7", variant: "1.6 TGDI Select" }, models, OMODA).model?.id, "j7");
  assert.equal(matchModel({ model_name: "Jaecoo 5 EV" }, models, JAECOO).model?.id, "j5ev");
  assert.equal(matchModel({ model_name: "Jaecoo 5", variant: "1.6 T-GDI 147 LE" }, models, JAECOO).model?.id, "j5");
  assert.equal(matchModel({ model_name: "OMODA E5" }, models, OMODA).model?.id, "oe5");
  assert.equal(matchModel({ model_name: "Jaecoo 8", variant: "SHS-P" }, models, JAECOO).model, null);
});

test("matchModel — fuzzy suffix and AI hint", () => {
  const r = matchModel({ model_name: "T5 EVO HEV", variant: "Luxury" }, models, DF);
  assert.equal(r.model?.id, "t5hev");
  assert.equal(r.confidence, "fuzzy");
  const ev = matchModel({ model_name: "T5 EVO EV", variant: "" }, models, DF);
  assert.equal(ev.model?.id, "t5ev");
  assert.equal(ev.confidence, "exact");
  const reev = matchModel({ model_name: "C10", variant: "REEV Design", db_model_hint: "C10 Hibrid-EV" }, models, LEAP);
  assert.equal(reev.model?.id, "c10h");
  assert.equal(reev.confidence, "fuzzy");
  const plain = matchModel({ model_name: "C10", variant: "Design", db_model_hint: "C10" }, models, LEAP);
  assert.equal(plain.model?.id, "c10");
  assert.equal(plain.confidence, "exact");
});

test("modelKey groups unmatched names", () => {
  assert.equal(modelKey("BYD Sealion 8 DM-i", ["BYD"]), "sealion 8 dm i");
  assert.equal(modelKey("Új Sealion 8 DM-i", ["BYD"]), "sealion 8 dm i");
});

test("computeProposal — list prices drive min/max, promo → deal", () => {
  const p = computeProposal(
    [
      { list_price_huf: 12_990_000, promo_price_huf: 10_990_000, valid_until: "2026-12-31" },
      { list_price_huf: 14_490_000, promo_price_huf: null },
      { list_price_huf: 13_490_000, promo_price_huf: 11_990_000 },
      { list_price_huf: 99_000, promo_price_huf: null }, // option price slipped in → ignored
      { list_price_huf: 20_000_000, promo_price_huf: null, decision: "ignore" },
    ],
    { price_min_m_ft: 12.49, price_max_m_ft: 14.49, is_deal: false, deal_text: null },
  );
  assert.equal(p.min, 12.99);
  assert.equal(p.max, 14.49);
  assert.equal(p.minPct, 4);
  assert.equal(p.maxPct, 0);
  assert.equal(p.priceChanged, true);
  assert.equal(p.listCount, 3);
  assert.equal(p.promo?.minPromoMFt, 10.99);
  assert.equal(p.promo?.dealText, "Akciós ár: 10,99 M Ft-tól – 2026.12.31-ig");
  assert.equal(p.dealChanged, true);
  assert.equal(p.suspicious, false);
});

test("computeProposal — unchanged prices, doc-level validity, suspicious jump", () => {
  const same = computeProposal(
    [{ list_price_huf: 11_490_000, promo_price_huf: null }, { list_price_huf: 14_890_000, promo_price_huf: null }],
    { price_min_m_ft: 11.49, price_max_m_ft: 14.89, is_deal: false, deal_text: null },
  );
  assert.equal(same.priceChanged, false);
  assert.equal(same.promo, null);
  const promoOnly = computeProposal(
    [{ list_price_huf: null, promo_price_huf: 8_590_000 }],
    { price_min_m_ft: 9.19, price_max_m_ft: 10.99, is_deal: false, deal_text: null },
    "2026-11-30",
  );
  assert.equal(promoOnly.min, null);
  assert.equal(promoOnly.priceChanged, false);
  assert.equal(promoOnly.promo?.dealText, "Akciós ár: 8,59 M Ft-tól – 2026.11.30-ig");
  const jump = computeProposal(
    [{ list_price_huf: 25_000_000, promo_price_huf: null }],
    { price_min_m_ft: 12, price_max_m_ft: 13, is_deal: false, deal_text: null },
  );
  assert.equal(jump.suspicious, true);
  const expired = computeProposal(
    [{ list_price_huf: 12_990_000, promo_price_huf: 10_990_000, valid_until: "2026-09-30" }],
    { price_min_m_ft: 12.99, price_max_m_ft: 12.99, is_deal: false, deal_text: null },
    null,
    "2026-10-16",
  );
  assert.equal(expired.promo?.expired, true);
  assert.equal(expired.dealChanged, false);
});

test("dealTextFor / priceHint", () => {
  assert.equal(dealTextFor(10.99, null), "Akciós ár: 10,99 M Ft-tól");
  assert.equal(priceHint([11_990_000, 13_490_000]), "11,99–13,49 M Ft");
  assert.equal(priceHint([11_990_000]), "11,99 M Ft");
  assert.equal(priceHint([]), null);
});

test("looksComplete", () => {
  assert.equal(looksComplete(true, 5, 14), true);
  assert.equal(looksComplete(false, 9, 14), true);
  assert.equal(looksComplete(false, 2, 14), false);
  assert.equal(looksComplete(true, 0, 14), false);
});

test("scorePriceLink ranks real price lists first", () => {
  const now = new Date("2026-10-16");
  const a = scorePriceLink({ url: "https://x.hu/files/Arlista-Tiggo-7-2026-10.pdf", text: "Árlista", isPdf: true }, { now });
  const b = scorePriceLink({ url: "https://x.hu/files/Tiggo-7-katalogus.pdf", text: "Katalógus", isPdf: true }, { now });
  const c = scorePriceLink({ url: "https://x.hu/files/DF6_HUN-Q2-2023-V2.pdf", text: "Letöltés", isPdf: true }, { now });
  const d = scorePriceLink({ url: "https://x.hu/adatkezelesi-tajekoztato.pdf", text: "Adatkezelési tájékoztató", isPdf: true }, { now });
  assert.ok(a.score > c.score && c.score > b.score && b.score >= d.score, JSON.stringify({ a, b, c, d }));
});

test("countHufAmounts", () => {
  assert.equal(countHufAmounts("Kezdőár: 24 119 000 Ft · 12.990.000,- Ft · 12,99 M Ft · 5 év"), 3);
});

test("dateFromText", () => {
  assert.equal(dateFromText("MGZS-HEV_MY26_arlista_202610_web_2026-10-15-074712_qqoi.pdf"), "2026-10-15");
  assert.equal(dateFromText("JANUARY%20SEAL%20%C3%A1rlista%2006012026.pdf"), "2026-01-06");
  assert.equal(dateFromText("February SEAL árlista 02172026.pdf"), "2026-02-17");
  assert.equal(dateFromText("March Dolphin árlista 3312026.pdf"), "2026-03-31");
  assert.equal(dateFromText("MGZS-ICE_MY26_arlista_202610_web.pdf"), "2026-10-01");
  assert.equal(dateFromText("Arlista-MAGE-04-2026.pdf"), "2026-04-01");
  assert.equal(dateFromText("Arlista-Shine-02-26.pdf"), "2026-02-01");
  assert.equal(dateFromText("tiggo-8-benzin-arlista.pdf"), null);
});
