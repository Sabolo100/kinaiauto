// Price-list REVIEW + APPLY (server-only): snapshot view model, editor
// decisions, applying approved prices with history, new-model candidates.
import "server-only";
import { db, jsonb } from "@/lib/db";
import { withChangeSource } from "@/lib/change-source";
import { loadMatchContext, matchLine } from "./match-context";
import {
  computeProposal,
  dateFromText,
  fmtDateHu,
  looksComplete,
  modelKey,
  priceHint,
  type Proposal,
} from "./core";

export type SnapshotRow = {
  id: string;
  brand_id: string;
  source_id: string | null;
  source_url: string | null;
  document_url: string;
  storage_path: string | null;
  sha256: string | null;
  content_type: string | null;
  parsed: {
    document?: { title: string | null; valid_from: string | null; valid_until: string | null; covers_all_models: boolean; is_price_list: boolean; notes: string | null };
    item_meta?: Record<string, { valid_until: string | null; db_model_hint: string | null; match_reason: string; line_brand: string | null }>;
    via?: string;
    same_as?: string;
    text_chars?: number;
  } | null;
  llm_model: string | null;
  status: string;
  error: string | null;
  fetched_at: string;
  applied_at: string | null;
};

export type ItemRow = {
  id: string;
  model_id: string | null;
  model_name_raw: string;
  variant: string | null;
  list_price_huf: number | null;
  promo_price_huf: number | null;
  price_note: string | null;
  match_confidence: string | null;
  decision: string;
  valid_until?: string | null;
  match_reason?: string | null;
  superseded?: boolean; // a newer list of the same model line exists → not used for the proposal
};

export type ModelRow = {
  id: string;
  name: string;
  slug: string;
  brand_id: string;
  brand_name: string;
  price_min_m_ft: number | null;
  price_max_m_ft: number | null;
  is_deal: boolean;
  deal_text: string | null;
  data_updated_at: string | null;
  source_url: string | null;
  is_available: boolean;
};

export type OtherItem = ItemRow & { snapshot_id: string; document_title: string; doc_date: string | null };

/** Date of a price list: printed validity, else a date in the file name. */
function docDate(p: SnapshotRow["parsed"], url: string): string | null {
  return p?.document?.valid_from ?? dateFromText(url);
}

export type ModelGroup = {
  model: ModelRow;
  items: ItemRow[];
  otherItems: OtherItem[]; // same model in the brand's OTHER current price lists (e.g. Tiggo 7 HEV + PHEV PDFs)
  proposal: Proposal;
  confidence: "exact" | "fuzzy";
  allApplied: boolean;
};

export type UnmatchedGroup = {
  key: string;
  name: string;
  items: ItemRow[];
  priceHint: string | null;
  candidateStatus: "none" | "pending" | "exists";
};

export type SnapshotView = {
  snapshot: SnapshotRow;
  brand: { id: string; name: string; slug: string };
  groups: ModelGroup[];
  unmatched: UnmatchedGroup[];
  missing: ModelRow[] | null; // null = document does not look complete
};

