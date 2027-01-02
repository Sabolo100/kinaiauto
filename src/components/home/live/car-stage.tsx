"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties } from "react";
import type { ModelRow } from "@/lib/types";
import { photoUrl } from "@/lib/media-urls";
import { cutoutOf } from "./cutouts";
import { speedAt, StageEngine, type Spot, type Trace } from "./engine";
import { magnify, neighbour, plan, type Area, type Circle, type Rect } from "./layout";
import { fullName, mft, PRIOS, type Facts, type PrioId } from "./match";

/** One place on the stage, best first when there is a ranking, cheapest first otherwise. */
export type Seat = { index: number; weight: number; rank?: number; near?: string };

type Props = {
  models: ModelRow[];
  facts: Facts[];
  seats: Seat[];
  /** seats come best first, and the best takes the middle */
  ranked: boolean;
  prio: PrioId | null;
  selected: string | null;
  inCart: (id: string) => boolean;
  paused: boolean;
  onSelect: (id: string) => void;
  onThrowOut: (id: string) => void;
  /** tells whether the cars run left to right (true) or top to bottom */
  onWide: (wide: boolean) => void;
  /** the keyboard came to or left the stage */
  onKeys: (on: boolean) => void;
};
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
const CALM = "(prefers-reduced-motion: reduce)";
const TOUCH = "(hover: none)";

/**
 * The diameter from which discs carry a name: each for itself in a ranking, otherwise all or none.
 * A finger cannot hover to ask for a name, so on a touch screen names come sooner.
 */
const namesFrom = (alone: boolean) => (window.matchMedia(TOUCH).matches ? 64 : alone ? 78 : 92);
/** What a disc of this diameter has room for; live.css styles the words by these names. */
const wordsFor = (d: number, least = 92) => (d >= 340 ? "name price brand big" : d >= 220 ? "name price brand" : d >= 132 ? "name price" : d >= least ? "name" : "");

// Floating is made by script because of Safari: at every turn of a CSS animation it
// recalculates the page, and 89 discs take a dozen turns a second. These take none.
// Every disc has its own pace and starts somewhere else in the movement.
const drift = (li: HTMLElement) => {
  const k = Number(li.style.getPropertyValue("--i"));
  return li.querySelector(".lv-float")!.animate(
    [{ translate: "-1.7% 1.5%" }, { translate: "1.9% -2.2%" }],
    { duration: 5000 + ((k * 7) % 9) * 450, delay: ((k * -2.37) % 9) * 1000, iterations: Infinity, direction: "alternate", easing: "ease-in-out" },
  );
};

// The page is served with every car already in place. These are the places for a
// typical laptop and a typical phone, as percentages; the real layout takes over
// from there once the script runs.
const FIRST_WIDE: Area = {
  w: 1040, h: 752,
  zones: [{ x: 0, y: 0, w: 390, h: 54 }, { x: 0, y: 60, w: 240, h: 54 }, { x: 0, y: 116, w: 352, h: 22 }, { x: 0, y: 140, w: 148, h: 30 }, { x: 860, y: 0, w: 180, h: 38 }],
};
const FIRST_TALL: Area = { w: 359, h: 440, zones: [] };
function firstPlaces(n: number) {
  const places = (a: Area) => {
    const c = plan({ area: a, gap: 7, now: Array(n).fill(null) });
    return { c, d: [((c[0]?.r ?? 0) * 200) / a.w, ((c[0]?.r ?? 0) * 200) / a.h], a };
  };
  const wide = places(FIRST_WIDE), tall = places(FIRST_TALL);
  const pct = (v: number, of: number) => Math.round((v / of) * 10000) / 100;
  return {
    size: { "--dw": pct(wide.d[0], 100), "--dh": pct(wide.d[1], 100), "--tw": pct(tall.d[0], 100), "--th": pct(tall.d[1], 100) } as CSSProperties,
    at: (k: number) => ({
      "--x": pct(wide.c[k].x, wide.a.w), "--y": pct(wide.c[k].y, wide.a.h),
      "--tx": pct(tall.c[k].x, tall.a.w), "--ty": pct(tall.c[k].y, tall.a.h),
    }),
  };
}

