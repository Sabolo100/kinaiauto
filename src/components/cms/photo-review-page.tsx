"use client";

// 📷 Fotógyűjtő — review gallery of one crawl job.
// Selected / needs-review on top, rejected in a separate block at the bottom.
// Keep / Reject / category / cover edits persist immediately (PATCH). Bulk actions,
// keyboard shortcuts, AI categorisation and import run as client-driven loops of
// short requests (Vercel timeouts).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Check, Download, Home, Loader2, RotateCcw, Sparkles, Star, Trash2, X } from "lucide-react";
import { photoUrl } from "@/lib/media-urls";
import {
  effectiveStatus,
  KIND_LABELS,
  PHOTO_KINDS,
  type CandidateRow,
  type Decision,
  type JobRow,
  type JobStatus,
  type PhotoKind,
} from "@/lib/photo-collector/shared";
import { fmtAgo, safeHref } from "./photo-collector-page";

type Job = JobRow & { model_slug: string | null; brand_slug: string | null };
type ModelLite = { id: string; name: string; brand_id: string };
type BrandLite = { id: string; name: string };

const STATUS_LABEL: Record<JobStatus, string> = {
  queued: "várakozik a workerre",
  running: "fut",
  done: "kész",
  partial: "részben kész (egy forrás hibás)",
  error: "hiba",
  cancelled: "visszavonva",
};
const EFF_LABEL = { selected: "javasolt", needs_review: "ellenőrizendő", rejected: "elutasított" } as const;
const EFF_CLS = { selected: "ok", needs_review: "warn", rejected: "muted" } as const;

function hostPath(u: string | null): string {
  if (!u) return "";
  try {
    const x = new URL(u);
    return x.host.replace(/^www\./, "") + x.pathname;
  } catch {
    return u;
  }
}

