// Dealer sync engine. Client-driven: createRun() → runUnit() per source group
// (one short request each) → finalizeRun(). Writes:
//   • dealer_source_logs   one row per source per run
//   • dealer_candidates    review queue (new / update / conflict / missing / count_gap / parser_error),
//                          idempotent: a re-run updates the existing pending row
//   • dealers              ONLY the safe automatic action: last_checked_at / empty source_url /
//                          missing_from_source=false on exact matches without field changes
import "server-only";
import { db, jsonb } from "@/lib/db";
import { withChangeSource } from "@/lib/change-source";
import { diffDealer, matchAll, parsedIdentity, suggestSimilar } from "./matching";
import { runParser, type PreviousParse } from "./parsers";
import { sha256 } from "./text";
import { DIFF_FIELD_GROUP, type CandidateKind, type DealerRow, type DealerSource, type ParsedDealer, type ParseResult } from "./types";

const LIST_PARSERS = new Set(["llm", "browser", "json_api"]);

type Brand = { id: string; name: string; slug: string };

export type RunUnit = { key: string; source_ids: string[]; url: string; parser: string; brands: string[]; label: string | null };

type RunStats = {
  units?: number;
  seen?: Record<string, string[]>; // brand_id → dealer ids matched in this run
  parsed?: Record<string, number>; // brand_id → records parsed from list sources
  expected?: Record<string, number>; // brand_id → max stated count
  candidates?: Record<string, number>; // kind → created/updated in this run
  autoChecked?: number;
  sources?: Record<string, string>; // source_id → status
  brandNotes?: Record<string, string>;
};

let _hasRecordsCol: boolean | null = null;
async function hasRecordsColumn(): Promise<boolean> {
  if (_hasRecordsCol != null) return _hasRecordsCol;
  const [r] = await db()<{ n: number }[]>`
    select count(*)::int as n from information_schema.columns
     where table_name = 'dealer_source_logs' and column_name = 'records'`;
  _hasRecordsCol = (r?.n ?? 0) > 0;
  return _hasRecordsCol;
}

export async function loadBrands(): Promise<Brand[]> {
  return db()<Brand[]>`select id, name, slug from brands where archived_at is null order by name`;
}

// ─── Run lifecycle ───────────────────────────────────────────────────────────
export async function createRun(brandIds: string[]): Promise<{ runId: string; units: RunUnit[] }> {
  const sql = db();
  const sources = await sql<(DealerSource & { brand_name: string })[]>`
    select s.*, b.name as brand_name
      from dealer_sources s join brands b on b.id = s.brand_id
     where s.is_active and ${brandIds.length ? sql`s.brand_id in ${sql(brandIds)}` : sql`true`}
     order by b.name, s.parser, s.url`;
  const groups = new Map<string, RunUnit>();
  for (const s of sources) {
    // Same URL + parser + config for several brands (Omoda & Jaecoo) → fetch/parse once.
    const key = sha256(`${s.url}|${s.parser}|${JSON.stringify(s.config ?? {})}`).slice(0, 16);
    const g = groups.get(key);
    if (g) {
      g.source_ids.push(s.id);
      if (!g.brands.includes(s.brand_name)) g.brands.push(s.brand_name);
    } else groups.set(key, { key, source_ids: [s.id], url: s.url, parser: s.parser, brands: [s.brand_name], label: s.label });
  }
  const runBrands = brandIds.length ? brandIds : [...new Set(sources.map((s) => s.brand_id))];
  const units = [...groups.values()];
  const [run] = await sql<{ id: string }[]>`
    insert into dealer_sync_runs (brand_ids, stats)
    values (${jsonb(runBrands)}, ${jsonb({ units: units.length } satisfies RunStats)})
    returning id`;
  return { runId: run.id, units };
}

async function updateStats(runId: string, fn: (s: RunStats) => void) {
  await db().begin(async (tx) => {
    const [r] = await tx<{ stats: RunStats }[]>`select stats from dealer_sync_runs where id = ${runId} for update`;
    const stats = (r?.stats ?? {}) as RunStats;
    fn(stats);
    await tx`update dealer_sync_runs set stats = ${tx.json(stats as never)} where id = ${runId}`;
  });
}

