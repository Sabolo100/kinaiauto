// Prices are crowded below 20 M Ft and sparse above, so the budget slider moves
// in half millions at the bottom and in bigger steps at the top.
export type PriceScale = { stops: number[]; /** position of a price on the slider, in steps */ at: (price: number) => number };

export function priceScale(min: number, max: number): PriceScale {
  const lo = Math.floor(min * 2) / 2;
  const hi = Math.ceil(max);
  const stops: number[] = [];
  for (let v = lo; v < hi; v += v < 20 ? 0.5 : v < 30 ? 1 : v < 40 ? 2 : v < 50 ? 5 : 10) stops.push(v);
  stops.push(hi);
  const at = (price: number) => {
    if (price <= stops[0]) return 0;
    for (let i = 1; i < stops.length; i++) {
      if (price <= stops[i]) return i - 1 + (price - stops[i - 1]) / (stops[i] - stops[i - 1]);
    }
    return stops.length - 1;
  };
  return { stops, at };
}
