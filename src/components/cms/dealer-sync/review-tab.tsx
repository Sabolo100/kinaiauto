"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Archive, Check, Clock, ExternalLink, GitMerge, Loader2, Lock, RotateCcw, X } from "lucide-react";
import { api, fmtDate, KIND_LABEL, KIND_PILL, safeHref, type Brand } from "./shared";

type Rec = { name: string; zip: string; city: string; street: string; fullAddress: string; emails: string[]; phones: string[]; website: string | null; lat?: number | null; lng?: number | null; kind?: string };
type DealerSnap = { id: string; name: string; zip_code: string | null; city: string; street: string | null; email: string | null; phone: string | null; extra_emails: string[]; extra_phones: string[]; website: string | null; lat: number | null; lng: number | null; is_active: boolean; archived_at: string | null; manual_override: Record<string, unknown> };
type Candidate = {
  id: string; brand_id: string; brand_name: string; dealer_id: string | null; kind: string; status: string; reason: string | null;
  payload: Record<string, unknown> & { record?: Rec; source_url?: string; suggestions?: { id: string; name: string; city: string; score: number }[]; protected_fields?: string[]; match_rule?: string };
  diff: Record<string, { old: unknown; new: unknown }>;
  dealer: DealerSnap | null; source_label: string | null; source_url_cfg: string | null; created_at: string; decided_at: string | null;
};
type DealerLite = { id: string; brand_id: string; name: string; city: string; street: string | null; is_active: boolean };

const FIELD_LABEL: Record<string, string> = {
  zip_code: "Irányítószám", city: "Város", street: "Utca, házszám", emails: "E-mailek", phones: "Telefonok", website: "Weboldal", gps: "GPS", is_active: "Aktív",
};
const MATCH_LABEL: Record<string, string> = { address: "cím alapján", name_city: "név + város alapján", fuzzy_name_zip: "hasonló név + irányítószám alapján" };

function show(v: unknown): string {
  if (v == null || v === "") return "—";
  if (Array.isArray(v)) return v.length ? v.join(", ") : "—";
  if (typeof v === "boolean") return v ? "igen" : "nem";
  if (typeof v === "object") {
    const o = v as { lat?: number; lng?: number };
    if (o.lat != null) return `${o.lat}, ${o.lng}`;
    return JSON.stringify(v);
  }
  return String(v);
}

