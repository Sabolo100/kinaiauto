"use client";

import { useMemo } from "react";
import type { ModelRow } from "@/lib/types";
import { mft, type PriceRange } from "./match";
import { priceScale } from "./price-scale";

const DOT = 5.2; // distance of two stacked dots

/** What the chosen budget reads like: "15 M Ft-ig", "10–15 M Ft", "20 M Ft-tól". */
export function rangeLabel(r: PriceRange | null, min: number, max: number): string {
  if (!r) return "bármennyi";
  if (r.min <= min) return `${mft(r.max)} M Ft-ig`;
  if (r.max >= max) return `${mft(r.min)} M Ft-tól`;
  return `${mft(r.min)}–${mft(r.max)} M Ft`;
}

/**
 * Budget slider under a heap of dots: one dot is one car, standing at its list
 * price. Full dots fit every wish, rings fit everything but the budget.
 */
export function PriceControl({
  models,
  range,
  fits,
  couldFit,
  onChange,
}: {
  models: ModelRow[];
  range: PriceRange | null;
  /** index → matches everything */
  fits: (i: number) => boolean;
  /** index → would match with any budget */
  couldFit: (i: number) => boolean;
  onChange: (r: PriceRange | null) => void;
}) {
  const scale = useMemo(
    () => priceScale(Math.min(...models.map((m) => m.price_min_m_ft ?? 1e9)), Math.max(...models.map((m) => m.price_max_m_ft ?? 0))),
    [models],
  );
  const last = scale.stops.length - 1;
  const dots = useMemo(() => {
    const heap = new Map<number, number>();
    return models.map((m) => {
      const col = Math.round(scale.at(m.price_min_m_ft ?? 0));
      const row = heap.get(col) ?? 0;
      heap.set(col, row + 1);
      return { col, row };
    });
  }, [models, scale]);
  const rows = Math.max(...dots.map((d) => d.row)) + 1;

  const step = (v: number) => scale.stops.reduce((best, s, i) => (Math.abs(s - v) < Math.abs(scale.stops[best] - v) ? i : best), 0);
  const lo = range ? step(range.min) : 0;
  const hi = range ? step(range.max) : last;
  const set = (a: number, b: number) => onChange(a <= 0 && b >= last ? null : { min: scale.stops[a], max: scale.stops[b] });
  const pct = (i: number) => `${(i / last) * 100}%`;

  return (
    <div className="lv-price-control" style={{ "--lo": pct(lo), "--hi": pct(hi) } as React.CSSProperties}>
      <svg className="lv-heap" viewBox={`-3 0 ${last * 6 + 6} ${rows * DOT + 1}`} aria-hidden preserveAspectRatio="none">
        {dots.map((d, i) => (
          <circle
            key={models[i].id}
            cx={d.col * 6}
            cy={rows * DOT - DOT / 2 - d.row * DOT}
            r={2.1}
            className={fits(i) ? "is-in" : couldFit(i) ? "is-near" : undefined}
          />
        ))}
      </svg>
      <div className="lv-slider">
        <span className="lv-slider-fill" />
        <input
          type="range"
          aria-label="Keret alja"
          aria-valuetext={`legalább ${mft(scale.stops[lo])} millió forint`}
          min={0}
          max={last}
          value={lo}
          // both thumbs at the far right: the lower one must stay reachable
          style={{ zIndex: lo > last / 2 ? 3 : 1 }}
          onChange={(e) => set(Math.min(Number(e.target.value), hi - 1), hi)}
        />
        <input
          type="range"
          aria-label="Keret teteje"
          aria-valuetext={`legfeljebb ${mft(scale.stops[hi])} millió forint`}
          min={0}
          max={last}
          value={hi}
          style={{ zIndex: 2 }}
          onChange={(e) => set(lo, Math.max(Number(e.target.value), lo + 1))}
        />
      </div>
    </div>
  );
}
