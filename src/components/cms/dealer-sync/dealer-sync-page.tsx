"use client";

import { useCallback, useEffect, useState } from "react";
import { BarChart3, ClipboardCheck, Database, Download, Play } from "lucide-react";
import { api, type Brand } from "./shared";
import { SourcesTab } from "./sources-tab";
import { RunTab } from "./run-tab";
import { ReviewTab } from "./review-tab";
import { QualityTab } from "./quality-tab";
import { ExportTab } from "./export-tab";

type Tab = "sources" | "run" | "review" | "quality" | "export";

const TABS: { id: Tab; label: string; icon: typeof Play }[] = [
  { id: "sources", label: "Források", icon: Database },
  { id: "run", label: "Futtatás", icon: Play },
  { id: "review", label: "Felülvizsgálat", icon: ClipboardCheck },
  { id: "quality", label: "Minőség", icon: BarChart3 },
  { id: "export", label: "Export", icon: Download },
];

export function DealerSyncPage() {
  const [tab, setTab] = useState<Tab>("review");
  const [brands, setBrands] = useState<Brand[]>([]);
  const [pending, setPending] = useState<number | null>(null);
  const [hasAi, setHasAi] = useState(true);

  const refreshCounts = useCallback(async () => {
    try {
      const r = await api<{ counts: { pending: number } }>("/api/cms/dealer-sync/candidates?status=pending&kind=__none__");
      setPending(r.counts.pending);
    } catch {}
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const r = await api<{ brands: Brand[]; sources: unknown[]; hasAi: boolean }>("/api/cms/dealer-sync/sources");
        setBrands(r.brands);
        setHasAi(r.hasAi);
        if (r.sources.length === 0) setTab("sources");
      } catch {}
      refreshCounts();
    })();
  }, [refreshCounts]);

  return (
    <div>
      {!hasAi && (
        <div className="dsync-msg err">
          Nincs beállítva OPENAI_API_KEY — az „llm” és „browser” források nem futtathatók (a JSON API-sak igen).
        </div>
      )}
      <div className="dsync-tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={`dsync-tab ${tab === t.id ? "on" : ""}`} onClick={() => setTab(t.id)}>
            <t.icon size={14} /> {t.label}
            {t.id === "review" && pending ? <span className="dsync-badge warn">{pending}</span> : null}
          </button>
        ))}
      </div>
      {tab === "sources" && <SourcesTab brands={brands} />}
      {tab === "run" && <RunTab brands={brands} onDone={refreshCounts} onReview={() => setTab("review")} />}
      {tab === "review" && <ReviewTab brands={brands} onChange={refreshCounts} />}
      {tab === "quality" && <QualityTab />}
      {tab === "export" && <ExportTab brands={brands} />}
    </div>
  );
}
