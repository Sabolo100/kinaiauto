"use client";

// 📷 Fotógyűjtő — job launcher + job list + "models with few photos" helper.
// Crawling runs in the LOCAL worker (scripts/photo-worker); this page only queues
// jobs and shows their state (auto-refresh while something is queued/running).
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Camera, ExternalLink, Loader2, Play, RotateCcw, Terminal, X } from "lucide-react";
import {
  checkSourceUrlList,
  DEFAULT_JOB_OPTIONS,
  STALE_RUNNING_MINUTES,
  type JobListRow,
  type JobStatus,
} from "@/lib/photo-collector/shared";

type Brand = { id: string; name: string; slug: string; importer_site: string | null };
type Model = { id: string; name: string; slug: string; brand_id: string; source_url: string | null };
type Weak = {
  model_id: string;
  model: string;
  brand_id: string;
  brand: string;
  source_url: string | null;
  photo_count: number;
  kinds: string[];
  has_primary: boolean;
  problems: string[];
};
type Worker = { worker: string; last_seen: string; current_job: string | null; seconds_ago: number };

const FREE = "__free__";

const STATUS: Record<JobStatus, { label: string; cls: string }> = {
  queued: { label: "várakozik", cls: "info" },
  running: { label: "fut", cls: "warn" },
  done: { label: "kész", cls: "ok" },
  partial: { label: "részben kész", cls: "warn" },
  error: { label: "hiba", cls: "err" },
  cancelled: { label: "visszavonva", cls: "muted" },
};

const PHASE: Record<string, string> = {
  crawl: "oldalak bejárása",
  download: "letöltés",
  dedupe: "duplikátumszűrés",
  upload: "feltöltés",
  done: "befejezve",
};

export function safeHref(u: string | null | undefined): string | undefined {
  return u && /^https?:\/\//i.test(u) ? u : undefined;
}