// ─── Candidate upsert (idempotent) ───────────────────────────────────────────
type CandidateInput = {
  runId: string | null;
  sourceId: string | null;
  brandId: string;
  dealerId: string | null;
  kind: CandidateKind;
  identity: string;
  payload: Record<string, unknown>;
  diff?: Record<string, unknown>;
  reason: string;
};

export async function upsertCandidate(c: CandidateInput): Promise<"created" | "updated" | "suppressed"> {
  const sql = db();
  const hash = sha256(JSON.stringify({ k: c.kind, d: c.dealerId, diff: c.diff ?? {}, p: c.kind === "new" ? c.payload.record ?? c.payload : null }));
  const payload = { ...c.payload, _identity: c.identity, _hash: hash };
  const [open] = await sql<{ id: string }[]>`
    select id from dealer_candidates
     where brand_id = ${c.brandId} and kind = ${c.kind} and payload->>'_identity' = ${c.identity}
       and status in ('pending','deferred')
     order by created_at desc limit 1`;
  if (open) {
    await sql`
      update dealer_candidates
         set payload = ${jsonb(payload)}, diff = ${jsonb(c.diff ?? {})}, reason = ${c.reason},
             run_id = ${c.runId}, source_id = ${c.sourceId}, dealer_id = ${c.dealerId}
       where id = ${open.id}`;
    return "updated";
  }
  // The editor already rejected exactly this proposal → don't nag again.
  const [rejected] = await sql<{ id: string }[]>`
    select id from dealer_candidates
     where brand_id = ${c.brandId} and kind = ${c.kind} and payload->>'_identity' = ${c.identity}
       and status = 'rejected' and payload->>'_hash' = ${hash}
       and coalesce(payload->>'_auto_closed', '') <> 'true'
     limit 1`;
  if (rejected) return "suppressed";
  await sql`
    insert into dealer_candidates (run_id, source_id, brand_id, dealer_id, kind, payload, diff, reason)
    values (${c.runId}, ${c.sourceId}, ${c.brandId}, ${c.dealerId}, ${c.kind}, ${jsonb(payload)}, ${jsonb(c.diff ?? {})}, ${c.reason})`;
  return "created";
}

/** Close pending auto-generated candidates that the latest successful parse no longer produces. */
async function autoClose(
  where: { brandId: string; kinds: CandidateKind[]; sourceId?: string; keep: string[]; identityPrefix?: string },
  why: string,
) {
  const sql = db();
  const rows = await sql<{ id: string; identity: string }[]>`
    select id, payload->>'_identity' as identity from dealer_candidates
     where brand_id = ${where.brandId} and kind in ${sql(where.kinds)} and status = 'pending'
       and ${where.sourceId ? sql`source_id = ${where.sourceId}` : sql`true`}`;
  const stale = rows
    .filter((r) => !where.keep.includes(r.identity) && (!where.identityPrefix || (r.identity ?? "").startsWith(where.identityPrefix)))
    .map((r) => r.id);
  if (!stale.length) return 0;
  await sql`
    update dealer_candidates
       set status = 'rejected', decided_at = now(), payload = payload || '{"_auto_closed": true}'::jsonb,
           reason = coalesce(reason, '') || ${` [Automatikusan lezárva: ${why}]`}
     where id in ${sql(stale)}`;
  return stale.length;
}

// ─── One unit (sources sharing url+parser) ───────────────────────────────────
async function previousParse(sourceId: string, hash: string | null): Promise<PreviousParse | null> {
  if (!hash || !(await hasRecordsColumn())) return null;
  const [r] = await db()<{ records: ParsedDealer[] | null; expected_count: number | null; content_hash: string }[]>`
    select records, expected_count, content_hash from dealer_source_logs
     where source_id = ${sourceId} and status in ('ok','unchanged') and records is not null
     order by created_at desc limit 1`;
  if (!r || !r.records || r.content_hash !== hash) return null;
  return { hash: r.content_hash, records: r.records, expectedCount: r.expected_count };
}

export type UnitSourceResult = {
  source_id: string;
  brand: string;
  status: string;
  records: number;
  expected: number | null;
  summary: string;
  error?: string;
  candidates: Record<string, number>;
  autoChecked: number;
};

