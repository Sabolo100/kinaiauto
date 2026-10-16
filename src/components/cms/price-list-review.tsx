"use client";

// Price-list snapshot review (/c4m5s6/arlistak/[snapshotId]): items grouped by
// matched model, current vs proposed price band, per-model approval, unmatched
// lines → "Új modell jelölt", possible discontinuations (info only).
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Check, ExternalLink, FileText, Loader2, Sparkles, Trash2 } from "lucide-react";
import { fmtHuf, fmtMFtHu, fmtDateHu } from "@/lib/price-lists/core";
import { STATUS_LABEL, fmtDT, safeHref } from "./price-lists-page";

type Item = {
  id: string; model_id: string | null; model_name_raw: string; variant: string | null;
  list_price_huf: number | null; promo_price_huf: number | null; price_note: string | null;
  match_confidence: string | null; decision: string; valid_until?: string | null; match_reason?: string | null;
  snapshot_id?: string; document_title?: string; superseded?: boolean;
};
type Model = {
  id: string; name: string; slug: string; brand_id: string; brand_name: string;
  price_min_m_ft: number | null; price_max_m_ft: number | null; is_deal: boolean; deal_text: string | null;
  data_updated_at: string | null; is_available: boolean;
};
type Proposal = {
  min: number | null; max: number | null; minPct: number | null; maxPct: number | null;
  priceChanged: boolean; suspicious: boolean; listCount: number; dealChanged: boolean;
  promo: { minPromoMFt: number; validUntil: string | null; dealText: string; expired: boolean } | null;
};
type Group = { model: Model; items: Item[]; otherItems: Item[]; proposal: Proposal; confidence: "exact" | "fuzzy"; allApplied: boolean };
type Unmatched = { key: string; name: string; items: Item[]; priceHint: string | null; candidateStatus: "none" | "pending" | "exists" };
type View = {
  snapshot: {
    id: string; brand_id: string; source_url: string | null; document_url: string; storage_path: string | null;
    status: string; error: string | null; fetched_at: string; applied_at: string | null; llm_model: string | null;
    parsed: {
      document?: { title: string | null; valid_from: string | null; valid_until: string | null; covers_all_models: boolean; is_price_list: boolean; notes: string | null };
      via?: string; same_as?: string; pages?: number;
    } | null;
  };
  brand: { id: string; name: string; slug: string };
  groups: Group[];
  unmatched: Unmatched[];
  missing: Model[] | null;
  models: { id: string; name: string }[];
};
type Sel = { on: boolean; deal: "set" | "keep" | "clear" };

function defaultSel(g: Group): Sel {
  const p = g.proposal;
  const priceOn = p.priceChanged && !p.suspicious && g.confidence === "exact" && !g.allApplied;
  const deal: Sel["deal"] = p.dealChanged ? "set" : "keep";
  return { on: priceOn || (deal === "set" && g.confidence === "exact" && !g.allApplied), deal };
}

