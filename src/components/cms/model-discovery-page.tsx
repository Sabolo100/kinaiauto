"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ExternalLink,
  FileText,
  Globe,
  Layers,
  Loader2,
  Newspaper,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";

// ─── Types ────────────────────────────────────────────────────────────────────
type BrandLite = { id: string; name: string; slug: string; importer_site: string | null };

type Source = {
  url: string;
  title: string | null;
  date: string | null;
  kind: "official" | "news" | "other";
};

type Candidate = {
  id: string;
  brand_id: string | null;
  kind: "new_model" | "discontinued" | "new_brand";
  model_id: string | null;
  provider: string | null;
  name: string;
  category_guess: string | null;
  drive_guess: string | null;
  reason: string | null;
  sources: Source[];
  confidence: "high" | "medium" | "low";
  brand: { id: string; name: string; slug: string } | null;
};

type ExistingModel = { id: string; name: string; slug: string };

type JobStatus = {
  id: string;
  status: "pending" | "running" | "completed" | "failed";
  current_brand: string | null;
  progress: Record<string, { found: number; done: boolean; error?: string }>;
  total_found: number;
  brand_ids: string[];
  error_msg: string | null;
};

type Provider = "perplexity" | "openai" | "serper+claude" | "none";

const PROVIDER_LABEL: Record<Provider, string> = {
  perplexity: "Perplexity (sonar)",
  openai: "OpenAI (webes keresés)",
  "serper+claude": "Serper + Claude",
  none: "—",
};

const KIND_LABEL: Record<Candidate["kind"], string> = {
  new_model: "Új modell",
  discontinued: "Megszűnt?",
  new_brand: "Új márka",
};

