"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronRight, FileText, Loader2, Play } from "lucide-react";
import { api, fmtDate, PARSER_LABEL, safeHref, STATUS_PILL, type Brand } from "./shared";

type Unit = { key: string; source_ids: string[]; url: string; parser: string; brands: string[]; label: string | null };
type UnitResult = { source_id: string; brand: string; status: string; records: number; expected: number | null; summary: string; error?: string; candidates: Record<string, number>; autoChecked: number };
type Run = { id: string; status: string; started_at: string; finished_at: string | null; stats: Record<string, unknown>; log_count: number; error: string | null };
type Log = { id: number; brand_name: string; url: string; parser: string; status: string; records_found: number; expected_count: number | null; summary: string; error: string | null; created_at: string };

export function RunTab({ brands, onDone, onReview }: { brands: Brand[]; onDone: () => void; onReview: () => void }) {
  const [withSource, setWithSource] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [force, setForce] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; current: string; results: (UnitResult & { url: string; parser: string })[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runs, setRuns] = useState<Run[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [logs, setLogs] = useState<Record<string, Log[]>>({});

  const loadRuns = useCallback(async () => {
    try {
      const r = await api<{ runs: Run[] }>("/api/cms/dealer-sync/run");
      setRuns(r.runs);
    } catch {}
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const r = await api<{ sources: { brand_id: string; is_active: boolean }[] }>("/api/cms/dealer-sync/sources");
        const ids = new Set(r.sources.filter((s) => s.is_active).map((s) => s.brand_id));
        setWithSource(ids);
        setSelected(new Set(ids));
      } catch {}
      loadRuns();
    })();
  }, [loadRuns]);

  function toggle(id: string) {
    setSelected((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  async function start() {
    if (running || selected.size === 0) return;
    setRunning(true);
    setError(null);
    try {
      const { run_id, units } = await api<{ run_id: string; units: Unit[] }>("/api/cms/dealer-sync/run", { json: { brand_ids: [...selected] } });
      const results: (UnitResult & { url: string; parser: string })[] = [];
      setProgress({ done: 0, total: units.length, current: units[0]?.brands.join(" / ") ?? "", results });
      // One unit per request: short requests, no serverless timeouts; a failing source does not stop the run.
      for (let i = 0; i < units.length; i++) {
        const u = units[i];
        setProgress({ done: i, total: units.length, current: `${u.brands.join(" / ")} — ${u.url}`, results: [...results] });
        try {
          const r = await api<{ results: UnitResult[] }>(`/api/cms/dealer-sync/run/${run_id}`, { json: { source_ids: u.source_ids, force } });
          results.push(...r.results.map((x) => ({ ...x, url: u.url, parser: u.parser })));
        } catch (e) {
          results.push({ source_id: u.source_ids[0], brand: u.brands.join(" / "), status: "error", records: 0, expected: null, summary: "", error: (e as Error).message, candidates: {}, autoChecked: 0, url: u.url, parser: u.parser });
        }
      }
      setProgress({ done: units.length, total: units.length, current: "Összesítés (hiányzó kereskedők, darabszámok, validáció)…", results: [...results] });
      await api(`/api/cms/dealer-sync/run/${run_id}/finalize`, { json: {} });
      setProgress({ done: units.length, total: units.length, current: "Kész", results });
      onDone();
      loadRuns();
    } catch (e) {
      setError((e as Error).message);
    }
    setRunning(false);
  }

  async function toggleRun(id: string) {
    if (open === id) return setOpen(null);
    setOpen(id);
    if (!logs[id]) {
      try {
        const r = await api<{ logs: Log[] }>(`/api/cms/dealer-sync/run/${id}`);
        setLogs((p) => ({ ...p, [id]: r.logs }));
      } catch {}
    }
  }

  const sumCandidates = (r: UnitResult[]) =>
    r.reduce<Record<string, number>>((acc, x) => {
      for (const [k, v] of Object.entries(x.candidates)) acc[k] = (acc[k] ?? 0) + v;
      return acc;
    }, {});

  return (
    <div>
      <div className="cms-card">
        <div className="dsync-row">
          <strong className="dsync-grow">Márkák</strong>
          <button className="cms-btn ghost" onClick={() => setSelected(selected.size === withSource.size ? new Set() : new Set(withSource))}>
            {selected.size === withSource.size ? "Egyik sem" : "Mind"}
          </button>
        </div>
        <div className="dsync-chips">
          {brands.map((b) => (
            <button key={b.id} className={`dsync-chip ${selected.has(b.id) ? "on" : ""}`} disabled={!withSource.has(b.id) || running} onClick={() => toggle(b.id)} title={withSource.has(b.id) ? "" : "Nincs aktív forrás"}>
              {b.name}
            </button>
          ))}
        </div>
        <div className="dsync-row">
          <button className="cms-btn primary" disabled={running || selected.size === 0} onClick={start}>
            {running ? <Loader2 size={14} className="spin" /> : <Play size={14} />} Frissítés indítása
          </button>
          <label className="dsync-small">
            <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} disabled={running} /> változatlan oldalt is újraelemez (LLM)
          </label>
          <span className="dsync-muted">Semmi nem kerül élesbe jóváhagyás nélkül; csak a pontosan egyező kereskedők „utolsó ellenőrzés” dátuma frissül.</span>
        </div>
        {error && <div className="dsync-msg err">{error}</div>}
        {progress && (
          <div style={{ marginTop: 12 }}>
            <div className="dsync-small">{progress.done}/{progress.total} forrás · {progress.current}</div>
            <div className="dsync-bar"><div style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} /></div>
            {progress.results.length > 0 && (
              <table className="dsync-table">
                <thead><tr><th>Márka</th><th>Forrás</th><th>Státusz</th><th>Rekord</th><th>Jelöltek</th></tr></thead>
                <tbody>
                  {progress.results.map((r, i) => (
                    <tr key={i}>
                      <td>{r.brand}</td>
                      <td className="url"><span className="dsync-pill muted">{r.parser}</span> <span className="dsync-small">{r.url}</span><div className="dsync-muted">{r.summary}</div></td>
                      <td><span className={`dsync-pill ${STATUS_PILL[r.status] ?? "muted"}`}>{r.status}</span>{r.error && <div className="dsync-small" style={{ color: "#fca5a5" }}>{r.error}</div>}</td>
                      <td>{r.records}{r.expected ? ` / ${r.expected}` : ""}</td>
                      <td className="dsync-small">{Object.entries(r.candidates).map(([k, v]) => `${k}: ${v}`).join(", ") || "—"}{r.autoChecked ? ` · ellenőrizve: ${r.autoChecked}` : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {!running && progress.done === progress.total && (
              <div className="dsync-row" style={{ marginTop: 10 }}>
                <span className="dsync-small">
                  Összesen: {Object.entries(sumCandidates(progress.results)).map(([k, v]) => `${k} ${v}`).join(", ") || "nincs új jelölt a forrásokból"} (+ a hiányzó kereskedők az összesítésből)
                </span>
                <button className="cms-btn" onClick={onReview}>Felülvizsgálat →</button>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="cms-card" style={{ padding: 0 }}>
        <div className="dsync-brand-head">Korábbi futások</div>
        {runs.length === 0 && <div className="dsync-msg">Még nem volt futás.</div>}
        {runs.map((r) => (
          <div key={r.id} className="dsync-cand">
            <div className="dsync-row">
              <button className="cms-btn ghost" onClick={() => toggleRun(r.id)}>{open === r.id ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</button>
              <span>{fmtDate(r.started_at)}</span>
              <span className={`dsync-pill ${STATUS_PILL[r.status] ?? "muted"}`}>{r.status}</span>
              <span className="dsync-small">
                {r.log_count} forrásnapló · jelöltek: {Object.entries((r.stats?.candidates as Record<string, number>) ?? {}).map(([k, v]) => `${k} ${v}`).join(", ") || "—"}
                {r.stats?.autoChecked ? ` · ellenőrizve: ${String(r.stats.autoChecked)}` : ""}
              </span>
              <span className="dsync-grow" />
              <a className="cms-btn ghost" href={`/api/cms/dealer-sync/run/${r.id}/report`}><FileText size={13} /> Jelentés (.md)</a>
            </div>
            {open === r.id && (
              <table className="dsync-table" style={{ marginTop: 8 }}>
                <thead><tr><th>Idő</th><th>Márka</th><th>Forrás</th><th>Státusz</th><th>Rekord</th><th>Összegzés</th></tr></thead>
                <tbody>
                  {(logs[r.id] ?? []).map((l) => (
                    <tr key={l.id}>
                      <td className="dsync-small">{fmtDate(l.created_at)}</td>
                      <td>{l.brand_name}</td>
                      <td className="url"><span className="dsync-pill muted">{PARSER_LABEL[l.parser] ?? l.parser}</span> <a className="dsync-small" href={safeHref(l.url)} target="_blank" rel="noreferrer noopener">{l.url}</a></td>
                      <td><span className={`dsync-pill ${STATUS_PILL[l.status] ?? "muted"}`}>{l.status}</span></td>
                      <td>{l.records_found}{l.expected_count ? ` / ${l.expected_count}` : ""}</td>
                      <td className="dsync-small">{l.summary}{l.error && <div style={{ color: "#fca5a5" }}>{l.error}</div>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
