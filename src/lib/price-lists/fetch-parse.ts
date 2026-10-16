// Price-list FETCH + PARSE: one document per call.
//
//   download (PDF or HTML) → sha256 → same sha already parsed for this brand?
//     → snapshot 'unchanged' (no AI cost)
//   PDF → archived in pdf-uploads at price-lists/<brand-slug>/<yyyy-mm-dd>-<sha8>.pdf
//   text: unpdf (stored as raw_text); HTML → table-preserving text
//   PDFs (≤ 25 MB, ≤ 20 pages — i.e. every normal price list, incl. image-only
//     scans) are sent to OpenAI as an input_file: the Responses API gives the
//     model the page images AND the text layer. Flattened PDF text loses the
//     column layout ("Kedvezményes ár | Listaár" got swapped in tests), so the
//     page image matters. Bigger PDFs fall back to text-only; a big PDF with no
//     text layer → snapshot 'error' "képes PDF, túl nagy".
//   AI → items [{model_name, variant, list_price_huf, promo_price_huf, price_note,
//     valid_until, db_model_hint}] + document validity
//   items → matched to the brand's models (core.matchModel: exact/fuzzy/none),
//     stored in price_list_items; extra per-item data lives in
//     snapshot.parsed.item_meta[itemId].
import "server-only";
import { createHash } from "node:crypto";
import { db, jsonb } from "@/lib/db";
import { AI_MODEL, aiJson, clampText, openai, parseJsonLoose } from "@/lib/ai";
import { downloadObject, listAllKeys, objectExists, removeObjects, uploadObject } from "@/lib/storage";
import { extractText } from "unpdf";
import {
  countHufAmounts,
  isPlausibleCarPrice,
  normalizeDate,
  parseHufAmount,
  type MatchModel,
} from "./core";
import { loadMatchContext, matchLine } from "./match-context";
import { bareHost, htmlTitle, htmlToText, httpGet, isPdfBuffer } from "./http";
import { fileLabel } from "./finder";

export type ProcessInput =
  | { brandId: string; sourceId: string; force?: boolean }
  | { brandId: string; url: string; force?: boolean }
  | { brandId: string; storagePath: string; filename?: string; originUrl?: string | null; force?: boolean };

export type ProcessResult = {
  snapshotId: string | null;
  status: "parsed" | "unchanged" | "error";
  documentUrl: string;
  items: number;
  matched: number;
  unmatched: number;
  error?: string;
  sameAs?: string;
};

type ParsedItem = {
  brand?: string | null;
  model_name?: string | null;
  variant?: string | null;
  list_price_huf?: number | string | null;
  promo_price_huf?: number | string | null;
  price_note?: string | null;
  valid_from?: string | null;
  valid_until?: string | null;
  db_model_hint?: string | null;
};
type ParsedDoc = {
  is_price_list?: boolean;
  title?: string | null;
  valid_from?: string | null;
  valid_until?: string | null;
  covers_all_models?: boolean;
  notes?: string | null;
  items?: ParsedItem[];
};

const MAX_PDF_BYTES = 40_000_000;
const MAX_VISION_PDF_BYTES = 25_000_000;
const MAX_VISION_PDF_PAGES = 20;