export async function loadSnapshotView(snapshotId: string): Promise<SnapshotView | null> {
  const sql = db();
  const [snapshot] = await sql<SnapshotRow[]>`
    select id, brand_id, source_id, source_url, document_url, storage_path, sha256, content_type, parsed,
           llm_model, status, error, fetched_at, applied_at
      from price_list_snapshots where id = ${snapshotId}`;
  if (!snapshot) return null;
  const [brand] = await sql<{ id: string; name: string; slug: string }[]>`
    select id, name, slug from brands where id = ${snapshot.brand_id}`;
  const rawItems = await sql<ItemRow[]>`
    select id, model_id, model_name_raw, variant, list_price_huf, promo_price_huf, price_note, match_confidence, decision
      from price_list_items where snapshot_id = ${snapshotId} order by created_at, id`;
  const meta = snapshot.parsed?.item_meta ?? {};
  const items = rawItems.map((i) => ({ ...i, valid_until: meta[i.id]?.valid_until ?? null, match_reason: meta[i.id]?.match_reason ?? null }));

  const modelIds = Array.from(new Set(items.map((i) => i.model_id).filter(Boolean))) as string[];
  const brandModels = await sql<ModelRow[]>`
    select m.id, m.name, m.slug, m.brand_id, b.name as brand_name, m.price_min_m_ft, m.price_max_m_ft, m.is_deal, m.deal_text,
           m.data_updated_at, m.source_url, m.is_available
      from models m join brands b on b.id = m.brand_id
     where (m.brand_id = ${snapshot.brand_id} and m.archived_at is null) ${modelIds.length ? sql`or m.id in ${sql(modelIds)}` : sql``}
     order by m.name`;
  const byId = new Map(brandModels.map((m) => [m.id, m]));
  const docUntil = snapshot.parsed?.document?.valid_until ?? null;
  const others = await otherCurrentItems(snapshot, modelIds);

  const groups: ModelGroup[] = [];
  for (const id of modelIds) {
    const model = byId.get(id);
    if (!model) continue;
    // min/max span ALL versions of the model, even when the importer splits them
    // over several documents (Tiggo 7 HEV + Tiggo 7 PHEV) — but for the same
    // model line ("SEAL" in January and in February) only the newest list counts.
    const ownDate = docDate(snapshot.parsed, snapshot.document_url);
    const pool = [
      ...items.filter((i) => i.model_id === id).map((i) => ({ i, doc: snapshot.id, date: ownDate })),
      ...others.filter((i) => i.model_id === id).map((i) => ({ i, doc: i.snapshot_id, date: i.doc_date })),
    ];
    const newest = new Map<string, string | null>();
    for (const x of pool) {
      const k = modelKey(x.i.model_name_raw, [model.brand_name]);
      const cur = newest.get(k);
      if (!newest.has(k) || (x.date && (!cur || x.date > cur))) newest.set(k, x.date);
    }
    const live = (x: (typeof pool)[number]) => {
      const best = newest.get(modelKey(x.i.model_name_raw, [model.brand_name])) ?? null;
      return best == null || x.date === best;
    };
    const its = pool.filter((x) => x.doc === snapshot.id).map((x) => ({ ...x.i, superseded: !live(x) }));
    const oth = pool.filter((x) => x.doc !== snapshot.id && live(x)).map((x) => x.i as OtherItem);
    groups.push({
      model,
      items: its,
      otherItems: oth,
      proposal: computeProposal([...its.filter((i) => !i.superseded), ...oth], model, docUntil),
      confidence: its.every((i) => i.match_confidence === "exact") ? "exact" : "fuzzy",
      allApplied: its.every((i) => i.decision === "applied"),
    });
  }
  groups.sort((a, b) => a.model.brand_name.localeCompare(b.model.brand_name) || a.model.name.localeCompare(b.model.name));

  // unmatched → grouped by normalized model name
  const brandNames = Array.from(new Set(brandModels.map((m) => m.brand_name).concat(brand?.name ?? [])));
  const um = new Map<string, UnmatchedGroup>();
  for (const i of items.filter((x) => !x.model_id)) {
    const key = modelKey(i.model_name_raw, brandNames);
    const g = um.get(key) ?? { key, name: i.model_name_raw, items: [], priceHint: null, candidateStatus: "none" as const };
    g.items.push(i);
    um.set(key, g);
  }
  const pend = await sql<{ name: string; status: string }[]>`
    select name, status from discovered_models where brand_id = ${snapshot.brand_id} and kind = 'new_model'`;
  for (const g of um.values()) {
    g.priceHint = priceHint(g.items.map((i) => i.list_price_huf ?? i.promo_price_huf ?? 0));
    const hit = pend.find((p) => modelKey(p.name, brandNames) === g.key);
    g.candidateStatus = hit ? (hit.status === "pending" ? "pending" : "exists") : "none";
  }

  const ownModels = brandModels.filter((m) => m.brand_id === snapshot.brand_id);
  const matchedOwn = groups.filter((g) => g.model.brand_id === snapshot.brand_id).length;
  const complete = looksComplete(snapshot.parsed?.document?.covers_all_models, matchedOwn, ownModels.length);
  const missing = complete ? ownModels.filter((m) => !modelIds.includes(m.id)) : null;

  return { snapshot, brand, groups, unmatched: Array.from(um.values()), missing };
}

/**
 * Items of the given models from the brand's other CURRENT snapshots: the latest
 * snapshot of every active source (an 'unchanged' one stands for the snapshot it
 * repeats), parsed/applied, not older than 180 days, other source than `snap`.
 */
