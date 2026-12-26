// Built-in dealer source registry ("Alap források betöltése"). DATA, not code:
// extend it when a brand changes its site or a new brand arrives. A new brand
// only needs { brand, url, parser: "llm" } — the generic LLM parser reads any
// static dealer-list page; use "browser" for JS-rendered lists and "json_api"
// when the locator's public JSON endpoint (or embedded JSON) is known.
//
// Researched 2026-10-16 (official Hungarian importer / brand sites).
// Inactive rows = entries of the old local tool (config/source_registry.json)
// that are superseded; kept so the history stays visible in the registry.
import type { ParserKind, SourceConfig } from "./types";

export type SeedSource = {
  brand: string; // brands.slug or brands.name
  url: string;
  parser: ParserKind;
  label?: string;
  config?: SourceConfig;
  expected_count?: number | null;
  is_active?: boolean;
};

const OJ_URL = "https://www.omodajaecoo.hu/markakereskedesek/";
const DONGFENG_URL = "https://dongfengmotor.hu/kereskedok-es-szerviz/";

export const SEED_SOURCES: SeedSource[] = [
  // ── BYD: public JSON behind https://www.byd.com/hu/find-store (getStoreApiUrl in the page config)
  {
    brand: "byd",
    url: "https://www.byd.com/hu/find-store",
    parser: "json_api",
    label: "BYD hivatalos kereskedőkereső (JSON API)",
    config: {
      api_url: "https://eu-site-api.byd.com/byd-api/eu/dealer/getFindDealer?type=sales&country=HU",
      method: "GET",
      fields: { name: "organizationName", address: "address", zip: "zipCode", lat: "lat", lng: "lng", phone: "phoneNumber", email: "mail", website: "website" },
      filter: { field: "country", equals: "HU" },
    },
  },
  // ── Chery: official importer site cherymotors.hu (Grand Automotive), dealer list from its API
  {
    brand: "chery",
    url: "https://cherymotors.hu/",
    parser: "json_api",
    label: "Chery Magyarország – kereskedések (api.cherymotors.hu)",
    config: {
      api_url: "https://api.cherymotors.hu/1.0.0/dealerships",
      items_path: "data",
      fields: { name: "name", address: "address", email: "email", phone: "phone", website: "website", lat: "lat", lng: "lng" },
    },
  },
  // ── Omoda & Jaecoo: shared network, separate brand rows; JS-rendered (Carussel/Wicket)
  { brand: "omoda", url: OJ_URL, parser: "browser", label: "OMODA JAECOO márkakereskedések (renderelt)", config: { wait_ms: 20000 } },
  { brand: "jaecoo", url: OJ_URL, parser: "browser", label: "OMODA JAECOO márkakereskedések (renderelt)", config: { wait_ms: 20000 } },
  // ── MG: the map page loads its stores from a public JSON API (since 2026-12; was a Vue prop before)
  {
    brand: "mg",
    url: "https://www.mgmotor.hu/map",
    parser: "json_api",
    label: "MG Motor térkép (JSON API)",
    config: {
      api_url: "https://www.mgmotor.hu/api/dealer-map-stores?locale=hu-HU&north=49.5&south=44.5&east=26&west=10&filter=all",
      items_path: "stores",
      fields: { name: "name", street: "street", zip: "zipCode", city: "city", phone: "phone", email: "email", lat: "latitude", lng: "longitude", website: "mapSearchLinkBuilder.url" },
      filter: { field: "storeType", equals: "regular" }, // ["service"] alone = service-only point
    },
  },
  // ── Maxus / Dongfeng: static lists
  { brand: "maxus", url: "https://maxus.hu/markakereskedesek/", parser: "llm", label: "Maxus márkakereskedések" },
  { brand: "dongfeng", url: DONGFENG_URL, parser: "llm", label: "Dongfeng kereskedők és szervizek" },
  // ── Voyah: no list on voyah.hu; the Dongfeng importer page lists the Voyah points too.
  //    The LLM alone mixes in all Dongfeng dealers → only the text around Voyah contacts is sent.
  {
    brand: "voyah",
    url: DONGFENG_URL,
    parser: "llm",
    label: "Dongfeng/Voyah kereskedők (Voyah-helyszínek)",
    config: {
      text_filter: "voyah\\.hu|voyahbudapest|dongfeng-voyah",
      text_window: 4,
      partial_list: true, // not a complete Voyah list → no archiving suggestions from it
      hint: "Csak azokat a helyszíneket add vissza, amelyek a nevük, e-mail-címük vagy weboldaluk alapján VOYAH autókat (is) értékesítenek.",
    },
  },
  { brand: "voyah", url: "https://voyah.hu/kapcsolat/", parser: "llm", label: "Voyah kapcsolat", config: { partial_list: true } },
  // ── AutoWallis brands (NIO, Firefly): Carussel sites, JS-rendered
  { brand: "nio", url: "https://www.nio-auto.hu/mi-vagyunk-a-nio/markakereskedok/", parser: "browser", label: "NIO márkakereskedők (renderelt)" },
  { brand: "firefly", url: "https://www.firefly-auto.hu/markakereskedok/", parser: "browser", label: "Firefly márkakereskedők (renderelt)" },
  // ── XPENG: global store list (static, schema.org); only the Hungarian part goes to the LLM
  {
    brand: "xpeng",
    url: "https://www.xpeng.com/find-us",
    parser: "llm",
    label: "XPENG find-us (globális lista, magyar szűrés)",
    config: { text_filter: "Budapest|Magyarország|Hungary|\\+36|, [1-9]\\d{3}$", text_window: 6, hint: "Csak a magyarországi helyszíneket add vissza." },
  },
  // ── Leapmotor: leapmotor.hu is parked; the official HU site (leapmotor.net/hu, F Automobil Import)
  //    renders the dealer list on its home page (the /hu/dealer locator needs a search first)
  { brand: "leapmotor", url: "https://www.leapmotor.net/hu", parser: "browser", label: "Leapmotor HU – kereskedőlista a főoldalon (renderelt)", config: { wait_ms: 20000 } },
  // ── Geely: locator calls an HMAC-signed API → render the page instead
  { brand: "geely", url: "https://www.geely.hu/geely-dealer-locator", parser: "browser", label: "Geely kereskedőkereső (renderelt)", config: { wait_ms: 25000 } },
  // ── BAIC: Gablini group site
  { brand: "baic", url: "https://baicgablini.hu/kapcsolat/", parser: "llm", label: "BAIC Gablini kapcsolat" },

  // ── Superseded entries of the old local tool (inactive, for reference) ──
  { brand: "chery", url: "https://www.mychery.hu/", parser: "marker", label: "mychery.hu (Tóth Autó oldala, régi „14 kereskedés” jelzés)", is_active: false, config: { disabled_reason: "Kiváltva: cherymotors.hu API (teljes országos lista)." } },
  { brand: "chery", url: "https://cherykecskemet.hu/kapcsolat/", parser: "single", is_active: false, config: { name: "Chery Kecskemét / Linartech Autócentrum", address_hint: "6000 Kecskemét, Külső-Szegedi út 53.", phone_hint: "+36 20 335 3433", email_hint: "ertekesites@linartechautocentrum.hu", disabled_reason: "Kiváltva: cherymotors.hu API." } },
  { brand: "chery", url: "https://cherytatabanya.hu/kapcsolat/", parser: "single", is_active: false, config: { name: "Chery Tatabánya", address_hint: "2800 Tatabánya, Győri út 37.", email_hint: "info@cherytatabanya.hu", disabled_reason: "Kiváltva: cherymotors.hu API." } },
  { brand: "chery", url: "https://www.cheryfehervar.hu/", parser: "single", is_active: false, config: { name: "Chery Székesfehérvár / Autócentrum Szabó", address_hint: "8000 Székesfehérvár, Szent Flórián körút 7.", disabled_reason: "Kiváltva: cherymotors.hu API." } },
  { brand: "chery", url: "https://cherymaxabo.hu/kapcsolat/hu/", parser: "single", is_active: false, config: { name: "Chery Maxabo", address_hint: "1037 Budapest, Bécsi út 254.", phone_hint: "+36 20 250 7373", email_hint: "info@maxabo.hu", disabled_reason: "Kiváltva: cherymotors.hu API." } },
  { brand: "chery", url: "https://cherycentrum.hu/", parser: "single", is_active: false, config: { name: "Chery Centrum", address_hint: "1112 Budapest, Vizsla utca 6.", email_hint: "info@cherycentrum.hu", disabled_reason: "Kiváltva: cherymotors.hu API." } },
  { brand: "chery", url: "https://www.cherysteba.hu/", parser: "single", is_active: false, config: { name: "Chery Ste-Ba Kft.", address_hint: "7630 Pécs, Zsolnay Vilmos u. 109.", disabled_reason: "Kiváltva: cherymotors.hu API." } },
];