const SYSTEM = `You extract car prices from an official Hungarian car price list (árlista) for kinaiauto.com.
The input is the text of a PDF or web page (or the PDF itself). Output STRICT JSON only:
{
  "is_price_list": boolean,            // false if this is a catalogue/brochure/spec sheet without vehicle prices
  "title": string|null,                // document title as printed, e.g. "BYD ATTO 2 árlista – 2026. október"
  "valid_from": "YYYY-MM-DD"|null,     // "érvényes ...-tól", date printed on the list
  "valid_until": "YYYY-MM-DD"|null,    // only if the WHOLE list / campaign has an end date
  "covers_all_models": boolean,        // true if it lists all models of the brand (not just one model)
  "notes": string|null,                // one short Hungarian sentence about anything important (e.g. "minden ár bruttó", "kampányárak 2026.12.31-ig")
  "items": [{
    "brand": string|null,              // brand printed for this line if it differs from the main brand (joint lists), else null
    "model_name": string,              // model as printed, WITHOUT the brand, e.g. "ATTO 2 DM-i", "ZS Hybrid+", "Tiggo 7 PHEV"
    "variant": string|null,            // trim / engine / battery / drive / model year, e.g. "Boost 1.5 DM-i 212 LE", "Comfort 64 kWh"
    "list_price_huf": integer|null,    // regular gross LIST price (bruttó listaár, VAT incl.) in HUF
    "promo_price_huf": integer|null,   // discounted price (akciós / kedvezményes / kampányár / "most csak") in HUF, gross
    "price_note": string|null,         // short note, e.g. "kampányár 2026.12.31-ig", "finanszírozással"
    "valid_until": "YYYY-MM-DD"|null,  // end date of THIS promo price if printed
    "db_model_hint": string|null       // the EXACT name from the "Existing models" list that this line belongs to, or null if none fits (new model)
  }]
}
Rules:
- One item per priced vehicle version (trim × engine/battery). Do not merge versions; do not invent versions.
- Prices are integers in HUF ("12 990 000 Ft" → 12990000; "12,99 M Ft" → 12990000).
- Use GROSS prices (bruttó, ÁFA-val). If only net (nettó) prices are given for passenger cars, convert ×1.27 and say so in price_note. For vans/commercial vehicles quoted net, still give the gross value (×1.27) and note "nettó ár ×1,27".
- If a line shows both a regular and a reduced price: list_price_huf = regular, promo_price_huf = reduced. Tables often have per-trim column pairs like "Kedvezményes ár | Listaár" or "Akciós ár | Listaár" — read the headers on the page image carefully; the list price is normally the HIGHER of the two. If only one price is shown, it is the list price unless explicitly labelled as promo/kedvezményes/akciós/kampány.
- valid_from = the date the list is valid from / issued; valid_until only if an END date is printed ("...-ig", "visszavonásig" → null). Never copy valid_from into valid_until.
- IGNORE: optional equipment, paint, packages, accessories, extended warranty, service plans, registration costs, monthly lease/loan instalments, fleet/company-only prices, prices in EUR.
- Leave db_model_hint null when unsure. Never guess prices.
- If there are no vehicle prices at all: is_price_list=false and items=[].`;

function userPrompt(brand: string, models: MatchModel[], src: string, text?: string): string {
  const list = models.map((m) => (m.brandName.toLowerCase() === brand.toLowerCase() ? m.name : `${m.brandName} ${m.name}`));
  return `Main brand: ${brand}
Existing models (for db_model_hint): ${list.join(" | ") || "(none)"}
Source: ${src}
Return the JSON described in the instructions.${text ? `\n\n--- DOCUMENT TEXT ---\n${clampText(text, 110_000)}` : ""}`;
}

