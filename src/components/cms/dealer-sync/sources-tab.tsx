"use client";

import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Loader2, Plus, RefreshCw, Save, Trash2 } from "lucide-react";
import { api, fmtDate, PARSER_LABEL, safeHref, STATUS_PILL, type Brand } from "./shared";

type Source = {
  id: string; brand_id: string; brand_name: string; url: string; parser: string; label: string | null;
  config: Record<string, unknown>; expected_count: number | null; is_active: boolean;
  last_run_at: string | null; last_status: string | null; last_error: string | null;
};

const PARSERS = ["llm", "browser", "json_api", "single", "marker"];

export function SourcesTab({ brands }: { brands: Brand[] }) {
  const [sources, setSources] = useState<Source[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, string | boolean>>({});
  const [add, setAdd] = useState({ brand_id: "", url: "", parser: "llm", label: "" });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api<{ sources: Source[] }>("/api/cms/dealer-sync/sources");
      setSources(r.sources);
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);

  async function seed(overwrite: boolean) {
    if (overwrite && !confirm("A beépített források konfigurációja felülírja a szerkesztett értékeket (URL-enként). Folytatod?")) return;
    setBusy(true);
    try {
      const r = await api<{ inserted: number; updated: number; skipped: string[]; brandsWithoutSource: string[] }>(
        "/api/cms/dealer-sync/sources/seed", { json: { overwrite } },
      );
      setMsg({
        ok: true,
        text: `Betöltve: ${r.inserted} új${overwrite ? `, ${r.updated} frissítve` : ""}.` +
          (r.skipped.length ? ` Kihagyva: ${r.skipped.join("; ")}.` : "") +
          (r.brandsWithoutSource.length ? ` Forrás nélküli márkák: ${r.brandsWithoutSource.join(", ")}.` : ""),
      });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    setBusy(false);
  }

  async function create() {
    if (!add.brand_id || !add.url) return setMsg({ ok: false, text: "Márka és URL kötelező." });
    setBusy(true);
    try {
      await api("/api/cms/dealer-sync/sources", { json: { ...add, label: add.label || null } });
      setAdd({ brand_id: add.brand_id, url: "", parser: "llm", label: "" });
      setMsg({ ok: true, text: "Forrás hozzáadva." });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    setBusy(false);
  }

  function startEdit(s: Source) {
    setEditing(s.id);
    setDraft({
      url: s.url, parser: s.parser, label: s.label ?? "", expected_count: s.expected_count == null ? "" : String(s.expected_count),
      config: JSON.stringify(s.config ?? {}, null, 2), is_active: s.is_active,
    });
  }

  async function save(id: string) {
    setBusy(true);
    try {
      await api(`/api/cms/dealer-sync/sources/${id}`, { method: "PATCH", json: draft });
      setEditing(null);
      setMsg({ ok: true, text: "Mentve." });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    setBusy(false);
  }

  async function toggle(s: Source) {
    try {
      await api(`/api/cms/dealer-sync/sources/${s.id}`, { method: "PATCH", json: { is_active: !s.is_active } });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  }

  async function remove(s: Source) {
    if (!confirm(`Törlöd a forrást?\n${s.url}\n(Csak a konfiguráció törlődik; a naplók és jelöltek megmaradnak.)`)) return;
    try {
      await api(`/api/cms/dealer-sync/sources/${s.id}`, { method: "DELETE" });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  }

  return (
    <div>
      <div className="cms-card">
        <div className="dsync-row">
          <div className="dsync-grow">
            <strong>Forrásjegyzék</strong>
            <div className="dsync-small">
              Márkánként a hivatalos kereskedőlista. Új márkához elég egy URL „LLM” parserrel; JS-sel töltött listához
              „Böngésző + LLM” (csak helyi/CLI futtatásnál, ahol van headless Chrome), ismert JSON végponthoz „JSON API”.
            </div>
          </div>
          <button className="cms-btn" disabled={busy} onClick={() => seed(false)}>
            <RefreshCw size={14} /> Alap források betöltése
          </button>
          <button className="cms-btn ghost" disabled={busy} onClick={() => seed(true)} title="A beépített konfigurációval felülírja a meglévő, azonos URL-ű sorokat">
            Felülírással
          </button>
        </div>
        {msg && <div className={`dsync-msg ${msg.ok ? "ok" : "err"}`}>{msg.text}</div>}
        <div className="dsync-form" style={{ marginTop: 12 }}>
          <select value={add.brand_id} onChange={(e) => setAdd({ ...add, brand_id: e.target.value })}>
            <option value="">Márka…</option>
            {brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <input placeholder="https://… (hivatalos kereskedőlista)" value={add.url} onChange={(e) => setAdd({ ...add, url: e.target.value })} />
          <select value={add.parser} onChange={(e) => setAdd({ ...add, parser: e.target.value })}>
            {PARSERS.map((p) => <option key={p} value={p}>{PARSER_LABEL[p]}</option>)}
          </select>
          <input placeholder="Címke (opcionális)" value={add.label} onChange={(e) => setAdd({ ...add, label: e.target.value })} />
          <button className="cms-btn primary" disabled={busy} onClick={create}><Plus size={14} /> Hozzáadás</button>
        </div>
      </div>

      <div className="cms-card" style={{ padding: 0, overflowX: "auto" }}>
        {loading ? (
          <div className="dsync-msg"><Loader2 size={14} className="spin" /> Betöltés…</div>
        ) : sources.length === 0 ? (
          <div className="dsync-msg">Még nincs forrás. Kattints az „Alap források betöltése” gombra.</div>
        ) : (
          <table className="dsync-table">
            <thead>
              <tr><th>Márka</th><th>Forrás</th><th>Parser</th><th>Várt db</th><th>Utolsó futás</th><th>Aktív</th><th /></tr>
            </thead>
            <tbody>
              {sources.map((s) =>
                editing === s.id ? (
                  <tr key={s.id}>
                    <td>{s.brand_name}</td>
                    <td colSpan={5}>
                      <div style={{ display: "grid", gap: 6 }}>
                        <input value={String(draft.url)} onChange={(e) => setDraft({ ...draft, url: e.target.value })} />
                        <div className="dsync-row">
                          <select value={String(draft.parser)} onChange={(e) => setDraft({ ...draft, parser: e.target.value })}>
                            {PARSERS.map((p) => <option key={p} value={p}>{PARSER_LABEL[p]}</option>)}
                          </select>
                          <input placeholder="Címke" value={String(draft.label)} onChange={(e) => setDraft({ ...draft, label: e.target.value })} />
                          <input placeholder="Várt darabszám" style={{ width: 120 }} value={String(draft.expected_count)} onChange={(e) => setDraft({ ...draft, expected_count: e.target.value })} />
                          <label className="dsync-small"><input type="checkbox" checked={Boolean(draft.is_active)} onChange={(e) => setDraft({ ...draft, is_active: e.target.checked })} /> aktív</label>
                        </div>
                        <textarea value={String(draft.config)} onChange={(e) => setDraft({ ...draft, config: e.target.value })} spellCheck={false} />
                        <div className="dsync-muted">
                          config (JSON): llm/browser → hint, text_filter, include_service, wait_ms · json_api → api_url, items_path, json_regex,
                          fields {"{name, address, street, zip, city, lat, lng, phone, email, website}"}, filter · single → name, address_hint, phone_hint, email_hint
                        </div>
                      </div>
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <button className="cms-btn primary" disabled={busy} onClick={() => save(s.id)}><Save size={13} /> Mentés</button>{" "}
                      <button className="cms-btn ghost" onClick={() => setEditing(null)}>Mégse</button>
                    </td>
                  </tr>
                ) : (
                  <tr key={s.id} style={{ opacity: s.is_active ? 1 : 0.55 }}>
                    <td>{s.brand_name}</td>
                    <td className="url">
                      {s.label && <div>{s.label}</div>}
                      <a href={safeHref(s.url)} target="_blank" rel="noreferrer noopener" className="dsync-small">
                        {s.url} <ExternalLink size={11} />
                      </a>
                      {typeof s.config?.disabled_reason === "string" && <div className="dsync-muted">{s.config.disabled_reason}</div>}
                    </td>
                    <td><span className="dsync-pill muted">{PARSER_LABEL[s.parser] ?? s.parser}</span></td>
                    <td>{s.expected_count ?? "—"}</td>
                    <td>
                      {s.last_status ? <span className={`dsync-pill ${STATUS_PILL[s.last_status] ?? "muted"}`}>{s.last_status}</span> : <span className="dsync-muted">még nem futott</span>}
                      <div className="dsync-muted">{fmtDate(s.last_run_at)}</div>
                      {s.last_error && <div className="dsync-small" style={{ color: "#fca5a5" }}>{s.last_error}</div>}
                    </td>
                    <td><input type="checkbox" checked={s.is_active} onChange={() => toggle(s)} aria-label="aktív" /></td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <button className="cms-btn ghost" onClick={() => startEdit(s)}>Szerkesztés</button>{" "}
                      <button className="cms-btn ghost" onClick={() => remove(s)} title="Forrás törlése"><Trash2 size={13} /></button>
                    </td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
