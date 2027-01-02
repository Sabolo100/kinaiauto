"use client";

import { useCallback, useMemo, useState, useRef, useDeferredValue, useEffect, useLayoutEffect } from "react";
import Link from "next/link";
import {
  ArrowDownUp,
  GitCompareArrows,
  Grid2x2,
  LayoutGrid,
  Rows3,
} from "lucide-react";
import type {
  Brand,
  Category,
  Drive,
  ModelRow,
  PriceBand,
} from "@/lib/types";
import { fmtPrice } from "@/lib/format";
import { ModelCard } from "@/components/model-card";
import { CompareProvider, useCompare } from "@/components/compare-context";
import { CompareBar } from "@/components/compare-bar";
import { Hero } from "./hero";
import { Finder } from "./finder";
import { Visualization } from "./visualization";
import { LiveView, NO_FILTERS } from "./live/live-view";
import { bandsToRange, dealExpired, factsOf, matches, NEEDS, NEED_IDS, priceBounds, type FinderState, type NeedId, type PrioId } from "./live/match";
import { decodeState, encodeState, hasState, type HomeView } from "./live/url-state";
import { ViewSwitch } from "./live/view-switch";
import "./home.css";

const VIEW_KEY = "kinaiauto:nezet"; // the visitor's last choice, also read by the script in app/page.tsx
const DISMISSED_KEY = "kinaiauto:kivett"; // for this visit only
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

type Props = {
  /** Quotable hero paragraph, built on the server (lib/answers.ts). */
  answer: string;
  models: ModelRow[];
  brands: Brand[];
  categories: Category[];
  drives: Drive[];
  bands: PriceBand[];
  /** YYYY-MM-DD in Budapest when the page was rendered; promos past their last day do not count */
  today: string;
};

export function HomeApp(props: Props) {
  return (
    <CompareProvider>
      <HomeAppInner {...props} />
    </CompareProvider>
  );
}