export async function runUnit(runId: string, sourceIds: string[], opts: { force?: boolean } = {}): Promise<UnitSourceResult[]> {
  const sql = db();
  const sources = await sql<(DealerSource & { brand_name: string })[]>`
    select s.*, b.name as brand_name from dealer_sources s join brands b on b.id = s.brand_id
     where s.id in ${sql(sourceIds)} order by b.name`;
  if (!sources.length) return [];
  const first = sources[0];
  const brandLabel = [...new Set(sources.map((s) => s.brand_name))].join(" / ");
  const prev = opts.force ? null : await previousParse(first.id, first.last_hash);
  const result = await runParser(first, brandLabel, prev);
  const out: UnitSourceResult[] = [];
  for (const s of sources) out.push(await applyResult(runId, s, result));
  return out;
}

async function applyResult(runId: string, source: DealerSource & { brand_name: string }, result: ParseResult): Promise<UnitSourceResult> {
  const sql = db();
  const ok = result.status === "ok" || result.status === "unchanged";
  const withRecords = await hasRecordsColumn();
  const log = {
    run_id: runId,
    source_id: source.id,
    brand_id: source.brand_id,
    url: source.url,
    parser: source.parser,
    status: result.status,
    records_found: result.records.length,
    expected_count: result.expectedCount ?? null,
    content_hash: result.contentHash ?? null,
    summary: result.summary,
    error: result.error ?? null,
  };
  if (withRecords) {
    await sql`insert into dealer_source_logs ${sql({ ...log, records: jsonb(result.records), warnings: jsonb(result.warnings) } as never)}`;
  } else {
    await sql`insert into dealer_source_logs ${sql(log)}`;
  }
  await sql`
    update dealer_sources
       set last_run_at = now(), last_status = ${result.status}, last_error = ${result.error ?? null},
           last_hash = ${result.contentHash ?? null}
     where id = ${source.id}`;

  const counts: Record<string, number> = {};
  const bump = (k: string, r: string) => {
    if (r !== "suppressed") counts[k] = (counts[k] ?? 0) + 1;
  };
  const res: UnitSourceResult = {
    source_id: source.id, brand: source.brand_name, status: result.status, records: result.records.length,
    expected: result.expectedCount ?? null, summary: result.summary, error: result.error, candidates: counts, autoChecked: 0,
  };

  if (!ok) {
    const r = await upsertCandidate({
      runId, sourceId: source.id, brandId: source.brand_id, dealerId: null, kind: "parser_error",
      identity: `parser_error:${source.id}`,
      payload: { url: source.url, parser: source.parser, status: result.status, error: result.error ?? null, label: source.label },
      reason: result.status === "dynamic_source_needs_adapter"
        ? `Dinamikus forrás, adapter szükséges: ${result.error ?? ""}`
        : `Forráshiba: ${result.error ?? "ismeretlen"}`,
    });
    bump("parser_error", r);
    await updateStats(runId, (s) => {
      s.sources = { ...(s.sources ?? {}), [source.id]: result.status };
      s.candidates = mergeCounts(s.candidates, counts);
    });
    return res;
  }
  await autoClose({ brandId: source.brand_id, kinds: ["parser_error"], sourceId: source.id, keep: [] }, "a forrás újra sikeresen feldolgozva");

  // ── Compare with existing dealers of the brand ──
  const dealers = await sql<DealerRow[]>`select * from dealers where brand_id = ${source.brand_id}`;
  const brandNames = [source.brand_name, "omoda", "jaecoo"]; // generic tokens in shared O&J names are harmless for others
  const seen: string[] = [];
  const keep: string[] = [];
  const autoIds: string[] = [];
  const matches = matchAll(result.records, dealers, brandNames);
  for (const [i, rec] of result.records.entries()) {
    const m = matches[i];
    if (!m) {
      const identity = `new:${parsedIdentity(rec, brandNames)}`;
      keep.push(identity);
      const r = await upsertCandidate({
        runId, sourceId: source.id, brandId: source.brand_id, dealerId: null, kind: "new", identity,
        payload: { record: rec, source_url: source.url, suggestions: suggestSimilar(rec, dealers, brandNames) },
        reason: `Új helyszín a hivatalos forrásban: ${rec.name} (${rec.fullAddress})`,
      });
      bump("new", r);
      continue;
    }
    const d = m.dealer;
    seen.push(d.id);
    const diff: Record<string, unknown> = diffDealer(d, rec);
    if (!d.is_active || d.archived_at) diff.is_active = { old: false, new: true };
    const fields = Object.keys(diff);
    if (fields.length === 0) {
      autoIds.push(d.id);
      continue;
    }
    const override = d.manual_override ?? {};
    const protectedFields = fields.filter((f) => DIFF_FIELD_GROUP[f] && override[DIFF_FIELD_GROUP[f]] === true);
    const kind: CandidateKind = protectedFields.length ? "conflict" : "update";
    const identity = `${kind}:${d.id}:${source.id}`;
    keep.push(identity);
    const r = await upsertCandidate({
      runId, sourceId: source.id, brandId: source.brand_id, dealerId: d.id, kind, identity,
      payload: { record: rec, source_url: source.url, match_rule: m.rule, match_score: m.score, dealer_name: d.name, protected_fields: protectedFields },
      diff,
      reason: kind === "conflict"
        ? `Eltérés kézzel védett mező(k)ben: ${protectedFields.join(", ")}`
        : diff.is_active
          ? "A forrás listázza ezt az inaktív / archivált kereskedőt."
          : `Eltérő mező(k): ${fields.join(", ")}`,
    });
    bump(kind, r);
  }
  // Safe automatic action: exact match, no changes → mark as checked.
  if (autoIds.length) {
    await withChangeSource(
      "dealer-sync",
      (tx) => tx`
        update dealers
           set last_checked_at = now(),
               source_url = coalesce(nullif(source_url, ''), ${source.url}),
               missing_from_source = false
         where id in ${tx(autoIds)}`,
      { sourceUrl: source.url },
    );
    res.autoChecked = autoIds.length;
  }
  // Candidates of this source the latest parse no longer produces (fixed meanwhile / gone).
  await autoClose({ brandId: source.brand_id, kinds: ["new", "update", "conflict"], sourceId: source.id, keep }, "a forrás már nem jelzi");

  // Count gap on list sources: page says N, we parsed fewer.
  const gapId = `count_gap:source:${source.id}`;
  if (LIST_PARSERS.has(source.parser) && result.expectedCount && result.records.length < result.expectedCount) {
    const r = await upsertCandidate({
      runId, sourceId: source.id, brandId: source.brand_id, dealerId: null, kind: "count_gap", identity: gapId,
      payload: { url: source.url, expected: result.expectedCount, parsed: result.records.length, scope: "source" },
      reason: `A forrás ${result.expectedCount} helyszínt jelez, de csak ${result.records.length} részletes rekordot olvastunk ki.`,
    });
    bump("count_gap", r);
  } else {
    await autoClose({ brandId: source.brand_id, kinds: ["count_gap"], sourceId: source.id, keep: [] }, "a darabszám rendben");
  }

  await updateStats(runId, (s) => {
    s.sources = { ...(s.sources ?? {}), [source.id]: result.status };
    s.seen = { ...(s.seen ?? {}), [source.brand_id]: [...new Set([...(s.seen?.[source.brand_id] ?? []), ...seen])] };
    if (LIST_PARSERS.has(source.parser) && !source.config?.partial_list) {
      s.parsed = { ...(s.parsed ?? {}), [source.brand_id]: (s.parsed?.[source.brand_id] ?? 0) + result.records.length };
    }
    if (result.expectedCount) {
      s.expected = { ...(s.expected ?? {}), [source.brand_id]: Math.max(s.expected?.[source.brand_id] ?? 0, result.expectedCount) };
    }
    s.candidates = mergeCounts(s.candidates, counts);
    s.autoChecked = (s.autoChecked ?? 0) + autoIds.length;
  });
  return res;
}