export function PhotoReviewPage({ jobId }: { jobId: string }) {
  const [job, setJob] = useState<Job | null>(null);
  const [cands, setCands] = useState<CandidateRow[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [focus, setFocus] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null); // long action label
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [bulkKind, setBulkKind] = useState("");
  const [models, setModels] = useState<ModelLite[]>([]);
  const [brands, setBrands] = useState<BrandLite[]>([]);
  const [assignId, setAssignId] = useState("");
  const [lightbox, setLightbox] = useState<string | null>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/cms/photo-collector/jobs/${jobId}`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? res.statusText);
      setJob(json.job);
      setCands(json.candidates ?? []);
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
    setLoading(false);
  }, [jobId]);

  useEffect(() => {
    load();
  }, [load]);

  const running = job?.status === "queued" || job?.status === "running";
  useEffect(() => {
    if (!running) return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [running, load]);

  // models list only needed when the job isn't linked to a CMS model yet
  useEffect(() => {
    if (!job || job.model_id || models.length) return;
    fetch("/api/cms/photo-collector")
      .then((r) => r.json())
      .then((j) => {
        setModels(j.models ?? []);
        setBrands(j.brands ?? []);
      })
      .catch(() => undefined);
  }, [job, models.length]);

  const active = useMemo(() => {
    const rank = { selected: 0, needs_review: 1, rejected: 2 };
    return cands
      .filter((c) => effectiveStatus(c) !== "rejected")
      .sort((a, b) => rank[effectiveStatus(a)] - rank[effectiveStatus(b)] || (b.score ?? 0) - (a.score ?? 0));
  }, [cands]);
  const rejected = useMemo(() => cands.filter((c) => effectiveStatus(c) === "rejected"), [cands]);
  const ordered = useMemo(() => [...active, ...rejected], [active, rejected]);
  const counts = useMemo(() => {
    const sel = cands.filter((c) => effectiveStatus(c) === "selected");
    return {
      selected: sel.length,
      review: cands.filter((c) => effectiveStatus(c) === "needs_review").length,
      rejected: rejected.length,
      imported: cands.filter((c) => c.imported_photo_id).length,
      toImport: sel.filter((c) => !c.imported_photo_id).length,
      noKind: sel.filter((c) => !c.imported_photo_id && !c.kind && !c.kind_ai).length,
    };
  }, [cands, rejected.length]);

  // ── persistence ──
  async function patch(ids: string[], body: { decision?: Decision | null; kind?: string | null; is_primary?: boolean }) {
    if (ids.length === 0) return;
    const before = cands;
    // optimistic
    setCands((cs) =>
      cs.map((c) => {
        if (body.is_primary === true && c.is_primary && !ids.includes(c.id)) return { ...c, is_primary: false };
        if (!ids.includes(c.id) || c.imported_photo_id) return c;
        return {
          ...c,
          ...(body.decision !== undefined ? { decision: body.decision } : {}),
          ...(body.kind !== undefined ? { kind: body.kind } : {}),
          ...(body.is_primary !== undefined ? { is_primary: body.is_primary } : {}),
        };
      }),
    );
    try {
      const res = await fetch(`/api/cms/photo-collector/jobs/${jobId}/candidates`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids, ...body }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? res.statusText);
    } catch (e) {
      setCands(before);
      setMsg({ ok: false, text: `Mentés sikertelen: ${(e as Error).message}` });
    }
  }

  const toggleDecision = (c: CandidateRow, d: Decision) => patch([c.id], { decision: c.decision === d ? null : d });
  const setKind = (c: CandidateRow, k: string) => patch([c.id], { kind: k || null });
  const togglePrimary = (c: CandidateRow) => patch([c.id], { is_primary: !c.is_primary });

  // ── keyboard shortcuts ──
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA")) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (lightbox && e.key === "Escape") return setLightbox(null);
      const idx = focus ? ordered.findIndex((c) => c.id === focus) : -1;
      const cur = idx >= 0 ? ordered[idx] : null;
      const move = (d: number) => {
        const next = ordered[Math.max(0, Math.min(ordered.length - 1, (idx < 0 ? -1 : idx) + d))];
        if (next) {
          setFocus(next.id);
          cardRefs.current[next.id]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
      };
      if (e.key === "ArrowRight" || e.key === "j") return e.preventDefault(), move(1);
      if (e.key === "ArrowLeft" || e.key === "k") return e.preventDefault(), move(-1);
      if (!cur) return;
      if (e.key === "a" || e.key === "y") return void toggleDecision(cur, "keep");
      if (e.key === "r" || e.key === "x") return void toggleDecision(cur, "reject");
      if (e.key === "u") return void patch([cur.id], { decision: null });
      if (e.key === "p") return void togglePrimary(cur);
      if (e.key === " ") {
        e.preventDefault();
        return setChecked((s) => {
          const n = new Set(s);
          if (n.has(cur.id)) n.delete(cur.id);
          else n.add(cur.id);
          return n;
        });
      }
      if (e.key === "Enter") return setLightbox(cur.id);
      const num = Number(e.key);
      if (num >= 1 && num <= PHOTO_KINDS.length) return void setKind(cur, PHOTO_KINDS[num - 1]);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ── bulk ──
  const checkedIds = [...checked].filter((id) => cands.some((c) => c.id === id && !c.imported_photo_id));
  function selectAllActive() {
    setChecked(new Set(active.filter((c) => !c.imported_photo_id).map((c) => c.id)));
  }

  // ── long actions (client-driven loops) ──
  async function runAi() {
    setBusy("AI kategorizálás…");
    setMsg(null);
    let after: string | null = null;
    let done = 0;
    let flagged = 0;
    try {
      for (let guard = 0; guard < 200; guard++) {
        const res: Response = await fetch(`/api/cms/photo-collector/jobs/${jobId}/ai-categorize`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ after }),
        });
        const j = await res.json();
        if (!res.ok) throw new Error(j.error ?? res.statusText);
        done += j.processed;
        flagged += j.flagged;
        setBusy(`AI kategorizálás… ${done} kész, ${j.remaining} hátra`);
        if (!j.after || j.remaining === 0) break;
        after = j.after;
      }
      setMsg({ ok: true, text: `AI kategorizálás kész: ${done} kép${flagged ? `, ${flagged} gyanús (AI: … megjegyzés)` : ""}.` });
    } catch (e) {
      setMsg({ ok: false, text: `AI hiba: ${(e as Error).message}` });
    }
    setBusy(null);
    await load();
  }

  async function runImport() {
    if (!job?.model_id) return;
    if (counts.toImport === 0) {
      setMsg({ ok: true, text: "Nincs importálandó kép (minden kiválasztott kép importálva van)." });
      return;
    }
    if (!confirm(`${counts.toImport} kiválasztott kép importálása a(z) ${job.brand_name} ${job.model_name} modellhez?${counts.noKind ? `\n${counts.noKind} képnek nincs kategóriája — ezek „Külső” kategóriát kapnak.` : ""}`)) return;
    setBusy("Importálás…");
    setMsg(null);
    const sum = { imported: 0, already: 0, failed: 0 };
    const errors: string[] = [];
    try {
      for (let guard = 0; guard < 500; guard++) {
        const res: Response = await fetch(`/api/cms/photo-collector/jobs/${jobId}/import`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ limit: 4 }),
        });
        const j = await res.json();
        if (!res.ok) throw new Error(j.error ?? res.statusText);
        sum.imported += j.imported;
        sum.already += j.already;
        sum.failed += j.failed;
        errors.push(...(j.errors ?? []));
        setBusy(`Importálás… ${sum.imported} új, ${j.remaining} hátra`);
        if (j.remaining === 0 || j.imported + j.already === 0) break;
      }
      setMsg({
        ok: sum.failed === 0,
        text: `Import kész: ${sum.imported} új fotó${sum.already ? `, ${sum.already} már szerepelt (nem duplikálva)` : ""}${sum.failed ? `, ${sum.failed} hiba: ${errors.slice(0, 3).join("; ")}` : ""}.`,
      });
    } catch (e) {
      setMsg({ ok: false, text: `Import hiba: ${(e as Error).message}` });
    }
    setBusy(null);
    await load();
  }

  async function deleteStaging() {
    const pending = counts.toImport;
    const ok = confirm(
      pending > 0
        ? `${pending} kiválasztott kép még NINCS importálva. Biztosan törlöd a staging fájlokat? (A jelölt-sorok megmaradnak.)`
        : "Törlöd a futás staging fájljait? Az importált fotókat ez nem érinti; a jelölt-sorok megmaradnak.",
    );
    if (!ok) return;
    setBusy("Staging törlése…");
    try {
      const res = await fetch(`/api/cms/photo-collector/jobs/${jobId}/staging`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: pending > 0 }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? res.statusText);
      setMsg({ ok: true, text: `${j.removed} staging fájl törölve.` });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    setBusy(null);
    await load();
  }

  async function assign() {
    if (!assignId) return;
    setBusy("Modell hozzárendelése…");
    try {
      const res = await fetch(`/api/cms/photo-collector/jobs/${jobId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "assign_model", model_id: assignId }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? res.statusText);
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    setBusy(null);
    await load();
  }

  if (loading) return <div className="pc-muted">Betöltés…</div>;
  if (err || !job)
    return (
      <div className="pc-wrap">
        <Link href="/c4m5s6/fotogyujto" className="cms-btn ghost pc-sm" style={{ width: "fit-content" }}>
          <ArrowLeft size={13} /> Vissza
        </Link>
        <div className="pc-banner err">{err ?? "A futás nem található."}</div>
      </div>
    );

  const report = (job.report ?? {}) as Record<string, unknown>;
  const stagingDeleted = Boolean(report.stagingDeletedAt);
  const sources = job.progress?.sources ?? (report.sources as typeof job.progress.sources) ?? {};
  const reportErrors = (report.errors as { source?: string; url?: string; message: string }[] | undefined) ?? [];
  const finished = !running;
  const modelsForBrand = models.filter((m) => !job.brand_id || m.brand_id === job.brand_id);

  const card = (c: CandidateRow) => {
    const eff = effectiveStatus(c);
    const thumbPath = c.imported_path ?? (stagingDeleted ? null : c.staging_path);
    const src = photoUrl(thumbPath);
    const reasons = (c.rejection_reason ?? "").split(/;\s*/).filter(Boolean);
    const locked = Boolean(c.imported_photo_id);
    return (
      <div
        key={c.id}
        ref={(el) => {
          cardRefs.current[c.id] = el;
        }}
        className={`pc-card sel-${eff}${focus === c.id ? " focused" : ""}${checked.has(c.id) ? " checked" : ""}${c.is_primary ? " primary" : ""}`}
        onClick={() => setFocus(c.id)}
        tabIndex={-1}
      >
        <div className="pc-thumb">
          {src ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={src} alt={c.file_name ?? ""} loading="lazy" onDoubleClick={() => setLightbox(c.id)} />
          ) : (
            <div className="pc-muted" style={{ padding: 20 }}>staging törölve</div>
          )}
          {!locked && (
            <input
              type="checkbox"
              className="pc-check"
              checked={checked.has(c.id)}
              onChange={(e) =>
                setChecked((s) => {
                  const n = new Set(s);
                  if (e.target.checked) n.add(c.id);
                  else n.delete(c.id);
                  return n;
                })
              }
              onClick={(e) => e.stopPropagation()}
              aria-label="Kijelölés"
            />
          )}
          {locked ? <span className="pc-badge imp">✓ importálva</span> : <span className={`pc-badge`}>{EFF_LABEL[eff]}</span>}
        </div>
        <div className="pc-body">
          <div className="pc-fname">{c.file_name}</div>
          <div className="pc-meta">
            <span>
              <b>
                {c.width}×{c.height}
              </b>
            </span>
            <span>{c.file_size_kb} KB</span>
            <span>{c.format}</span>
            <span>
              pont: <b>{c.score}</b>
            </span>
            {c.kind_ai && <span>AI: {KIND_LABELS[c.kind_ai as PhotoKind] ?? c.kind_ai}</span>}
          </div>
          {reasons.map((r, i) => (
            <div key={i} className={`pc-reason${r.startsWith("AI:") ? " ai" : ""}`}>
              {r}
            </div>
          ))}
          <div className="pc-actions">
            <button type="button" className={`pc-tbtn keep${c.decision === "keep" ? " on" : ""}`} disabled={locked} onClick={() => toggleDecision(c, "keep")} title="Megtartás (a)">
              <Check size={12} /> Keep
            </button>
            <button type="button" className={`pc-tbtn reject${c.decision === "reject" ? " on" : ""}`} disabled={locked} onClick={() => toggleDecision(c, "reject")} title="Elutasítás (r)">
              <X size={12} /> Reject
            </button>
            <button type="button" className={`pc-tbtn star${c.is_primary ? " on" : ""}`} disabled={locked} onClick={() => togglePrimary(c)} title="Borítókép (p)">
              <Star size={12} />
            </button>
            <select value={c.kind ?? ""} disabled={locked} onChange={(e) => setKind(c, e.target.value)} title="Kategória (1–7)">
              <option value="">{c.kind_ai ? `— (AI: ${KIND_LABELS[c.kind_ai as PhotoKind] ?? c.kind_ai})` : "— kategória —"}</option>
              {PHOTO_KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_LABELS[k]}
                </option>
              ))}
            </select>
          </div>
          <div className="pc-links">
            {c.source_page_url && (
              <a href={safeHref(c.source_page_url)} target="_blank" rel="noopener noreferrer" title={c.source_page_url}>
                Forrásoldal: {hostPath(c.source_page_url)}
              </a>
            )}
            {(c.original_url || c.final_url) && (
              <a href={safeHref(c.final_url ?? c.original_url)} target="_blank" rel="noopener noreferrer" title={c.original_url ?? ""}>
                Eredeti kép: {hostPath(c.original_url ?? c.final_url)}
              </a>
            )}
          </div>
          {c.variants.length > 0 && (
            <details className="pc-variants">
              <summary>{c.variants.length} összevont variáns</summary>
              <ul>
                {c.variants.map((v, i) => (
                  <li key={i}>
                    <a className="pc-link" href={safeHref(v.url)} target="_blank" rel="noopener noreferrer">
                      {v.width}×{v.height}, {v.kb} KB
                    </a>{" "}
                    <span className="pc-small">{v.reason}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </div>
    );
  };

  const lb = lightbox ? cands.find((c) => c.id === lightbox) : null;

  return (
    <div className="pc-wrap">
      <div className="pc-head">
        <Link href="/c4m5s6" className="cms-btn ghost pc-sm" title="CMS főoldal">
          <Home size={13} />
        </Link>
        <Link href="/c4m5s6/fotogyujto" className="cms-btn ghost pc-sm">
          <ArrowLeft size={13} /> Fotógyűjtő
        </Link>
        <h1>
          {job.brand_name} {job.model_name}
        </h1>
        <span className={`pc-pill ${job.status === "done" ? "ok" : job.status === "error" ? "err" : job.status === "cancelled" ? "muted" : "warn"}`}>{STATUS_LABEL[job.status]}</span>
        {running && <Loader2 size={15} className="tls-spinner" />}
        <span className="pc-spacer" />
        <span className="pc-small">indítva {fmtAgo(job.created_at)}</span>
      </div>

      {/* sources + report */}
      <div className="cms-card" style={{ marginBottom: 0 }}>
        <div className="pc-sources">
          {job.source_urls.map((u) => {
            const s = sources[u];
            return (
              <div className="pc-source" key={u}>
                <span className={`pc-pill ${s?.status === "processed" ? "ok" : s?.status === "failed" ? "err" : "muted"}`}>
                  {s?.status === "processed" ? "feldolgozva" : s?.status === "failed" ? "hiba" : s?.status === "running" ? "fut" : "várakozik"}
                </span>
                <a className="pc-link" href={safeHref(u)} target="_blank" rel="noopener noreferrer">
                  {u}
                </a>
                {s?.status === "processed" && (
                  <span className="pc-small">
                    {s.found ?? 0} kép-URL (DOM {s.dom}, JSON {s.json}, hálózat {s.network}) · {s.reachedBottom ? "alja elérve" : "az alját NEM érte el"} · {s.scrollSeconds} mp
                  </span>
                )}
                {s?.message && <span className="pc-small pc-err">{s.message}</span>}
              </div>
            );
          })}
        </div>
        {running && (
          <div className="pc-small" style={{ marginTop: 8 }}>
            {job.status === "queued" ? (
              <>A job a worker-re vár. Ha nem indul: <code className="pc-code">cd site &amp;&amp; npm run photo-worker</code></>
            ) : (
              <>
                Fázis: {job.progress?.phase ?? "—"} · {job.progress?.downloaded ?? 0} letöltve · {job.progress?.discarded ?? 0} eldobva (&lt;20 KB) · {job.progress?.stored ?? 0} tárolva · utolsó jel {fmtAgo(job.updated_at)}
              </>
            )}
          </div>
        )}
        {finished && typeof report.imagesDownloaded === "number" && (
          <div className="pc-small" style={{ marginTop: 8 }}>
            {String(report.imageUrlsFound)} kép-URL · {String(report.imagesDownloaded)} letöltve · {String(report.hardDiscarded)} eldobva (&lt;20 KB) · {String(report.duplicatesMerged)} méretvariáns összevonva · {String(report.imagesStored)} tárolva
            {stagingDeleted && " · staging törölve"}
          </div>
        )}
        {job.error && <div className="pc-err" style={{ marginTop: 8 }}>{job.error}</div>}
        {reportErrors.length > 0 && (
          <details className="pc-small" style={{ marginTop: 6 }}>
            <summary style={{ cursor: "pointer" }}>{reportErrors.length} figyelmeztetés / hiba</summary>
            <ul style={{ margin: "6px 0 0 16px" }}>
              {reportErrors.slice(0, 60).map((e, i) => (
                <li key={i}>
                  {e.url ? hostPath(e.url) + ": " : e.source ? hostPath(e.source) + ": " : ""}
                  {e.message}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      {/* model link */}
      {!job.model_id && finished && (
        <div className="pc-banner">
          Ez a futás nincs CMS modellhez kötve ({job.brand_name} {job.model_name}). Importálás előtt válaszd ki a modellt:{" "}
          <select value={assignId} onChange={(e) => setAssignId(e.target.value)} style={{ background: "#1e293b", color: "#e2e8f0", border: "1px solid #334155", borderRadius: 6, padding: "5px 8px" }}>
            <option value="">— modell —</option>
            {modelsForBrand.map((m) => (
              <option key={m.id} value={m.id}>
                {(brands.find((b) => b.id === m.brand_id)?.name ?? "") + " " + m.name}
              </option>
            ))}
          </select>{" "}
          <button type="button" className="cms-btn primary pc-sm" disabled={!assignId || Boolean(busy)} onClick={assign}>
            Hozzárendelés
          </button>
          {modelsForBrand.length === 0 && models.length > 0 && <div className="pc-small">A márkának nincs modellje a CMS-ben — előbb hozd létre a Modellek menüben.</div>}
        </div>
      )}

      {/* toolbar */}
      {cands.length > 0 && (
        <div className="pc-toolbar">
          <button type="button" className="cms-btn ghost pc-sm" onClick={checkedIds.length ? () => setChecked(new Set()) : selectAllActive}>
            {checkedIds.length ? `Kijelölés törlése (${checkedIds.length})` : "Fenti képek kijelölése"}
          </button>
          <button type="button" className="pc-tbtn keep" disabled={!checkedIds.length} onClick={() => patch(checkedIds, { decision: "keep" })}>
            <Check size={12} /> Keep
          </button>
          <button type="button" className="pc-tbtn reject" disabled={!checkedIds.length} onClick={() => patch(checkedIds, { decision: "reject" })}>
            <X size={12} /> Reject
          </button>
          <button type="button" className="pc-tbtn" disabled={!checkedIds.length} onClick={() => patch(checkedIds, { decision: null })} title="Döntés visszavonása">
            <RotateCcw size={12} />
          </button>
          <select value={bulkKind} onChange={(e) => setBulkKind(e.target.value)} disabled={!checkedIds.length}>
            <option value="">kategória…</option>
            {PHOTO_KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_LABELS[k]}
              </option>
            ))}
          </select>
          <button type="button" className="pc-tbtn" disabled={!checkedIds.length || !bulkKind} onClick={() => patch(checkedIds, { kind: bulkKind })}>
            Beállít
          </button>
          <span className="pc-spacer" />
          <button type="button" className="cms-btn ghost pc-sm" disabled={Boolean(busy) || running || stagingDeleted} onClick={runAi} title="A megtartott / javasolt / ellenőrizendő képek kategorizálása és gyanús képek jelölése">
            <Sparkles size={13} /> AI kategorizálás
          </button>
          <button
            type="button"
            className="cms-btn primary pc-sm"
            disabled={Boolean(busy) || running || !job.model_id || stagingDeleted}
            onClick={runImport}
            title={job.model_id ? "" : "Előbb rendeld modellhez a futást"}
          >
            <Download size={13} /> Importálás a modellhez ({counts.toImport})
          </button>
          <button type="button" className="cms-btn danger pc-sm" disabled={Boolean(busy) || running || stagingDeleted} onClick={deleteStaging} title="Staging fájlok törlése">
            <Trash2 size={13} />
          </button>
        </div>
      )}
      {busy && (
        <div className="pc-banner">
          <Loader2 size={13} className="tls-spinner" style={{ verticalAlign: "middle" }} /> {busy}
        </div>
      )}
      {msg && <div className={`pc-banner ${msg.ok ? "ok" : "err"}`}>{msg.text}</div>}

      {cands.length === 0 ? (
        <div className="pc-muted">{running ? "A képek a feldolgozás végén jelennek meg…" : "Nincs tárolt kép ebben a futásban."}</div>
      ) : (
        <>
          <div className="pc-section-title">
            <h2>Javasolt és ellenőrizendő</h2>
            <span className="pc-pill ok">{counts.selected} javasolt</span>
            <span className="pc-pill warn">{counts.review} ellenőrizendő</span>
            {counts.imported > 0 && <span className="pc-pill info">{counts.imported} importálva</span>}
            <span className="pc-spacer" />
            <span className="pc-keys">
              <kbd>←</kbd>/<kbd>→</kbd> lépés · <kbd>a</kbd> keep · <kbd>r</kbd> reject · <kbd>u</kbd> visszavon · <kbd>p</kbd> borító · <kbd>1</kbd>–<kbd>7</kbd> kategória · <kbd>space</kbd> kijelöl · <kbd>enter</kbd> nagyít
            </span>
          </div>
          {active.length ? <div className="pc-grid">{active.map(card)}</div> : <div className="pc-muted">Nincs javasolt kép.</div>}

          <div className="pc-section-title" style={{ marginTop: 32 }}>
            <h2>Elutasítottak</h2>
            <span className="pc-pill muted">{rejected.length}</span>
            <span className="pc-small">automatikusan vagy általad elutasított képek — a Keep gombbal visszahozhatók</span>
          </div>
          {rejected.length ? <div className="pc-grid">{rejected.map(card)}</div> : <div className="pc-muted">Nincs elutasított kép.</div>}
        </>
      )}

      {lb && (
        <div className="pc-lightbox" onClick={() => setLightbox(null)}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photoUrl(lb.imported_path ?? lb.staging_path) ?? ""} alt={lb.file_name ?? ""} />
        </div>
      )}
    </div>
  );
}
