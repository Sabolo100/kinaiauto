// Markdown report of one sync run (dry-run report / editor hand-off).
import "server-only";
import { db } from "@/lib/db";
import { dealerContacts } from "./contacts";
import type { DealerRow, FieldDiff, ParsedDealer } from "./types";

type Cand = {
  id: string; kind: string; status: string; brand_id: string; reason: string | null;
  payload: Record<string, unknown> & { record?: ParsedDealer; suggestions?: { name: string; city: string; score: number }[] };
  diff: Record<string, FieldDiff>; dealer_id: string | null;
};

const esc = (s: unknown) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
const fmt = (v: unknown): string => {
  if (v == null || v === "") return "—";
  if (Array.isArray(v)) return v.length ? v.join(", ") : "—";
  if (typeof v === "object") {
    const o = v as { lat?: number; lng?: number };
    if (o.lat != null) return `${o.lat}, ${o.lng}`;
    return JSON.stringify(v);
  }
  return String(v);
};

export async function buildRunReport(runId: string): Promise<string> {
  const sql = db();
  const [run] = await sql<{ id: string; started_at: string; finished_at: string | null; status: string; brand_ids: string[]; stats: Record<string, unknown> }[]>`
    select * from dealer_sync_runs where id = ${runId}`;
  if (!run) throw new Error("Ismeretlen futás");
  const brands = await sql<{ id: string; name: string }[]>`select id, name from brands where id in ${sql(run.brand_ids.length ? run.brand_ids : ["00000000-0000-0000-0000-000000000000"])} order by name`;
  const logs = await sql<{ brand_id: string; url: string; parser: string; status: string; records_found: number; expected_count: number | null; summary: string; error: string | null }[]>`
    select brand_id, url, parser, status, records_found, expected_count, summary, error from dealer_source_logs where run_id = ${runId} order by created_at`;
  const cands = await sql<Cand[]>`
    select * from dealer_candidates where run_id = ${runId} and status in ('pending','deferred') order by kind, created_at`;
  const dealers = await sql<DealerRow[]>`select * from dealers where brand_id in ${sql(brands.map((b) => b.id).concat("00000000-0000-0000-0000-000000000000"))}`;
  const notes = (run.stats?.brandNotes ?? {}) as Record<string, string>;
  const autoChecked = Number(run.stats?.autoChecked ?? 0);

  const L: string[] = [];
  L.push(`# Kereskedő-frissítés — futási jelentés`);
  L.push("");
  L.push(`- Futás: \`${run.id}\` · indítva ${String(run.started_at).slice(0, 19).replace("T", " ")} · állapot: **${run.status}**`);
  L.push(`- Források: ${logs.length} · automatikusan „ellenőrzött”-re állított egyező kereskedők: ${autoChecked}`);
  const kindCount = (k: string) => cands.filter((c) => c.kind === k).length;
  L.push(`- Nyitott jelöltek: új ${kindCount("new")} · módosítás ${kindCount("update")} · ütközés ${kindCount("conflict")} · hiányzó ${kindCount("missing")} · darabszám-eltérés ${kindCount("count_gap")} · forráshiba ${kindCount("parser_error")}`);
  L.push("");
  L.push(`## Összesítő márkánként`);
  L.push("");
  L.push(`| Márka | Források (státusz) | Kiolvasott | Aktív a DB-ben | Új | Módosult | Ütközés | Hiányzó | Darabszám-eltérés | Hiba |`);
  L.push(`|---|---|---|---|---|---|---|---|---|---|`);
  for (const b of brands) {
    const bl = logs.filter((l) => l.brand_id === b.id);
    const bc = cands.filter((c) => c.brand_id === b.id);
    const active = dealers.filter((d) => d.brand_id === b.id && d.is_active && !d.archived_at).length;
    const n = (k: string) => bc.filter((c) => c.kind === k).length;
    L.push(`| ${esc(b.name)} | ${bl.map((l) => `${l.parser}: ${l.status}`).join("; ") || "—"} | ${bl.reduce((a, l) => a + l.records_found, 0)}${bl.some((l) => l.expected_count) ? ` (jelzett ${Math.max(...bl.map((l) => l.expected_count ?? 0))})` : ""} | ${active} | ${n("new")} | ${n("update")} | ${n("conflict")} | ${n("missing")} | ${n("count_gap")} | ${n("parser_error")} |`);
  }
  L.push("");

  for (const b of brands) {
    const bl = logs.filter((l) => l.brand_id === b.id);
    const bc = cands.filter((c) => c.brand_id === b.id);
    const byId = new Map(dealers.map((d) => [d.id, d]));
    L.push(`## ${b.name}`);
    L.push("");
    L.push(`**Források**`);
    for (const l of bl) {
      L.push(`- \`${l.parser}\` ${l.url} → **${l.status}**, ${l.records_found} rekord${l.expected_count ? ` (az oldal szerint ${l.expected_count})` : ""}. ${esc(l.summary)}${l.error ? ` — Hiba: ${esc(l.error)}` : ""}`);
    }
    if (!bl.length) L.push(`- (nincs aktív forrás)`);
    if (notes[b.id]) L.push(`- _${notes[b.id]}_`);
    L.push("");
    const news = bc.filter((c) => c.kind === "new");
    if (news.length) {
      L.push(`**Új kereskedők (${news.length})**`);
      L.push("");
      L.push(`| Név (forrás szerint) | Város | Cím | Telefon | E-mail | Hasonló meglévő |`);
      L.push(`|---|---|---|---|---|---|`);
      for (const c of news) {
        const r = c.payload.record!;
        const sim = (c.payload.suggestions ?? []).map((s) => `${s.name} (${s.city}, ${s.score})`).join("; ");
        L.push(`| ${esc(r.name)} | ${esc(r.city)} | ${esc(r.fullAddress)} | ${esc(r.phones.join(", "))} | ${esc(r.emails.join(", "))} | ${esc(sim) || "—"} |`);
      }
      L.push("");
    }
    const changed = bc.filter((c) => c.kind === "update" || c.kind === "conflict");
    if (changed.length) {
      L.push(`**Módosult kereskedők (${changed.length})**`);
      L.push("");
      for (const c of changed) {
        const d = c.dealer_id ? byId.get(c.dealer_id) : null;
        L.push(`- **${esc(d?.name ?? c.payload.dealer_name)}** (${esc(d?.city)})${c.kind === "conflict" ? " — ⚠ kézzel védett mező" : ""} · egyezés: ${String(c.payload.match_rule ?? "")}; forrás neve: ${esc(c.payload.record?.name)}`);
        for (const [f, v] of Object.entries(c.diff)) L.push(`  - ${f}: ${esc(fmt(v.old))} → ${esc(fmt(v.new))}`);
      }
      L.push("");
    }
    const missing = bc.filter((c) => c.kind === "missing");
    if (missing.length) {
      L.push(`**Hiányzó kereskedők — a DB-ben aktív, a hivatalos forrásban nincs (${missing.length})** — archiválási javaslat, csak jóváhagyással`);
      L.push("");
      for (const c of missing) {
        const d = c.dealer_id ? byId.get(c.dealer_id) : null;
        const ct = d ? dealerContacts(d) : null;
        L.push(`- ${esc(d?.name ?? c.payload.dealer_name)} — ${esc(d?.zip_code)} ${esc(d?.city)}, ${esc(d?.street)}${ct?.emails[0] ? ` (${ct.emails[0]})` : ""}`);
      }
      L.push("");
    }
    for (const c of bc.filter((x) => x.kind === "count_gap")) L.push(`- **Darabszám-eltérés:** ${esc(c.reason)}`);
    for (const c of bc.filter((x) => x.kind === "parser_error")) L.push(`- **Forráshiba / adapter kell:** ${esc(c.reason)}`);
    if (!bc.length) L.push(`_Nincs nyitott jelölt — minden egyezik vagy már döntés született._`);
    L.push("");
  }
  return L.join("\n");
}
