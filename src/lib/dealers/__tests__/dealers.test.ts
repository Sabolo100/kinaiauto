// Unit tests of the pure dealer-updater modules.
//   cd site && npx tsx --test src/lib/dealers/__tests__/*.test.ts
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as XLSX from "xlsx";
import { addressKey, addressesMatch, expandStreetTerms, parseHuAddress, splitHouseNumber, streetTokens, streetsEquivalent } from "../address";
import { dealerContacts, extractEmails, extractPhones, normalizePhone, normalizeWebsite, splitEmailField, splitPhoneField } from "../contacts";
import { buildExportTable, exportXlsx, type ExportDealer } from "../export";
import { diffDealer, matchAll, matchDealer, nameKey } from "../matching";
import { dedupeRecords, groundedIn, statedCount, toParsedDealer } from "../records";
import { htmlToText, similarity } from "../text";
import type { DealerRow, ParsedDealer } from "../types";
import { inHungary, validateAll, validateDealer } from "../validation";

// ─── Fixtures ────────────────────────────────────────────────────────────────
function dealer(p: Partial<DealerRow>): DealerRow {
  return {
    id: p.id ?? Math.random().toString(36).slice(2), brand_id: "b1", name: "X", city: "Budapest", zip_code: "1037",
    street: "Bécsi út 254.", lat: 47.56, lng: 19.02, email: "info@x.hu", phone: "+36 1 234 5678", extra_emails: [], extra_phones: [],
    website: "https://x.hu", notes: null, is_active: true, source_url: null, data_quality: null, data_source: "excel",
    last_checked_at: null, archived_at: null, missing_from_source: false, verification_status: null, validation_issues: [],
    manual_override: {}, geocoded_at: null, geo_provider: null, ...p,
  };
}
function parsed(p: Partial<ParsedDealer> & { address?: string }): ParsedDealer {
  const a = parseHuAddress(p.address ?? "1037 Budapest, Bécsi út 254.");
  return { name: "X", zip: a.zip, city: a.city, street: a.street, fullAddress: a.full, emails: [], phones: [], website: null, sourceUrl: "https://src", ...p };
}

// ─── Phones ──────────────────────────────────────────────────────────────────
describe("phone normalizer", () => {
  it("formats Budapest, mobile and rural numbers", () => {
    assert.equal(normalizePhone("06 1 415 0206"), "+36 1 415 0206");
    assert.equal(normalizePhone("+36-85/550-930"), "+36 85 550 930");
    assert.equal(normalizePhone("+36203582710"), "+36 20 358 2710");
    assert.equal(normalizePhone("06 37-300-400"), "+36 37 300 400");
    assert.equal(normalizePhone("0623455455"), "+36 23 455 455");
    assert.equal(normalizePhone("36 410 901", { assumeNational: true }), "+36 36 410 901");
  });
  it("rejects junk / truncated values", () => {
    assert.equal(normalizePhone("06-30 16"), null);
    assert.equal(normalizePhone("+36 46 560 60"), null); // one digit missing
    assert.equal(normalizePhone("nyitva 06.00-18.00"), null);
    assert.deepEqual(extractPhones("function(){var a=0612;return 06}"), []);
    assert.deepEqual(extractPhones('<a href="tel:">06</a> 2026.06.30'), []);
  });
  it("splits several numbers in one field (no trailing '/')", () => {
    assert.deepEqual(splitPhoneField("+36 74 566 228 / +36 74 566 225").valid, ["+36 74 566 228", "+36 74 566 225"]);
    assert.deepEqual(splitPhoneField("06 46 525 525 / 06 46 626 626").valid, ["+36 46 525 525", "+36 46 626 626"]);
    assert.deepEqual(splitPhoneField("+36 70 450 1104 /").valid, ["+36 70 450 1104"]);
    assert.deepEqual(splitPhoneField("06-30 16").rejected, ["06-30 16"]);
  });
  it("extracts labelled numbers from free text", () => {
    assert.deepEqual(extractPhones("Központi: +36-85/550-930, Értékesítés: +36-30/580-9121, Szerviz: +36-30/694-1934"), [
      "+36 85 550 930", "+36 30 580 9121", "+36 30 694 1934",
    ]);
  });
});

