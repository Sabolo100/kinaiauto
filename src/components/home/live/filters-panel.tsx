"use client";

import { useState } from "react";
import {
  BadgePercent, BatteryCharging, CircleParking, Droplet, Fuel, Gauge, Leaf, Luggage, PlugZap, Route, Users, X, Zap,
  type LucideIcon,
} from "lucide-react";
import type { Brand, Category, Drive, ModelRow } from "@/lib/types";
import { brandLogoUrl } from "@/lib/media-urls";
import { CAT_ICON, CAT_ROW_ORDER, CAT_SHORT } from "../cat-meta";
import { smallImage } from "./cutouts";
import { NEEDS, NEED_IDS, PRIOS, PRIO_IDS, type FinderState, type NeedId, type OptionCounts, type PrioId } from "./match";
import { PriceControl, rangeLabel } from "./price-control";

export const GROUPS = ["ar", "hajtas", "igeny", "tipus", "marka", "fontos"] as const;
export type GroupId = (typeof GROUPS)[number];
export const GROUP_LABEL: Record<GroupId, string> = {
  ar: "Keret",
  hajtas: "Hajtás",
  igeny: "Mire kell?",
  tipus: "Karosszéria",
  marka: "Márka",
  fontos: "Legyen nagyobb, ami…",
};
export const PRIO_LABEL: Record<PrioId, string> = { ar: "olcsóbb", hatotav: "messzebb megy", csomagter: "tágasabb", ero: "erősebb" };

const DRIVE_ICON: Record<string, LucideIcon> = { elektromos: Zap, "plug-in-hibrid": PlugZap, "onttolto-hibrid": Leaf, benzin: Fuel, dizel: Droplet };
const DRIVE_ORDER = ["elektromos", "benzin", "dizel", "plug-in-hibrid", "onttolto-hibrid"]; // fills two rows neatly
const NEED_ICON: Record<NeedId, LucideIcon> = {
  parkolas: CircleParking, csomagter: Luggage, hetszemelyes: Users, hosszuut: Route, villamtoltes: BatteryCharging, sportos: Gauge, akcios: BadgePercent,
};

export function flip<T>(set: ReadonlySet<T>, value: T): Set<T> {
  const next = new Set(set);
  if (!next.delete(value)) next.add(value);
  return next;
}

type Props = {
  models: ModelRow[];
  brands: Brand[];
  categories: Category[];
  drives: Drive[];
  state: FinderState;
  counts: OptionCounts;
  prio: PrioId | null;
  fits: (i: number) => boolean;
  couldFit: (i: number) => boolean;
  onPatch: (p: Partial<FinderState>) => void;
  onPrio: (p: PrioId | null) => void;
  /** false for a ranking that means nothing for the cars left, such as the range of petrol cars */
  canRank: (p: PrioId) => boolean;
  /** the one group shown as a sheet on phones and tablets */
  open: GroupId | null;
  onClose: () => void;
  priceBounds: [number, number];
};

