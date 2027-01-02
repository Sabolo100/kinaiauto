"use client";

import { LayoutGrid, Orbit } from "lucide-react";
import type { HomeView } from "./url-state";

export function ViewSwitch({ view, onChange }: { view: HomeView; onChange: (v: HomeView) => void }) {
  return (
    <div className="lv-switch" role="group" aria-label="Nézet" data-zone>
      <button type="button" aria-pressed={view === "elo"} onClick={() => onChange("elo")}>
        <Orbit size={15} aria-hidden /> Élő nézet
      </button>
      <button type="button" aria-pressed={view === "lista"} onClick={() => onChange("lista")}>
        <LayoutGrid size={14} aria-hidden /> Lista
      </button>
    </div>
  );
}