// ─── E-mails / websites ──────────────────────────────────────────────────────
describe("e-mail normalizer", () => {
  it("repairs spaces around @ and obfuscation", () => {
    assert.deepEqual(extractEmails("sales @fitohormautohaz.hu"), ["sales@fitohormautohaz.hu"]);
    assert.deepEqual(extractEmails("mg.officekaposvar@ schneiderautohaz.hu"), ["mg.officekaposvar@schneiderautohaz.hu"]);
    assert.deepEqual(extractEmails("info[kukac]maxabo.hu"), ["info@maxabo.hu"]);
    assert.deepEqual(extractEmails("mailto:Info@Maxabo.HU"), ["info@maxabo.hu"]);
  });
  it("filters HTML/JS junk", () => {
    assert.deepEqual(extractEmails("logo@2x.png bg@3x.webp 0123456789abcdef0123456789abcdef@sentry.io x@example.com"), []);
    assert.deepEqual(splitEmailField("www.dongfengmiskolc.hu"), { valid: [], rejected: ["www.dongfengmiskolc.hu"] });
  });
  it("normalizes websites", () => {
    assert.equal(normalizeWebsite("www.dongfengmiskolc.hu"), "https://www.dongfengmiskolc.hu/");
    assert.equal(normalizeWebsite("javascript:void(0)"), null);
  });
  it("collects primary + extra contacts, deduplicated", () => {
    const c = dealerContacts({ email: "a@x.hu", extra_emails: ["A@x.hu", "b@x.hu"], phone: "+36 74 566 228 /", extra_phones: ["06 74 566 228", "06-30 16"] });
    assert.deepEqual(c.emails, ["a@x.hu", "b@x.hu"]);
    assert.deepEqual(c.phones, ["+36 74 566 228"]);
    assert.deepEqual(c.rejected, ["06-30 16"]);
  });
});

// ─── Addresses ───────────────────────────────────────────────────────────────
describe("address normalizer", () => {
  it("expands abbreviations", () => {
    assert.equal(expandStreetTerms("Szőlőkert u. 8."), "Szőlőkert utca 8.");
    assert.equal(expandStreetTerms("Szent László krt 20."), "Szent László körút 20.");
    assert.equal(expandStreetTerms("Kálvária sgt. 83-85."), "Kálvária sugárút 83-85.");
    assert.equal(expandStreetTerms("Nagysándor J. út 29."), "Nagysándor József út 29.");
    assert.equal(expandStreetTerms("GYŐRI ÚT 37."), "Győri út 37.");
  });
  it("splits zip / city / street in the common layouts", () => {
    const cases: [string, string, string, string][] = [
      ["1037 Budapest, Bécsi út 254.", "1037", "Budapest", "Bécsi út 254."],
      ["Csaba vezér út 70., 3508 Miskolc", "3508", "Miskolc", "Csaba vezér út 70."],
      ["5600 Békéscsaba Almáskerti Ipari Park 2.", "5600", "Békéscsaba", "Almáskerti Ipari Park 2."],
      ["H-1037 Budapest III. ker., Bécsi út 250-254.", "1037", "Budapest", "Bécsi út 250-254."],
      ["Erkel Ferenc utca 1925.hrsz, 7570 Barcs", "7570", "Barcs", "Erkel Ferenc utca 1925 hrsz."],
      ["2800, Tatabánya, Győri u. 37.", "2800", "Tatabánya", "Győri utca 37."],
      ["Orosi út 20, 4400, Nyíregyháza, Szabolcs-Szatmár-Bereg County, Hungary", "4400", "Nyíregyháza", "Orosi út 20."],
      ["Budapest, Hungária krt. 95, 1143", "1143", "Budapest", "Hungária körút 95."],
      ["1095 Budapest (IX.ker), Soroksári út 160.", "1095", "Budapest", "Soroksári út 160."],
      ["8000 Székesfehérvár, Levendula utca 1., M59 Üzleti Park, budova S, 6–7", "8000", "Székesfehérvár", "Levendula utca 1."],
    ];
    for (const [raw, zip, city, street] of cases) {
      const a = parseHuAddress(raw);
      assert.deepEqual([a.zip, a.city, a.street], [zip, city, street], raw);
    }
  });
  it("removes stray combining marks", () => {
    assert.equal(parseHuAddress("Ba\u0301\u0301rdos L. u. 1., 2800 Tatabánya").street, "Bárdos L. utca 1.");
  });
  it("splits house numbers", () => {
    assert.deepEqual(splitHouseNumber("Kistályai út 14/a"), { streetName: "Kistályai út", houseNumber: "14/a" });
    assert.deepEqual(splitHouseNumber("Vizsla utca 1-3."), { streetName: "Vizsla utca", houseNumber: "1-3." });
    assert.deepEqual(splitHouseNumber("Felsőnyomás 256/2"), { streetName: "Felsőnyomás", houseNumber: "256/2" });
  });
  it("compares addresses tolerantly", () => {
    assert.ok(addressesMatch(addressKey("1037", "Budapest", "Bécsi út 254."), addressKey("1037", "Budapest", "Bécsi út 250-254.")));
    assert.ok(addressesMatch(addressKey("6000", "Kecskemét", "Szent László krt 20."), addressKey("6000", "Kecskemét", "Szent László körút 20.")));
    assert.ok(addressesMatch(addressKey("3058", "Miskolc", "Csabavezér út 70."), addressKey("3058", "Miskolc", "Csaba vezér út 70.")));
    assert.ok(addressesMatch(addressKey("7630", "Pécs", "Zsolnay Vilmos u. 109."), addressKey("7630", "Pécs", "Zsolnay V. utca 109.")));
    assert.ok(!addressesMatch(addressKey("1037", "Budapest", "Bécsi út 254."), addressKey("1037", "Budapest", "Bécsi út 12.")));
    assert.ok(!addressesMatch(addressKey("1037", "Budapest", "Bécsi út 254."), addressKey("1038", "Budapest", "Bécsi út 254.")));
    assert.ok(streetsEquivalent(streetTokens("Báthory utca"), streetTokens("Báthori István utca")));
    assert.ok(!streetsEquivalent(streetTokens("Váci út"), streetTokens("Hadak útja")));
  });
});

