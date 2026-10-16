// POST /api/cms/model-discovery/[id]/promote
// Creates a real row in `models` from a discovered candidate, then marks the
// candidate as promoted. The new model is created hidden (is_available=false)
// so the admin can fill it in via the normal model editor before it goes live.
// Returns { model_id } so the client can redirect to the editor.
// v2 kinds:
//   discontinued → the referenced model is ARCHIVED (archived_at, never deleted) → { archived_model_id }
//   new_brand    → a hidden brand (is_active=false) is created                → { brand_id }
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { withChangeSource } from "@/lib/change-source";

export const runtime = "nodejs";

/** Hungarian-safe slugify: strip accents, lowercase, hyphenate. */
function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "modell";
}

type Lookup = { id: number; slug: string; label_hu: string };
type Candidate = {
  id: string; brand_id: string; name: string; category_guess: string | null; drive_guess: string | null;
  sources: { url: string; kind: string }[] | null; status: string; promoted_model_id: string | null;
  kind: string | null; model_id: string | null; official_url: string | null; reason: string | null;
};

function matchLookup(list: Lookup[], guess: string | null, fallbackSlug: string): number {
  const norm = (x: string) => x.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
  if (guess) {
    const g = norm(guess);
    const hit =
      list.find((r) => norm(r.slug) === g || norm(r.label_hu) === g) ??
      list.find((r) => norm(r.label_hu).includes(g) || g.includes(norm(r.label_hu)));
    if (hit) return hit.id;
  }
  return list.find((r) => r.slug === fallbackSlug)?.id ?? list[0]?.id ?? 0;
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  const sql = db();

  // 1. Load the candidate
  const [cand] = await sql<Candidate[]>`select * from discovered_models where id = ${id}`;
  if (!cand) return NextResponse.json({ error: "candidate not found" }, { status: 404 });
  if (cand.status === "promoted" && cand.promoted_model_id) {
    return NextResponse.json({ model_id: cand.promoted_model_id, already: true });
  }

  // ── Discontinued: archive the model (approved by the editor clicking the button) ──
  if (cand.kind === "discontinued") {
    if (!cand.model_id) return NextResponse.json({ error: "hiányzó model_id" }, { status: 400 });
    await withChangeSource("model-discovery", async (tx) => {
      await tx`update models set archived_at = coalesce(archived_at, now()) where id = ${cand.model_id}`;
      await tx`update discovered_models set status = 'archived', updated_at = now() where id = ${id}`;
    });
    return NextResponse.json({ archived_model_id: cand.model_id });
  }

  // ── New brand: create it hidden; the editor completes it in the brand editor ──
  if (cand.kind === "new_brand") {
    const brandId = await withChangeSource("model-discovery", async (tx) => {
      const base = slugify(cand.name);
      const taken = new Set((await tx<{ slug: string }[]>`select slug from brands`).map((b) => b.slug));
      let slug = base;
      let n = 2;
      while (taken.has(slug)) slug = `${base}-${n++}`;
      const [{ max }] = await tx<{ max: number }[]>`select coalesce(max(sort_order), 0)::int as max from brands`;
      const site = cand.official_url?.replace(/^https?:\/\//, "").replace(/\/$/, "") ?? null;
      const [b] = await tx<{ id: string }[]>`
        insert into brands (slug, name, importer_site, is_active, sort_order, description)
        values (${slug}, ${cand.name}, ${site}, false, ${max + 1}, ${cand.reason})
        returning id`;
      await tx`update discovered_models set status = 'promoted', brand_id = ${b.id}, updated_at = now() where id = ${id}`;
      return b.id;
    });
    return NextResponse.json({ brand_id: brandId });
  }

  // 2. Resolve category_id and drive_id (body override → AI guess → default)
  const [categories, drives] = await Promise.all([
    sql<Lookup[]>`select id, slug, label_hu from categories`,
    sql<Lookup[]>`select id, slug, label_hu from drives`,
  ]);
  const categoryId = typeof body.category_id === "number" ? body.category_id : matchLookup(categories, cand.category_guess, "kompakt-suv");
  const driveId    = typeof body.drive_id    === "number" ? body.drive_id    : matchLookup(drives, cand.drive_guess, "elektromos");
  if (!categoryId || !driveId) {
    return NextResponse.json(
      { error: "Nem sikerült kategóriát/hajtást feloldani. Hozd létre kézzel az Új modell oldalon." },
      { status: 500 },
    );
  }

  // 3. Unique slug within the brand
  const baseSlug = slugify(cand.name);
  const brandModels = await sql<{ slug: string }[]>`select slug from models where brand_id = ${cand.brand_id}`;
  const used = new Set(brandModels.map((m) => m.slug));
  let slug = baseSlug;
  let n = 2;
  while (used.has(slug)) slug = `${baseSlug}-${n++}`;

  // 4. Source URL: prefer official, else first source
  const sources = Array.isArray(cand.sources) ? cand.sources : [];
  const sourceUrl = cand.official_url ?? sources.find((s) => s.kind === "official")?.url ?? sources[0]?.url ?? null;

  // 5. Create the model (hidden until the admin fills it in) + 6. mark promoted — atomically
  try {
    const modelId = await withChangeSource("model-discovery", async (tx) => {
      const [model] = await tx<{ id: string }[]>`
        insert into models (brand_id, category_id, drive_id, slug, name, is_available, source_url)
        values (${cand.brand_id}, ${categoryId}, ${driveId}, ${slug}, ${cand.name}, false, ${sourceUrl})
        returning id`;
      await tx`update discovered_models
        set status = 'promoted', promoted_model_id = ${model.id}, updated_at = now() where id = ${id}`;
      return model.id;
    });
    return NextResponse.json({ model_id: modelId });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message ?? "modell létrehozása sikertelen" }, { status: 500 });
  }
}
