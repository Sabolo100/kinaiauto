"use client";

/** A number that rolls like a car's odometer. Decorative: give the value in text next to it too. */
export function Odometer({ value }: { value: number }) {
  const digits = String(Math.max(0, Math.round(value))).split("").map(Number);
  return (
    <span className="lv-odo" aria-hidden>
      {digits.map((d, i) => (
        // keyed from the right, so the ones stay the ones when a digit drops out
        <span className="lv-odo-slot" key={digits.length - i}>
          <span className="lv-odo-reel" style={{ transform: `translateY(${-d * 10}%)` }}>
            {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
              <span key={n}>{n}</span>
            ))}
          </span>
        </span>
      ))}
    </span>
  );
}