// ─── Matching ────────────────────────────────────────────────────────────────
describe("matching", () => {
  const brands = ["Omoda", "Jaecoo"];
  const db = [
    dealer({ id: "duna", name: "O&J Duna IX", zip_code: "1095", city: "Budapest", street: "Soroksári út 160." }),
    dealer({ id: "deb", name: "O&J Debrecen", zip_code: "4030", city: "Debrecen", street: "Mikepércsi út 23-33." }),
    dealer({ id: "hov", name: "O&J Hovány Szeged", zip_code: "6726", city: "Szeged", street: "Algyői út 40." }),
    dealer({ id: "ger", name: "MG Géringer", zip_code: "2900", city: "Komárom", street: "Kossuth tér 9." }),
  ];
  it("1. brand + normalized address", () => {
    const m = matchDealer(parsed({ name: "O&J AUTOSZALON DUNA - Budapest (IX.ker)", address: "Soroksári út 160., 1095 Budapest" }), db, brands);
    assert.equal(m?.dealer.id, "duna");
    assert.equal(m?.rule, "address");
  });
  it("2. brand + normalized name + city (moved dealer)", () => {
    const m = matchDealer(parsed({ name: "O&J Debrecen", address: "Külső Böszörményi út 4., 4032 Debrecen" }), db, brands);
    assert.equal(m?.dealer.id, "deb");
    assert.equal(m?.rule, "name_city");
    const m2 = matchDealer(parsed({ name: "O&J HOVÁNY - Szeged", address: "Algyői út 40., 6728 Szeged" }), db, brands);
    assert.equal(m2?.dealer.id, "hov"); // zip differs (6726 vs 6728) → name + city
  });
  it("3. fuzzy name + zip", () => {
    const m = matchDealer(parsed({ name: "MG Géringer Autó-Motor", address: "2900 Komárom, Báthori István u. 1" }), db, ["MG"]);
    assert.equal(m?.dealer.id, "ger");
    assert.equal(m?.rule, "fuzzy_name_zip");
  });
  it("4. no match → null (new candidate)", () => {
    assert.equal(matchDealer(parsed({ name: "O&J CSÁSZÁR - Tatabánya", address: "Bárdos L. u. 1., 2800 Tatabánya" }), db, brands), null);
  });
  it("address matches are claimed before name matches", () => {
    const two = [
      dealer({ id: "xi", name: "BYD Budapest XI / Schiller Autó", zip_code: "1119", street: "Hadak útja 1." }),
    ];
    const recs = [
      parsed({ name: "BYD Budapest Schiller Autó", address: "1044 Budapest, Váci út 119" }),
      parsed({ name: "BYD Budapest XI Schiller Autó", address: "1119 Budapest, Hadak útja 1" }),
    ];
    const res = matchAll(recs, two, ["BYD"]);
    assert.equal(res[0], null);
    assert.equal(res[1]?.dealer.id, "xi");
  });
  it("name key drops brand, legal form and generic words", () => {
    assert.equal(nameKey("O&J HOVÁNY - Szeged", brands), nameKey("O&J Hovány Szeged", brands));
    assert.equal(nameKey("Barta Autó Holding Kft."), "bartaholding");
  });
  it("diff only adds contacts and ignores formatting differences", () => {
    const d = dealer({ phone: "+36 1 415 02 06", extra_phones: [], email: "a@x.hu", website: "https://www.x.hu/" });
    const diff = diffDealer(d, parsed({ phones: ["+36 1 415 0206", "+36 30 111 2222"], emails: ["a@x.hu"], website: "https://x.hu/kapcsolat" }));
    assert.deepEqual(Object.keys(diff), ["phones"]);
    assert.deepEqual((diff.phones.new as string[]).length, 2);
  });
  it("diff reports a changed street but not an abbreviation", () => {
    const d = dealer({ zip_code: "7630", city: "Pécs", street: "Zsolnay Vilmos u. 109." });
    assert.deepEqual(diffDealer(d, parsed({ address: "7630 Pécs, Zsolnay V. u. 109." })), {});
    assert.ok("street" in diffDealer(d, parsed({ address: "7630 Pécs, Siklósi út 11." })));
  });
});

