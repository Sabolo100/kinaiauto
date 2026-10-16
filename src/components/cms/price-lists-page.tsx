"use client";

// Price-list tool — brand table (/c4m5s6/arlistak).
// All long work is driven from here as a loop of short requests (one brand per
// "find", one document per "fetch") so no request hits a serverless timeout.
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ChevronDown, ChevronRight, Download, ExternalLink, FileText, Globe, Loader2, Play, Plus, RefreshCw, Search, Square, Upload, X,
} from "lucide-react";

type BrandOverview = {
  id: string; name: string; slug: string; importer_site: string | null;
  models: number; sources: number; last_checked: string | null;
  last_snapshot: { id: string; status: string; fetched_at: string; error: string | null } | null;
  to_review: number; pending_items: number;
};
type SourceRow = {
  id: string; url: string; kind: string; label: string | null; is_active: boolean; found_by: string | null;
  last_checked_at: string | null; last_status: string | null; last_error: string | null;
};
type SnapshotListRow = {
  id: string; source_id: string | null; document_url: string; title: string | null; valid_from: string | null;
  status: string; error: string | null; fetched_at: string; storage_path: string | null;
  items: number; matched: number; pending: number; same_as: string | null;
};
type BrandDetail = {
  brand: { id: string; name: string; slug: string; importer_site: string | null };
  sources: SourceRow[]; snapshots: SnapshotListRow[]; uncovered: { id: string; name: string; is_available: boolean }[];
};
type Busy = { stage: string; done?: number; total?: number };

export const STATUS_LABEL: Record<string, [string, string]> = {
  parsed: ["Ellenőrzésre vár", "warn"],
  applied: ["Alkalmazva", "ok"],
  unchanged: ["Változatlan", "muted"],
  error: ["Hiba", "err"],
  dismissed: ["Elvetve", "muted"],
  fetched: ["Letöltve", "info"],
};

export function safeHref(u: string | null | undefined): string | undefined {
  if (!u) return undefined;
  try {
    const x = new URL(u);
    return x.protocol === "http:" || x.protocol === "https:" ? x.toString() : undefined;
  } catch {
    return undefined;
  }
}
export function fmtDT(d: string | null | undefined): string {
  if (!d) return "—";
  const t = Date.parse(d);
  if (Number.isNaN(t)) return d;
  return new Date(t).toLocaleString("hu-HU", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}
function shortUrl(u: string): string {
  try {
    const x = new URL(u);
    const file = decodeURIComponent(x.pathname.split("/").filter(Boolean).pop() ?? "");
    return `${x.hostname.replace(/^www\./, "")}/…/${file || ""}`.slice(0, 90);
  } catch {
    return u.slice(0, 90);
  }
}

async function postJson<T = Record<string, unknown>>(url: string, body: unknown): Promise<T & { error?: string }> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok && !j.error) j.error = `HTTP ${res.status}`;
  return j;
}

