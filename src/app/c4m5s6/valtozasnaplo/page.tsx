// Change log viewer: every insert/update/delete on the core tables, written by
// the DB audit triggers (supabase/data-refresh-tools.sql). Read-only.
export const dynamic = "force-dynamic";

import Link from "next/link";
import { CmsShell } from "@/components/cms/cms-shell";
import { db } from "@/lib/db";

type LogRow = {
  id: number;
  table_name: string;
  row_id: string | null;
  op: "INSERT" | "UPDATE" | "DELETE";
  changed_fields: string[] | null;
  old_values: Record<string, unknown> | null;
  new_values: Record<string, unknown> | null;
  change_source: string | null;
  changed_at: string;
  label: string | null;
};

const TABLE_LABEL: Record<string, string> = {
  brands: "Márka",
  models: "Modell",
  model_engine_options: "Motorváltozat",
  model_trims: "Felszereltség",
  model_photos: "Fotó",
  dealers: "Kereskedő",
  dealer_contacts: "Kapcsolattartó",
};

const SOURCE_LABEL: Record<string, string> = {
  "price-list": "Árlista eszköz",
  "model-discovery": "Modellkeresés",
  "dealer-sync": "Kereskedő-frissítés",
  "photo-collector": "Fotógyűjtő",
  "data-refresh-script": "Frissítő szkript",
  seed: "Kiinduló adat",
};
const sourceLabel = (s: string | null) =>
  !s ? "—" : SOURCE_LABEL[s] ?? (s.startsWith("db:") ? "CMS szerkesztő" : s);

const PAGE = 100;

async function load(params: { t?: string; src?: string; q?: string; p?: string }) {
  const sql = db();
  const page = Math.max(0, Number(params.p ?? 0) || 0);
  const table = params.t && TABLE_LABEL[params.t] ? params.t : null;
  const src = params.src || null;
  const rows = await sql<LogRow[]>`
    select l.*,
      coalesce(
        case l.table_name
          when 'models' then (select b.name || ' ' || m.name from models m join brands b on b.id = m.brand_id where m.id = l.row_id)
          when 'brands' then (select name from brands where id = l.row_id)
          when 'dealers' then (select d.name || ' (' || d.city || ')' from dealers d where d.id = l.row_id)
          when 'model_photos' then (select b.name || ' ' || m.name from model_photos p join models m on m.id = p.model_id join brands b on b.id = m.brand_id where p.id = l.row_id)
          when 'model_engine_options' then (select m.name || ' · ' || o.name from model_engine_options o join models m on m.id = o.model_id where o.id = l.row_id)
        end,
        coalesce(l.new_values, l.old_values)->>'name'
      ) as label
    from data_change_log l
    where (${table}::text is null or l.table_name = ${table})
      and (${src}::text is null or l.change_source = ${src} or (${src} = 'cms' and l.change_source like 'db:%'))
    order by l.changed_at desc, l.id desc
    limit ${PAGE + 1} offset ${page * PAGE}`;
  const sources = await sql<{ change_source: string; n: number }[]>`
    select change_source, count(*)::int as n from data_change_log group by 1 order by 2 desc`;
  return { rows: rows.slice(0, PAGE), hasMore: rows.length > PAGE, page, table, src, sources };
}

function fmt(v: unknown): string {
  if (v === null || v === undefined || v === "") return "∅";
  if (typeof v === "object") return JSON.stringify(v).slice(0, 120);
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return v.slice(0, 16).replace("T", " ");
  return String(v).slice(0, 160);
}

