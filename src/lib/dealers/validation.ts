// Dealer validation rules (pure). DB write-back lives in validation-service.ts.
//   error   : missing brand / name / zip / city / street, zip not 4 digits, GPS outside Hungary
//   warning : missing or junk e-mail / phone / website, missing GPS, duplicate address within a brand
import { addressKey, addressesMatch, type AddressKey } from "./address";
import { dealerContacts, normalizeWebsite } from "./contacts";
import { normalizeSpace } from "./text";
import type { DealerRow, ValidationIssue } from "./types";

export const HU_BOUNDS = { latMin: 45.6, latMax: 48.8, lngMin: 16.0, lngMax: 22.95 };

export function inHungary(lat: number | null | undefined, lng: number | null | undefined): boolean {
  if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  return lat >= HU_BOUNDS.latMin && lat <= HU_BOUNDS.latMax && lng >= HU_BOUNDS.lngMin && lng <= HU_BOUNDS.lngMax;
}

type ValidatableDealer = Pick<
  DealerRow,
  "brand_id" | "name" | "zip_code" | "city" | "street" | "lat" | "lng" | "email" | "phone" | "extra_emails" | "extra_phones" | "website"
>;

export function validateDealer(d: ValidatableDealer): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const err = (field: string, message: string) => issues.push({ severity: "error", field, message });
  const warn = (field: string, message: string) => issues.push({ severity: "warning", field, message });

  if (!d.brand_id) err("brand", "Hiányzó kötelező mező: Márka.");
  if (!normalizeSpace(d.name)) err("name", "Hiányzó kötelező mező: Kereskedés neve.");
  const zip = normalizeSpace(d.zip_code);
  if (!zip) err("zip_code", "Hiányzó kötelező mező: Irányítószám.");
  else if (!/^\d{4}$/.test(zip)) err("zip_code", "Az irányítószám nem 4 számjegy.");
  if (!normalizeSpace(d.city)) err("city", "Hiányzó kötelező mező: Város.");
  if (!normalizeSpace(d.street)) err("street", "Hiányzó kötelező mező: Utca.");

  const c = dealerContacts(d);
  const rawEmail = normalizeSpace(d.email);
  if (!rawEmail && c.emails.length === 0) warn("email", "Hiányzó e-mail cím.");
  else if (c.emails.length === 0) warn("email", `Gyanús e-mail mező: nem található tiszta e-mail cím („${rawEmail}”).`);

  const rawPhone = normalizeSpace(d.phone);
  if (!rawPhone && c.phones.length === 0) warn("phone", "Hiányzó telefonszám.");
  else if (c.phones.length === 0) warn("phone", `Gyanús telefonszám mező: nem található tiszta telefonszám („${rawPhone}”).`);
  if (c.rejected.length) warn("contacts", `Érvénytelen kontaktérték(ek): ${c.rejected.slice(0, 4).join(" · ")}`);

  const web = normalizeSpace(d.website);
  if (!web) warn("website", "Hiányzó weboldal.");
  else if (!/^https?:\/\//i.test(web) || !normalizeWebsite(web)) warn("website", `A webcím nem http(s) URL: ${web}.`);

  if (d.lat == null || d.lng == null) warn("gps", "Hiányzó GPS-koordináta.");
  else if (!inHungary(d.lat, d.lng)) err("gps", "A GPS-koordináta Magyarország határain kívül esik.");
  return issues;
}

export function statusOf(issues: ValidationIssue[]): "ok" | "warning" | "error" {
  if (issues.some((i) => i.severity === "error")) return "error";
  if (issues.length) return "warning";
  return "ok";
}

/**
 * Validate a full set (adds the duplicate-address warning within a brand).
 * Only active dealers take part in duplicate detection.
 */
export function validateAll<T extends ValidatableDealer & { id: string; is_active: boolean }>(
  rows: T[],
): Map<string, { status: "ok" | "warning" | "error"; issues: ValidationIssue[] }> {
  const out = new Map<string, { status: "ok" | "warning" | "error"; issues: ValidationIssue[] }>();
  // Pairwise per brand (tolerant address comparison: "Bécsi út 254." = "Bécsi út 250-254.").
  const byBrand = new Map<string, { id: string; key: AddressKey }[]>();
  for (const r of rows) {
    const issues = validateDealer(r);
    out.set(r.id, { status: statusOf(issues), issues });
    if (!r.is_active) continue;
    const key = addressKey(r.zip_code, r.city, r.street);
    if (!key.street) continue;
    byBrand.set(r.brand_id, [...(byBrand.get(r.brand_id) ?? []), { id: r.id, key }]);
  }
  const dup = new Set<string>();
  for (const list of byBrand.values()) {
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++)
        if (addressesMatch(list[i].key, list[j].key)) {
          dup.add(list[i].id);
          dup.add(list[j].id);
        }
  }
  for (const id of dup) {
    const v = out.get(id)!;
    v.issues.push({ severity: "warning", field: "duplicate", message: "Lehetséges duplikált cím ugyanazon márkán belül." });
    v.status = statusOf(v.issues);
  }
  return out;
}