function mergeCounts(a: Record<string, number> | undefined, b: Record<string, number>) {
  const out = { ...(a ?? {}) };
  for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + v;
  return out;
}

// ─── Finalize: missing dealers + brand-level count gaps ──────────────────────
export async function finalizeRun(runId: string): Promise<RunStats> {
  const sql = db();
  const [run] = await sql<{ id: string; brand_ids: string[]; stats: RunStats }[]>`select * from dealer_sync_runs where id = ${runId}`;
  if (!run) throw new Error("Ismeretlen futás");
  const stats = (run.stats ?? {}) as RunStats;
  const notes: Record<string, string> = {};
  const counts: Record<string, number> = {};

  for (const brandId of run.brand_ids ?? []) {
    const sources = await sql<DealerSource[]>`select * from dealer_sources where brand_id = ${brandId} and is_active`;
    const statusOf = (id: string) => stats.sources?.[id];
    const listSources = sources.filter((s) => LIST_PARSERS.has(s.parser) && !s.config?.partial_list);
    const active = await sql<DealerRow[]>`select * from dealers where brand_id = ${brandId} and is_active and archived_at is null`;
    const seen = new Set(stats.seen?.[brandId] ?? []);
    const parsed = stats.parsed?.[brandId] ?? 0;
    const expected = Math.max(stats.expected?.[brandId] ?? 0, ...sources.map((s) => s.expected_count ?? 0));

    // Missing: only when every list source of the brand parsed OK with a plausible count.
    let eligible = listSources.length > 0;
    let why = "";
    if (!eligible) why = "nincs teljes listát adó (llm/browser/json_api, nem partial_list) forrás";
    else if (listSources.some((s) => !["ok", "unchanged"].includes(statusOf(s.id) ?? ""))) {
      eligible = false;
      why = "nem minden listás forrás futott le sikeresen";
    } else if (parsed < Math.max(1, Math.ceil(active.length * 0.5)) || (expected && parsed < Math.ceil(expected * 0.6))) {
      eligible = false;
      why = `nem hihető darabszám (${parsed} kiolvasott vs. ${active.length} aktív${expected ? `, ${expected} jelzett` : ""})`;
    }
    const keepMissing: string[] = [];
    if (eligible) {
      for (const d of active) {
        if (seen.has(d.id)) continue;
        const identity = `missing:${d.id}`;
        keepMissing.push(identity);
        const r = await upsertCandidate({
          runId, sourceId: null, brandId, dealerId: d.id, kind: "missing", identity,
          payload: { dealer_name: d.name, city: d.city, street: d.street, zip_code: d.zip_code, sources: listSources.map((s) => s.url) },
          reason: `Nem szerepel a márka egyik sikeresen feldolgozott hivatalos forrásában sem (${listSources.length} forrás). Archiválási javaslat.`,
        });
        if (r !== "suppressed") counts.missing = (counts.missing ?? 0) + 1;
      }
      await autoClose({ brandId, kinds: ["missing"], keep: keepMissing }, "a kereskedő újra szerepel a forrásban");
    } else notes[brandId] = `Hiányzó-ellenőrzés kihagyva: ${why}.`;

    // Brand-level count gap (e.g. Chery: overview says 14, DB has 7).
    const gapId = `count_gap:brand:${brandId}`;
    const [{ n: pendingNew }] = await sql<{ n: number }[]>`
      select count(*)::int as n from dealer_candidates where brand_id = ${brandId} and kind = 'new' and status in ('pending','deferred')`;
    if (expected && expected > active.length + pendingNew) {
      const r = await upsertCandidate({
        runId, sourceId: null, brandId, dealerId: null, kind: "count_gap", identity: gapId,
        payload: { expected, active: active.length, pending_new: pendingNew, scope: "brand", sources: sources.map((s) => s.url) },
        reason: `A hivatalos forrás ${expected} helyszínt jelez; az adatbázisban ${active.length} aktív kereskedő és ${pendingNew} új jelölt van — ${expected - active.length - pendingNew} helyszín részletes adata hiányzik (kézi pótlás).`,
      });
      if (r !== "suppressed") counts.count_gap = (counts.count_gap ?? 0) + 1;
    } else {
      await autoClose({ brandId, kinds: ["count_gap"], keep: [], identityPrefix: gapId }, "a darabszám rendben");
    }
  }
  const finalStats: RunStats = { ...stats, brandNotes: notes, candidates: mergeCounts(stats.candidates, counts) };
  await sql`
    update dealer_sync_runs set status = 'done', finished_at = now(), stats = ${sql.json(finalStats as never)}
     where id = ${runId}`;
  return finalStats;
}