export default async function ValtozasnaploPage({
  searchParams,
}: {
  searchParams: Promise<{ t?: string; src?: string; p?: string }>;
}) {
  const sp = await searchParams;
  let data: Awaited<ReturnType<typeof load>> | null = null;
  let error: string | null = null;
  try {
    data = await load(sp);
  } catch (e) {
    error = (e as Error).message;
  }
  const qs = (o: Record<string, string | number | null | undefined>) => {
    const u = new URLSearchParams();
    const merged = { t: sp.t, src: sp.src, ...o };
    for (const [k, v] of Object.entries(merged)) if (v !== null && v !== undefined && v !== "") u.set(k, String(v));
    const s = u.toString();
    return s ? `?${s}` : "";
  };

  return (
    <CmsShell>
      <div className="cms-toolbar">
        <h1 style={{ margin: 0 }}>Változásnapló</h1>
      </div>
      <p className="lede">
        Minden módosítás nyoma — ki (melyik eszköz vagy a CMS szerkesztő) mit, mikor és mire
        változtatott a márkák, modellek, fotók és kereskedők adataiban. Semmi nem vész el: a régi
        értékek itt visszakereshetők, az árak idősorát a modellszerkesztő „Árelőzmények” blokkja mutatja.
      </p>

      {error ? (
        <div className="cms-card">
          A napló nem olvasható: <code>{error}</code>. Valószínűleg még nem futott le a{" "}
          <code>supabase/data-refresh-tools.sql</code> migráció.
        </div>
      ) : data ? (
        <>
          <div className="cms-card" style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            <span style={{ color: "#94a3b8", fontSize: 13 }}>Tábla:</span>
            <Link className={`mdisc-chip${!data.table ? " on" : ""}`} href={qs({ t: null, p: null })}>Mind</Link>
            {Object.entries(TABLE_LABEL).map(([k, l]) => (
              <Link key={k} className={`mdisc-chip${data!.table === k ? " on" : ""}`} href={qs({ t: k, p: null })}>{l}</Link>
            ))}
            <span style={{ color: "#94a3b8", fontSize: 13, marginLeft: 12 }}>Forrás:</span>
            <Link className={`mdisc-chip${!data.src ? " on" : ""}`} href={qs({ src: null, p: null })}>Mind</Link>
            {data.sources.filter((s) => !s.change_source.startsWith("db:")).map((s) => (
              <Link key={s.change_source} className={`mdisc-chip${data!.src === s.change_source ? " on" : ""}`} href={qs({ src: s.change_source, p: null })}>
                {sourceLabel(s.change_source)} ({s.n})
              </Link>
            ))}
            <Link className={`mdisc-chip${data.src === "cms" ? " on" : ""}`} href={qs({ src: "cms", p: null })}>CMS szerkesztő</Link>
          </div>

          <div className="cms-card" style={{ padding: 0, overflow: "auto" }}>
            <table className="cms-table">
              <thead>
                <tr>
                  <th style={{ width: 140 }}>Időpont</th>
                  <th>Elem</th>
                  <th style={{ width: 90 }}>Művelet</th>
                  <th>Változás</th>
                  <th style={{ width: 150 }}>Forrás</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.length === 0 && (
                  <tr><td colSpan={5} style={{ color: "#94a3b8" }}>Nincs bejegyzés.</td></tr>
                )}
                {data.rows.map((r) => (
                  <tr key={r.id}>
                    <td style={{ whiteSpace: "nowrap", color: "#94a3b8", fontSize: 13 }}>
                      {r.changed_at.slice(0, 16).replace("T", " ")}
                    </td>
                    <td>
                      <div style={{ fontSize: 12, color: "#64748b" }}>{TABLE_LABEL[r.table_name] ?? r.table_name}</div>
                      {r.table_name === "models" && r.row_id ? (
                        <Link href={`/c4m5s6/modellek/${r.row_id}`}>{r.label ?? r.row_id}</Link>
                      ) : r.table_name === "dealers" && r.row_id ? (
                        <Link href={`/c4m5s6/kereskedok/${r.row_id}`}>{r.label ?? r.row_id}</Link>
                      ) : r.table_name === "brands" && r.row_id ? (
                        <Link href={`/c4m5s6/markak/${r.row_id}`}>{r.label ?? r.row_id}</Link>
                      ) : (
                        <span>{r.label ?? r.row_id}</span>
                      )}
                    </td>
                    <td>
                      <span className={`pill ${r.op === "INSERT" ? "ok" : r.op === "DELETE" ? "err" : "warn"}`}>
                        {r.op === "INSERT" ? "új" : r.op === "DELETE" ? "törlés" : "módosítás"}
                      </span>
                    </td>
                    <td style={{ fontSize: 13 }}>
                      {r.op === "UPDATE" && r.changed_fields ? (
                        r.changed_fields.map((f) => (
                          <div key={f}>
                            <code style={{ color: "#93c5fd" }}>{f}</code>:{" "}
                            <span style={{ color: "#fca5a5", textDecoration: "line-through" }}>{fmt(r.old_values?.[f])}</span>{" "}
                            → <span style={{ color: "#86efac" }}>{fmt(r.new_values?.[f])}</span>
                          </div>
                        ))
                      ) : r.op === "DELETE" ? (
                        <span style={{ color: "#94a3b8" }}>A teljes régi rekord megőrizve a naplóban.</span>
                      ) : (
                        <span style={{ color: "#94a3b8" }}>Új rekord létrehozva.</span>
                      )}
                    </td>
                    <td style={{ fontSize: 13 }}>{sourceLabel(r.change_source)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
            {data.page > 0 && <Link className="cms-btn ghost" href={qs({ p: data.page - 1 })}>← Újabbak</Link>}
            {data.hasMore && <Link className="cms-btn ghost" href={qs({ p: data.page + 1 })}>Régebbiek →</Link>}
          </div>
        </>
      ) : null}
    </CmsShell>
  );
}
