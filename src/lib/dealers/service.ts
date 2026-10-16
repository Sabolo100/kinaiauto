// DB-backed services of the dealer updater: validation write-back, geocoding of
// missing GPS, quality stats, export rows. Every dealers write goes through
// withChangeSource("dealer-sync") so data_change_log records the tool.
import "server-only";
import { db } from "@/lib/db";
import { withChangeSource } from "@/lib/change-source";
import type { ExportDealer } from "./export";
import { geocodeAddress } from "./geocode";
import type { DealerRow, ValidationIssue } from "./types";
import { validateAll } from "./validation";

// ─── Validation ──────────────────────────────────────────────────────────────
export async function runValidation(): Promise<{ checked: number; changed: number; status: Record<string, number> }> {
  const rows = await db()<DealerRow[]>`select * from dealers`;
  const result = validateAll(rows);
  const changed = rows.filter((r) => {
    const v = result.get(r.id)!;
    return r.verification_status !== v.status || JSON.stringify(r.validation_issues ?? []) !== JSON.stringify(v.issues);
  });
  if (changed.length) {
    await withChangeSource("dealer-sync", async (tx) => {
      for (const r of changed) {
        const v = result.get(r.id)!;
        await tx`update dealers set verification_status = ${v.status}, validation_issues = ${tx.json(v.issues as never)} where id = ${r.id}`;
      }
    });
  }
  const status: Record<string, number> = {};
  for (const r of rows) {
    const s = result.get(r.id)!.status;
    status[s] = (status[s] ?? 0) + 1;
  }
  return { checked: rows.length, changed: changed.length, status };
}

/** Re-validate a single dealer (after a review decision). Duplicate detection needs the brand's rows. */
export async function validateOne(dealerId: string) {
  const [d] = await db()<DealerRow[]>`select * from dealers where id = ${dealerId}`;
  if (!d) return;
  const brandRows = await db()<DealerRow[]>`select * from dealers where brand_id = ${d.brand_id}`;
  const v = validateAll(brandRows).get(d.id)!;
  await withChangeSource("dealer-sync", (tx) =>
    tx`update dealers set verification_status = ${v.status}, validation_issues = ${tx.json(v.issues as never)} where id = ${d.id}`,
  );
}

// ─── Geocoding ───────────────────────────────────────────────────────────────
export type GeocodeBatchResult = {
  processed: number;
  updated: { id: string; name: string; lat: number; lng: number; provider: string }[];
  failed: { id: string; name: string; reason: string }[];
  remaining: number;
};

/**
 * Geocode up to `limit` dealers without GPS. Sequential, ≤ 1 req/s (geocode.ts
 * throttles). A failure is remembered (geo_provider='failed') so the client
 * loop moves on; nothing is ever deleted. `retryFailed` retries those.
 */
export async function geocodeMissing(opts: { limit?: number; retryFailed?: boolean; ids?: string[] } = {}): Promise<GeocodeBatchResult> {
  const sql = db();
  const limit = Math.min(Math.max(opts.limit ?? 5, 1), 10);
  const where = sql`
    (lat is null or lng is null) and archived_at is null and coalesce(city, '') <> ''
    and ${opts.retryFailed ? sql`true` : sql`geo_provider is distinct from 'failed'`}
    and ${opts.ids?.length ? sql`id in ${sql(opts.ids)}` : sql`true`}`;
  const rows = await sql<DealerRow[]>`select * from dealers where ${where} order by is_active desc, name limit ${limit}`;
  const out: GeocodeBatchResult = { processed: 0, updated: [], failed: [], remaining: 0 };
  for (const d of rows) {
    out.processed++;
    try {
      const g = await geocodeAddress({ zip: d.zip_code, city: d.city, street: d.street });
      if (g) {
        await withChangeSource("dealer-sync", (tx) =>
          tx`update dealers set lat = ${g.lat}, lng = ${g.lng}, geocoded_at = now(), geo_provider = ${g.provider} where id = ${d.id}`,
        );
        out.updated.push({ id: d.id, name: d.name, lat: g.lat, lng: g.lng, provider: g.provider });
      } else {
        await withChangeSource("dealer-sync", (tx) =>
          tx`update dealers set geocoded_at = now(), geo_provider = 'failed' where id = ${d.id} and lat is null`,
        );
        out.failed.push({ id: d.id, name: d.name, reason: "Nincs találat a címre" });
      }
    } catch (e) {
      out.failed.push({ id: d.id, name: d.name, reason: (e as Error).message });
      if (/429/.test((e as Error).message)) break; // provider asks us to slow down
    }
  }
  const [{ n }] = await sql<{ n: number }[]>`
    select count(*)::int as n from dealers
     where (lat is null or lng is null) and archived_at is null and coalesce(city, '') <> ''
       and ${opts.retryFailed ? sql`true` : sql`geo_provider is distinct from 'failed'`}`;
  out.remaining = n;
  return out;
}