export function ReviewTab({ brands, onChange }: { brands: Brand[]; onChange: () => void }) {
  const [status, setStatus] = useState("open");
  const [brandId, setBrandId] = useState("");
  const [kind, setKind] = useState("");
  const [cands, setCands] = useState<Candidate[]>([]);
  const [dealers, setDealers] = useState<DealerLite[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [fields, setFields] = useState<Record<string, Set<string>>>({});
  const [mergeTo, setMergeTo] = useState<Record<string, string>>({});
  const [propagate, setPropagate] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams({ status });
      if (brandId) q.set("brand_id", brandId);
      if (kind) q.set("kind", kind);
      const r = await api<{ candidates: Candidate[]; dealers: DealerLite[] }>(`/api/cms/dealer-sync/candidates?${q}`);
      setCands(r.candidates);
      setDealers(r.dealers);
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    setLoading(false);
  }, [status, brandId, kind]);
  useEffect(() => { load(); }, [load]);

  const groups = useMemo(() => {
    const m = new Map<string, Candidate[]>();
    for (const c of cands) m.set(c.brand_name, [...(m.get(c.brand_name) ?? []), c]);
    return [...m.entries()];
  }, [cands]);

  const selectedFields = (c: Candidate) => fields[c.id] ?? new Set(Object.keys(c.diff));
  function toggleField(c: Candidate, f: string) {
    const cur = new Set(selectedFields(c));
    if (cur.has(f)) cur.delete(f);
    else cur.add(f);
    setFields({ ...fields, [c.id]: cur });
  }

  async function decide(c: Candidate, action: string, extra: Record<string, unknown> = {}) {
    if (action === "archive" && !confirm(`Archiválod: ${c.dealer?.name ?? c.payload.dealer_name}?\n(is_active=false, archived_at=most; az adat megmarad, a publikus oldalon nem látszik)`)) return;
    setBusy((p) => new Set(p).add(c.id));
    try {
      const body: Record<string, unknown> = { action, propagate: propagate && ["new", "update", "conflict", "missing"].includes(c.kind), ...extra };
      if ((c.kind === "update" || c.kind === "conflict") && action === "accept") body.fields = [...selectedFields(c)];
      const r = await api<{ status: string; note?: string; propagated?: number; dealer_id?: string }>(`/api/cms/dealer-sync/candidates/${c.id}`, { json: body });
      setMsg({ ok: true, text: `${KIND_LABEL[c.kind]}: ${r.status}${r.propagated ? ` (+${r.propagated} másik márkánál is)` : ""}${r.note ? ` — ${r.note}` : ""}` });
      await load();
      onChange();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    setBusy((p) => { const n = new Set(p); n.delete(c.id); return n; });
  }

  return (
    <div>
      <div className="cms-card">
        <div className="dsync-row">
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="open">Nyitott (függő + később)</option>
            <option value="pending">Függő</option>
            <option value="deferred">Későbbre halasztott</option>
            <option value="decided">Lezárt</option>
            <option value="all">Mind</option>
          </select>
          <select value={brandId} onChange={(e) => setBrandId(e.target.value)}>
            <option value="">Minden márka</option>
            {brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">Minden típus</option>
            {Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <label className="dsync-small" title="Omoda és Jaecoo külön sorként tárolja ugyanazt a szalont">
            <input type="checkbox" checked={propagate} onChange={(e) => setPropagate(e.target.checked)} /> döntés az azonos helyszín többi márkás jelöltjére is
          </label>
          <span className="dsync-grow" />
          <span className="dsync-small">{cands.length} jelölt</span>
        </div>
        {msg && <div className={`dsync-msg ${msg.ok ? "ok" : "err"}`}>{msg.text}</div>}
      </div>

      {loading && <div className="dsync-msg"><Loader2 size={14} /> Betöltés…</div>}
      {!loading && cands.length === 0 && <div className="dsync-msg">Nincs jelölt ebben a nézetben.</div>}

      {groups.map(([brand, list]) => (
        <div key={brand} className="cms-card dsync-brand" style={{ padding: 0 }}>
          <div className="dsync-brand-head">
            {brand}
            <span className="dsync-small">
              {Object.entries(list.reduce<Record<string, number>>((a, c) => ({ ...a, [c.kind]: (a[c.kind] ?? 0) + 1 }), {}))
                .map(([k, v]) => `${KIND_LABEL[k]}: ${v}`).join(" · ")}
            </span>
          </div>
          {list.map((c) => {
            const r = c.payload.record;
            const isBusy = busy.has(c.id);
            const open = c.status === "pending" || c.status === "deferred";
            const src = c.payload.source_url ?? c.source_url_cfg;
            const title =
              c.kind === "new" ? r?.name : c.kind === "update" || c.kind === "conflict" || c.kind === "missing" ? c.dealer?.name ?? String(c.payload.dealer_name ?? "") : KIND_LABEL[c.kind];
            return (
              <div key={c.id} className="dsync-cand">
                <div className="dsync-cand-head">
                  <span className={`dsync-pill ${KIND_PILL[c.kind]}`}>{KIND_LABEL[c.kind]}</span>
                  <div className="dsync-grow">
                    <div className="dsync-cand-title">
                      {title}
                      {c.dealer && <> {" "}<Link href={`/c4m5s6/kereskedok/${c.dealer.id}`} className="dsync-small" target="_blank">szerkesztő ↗</Link></>}
                    </div>
                    <div className="dsync-cand-reason">{c.reason}</div>
                    {src && (
                      <a className="dsync-small" href={safeHref(src)} target="_blank" rel="noreferrer noopener">
                        {c.source_label ?? src} <ExternalLink size={11} />
                      </a>
                    )}
                  </div>
                  {!open && <span className="dsync-pill muted">{c.status} · {fmtDate(c.decided_at)}</span>}
                  {c.status === "deferred" && <span className="dsync-pill muted">később</span>}
                </div>

                {c.kind === "new" && r && (
                  <div className="dsync-kv">
                    <div>Cím</div><div>{r.fullAddress}</div>
                    <div>Telefon</div><div>{show(r.phones)}</div>
                    <div>E-mail</div><div>{show(r.emails)}</div>
                    <div>Weboldal</div><div>{r.website ? <a href={safeHref(r.website)} target="_blank" rel="noreferrer noopener">{r.website}</a> : "—"}</div>
                    <div>GPS</div><div>{r.lat != null ? `${r.lat}, ${r.lng} (forrásból)` : "felvételkor geokódoljuk"}</div>
                    {c.payload.suggestions && c.payload.suggestions.length > 0 && (
                      <><div>Hasonló</div><div>{c.payload.suggestions.map((s) => `${s.name} (${s.city}, ${s.score})`).join(" · ")}</div></>
                    )}
                  </div>
                )}

                {(c.kind === "update" || c.kind === "conflict") && (
                  <>
                    <div className="dsync-muted" style={{ marginTop: 6 }}>
                      Egyezés {MATCH_LABEL[String(c.payload.match_rule)] ?? ""} · forrás szerinti név: {r?.name}
                    </div>
                    <div className="dsync-diff">
                      <div /><div className="h">Mező</div><div className="h">Jelenlegi</div><div className="h">Forrás szerint</div>
                      {Object.entries(c.diff).map(([f, v]) => {
                        const prot = c.payload.protected_fields?.includes(f);
                        return (
                          <div key={f} style={{ display: "contents" }}>
                            <div>{open && <input type="checkbox" checked={selectedFields(c).has(f)} onChange={() => toggleField(c, f)} aria-label={f} />}</div>
                            <div className={prot ? "prot" : "f"}>{FIELD_LABEL[f] ?? f}{prot ? <Lock size={11} style={{ marginLeft: 4 }} /> : null}</div>
                            <div className="old">{show(v.old)}</div>
                            <div className="new">{show(v.new)}</div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}

                {c.kind === "missing" && c.dealer && (
                  <div className="dsync-kv">
                    <div>Cím</div><div>{[c.dealer.zip_code, c.dealer.city].filter(Boolean).join(" ")}, {c.dealer.street}</div>
                    <div>Kapcsolat</div><div>{[c.dealer.email, c.dealer.phone].filter(Boolean).join(" · ") || "—"}</div>
                  </div>
                )}

                {open && (
                  <div className="dsync-actions">
                    {c.kind === "new" && (
                      <>
                        <button className="cms-btn primary" disabled={isBusy} onClick={() => decide(c, "accept")}><Check size={13} /> Felvétel új kereskedőként</button>
                        <select value={mergeTo[c.id] ?? c.payload.suggestions?.[0]?.id ?? ""} onChange={(e) => setMergeTo({ ...mergeTo, [c.id]: e.target.value })}>
                          <option value="">Összefűzés ezzel…</option>
                          {dealers.filter((d) => d.brand_id === c.brand_id).map((d) => (
                            <option key={d.id} value={d.id}>{d.name} ({d.city}){d.is_active ? "" : " – inaktív"}</option>
                          ))}
                        </select>
                        <button className="cms-btn" disabled={isBusy || !(mergeTo[c.id] ?? c.payload.suggestions?.[0]?.id)} onClick={() => decide(c, "merge", { dealer_id: mergeTo[c.id] ?? c.payload.suggestions?.[0]?.id })}>
                          <GitMerge size={13} /> Összefűzés
                        </button>
                      </>
                    )}
                    {(c.kind === "update" || c.kind === "conflict") && (
                      <button className="cms-btn primary" disabled={isBusy || selectedFields(c).size === 0} onClick={() => decide(c, "accept")}>
                        <Check size={13} /> Kijelölt mezők átvétele
                      </button>
                    )}
                    {c.kind === "missing" && (
                      <button className="cms-btn danger" disabled={isBusy} onClick={() => decide(c, "archive")}><Archive size={13} /> Archiválás</button>
                    )}
                    {(c.kind === "count_gap" || c.kind === "parser_error") && (
                      <button className="cms-btn" disabled={isBusy} onClick={() => decide(c, "accept")}><Check size={13} /> Tudomásul vettem</button>
                    )}
                    <button className="cms-btn ghost" disabled={isBusy} onClick={() => decide(c, "reject")}>
                      <X size={13} /> {c.kind === "missing" ? "Marad aktív" : "Elutasítás"}
                    </button>
                    {c.status !== "deferred" && (
                      <button className="cms-btn ghost" disabled={isBusy} onClick={() => decide(c, "defer")}><Clock size={13} /> Később</button>
                    )}
                    {isBusy && <Loader2 size={14} />}
                  </div>
                )}
                {!open && c.status === "rejected" && (
                  <div className="dsync-actions">
                    <button className="cms-btn ghost" disabled={isBusy} onClick={() => decide(c, "reopen")}><RotateCcw size={13} /> Újranyitás</button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
