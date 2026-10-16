"use client";

import { useState } from "react";
import { Download } from "lucide-react";
import type { Brand } from "./shared";

export function ExportTab({ brands }: { brands: Brand[] }) {
  const [archived, setArchived] = useState(false);
  const [brandId, setBrandId] = useState("");
  const q = new URLSearchParams();
  if (archived) q.set("archived", "1");
  if (brandId) q.set("brand_id", brandId);
  return (
    <div className="cms-card">
      <p className="dsync-small" style={{ marginTop: 0 }}>
        Excel export a kereskedőkről. A kontaktok külön oszlopokba bontva (E-mail 1…n, Tel. 1…n — annyi oszlop, amennyi a
        legtöbb kontakttal rendelkező kereskedőnél kell), tisztított formában: a HTML/JS „szemét” és a csonka számok kimaradnak.
      </p>
      <div className="dsync-row">
        <select value={brandId} onChange={(e) => setBrandId(e.target.value)}>
          <option value="">Minden márka</option>
          {brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        <label className="dsync-small"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> archivált / inaktív kereskedőkkel együtt</label>
        <a className="cms-btn primary" href={`/api/cms/dealer-sync/export?${q}`}><Download size={14} /> Excel letöltése</a>
      </div>
    </div>
  );
}
