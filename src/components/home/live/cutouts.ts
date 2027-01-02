// Background-free car images made by scripts/cutouts/build.mts.
import manifest from "@/data/car-cutouts.json";
import panel from "@/data/panel-images.json";

type Entry = { f: string; w: number; h: number; s: number[]; face: 1 | -1; tint: string };
export type Cutout = { src: string; srcSet: string; width: number; height: number; ratio: number; face: 1 | -1; tint: string };

/** The small version of a brand logo or body-type drawing, if there is one. */
export const smallImage = (path: string | null | undefined): string | null => (path ? (panel as Record<string, string>)[path] ?? null : null);

export function cutoutOf(brandSlug: string, slug: string): Cutout | null {
  const e = (manifest as unknown as Record<string, Entry>)[`${brandSlug}/${slug}`];
  if (!e) return null;
  const url = (w: number) => `/cutouts/${e.f}.${w}.webp`;
  return {
    src: url(e.s.includes(256) ? 256 : e.s[0]),
    srcSet: e.s.map((w) => `${url(w)} ${w}w`).join(", "),
    width: e.w,
    height: e.h,
    ratio: e.w / e.h,
    face: e.face,
    tint: e.tint,
  };
}