export function PriceListReview({ id }: { id: string }) {
  const [view, setView] = useState<View | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<Record<string, Sel>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [candBusy, setCandBusy] = useState<string | null>(null);

  const load = useCallback(async (resetSel = false) => {
    try {
      const j = await (await fetch(`/api/cms/price-lists/snapshots/${id}`, { cache: "no-store" })).json();
      if (j.error) { setErr(j.error); return; }
      setView(j);
      setSel((prev) => {
        const next: Record<string, Sel> = {};
        for (const g of j.groups as Group[]) next[g.model.id] = !resetSel && prev[g.model.id] ? prev[g.model.id] : defaultSel(g);
        return next;
      });
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [id]);
  useEffect(() => { load(true); }, [load]);

  const chosen = useMemo(() => Object.entries(sel).filter(([, s]) => s.on), [sel]);

  async function patchItems(itemIds: string[], body: Record<string, unknown>) {
    await fetch(`/api/cms/price-lists/snapshots/${id}/items`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ itemIds, ...body }),
    });
    await load();
  }

  async function apply() {
    if (!view || chosen.length === 0) return;
    if (!confirm(`${chosen.length} modell árát / akcióját frissíted az árlista alapján. A korábbi értékek az árelőzményben megmaradnak. Mehet?`)) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/cms/price-lists/snapshots/${id}/apply`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ models: chosen.map(([model_id, s]) => ({ model_id, price: true, deal: s.deal })) }),
      });
      const j = await res.json();
      if (j.error) setNotice({ kind: "err", text: j.error });
      else setNotice({ kind: "ok", text: `Kész: ${j.updated} modell frissítve, ${j.unchanged} változatlan${j.skipped?.length ? `, ${j.skipped.length} kihagyva` : ""}.` });
      await load(true);
    } catch (e) {
      setNotice({ kind: "err", text: (e as Error).message });
    }
    setBusy(false);
  }

  async function rematch() {
    setBusy(true);
    try {
      const j = await (await fetch(`/api/cms/price-lists/snapshots/${id}/rematch`, { method: "POST" })).json();
      setNotice(j.error ? { kind: "err", text: j.error } : { kind: "ok", text: `Újrapárosítás kész: ${j.changed} sor változott (${j.total} sorból).` });
      await load(true);
    } catch (e) {
      setNotice({ kind: "err", text: (e as Error).message });
    }
    setBusy(false);
  }

  async function dismiss() {
    if (!confirm("Elveted ezt az árlistát? (A modellek nem változnak.)")) return;
    await fetch(`/api/cms/price-lists/snapshots/${id}/dismiss`, { method: "POST" });
    await load(true);
  }

  async function candidate(u: Unmatched) {
    setCandBusy(u.key);
    try {
      const res = await fetch(`/api/cms/price-lists/snapshots/${id}/candidate`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: u.key }),
      });
      const j = await res.json();
      setNotice(j.error ? { kind: "err", text: j.error } : { kind: "ok", text: j.existed ? "Már szerepel a jelöltek között." : `„${u.name}” bekerült az Új modellek munkatáblába.` });
      await load();
    } catch (e) {
      setNotice({ kind: "err", text: (e as Error).message });
    }
    setCandBusy(null);
  }

  if (err) return <div className="pl-notice err">{err}</div>;
  if (!view) return <div className="pl-muted"><Loader2 size={14} className="tls-spinner" /> Betöltés…</div>;

  const s = view.snapshot;
  const doc = s.parsed?.document;
  const st = STATUS_LABEL[s.status] ?? [s.status, "muted"];
  const editable = s.status === "parsed" || s.status === "applied";
  const sameAs = s.parsed?.same_as;

  return (
    <div className="pl-wrap">
      <div>
        <Link href="/c4m5s6/arlistak" className="pl-url pl-small"><ArrowLeft size={12} /> Árlisták</Link>
      </div>
      <div className="cms-card pl-doc-head">
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <h1 style={{ margin: 0 }}>{view.brand.name} — {doc?.title ?? "árlista"}</h1>
          <span className={`pl-pill ${st[1]}`}>{st[0]}</span>
        </div>
        <div className="pl-doc-meta">
          {doc?.valid_from && <span>Érvényes: {fmtDateHu(doc.valid_from)}-tól{doc.valid_until ? ` ${fmtDateHu(doc.valid_until)}-ig` : ""}</span>}
          <span>Letöltve: {fmtDT(s.fetched_at)}</span>
          {s.applied_at && <span>Alkalmazva: {fmtDT(s.applied_at)}</span>}
          {safeHref(s.document_url) && (
            <a className="pl-url" href={safeHref(s.document_url)} target="_blank" rel="noopener noreferrer">Eredeti dokumentum <ExternalLink size={11} /></a>
          )}
          {s.storage_path && (
            <a className="pl-url" href={`/api/cms/price-lists/snapshots/${s.id}/document`} target="_blank" rel="noopener noreferrer"><FileText size={11} /> Archivált PDF</a>
          )}
          {s.llm_model && <span className="pl-small">AI: {s.llm_model}{s.parsed?.via === "pdf-file" ? " (PDF-oldalképekkel)" : " (szövegből)"}</span>}
        </div>
        {doc?.notes && <div className="pl-small" style={{ color: "#cbd5e1" }}>Megjegyzés: {doc.notes}</div>}
        {s.error && <div className="pl-notice err">{s.error}</div>}
        {s.status === "unchanged" && sameAs && (
          <div className="pl-notice warn">A dokumentum nem változott. <Link className="pl-url" href={`/c4m5s6/arlistak/${sameAs}`}>Az eredeti feldolgozás →</Link></div>
        )}
        <div className="pl-policy">
          A min–max a modell összes verziójának <strong>legalacsonyabb / legmagasabb hivatalos bruttó listaára</strong> (M Ft) — a márka többi aktuális
          árlistájában szereplő verziókkal együtt. Az időszakos akciós / kedvezményes ár nem kerül a min–max-ba, hanem „Akciós” jelölést és akciószöveget javasol.
          Az alkalmazás az árelőzményt megőrzi.
        </div>
      </div>

      {notice && <div className={`pl-notice ${notice.kind}`}>{notice.text}</div>}

      {view.groups.length > 0 && (
        <div style={{ display: "grid", gap: 10 }}>
          <h2 style={{ margin: "4px 0" }}>Párosított modellek ({view.groups.length})</h2>
          {view.groups.map((g) => {
            const p = g.proposal;
            const cur = sel[g.model.id] ?? defaultSel(g);
            const open = expanded.has(g.model.id);
            const own = g.model.brand_id === view.brand.id;
            return (
              <div key={g.model.id} className={`pl-group${cur.on ? " sel" : ""}`}>
                <div className="pl-group-head">
                  <input
                    type="checkbox"
                    checked={cur.on}
                    disabled={!editable}
                    onChange={(e) => setSel((x) => ({ ...x, [g.model.id]: { ...cur, on: e.target.checked } }))}
                    title="Alkalmazás erre a modellre"
                  />
                  <div>
                    <div className="pl-model-name">
                      <Link href={`/c4m5s6/modellek/${g.model.id}`} target="_blank">{own ? "" : `${g.model.brand_name} `}{g.model.name}</Link>
                      {!g.model.is_available && <span className="pl-pill muted" style={{ marginLeft: 6 }}>rejtett</span>}
                    </div>
                    <div className="pl-small" style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 3 }}>
                      <span className={`pl-pill ${g.confidence === "exact" ? "ok" : "warn"}`}>{g.confidence === "exact" ? "pontos név" : "bizonytalan párosítás"}</span>
                      {g.allApplied && <span className="pl-pill ok">alkalmazva</span>}
                      {p.suspicious && <span className="pl-pill err">nagy eltérés — ellenőrizd</span>}
                      <button type="button" className="pl-link-btn" onClick={() => setExpanded((x) => { const n = new Set(x); if (n.has(g.model.id)) n.delete(g.model.id); else n.add(g.model.id); return n; })}>
                        {open ? "verziók elrejtése" : `${g.items.length + g.otherItems.length} verzió`}
                      </button>
                    </div>
                  </div>
                  <div className="pl-price">
                    <span className="lab">Jelenlegi</span>
                    {fmtMFtHu(g.model.price_min_m_ft)} – {fmtMFtHu(g.model.price_max_m_ft)} M Ft
                    {g.model.is_deal && <span className="pl-small" style={{ display: "block", color: "#fbbf24" }}>akciós: {g.model.deal_text ?? "(nincs szöveg)"}</span>}
                    {g.model.data_updated_at && <span className="pl-muted" style={{ display: "block" }}>{fmtDateHu(g.model.data_updated_at)}</span>}
                  </div>
                  <div className="pl-price">
                    <span className="lab">Javasolt (listaár)</span>
                    {p.min == null ? <span className="pl-muted">nincs listaár</span> : (
                      <>
                        <Diff v={p.min} pct={p.minPct} /> – <Diff v={p.max} pct={p.maxPct} /> M Ft
                      </>
                    )}
                  </div>
                  <div className="pl-deal">
                    <span className="pl-price"><span className="lab">Akció</span></span>
                    <select
                      value={cur.deal}
                      disabled={!editable}
                      onChange={(e) => setSel((x) => ({ ...x, [g.model.id]: { ...cur, deal: e.target.value as Sel["deal"] } }))}
                    >
                      <option value="keep">Akció változatlan</option>
                      {p.promo && !p.promo.expired && <option value="set">Akció beállítása</option>}
                      {g.model.is_deal && <option value="clear">Akció törlése</option>}
                    </select>
                    {p.promo && <span className="txt">{p.promo.dealText}{p.promo.expired ? " — LEJÁRT" : ""}</span>}
                  </div>
                </div>
                {open && (
                  <div className="pl-items">
                    <table>
                      <thead>
                        <tr><th>Árlista sor</th><th>Listaár</th><th>Akciós ár</th><th>Megjegyzés</th><th>Párosítás</th><th /></tr>
                      </thead>
                      <tbody>
                        {g.items.map((it) => (
                          <tr key={it.id} className={it.decision === "ignore" || it.superseded ? "ign" : ""}>
                            <td>
                              {it.model_name_raw}{it.variant ? ` · ${it.variant}` : ""}
                              {it.superseded && <span className="pl-pill muted" style={{ marginLeft: 6 }} title="Ugyanehhez a modellsorhoz újabb árlista is van — az a mérvadó.">újabb árlista felülírja</span>}
                            </td>
                            <td>{fmtHuf(it.list_price_huf)}</td>
                            <td>{fmtHuf(it.promo_price_huf)}{it.valid_until ? ` (${fmtDateHu(it.valid_until)}-ig)` : ""}</td>
                            <td>{it.price_note ?? ""}</td>
                            <td>
                              {editable && it.decision !== "applied" ? (
                                <select value={it.model_id ?? ""} onChange={(e) => patchItems([it.id], { modelId: e.target.value || null })} title={it.match_reason ?? ""}>
                                  <option value="">— nincs (új modell?) —</option>
                                  {view.models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                                  {!view.models.some((m) => m.id === it.model_id) && it.model_id && <option value={it.model_id}>{g.model.name}</option>}
                                </select>
                              ) : <span className="pl-muted">{it.match_confidence}</span>}
                            </td>
                            <td>
                              {editable && it.decision !== "applied" && (
                                <button type="button" className="pl-link-btn" onClick={() => patchItems([it.id], { decision: it.decision === "ignore" ? "pending" : "ignore" })}>
                                  {it.decision === "ignore" ? "visszavétel" : "kihagyás"}
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                        {g.otherItems.map((it) => (
                          <tr key={it.id} className="other">
                            <td>{it.model_name_raw}{it.variant ? ` · ${it.variant}` : ""}</td>
                            <td>{fmtHuf(it.list_price_huf)}</td>
                            <td>{fmtHuf(it.promo_price_huf)}</td>
                            <td colSpan={3}>
                              másik árlistából: {it.snapshot_id ? <Link className="pl-url" href={`/c4m5s6/arlistak/${it.snapshot_id}`}>{it.document_title}</Link> : it.document_title}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {view.unmatched.length > 0 && (
        <div className="cms-card">
          <h2 style={{ marginTop: 0 }}>Az adatbázisban nem található modellek ({view.unmatched.length})</h2>
          <p className="pl-muted" style={{ marginTop: 0 }}>
            Ezek a sorok egyik meglévő modellhez sem párosíthatók. Ha új modellről van szó, tedd az „Új modellek” munkatáblába;
            ha meglévő modell, a verziók listájában kézzel párosíthatod.
          </p>
          <table className="pl-sub-table">
            <thead><tr><th>Modell (árlista szerint)</th><th>Ár</th><th>Verziók</th><th>Párosítás kézzel</th><th style={{ textAlign: "right" }}>Művelet</th></tr></thead>
            <tbody>
              {view.unmatched.map((u) => (
                <tr key={u.key}>
                  <td><strong>{u.name}</strong></td>
                  <td>{u.priceHint ?? "—"}</td>
                  <td className="pl-small">{u.items.map((i) => i.variant).filter(Boolean).slice(0, 6).join(", ") || "—"}</td>
                  <td>
                    {editable && (
                      <select defaultValue="" onChange={(e) => e.target.value && patchItems(u.items.map((i) => i.id), { modelId: e.target.value })}>
                        <option value="">— válassz modellt —</option>
                        {view.models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                      </select>
                    )}
                  </td>
                  <td style={{ textAlign: "right" }}>
                    {u.candidateStatus === "pending" ? (
                      <Link className="pl-url pl-small" href="/c4m5s6/uj-modellek">már a jelöltek között →</Link>
                    ) : u.candidateStatus === "exists" ? (
                      <span className="pl-muted">korábban elbírálva</span>
                    ) : (
                      <button type="button" className="cms-btn ghost pl-btn-sm" disabled={candBusy === u.key} onClick={() => candidate(u)}>
                        {candBusy === u.key ? <Loader2 size={11} className="tls-spinner" /> : <Sparkles size={11} />} Új modell jelölt
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {view.missing && view.missing.length > 0 && (
        <div className="pl-notice warn">
          <strong>A teljesnek tűnő árlistából hiányzó modellek (lehetséges kifutás):</strong>{" "}
          {view.missing.map((m, i) => (
            <span key={m.id}>{i > 0 && ", "}<Link className="pl-url" href={`/c4m5s6/modellek/${m.id}`}>{m.name}</Link></span>
          ))}
          <div className="pl-small" style={{ marginTop: 4 }}>Csak tájékoztatás — az archiválásról a modellszerkesztőben dönts.</div>
        </div>
      )}

      {editable && view.groups.length > 0 && (
        <div className="pl-apply-bar">
          <button type="button" className="cms-btn primary" onClick={apply} disabled={busy || chosen.length === 0}>
            {busy ? <Loader2 size={13} className="tls-spinner" /> : <Check size={13} />}
            Kijelöltek alkalmazása ({chosen.length})
          </button>
          <button type="button" className="cms-btn ghost" onClick={rematch} disabled={busy} title="A modellpárosítás újrafuttatása (pl. új modell felvétele után) — nincs AI-költség">
            Újrapárosítás
          </button>
          {s.status === "parsed" && (
            <button type="button" className="cms-btn danger" onClick={dismiss} disabled={busy}>
              <Trash2 size={13} /> Árlista elvetése
            </button>
          )}
          <span className="pl-muted">Alapból csak a pontos névegyezésű, ±35%-on belül változó modellek vannak kijelölve.</span>
        </div>
      )}
    </div>
  );
}

function Diff({ v, pct }: { v: number | null; pct: number | null }) {
  if (v == null) return <span>—</span>;
  const cls = pct == null ? "" : pct > 0 ? "pl-up" : pct < 0 ? "pl-down" : "pl-same";
  return (
    <span className={cls} title={pct == null ? "új érték" : `${pct > 0 ? "+" : ""}${pct}%`}>
      {fmtMFtHu(v)}{pct != null && pct !== 0 ? <span className="pl-small"> ({pct > 0 ? "+" : ""}{String(pct).replace(".", ",")}%)</span> : null}
    </span>
  );
}