// ─── Quality overview ────────────────────────────────────────────────────────
export async function qualityStats() {
  const sql = db();
  const rows = await sql<(DealerRow & { brand_name: string })[]>`
    select d.*, b.name as brand_name from dealers d join brands b on b.id = d.brand_id
     order by b.name, d.name`;
  const active = rows.filter((r) => r.is_active && !r.archived_at);
  const byStatus: Record<string, number> = {};
  const byField: Record<string, { error: number; warning: number }> = {};
  for (const r of active) {
    const s = r.verification_status ?? "nincs";
    byStatus[s] = (byStatus[s] ?? 0) + 1;
    for (const i of (r.validation_issues as ValidationIssue[]) ?? []) {
      byField[i.field] = byField[i.field] ?? { error: 0, warning: 0 };
      byField[i.field][i.severity]++;
    }
  }
  const brands: Record<string, { active: number; archived: number; missingGps: number; error: number; warning: number }> = {};
  for (const r of rows) {
    const b = (brands[r.brand_name] = brands[r.brand_name] ?? { active: 0, archived: 0, missingGps: 0, error: 0, warning: 0 });
    if (r.is_active && !r.archived_at) {
      b.active++;
      if (r.lat == null || r.lng == null) b.missingGps++;
      if (r.verification_status === "error") b.error++;
      if (r.verification_status === "warning") b.warning++;
    } else b.archived++;
  }
  return {
    total: rows.length,
    active: active.length,
    archived: rows.length - active.length,
    byStatus,
    byField,
    brands,
    missingGps: active.filter((r) => r.lat == null || r.lng == null).length,
    geocodeFailed: active.filter((r) => r.geo_provider === "failed" && (r.lat == null || r.lng == null)).length,
    neverValidated: active.filter((r) => !r.verification_status).length,
    problems: active
      .filter((r) => r.verification_status === "error" || r.verification_status === "warning" || r.lat == null)
      .map((r) => ({
        id: r.id, brand: r.brand_name, name: r.name, city: r.city, status: r.verification_status,
        issues: (r.validation_issues as ValidationIssue[]) ?? [], lat: r.lat, lng: r.lng, geo_provider: r.geo_provider,
      })),
  };
}

// ─── Export rows ─────────────────────────────────────────────────────────────
export async function exportRows(opts: { includeArchived?: boolean; brandId?: string | null } = {}): Promise<ExportDealer[]> {
  const sql = db();
  return sql<ExportDealer[]>`
    select b.name as brand_name, d.name, d.zip_code, d.city, d.street, d.email, d.phone, d.extra_emails, d.extra_phones,
           d.website, d.lat, d.lng, d.source_url, d.verification_status, d.data_source, d.notes, d.last_checked_at,
           d.is_active, d.archived_at
      from dealers d join brands b on b.id = d.brand_id
     where ${opts.includeArchived ? sql`true` : sql`d.is_active and d.archived_at is null`}
       and ${opts.brandId ? sql`d.brand_id = ${opts.brandId}` : sql`true`}
     order by b.name, d.name`;
}