async function otherCurrentItems(snap: SnapshotRow, modelIds: string[]): Promise<OtherItem[]> {
  if (modelIds.length === 0) return [];
  const sql = db();
  const latest = await sql<{ id: string; status: string; parsed: SnapshotRow["parsed"]; skey: string }[]>`
    select distinct on (coalesce(s.source_id::text, s.document_url)) s.id, s.status, s.parsed, s.document_url,
           coalesce(s.source_id::text, s.document_url) as skey
      from price_list_snapshots s left join price_sources ps on ps.id = s.source_id
     where s.brand_id = ${snap.brand_id} and (ps.id is null or ps.is_active)
       and s.fetched_at > now() - interval '180 days'
     order by coalesce(s.source_id::text, s.document_url), s.fetched_at desc`;
  const ownKey = snap.source_id ?? snap.document_url;
  const ids = latest
    .filter((l) => l.skey !== ownKey && ["parsed", "applied", "unchanged"].includes(l.status))
    .map((l) => (l.status === "unchanged" && l.parsed?.same_as ? l.parsed.same_as : l.id))
    .filter((id) => id !== snap.id);
  if (ids.length === 0) return [];
  const rows = await sql<(OtherItem & { snap_status: string; parsed: SnapshotRow["parsed"]; document_url: string })[]>`
    select i.id, i.model_id, i.model_name_raw, i.variant, i.list_price_huf, i.promo_price_huf, i.price_note,
           i.match_confidence, i.decision, i.snapshot_id, s.status as snap_status, s.parsed, s.document_url,
           coalesce(s.parsed #>> '{document,title}', s.document_url) as document_title
      from price_list_items i join price_list_snapshots s on s.id = i.snapshot_id
     where i.snapshot_id in ${sql(Array.from(new Set(ids)))} and i.model_id in ${sql(modelIds)} and i.decision <> 'ignore'
       and s.status in ('parsed','applied')`;
  return rows.map(({ snap_status: _s, parsed, document_url, ...r }) => ({ ...r, doc_date: docDate(parsed, document_url) }));
}

/** Include / exclude single lines from the min/max computation. */
export async function setItemDecisions(snapshotId: string, itemIds: string[], decision: "pending" | "ignore"): Promise<number> {
  if (itemIds.length === 0) return 0;
  const sql = db();
  const r = await sql`update price_list_items set decision = ${decision}
                       where snapshot_id = ${snapshotId} and id in ${sql(itemIds)} and decision <> 'applied'`;
  return r.count;
}

/** Manually re-assign a line to a model (or clear it → unmatched). */
export async function setItemModel(snapshotId: string, itemIds: string[], modelId: string | null): Promise<number> {
  if (itemIds.length === 0) return 0;
  const sql = db();
  const r = await sql`update price_list_items
                         set model_id = ${modelId}, match_confidence = ${modelId ? "manual" : "none"}
                       where snapshot_id = ${snapshotId} and id in ${sql(itemIds)} and decision <> 'applied'`;
  return r.count;
}

export type ApplySelection = { model_id: string; price: boolean; deal: "set" | "keep" | "clear" };
export type ApplyResult = { updated: number; unchanged: number; skipped: string[] };

/**
 * Apply approved model groups. Prices are recomputed server-side from the
 * snapshot's items (never trusted from the client). Writes go through
 * withChangeSource('price-list') so model_price_history + data_change_log
 * record the document URL. Idempotent: re-applying the same snapshot changes nothing.
 */
export async function applySnapshot(snapshotId: string, selections: ApplySelection[]): Promise<ApplyResult> {
  const view = await loadSnapshotView(snapshotId);
  if (!view) throw new Error("snapshot nem található");
  const { snapshot } = view;
  if (snapshot.status !== "parsed" && snapshot.status !== "applied") {
    throw new Error(`Ez a snapshot nem alkalmazható (állapot: ${snapshot.status}).`);
  }
  const today = new Date().toISOString().slice(0, 10);
  const doc = snapshot.parsed?.document;
  const docUrl = snapshot.document_url.startsWith("upload:") ? (snapshot.source_url ?? null) : snapshot.document_url;
  const note = `Árlista: ${doc?.title ?? snapshot.document_url}${doc?.valid_from ? ` (érvényes ${fmtDateHu(doc.valid_from)}-tól)` : ""}`;

  const res: ApplyResult = { updated: 0, unchanged: 0, skipped: [] };
  await withChangeSource("price-list", async (tx) => {
    for (const sel of selections) {
      const g = view.groups.find((x) => x.model.id === sel.model_id);
      if (!g) { res.skipped.push(sel.model_id); continue; }
      const p = g.proposal;
      const patch: Record<string, unknown> = {};
      if (sel.price && p.min != null && p.max != null) {
        patch.price_min_m_ft = p.min;
        patch.price_max_m_ft = p.max;
      }
      if (sel.deal === "set" && p.promo) {
        patch.is_deal = true;
        patch.deal_text = p.promo.dealText;
      } else if (sel.deal === "clear") {
        patch.is_deal = false;
        patch.deal_text = null;
      }
      if (Object.keys(patch).length === 0) { res.skipped.push(sel.model_id); continue; }
      patch.data_updated_at = today;
      const changed = (["price_min_m_ft", "price_max_m_ft", "is_deal", "deal_text", "data_updated_at"] as const)
        .some((k) => k in patch && (g.model as Record<string, unknown>)[k] !== patch[k]);
      if (changed) {
        await tx`update models set ${tx(patch)},
                   source_url = coalesce(nullif(source_url, ''), ${docUrl})
                 where id = ${sel.model_id}`;
        res.updated++;
      } else {
        res.unchanged++;
      }
      await tx`update price_list_items set decision = 'applied'
                where snapshot_id = ${snapshotId} and model_id = ${sel.model_id} and decision <> 'ignore'`;
    }
    if (res.updated + res.unchanged > 0) {
      await tx`update price_list_snapshots set status = 'applied', applied_at = coalesce(applied_at, now()) where id = ${snapshotId}`;
    }
  }, { sourceUrl: docUrl, note });
  return res;
}