export function PriceListsPage() {
  const [brands, setBrands] = useState<BrandOverview[]>([]);
  const [hasAi, setHasAi] = useState(true);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, BrandDetail>>({});
  const [busy, setBusy] = useState<Record<string, Busy>>({});
  const [msg, setMsg] = useState<Record<string, string>>({});
  const [aiAlways, setAiAlways] = useState(false);
  const [runAll, setRunAll] = useState<{ i: number; n: number; brand: string } | null>(null);
  const stopRef = useRef(false);
  const [addFor, setAddFor] = useState<BrandOverview | null>(null);

  const loadOverview = useCallback(async () => {
    try {
      const j = await (await fetch("/api/cms/price-lists", { cache: "no-store" })).json();
      setBrands(j.brands ?? []);
      setHasAi(j.hasAi !== false);
    } catch {}
    setLoading(false);
  }, []);
  const loadDetail = useCallback(async (brandId: string) => {
    try {
      const j = await (await fetch(`/api/cms/price-lists/brands/${brandId}`, { cache: "no-store" })).json();
      if (!j.error) setDetails((d) => ({ ...d, [brandId]: j }));
      return j as BrandDetail;
    } catch {
      return null;
    }
  }, []);
  useEffect(() => { loadOverview(); }, [loadOverview]);

  const setB = (id: string, b: Busy | null) => setBusy((x) => { const n = { ...x }; if (b) n[id] = b; else delete n[id]; return n; });
  const say = (id: string, m: string) => setMsg((x) => ({ ...x, [id]: m }));

  async function findFor(b: BrandOverview) {
    setB(b.id, { stage: "Árlista keresése…" });
    const j = await postJson<{ found: number; inserted: number; usedAi: boolean; aiNote: string | null; log: string[] }>(
      "/api/cms/price-lists/find", { brandId: b.id, useAi: aiAlways ? "always" : "auto" });
    say(b.id, j.error ? `Keresési hiba: ${j.error}` : `${j.found} jelölt (${j.inserted} új forrás)${j.usedAi ? " · AI-kereséssel" : ""}${j.aiNote ? ` — ${j.aiNote}` : ""}`);
    setB(b.id, null);
    await Promise.all([loadDetail(b.id), loadOverview()]);
  }

  async function fetchFor(b: BrandOverview) {
    const d = await loadDetail(b.id);
    const active = (d?.sources ?? []).filter((s) => s.is_active);
    if (!active.length) { say(b.id, "Nincs aktív forrás — előbb futtasd az „Árlista keresése” lépést, vagy adj hozzá URL-t / PDF-et."); return; }
    let parsed = 0, unchanged = 0, errors = 0;
    for (let i = 0; i < active.length; i++) {
      if (stopRef.current) break;
      setB(b.id, { stage: "Letöltés és feldolgozás", done: i, total: active.length });
      const j = await postJson<{ status: string }>("/api/cms/price-lists/fetch", { sourceId: active[i].id });
      if (j.error || j.status === "error") errors++; else if (j.status === "unchanged") unchanged++; else parsed++;
    }
    say(b.id, `${parsed} új feldolgozás, ${unchanged} változatlan, ${errors} hiba`);
    setB(b.id, null);
    await Promise.all([loadDetail(b.id), loadOverview()]);
  }

  async function runAllBrands() {
    stopRef.current = false;
    for (let i = 0; i < brands.length; i++) {
      if (stopRef.current) break;
      const b = brands[i];
      setRunAll({ i, n: brands.length, brand: b.name });
      await findFor(b);
      if (stopRef.current) break;
      await fetchFor(b);
    }
    setRunAll(null);
    stopRef.current = false;
  }

  async function toggleSource(brandId: string, s: SourceRow) {
    await fetch(`/api/cms/price-lists/sources/${s.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ is_active: !s.is_active }),
    });
    await Promise.all([loadDetail(brandId), loadOverview()]);
  }
  async function fetchOne(brandId: string, s: SourceRow, force = false) {
    setB(brandId, { stage: "Dokumentum feldolgozása…" });
    const j = await postJson<{ status: string; snapshotId: string | null; error?: string }>("/api/cms/price-lists/fetch", { sourceId: s.id, force });
    say(brandId, j.error ? `Hiba: ${j.error}` : `Eredmény: ${STATUS_LABEL[j.status]?.[0] ?? j.status}`);
    setB(brandId, null);
    await Promise.all([loadDetail(brandId), loadOverview()]);
  }

  function toggleOpen(id: string) {
    setOpen((o) => (o === id ? null : id));
    if (!details[id]) loadDetail(id);
  }

  const anyBusy = Object.keys(busy).length > 0 || !!runAll;

  return (
    <div className="pl-wrap">
      <div className="cms-card pl-toolbar">
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          {runAll ? (
            <button type="button" className="cms-btn danger" onClick={() => { stopRef.current = true; }}>
              <Square size={13} /> Leállítás
            </button>
          ) : (
            <button type="button" className="cms-btn primary" onClick={runAllBrands} disabled={anyBusy || brands.length === 0}>
              <Play size={14} /> Minden márka: keresés + feldolgozás
            </button>
          )}
          <label title="Az AI webes keresés akkor is fut, ha a weboldal-bejárás talált árlistát (lassabb, kis költség).">
            <input type="checkbox" checked={aiAlways} onChange={(e) => setAiAlways(e.target.checked)} disabled={!hasAi} />
            AI-keresés minden márkánál
          </label>
          {runAll && (
            <span className="pl-progress">
              <Loader2 size={13} className="tls-spinner" /> {runAll.i + 1}/{runAll.n} — {runAll.brand}
            </span>
          )}
        </div>
        <button type="button" className="cms-btn ghost" onClick={() => { loadOverview(); if (open) loadDetail(open); }}>
          <RefreshCw size={13} /> Frissítés
        </button>
      </div>
      {!hasAi && (
        <div className="pl-notice warn">Nincs OPENAI_API_KEY — a feldolgozás (AI-kinyerés) és az AI-keresés nem működik.</div>
      )}

      <div className="cms-card" style={{ padding: 0, overflow: "hidden" }}>
        {loading ? (
          <div style={{ padding: 20 }} className="pl-muted">Betöltés…</div>
        ) : (
          <table className="cms-table">
            <thead>
              <tr>
                <th>Márka</th>
                <th style={{ width: 90 }}>Modellek</th>
                <th style={{ width: 90 }}>Források</th>
                <th>Utolsó ellenőrzés</th>
                <th>Utolsó árlista</th>
                <th style={{ width: 120 }}>Függő</th>
                <th style={{ width: 300, textAlign: "right" }}>Művelet</th>
              </tr>
            </thead>
            <tbody>
              {brands.map((b) => {
                const isOpen = open === b.id;
                const bz = busy[b.id];
                const st = b.last_snapshot ? STATUS_LABEL[b.last_snapshot.status] ?? [b.last_snapshot.status, "muted"] : null;
                const d = details[b.id];
                return (
                  <Fragment key={b.id}>
                    <tr className={`pl-brand-row${isOpen ? " open" : ""}`} onClick={() => toggleOpen(b.id)}>
                      <td>
                        <span className="pl-brand-name">
                          {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                          {b.name}
                        </span>
                        <div className="pl-muted">{b.importer_site ?? "—"}</div>
                      </td>
                      <td>{b.models}</td>
                      <td>{b.sources}</td>
                      <td className="pl-small">{fmtDT(b.last_checked)}</td>
                      <td>{st ? <span className={`pl-pill ${st[1]}`}>{st[0]}</span> : <span className="pl-muted">még nincs</span>}</td>
                      <td>
                        {b.to_review > 0 ? (
                          <span className="pl-pill warn" title="Ellenőrzésre váró árlisták / párosított tételek">{b.to_review} lista · {b.pending_items} tétel</span>
                        ) : <span className="pl-muted">—</span>}
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <div className="pl-row-actions">
                          {bz ? (
                            <span className="pl-progress">
                              <Loader2 size={13} className="tls-spinner" />
                              {bz.stage}{bz.total ? ` ${bz.done ?? 0}/${bz.total}` : ""}
                            </span>
                          ) : (
                            <>
                              <button type="button" className="cms-btn ghost" disabled={anyBusy} onClick={() => findFor(b)} title="Hivatalos oldal bejárása + (szükség esetén) AI-keresés">
                                <Search size={12} /> Árlista keresése
                              </button>
                              <button type="button" className="cms-btn primary" disabled={anyBusy} onClick={() => fetchFor(b)}>
                                <Download size={12} /> Letöltés és feldolgozás
                              </button>
                              <button type="button" className="cms-btn ghost" disabled={anyBusy} onClick={() => setAddFor(b)} title="URL vagy PDF hozzáadása">
                                <Plus size={12} />
                              </button>
                            </>
                          )}
                        </div>
                        {msg[b.id] && <div className="pl-muted" style={{ textAlign: "right", marginTop: 4 }}>{msg[b.id]}</div>}
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="pl-panel">
                        <td colSpan={7}>
                          {!d ? (
                            <div className="pl-panel-inner pl-muted">Betöltés…</div>
                          ) : (
                            <BrandPanel
                              d={d}
                              disabled={anyBusy}
                              onToggle={(s) => toggleSource(b.id, s)}
                              onFetch={(s, force) => fetchOne(b.id, s, force)}
                            />
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {addFor && (
        <AddDocumentModal
          brand={addFor}
          onClose={() => setAddFor(null)}
          onDone={async (m) => {
            say(addFor.id, m);
            setOpen(addFor.id);
            await Promise.all([loadDetail(addFor.id), loadOverview()]);
          }}
        />
      )}
    </div>
  );
}

function BrandPanel({ d, disabled, onToggle, onFetch }: {
  d: BrandDetail; disabled: boolean;
  onToggle: (s: SourceRow) => void; onFetch: (s: SourceRow, force: boolean) => void;
}) {
  const latestBySource = new Map<string, SnapshotListRow>();
  for (const s of d.snapshots) if (s.source_id && !latestBySource.has(s.source_id)) latestBySource.set(s.source_id, s);
  return (
    <div className="pl-panel-inner">
      <div>
        <h3>Források ({d.sources.filter((s) => s.is_active).length} aktív)</h3>
        {d.sources.length === 0 ? (
          <div className="pl-muted">Még nincs forrás. Futtasd az „Árlista keresése” lépést, vagy adj hozzá URL-t / PDF-et a + gombbal.</div>
        ) : (
          <table className="pl-sub-table">
            <thead>
              <tr><th>Dokumentum</th><th>Típus</th><th>Utolsó eredmény</th><th style={{ textAlign: "right" }}>Művelet</th></tr>
            </thead>
            <tbody>
              {d.sources.map((s) => {
                const snap = latestBySource.get(s.id);
                const st = s.last_status ? STATUS_LABEL[s.last_status] ?? [s.last_status, "muted"] : null;
                return (
                  <tr key={s.id} className={s.is_active ? "" : "off"}>
                    <td>
                      <div>{s.label ?? "—"}</div>
                      <a className="pl-url pl-small" href={safeHref(s.url)} target="_blank" rel="noopener noreferrer">
                        {shortUrl(s.url)} <ExternalLink size={10} />
                      </a>
                    </td>
                    <td className="pl-small">
                      {s.kind === "pdf" ? <FileText size={12} /> : <Globe size={12} />} {s.kind} · {s.found_by ?? "?"}
                    </td>
                    <td className="pl-small">
                      {st ? <span className={`pl-pill ${st[1]}`}>{st[0]}</span> : <span className="pl-muted">nem ellenőrzött</span>}
                      {s.last_checked_at && <div className="pl-muted">{fmtDT(s.last_checked_at)}</div>}
                      {s.last_error && <div className="pl-err">{s.last_error}</div>}
                      {snap && <Link className="pl-url" href={`/c4m5s6/arlistak/${snap.same_as ?? snap.id}`}>megnyitás →</Link>}
                    </td>
                    <td>
                      <div className="pl-row-actions">
                        {s.is_active && (
                          <button type="button" className="cms-btn ghost pl-btn-sm" disabled={disabled} onClick={() => onFetch(s, false)} title="Letöltés és feldolgozás (változatlan fájlnál nincs AI-költség)">
                            <Download size={11} />
                          </button>
                        )}
                        {s.is_active && s.last_status && (
                          <button type="button" className="cms-btn ghost pl-btn-sm" disabled={disabled} onClick={() => onFetch(s, true)} title="Újrafeldolgozás akkor is, ha a fájl nem változott">
                            <RefreshCw size={11} />
                          </button>
                        )}
                        <button type="button" className="cms-btn ghost pl-btn-sm" disabled={disabled} onClick={() => onToggle(s)}>
                          {s.is_active ? "Kikapcsolás" : "Bekapcsolás"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <div>
        <h3>Feldolgozott árlisták</h3>
        {d.snapshots.length === 0 ? (
          <div className="pl-muted">Még nincs feldolgozott dokumentum.</div>
        ) : (
          <table className="pl-sub-table">
            <thead>
              <tr><th>Dokumentum</th><th>Állapot</th><th>Tételek</th><th>Letöltve</th><th /></tr>
            </thead>
            <tbody>
              {d.snapshots.slice(0, 25).map((s) => {
                const st = STATUS_LABEL[s.status] ?? [s.status, "muted"];
                return (
                  <tr key={s.id}>
                    <td>
                      <div>{s.title ?? shortUrl(s.document_url)}</div>
                      {s.valid_from && <div className="pl-muted">érvényes {s.valid_from.replace(/-/g, ".")}-tól</div>}
                      {s.error && <div className="pl-err">{s.error}</div>}
                    </td>
                    <td><span className={`pl-pill ${st[1]}`}>{st[0]}</span></td>
                    <td className="pl-small">
                      {s.status === "unchanged" ? "—" : `${s.items} (${s.matched} párosítva${s.pending ? `, ${s.pending} függő` : ""})`}
                    </td>
                    <td className="pl-small">{fmtDT(s.fetched_at)}</td>
                    <td style={{ textAlign: "right" }}>
                      <Link className="pl-url pl-small" href={`/c4m5s6/arlistak/${s.same_as ?? s.id}`}>
                        {s.status === "parsed" ? "Ellenőrzés →" : "Megnyitás →"}
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {d.uncovered.length > 0 && (
        <div className="pl-notice warn">
          <strong>Egyik aktuális árlistában sem szereplő modellek:</strong>{" "}
          {d.uncovered.map((m) => `${m.name}${m.is_available ? "" : " (rejtett)"}`).join(", ")}
          <div className="pl-small" style={{ marginTop: 4 }}>
            Lehet, hogy hiányzik egy forrás (adj hozzá URL-t / PDF-et), vagy a modell kifutott — az archiválásról a modellszerkesztőben dönts.
          </div>
        </div>
      )}
    </div>
  );
}

function AddDocumentModal({ brand, onClose, onDone }: {
  brand: BrandOverview; onClose: () => void; onDone: (msg: string) => void;
}) {
  const [tab, setTab] = useState<"url" | "pdf">("url");
  const [url, setUrl] = useState("");
  const [origin, setOrigin] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<{ status: string; snapshotId: string | null; error?: string } | null>(null);

  async function submit() {
    setErr(null);
    setResult(null);
    setBusy(true);
    try {
      let j: { status: string; snapshotId: string | null; error?: string };
      if (tab === "url") {
        if (!/^https?:\/\//i.test(url.trim())) throw new Error("Adj meg egy http(s) URL-t.");
        j = await postJson("/api/cms/price-lists/fetch", { brandId: brand.id, url: url.trim() });
      } else {
        if (!file) throw new Error("Válassz egy PDF fájlt.");
        if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") throw new Error("Csak PDF tölthető fel.");
        const ps = await (await fetch(`/api/cms/price-lists/presign?brandId=${brand.id}&filename=${encodeURIComponent(file.name)}`)).json();
        if (!ps.signedUrl) throw new Error(ps.error ?? "Feltöltési URL hiba");
        const put = await fetch(ps.signedUrl, { method: "PUT", headers: { "Content-Type": "application/pdf" }, body: file });
        if (!put.ok) throw new Error(`Feltöltés sikertelen (${put.status})`);
        j = await postJson("/api/cms/price-lists/fetch", {
          brandId: brand.id, storagePath: ps.path, filename: file.name, originUrl: origin.trim() || null,
        });
      }
      if (j.error && !j.snapshotId) throw new Error(j.error);
      setResult(j);
      onDone(`Kézi dokumentum: ${STATUS_LABEL[j.status]?.[0] ?? j.status}${j.error ? ` — ${j.error}` : ""}`);
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  }

  return (
    <div className="pl-modal-overlay" onClick={onClose}>
      <div className="pl-modal" onClick={(e) => e.stopPropagation()}>
        <div className="pl-modal-head">
          <strong>{brand.name} — árlista hozzáadása</strong>
          <button type="button" className="tls-job-close" onClick={onClose}><X size={15} /></button>
        </div>
        <div className="pl-tabs">
          <button type="button" className={tab === "url" ? "on" : ""} onClick={() => setTab("url")}><Globe size={12} /> URL</button>
          <button type="button" className={tab === "pdf" ? "on" : ""} onClick={() => setTab("pdf")}><Upload size={12} /> PDF feltöltés</button>
        </div>
        <div className="cms-form" style={{ maxWidth: "none" }}>
          {tab === "url" ? (
            <label><span>Árlista URL (PDF vagy árakat tartalmazó oldal)</span>
              <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…/arlista.pdf" />
            </label>
          ) : (
            <>
              <label><span>PDF fájl</span>
                <input type="file" accept="application/pdf,.pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
              </label>
              <label><span>Honnan származik? (URL, opcionális)</span>
                <input value={origin} onChange={(e) => setOrigin(e.target.value)} placeholder="https://… (a modellek forrás-URL-jéhez)" />
              </label>
            </>
          )}
          {err && <div className="err">{err}</div>}
          {result && (
            <div className={result.status === "error" ? "err" : "ok"}>
              {STATUS_LABEL[result.status]?.[0] ?? result.status}{result.error ? ` — ${result.error}` : ""}{" "}
              {result.snapshotId && <Link href={`/c4m5s6/arlistak/${result.snapshotId}`} style={{ color: "inherit" }}>megnyitás →</Link>}
            </div>
          )}
          <div className="cms-actions">
            <button type="button" className="cms-btn primary" onClick={submit} disabled={busy}>
              {busy ? <Loader2 size={13} className="tls-spinner" /> : <Download size={13} />}
              {busy ? "Feldolgozás… (akár 1 perc)" : "Letöltés és feldolgozás"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
