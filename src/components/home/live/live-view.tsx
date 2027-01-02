"use client";

// "Élő nézet": every car is on one screen and the ones that do not fit drive off
// as you filter, until only the few that suit you are left.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDownWideNarrow, Banknote, CarFront, Compass, GitCompareArrows, Link2, ListChecks, Pause, Play, ShoppingBag, Tag, X, Zap,
  type LucideIcon,
} from "lucide-react";
import type { Brand, Category, Drive, ModelRow, PriceBand } from "@/lib/types";
import { encodeCompareToken } from "@/lib/format";
import { useCompare } from "@/components/compare-context";
import { useQuoteCart } from "@/components/quote-context";
import { CarCard } from "./car-card";
import { CarStage, type Seat } from "./car-stage";
import { FiltersPanel, GROUP_LABEL, GROUPS, PrioOptions, PRIO_LABEL, type GroupId } from "./filters-panel";
import { Guide } from "./guide";
import {
  activeCount, closest, factsOf, failures, matches, nearMisses, NEEDS, optionCounts, priceBounds, PRIOS, rankBy, reliefs, without,
  type Criterion, type FinderState, type PrioId,
} from "./match";
import { Odometer } from "./odometer";
import { rangeLabel } from "./price-control";
import type { HomeView } from "./url-state";
import { ViewSwitch } from "./view-switch";
import "./live.css";

const FINALE = 6; // from here on it is about choosing, not filtering
const NOTHING: ReadonlySet<never> = new Set();
export const NO_FILTERS = { cats: NOTHING, drv: NOTHING, brSel: NOTHING, prices: NOTHING, priceRange: null, needs: NOTHING } as const;

const DOCK: Record<GroupId, { label: string; icon: LucideIcon }> = {
  ar: { label: "Keret", icon: Banknote },
  hajtas: { label: "Hajtás", icon: Zap },
  igeny: { label: "Igények", icon: ListChecks },
  tipus: { label: "Típus", icon: CarFront },
  marka: { label: "Márka", icon: Tag },
  fontos: { label: "Rangsor", icon: ArrowDownWideNarrow },
};
const PRIO_HINT: Record<PrioId, string> = {
  ar: "Középen, a legnagyobb körben a legolcsóbb.",
  hatotav: "Középen, amelyik egy töltéssel a legmesszebb megy.",
  csomagter: "Középen, amelyikbe a legtöbb csomag fér.",
  ero: "Középen, a legnagyobb körben a legerősebb.",
};
/** 3.6 m → 0.85, 5.4 m → 1.15 */
const bulk = (mm: number | null) => 0.85 + 0.3 * Math.max(0, Math.min(1, ((mm ?? 4500) - 3600) / 1800));
const criterionLabel = (c: Criterion) => (c === "ar" || c === "hajtas" || c === "tipus" || c === "marka" ? GROUP_LABEL[c] : NEEDS[c].label);

type Props = {
  answer: string;
  models: ModelRow[];
  brands: Brand[];
  categories: Category[];
  drives: Drive[];
  bands: PriceBand[];
  state: FinderState;
  prio: PrioId | null;
  onPatch: (p: Partial<FinderState>) => void;
  onPrio: (p: PrioId | null) => void;
  onView: (v: HomeView) => void;
};

