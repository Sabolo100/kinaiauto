"use client";

// Price history of one model (model_price_history), shown in the model editor.
import { useEffect, useState } from "react";

type Row = {
  id: number; price_min_m_ft: number | null; price_max_m_ft: number | null;
  valid_from: string; valid_to: string | null; change_source: string | null; source_url: string | null; note: string | null;
};

const SOURCE_LABEL: Record<string, string> = {
  seed: "kiinduló adat",
  cms: "kézi (CMS)",
  "price-list": "árlista-eszköz",
  "model-discovery": "modellkereső",
  "data-refresh-script": "frissítő szkript",
};

function d(s: string | null): string {
  return s ? s.slice(0, 10).replace(/-/g, ".") : "";
}
function m(v: number | null): string {
  return v == null ? "—" : v.toFixed(2).replace(".", ",");
}
function safe(u: string | null): string | undefined {
  if (!u) return undefined;
  try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.toString() : undefined; } catch { return undefined; }
}

export function PriceHistory({ modelId }: { modelId: string }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open || rows) return;
    fetch(`/api/cms/models/${modelId}/price-history`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => setRows(j.history ?? []))
      .catch(() => setRows([]));
  }, [open, rows, modelId]);

  return (
    <div style={{ marginTop: 4 }}>
      <button type="button" className="cms-btn ghost" style={{ padding: "6px 10px", fontSize: 12 }} onClick={() => setOpen((o) => !o)}>
        {open ? "Árelőzmény elrejtése" : "Árelőzmény"}
      </button>
      {open && (
        rows == null ? <div style={{ fontSize: 12, color: "#64748b", marginTop: 6 }}>Betöltés…</div> :
        rows.length === 0 ? <div style={{ fontSize: 12, color: "#64748b", marginTop: 6 }}>Nincs rögzített árelőzmény.</div> : (
          <table className="cms-table" style={{ marginTop: 8, fontSize: 12.5 }}>
            <thead>
              <tr><th>Időszak</th><th>Min–max (M Ft)</th><th>Forrás</th><th>Megjegyzés</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} style={r.valid_to ? undefined : { fontWeight: 600 }}>
                  <td style={{ whiteSpace: "nowrap" }}>{d(r.valid_from)} – {r.valid_to ? d(r.valid_to) : "jelenleg"}</td>
                  <td style={{ whiteSpace: "nowrap" }}>{m(r.price_min_m_ft)} – {m(r.price_max_m_ft)}</td>
                  <td>
                    {SOURCE_LABEL[r.change_source ?? ""] ?? r.change_source ?? "—"}
                    {safe(r.source_url) && <> · <a href={safe(r.source_url)} target="_blank" rel="noopener noreferrer" style={{ color: "#93c5fd" }}>link</a></>}
                  </td>
                  <td style={{ color: "#94a3b8" }}>{r.note ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      )}
    </div>
  );
}