export function CarStage({ models, facts, seats, ranked, prio, selected, inCart, paused, onSelect, onThrowOut, onWide, onKeys }: Props) {
  const list = useRef<HTMLUListElement>(null);
  const engine = useRef<StageEngine | null>(null);
  const area = useRef<Area | null>(null);
  const base = useRef<Circle[]>([]);
  /** a word level for all discs, or null when each speaks for itself (in a ranking) */
  const says = useRef<string | null>(null);
  const hover = useRef<string | null>(null);
  const remeasure = useRef<(() => boolean) | null>(null);
  const away = useRef(false);
  const seatsNow = useRef(seats);
  const rankedNow = useRef(ranked);
  const pausedNow = useRef(paused);
  seatsNow.current = seats;
  rankedNow.current = ranked;
  pausedNow.current = paused;

  // cheapest first, fixed for the life of the page: this is also the reading order
  const byPrice = useMemo(
    () => models.map((_, i) => i).sort((a, b) => (models[a].price_min_m_ft ?? 1e9) - (models[b].price_min_m_ft ?? 1e9)),
    [models],
  );
  const first = useMemo(() => firstPlaces(models.length), [models.length]);

  const item = (id: string) => list.current?.querySelector<HTMLLIElement>(`[data-id="${CSS.escape(id)}"]`) ?? null;

  // For the Tab key the whole stage is one stop; the arrow keys go from car to car.
  // Set by hand, so that without the script every link stays reachable by Tab.
  const stop = useRef<string | null>(null);
  const setStop = useCallback((id: string | null) => {
    stop.current = id;
    for (const li of list.current?.querySelectorAll<HTMLLIElement>("[data-id]") ?? []) li.querySelector("a")!.tabIndex = li.dataset.id === id ? 0 : -1;
  }, []);

  /** Hands the places to the engine, with the disc under the pointer grown. */
  const send = useCallback(() => {
    const a = area.current, s = seatsNow.current;
    if (!a || !engine.current) return;
    const k = hover.current ? s.findIndex((x) => models[x.index].id === hover.current) : -1;
    let places = base.current;
    if (k >= 0 && places[k]) {
      const r = places[k].r;
      const grown = Math.max(r * 1.06, Math.min(r < 92 ? 92 : r, Math.min(a.w, a.h) * 0.32));
      places = magnify(places, k, grown, a, gapFor(a, s.length));
    }
    // only the disc under the pointer is drawn bigger, its neighbours just move and shrink a little
    const least = namesFrom(true);
    const spot = (c: Circle, i: number): Spot => {
      const d = 2 * (i === k ? c : base.current[i]).r;
      return { ...c, box: d, says: i === k ? wordsFor(d) : says.current ?? wordsFor(d, least) };
    };
    engine.current.place(new Map(s.map((x, i) => [models[x.index].id, spot(places[i], i)])), a, hover.current);
  }, [models]);

  const arrange = useCallback(() => {
    const a = area.current, s = seatsNow.current;
    if (!a || !engine.current) return;
    base.current = plan({
      area: a,
      gap: gapFor(a, s.length),
      now: s.map((x) => engine.current!.at(models[x.index].id)),
      weights: s.some((x) => x.weight !== 1) ? s.map((x) => x.weight) : undefined,
      ranked: rankedNow.current,
    });
    // Without a ranking every disc says as much as the smallest one has room for, so
    // names and prices are on all of them or on none.
    says.current = rankedNow.current ? null : wordsFor(Math.min(...base.current.map((c) => c.r)) * 2, namesFrom(false));
    send();
  }, [models, send]);

  const setHover = useCallback((id: string | null) => {
    if (hover.current === id) return;
    if (hover.current) item(hover.current)?.removeAttribute("data-hover");
    hover.current = id;
    if (id) item(id)?.setAttribute("data-hover", "");
    send();
  }, [send]);

  // take over the server-rendered discs and keep an eye on the stage's size
  useIsoLayoutEffect(() => {
    const ul = list.current;
    if (!ul) return;
    const calm = window.matchMedia(CALM);
    const e = new StageEngine({
      instant: () => calm.matches,
      draw: (el, d, words, crowd) => {
        el.style.setProperty("--d", `${d}px`);
        el.style.setProperty("--glide", crowd ? "0s" : "");
        if (words) el.dataset.says = words;
        else delete el.dataset.says;
        const img = el.querySelector("img");
        if (img) img.sizes = `${Math.ceil(d * 1.04)}px`;
      },
      drift,
    });
    const origin = ul.getBoundingClientRect();
    for (const li of ul.querySelectorAll<HTMLLIElement>("[data-id]")) {
      const r = li.getBoundingClientRect();
      e.adopt(li.dataset.id!, li, { x: r.left - origin.left + r.width / 2, y: r.top - origin.top + r.height / 2, r: r.width / 2 });
    }
    engine.current = e;

    const measure = () => {
      const o = ul.getBoundingClientRect();
      const taken: Rect[] = [];
      for (const z of ul.parentElement?.querySelectorAll<HTMLElement>("[data-zone]") ?? []) {
        const r = z.getBoundingClientRect();
        const x = Math.max(0, r.left - o.left), y = Math.max(0, r.top - o.top);
        const right = Math.min(o.width, r.right - o.left), bottom = Math.min(o.height, r.bottom - o.top);
        if (r.width && right > x && bottom > y) taken.push({ x, y, w: right - x, h: bottom - y });
      }
      const next: Area = { w: Math.max(120, o.width), h: Math.max(90, o.height), zones: taken };
      if (JSON.stringify(next) === JSON.stringify(area.current)) return false;
      area.current = next;
      onWide(next.w >= next.h);
      return true;
    };
    remeasure.current = measure;
    measure();
    arrange();
    // one frame later: a sheet or card that just opened is painted first, then the cars make room
    let later = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(later);
      later = requestAnimationFrame(() => { if (measure()) arrange(); });
    });
    ro.observe(ul);
    ul.parentElement?.querySelectorAll("[data-watch]").forEach((z) => ro.observe(z));
    // nobody is looking: no need to float
    const io = new IntersectionObserver((seen) => { away.current = !seen[seen.length - 1].isIntersecting; e.hush(away.current || pausedNow.current); });
    io.observe(ul);
    calm.addEventListener("change", send);
    return () => {
      cancelAnimationFrame(later);
      calm.removeEventListener("change", send);
      ro.disconnect();
      io.disconnect();
      e.destroy();
      engine.current = null;
      area.current = null;
    };
  }, [arrange, send, onWide]);

  useIsoLayoutEffect(() => engine.current?.hush(away.current || paused), [paused]);

  useIsoLayoutEffect(() => {
    const on = new Set(seats.map((s) => models[s.index].id));
    if (hover.current && !on.has(hover.current)) {
      item(hover.current)?.removeAttribute("data-hover");
      hover.current = null;
    }
    // a car that just left hands the keyboard focus to the car nearest to it
    const focused = document.activeElement?.closest<HTMLElement>("[data-id]");
    const orphan = focused && list.current?.contains(focused) && !on.has(focused.dataset.id!) ? focused.dataset.id! : null;
    if (orphan || !stop.current || !on.has(stop.current)) {
      const from = engine.current?.at(orphan ?? stop.current ?? "");
      const far = (s: Seat) => { const c = engine.current?.at(models[s.index].id); return from && c ? Math.hypot(c.x - from.x, c.y - from.y) : 1e9; };
      const next = from ? seats.reduce<Seat | undefined>((a, b) => (!a || far(b) < far(a) ? b : a), undefined) : seats[0];
      setStop(next ? models[next.index].id : null);
    }
    for (const li of list.current?.querySelectorAll<HTMLLIElement>("[data-thrown]") ?? []) if (on.has(li.dataset.id!)) li.removeAttribute("data-thrown");
    if (orphan) (stop.current ? item(stop.current)?.querySelector("a") : list.current)?.focus({ preventScroll: true });
    remeasure.current?.(); // the head may have gained or lost a line
    arrange();
  }, [seats, arrange, models, setStop]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const k = seats.findIndex((s) => models[s.index].id === stop.current);
    if (k < 0 || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      return onThrowOut(models[seats[k].index].id);
    }
    const step = ARROWS[e.key];
    const to = step ? neighbour(base.current, k, ...step) : e.key === "Home" ? 0 : e.key === "End" ? seats.length - 1 : -1;
    if (step || to >= 0) e.preventDefault();
    if (to >= 0) item(models[seats[to].index].id)?.querySelector("a")?.focus({ preventScroll: true });
  };

  // ── pointer ────────────────────────────────────────────────────────────────
  const grab = useRef<{ id: string; pointer: number; x0: number; y0: number; dx: number; dy: number; trail: Trace[]; moving: boolean } | null>(null);
  const swallowClick = useRef(false);
  const local = (e: React.PointerEvent) => {
    const o = list.current!.getBoundingClientRect();
    return { x: e.clientX - o.left, y: e.clientY - o.top };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    swallowClick.current = false;
    if (e.button !== 0) return;
    const li = (e.target as HTMLElement).closest<HTMLElement>("[data-id]");
    const c = li && engine.current?.at(li.dataset.id!);
    if (!li || !c) return;
    const p = local(e);
    grab.current = { id: li.dataset.id!, pointer: e.pointerId, x0: p.x, y0: p.y, dx: c.x - p.x, dy: c.y - p.y, trail: [{ ...p, t: e.timeStamp }], moving: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (grab.current && !e.buttons) letGo(e, true); // let go where we could not see it: outside, or under a context menu
    const p = local(e);
    const g = grab.current;
    if (g && g.pointer === e.pointerId) {
      if (!g.moving && Math.hypot(p.x - g.x0, p.y - g.y0) > 8) {
        g.moving = true;
        list.current!.setPointerCapture(e.pointerId);
        item(g.id)?.setAttribute("data-held", "");
        engine.current?.hold(g.id, p.x + g.dx, p.y + g.dy);
      }
      if (g.moving) engine.current?.drag(p.x + g.dx, p.y + g.dy);
      g.trail.push({ ...p, t: e.timeStamp });
      return;
    }
    if (e.pointerType === "mouse") setHover(engine.current?.hit(p.x, p.y, hover.current) ?? null);
  };
  const letGo = (e: React.PointerEvent, cancelled: boolean) => {
    const g = grab.current;
    grab.current = null;
    if (!g?.moving) return;
    swallowClick.current = true;
    const li = item(g.id);
    li?.removeAttribute("data-held");
    const { vx, vy } = speedAt(g.trail, e.timeStamp);
    const side = engine.current?.release(vx, vy);
    if (!cancelled && side) {
      li?.style.setProperty("--throw", String(side));
      li?.setAttribute("data-thrown", "");
      onThrowOut(g.id);
    }
  };
  const onClick = (e: React.MouseEvent) => {
    if (swallowClick.current) {
      swallowClick.current = false;
      e.preventDefault();
      return;
    }
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // open the page the usual way
    const li = (e.target as HTMLElement).closest<HTMLElement>("[data-id]");
    if (!li) return;
    e.preventDefault();
    if (engine.current?.at(li.dataset.id!)) onSelect(li.dataset.id!); // not one that is just leaving
  };

  const byIndex = new Map(seats.map((s) => [s.index, s]));
  return (
    <ul
      ref={list}
      id="autok"
      className="lv-cars"
      role="list"
      aria-label="Autók"
      tabIndex={-1}
      style={first.size}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => letGo(e, false)}
      onPointerCancel={(e) => letGo(e, true)}
      onPointerLeave={() => setHover(null)}
      onClick={onClick}
      onKeyDown={onKeyDown}
      onFocus={(e) => {
        const li = (e.target as HTMLElement).closest<HTMLElement>("[data-id]");
        if (!li) return;
        setStop(li.dataset.id!);
        if (!(e.target as HTMLElement).matches(":focus-visible")) return;
        setHover(li.dataset.id!);
        onKeys(true);
      }}
      onBlur={(e) => {
        setHover(null);
        if (!e.currentTarget.contains(e.relatedTarget)) onKeys(false);
      }}
    >
      {byPrice.map((i, k) => {
        const s = byIndex.get(i);
        return (
          <Car
            key={models[i].id}
            m={models[i]}
            order={k}
            at={first.at}
            on={!!s}
            near={s?.near}
            rank={s?.rank}
            value={prio ? PRIOS[prio].value(models[i], facts[i]) : null}
            prio={prio}
            selected={selected === models[i].id}
            inCart={inCart(models[i].id)}
          />
        );
      })}
    </ul>
  );
}

