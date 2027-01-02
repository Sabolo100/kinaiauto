"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { Check, ChevronLeft, ChevronRight, GitCompareArrows, ShoppingBag, X } from "lucide-react";
import type { ModelRow, PriceBand } from "@/lib/types";
import { catLabel, fmtNumber } from "@/lib/format";
import { photoUrl } from "@/lib/media-urls";
import { useCompare } from "@/components/compare-context";
import { useQuoteCart } from "@/components/quote-context";
import { activeCount, failures, mft, NEEDS, type Facts, type FinderState } from "./match";

/** Why this car is still here, in the order of the filters. */
function reasons(m: ModelRow, f: Facts, s: FinderState, bands: PriceBand[]): string[] {
  const failed = new Set(failures(m, f, s, bands));
  const out: string[] = [];
  if ((s.priceRange || s.prices.size) && !failed.has("ar")) out.push(`${mft(m.price_min_m_ft ?? 0)} M Ft-tól, belefér a keretbe`);
  if (s.drv.size && !failed.has("hajtas")) out.push(`${m.drive} hajtás`);
  if (s.cats.size && !failed.has("tipus")) out.push(m.category);
  for (const n of s.needs) if (!failed.has(n)) out.push(NEEDS[n].says(m, f));
  return out.map((t) => t.charAt(0).toUpperCase() + t.slice(1));
}

function specs(m: ModelRow, f: Facts): [string, string][] {
  const out: [string, string | null][] = [
    ["Hatótáv", f.bevRange ? `${f.bevRange} km` : null],
    ["Teljesítmény", f.power ? `${f.power} LE` : null],
    ["0–100 km/h", f.accel ? `${String(f.accel).replace(".", ",")} mp` : null],
    ["Villámtöltés", f.dc ? `${String(f.dc).replace(".", ",")} kW` : null],
    ["Csomagtartó", f.trunk ? `${fmtNumber(f.trunk)} l` : null],
    ["Hossz", m.length_mm ? `${(m.length_mm / 1000).toFixed(2).replace(".", ",")} m` : null],
    ["Ülések", f.seats ? String(f.seats) : null],
  ];
  return out.filter((x): x is [string, string] => x[1] != null).slice(0, 6);
}

export function CarCard({
  m, facts, state, bands, near, place, onClose, onStep, onThrowOut,
}: {
  m: ModelRow;
  facts: Facts;
  state: FinderState;
  bands: PriceBand[];
  /** set when the car misses on exactly one thing */
  near?: string;
  place: { at: number; of: number };
  onClose: () => void;
  onStep: (by: 1 | -1) => void;
  onThrowOut: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const cart = useQuoteCart();
  const compare = useCompare();
  const inCart = cart.has(m.id);
  const token = { brand: m.brand_name, name: m.name };
  const inCompare = compare.has(token);
  const compareFull = !inCompare && compare.items.length >= compare.max;
  const photo = photoUrl(m.primary_photo_path);
  const why = activeCount(state) ? reasons(m, facts, state, bands) : [];
  const href = `/modellek/${m.brand_slug}/${m.slug}`;

  // a new car in the card: start at the top, and let keyboard and screen reader users follow
  useEffect(() => {
    box.current?.scrollTo({ top: 0 });
    box.current?.focus({ preventScroll: true });
  }, [m.id]);

  return (
    <div ref={box} className="lv-card" role="dialog" aria-labelledby="lv-card-name" tabIndex={-1}>
      <div className="lv-card-nav">
        <button type="button" onClick={() => onStep(-1)} aria-label="Előző autó" disabled={place.of < 2}><ChevronLeft size={18} aria-hidden /></button>
        <span>{place.at}. / {place.of}</span>
        <button type="button" onClick={() => onStep(1)} aria-label="Következő autó" disabled={place.of < 2}><ChevronRight size={18} aria-hidden /></button>
        <button type="button" className="lv-card-x" onClick={onClose} aria-label="Bezárás"><X size={18} aria-hidden /></button>
      </div>

      {photo && (
        <Link href={href} className="lv-card-photo" tabIndex={-1} aria-hidden>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photo} alt="" width={640} height={400} />
        </Link>
      )}

      <div className="lv-card-body">
        <h2 id="lv-card-name"><small>{m.brand_name}</small> {m.name}</h2>
        <p className="lv-card-kind">{catLabel(m.category, m.segment)}, {m.drive.toLowerCase()}</p>
        <p className="lv-card-price">
          {m.price_min_m_ft != null ? <><strong>{mft(m.price_min_m_ft)}</strong> M Ft-tól</> : "Ár kérésre"}
          {m.price_max_m_ft != null && m.price_max_m_ft > (m.price_min_m_ft ?? 0) && <span> a csúcsváltozat {mft(m.price_max_m_ft)} M Ft</span>}
        </p>
        {m.is_deal && m.deal_text && <p className="lv-card-deal">{m.deal_text}</p>}

        {(near || why.length > 0) && (
          <ul className="lv-card-why">
            {near && <li className="is-miss"><X size={14} aria-hidden /> {near.charAt(0).toUpperCase() + near.slice(1)}</li>}
            {why.map((t) => <li key={t}><Check size={14} aria-hidden /> {t}</li>)}
          </ul>
        )}

        <dl className="lv-card-specs">
          {specs(m, facts).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
        </dl>

        <div className="lv-card-do">
          <button
            type="button"
            className="lv-btn is-main"
            aria-pressed={inCart}
            onClick={() => {
              if (!inCart) cart.showToast("Hozzáadva — fent az „Ajánlatkérések”-nél találod");
              cart.toggle({ modelId: m.id, brandId: m.brand_id, modelName: m.name, brandName: m.brand_name, modelSlug: m.slug, brandSlug: m.brand_slug });
            }}
          >
            {inCart ? <Check size={16} aria-hidden /> : <ShoppingBag size={16} aria-hidden />}
            {inCart ? "Az ajánlatkérésben van" : "Ajánlatot kérek rá"}
          </button>
          <Link href={href} className="lv-btn">Minden adat</Link>
          <button
            type="button"
            className="lv-btn"
            aria-pressed={inCompare}
            disabled={compareFull}
            title={compareFull ? "Egyszerre négy autót lehet összevetni" : undefined}
            onClick={() => compare.toggle(token)}
          >
            {inCompare ? <Check size={15} aria-hidden /> : <GitCompareArrows size={15} aria-hidden />} {inCompare ? "Összevetésben" : "Összevetem"}
          </button>
        </div>
        <button type="button" className="lv-card-no" onClick={onThrowOut}>Nem érdekel, vedd ki</button>
      </div>
    </div>
  );
}
