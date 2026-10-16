// Excel export with split contact columns (E-mail 1..n, Tel. 1..n — the column
// count follows the dealer with the most contacts). Pure + xlsx (no server-only).
import * as XLSX from "xlsx";
import { splitHouseNumber } from "./address";
import { dealerContacts } from "./contacts";

export type ExportDealer = {
  brand_name: string;
  name: string;
  zip_code: string | null;
  city: string;
  street: string | null;
  email: string | null;
  phone: string | null;
  extra_emails: unknown;
  extra_phones: unknown;
  website: string | null;
  lat: number | null;
  lng: number | null;
  source_url: string | null;
  verification_status: string | null;
  data_source: string | null;
  notes: string | null;
  last_checked_at: string | null;
  is_active: boolean;
  archived_at: string | null;
};

export type ExportTable = { columns: string[]; rows: (string | number | null)[][] };

export function buildExportTable(dealers: ExportDealer[]): ExportTable {
  const contacts = dealers.map((d) => dealerContacts(d));
  const maxEmail = Math.max(0, ...contacts.map((c) => c.emails.length));
  const maxPhone = Math.max(0, ...contacts.map((c) => c.phones.length));
  const columns = [
    "Márka", "Kereskedés neve", "Irányítószám", "Város", "Utca", "Házszám",
    ...Array.from({ length: maxEmail }, (_, i) => `E-mail ${i + 1}`),
    ...Array.from({ length: maxPhone }, (_, i) => `Tel. ${i + 1}`),
    "Web site", "GPS lat", "GPS long", "Forrás URL", "Ellenőrzés", "Adatforrás", "Megjegyzés",
    "Utolsó ellenőrzés", "Aktív", "Archiválva",
  ];
  const rows = dealers.map((d, i) => {
    const c = contacts[i];
    const sp = splitHouseNumber(d.street ?? "");
    return [
      d.brand_name, d.name, d.zip_code ?? "", d.city, sp.streetName, sp.houseNumber,
      ...Array.from({ length: maxEmail }, (_, j) => c.emails[j] ?? ""),
      ...Array.from({ length: maxPhone }, (_, j) => c.phones[j] ?? ""),
      d.website ?? "", d.lat, d.lng, d.source_url ?? "", d.verification_status ?? "", d.data_source ?? "",
      d.notes ?? "", d.last_checked_at ? String(d.last_checked_at).slice(0, 10) : "",
      d.is_active ? "igen" : "nem", d.archived_at ? String(d.archived_at).slice(0, 10) : "",
    ];
  });
  return { columns, rows };
}

export function exportXlsx(dealers: ExportDealer[]): Buffer {
  const t = buildExportTable(dealers);
  const ws = XLSX.utils.aoa_to_sheet([t.columns, ...t.rows]);
  ws["!cols"] = t.columns.map((c) => ({ wch: c === "Kereskedés neve" ? 40 : c.startsWith("E-mail") ? 30 : c === "Forrás URL" || c === "Web site" ? 36 : 14 }));
  ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: t.rows.length, c: t.columns.length - 1 } }) };
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Kereskedések");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
