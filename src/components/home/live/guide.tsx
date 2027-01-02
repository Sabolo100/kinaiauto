"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, X } from "lucide-react";
import type { Drive } from "@/lib/types";
import type { FinderState, NeedId, PrioId } from "./match";

type Change = { patch?: (s: FinderState) => Partial<FinderState>; prio?: PrioId | null };
type Answer = Change & { label: string; note?: string };
type Question = { title: string; help: string; answers: Answer[] };

const swapNeeds = (s: FinderState, add: NeedId[], drop: NeedId[]) => {
  const next = new Set(s.needs);
  drop.forEach((n) => next.delete(n));
  add.forEach((n) => next.add(n));
  return next;
};

function questions(drives: Drive[], cheapest: number, dearest: number): Question[] {
  const budget = (min: number, max: number) => ({ patch: () => ({ priceRange: { min, max }, prices: new Set<string>() }) });
  const drive = (...slugs: string[]) => ({ patch: () => ({ drv: new Set(drives.filter((d) => slugs.includes(d.slug)).map((d) => d.label_hu)) }) });
  return [
    {
      title: "Mennyit szánsz rá?",
      help: "A listaárakkal számolunk, az akciók ezen felül jöhetnek.",
      answers: [
        { label: "Legfeljebb 10 milliót", ...budget(cheapest, 10) },
        { label: "10 és 15 millió között", ...budget(10, 15) },
        { label: "15 és 20 millió között", ...budget(15, 20) },
        { label: "20 milliónál többet", ...budget(20, dearest) },
        { label: "Még nem tudom", patch: () => ({ priceRange: null, prices: new Set<string>() }) },
      ],
    },
    {
      title: "Tudod otthon tölteni?",
      help: "A villany és a plug-in hibrid akkor olcsó, ha éjjel töltheted.",
      answers: [
        { label: "Igen, otthon vagy a munkahelyen", note: "villany vagy plug-in hibrid", ...drive("elektromos", "plug-in-hibrid") },
        { label: "Nem, inkább tankolnék", note: "benzin, dízel vagy öntöltő hibrid", ...drive("benzin", "dizel", "onttolto-hibrid") },
        { label: "Nekem mindegy", ...drive() },
      ],
    },
    {
      title: "Merre jársz a legtöbbet?",
      help: "Városban a rövidebb autó kényelmesebb, hosszú úton a hatótáv számít.",
      answers: [
        { label: "Városban, rövid utakon", note: "4,4 méternél nem hosszabb", patch: (s) => ({ needs: swapNeeds(s, ["parkolas"], ["hosszuut"]) }) },
        { label: "Autópályán, messzire", note: "tankolható vagy 450 km felett bír", patch: (s) => ({ needs: swapNeeds(s, ["hosszuut"], ["parkolas"]) }) },
        { label: "Vegyesen", patch: (s) => ({ needs: swapNeeds(s, [], ["hosszuut", "parkolas"]) }) },
      ],
    },
    {
      title: "Kiket viszel magaddal?",
      help: "Gondolj a babakocsira, a bőröndökre és a nagyszülőkre is.",
      answers: [
        { label: "Többnyire ketten ülünk benne", patch: (s) => ({ needs: swapNeeds(s, [], ["csomagter", "hetszemelyes"]) }) },
        { label: "Családot, sok csomaggal", note: "legalább 450 literes csomagtartó", patch: (s) => ({ needs: swapNeeds(s, ["csomagter"], ["hetszemelyes"]) }) },
        { label: "Hatan-heten is utazunk", note: "legalább 6 ülés", patch: (s) => ({ needs: swapNeeds(s, ["hetszemelyes"], ["csomagter"]) }) },
      ],
    },
    {
      title: "Mi döntsön a végén?",
      help: "Amelyik ebben a legjobb, az kerül középre, a legnagyobb körbe.",
      answers: [
        { label: "Az ára", prio: "ar" },
        { label: "A hatótávja", note: "csak tisztán elektromos autóknál", prio: "hatotav" },
        { label: "A csomagtere", prio: "csomagter" },
        { label: "Az ereje", prio: "ero" },
        { label: "Egyik sem, mind egyforma", prio: null },
      ],
    },
  ];
}

/** Five questions that set the very same filters, one at a time, while the stage reacts. */
export function Guide({
  drives, state, countFor, canRank, left, priceBounds, onAnswer, onClose,
}: {
  drives: Drive[];
  state: FinderState;
  /** how many cars would be left with this change */
  countFor: (patch: Partial<FinderState>) => number;
  canRank: (p: PrioId) => boolean;
  /** how many are left now */
  left: number;
  priceBounds: [number, number];
  onAnswer: (patch: Partial<FinderState> | null, prio: PrioId | null | undefined) => void;
  onClose: () => void;
}) {
  const all = questions(drives, ...priceBounds);
  const [step, setStep] = useState(0);
  const [picked, setPicked] = useState<Record<number, number>>({});
  const title = useRef<HTMLHeadingElement>(null);
  const q = all[step];

  useEffect(() => { title.current?.focus({ preventScroll: true }); }, [step]);

  return (
    <div className="lv-panel lv-guide" data-open="" role="group" aria-labelledby="lv-guide-q">
      <div className="lv-guide-top">
        {step > 0 && (
          <button type="button" onClick={() => setStep(step - 1)} aria-label="Előző kérdés"><ChevronLeft size={18} aria-hidden /></button>
        )}
        <span className="lv-guide-steps" role="img" aria-label={q ? `${step + 1}. kérdés az ötből` : "Kész"}>
          {all.map((_, i) => <i key={i} data-done={i < step ? "" : undefined} data-now={i === step ? "" : undefined} />)}
        </span>
        <button type="button" onClick={onClose} aria-label="Kilépés a segítőből"><X size={18} aria-hidden /></button>
      </div>

      {q ? (
        <>
          <h2 id="lv-guide-q" ref={title} tabIndex={-1}>{q.title}</h2>
          <p className="lv-guide-help">{q.help}</p>
          <div className="lv-answers">
            {q.answers.map((a, i) => {
              const patch = a.patch?.(state) ?? null;
              const count = patch ? countFor(patch) : left;
              return (
                <button
                  key={a.label}
                  type="button"
                  className="lv-answer"
                  aria-pressed={picked[step] === i}
                  disabled={!count || (!!a.prio && !canRank(a.prio))}
                  onClick={() => {
                    onAnswer(patch, a.prio);
                    setPicked({ ...picked, [step]: i });
                    setStep(step + 1);
                  }}
                >
                  <span>{a.label}{a.note && <small>{a.note}</small>}</span>
                  {patch && <span className="lv-answer-n">{count ? `${count} autó` : "nincs ilyen"}</span>}
                </button>
              );
            })}
          </div>
        </>
      ) : (
        <>
          <h2 id="lv-guide-q" ref={title} tabIndex={-1}>{left === 1 ? "Egy autó maradt." : `${left} autó maradt.`}</h2>
          <p className="lv-guide-help">{left > 6 ? "Ha ez még sok, a szűrőkkel tovább szűkítheted, vagy húzd le a képről, ami nem tetszik." : "Kattints rájuk a részletekért. Ha kevés, lazíts valamelyik feltételen."}</p>
          <div className="lv-answers">
            <button type="button" className="lv-btn is-main" onClick={onClose}>Megnézem {left === 1 ? "az autót" : "az autókat"}</button>
            <button type="button" className="lv-btn" onClick={() => { setStep(0); setPicked({}); }}>Újrakezdem a kérdéseket</button>
          </div>
        </>
      )}
    </div>
  );
}