const gapFor = (a: Area, n: number) => ((a.w * a.h) / Math.max(1, n) > 4200 ? 8 : 4);

type CarProps = {
  m: ModelRow;
  order: number;
  at: (k: number) => Record<string, number>;
  on: boolean;
  near?: string;
  rank?: number;
  value: number | null;
  prio: PrioId | null;
  selected: boolean;
  inCart: boolean;
};

const Car = memo(function Car({ m, order, at, on, near, rank, value, prio, selected, inCart }: CarProps) {
  const cut = cutoutOf(m.brand_slug, m.slug);
  const photo = cut ? null : photoUrl(m.primary_photo_path);
  const price = m.price_min_m_ft != null ? `${mft(m.price_min_m_ft)} M Ft-tól` : "";
  const width = cut ? Math.min(103, Math.round(66 * cut.ratio)) : 0;
  const style = {
    ...at(order),
    "--i": order,
    "--dir": cut?.face ?? 1,
    "--tint": cut?.tint,
    // the car's width and height, in percent of its disc
    "--cw": cut ? width : undefined,
    "--ch": cut ? Math.round((width / cut.ratio) * 100) / 100 : undefined,
  } as CSSProperties;
  const shown = prio && prio !== "ar" && value != null ? PRIOS[prio].show(value) : "";
  const label = [fullName(m.brand_name, m.name), m.category, m.drive.toLowerCase(), price, shown, rank != null && rank < 3 ? `${rank + 1}. a rangsorban` : "", near ? `majdnem jó: ${near}` : ""]
    .filter(Boolean)
    .join(", ");

  return (
    <li className="lv-car" data-id={m.id} data-on={on ? "" : undefined} data-near={near ? "" : undefined} data-selected={selected ? "" : undefined} style={style}>
      <a href={`/modellek/${m.brand_slug}/${m.slug}`} className="lv-disc" aria-label={label} aria-haspopup="dialog" draggable={false}>
        <span className="lv-float">
          <span className="lv-plate">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {photo && <img className="lv-photo" src={photo} width={400} height={400} alt="" draggable={false} decoding="async" />}
            <span className="lv-text">
              <span className="lv-brandname">{m.brand_name}</span>
              <span className="lv-name">{m.name}</span>
              <span className="lv-price">{near ?? (shown || price)}</span>
            </span>
          </span>
          {cut && (
            <span className="lv-ride">
              <span className="lv-shadow" />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className="lv-img" src={cut.src} srcSet={cut.srcSet} sizes="(max-width: 1023px) 41px, 92px" width={cut.width} height={cut.height} alt="" draggable={false} decoding="async" />
            </span>
          )}
          {rank != null && rank < 3 && <span className="lv-rank">{rank + 1}</span>}
          {inCart && <span className="lv-incart" />}
        </span>
      </a>
    </li>
  );
});