export function LiveView({ answer, models, brands, categories, drives, bands, state, prio, onPatch, onPrio, onView }: Props) {
  const router = useRouter();
  const cart = useQuoteCart();
  const compare = useCompare();
  const [open, setOpen] = useState<GroupId | null>(null);
  const [guide, setGuide] = useState(false);
  const [wantNear, setWantNear] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [wide, setWide] = useState(true);
  const [keys, setKeys] = useState(false); // the keyboard is on the stage

  // ── who is on stage ────────────────────────────────────────────────────────
  const facts = useMemo(() => models.map(factsOf), [models]);
  const bounds = useMemo(() => priceBounds(models), [models]);
  const fails = useMemo(
    () => models.map((m, i) => (state.dismissed.has(m.id) ? null : failures(m, facts[i], state, bands))),
    [models, facts, state, bands],
  );
  const counts = useMemo(() => optionCounts(models, facts, state, bands), [models, facts, state, bands]);
  const fitting = useMemo(
    () => models.map((_, i) => i).filter((i) => fails[i]?.length === 0).sort((a, b) => (models[a].price_min_m_ft ?? 1e9) - (models[b].price_min_m_ft ?? 1e9)),
    [models, fails],
  );
  const n = fitting.length;
  const near = useMemo(() => (n ? nearMisses : closest)(models, facts, state, bands), [n, models, facts, state, bands]);
  const active = activeCount(state);
  const showNear = near.length > 0 && (wantNear || n === 0);

  // a ranking by range means nothing when no electric car is left
  const canRank = useCallback((p: PrioId) => fitting.some((i) => PRIOS[p].value(models[i], facts[i]) != null), [fitting, models, facts]);
  const by = prio && canRank(prio) ? prio : null;
  const ranked = !!by || showNear;
  const seats = useMemo<Seat[]>(() => {
    const ranks = by ? rankBy(by, models, facts, fitting) : null;
    const extra = showNear ? near.map((x) => ({ index: x.index, weight: n ? 0.72 : 1, near: x.reason })) : [];
    // without a ranking a longer car gets a slightly bigger disc, the last few are all equal
    if (!ranks) return [...fitting.map((index) => ({ index, weight: n > FINALE ? bulk(models[index].length_mm) : 1 })), ...extra];
    const order = [...fitting].sort((a, b) => (ranks.get(a) ?? 1e9) - (ranks.get(b) ?? 1e9));
    return [
      ...order.map((index) => {
        const rank = ranks.get(index);
        return { index, rank: rank ?? undefined, weight: rank == null ? 0.58 : n < 2 ? 1 : 1.7 - 1.02 * (rank / (n - 1)) ** 0.5 };
      }),
      ...extra.map((x) => ({ ...x, weight: 0.58 })),
    ];
  }, [by, models, facts, fitting, near, showNear, n]);

  // ── the open card ──────────────────────────────────────────────────────────
  const at = picked ? seats.findIndex((s) => models[s.index].id === picked) : -1;
  const card = at >= 0 ? seats[at] : null;
  // a car that leaves takes its card with it, and does not bring it back later
  useEffect(() => { if (picked && at < 0) setPicked(null); }, [picked, at]);
  const section = useRef<HTMLElement>(null);
  /** the keyboard goes to the car where it was last, or to the one nearest to that */
  const toStage = () => {
    const find = (css: string) => section.current?.querySelector<HTMLElement>(css);
    (find('.lv-disc[tabindex="0"]') ?? find("#autok"))?.focus({ preventScroll: true });
  };
  const closeCard = useCallback(() => {
    setPicked((id) => {
      if (id) requestAnimationFrame(() => section.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"] a`)?.focus({ preventScroll: true }));
      return null;
    });
  }, []);
  const select = useCallback((id: string) => { setOpen(null); setPicked((p) => (p === id ? null : id)); }, []);
  const throwOut = useCallback((id: string) => {
    setPicked((p) => (p === id ? null : p));
    onPatch({ dismissed: new Set([...state.dismissed, id]) });
  }, [onPatch, state.dismissed]);

  const closeSheet = useCallback(() => {
    setOpen((g) => {
      if (g) requestAnimationFrame(() => section.current?.querySelector<HTMLElement>(`[data-dock="${g}"]`)?.focus({ preventScroll: true }));
      return null;
    });
  }, []);
  useEffect(() => {
    if (open) section.current?.querySelector<HTMLElement>(`#lv-h-${open}`)?.focus({ preventScroll: true });
  }, [open]);

  const somethingOpen = !!card || !!open || guide;
  useEffect(() => {
    if (!somethingOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (card) closeCard();
      else { closeSheet(); setGuide(false); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [somethingOpen, card, closeCard, closeSheet]);

  // ── what the head says ─────────────────────────────────────────────────────
  const narrowed = active > 0 || state.dismissed.size > 0;
  const what = narrowed ? "autó" : "kínai autó";
  const verb = !narrowed ? "kapható itthon" : active && (n > FINALE || !n) ? "felel meg" : "maradt";
  // one calm announcement after the last change, not one per car
  const [spoken, setSpoken] = useState("");
  const told = useRef(false);
  useEffect(() => {
    if (!told.current) { told.current = true; return; }
    const t = setTimeout(() => setSpoken(n ? `${n} ${what} ${verb}.` : "Ennek egyik autó sem felel meg."), 700);
    return () => clearTimeout(t);
  }, [n, what, verb, active]);
  const thrownOut = !n && models.some((m, i) => state.dismissed.has(m.id) && !failures(m, facts[i], state, bands).length);
  const hint = !n
    ? `${thrownOut ? "Mindet kivetted, ami megfelelt." : "Ennyi mindent együtt egyik sem tud."}${near.length ? " Ezek állnak hozzá a legközelebb:" : ""}`
    : keys ? "Nyilakkal lépkedsz, Enterrel nyitod meg, Delete-tel veszed ki."
    : showNear ? "A szaggatott körben lévők egyetlen dologban térnek el."
    : prio && !by ? "Hatótáv szerint csak az elektromosakat rangsoroljuk."
    : by && n > 1 ? PRIO_HINT[by]
    : !active ? "Mondd meg, mi fontos, a többi autó eltűnik."
    : n > 12 ? `${wide ? "Balról jobbra" : "Fentről lefelé"} drágulnak, a nagyobb kör hosszabb autó.`
    : n > 1 ? "Ami nem tetszik, húzd le a képről."
    : "Nézd meg közelebbről, vagy lazíts egy feltételen.";
  const relief = n ? [] : reliefs(models, facts, state, bands).slice(0, 3);

  const drop = <T,>(set: ReadonlySet<T>, v: T) => new Set([...set].filter((x) => x !== v));
  const chips: { key: string; label: string; off: () => void; title?: string }[] = [
    ...(state.priceRange ? [{ key: "ar", label: rangeLabel(state.priceRange, ...bounds), off: () => onPatch({ priceRange: null }) }] : []),
    ...bands.filter((b) => state.prices.has(b.id)).map((b) => ({ key: b.id, label: b.label_hu, off: () => onPatch({ prices: drop(state.prices, b.id) }) })),
    ...[...state.drv].map((v) => ({ key: v, label: v, off: () => onPatch({ drv: drop(state.drv, v) }) })),
    ...[...state.needs].map((v) => ({ key: v, label: NEEDS[v].label, off: () => onPatch({ needs: drop(state.needs, v) }) })),
    ...[...state.cats].map((v) => ({ key: v, label: v, off: () => onPatch({ cats: drop(state.cats, v) }) })),
    ...[...state.brSel].map((v) => ({ key: v, label: v, off: () => onPatch({ brSel: drop(state.brSel, v) }) })),
    ...(prio ? [{ key: "prio", label: `Nagyobb, ami ${PRIO_LABEL[prio]}`, off: () => onPrio(null) }] : []),
    ...(state.dismissed.size ? [{ key: "ki", label: `${state.dismissed.size} autó kivéve`, title: "Visszahozom őket", off: () => onPatch({ dismissed: new Set() }) }] : []),
  ];
  const clearAll = () => { onPatch({ ...NO_FILTERS, dismissed: new Set() }); onPrio(null); setWantNear(false); };

  const groupActive: Record<GroupId, boolean> = {
    ar: !!state.priceRange || state.prices.size > 0, hajtas: state.drv.size > 0, igeny: state.needs.size > 0, tipus: state.cats.size > 0, marka: state.brSel.size > 0, fontos: !!prio,
  };
  const finale = active > 0 && n > 0 && n <= FINALE;
  const compareHref = (list: { brand: string; name: string }[]) => `/osszehasonlitas?models=${list.map((c) => encodeCompareToken(c.brand, c.name)).join(",")}`;

  async function share() {
    const url = window.location.href;
    if (navigator.share && window.matchMedia("(pointer: coarse)").matches) {
      await navigator.share({ title: "Kínai autók, a mi szűrőnkkel", url }).catch(() => {}); // they closed the share sheet
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      cart.showToast("Link másolva, küldd el annak, akivel együtt döntesz");
    } catch {
      cart.showToast("A böngésző nem engedte a másolást. A link a címsorban van, onnan kimásolhatod.");
    }
  }

  return (
    <>
      <section ref={section} className="lv" data-card={card ? "" : undefined} data-sheet={open || guide ? "" : undefined}>
        <header className="lv-head" data-watch>
          <h1 data-zone>
            Találd meg új kínai autódat{" "}
            <span>kategória és ár alapján — majd kérj ajánlatokat egy kattintással.</span>
          </h1>
          <div className="lv-count" data-zone>
            <Odometer value={n} />
            <p><span className="lv-sr">{n} </span>{what}<span className="lv-verb"> {verb}</span>{narrowed && <small> {models.length} közül</small>}</p>
            {active > 0 && n > 0 && near.length > 0 && (
              <button type="button" className="lv-near-toggle" aria-pressed={wantNear} onClick={() => setWantNear(!wantNear)}>
                +{near.length} majdnem jó
              </button>
            )}
          </div>
          <p className="lv-hint" data-zone>{hint}</p>
          {!active && !guide && (
            <button type="button" className="lv-help" data-zone onClick={() => { setGuide(true); setOpen(null); setPicked(null); }}>
              <Compass size={14} aria-hidden /> Segíts választani
            </button>
          )}
          {relief.length > 0 && (
            <div className="lv-relief" data-zone>
              <span>Engedj el egyet:</span>
              {relief.map((r) => (
                <button key={r.criterion} type="button" className="lv-chip" onClick={() => { const s = without(state, r.criterion); onPatch(s); }}>
                  {criterionLabel(r.criterion)} <b>+{r.gain}</b>
                </button>
              ))}
            </div>
          )}
          {chips.length > 0 && (
            <div className="lv-chips" data-zone>
              {chips.map((c) => (
                <button key={c.key} type="button" className="lv-chip" title={c.title ?? "Szűrő törlése"} onClick={c.off}>
                  {c.label} <X size={12} aria-hidden /><span className="lv-sr"> törlése</span>
                </button>
              ))}
              {chips.length > 1 && <button type="button" className="lv-clear" onClick={clearAll}>Mindet törlöm</button>}
            </div>
          )}
        </header>

        <ViewSwitch view="elo" onChange={onView} />
        <a
          className="lv-skip"
          href="#autok"
          onClick={(e) => { e.preventDefault(); toStage(); }}
        >
          Ugrás az autókhoz
        </a>

        {guide ? (
          <Guide
            drives={drives}
            state={state}
            left={n}
            priceBounds={bounds}
            canRank={canRank}
            countFor={(patch) => { const s = { ...state, ...patch }; return models.filter((m, i) => matches(m, facts[i], s, bands)).length; }}
            onAnswer={(patch, p) => { if (patch) onPatch(patch); if (p !== undefined) onPrio(p); }}
            onClose={() => setGuide(false)}
          />
        ) : (
          <FiltersPanel
            models={models}
            brands={brands}
            categories={categories}
            drives={drives}
            state={state}
            counts={counts}
            prio={prio}
            fits={(i) => fails[i]?.length === 0}
            couldFit={(i) => !!fails[i]?.every((c) => c === "ar")}
            onPatch={onPatch}
            onPrio={onPrio}
            canRank={canRank}
            open={open}
            onClose={closeSheet}
            priceBounds={bounds}
          />
        )}

        <CarStage
          models={models}
          facts={facts}
          seats={seats}
          ranked={ranked}
          prio={by}
          selected={card ? picked : null}
          inCart={cart.has}
          paused={paused}
          onSelect={select}
          onThrowOut={throwOut}
          onWide={setWide}
          onKeys={setKeys}
        />

        <div className="lv-bar">
          <div className="lv-tools">
            <button type="button" onClick={() => setPaused(!paused)} aria-label={paused ? "Lebegés indítása" : "Lebegés megállítása"} title={paused ? "Lebegés indítása" : "Lebegés megállítása"}>
              {paused ? <Play size={15} aria-hidden /> : <Pause size={15} aria-hidden />}
            </button>
            <button type="button" onClick={share} aria-label="Link másolása ehhez a válogatáshoz" title="Link másolása ehhez a válogatáshoz"><Link2 size={16} aria-hidden /></button>
          </div>
          {finale ? (
            <div className="lv-finale">
              {n > 1 && n <= 4 && (
                <Link className="lv-btn" href={compareHref(fitting.map((i) => ({ brand: models[i].brand_name, name: models[i].name })))}>
                  <GitCompareArrows size={15} aria-hidden /> Összevetem őket
                </Link>
              )}
              <button
                type="button"
                className="lv-btn is-main"
                onClick={() => {
                  for (const i of fitting) {
                    const m = models[i];
                    cart.add({ modelId: m.id, brandId: m.brand_id, modelName: m.name, brandName: m.brand_name, modelSlug: m.slug, brandSlug: m.brand_slug });
                  }
                  router.push("/ajanlatkeres");
                }}
              >
                <ShoppingBag size={15} aria-hidden /> Ajánlatot kérek {n > 1 ? "mindre" : "rá"}
              </button>
            </div>
          ) : (
            <div className="lv-prio" role="group" aria-label={GROUP_LABEL.fontos}>
              <span className="is-long" aria-hidden>Legyen nagyobb, ami</span>
              <span className="is-short" aria-hidden>Nagyobb, ami</span>
              <PrioOptions prio={prio} onPrio={onPrio} canRank={canRank} />
            </div>
          )}
          {compare.items.length > 0 && (
            <Link className="lv-btn lv-compare" href={compareHref(compare.items)}>
              <GitCompareArrows size={15} aria-hidden /> Összevetés ({compare.items.length})
            </Link>
          )}
        </div>

        {card && (
          <CarCard
            m={models[card.index]}
            facts={facts[card.index]}
            state={state}
            bands={bands}
            near={card.near}
            place={{ at: at + 1, of: seats.length }}
            onClose={closeCard}
            onStep={(by) => setPicked(models[seats[(at + by + seats.length) % seats.length].index].id)}
            onThrowOut={() => { throwOut(models[card.index].id); requestAnimationFrame(toStage); }}
          />
        )}

        <div className="lv-dock" role="group" aria-label="Szűrők">
          {GROUPS.map((g) => {
            const { label, icon: Icon } = DOCK[g];
            return (
              <button key={g} type="button" data-dock={g} aria-expanded={open === g} aria-controls="lv-panel" data-active={groupActive[g] ? "" : undefined} onClick={() => { setGuide(false); setPicked(null); setOpen(open === g ? null : g); }}>
                <Icon size={18} strokeWidth={1.8} aria-hidden />
                {label}
              </button>
            );
          })}
        </div>

        <p className="lv-sr" role="status">{spoken}</p>
      </section>

      <section className="lv-after">
        <div className="container">
          <p className="answer-capsule">{answer}</p>
          <p className="lv-more">
            <button type="button" onClick={() => { onView("lista"); window.scrollTo({ top: 0 }); }}>Ugyanez listában, kártyákkal</button>
            <Link href="/kinalat">Kínálat grafikonon</Link>
            <Link href="/markak">Márkák</Link>
          </p>
        </div>
      </section>
    </>
  );
}
