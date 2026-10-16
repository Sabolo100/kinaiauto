// Photo collector — AI categorisation of staged candidates (gpt vision, low detail,
// batches of 8). Writes kind_ai, fills kind where the editor hasn't set one, and
// flags non-car / wrong-model / brochure-text images as "AI: …" reject SUGGESTIONS
// in rejection_reason (never changes the decision or auto_status).
import "server-only";
import { db } from "@/lib/db";
import { aiVisionJson, HAS_AI } from "@/lib/ai";
import { downloadObject } from "@/lib/storage";
import { photoUrl } from "@/lib/media-urls";
import { InputError } from "./jobs";
import { isPhotoKind, PHOTO_KINDS, type PhotoKind } from "./shared";

const BATCH = 8;

type Row = {
  id: string;
  staging_path: string;
  kind: string | null;
  kind_ai: string | null;
  rejection_reason: string | null;
  imported_path: string | null;
};

type AiItem = {
  i: number;
  kind?: string;
  is_car?: boolean;
  model_match?: "yes" | "no" | "unsure";
  text_heavy?: boolean;
  note?: string;
};

const SYSTEM = `You classify photos for a Hungarian car catalogue website.
For EACH numbered image return one item:
- "kind": exactly one of ${PHOTO_KINDS.join(", ")}
    exterior  = the whole car from the outside (front, side or 3/4 view)
    rear      = the car seen mainly from behind
    interior  = cabin / seats / rear seats / door panels
    dashboard = dashboard, steering wheel, instrument cluster, central screen, console
    trunk     = boot / cargo area (open tailgate showing luggage space)
    gallery   = close-up detail (wheel, light, badge, charging port, mirror) or lifestyle scene where the car is small
    hero      = very wide banner-style shot of the whole car with lots of empty space, typical page header
- "is_car": false if the image does not show a car or car part at all (logos, icons, people only, maps, infographics, buildings)
- "model_match": "yes" if it plausibly shows the requested model, "no" if it clearly shows a different car model/brand, otherwise "unsure"
- "text_heavy": true if the image is mostly text / a brochure page / a spec table / an advert with large text overlay
- "note": max 8 words in Hungarian, only when something is wrong
Answer JSON only: {"items":[{"i":1,"kind":"exterior","is_car":true,"model_match":"yes","text_heavy":false,"note":""}]}`;

function stripAi(reason: string | null): string | null {
  if (!reason) return null;
  const rest = reason
    .split(/;\s*/)
    .filter((p) => p && !p.startsWith("AI:"))
    .join("; ");
  return rest || null;
}

async function imageRef(r: Row): Promise<string | null> {
  const path = r.imported_path ?? r.staging_path;
  const url = photoUrl(path);
  if (url && url.startsWith("http")) return url;
  try {
    const buf = await downloadObject("car-photos", path);
    const ext = path.split(".").pop()?.toLowerCase();
    const type = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : ext === "avif" ? "image/avif" : "image/jpeg";
    return `data:${type};base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

export type CategorizeResult = {
  processed: number;
  flagged: number;
  remaining: number;
  /** cursor for the next call (candidate id) */
  after: string | null;
  model?: string;
  errors: string[];
};

/**
 * Classify the next batch of active (kept / selected / needs-review) candidates.
 * Without `force`, only rows without kind_ai are processed. Client-driven loop:
 * call again with `after` until remaining = 0.
 */
export async function aiCategorizeBatch(
  jobId: string,
  opts: { force?: boolean; after?: string | null; batchSize?: number } = {},
): Promise<CategorizeResult> {
  if (!HAS_AI) throw new InputError("OPENAI_API_KEY hiányzik — az AI kategorizálás nem érhető el.");
  const sql = db();
  const [job] = await sql<{ brand_name: string; model_name: string }[]>`
    select brand_name, model_name from photo_crawl_jobs where id = ${jobId}`;
  if (!job) throw new InputError("A futás nem található.");
  const force = Boolean(opts.force);
  const after = opts.after ?? "00000000-0000-0000-0000-000000000000";
  const active = sql`(pc.decision = 'keep' or (pc.decision is null and pc.auto_status in ('selected', 'needs_review')))`;
  const rows = await sql<Row[]>`
    select pc.id, pc.staging_path, pc.kind, pc.kind_ai, pc.rejection_reason, mp.storage_path as imported_path
    from photo_candidates pc left join model_photos mp on mp.id = pc.imported_photo_id
    where pc.job_id = ${jobId} and ${active} and pc.id > ${after}
      and (${force}::boolean or pc.kind_ai is null)
    order by pc.id
    limit ${opts.batchSize ?? BATCH}`;
  if (rows.length === 0) return { processed: 0, flagged: 0, remaining: 0, after: null, errors: [] };

  const refs: { row: Row; ref: string }[] = [];
  const errors: string[] = [];
  for (const r of rows) {
    const ref = await imageRef(r);
    if (ref) refs.push({ row: r, ref });
    else errors.push(`${r.staging_path}: a kép nem érhető el`);
  }

  let model: string | undefined;
  let flagged = 0;
  let processed = 0;
  if (refs.length) {
    const { data, model: m } = await aiVisionJson<{ items?: AiItem[] }>({
      system: SYSTEM,
      user: `Requested car: ${job.brand_name} ${job.model_name}. ${refs.length} images, numbered 1..${refs.length} in order.`,
      images: refs.map((x) => x.ref),
      detail: "low",
    });
    model = m;
    const items = Array.isArray(data?.items) ? data.items : [];
    for (let k = 0; k < refs.length; k++) {
      const { row } = refs[k];
      const it = items.find((x) => Number(x.i) === k + 1);
      if (!it) {
        errors.push(`${row.staging_path}: nincs AI válasz`);
        continue;
      }
      const kind: PhotoKind | null = isPhotoKind(it.kind) ? it.kind : null;
      const flags: string[] = [];
      if (it.is_car === false) flags.push("AI: nem autós kép");
      else if (it.model_match === "no") flags.push("AI: valószínűleg másik modell");
      if (it.text_heavy) flags.push("AI: szöveges / brosúra grafika");
      if (flags.length && it.note) flags[flags.length - 1] += ` (${String(it.note).slice(0, 60)})`;
      const base = stripAi(row.rejection_reason);
      const reason = [base, ...flags].filter(Boolean).join("; ") || null;
      // fill kind only where the editor hasn't chosen (or it still equals the previous AI guess)
      const fillKind = kind && (!row.kind || row.kind === row.kind_ai);
      await sql`
        update photo_candidates
        set kind_ai = ${kind}, rejection_reason = ${reason ? reason.slice(0, 500) : null}
            ${fillKind ? sql`, kind = ${kind}` : sql``}
        where id = ${row.id}`;
      processed++;
      if (flags.length) flagged++;
    }
  }

  const last = rows[rows.length - 1].id;
  const [{ n }] = await sql<{ n: number }[]>`
    select count(*)::int as n from photo_candidates pc
    where pc.job_id = ${jobId} and ${active} and pc.id > ${last} and (${force}::boolean or pc.kind_ai is null)`;
  return { processed, flagged, remaining: n, after: last, model, errors };
}