// ─── Component ─────────────────────────────────────────────────────────────────
export function ModelDiscoveryPage() {
  const router = useRouter();
  const [brands, setBrands] = useState<BrandLite[]>([]);
  const [existingByBrand, setExistingByBrand] = useState<Record<string, ExistingModel[]>>({});
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [provider, setProvider] = useState<Provider>("none");

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false); // client-driven loop is active
  const [job, setJob] = useState<JobStatus | null>(null);
  const [promoting, setPromoting] = useState<Set<string>>(new Set());
  const [popupBrand, setPopupBrand] = useState<BrandLite | null>(null);
  // search options
  const [maxAgeDays, setMaxAgeDays] = useState(183); // first refresh after spring → 6 months
  const [officialCheck, setOfficialCheck] = useState(true);
  const [research, setResearch] = useState(true);
  const [newBrands, setNewBrands] = useState(true);
  const [kindFilter, setKindFilter] = useState<"all" | Candidate["kind"]>("all");

  // ── Load everything ───────────────────────────────────────────────────────
  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/cms/model-discovery");
      const json = await res.json();
      const b: BrandLite[] = json.brands ?? [];
      setBrands(b);
      setExistingByBrand(json.existingByBrand ?? {});
      setCandidates(json.candidates ?? []);
      setProvider(json.provider ?? "none");
      setSelected((prev) => (prev.size === 0 ? new Set(b.map((x) => x.id)) : prev));
    } catch {}
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  // Light refresh — only the work table, leaves brand selection untouched.
  async function refreshCandidates() {
    try {
      const res = await fetch("/api/cms/model-discovery");
      const json = await res.json();
      setCandidates(json.candidates ?? []);
      setExistingByBrand(json.existingByBrand ?? {});
    } catch {}
  }

  // ── Brand selection ─────────────────────────────────────────────────────────
  function toggleBrand(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  const allSelected = brands.length > 0 && selected.size === brands.length;
  function toggleAll() {
    if (allSelected) setSelected(new Set());
    else setSelected(new Set(brands.map((b) => b.id)));
  }

  // ── Start search — one brand per request, driven from the client ────────────
  async function startSearch() {
    if (selected.size === 0 || running) return;
    const brandIds = Array.from(selected);
    setRunning(true);

    // 1. Create the job
    let jobId = "";
    try {
      const res = await fetch("/api/cms/model-discovery/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brand_ids: brandIds, options: { maxAgeDays, officialCheck, research, newBrands } }),
      });
      const json = await res.json();
      jobId = json.jobId ?? "";
    } catch {}

    if (!jobId) {
      setJob({
        id: "", status: "failed", current_brand: null, progress: {},
        total_found: 0, brand_ids: brandIds,
        error_msg: "A keresés indítása nem sikerült (ellenőrizd, hogy lefutott-e a migráció).",
      });
      setRunning(false);
      return;
    }

    const nameOf = (id: string) => brands.find((b) => b.id === id)?.name ?? "…";
    const progress: JobStatus["progress"] = {};
    let total = 0;
    setJob({
      id: jobId, status: "running", current_brand: nameOf(brandIds[0]),
      progress: {}, total_found: 0, brand_ids: brandIds, error_msg: null,
    });

    // 2a. New brands (one request, only if asked)
    if (newBrands) {
      setJob((j) => (j ? { ...j, current_brand: "új márkák" } : j));
      try {
        const res = await fetch(`/api/cms/model-discovery/search/${jobId}/run`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ newBrands: true }),
        });
        const data = await res.json();
        total += data.found ?? 0;
        if ((data.found ?? 0) > 0) await refreshCandidates();
      } catch {}
    }

    // 2b. Process each brand sequentially (short requests = no timeouts)
    for (const bid of brandIds) {
      setJob((j) => (j ? { ...j, current_brand: nameOf(bid) } : j));
      try {
        const res = await fetch(`/api/cms/model-discovery/search/${jobId}/run`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ brandId: bid }),
        });
        const data = await res.json();
        const n = (data.found ?? 0) + (data.discontinued ?? 0);
        progress[bid] = { found: n, done: true, error: data.error };
        total += n;
      } catch (e) {
        progress[bid] = { found: 0, done: true, error: String(e) };
      }
      setJob((j) => (j ? { ...j, progress: { ...progress }, total_found: total } : j));
      if ((progress[bid]?.found ?? 0) > 0) await refreshCandidates();
    }

    // 3. Finalize
    try {
      await fetch(`/api/cms/model-discovery/search/${jobId}/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ finalize: true }),
      });
    } catch {}
    setJob((j) => (j ? { ...j, status: "completed", current_brand: null } : j));
    await refreshCandidates();
    setRunning(false);
  }

  // ── Promote / dismiss ─────────────────────────────────────────────────────────
  async function promote(c: Candidate) {
    if (c.kind === "discontinued" && !confirm(`Archiválod: ${c.name}? (Nem törlődik — archív lesz, a publikus oldalról eltűnik, bármikor visszaállítható.)`)) return;
    setPromoting((prev) => new Set(prev).add(c.id));
    try {
      const res = await fetch(`/api/cms/model-discovery/${c.id}/promote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (json.model_id) {
        router.push(`/c4m5s6/modellek/${json.model_id}`);
        return;
      }
      if (json.brand_id) {
        router.push(`/c4m5s6/markak/${json.brand_id}`);
        return;
      }
      if (json.archived_model_id) {
        setCandidates((prev) => prev.filter((x) => x.id !== c.id));
        setPromoting((prev) => { const n = new Set(prev); n.delete(c.id); return n; });
        return;
      }
      alert(json.error ?? "Az átemelés nem sikerült.");
    } catch {
      alert("Az átemelés nem sikerült.");
    }
    setPromoting((prev) => { const n = new Set(prev); n.delete(c.id); return n; });
  }

  async function dismiss(c: Candidate) {
    setCandidates((prev) => prev.filter((x) => x.id !== c.id));
    try {
      await fetch(`/api/cms/model-discovery/${c.id}`, { method: "DELETE" });
    } catch {}
  }

  // ── Derived ────────────────────────────────────────────────────────────────
  const jobBrandCount = job?.brand_ids?.length ?? 0;
  const doneCount = job ? Object.values(job.progress).filter((p) => p.done).length : 0;
  const pct = jobBrandCount > 0 ? Math.round((doneCount / jobBrandCount) * 100) : 0;
  const jobActive = job && (job.status === "pending" || job.status === "running");
  const errorCount = job ? Object.values(job.progress).filter((p) => p.error).length : 0;

  const byBrandName = (c: Candidate) =>
    c.kind === "new_brand" ? "— új márka —" : c.brand?.name ?? brands.find((b) => b.id === c.brand_id)?.name ?? "—";
  const shown = kindFilter === "all" ? candidates : candidates.filter((c) => (c.kind ?? "new_model") === kindFilter);
  const kindCount = (k: Candidate["kind"]) => candidates.filter((c) => (c.kind ?? "new_model") === k).length;

  return (
    <div className="mdisc">
      {/* ── Provider notice ───────────────────────────────────────────────── */}
      {provider === "none" ? (
        <div className="mdisc-provider warn">
          <AlertTriangle size={15} />
          <span>
            Nincs kutatási API beállítva. Add meg az <code>OPENAI_API_KEY</code> környezeti
            változót (ajánlott), vagy <code>PERPLEXITY_API_KEY</code>-t, vagy a <code>SERPER_API_KEY</code> + <code>ANTHROPIC_API_KEY</code> párost.
            A kulcs szerveroldali titok — sosem kerül ki a böngészőbe.
          </span>
        </div>
      ) : (
        <div className="mdisc-provider">
          <Sparkles size={14} />
          <span>Kutatómotor: <strong>{PROVIDER_LABEL[provider]}</strong> · hivatalos oldalak összevetése: OpenAI</span>
        </div>
      )}

      {/* ── Search launcher ───────────────────────────────────────────────── */}
      <div className="cms-card mdisc-launch">
        <div className="mdisc-launch-head">
          <div>
            <strong>Mely márkáknál keressen?</strong>
            <div className="mdisc-muted">Alapból minden aktív márka ki van jelölve.</div>
          </div>
          <div className="mdisc-launch-actions">
            <button type="button" className="cms-btn ghost" onClick={toggleAll} disabled={running}>
              {allSelected ? "Egyik se" : "Mind"}
            </button>
            <button
              type="button"
              className="cms-btn primary"
              onClick={startSearch}
              disabled={selected.size === 0 || running || provider === "none"}
            >
              {running ? <Loader2 size={14} className="tls-spinner" /> : <Search size={14} />}
              {running ? "Keresés folyamatban…" : `Új modellek keresése (${selected.size} márka)`}
            </button>
          </div>
        </div>
        <div className="mdisc-options">
          <label>
            Hírek időablaka
            <select value={maxAgeDays} onChange={(e) => setMaxAgeDays(Number(e.target.value))} disabled={running}>
              <option value={31}>1 hónap</option>
              <option value={92}>3 hónap</option>
              <option value={183}>6 hónap</option>
              <option value={365}>12 hónap</option>
            </select>
          </label>
          <label title="A márka hivatalos magyar oldalának modellkínálatát összeveti az adatbázissal (új és megszűnt modellek)">
            <input type="checkbox" checked={officialCheck} onChange={(e) => setOfficialCheck(e.target.checked)} disabled={running} />
            Hivatalos oldal összevetése
          </label>
          <label title="Webes keresés hírekben, bejelentésekben">
            <input type="checkbox" checked={research} onChange={(e) => setResearch(e.target.checked)} disabled={running} />
            Hírek, bejelentések
          </label>
          <label title="Új kínai márkák, amelyek hivatalosan elindultak Magyarországon">
            <input type="checkbox" checked={newBrands} onChange={(e) => setNewBrands(e.target.checked)} disabled={running} />
            Új márkák keresése
          </label>
        </div>
        <div className="mdisc-brand-chips">
          {brands.map((b) => (
            <button
              key={b.id}
              type="button"
              className={`mdisc-chip${selected.has(b.id) ? " on" : ""}`}
              onClick={() => toggleBrand(b.id)}
              disabled={running}
            >
              {selected.has(b.id) && <Check size={12} />}
              {b.name}
            </button>
          ))}
        </div>
      </div>

      {/* ── Job progress banner ───────────────────────────────────────────── */}
      {job && (
        <div className={`tls-job-banner${job.status === "completed" ? " done" : job.status === "failed" ? " error" : ""}`}>
          <div className="tls-job-top">
            {jobActive ? <Loader2 size={15} className="tls-spinner" /> : job.status === "completed" ? <Check size={15} /> : <X size={15} />}
            <span>
              {job.status === "pending" && "Keresés előkészítése…"}
              {job.status === "running" && (
                <>Keresés folyamatban — most: <strong>{job.current_brand ?? "…"}</strong> · {doneCount}/{jobBrandCount} márka · {job.total_found} új modell</>
              )}
              {job.status === "completed" && (
                <>Keresés kész — {job.total_found} új modell a munkatáblában ({jobBrandCount} márka átvizsgálva{errorCount > 0 ? `, ${errorCount} hibával` : ""})</>
              )}
              {job.status === "failed" && `Hiba: ${job.error_msg ?? "ismeretlen"}`}
            </span>
            {!running && (job.status === "completed" || job.status === "failed") && (
              <button type="button" className="tls-job-close" onClick={() => setJob(null)}><X size={13} /></button>
            )}
          </div>
          {jobActive && (
            <div className="tls-job-bar"><div className="tls-job-bar-fill" style={{ width: `${pct}%` }} /></div>
          )}
        </div>
      )}

      {/* ── Work table ────────────────────────────────────────────────────── */}
      <div className="cms-card" style={{ padding: 0, overflow: "hidden" }}>
        <div className="mdisc-table-head">
          <Layers size={14} />
          Munkatábla — találatok
          {candidates.length > 0 && <span className="pill warn" style={{ fontSize: 12 }}>{candidates.length}</span>}
          <span className="mdisc-kind-filter">
            {(["all", "new_model", "discontinued", "new_brand"] as const).map((k) => (
              <button key={k} type="button" className={`mdisc-chip${kindFilter === k ? " on" : ""}`} onClick={() => setKindFilter(k)}>
                {k === "all" ? `Mind (${candidates.length})` : `${KIND_LABEL[k]} (${kindCount(k)})`}
              </button>
            ))}
          </span>
        </div>

        {loading ? (
          <div className="mdisc-empty">Betöltés…</div>
        ) : shown.length === 0 ? (
          <div className="mdisc-empty">
            Még nincs talált modell. Jelöld ki a márkákat és indíts egy keresést — a
            rendszer az adatbázisban még nem szereplő modelleket gyűjti ide.
          </div>
        ) : (
          <table className="cms-table mdisc-tbl">
            <thead>
              <tr>
                <th>Márka</th>
                <th>Modell</th>
                <th style={{ width: 110 }}>Megbízhatóság</th>
                <th>Források</th>
                <th style={{ width: 220 }}>Művelet</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((c) => {
                const isPromoting = promoting.has(c.id);
                const conf = c.confidence;
                return (
                  <tr key={c.id}>
                    <td style={{ color: "#cbd5e1", whiteSpace: "nowrap" }}>{byBrandName(c)}</td>
                    <td>
                      <span className={`mdisc-kind ${c.kind ?? "new_model"}`}>{KIND_LABEL[c.kind ?? "new_model"]}</span>{" "}
                      <strong>{c.name}</strong>
                      {(c.category_guess || c.drive_guess) && (
                        <div className="mdisc-guess">
                          {[c.drive_guess, c.category_guess].filter(Boolean).join(" · ")}
                        </div>
                      )}
                      {c.reason && <div className="mdisc-reason">✦ {c.reason}</div>}
                    </td>
                    <td>
                      <span className={`pill ${conf === "high" ? "ok" : conf === "low" ? "muted" : "warn"}`}>
                        {conf === "high" ? "magas" : conf === "low" ? "alacsony" : "közepes"}
                      </span>
                    </td>
                    <td>
                      {c.sources.length === 0 ? (
                        <span className="mdisc-muted">nincs forrás</span>
                      ) : (
                        <div className="mdisc-sources">
                          {c.sources.map((s, i) => (
                            <a key={i} href={s.url} target="_blank" rel="noopener noreferrer" className={`mdisc-src ${s.kind}`}>
                              {s.kind === "official" ? <Globe size={12} /> : s.kind === "news" ? <Newspaper size={12} /> : <FileText size={12} />}
                              <span className="mdisc-src-host">{hostOf(s.url)}</span>
                              {s.date && <span className="mdisc-src-date">{fmtDate(s.date)}</span>}
                              <ExternalLink size={10} className="mdisc-src-ext" />
                            </a>
                          ))}
                        </div>
                      )}
                    </td>
                    <td>
                      <div className="mdisc-actions">
                        <button
                          type="button"
                          className="cms-btn ghost mdisc-list-btn"
                          title="Jelenlegi modellek ennél a márkánál"
                          disabled={!c.brand_id}
                          onClick={() => c.brand_id && setPopupBrand(brands.find((b) => b.id === c.brand_id) ?? { id: c.brand_id, name: byBrandName(c), slug: "", importer_site: null })}
                        >
                          <Layers size={13} />
                        </button>
                        {c.kind === "discontinued" && c.model_id && (
                          <a className="cms-btn ghost" href={`/c4m5s6/modellek/${c.model_id}`} title="Modell megnyitása">
                            <ExternalLink size={12} />
                          </a>
                        )}
                        <button
                          type="button"
                          className={`cms-btn ${c.kind === "discontinued" ? "danger" : "primary"}`}
                          onClick={() => promote(c)}
                          disabled={isPromoting}
                          title={c.kind === "discontinued" ? "Archiválás (nem törlés)" : c.kind === "new_brand" ? "Rejtett márka létrehozása" : "Rejtett modell létrehozása"}
                        >
                          {isPromoting ? <Loader2 size={12} className="tls-spinner" /> : <ArrowRight size={12} />}
                          {c.kind === "discontinued" ? "Archiválás" : c.kind === "new_brand" ? "Márka felvétele" : "Átemelés"}
                        </button>
                        <button type="button" className="cms-btn danger" onClick={() => dismiss(c)} title="Elvetés">
                          <Trash2 size={12} />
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

      {/* ── Current-models popup ──────────────────────────────────────────── */}
      {popupBrand && (
        <div className="mdisc-modal-overlay" onClick={() => setPopupBrand(null)}>
          <div className="mdisc-modal" onClick={(e) => e.stopPropagation()}>
            <div className="mdisc-modal-head">
              <strong>{popupBrand.name} — jelenlegi modellek</strong>
              <button type="button" className="tls-job-close" onClick={() => setPopupBrand(null)}><X size={15} /></button>
            </div>
            <div className="mdisc-modal-body">
              {(existingByBrand[popupBrand.id] ?? []).length === 0 ? (
                <div className="mdisc-muted">Ennél a márkánál még nincs modell az adatbázisban.</div>
              ) : (
                <ul className="mdisc-model-list">
                  {(existingByBrand[popupBrand.id] ?? []).map((m) => (
                    <li key={m.id}>{m.name}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Small helpers ─────────────────────────────────────────────────────────────
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url.slice(0, 24);
  }
}
function fmtDate(d: string): string {
  const t = Date.parse(d);
  if (Number.isNaN(t)) return d.slice(0, 10);
  return new Date(t).toISOString().slice(0, 10).replace(/-/g, ".");
}