function HomeAppInner({ answer, models, brands, categories, drives, bands, today }: Props) {
  const [cats, setCats] = useState<Set<string>>(new Set());
  const [prices, setPrices] = useState<Set<string>>(new Set());
  const [drv, setDrv] = useState<Set<string>>(new Set());
  const [brSel, setBrSel] = useState<Set<string>>(new Set());
  const [priceRange, setPriceRange] = useState<{ min: number; max: number } | null>(null);
  const [needs, setNeeds] = useState<ReadonlySet<NeedId>>(new Set());
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [prio, setPrio] = useState<PrioId | null>(null);
  const [view, setView] = useState<HomeView>("elo");
  const [ready, setReady] = useState(false);
  const [zoom, setZoom] = useState<1 | 2 | 3>(2); // 1=Áttekintő on mobile (set after mount)

  // Set Áttekintő (zoom=1) as default on narrow screens
  useEffect(() => {
    if (window.innerWidth < 640) setZoom(1);
  }, []);
  const [sort, setSort] = useState<string>("priceMin");
  const compare = useCompare();

  // Deferred filter values — chips/bar update instantly (immediate state),
  // the expensive model-grid re-render runs in the background (deferred).
  const dCats = useDeferredValue(cats);
  const dDrv = useDeferredValue(drv);
  const dBrSel = useDeferredValue(brSel);
  const dPrices = useDeferredValue(prices);
  const dPriceRange = useDeferredValue(priceRange);
  const isFiltering =
    dCats !== cats || dDrv !== drv || dBrSel !== brSel ||
    dPrices !== prices || dPriceRange !== priceRange;

  // Both views filter with the same rules (live/match.ts). A promo whose last
  // day is over does not make a car "akciós" any more.
  const fleet = useMemo(
    () => models.map((m) => (m.is_deal && dealExpired(m.deal_text, today) ? { ...m, is_deal: false, deal_text: null } : m)),
    [models, today],
  );
  const facts = useMemo(() => fleet.map(factsOf), [fleet]);
  const filtered = useMemo(() => {
    const s: FinderState = { cats: dCats, drv: dDrv, brSel: dBrSel, prices: dPrices, priceRange: dPriceRange, needs, dismissed };
    return models.filter((_, i) => matches(fleet[i], facts[i], s, bands));
  }, [models, fleet, facts, dCats, dBrSel, dDrv, dPrices, dPriceRange, needs, dismissed, bands]);

  // ── one state for both views, kept in the address ──────────────────────────
  const state = useMemo<FinderState>(
    () => ({ cats, drv, brSel, prices, priceRange, needs, dismissed }),
    [cats, drv, brSel, prices, priceRange, needs, dismissed],
  );
  const patch = useCallback((p: Partial<FinderState>) => {
    if (p.cats) setCats(new Set(p.cats));
    if (p.drv) setDrv(new Set(p.drv));
    if (p.brSel) setBrSel(new Set(p.brSel));
    if (p.prices) setPrices(new Set(p.prices));
    if (p.priceRange !== undefined) setPriceRange(p.priceRange);
    if (p.needs) setNeeds(p.needs);
    if (p.dismissed) setDismissed(p.dismissed);
  }, []);
  const clearFilters = () => patch({ ...NO_FILTERS, dismissed: new Set() });
  /** price bands picked in the list become a range on the live view's slider, where that means the same */
  const forSlider = ({ prices, priceRange }: Pick<FinderState, "prices" | "priceRange">) => {
    const range = priceRange ?? bandsToRange(prices, bands, priceBounds(models));
    return range ? { priceRange: range, prices: new Set<string>() } : { priceRange, prices };
  };

  const vocabulary = useMemo(() => ({ categories, drives, brands, bands, models }), [categories, drives, brands, bands, models]);
  useIsoLayoutEffect(() => {
    let last: string | null = null;
    try {
      last = localStorage.getItem(VIEW_KEY);
      const out = JSON.parse(sessionStorage.getItem(DISMISSED_KEY) ?? "[]");
      if (Array.isArray(out) && out.length) setDismissed(new Set(out.filter((x) => models.some((m) => m.id === x))));
    } catch {}
    const { dismissed: out, ...shared } = decodeState(window.location.search, vocabulary);
    const list = (shared.view ?? last) === "lista";
    if (hasState(window.location.search)) {
      patch(list ? shared : { ...shared, ...forSlider(shared) });
      if (out.size) setDismissed(out);
      setPrio(shared.prio);
    }
    if (list) setView("lista");
    setReady(true);
    // the address is read once, when the page opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!ready) return;
    try { sessionStorage.setItem(DISMISSED_KEY, JSON.stringify([...dismissed])); } catch {}
    const t = setTimeout(() => {
      const query = encodeState({ ...state, prio, view }, vocabulary, window.location.search);
      const next = window.location.pathname + (query ? `?${query}` : "") + window.location.hash;
      if (next !== window.location.pathname + window.location.search + window.location.hash) window.history.replaceState(null, "", next);
    }, 300);
    return () => clearTimeout(t);
  }, [ready, state, prio, view, vocabulary, dismissed]);

  const changeView = (v: HomeView) => {
    setView(v);
    if (v === "elo") patch(forSlider(state));
    try { localStorage.setItem(VIEW_KEY, v); } catch {}
  };
  useIsoLayoutEffect(() => {
    if (ready) document.querySelector("script[data-nezet]")?.removeAttribute("data-nezet");
  }, [ready, view]);
  // by then the cookie banner is on the page and live.css can see it for itself
  useEffect(() => {
    const t = setTimeout(() => document.querySelector("script[data-suti]")?.removeAttribute("data-suti"), 1500);
    return () => clearTimeout(t);
  }, []);

  const sorted = useMemo(() => {
    const [k, dir] = sort.endsWith("-desc")
      ? [sort.replace("-desc", ""), -1]
      : [sort, 1];
    const arr = [...filtered];
    arr.sort((a, b) => {
      const av = (a as Record<string, unknown>)[mapSortKey(k)] ?? 0;
      const bv = (b as Record<string, unknown>)[mapSortKey(k)] ?? 0;
      if (typeof av === "string" && typeof bv === "string") {
        return dir * av.localeCompare(bv, "hu");
      }
      return dir * (((av as number) || 0) - ((bv as number) || 0));
    });
    return arr;
  }, [filtered, sort]);

  if (view === "elo") {
    return (
      <LiveView
        answer={answer}
        models={fleet}
        brands={brands}
        categories={categories}
        drives={drives}
        bands={bands}
        state={state}
        prio={prio}
        onPatch={patch}
        onPrio={setPrio}
        onView={changeView}
      />
    );
  }

  return (
    <>
      <div className="container home-view-switch">
        <ViewSwitch view="lista" onChange={changeView} />
      </div>
      <Hero
        modelsCount={models.length}
        brandsCount={new Set(models.map((m) => m.brand_name)).size}
        answer={answer}
      />

      <Finder
        models={models}
        brands={brands}
        categories={categories}
        drives={drives}
        bands={bands}
        cats={cats}
        prices={prices}
        drv={drv}
        brSel={brSel}
        priceRange={priceRange}
        setCats={setCats}
        setPrices={setPrices}
        setDrv={setDrv}
        setBrSel={setBrSel}
        setPriceRange={setPriceRange}
        resultCount={filtered.length}
      />

      {/* Cards block */}
      <section className="block">
        <div className="container">
          <div className="block-head">
            <div>
              <div className="step">04 · Modellek</div>
              <h2>Válaszd ki, melyik tetszik!</h2>
            </div>
          </div>

          {/* Active filter summary */}
          {(cats.size > 0 || drv.size > 0 || brSel.size > 0 || prices.size > 0 || priceRange || needs.size > 0 || dismissed.size > 0) && (
            <div className="active-filters">
              <span className="af-label">Szűrők:</span>
              <FilterPill
                label="Kategória"
                selected={[...cats]}
                options={categories.map((c) => c.label_hu)}
                onToggle={(v) => setCats((p) => { const n = new Set(p); n.has(v) ? n.delete(v) : n.add(v); return n; })}
                onClear={() => setCats(new Set())}
              />
              <FilterPill
                label="Hajtás"
                selected={[...drv]}
                options={drives.map((d) => d.label_hu)}
                onToggle={(v) => setDrv((p) => { const n = new Set(p); n.has(v) ? n.delete(v) : n.add(v); return n; })}
                onClear={() => setDrv(new Set())}
              />
              <FilterPill
                label="Márka"
                selected={[...brSel]}
                options={brands.map((b) => b.name)}
                onToggle={(v) => setBrSel((p) => { const n = new Set(p); n.has(v) ? n.delete(v) : n.add(v); return n; })}
                onClear={() => setBrSel(new Set())}
              />
              <FilterPill
                label="Ár"
                selected={[...prices].map((id) => bands.find((b) => b.id === id)?.label_hu ?? id)}
                options={bands.map((b) => b.label_hu)}
                onToggle={(v) => {
                  const band = bands.find((b) => b.label_hu === v);
                  if (!band) return;
                  setPrices((p) => { const n = new Set(p); n.has(band.id) ? n.delete(band.id) : n.add(band.id); return n; });
                }}
                onClear={() => setPrices(new Set())}
              />
              {priceRange && (
                <div className="fpill-wrap">
                  <div className="fpill">
                    <span className="fpill-k">Ár</span>
                    <span className="fpill-v">{priceRange.min}–{priceRange.max} M Ft</span>
                    <button className="fpill-x" onClick={() => setPriceRange(null)} aria-label="Szűrő törlése">×</button>
                  </div>
                </div>
              )}
              {/* set in the live view */}
              <FilterPill
                label="Igény"
                selected={NEED_IDS.filter((n) => needs.has(n)).map((n) => NEEDS[n].label)}
                options={NEED_IDS.map((n) => NEEDS[n].label)}
                onToggle={(v) => {
                  const id = NEED_IDS.find((n) => NEEDS[n].label === v);
                  if (id) setNeeds((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
                }}
                onClear={() => setNeeds(new Set())}
              />
              {dismissed.size > 0 && (
                <div className="fpill-wrap">
                  <div className="fpill">
                    <span className="fpill-k">Kivéve:</span>
                    <span className="fpill-v">{dismissed.size} autó</span>
                    <button className="fpill-x" onClick={() => setDismissed(new Set())} aria-label="Kivett autók visszahozása">×</button>
                  </div>
                </div>
              )}
              <button className="af-clear-all" onClick={clearFilters}>
                Összes törlése
              </button>
            </div>
          )}

          <div className="grid-controls">
            <div className="left">
              <div className="zoom-toggle">
                <button
                  type="button"
                  data-z="1"
                  className={zoom === 1 ? "on" : undefined}
                  onClick={() => setZoom(1)}
                >
                  <Grid2x2 size={14} /> Áttekintő
                </button>
                <button
                  type="button"
                  data-z="2"
                  className={zoom === 2 ? "on" : undefined}
                  onClick={() => setZoom(2)}
                >
                  <LayoutGrid size={14} /> Alap
                </button>
                <button
                  type="button"
                  data-z="3"
                  className={zoom === 3 ? "on" : undefined}
                  onClick={() => setZoom(3)}
                >
                  <Rows3 size={14} /> Részletes
                </button>
              </div>
              <div className="sort-select">
                <ArrowDownUp size={14} style={{ color: "var(--ink-mute)" }} />
                <select
                  value={sort}
                  onChange={(e) => setSort(e.target.value)}
                  aria-label="Rendezés"
                >
                  <option value="priceMin">Rendezés: Ár szerint (növekvő)</option>
                  <option value="priceMax-desc">Ár szerint (csökkenő)</option>
                  <option value="length-desc">Hossz szerint</option>
                  <option value="trunk-desc">Csomagtartó szerint</option>
                  <option value="range-desc">Hatótáv szerint</option>
                  <option value="power-desc">Teljesítmény szerint</option>
                  <option value="brand">Márkanév szerint</option>
                </select>
              </div>
            </div>
            <div
              className="mono"
              style={{ fontSize: 11.5, color: "var(--ink-mute)" }}
            >
              {filtered.length} találat · {brands.length} márka
            </div>
          </div>
          {sorted.length === 0 ? (
            <div
              style={{
                padding: "64px 24px",
                textAlign: "center",
                color: "var(--ink-soft)",
                fontFamily: "var(--font-instrument), serif",
                fontSize: 24,
                background: "var(--surface)",
                border: "1px solid var(--line)",
                borderRadius: 6,
              }}
            >
              Nincs találat — próbálj szűkíteni a szűrőkön.
            </div>
          ) : (
            <div
              className={`cards zoom-${zoom}`}
              style={{ opacity: isFiltering ? 0.65 : 1, transition: "opacity 0.15s" }}
            >
              {sorted.map((m) => (
                <ModelCard
                  key={m.id}
                  model={m}
                  zoom={zoom}
                  isSelected={compare.has({
                    brand: m.brand_name,
                    name: m.name,
                  })}
                  onToggleCompare={() =>
                    compare.toggle({
                      brand: m.brand_name,
                      name: m.name,
                    })
                  }
                  hideTags={{
                    category: cats.size > 0,
                    drive: drv.size > 0,
                  }}
                />
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Visualization */}
      <section className="block">
        <div className="container">
          <div className="block-head">
            <div>
              <div className="step">05 · Kínálat-vizualizáció</div>
              <h2>
                Lásd a <em>különbségek</em> méretét.
              </h2>
              <p className="sub">
                A szűrt modellek egy számegyenesen helyezkednek el. Két autó ára
                közelebb van, mint hinnéd? Egy modell csomagtartója kiugró? Itt
                szemmel láthatóvá válnak az arányok.
              </p>
            </div>
          </div>
          <Visualization models={filtered} />
        </div>
      </section>

      <div style={{ marginTop: 8, marginBottom: 16, textAlign: "center" }}>
        <Link
          href="/kinalat"
          className="btn"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            height: 44,
            padding: "0 22px",
            border: "1px solid var(--ink)",
            borderRadius: 999,
            background: "var(--ink)",
            color: "#fff",
            fontSize: 14,
          }}
        >
          <GitCompareArrows size={14} /> Részletesebb függőleges nézethez →
          Kínálat
        </Link>
      </div>
      <CompareBar />
    </>
  );
}

function FilterPill({
  label,
  selected,
  options,
  onToggle,
  onClear,
}: {
  label: string;
  selected: string[];
  options: string[];
  onToggle: (v: string) => void;
  onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  if (!selected.length) return null;

  const handleEnter = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setOpen(true);
  };
  const handleLeave = () => {
    timerRef.current = setTimeout(() => setOpen(false), 120);
  };

  return (
    <div className="fpill-wrap" onMouseEnter={handleEnter} onMouseLeave={handleLeave}>
      <div className="fpill">
        <span className="fpill-k">{label}:</span>
        <span className="fpill-v">{selected.join(", ")}</span>
        <button
          className="fpill-x"
          onClick={(e) => { e.stopPropagation(); onClear(); }}
          aria-label={`${label} szűrő törlése`}
        >×</button>
      </div>
      {open && (
        <div className="fpill-dd">
          {options.map((opt) => {
            const on = selected.includes(opt);
            return (
              <button
                key={opt}
                className={`fpill-opt ${on ? "on" : ""}`}
                onClick={() => onToggle(opt)}
              >
                <span className="fpill-check">{on ? "✓" : ""}</span>
                {opt}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function mapSortKey(k: string): string {
  // map UI sort keys to ModelRow column names
  return (
    {
      priceMin: "price_min_m_ft",
      priceMax: "price_max_m_ft",
      length: "length_mm",
      trunk: "trunk_l",
      range: "range_km",
      power: "power_hp",
      brand: "brand_name",
    } as Record<string, string>
  )[k] ?? k;
}