export function fmtAgo(iso: string | null | undefined): string {
  if (!iso) return "—";
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s} mp-e`;
  if (s < 3600) return `${Math.round(s / 60)} perce`;
  if (s < 86400) return `${Math.round(s / 3600)} órája`;
  return new Date(iso).toLocaleDateString("hu-HU");
}

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleString("hu-HU", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function WorkerHint({ workers, jobs }: { workers: Worker[]; jobs: Pick<JobListRow, "status" | "created_at">[] }) {
  const online = workers.find((w) => w.seconds_ago < 40);
  const queued = jobs.filter((j) => j.status === "queued");
  const oldestQueuedSec = queued.length ? Math.max(...queued.map((j) => (Date.now() - new Date(j.created_at).getTime()) / 1000)) : 0;
  if (online) {
    return (
      <div className="pc-worker on">
        <span className="pc-dot on" />
        <div>
          Gyűjtő (worker) fut: <b>{online.worker}</b> — utolsó jel {online.seconds_ago} mp-e
          {online.current_job ? " · éppen dolgozik" : " · új jobra vár"}
        </div>
      </div>
    );
  }
  const stuck = queued.length > 0 && oldestQueuedSec > 15;
  return (
    <div className={`pc-worker${stuck ? " warn" : ""}`}>
      <span className={`pc-dot${stuck ? " warn" : ""}`} />
      <div>
        {stuck ? (
          <>
            <b>{queued.length} job várakozik, de nem fut gyűjtő.</b> Indítsd el a saját gépeden (a projekt mappájában):
          </>
        ) : (
          <>A gyűjtést a saját gépeden futó worker végzi (a Vercel nem tud böngészőt futtatni). Indítás:</>
        )}{" "}
        <code>cd site &amp;&amp; npm run photo-worker</code>
        <div className="pc-small" style={{ marginTop: 4 }}>
          Egyszeri feldolgozás: <code>npm run photo-worker -- --once</code> · a worker a <code>site/.env.local</code> adatbázisát és tárhelyét használja.
          {workers.length > 0 && ` Utoljára látott worker: ${workers[0].worker}, ${fmtAgo(workers[0].last_seen)}.`}
        </div>
      </div>
    </div>
  );
}

export function PhotoCollectorPage() {
  const [brands, setBrands] = useState<Brand[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [weak, setWeak] = useState<Weak[]>([]);
  const [jobs, setJobs] = useState<JobListRow[]>([]);
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState<string | null>(null);

  // form
  const [brandSel, setBrandSel] = useState("");
  const [brandFree, setBrandFree] = useState("");
  const [modelSel, setModelSel] = useState("");
  const [modelFree, setModelFree] = useState("");
  const [urlText, setUrlText] = useState("");
  const [prefilled, setPrefilled] = useState<string | null>(null);
  const [minW, setMinW] = useState(String(DEFAULT_JOB_OPTIONS.minWidth));
  const [minH, setMinH] = useState(String(DEFAULT_JOB_OPTIONS.minHeight));
  const [maxScroll, setMaxScroll] = useState(String(DEFAULT_JOB_OPTIONS.maxScrollSeconds));
  const [submitting, setSubmitting] = useState(false);
  const [formMsg, setFormMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busyJob, setBusyJob] = useState<string | null>(null);
  const [quickBusy, setQuickBusy] = useState<string | null>(null);

  const load = useCallback(async (light = false) => {
    try {
      const res = await fetch(`/api/cms/photo-collector${light ? "?light=1" : ""}`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? res.statusText);
      setJobs(json.jobs ?? []);
      setWorkers(json.workers ?? []);
      if (!light) {
        setBrands(json.brands ?? []);
        setModels(json.models ?? []);
        setWeak(json.weak ?? []);
      }
      setLoadErr(null);
    } catch (e) {
      setLoadErr((e as Error).message);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // auto-refresh while something is queued / running (and slowly otherwise, for the worker heartbeat)
  const active = jobs.some((j) => j.status === "queued" || j.status === "running");
  useEffect(() => {
    const t = setInterval(() => load(true), active ? 4000 : 20000);
    return () => clearInterval(t);
  }, [active, load]);

  const brandModels = useMemo(() => models.filter((m) => m.brand_id === brandSel), [models, brandSel]);
  const urlCheck = useMemo(() => checkSourceUrlList(urlText), [urlText]);

  function onBrand(v: string) {
    setBrandSel(v);
    setModelSel("");
    if (prefilled !== null && urlText === prefilled) setUrlText("");
    setPrefilled(null);
  }
  function onModel(v: string) {
    setModelSel(v);
    const m = models.find((x) => x.id === v);
    // prefill the model's known official page (only if the editor hasn't typed something else)
    if (m?.source_url && (urlText.trim() === "" || urlText === prefilled)) {
      setUrlText(m.source_url);
      setPrefilled(m.source_url);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setFormMsg(null);
    const brandName = brandSel === FREE ? brandFree.trim() : brands.find((b) => b.id === brandSel)?.name ?? "";
    const modelName = modelSel === FREE || brandSel === FREE ? modelFree.trim() : models.find((m) => m.id === modelSel)?.name ?? "";
    if (!brandName) return setFormMsg({ ok: false, text: "Válassz márkát vagy írd be a nevét." });
    if (!modelName) return setFormMsg({ ok: false, text: "Válassz modellt vagy írd be az új modell nevét." });
    if (urlCheck.errors.length) return setFormMsg({ ok: false, text: "Javítsd a hibás URL-eket." });
    if (urlCheck.urls.length === 0) return setFormMsg({ ok: false, text: "Adj meg legalább egy forrás URL-t." });
    setSubmitting(true);
    try {
      const res = await fetch("/api/cms/photo-collector", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brand_id: brandSel && brandSel !== FREE ? brandSel : null,
          brand_name: brandName,
          model_id: modelSel && modelSel !== FREE ? modelSel : null,
          model_name: modelName,
          urls: urlCheck.urls,
          options: { minWidth: minW, minHeight: minH, maxScrollSeconds: maxScroll },
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? res.statusText);
      setFormMsg({ ok: true, text: `Sorba állítva: ${json.job.brand_name} ${json.job.model_name}.` });
      setUrlText("");
      setPrefilled(null);
      await load(true);
    } catch (err) {
      setFormMsg({ ok: false, text: (err as Error).message });
    }
    setSubmitting(false);
  }

  async function quickStart(w: Weak) {
    if (!w.source_url) return;
    setQuickBusy(w.model_id);
    try {
      const res = await fetch("/api/cms/photo-collector", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model_id: w.model_id, urls: [w.source_url], options: {} }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? res.statusText);
      await load(true);
    } catch (err) {
      alert((err as Error).message);
    }
    setQuickBusy(null);
  }

  function toForm(w: Weak) {
    setBrandSel(w.brand_id);
    setModelSel(w.model_id);
    setUrlText(w.source_url ?? "");
    setPrefilled(w.source_url ?? "");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function jobAction(id: string, action: "requeue" | "cancel") {
    setBusyJob(id);
    try {
      const res = await fetch(`/api/cms/photo-collector/jobs/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? res.statusText);
      await load(true);
    } catch (err) {
      alert((err as Error).message);
    }
    setBusyJob(null);
  }

  const queuedOrRunningForModel = (modelId: string) => jobs.some((j) => j.model_id === modelId && (j.status === "queued" || j.status === "running"));

  return (
    <div className="pc-wrap">
      {loadErr && <div className="pc-banner err">Betöltési hiba: {loadErr} (lefutott a supabase/data-refresh-tools.sql migráció?)</div>}
      <WorkerHint workers={workers} jobs={jobs} />

      {/* ── new job ── */}
      <form className="cms-card pc-form" onSubmit={submit} style={{ marginBottom: 0 }}>
        <h2 style={{ margin: 0 }}>Új gyűjtés</h2>
        <div className="pc-grid2">
          <label>
            <span>Márka</span>
            <select value={brandSel} onChange={(e) => onBrand(e.target.value)}>
              <option value="">— válassz —</option>
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
              <option value={FREE}>+ új márka (szabad szöveg)</option>
            </select>
            {brandSel === FREE && <input placeholder="Márka neve" value={brandFree} onChange={(e) => setBrandFree(e.target.value)} />}
          </label>
          <label>
            <span>Modell</span>
            {brandSel === FREE ? (
              <input placeholder="Modell neve" value={modelFree} onChange={(e) => setModelFree(e.target.value)} />
            ) : (
              <>
                <select value={modelSel} onChange={(e) => onModel(e.target.value)} disabled={!brandSel}>
                  <option value="">{brandSel ? "— válassz —" : "előbb válassz márkát"}</option>
                  {brandModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                  {brandSel && <option value={FREE}>+ új modell (szabad szöveg)</option>}
                </select>
                {modelSel === FREE && <input placeholder="Új modell neve" value={modelFree} onChange={(e) => setModelFree(e.target.value)} />}
              </>
            )}
          </label>
        </div>
        <label>
          <span>Forrásoldal(ak) — a modell hivatalos magyar oldalának teljes címe, soronként egy</span>
          <textarea
            value={urlText}
            onChange={(e) => setUrlText(e.target.value)}
            placeholder={"https://marka.hu/modellnev/\nhttps://marka.hu/modellnev/galeria/"}
            spellCheck={false}
          />
        </label>
        {(urlCheck.urls.length > 0 || urlCheck.errors.length > 0) && (
          <div className="pc-url-list">
            {urlCheck.urls.map((u) => (
              <div key={u} className="ok">
                {u}
              </div>
            ))}
            {urlCheck.errors.map((e, i) => (
              <div key={i} className="bad">
                {e.input} — {e.error}
              </div>
            ))}
          </div>
        )}
        <div className="pc-grid3">
          <label>
            <span>Min. szélesség (px)</span>
            <input type="number" min={100} max={4000} value={minW} onChange={(e) => setMinW(e.target.value)} />
          </label>
          <label>
            <span>Min. magasság (px)</span>
            <input type="number" min={100} max={4000} value={minH} onChange={(e) => setMinH(e.target.value)} />
          </label>
          <label>
            <span>Max. görgetési idő (mp)</span>
            <input type="number" min={10} max={600} value={maxScroll} onChange={(e) => setMaxScroll(e.target.value)} />
          </label>
        </div>
        <div className="pc-row">
          <button type="submit" className="cms-btn primary" disabled={submitting}>
            {submitting ? <Loader2 size={14} className="tls-spinner" /> : <Play size={14} />}
            Gyűjtés indítása
          </button>
          <span className="pc-small">20 KB alatti fájlok sosem kerülnek tárolásra; a 2560 px-nél szélesebb képek 2560 px-re kicsinyítve.</span>
        </div>
        {formMsg && <div className={formMsg.ok ? "pc-ok" : "pc-err"}>{formMsg.text}</div>}
      </form>

      {/* ── jobs ── */}
      <div className="cms-card" style={{ padding: 0, overflow: "hidden", marginBottom: 0 }}>
        <div className="pc-row" style={{ padding: "14px 16px" }}>
          <h2 style={{ margin: 0 }}>Futások</h2>
          {active && <Loader2 size={14} className="tls-spinner" />}
          <span className="pc-spacer" />
          <button type="button" className="cms-btn ghost pc-sm" onClick={() => load()}>
            Frissítés
          </button>
        </div>
        {loading ? (
          <div className="pc-muted" style={{ padding: 16 }}>Betöltés…</div>
        ) : jobs.length === 0 ? (
          <div className="pc-muted" style={{ padding: 16 }}>Még nem volt gyűjtés.</div>
        ) : (
          <table className="cms-table pc-table">
            <thead>
              <tr>
                <th>Indítva</th>
                <th>Márka / modell</th>
                <th>Állapot</th>
                <th>Képek</th>
                <th>Források</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => {
                const st = STATUS[j.status] ?? STATUS.error;
                const staleMin = (Date.now() - new Date(j.updated_at).getTime()) / 60000;
                const stale = j.status === "running" && staleMin > STALE_RUNNING_MINUTES;
                const p = j.progress ?? {};
                return (
                  <tr key={j.id}>
                    <td style={{ whiteSpace: "nowrap" }}>{fmtDate(j.created_at)}</td>
                    <td>
                      <Link className="pc-link" href={`/c4m5s6/fotogyujto/${j.id}`}>
                        <b>{j.brand_name}</b> {j.model_name}
                      </Link>
                      {!j.model_id && <div className="pc-small">nincs CMS modellhez kötve</div>}
                    </td>
                    <td>
                      <span className={`pc-pill ${stale ? "err" : st.cls}`}>{stale ? "elakadt?" : st.label}</span>
                      {(j.status === "running" || stale) && (
                        <div className="pc-progress">
                          {PHASE[p.phase ?? ""] ?? p.phase ?? "indul"} · {p.downloaded ?? 0} letöltve · {p.stored ?? 0} tárolva · jel: {fmtAgo(j.updated_at)}
                        </div>
                      )}
                      {j.status === "error" && j.error && <div className="pc-small pc-err">{j.error.slice(0, 160)}</div>}
                    </td>
                    <td>
                      {j.n_total > 0 ? (
                        <div className="pc-counts">
                          <span className="pc-pill ok">{j.n_selected} javasolt</span>
                          {j.n_review > 0 && <span className="pc-pill warn">{j.n_review} ellenőrizendő</span>}
                          <span className="pc-pill muted">{j.n_rejected} elutasított</span>
                          {j.n_imported > 0 && <span className="pc-pill info">{j.n_imported} importálva</span>}
                        </div>
                      ) : (
                        <span className="pc-small">—</span>
                      )}
                    </td>
                    <td className="pc-small">
                      {(j.source_urls ?? []).slice(0, 2).map((u) => (
                        <div key={u}>
                          <a className="pc-link" href={safeHref(u)} target="_blank" rel="noopener noreferrer">
                            {u.replace(/^https?:\/\/(www\.)?/, "").slice(0, 48)}
                          </a>
                        </div>
                      ))}
                      {j.source_urls.length > 2 && <div>+{j.source_urls.length - 2} további</div>}
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <div className="pc-row" style={{ gap: 6, flexWrap: "nowrap" }}>
                        <Link href={`/c4m5s6/fotogyujto/${j.id}`} className="cms-btn ghost pc-sm">
                          <Camera size={12} /> Review
                        </Link>
                        {(j.status === "error" || j.status === "cancelled" || stale) && (
                          <button type="button" className="cms-btn ghost pc-sm" disabled={busyJob === j.id} onClick={() => jobAction(j.id, "requeue")} title="Újra sorba állítás">
                            <RotateCcw size={12} />
                          </button>
                        )}
                        {j.status === "queued" && (
                          <button type="button" className="cms-btn danger pc-sm" disabled={busyJob === j.id} onClick={() => jobAction(j.id, "cancel")} title="Visszavonás">
                            <X size={12} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* ── weak photo sets ── */}
      <div className="cms-card" style={{ padding: 0, overflow: "hidden" }}>
        <div className="pc-row" style={{ padding: "14px 16px" }}>
          <AlertTriangle size={15} color="#fbbf24" />
          <h2 style={{ margin: 0 }}>Modellek kevés fotóval</h2>
          <span className="pc-small">kevesebb mint 6 fotó, nincs belső / műszerfal vagy külső kép, vagy nincs borítókép</span>
        </div>
        {weak.length === 0 ? (
          <div className="pc-muted" style={{ padding: 16 }}>{loading ? "Betöltés…" : "Minden aktív modellnek rendben van a fotókészlete."}</div>
        ) : (
          <table className="cms-table pc-table">
            <thead>
              <tr>
                <th>Modell</th>
                <th>Fotók</th>
                <th>Hiány</th>
                <th>Forrásoldal</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {weak.map((w) => (
                <tr key={w.model_id}>
                  <td>
                    <Link className="pc-link" href={`/c4m5s6/modellek/${w.model_id}`}>
                      <b>{w.brand}</b> {w.model}
                    </Link>
                  </td>
                  <td>
                    {w.photo_count}
                    <div className="pc-small">{w.kinds.join(", ") || "—"}</div>
                  </td>
                  <td className="pc-small">{w.problems.join(" · ")}</td>
                  <td className="pc-small">
                    {w.source_url ? (
                      <a className="pc-link" href={safeHref(w.source_url)} target="_blank" rel="noopener noreferrer">
                        {w.source_url.replace(/^https?:\/\/(www\.)?/, "").slice(0, 50)} <ExternalLink size={10} />
                      </a>
                    ) : (
                      <span>nincs megadva</span>
                    )}
                  </td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    {w.source_url ? (
                      <button
                        type="button"
                        className="cms-btn primary pc-sm"
                        disabled={quickBusy === w.model_id || queuedOrRunningForModel(w.model_id)}
                        onClick={() => quickStart(w)}
                      >
                        {quickBusy === w.model_id ? <Loader2 size={12} className="tls-spinner" /> : <Play size={12} />}
                        {queuedOrRunningForModel(w.model_id) ? "Sorban…" : "Gyűjtés indítása"}
                      </button>
                    ) : (
                      <button type="button" className="cms-btn ghost pc-sm" onClick={() => toForm(w)}>
                        URL megadása
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <details className="pc-small">
        <summary style={{ cursor: "pointer" }}>
          <Terminal size={12} style={{ verticalAlign: "middle" }} /> Parancssori használat (tömeges futtatáshoz)
        </summary>
        <div style={{ marginTop: 8, display: "grid", gap: 4 }}>
          <code className="pc-code">npm run photo-worker -- enqueue --brand &quot;Dongfeng&quot; --model &quot;MAGE&quot; --url https://dongfengmotor.hu/mage/</code>
          <code className="pc-code">npm run photo-worker -- --once</code>
          <code className="pc-code">npm run photo-worker -- inspect --url https://… --verbose</code>
          <code className="pc-code">npm run photo-worker -- categorize --job &lt;id&gt; · import --job &lt;id&gt;</code>
        </div>
      </details>
    </div>
  );
}