export function FiltersPanel({ models, brands, categories, drives, state, counts, prio, fits, couldFit, onPatch, onPrio, canRank, open, onClose, priceBounds }: Props) {
  const [rule, setRule] = useState<NeedId | null>(null);
  const has = (key: "brand_name" | "category" | "drive", v: string) => models.some((m) => m[key] === v);

  const head = (id: GroupId, extra?: React.ReactNode) => (
    <div className="lv-group-head">
      <h2 id={`lv-h-${id}`} tabIndex={-1}>{GROUP_LABEL[id]}</h2>
      {extra}
      <button type="button" className="lv-group-close" onClick={onClose} aria-label={`${GROUP_LABEL[id]} bezárása`}>
        <X size={18} aria-hidden />
      </button>
    </div>
  );
  const group = (id: GroupId) => ({ className: "lv-group", role: "group", "aria-labelledby": `lv-h-${id}`, "data-group": id, "data-open": open === id ? "" : undefined });

  return (
    <div className="lv-panel" role="search" aria-label="Szűrők" id="lv-panel" data-open={open ? "" : undefined}>
      <div {...group("ar")}>
        {head("ar", <span className="lv-group-value">{!state.priceRange && state.prices.size ? `${state.prices.size} ársáv` : rangeLabel(state.priceRange, ...priceBounds)}</span>)}
        <PriceControl
          models={models}
          range={state.priceRange}
          fits={fits}
          couldFit={couldFit}
          onChange={(priceRange) => onPatch({ priceRange, prices: new Set() })}
        />
      </div>

      <div {...group("hajtas")}>
        {head("hajtas")}
        <div className="lv-opts">
          {[...drives].filter((d) => has("drive", d.label_hu)).sort((a, b) => DRIVE_ORDER.indexOf(a.slug) - DRIVE_ORDER.indexOf(b.slug)).map((d) => (
            <Option
              key={d.id}
              icon={DRIVE_ICON[d.slug]}
              label={d.label_hu}
              count={counts.drv[d.label_hu] ?? 0}
              on={state.drv.has(d.label_hu)}
              onClick={() => onPatch({ drv: flip(state.drv, d.label_hu) })}
            />
          ))}
        </div>
      </div>

      <div {...group("igeny")}>
        {head("igeny", <span className="lv-group-note">{rule ? NEEDS[rule].rule : ""}</span>)}
        <div className="lv-opts is-pairs" onPointerLeave={() => setRule(null)}>
          {NEED_IDS.map((n) => (
            <Option
              key={n}
              icon={NEED_ICON[n]}
              label={NEEDS[n].label}
              title={NEEDS[n].rule}
              count={counts.needs[n]}
              on={state.needs.has(n)}
              onHint={() => setRule(n)}
              onClick={() => { setRule(n); onPatch({ needs: flip(state.needs, n) }); }}
            />
          ))}
        </div>
      </div>

      <div {...group("tipus")}>
        {head("tipus")}
        <div className="lv-types">
          {[...categories]
            .filter((c) => has("category", c.label_hu))
            .sort((a, b) => (CAT_ROW_ORDER[a.slug] ?? 99) - (CAT_ROW_ORDER[b.slug] ?? 99))
            .map((c) => {
              const on = state.cats.has(c.label_hu);
              const count = counts.cats[c.label_hu] ?? 0;
              return (
                <button
                  key={c.id}
                  type="button"
                  className="lv-type"
                  aria-pressed={on}
                  disabled={!count && !on}
                  aria-label={`${CAT_SHORT[c.slug] ?? c.label_hu}, ${count} autó`}
                  title={c.label_hu}
                  onClick={() => onPatch({ cats: flip(state.cats, c.label_hu) })}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={smallImage(CAT_ICON[c.slug]) ?? CAT_ICON[c.slug]} alt="" width={350} height={200} loading="lazy" decoding="async" />
                  <span>{CAT_SHORT[c.slug] ?? c.label_hu}</span>
                </button>
              );
            })}
        </div>
      </div>

      <div {...group("marka")}>
        {head("marka")}
        <div className="lv-brands" data-some={state.brSel.size ? "" : undefined}>
          {brands.filter((b) => has("brand_name", b.name)).map((b) => {
            const on = state.brSel.has(b.name);
            const count = counts.brands[b.name] ?? 0;
            const logo = smallImage(b.logo_path) ?? brandLogoUrl(b.logo_path);
            return (
              <button
                key={b.id}
                type="button"
                className="lv-brand"
                aria-pressed={on}
                disabled={!count && !on}
                aria-label={`${b.name}, ${count} autó`}
                title={`${b.name} (${count})`}
                onClick={() => onPatch({ brSel: flip(state.brSel, b.name) })}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {logo ? <img src={logo} alt="" width={48} height={20} loading="lazy" decoding="async" /> : b.name}
              </button>
            );
          })}
        </div>
      </div>

      <div {...group("fontos")}>
        {head("fontos")}
        <PrioOptions prio={prio} onPrio={onPrio} canRank={canRank} />
      </div>
    </div>
  );
}

/** "Legyen nagyobb, ami…": the discs grow by what matters most. */
export function PrioOptions({ prio, onPrio, canRank }: { prio: PrioId | null; onPrio: (p: PrioId | null) => void; canRank: (p: PrioId) => boolean }) {
  return (
    <div className="lv-opts">
      {PRIO_IDS.map((p) => (
        <button key={p} type="button" className="lv-opt" aria-pressed={prio === p} disabled={prio !== p && !canRank(p)} title={PRIOS[p].label} onClick={() => onPrio(prio === p ? null : p)}>
          {PRIO_LABEL[p]}
        </button>
      ))}
    </div>
  );
}

function Option({ icon: Icon, label, count, on, title, onClick, onHint }: {
  icon?: LucideIcon; label: string; count: number; on: boolean; title?: string; onClick: () => void; onHint?: () => void;
}) {
  return (
    <button
      type="button"
      className="lv-opt"
      aria-pressed={on}
      disabled={!count && !on}
      title={title}
      onClick={onClick}
      onPointerEnter={onHint}
      onFocus={onHint}
    >
      {Icon && <Icon size={14} strokeWidth={1.9} aria-hidden />}
      {label}
      <span className="lv-opt-n">{count}</span>
    </button>
  );
}