// ─── Validation ──────────────────────────────────────────────────────────────
describe("validation", () => {
  it("GPS bounds of Hungary", () => {
    assert.ok(inHungary(47.5, 19.04));
    assert.ok(inHungary(45.6, 16.0) && inHungary(48.8, 22.95));
    assert.ok(!inHungary(45.59, 19) && !inHungary(48.81, 19) && !inHungary(47, 15.99) && !inHungary(47, 22.96));
    assert.ok(!inHungary(1, 1));
  });
  it("errors for required fields / zip / GPS outside HU", () => {
    const issues = validateDealer(dealer({ zip_code: "123", street: "", lat: 1, lng: 1 }));
    const errs = issues.filter((i) => i.severity === "error").map((i) => i.field).sort();
    assert.deepEqual(errs, ["gps", "street", "zip_code"]);
  });
  it("missing contacts are warnings, not errors", () => {
    const issues = validateDealer(dealer({ email: null, phone: null, website: null, lat: null, lng: null }));
    assert.ok(issues.length >= 4 && issues.every((i) => i.severity === "warning"));
  });
  it("junk e-mail / phone → warning", () => {
    const issues = validateDealer(dealer({ email: "www.dongfengmiskolc.hu", phone: "06-30 16" }));
    assert.ok(issues.some((i) => i.field === "email"));
    assert.ok(issues.some((i) => i.field === "phone"));
  });
  it("duplicate address within a brand → warning (active only)", () => {
    const rows = [
      dealer({ id: "a" }), dealer({ id: "b", street: "Bécsi út 250-254." }), dealer({ id: "c", is_active: false }),
      dealer({ id: "d", brand_id: "b2" }),
    ];
    const v = validateAll(rows);
    assert.equal(v.get("a")!.status, "warning");
    assert.ok(v.get("b")!.issues.some((i) => i.field === "duplicate"));
    assert.ok(!v.get("c")!.issues.some((i) => i.field === "duplicate"));
    assert.ok(!v.get("d")!.issues.some((i) => i.field === "duplicate"));
  });
});

