"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Loader2, MapPin, ShieldCheck } from "lucide-react";
import { api } from "./shared";

type Quality = {
  total: number; active: number; archived: number; byStatus: Record<string, number>;
  byField: Record<string, { error: number; warning: number }>;
  brands: Record<string, { active: number; archived: number; missingGps: number; error: number; warning: number }>;
  missingGps: number; geocodeFailed: number; neverValidated: number;
  problems: { id: string; brand: string; name: string; city: string; status: string | null; issues: { severity: string; field: string; message: string }[]; lat: number | null; geo_provider: string | null }[];
};
type GeoBatch = { processed: number; updated: { name: string }[]; failed: { name: string; reason: string }[]; remaining: number };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function QualityTab() {
  const [q, setQ] = useState<Quality | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [filter, setFilter] = useState("all");

  const load = useCallback(async () => {
    try {
      setQ(await api<Quality>("/api/cms/dealer-sync/quality"));
    } catch (e) {
      setLog((l) => [...l, `Hiba: ${(e as Error).message}`]);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function validate() {
    setBusy("validate");
    try {
      const r = await api<{ checked: number; changed: number; status: Record<string, number> }>("/api/cms/dealer-sync/validate", { json: {} });
      setLog((l) => [...l, `Validáció: ${r.checked} kereskedő, ${r.changed} változott · ${Object.entries(r.status).map(([k, v]) => `${k}: ${v}`).join(", ")}`]);
      await load();
    } catch (e) {
      setLog((l) => [...l, `Hiba: ${(e as Error).message}`]);
    }
    setBusy(null);
  }

  // Client-driven loop of small batches; Nominatim allows ≤ 1 request / s.
  async function geocode(retry: boolean) {
    setBusy("geocode");
    try {
      for (let i = 0; i < 50; i++) {
        const r = await api<GeoBatch>("/api/cms/dealer-sync/geocode", { json: { limit: 5, retry_failed: retry && i === 0 } });
        for (const u of r.updated) setLog((l) => [...l, `GPS ✓ ${u.name}`]);
        for (const f of r.failed) setLog((l) => [...l, `GPS ✗ ${f.name}: ${f.reason}`]);
        if (!r.processed || !r.remaining) break;
        await sleep(1500);
      }
      await api("/api/cms/dealer-sync/validate", { json: {} });
      await load();
    } catch (e) {
      setLog((l) => [...l, `Hiba: ${(e as Error).message}`]);
    }
    setBusy(null);
  }

  if (!q) return <div className="dsync-msg"><Loader2 size={14} /> Betöltés…</div>;
  const problems = q.problems.filter((p) => filter === "all" || (filter === "gps" ? p.lat == null : p.status === filter));
  return (
    <div>
      <div className="dsync-stats">
        <div className="dsync-stat"><div className="n">{q.active}</div><div className="l">aktív kereskedő ({q.archived} archivált/inaktív)</div></div>
        <div className="dsync-stat"><div className="n" style={{ color: "#6ee7b7" }}>{q.byStatus.ok ?? 0}</div><div className="l">rendben</div></div>
        <div className="dsync-stat"><div className="n" style={{ color: "#fbbf24" }}>{q.byStatus.warning ?? 0}</div><div className="l">figyelmeztetés</div></div>
        <div className="dsync-stat"><div className="n" style={{ color: "#fca5a5" }}>{q.byStatus.error ?? 0}</div><div className="l">hiba</div></div>
        <div className="dsync-stat"><div className="n">{q.missingGps}</div><div className="l">hiányzó GPS ({q.geocodeFailed} sikertelen geokódolás)</div></div>
        <div className="dsync-stat"><div className="n">{q.neverValidated}</div><div className="l">még nem validált</div></div>
      </div>
      <div className="cms-card">
        <div className="dsync-row">
          <button className="cms-btn" disabled={!!busy} onClick={validate}>{busy === "validate" ? <Loader2 size={14} /> : <ShieldCheck size={14} />} Újravalidálás</button>
          <button className="cms-btn" disabled={!!busy || q.missingGps === 0} onClick={() => geocode(false)}>{busy === "geocode" ? <Loader2 size={14} /> : <MapPin size={14} />} Hiányzó GPS pótlása</button>
          <button className="cms-btn ghost" disabled={!!busy || q.geocodeFailed === 0} onClick={() => geocode(true)}>Sikertelenek újrapróbálása</button>
          <span className="dsync-muted">OpenStreetMap Nominatim, max. 1 kérés/s. Sikertelen geokódolás nem töröl adatot.</span>
        </div>
        {log.length > 0 && <div className="dsync-msg" style={{ maxHeight: 160, overflow: "auto", whiteSpace: "pre-wrap" }}>{log.slice(-40).join("\n")}</div>}
      </div>
      <div className="cms-card" style={{ padding: 0, overflowX: "auto" }}>
        <table className="dsync-table">
          <thead><tr><th>Márka</th><th>Aktív</th><th>Archivált</th><th>Hiba</th><th>Figyelm.</th><th>Hiányzó GPS</th></tr></thead>
          <tbody>
            {Object.entries(q.brands).map(([b, s]) => (
              <tr key={b}><td>{b}</td><td>{s.active}</td><td>{s.archived}</td><td>{s.error || "—"}</td><td>{s.warning || "—"}</td><td>{s.missingGps || "—"}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="cms-card" style={{ padding: 0 }}>
        <div className="dsync-brand-head">
          Problémás kereskedők
          <select value={filter} onChange={(e) => setFilter(e.target.value)} style={{ marginLeft: "auto" }}>
            <option value="all">mind</option><option value="error">hiba</option><option value="warning">figyelmeztetés</option><option value="gps">hiányzó GPS</option>
          </select>
        </div>
        <table className="dsync-table">
          <tbody>
            {problems.map((p) => (
              <tr key={p.id}>
                <td style={{ width: 90 }}>{p.brand}</td>
                <td><Link href={`/c4m5s6/kereskedok/${p.id}`}>{p.name}</Link><div className="dsync-muted">{p.city}</div></td>
                <td><span className={`dsync-pill ${p.status === "error" ? "err" : p.status === "warning" ? "warn" : "muted"}`}>{p.status ?? "—"}</span></td>
                <td>
                  <ul className="dsync-issues">
                    {p.issues.map((i, k) => <li key={k} className={i.severity}>{i.message}</li>)}
                    {p.lat == null && p.geo_provider === "failed" && <li>Geokódolás sikertelen — add meg kézzel a szerkesztőben.</li>}
                  </ul>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
