// Price-list tool — CLI (same library as the CMS page /c4m5s6/arlistak).
//
//   cd site && set -a && source .env.local && set +a && \
//   DATABASE_URL=postgresql://localhost/kinai_test DATABASE_SSL=disable \
//   npx tsx --tsconfig tsconfig.scripts.json scripts/price-lists.mts <command> [options]
//
// Commands
//   run     find sources + fetch & parse every active source (never applies prices)
//   report  write the proposal report (markdown + json) from the latest snapshots
//   dryrun  run + report
//   rematch re-run model matching on recent snapshots (no AI cost), then report
// Options
//   --brands=byd,mg        only these brand slugs (default: all active brands)
//   --ai=auto|always|never AI web search in the finder (default auto = only if crawl finds nothing strong)
//   --skip-find            reuse saved price_sources
//   --force                re-parse documents even if their sha256 was seen before
//   --since=ISO            report: only snapshots fetched after this time (default: last 24h)
//   --out=../data-refresh/prices-dryrun   report path prefix (.md / .json appended)
//
// WARNING: DATABASE_URL in .env.local is PRODUCTION. The run command writes
// price_sources / price_list_snapshots / price_list_items (work tables only,
// never models) and archives PDFs under pdf-uploads/price-lists/.
import { writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { db } from "@/lib/db";
import { findPriceListSources, saveSources } from "@/lib/price-lists/finder";
import { processDocument, type ProcessResult } from "@/lib/price-lists/fetch-parse";
import { loadSnapshotView, rematchSnapshot, type SnapshotView } from "@/lib/price-lists/review";
import { fmtMFtHu, fmtDateHu, dateFromText } from "@/lib/price-lists/core";
import { pool } from "@/lib/price-lists/http";

const args = process.argv.slice(2);
const cmd = args[0] ?? "help";
const opt = (k: string) => args.find((a) => a.startsWith(`--${k}=`))?.split("=").slice(1).join("=");
const flag = (k: string) => args.includes(`--${k}`);

type Brand = { id: string; name: string; slug: string; importer_site: string | null };

async function brands(): Promise<Brand[]> {
  const sql = db();
  const only = opt("brands")?.split(",").map((s) => s.trim()).filter(Boolean);
  const rows = await sql<Brand[]>`select id, name, slug, importer_site from brands
                                   where is_active and archived_at is null order by sort_order`;
  return only ? rows.filter((b) => only.includes(b.slug)) : rows;
}

type RunLog = Record<string, { find?: { candidates: number; inserted: number; usedAi: boolean; aiNote?: string; log: string[]; hosts: string[] }; docs: ProcessResult[] }>;

async function run(): Promise<RunLog> {
  const sql = db();
  const out: RunLog = {};
  for (const b of await brands()) {
    const t0 = Date.now();
    out[b.slug] = { docs: [] };
    if (!flag("skip-find")) {
      try {
        const f = await findPriceListSources(b, { useAi: (opt("ai") as "auto" | "always" | "never") ?? "auto" });
        const inserted = await saveSources(b.id, f.candidates);
        out[b.slug].find = { candidates: f.candidates.length, inserted, usedAi: f.usedAi, aiNote: f.aiNote, log: f.log, hosts: f.officialHosts };
        console.log(`[${b.name}] finder: ${f.candidates.length} jelölt (${inserted} új)${f.usedAi ? " +AI" : ""} — ${f.log.at(-1)}`);
      } catch (e) {
        console.log(`[${b.name}] finder hiba: ${(e as Error).message}`);
      }
    }
    const sources = await sql<{ id: string; url: string }[]>`
      select id, url from price_sources where brand_id = ${b.id} and is_active order by created_at`;
    out[b.slug].docs = await pool(sources, 3, async (s) => {
      try {
        const r = await processDocument({ brandId: b.id, sourceId: s.id, force: flag("force") });
        console.log(`  ${r.status.padEnd(9)} ${r.items} tétel (${r.matched} párosítva) ${s.url.slice(0, 110)}${r.error ? ` — ${r.error}` : ""}`);
        return r;
      } catch (e) {
        console.log(`  HIBA ${s.url}: ${(e as Error).message}`);
        return { snapshotId: null, status: "error", documentUrl: s.url, items: 0, matched: 0, unmatched: 0, error: (e as Error).message } as ProcessResult;
      }
    });
    console.log(`[${b.name}] kész ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
  return out;
}

// ─── report ──────────────────────────────────────────────────────────────────
async function report(runLog: RunLog | null) {
  const sql = db();
  const since = opt("since") ?? new Date(Date.now() - 24 * 3600_000).toISOString();
  const outPrefix = resolve(opt("out") ?? "../data-refresh/prices-dryrun");
  if (!runLog && existsSync(`${outPrefix}.runlog.json`)) {
    try { runLog = JSON.parse(readFileSync(`${outPrefix}.runlog.json`, "utf8")); } catch {}
  }
  const today = new Date().toISOString().slice(0, 10);
  const json: Record<string, unknown>[] = [];
  const md: string[] = [];
  md.push(`# Árlista dry run — ${new Date().toISOString().slice(0, 16).replace("T", " ")}`, "");
  md.push(`Adatbázis: \`${(process.env.DATABASE_URL ?? "").replace(/\/\/[^@]*@/, "//***@")}\` · semmi nem lett alkalmazva a models táblára.`, "");
  md.push("Árpolitika: min/max = a modell összes verziójának legalacsonyabb/legmagasabb hivatalos bruttó LISTAÁRA (M Ft, 2 tizedes); időszakos akciós/kedvezményes ár → is_deal + deal_text javaslat, nem min/max.", "");

  for (const b of await brands()) {
    const sources = await sql<{ id: string; url: string; kind: string; found_by: string | null; label: string | null; is_active: boolean; last_status: string | null; last_error: string | null }[]>`
      select id, url, kind, found_by, label, is_active, last_status, last_error from price_sources where brand_id = ${b.id} order by created_at`;
    // latest snapshot per source (from this run window); 'unchanged' → the parsed original
    const snaps = await sql<{ id: string; source_id: string | null; status: string; parsed: { same_as?: string } | null; document_url: string; error: string | null }[]>`
      select distinct on (coalesce(source_id::text, document_url)) id, source_id, status, parsed, document_url, error
        from price_list_snapshots
       where brand_id = ${b.id} and fetched_at >= ${since}
       order by coalesce(source_id::text, document_url), fetched_at desc`;
    const views: SnapshotView[] = [];
    const docs: Record<string, unknown>[] = [];
    for (const s of snaps) {
      const id = s.status === "unchanged" && s.parsed?.same_as ? s.parsed.same_as : s.id;
      const v = await loadSnapshotView(id);
      if (!v) continue;
      if (v.snapshot.status === "parsed" || v.snapshot.status === "applied") views.push(v);
      const d = v.snapshot.parsed?.document;
      docs.push({
        snapshot_id: v.snapshot.id, url: v.snapshot.document_url, status: s.status === "unchanged" ? `unchanged→${v.snapshot.status}` : v.snapshot.status,
        title: d?.title ?? null, valid_from: d?.valid_from ?? null, valid_until: d?.valid_until ?? null,
        covers_all_models: d?.covers_all_models ?? null, via: v.snapshot.parsed?.via ?? null,
        image_only: v.snapshot.content_type === "application/pdf" && (v.snapshot.parsed?.text_chars ?? 0) < 200,
        doc_date: d?.valid_from ?? dateFromText(v.snapshot.document_url),
        items: v.groups.reduce((n, g) => n + g.items.length, 0) + v.unmatched.reduce((n, g) => n + g.items.length, 0),
        storage_path: v.snapshot.storage_path, error: v.snapshot.error,
      });
    }

    const brandModels = await sql<{ id: string; name: string; price_min_m_ft: number | null; price_max_m_ft: number | null; is_available: boolean }[]>`
      select id, name, price_min_m_ft, price_max_m_ft, is_available from models where brand_id = ${b.id} and archived_at is null order by name`;
    const rows: Record<string, unknown>[] = [];
    for (const v of views) {
      for (const g of v.groups) {
        const p = g.proposal;
        const prev = rows.find((r) => r.model_id === g.model.id);
        const docTitle = v.snapshot.parsed?.document?.title ?? short(v.snapshot.document_url);
        if (prev) { (prev.documents as string[]).push(docTitle); continue; }
        rows.push({
          documents: [docTitle],
          model_id: g.model.id, model: g.model.brand_id === b.id ? g.model.name : `${g.model.brand_name} ${g.model.name}`,
          document: v.snapshot.parsed?.document?.title ?? v.snapshot.document_url, snapshot_id: v.snapshot.id,
          current_min: g.model.price_min_m_ft, current_max: g.model.price_max_m_ft, current_deal: g.model.is_deal ? g.model.deal_text ?? "(akciós, szöveg nélkül)" : null,
          proposed_min: p.min, proposed_max: p.max, min_pct: p.minPct, max_pct: p.maxPct,
          promo: p.promo ? `${p.promo.dealText}${p.promo.expired ? " (LEJÁRT)" : ""}` : null,
          versions: g.items.filter((i) => !i.superseded).length + g.otherItems.length, match: g.confidence,
          match_detail: Array.from(new Set([...g.items, ...g.otherItems].map((i) => `${i.model_name_raw}${i.variant ? ` ${i.variant}` : ""}`))).slice(0, 4),
          changed: p.priceChanged, suspicious: p.suspicious,
        });
      }
    }
    const unmatched = views.flatMap((v) => v.unmatched.map((u) => ({
      name: u.name, price_hint: u.priceHint, versions: u.items.map((i) => i.variant).filter(Boolean).slice(0, 5),
      document: v.snapshot.document_url, candidate_status: u.candidateStatus,
    })));
    const covered = new Set(rows.map((r) => r.model_id as string));
    const notCovered = brandModels.filter((m) => !covered.has(m.id));
    const completeMissing = views.flatMap((v) => (v.missing ?? []).filter((m) => !covered.has(m.id)).map((m) => m.name));

    const problems: string[] = [];
    for (const d of docs) if (d.error) problems.push(`${d.status}: ${d.url} — ${d.error}`);
    for (const d of docs) {
      const dd = d.doc_date as string | null;
      if (!d.error && dd && (Date.parse(today) - Date.parse(dd)) / 86_400_000 > 270) problems.push(`régi dokumentum (${fmtDateHu(dd)}): ${d.url}`);
    }
    for (const r of rows) if (r.suspicious) problems.push(`gyanús ugrás: ${r.model} ${fmt(r.current_min as number)}–${fmt(r.current_max as number)} → ${fmt(r.proposed_min as number)}–${fmt(r.proposed_max as number)}`);
    for (const r of rows) if (r.match === "fuzzy") problems.push(`bizonytalan párosítás: ${r.model} ← ${(r.match_detail as string[]).join(" / ")}`);
    const rl = runLog?.[b.slug];
    if (rl?.find?.log) for (const l of rl.find.log.slice(0, -1)) if (!l.startsWith("sitemap:")) problems.push(`finder: ${l}`);
    if (views.length === 0) problems.push("nincs feldolgozott árlista ennél a márkánál");

    json.push({ brand: b.name, slug: b.slug, importer_site: b.importer_site, finder: rl?.find ?? null, sources, documents: docs, models: rows, unmatched, not_covered: notCovered.map((m) => m.name), missing_from_complete_list: completeMissing, problems });

    // markdown
    md.push(`## ${b.name}`, "");
    md.push(`Importőr oldal: ${b.importer_site ?? "—"}${rl?.find ? ` · finder: ${rl.find.candidates} jelölt${rl.find.usedAi ? " (AI-kereséssel)" : ""}` : ""}`, "");
    if (rl?.find?.aiNote) md.push(`AI megjegyzés: ${rl.find.aiNote}`, "");
    if (docs.length) {
      md.push("| Dokumentum | Állapot | Érvényes | Tételek |", "|---|---|---|---|");
      for (const d of docs) {
        md.push(`| [${esc(String(d.title ?? short(String(d.url))))}](${d.url}) | ${d.status}${d.image_only ? " (képes PDF)" : ""}${d.error ? ` — ${esc(String(d.error))}` : ""} | ${fmtDateHu(d.valid_from as string) || "—"}${d.valid_until ? ` → ${fmtDateHu(d.valid_until as string)}` : ""} | ${d.items} |`);
      }
      md.push("");
    } else {
      md.push("_Nem található / nem dolgozható fel árlista._", "");
    }
    if (rows.length) {
      md.push("| Modell | Jelenlegi min–max | Javasolt min–max | Változás | Akció javaslat | Verziók | Párosítás | Forrás |", "|---|---|---|---|---|---|---|---|");
      for (const r of rows.sort((a, b2) => String(a.model).localeCompare(String(b2.model)))) {
        const ch = r.changed ? `${pct(r.min_pct as number | null)} / ${pct(r.max_pct as number | null)}${r.suspicious ? " ⚠" : ""}` : "nincs";
        md.push(`| ${esc(String(r.model))} | ${fmt(r.current_min as number)}–${fmt(r.current_max as number)} | ${r.proposed_min == null ? "— (csak akciós ár)" : `${fmt(r.proposed_min as number)}–${fmt(r.proposed_max as number)}`} | ${ch} | ${r.promo ? esc(String(r.promo)) : "—"} | ${r.versions} | ${r.match} | ${esc((r.documents as string[]).join("; "))} |`);
      }
      md.push("");
    }
    if (unmatched.length) {
      md.push("**Árlistában szereplő, DB-ben nem található modellek (új modell jelöltek):**", "");
      for (const u of unmatched) md.push(`- ${esc(u.name)} — ${u.price_hint ?? "ár ?"}${u.versions.length ? ` (${esc(u.versions.join(", "))})` : ""}`);
      md.push("");
    }
    if (notCovered.length) {
      md.push(`**DB-modellek, amelyek egyik talált árlistában sem szerepelnek:** ${notCovered.map((m) => `${m.name}${m.is_available ? "" : " (rejtett)"}`).join(", ")}`, "");
    }
    if (completeMissing.length) md.push(`**Teljesnek tűnő árlistából hiányzó modellek (lehetséges kifutás):** ${Array.from(new Set(completeMissing)).join(", ")}`, "");
    if (problems.length) {
      md.push("**Problémák / ellenőrizendő:**", "");
      for (const p of problems) md.push(`- ${esc(p)}`);
      md.push("");
    }
  }
  mkdirSync(dirname(outPrefix), { recursive: true });
  writeFileSync(`${outPrefix}.md`, md.join("\n"));
  writeFileSync(`${outPrefix}.json`, JSON.stringify({ generated_at: new Date().toISOString(), since, brands: json }, null, 2));
  console.log(`report → ${outPrefix}.md / .json`);
}

const fmt = (v: number | null | undefined) => (v == null ? "—" : fmtMFtHu(v));
const pct = (v: number | null) => (v == null ? "új" : `${v > 0 ? "+" : ""}${v.toFixed(1).replace(".", ",")}%`);
const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
const short = (u: string) => { try { return decodeURIComponent(u.split("/").pop() ?? u).slice(0, 70); } catch { return u.slice(-70); } };

try {
  if (cmd === "run") await run();
  else if (cmd === "report") await report(null);
  else if (cmd === "rematch") {
    const since = opt("since") ?? new Date(Date.now() - 24 * 3600_000).toISOString();
    const ids = await db()<{ id: string }[]>`select id from price_list_snapshots where status in ('parsed','applied') and fetched_at >= ${since}`;
    let changed = 0;
    for (const { id } of ids) changed += (await rematchSnapshot(id)).changed;
    console.log(`rematch: ${ids.length} snapshot, ${changed} sor változott`);
    await report(null);
  }
  else if (cmd === "dryrun") {
    const log = await run();
    writeFileSync(resolve(opt("out") ?? "../data-refresh/prices-dryrun") + ".runlog.json", JSON.stringify(log, null, 2));
    await report(log);
  } else {
    console.log("usage: price-lists.mts run|report|dryrun [--brands=a,b] [--ai=auto|always|never] [--skip-find] [--force] [--out=path]");
  }
} finally {
  await db().end({ timeout: 5 });
}