/** Download / load, hash, archive, extract, AI-parse, match, store. One document. */
export async function processDocument(input: ProcessInput): Promise<ProcessResult> {
  const sql = db();
  const ctx = await loadMatchContext(input.brandId);
  const { brand, models } = ctx;

  let sourceId: string | null = null;
  let sourceUrl: string | null = null; // page where it was found / origin
  let documentUrl = "";
  let buf: Buffer;
  let contentType = "";
  let uploadedKey: string | null = null;
  let filename: string | null = null;

  const fail = async (msg: string, extra: Record<string, unknown> = {}): Promise<ProcessResult> => {
    const [snap] = await sql<{ id: string }[]>`
      insert into price_list_snapshots (brand_id, source_id, source_url, document_url, status, error, content_type, parsed)
      values (${brand.id}, ${sourceId}, ${sourceUrl}, ${documentUrl || "?"}, 'error', ${msg}, ${contentType || null}, ${jsonb(extra)})
      returning id`;
    if (sourceId) {
      await sql`update price_sources set last_checked_at = now(), last_status = 'error', last_error = ${msg} where id = ${sourceId}`;
    }
    return { snapshotId: snap.id, status: "error", documentUrl, items: 0, matched: 0, unmatched: 0, error: msg };
  };

  // ── 1. obtain bytes ──
  if ("sourceId" in input) {
    const [src] = await sql<{ id: string; url: string; kind: string; brand_id: string }[]>`
      select id, url, kind, brand_id from price_sources where id = ${input.sourceId}`;
    if (!src || src.brand_id !== brand.id) throw new Error("forrás nem található");
    sourceId = src.id;
    documentUrl = src.url;
  } else if ("url" in input) {
    documentUrl = input.url.trim();
    // manual URL → remember it as a source
    const [src] = await sql<{ id: string }[]>`
      insert into price_sources (brand_id, url, kind, found_by, label)
      values (${brand.id}, ${documentUrl}, ${/\.pdf(\?|$)/i.test(documentUrl) ? "pdf" : "page"}, 'manual', ${fileLabel(documentUrl)})
      on conflict (brand_id, url) do update set is_active = true
      returning id`;
    sourceId = src.id;
  }

  if ("storagePath" in input) {
    uploadedKey = input.storagePath;
    filename = input.filename ?? input.storagePath.split("/").pop() ?? "upload.pdf";
    sourceUrl = input.originUrl ?? null;
    documentUrl = input.originUrl || `upload:${filename}`;
    try {
      buf = await downloadObject("pdf-uploads", uploadedKey);
    } catch (e) {
      return fail(`Feltöltött fájl nem olvasható: ${(e as Error).message}`);
    }
    contentType = "application/pdf";
    if (!isPdfBuffer(buf)) return fail("A feltöltött fájl nem PDF.");
  } else {
    const r = await httpGet(documentUrl, { timeoutMs: 60_000, maxBytes: MAX_PDF_BYTES });
    if (!r.ok) return fail(`Letöltés sikertelen: ${r.status || ""} ${r.error ?? ""}`.trim());
    buf = r.buf;
    contentType = r.contentType;
    if (r.url && r.url !== documentUrl) sourceUrl = documentUrl; // redirected
    documentUrl = r.url || documentUrl;
  }

  const isPdf = isPdfBuffer(buf);
  let rawText = "";
  let title: string | null = null;
  let pages = 0;
  if (isPdf) {
    contentType = "application/pdf";
    try {
      const t = await extractText(new Uint8Array(buf), { mergePages: true });
      rawText = (t.text ?? "").trim();
      pages = t.totalPages;
    } catch (e) {
      rawText = "";
      console.warn("[price-lists] unpdf failed:", (e as Error).message);
    }
  } else {
    const html = buf.toString("utf8");
    title = htmlTitle(html);
    rawText = htmlToText(html);
    contentType = contentType || "text/html";
  }

  // ── 2. hash + dedupe ──
  const sha = isPdf
    ? createHash("sha256").update(buf).digest("hex")
    : createHash("sha256").update(rawText.replace(/\s+/g, " ")).digest("hex");
  if (!input.force) {
    const [prev] = await sql<{ id: string; status: string; storage_path: string | null }[]>`
      select id, status, storage_path from price_list_snapshots
       where brand_id = ${brand.id} and sha256 = ${sha} and status in ('parsed','applied','unchanged','dismissed')
       order by fetched_at desc limit 1`;
    if (prev) {
      const sameAs = prev.status === "unchanged" ? await rootOf(prev.id) : prev.id;
      const [snap] = await sql<{ id: string }[]>`
        insert into price_list_snapshots (brand_id, source_id, source_url, document_url, storage_path, sha256, content_type, status, parsed)
        values (${brand.id}, ${sourceId}, ${sourceUrl}, ${documentUrl}, ${prev.storage_path}, ${sha}, ${contentType}, 'unchanged',
                ${jsonb({ same_as: sameAs })})
        returning id`;
      if (sourceId) {
        await sql`update price_sources set last_checked_at = now(), last_sha256 = ${sha}, last_status = 'unchanged', last_error = null
                   where id = ${sourceId}`;
      }
      if (uploadedKey) await removeObjects("pdf-uploads", [uploadedKey]).catch(() => {});
      return { snapshotId: snap.id, status: "unchanged", documentUrl, items: 0, matched: 0, unmatched: 0, sameAs };
    }
  }

  // ── 3. archive PDF ──
  let storagePath: string | null = null;
  if (isPdf) {
    const day = new Date().toISOString().slice(0, 10);
    storagePath = `price-lists/${brand.slug}/${day}-${sha.slice(0, 8)}.pdf`;
    try {
      // same bytes archived on an earlier day → reuse that copy
      const prevKey = (await listAllKeys("pdf-uploads", `price-lists/${brand.slug}/`))
        .find((k) => k.key.endsWith(`-${sha.slice(0, 8)}.pdf`))?.key;
      if (prevKey) storagePath = prevKey;
      else if (!(await objectExists("pdf-uploads", storagePath))) {
        await uploadObject("pdf-uploads", storagePath, buf, "application/pdf", { cacheControl: "private, max-age=0" });
      }
      if (uploadedKey && uploadedKey !== storagePath) await removeObjects("pdf-uploads", [uploadedKey]).catch(() => {});
    } catch (e) {
      console.warn("[price-lists] archive upload failed:", (e as Error).message);
      storagePath = uploadedKey; // keep the upload as the archive copy
    }
  }

  // ── 4. AI parse ──
  const textUsable = rawText.length >= 200 && countHufAmounts(rawText) + (rawText.match(/\d{1,3}(?:[ .]\d{3}){2}/g)?.length ?? 0) >= 1;
  if (!isPdf && countHufAmounts(rawText) < 2) {
    return fail("Az oldal szövegében nincsenek Ft-árak (lehet, hogy JavaScript tölti be őket — próbáld a PDF-et / másik URL-t).", { text_chars: rawText.length });
  }
  let parsed: ParsedDoc | null = null;
  let via: "text" | "pdf-file" = "text";
  let llmModel = AI_MODEL;
  const srcLabel = filename ?? fileLabel(documentUrl);
  try {
    const fileOk = buf.length <= MAX_VISION_PDF_BYTES && pages <= MAX_VISION_PDF_PAGES;
    if (isPdf && (fileOk || !textUsable)) {
      if (!fileOk) {
        return fail(`Képes PDF (nincs szövegréteg), és túl nagy az AI-feldolgozáshoz (${Math.round(buf.length / 1e6)} MB).`);
      }
      via = "pdf-file";
      const resp = await openai().responses.create({
        model: AI_MODEL,
        instructions: SYSTEM,
        input: [
          {
            role: "user",
            content: [
              { type: "input_file", filename: srcLabel.endsWith(".pdf") ? srcLabel : `${srcLabel}.pdf`, file_data: `data:application/pdf;base64,${buf.toString("base64")}` },
              { type: "input_text", text: userPrompt(brand.name, models, documentUrl) },
            ],
          },
        ],
        text: { format: { type: "json_object" } },
      });
      parsed = parseJsonLoose<ParsedDoc>(resp.output_text ?? "");
      if (!parsed) throw new Error(`AI válasz nem JSON: ${(resp.output_text ?? "").slice(0, 160)}`);
    } else {
      const out = await aiJson<ParsedDoc>({ system: SYSTEM, user: userPrompt(brand.name, models, documentUrl, rawText) });
      parsed = out.data;
      llmModel = out.model;
    }
  } catch (e) {
    return fail(`AI-feldolgozási hiba: ${(e as Error).message}`, { via });
  }

  // ── 5. validate items + match ──
  const docValidFrom = normalizeDate(parsed.valid_from ?? null);
  let docValidUntil = normalizeDate(parsed.valid_until ?? null);
  if (docValidUntil && docValidFrom && docValidUntil <= docValidFrom) docValidUntil = null;
  const clean = (parsed.items ?? [])
    .map((it) => {
      let list = parseHufAmount(it.list_price_huf ?? null);
      let promo = parseHufAmount(it.promo_price_huf ?? null);
      if (!isPlausibleCarPrice(list)) list = null;
      if (!isPlausibleCarPrice(promo)) promo = null;
      if (list != null && promo != null && promo > list) [list, promo] = [promo, list]; // swapped columns
      if (list != null && promo != null && promo === list) promo = null; // not a discount
      let until = normalizeDate(it.valid_until ?? null);
      if (until && docValidFrom && until <= docValidFrom) until = null;
      return {
        brand: it.brand?.trim() || null,
        model_name: (it.model_name ?? "").trim(),
        variant: it.variant?.trim() || null,
        list_price_huf: list,
        promo_price_huf: promo,
        price_note: it.price_note?.trim()?.slice(0, 300) || null,
        valid_until: until,
        db_model_hint: it.db_model_hint?.trim() || null,
      };
    })
    .filter((it) => it.model_name && (it.list_price_huf != null || it.promo_price_huf != null));

  if (clean.length === 0) {
    const msg = parsed.is_price_list === false
      ? "A dokumentum nem árlista (nincs benne járműár)."
      : "Nem sikerült árakat kinyerni a dokumentumból.";
    const [snap] = await sql<{ id: string }[]>`
      insert into price_list_snapshots (brand_id, source_id, source_url, document_url, storage_path, sha256, content_type,
                                        raw_text, parsed, llm_model, status, error)
      values (${brand.id}, ${sourceId}, ${sourceUrl}, ${documentUrl}, ${storagePath}, ${sha}, ${contentType},
              ${rawText.slice(0, 200_000)}, ${jsonb({ document: docMeta(parsed, title, docValidFrom, docValidUntil), via })},
              ${llmModel}, 'error', ${msg})
      returning id`;
    if (sourceId) {
      await sql`update price_sources set last_checked_at = now(), last_sha256 = ${sha}, last_status = 'error', last_error = ${msg}
                 where id = ${sourceId}`;
    }
    return { snapshotId: snap.id, status: "error", documentUrl, items: 0, matched: 0, unmatched: 0, error: msg };
  }

  const results = clean.map((it) => ({ it, match: matchLine(ctx, it) }));

  // ── 6. store snapshot + items ──
  const snapId = await sql.begin(async (tx) => {
    const [snap] = await tx<{ id: string }[]>`
      insert into price_list_snapshots (brand_id, source_id, source_url, document_url, storage_path, sha256, content_type,
                                        raw_text, parsed, llm_model, status)
      values (${brand.id}, ${sourceId}, ${sourceUrl}, ${documentUrl}, ${storagePath}, ${sha}, ${contentType},
              ${rawText.slice(0, 200_000)}, ${jsonb({})}, ${llmModel}, 'parsed')
      returning id`;
    const meta: Record<string, unknown> = {};
    for (const { it, match } of results) {
      const [row] = await tx<{ id: string }[]>`
        insert into price_list_items (snapshot_id, brand_id, model_id, model_name_raw, variant, list_price_huf,
                                      promo_price_huf, price_note, match_confidence)
        values (${snap.id}, ${brand.id}, ${match.model?.id ?? null}, ${match.name},
                ${it.variant}, ${it.list_price_huf}, ${it.promo_price_huf}, ${it.price_note}, ${match.confidence})
        returning id`;
      meta[row.id] = { valid_until: it.valid_until, db_model_hint: it.db_model_hint, match_reason: match.reason, line_brand: it.brand };
    }
    const doc = docMeta(parsed!, title, docValidFrom, docValidUntil);
    await tx`update price_list_snapshots set parsed = ${jsonb({
      document: doc, via, item_meta: meta, text_chars: rawText.length, pages,
    })} where id = ${snap.id}`;
    return snap.id;
  });
  if (sourceId) {
    await sql`update price_sources set last_checked_at = now(), last_sha256 = ${sha}, last_status = 'parsed', last_error = null
               where id = ${sourceId}`;
  }
  const matched = results.filter((r) => r.match.model).length;
  return { snapshotId: snapId, status: "parsed", documentUrl, items: results.length, matched, unmatched: results.length - matched };
}

function docMeta(p: ParsedDoc, htmlTitle: string | null, from: string | null, until: string | null) {
  return {
    title: p.title?.trim() || htmlTitle || null,
    valid_from: from,
    valid_until: until,
    covers_all_models: Boolean(p.covers_all_models),
    is_price_list: p.is_price_list !== false,
    notes: p.notes?.trim() || null,
  };
}

/** Follow 'unchanged' chains back to the snapshot that was actually parsed. */
async function rootOf(id: string): Promise<string> {
  const sql = db();
  let cur = id;
  for (let i = 0; i < 20; i++) {
    const [r] = await sql<{ status: string; parsed: { same_as?: string } | null }[]>`
      select status, parsed from price_list_snapshots where id = ${cur}`;
    if (!r || r.status !== "unchanged" || !r.parsed?.same_as) return cur;
    cur = r.parsed.same_as;
  }
  return cur;
}