export async function dismissSnapshot(snapshotId: string): Promise<void> {
  const sql = db();
  await sql`update price_list_snapshots set status = 'dismissed' where id = ${snapshotId} and status in ('parsed','error','fetched')`;
  await sql`update price_list_items set decision = 'ignore' where snapshot_id = ${snapshotId} and decision = 'pending'`;
}

/** "Új modell jelölt": unmatched price-list model → discovered_models (model-discovery work table). */
export async function createModelCandidate(snapshotId: string, key: string): Promise<{ id: string; existed: boolean }> {
  const view = await loadSnapshotView(snapshotId);
  if (!view) throw new Error("snapshot nem található");
  const g = view.unmatched.find((u) => u.key === key);
  if (!g) throw new Error("nincs ilyen párosítatlan modell");
  const sql = db();
  const brandNames = [view.brand.name];
  const existing = await sql<{ id: string; name: string }[]>`
    select id, name from discovered_models where brand_id = ${view.brand.id} and kind = 'new_model' and status = 'pending'`;
  const dup = existing.find((e) => modelKey(e.name, brandNames) === key);
  if (dup) return { id: dup.id, existed: true };
  const doc = view.snapshot.parsed?.document;
  const url = view.snapshot.document_url.startsWith("upload:") ? view.snapshot.source_url : view.snapshot.document_url;
  const variants = Array.from(new Set(g.items.map((i) => i.variant).filter(Boolean))).slice(0, 6).join(", ");
  const name = g.name.replace(new RegExp(`^${view.brand.name}\\s+`, "i"), "").trim();
  const [row] = await sql<{ id: string }[]>`
    insert into discovered_models (brand_id, name, reason, sources, confidence, status, kind, provider, price_hint, official_url)
    values (${view.brand.id}, ${name},
            ${`Árlistában szerepel${variants ? ` (${variants})` : ""}`},
            ${jsonb(url ? [{ url, title: doc?.title ?? null, date: doc?.valid_from ?? view.snapshot.fetched_at.slice(0, 10), kind: "official" }] : [])},
            'high', 'pending', 'new_model', 'price-list', ${g.priceHint}, ${url})
    returning id`;
  return { id: row.id, existed: false };
}

/**
 * Re-run model matching on a snapshot's stored lines (no AI cost) — after new
 * models were added to the DB or the matcher improved. Manual assignments and
 * applied lines are kept.
 */
export async function rematchSnapshot(snapshotId: string): Promise<{ changed: number; total: number }> {
  const sql = db();
  const [snap] = await sql<{ brand_id: string; parsed: SnapshotRow["parsed"] }[]>`
    select brand_id, parsed from price_list_snapshots where id = ${snapshotId}`;
  if (!snap) throw new Error("snapshot nem található");
  const ctx = await loadMatchContext(snap.brand_id);
  const items = await sql<{ id: string; model_id: string | null; model_name_raw: string; variant: string | null; match_confidence: string | null; decision: string }[]>`
    select id, model_id, model_name_raw, variant, match_confidence, decision from price_list_items where snapshot_id = ${snapshotId}`;
  const meta = snap.parsed?.item_meta ?? {};
  let changed = 0;
  const newMeta = { ...meta };
  for (const it of items) {
    if (it.match_confidence === "manual" || it.decision === "applied") continue;
    const m = matchLine(ctx, { model_name: it.model_name_raw, variant: it.variant, db_model_hint: meta[it.id]?.db_model_hint ?? null });
    const mid = m.model?.id ?? null;
    if (mid !== it.model_id || m.confidence !== it.match_confidence) {
      await sql`update price_list_items set model_id = ${mid}, match_confidence = ${m.confidence} where id = ${it.id}`;
      changed++;
    }
    if (newMeta[it.id]) newMeta[it.id] = { ...newMeta[it.id], match_reason: m.reason };
  }
  await sql`update price_list_snapshots set parsed = jsonb_set(coalesce(parsed, '{}'::jsonb), '{item_meta}', ${jsonb(newMeta)}) where id = ${snapshotId}`;
  return { changed, total: items.length };
}