// ─── Records / parser helpers ────────────────────────────────────────────────
describe("records", () => {
  it("normalizes raw LLM / API items", () => {
    const r = toParsedDealer({ name: "BYD_Győr_AutoWallis", address: "Vasvári Pál utca 1/A, 9024, Győr, Győr-Moson-Sopron County, Hungary", phones: "+36-20-340-5842 / +36-20-299-9482", emails: ["x"] }, "u")!;
    assert.equal(r.name, "BYD Győr AutoWallis");
    assert.deepEqual([r.zip, r.city, r.street], ["9024", "Győr", "Vasvári Pál utca 1/A"]);
    assert.deepEqual(r.phones, ["+36 20 340 5842", "+36 20 299 9482"]);
    assert.deepEqual(r.emails, []);
  });
  it("repairs messy LLM fields (district as city, full address in street, extra segments)", () => {
    const a = toParsedDealer({ name: "Debrecen Auto", city: "Debreceni Járás", zip: "4030", street: "Debrecen, Mikepércsi út 38.", address: "4030 Debreceni Járás, Debrecen, Mikepércsi út 38." }, "u")!;
    assert.deepEqual([a.zip, a.city, a.street], ["4030", "Debrecen", "Mikepércsi út 38."]);
    const b = toParsedDealer({ name: "Geely-Schiller", city: "Budapest IV.", street: "1044 Budapest, Váci str. 119/C, Hungary" }, "u")!;
    assert.deepEqual([b.zip, b.city, b.street], ["1044", "Budapest", "Váci utca 119/C"]);
    const c = toParsedDealer({ name: "Z-Enter", zip: "8000", city: "Székesfehérvár", street: "Levendula utca 1., M59 Üzleti Park, budova S, 6–7" }, "u")!;
    assert.equal(c.street, "Levendula utca 1.");
    const d = toParsedDealer({ name: "MG Császár", zip: "8200", city: "Veszprém", street: "Veszprém, Mártírok útja 7." }, "u")!;
    assert.equal(d.street, "Mártírok útja 7.");
    assert.equal(toParsedDealer({ name: "Voyah Budapest", address: "Hamarosan" }, "u"), null);
  });
  it("keeps two addresses of the same company apart when deduplicating", () => {
    const a = parsed({ name: "CarNet Auto-Fort Kft.", address: "1215 Budapest, Védgát u. 45" });
    const b = parsed({ name: "CarNet Auto-Fort Kft.", address: "1097 Budapest, Könyves Kálmán krt. 3" });
    assert.equal(dedupeRecords([a, b, { ...a, phones: ["+36 1 111 2222"] }]).length, 2);
  });
  it("hallucination guard and stated counts", () => {
    const r = parsed({ address: "6000 Kecskemét, Szent László körút 20." });
    assert.ok(groundedIn(r, "… 6000 Kecskemét …"));
    assert.ok(!groundedIn(parsed({ address: "9999 Sehol, Kitalált utca 1." }), "semmi"));
    assert.equal(statedCount("Jelenleg 14 Chery márkakereskedés érhető el Magyarországon"), 14);
    assert.equal(statedCount("24 találat"), 24);
    assert.equal(statedCount("Nincs szám"), null);
  });
  it("htmlToText keeps mailto/tel targets and JSON-LD", () => {
    const t = htmlToText('<div><a href="mailto:info@x.hu"><svg></svg></a><script type="application/ld+json">{"@type":"AutoDealer"}</script><script>var x=1</script></div>');
    assert.match(t, /info@x\.hu/);
    assert.match(t, /AutoDealer/);
    assert.doesNotMatch(t, /var x/);
  });
  it("similarity is symmetric and bounded", () => {
    assert.equal(similarity("abc", "abc"), 1);
    assert.equal(similarity("Hovány", "hovany"), 1);
    assert.ok(similarity("schiller", "petranyi") < 0.3);
  });
});

// ─── Export ──────────────────────────────────────────────────────────────────
describe("export", () => {
  const ex = (p: Partial<ExportDealer>): ExportDealer => ({
    brand_name: "MG", name: "D", zip_code: "1037", city: "Budapest", street: "Bécsi út 254.", email: null, phone: null,
    extra_emails: [], extra_phones: [], website: null, lat: 47.5, lng: 19, source_url: null, verification_status: "ok",
    data_source: "excel", notes: null, last_checked_at: null, is_active: true, archived_at: null, ...p,
  });
  it("creates dynamic E-mail n / Tel. n columns and drops junk", () => {
    const t = buildExportTable([
      ex({ email: "a@x.hu", extra_emails: ["b@x.hu", "c@x.hu"], phone: "06 46 525 525 / 06 46 626 626", extra_phones: ["06-30 16"] }),
      ex({ email: "www.x.hu", phone: "+36 1 234 5678" }),
    ]);
    assert.deepEqual(t.columns.filter((c) => /^(E-mail|Tel\.) \d/.test(c)), ["E-mail 1", "E-mail 2", "E-mail 3", "Tel. 1", "Tel. 2"]);
    const tel1 = t.columns.indexOf("Tel. 1");
    assert.deepEqual(t.rows[0].slice(tel1, tel1 + 2), ["+36 46 525 525", "+36 46 626 626"]);
    assert.equal(t.rows[1][t.columns.indexOf("E-mail 1")], "");
    assert.equal(t.rows[0][t.columns.indexOf("Házszám")], "254.");
    assert.ok(t.columns.includes("Archiválva"));
  });
  it("writes a readable xlsx", () => {
    const buf = exportXlsx([ex({ archived_at: "2026-10-16T10:00:00Z", is_active: false })]);
    const wb = XLSX.read(buf);
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets["Kereskedések"]);
    assert.equal(rows[0]["Archiválva"], "2026-10-16");
    assert.equal(rows[0]["Aktív"], "nem");
  });
});
