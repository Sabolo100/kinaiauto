// Review decisions on dealer_candidates. The editor approves; this applies.
//   accept  new      → insert dealer (data_source='official_source', geocoded)
//           update   → apply the (selected) diff fields
//           conflict → apply + release the manual_override of the applied groups
//           missing  → same as archive
//           count_gap / parser_error → acknowledge (no data change)
//   merge   new → fill empty fields / add contacts on a chosen existing dealer
//   archive missing → is_active=false, archived_at=now(), note why (never deleted)
//   reject / defer / reopen → status only
import "server-only";
import { db, jsonb } from "@/lib/db";
import { withChangeSource } from "@/lib/change-source";
import { dealerContacts, normalizeWebsite } from "./contacts";
import { geocodeAddress } from "./geocode";
import { validateOne } from "./service";
import { DIFF_FIELD_GROUP, type CandidateKind, type DealerRow, type DecisionAction, type FieldDiff, type ParsedDealer } from "./types";

type Candidate = {
  id: string;
  brand_id: string;
  dealer_id: string | null;
  source_id: string | null;
  kind: CandidateKind;
  payload: Record<string, unknown> & { record?: ParsedDealer; source_url?: string; _identity?: string };
  diff: Record<string, FieldDiff>;
  status: string;
  reason: string | null;
};

export type DecisionResult = { ok: true; status: string; dealer_id?: string | null; note?: string; propagated?: number };

const today = () => new Date().toISOString().slice(0, 10);
const appendNote = (cur: string | null, line: string) => (cur ? `${cur.trim()}\n${line}` : line);

function contactPatch(list: string[], kind: "email" | "phone") {
  return kind === "email"
    ? { email: list[0] ?? null, extra_emails: jsonb(list.slice(1)) }
    : { phone: list[0] ?? null, extra_phones: jsonb(list.slice(1)) };
}

async function setStatus(id: string, status: string, extra: { dealer_id?: string | null; reason?: string } = {}) {
  const sql = db();
  await sql`
    update dealer_candidates
       set status = ${status}, decided_at = ${status === "pending" ? null : sql`now()`},
           dealer_id = coalesce(${extra.dealer_id ?? null}, dealer_id),
           reason = case when ${extra.reason ?? null}::text is null then reason else coalesce(reason, '') || ${` — ${extra.reason ?? ""}`} end
     where id = ${id}`;
}

async function acceptNew(c: Candidate): Promise<DecisionResult> {
  const r = c.payload.record;
  if (!r) throw new Error("A jelöltben nincs rekord.");
  let lat = r.lat ?? null;
  let lng = r.lng ?? null;
  let provider: string | null = lat != null ? "source" : null;
  let note: string | undefined;
  if (lat == null) {
    const g = await geocodeAddress({ zip: r.zip, city: r.city, street: r.street }).catch(() => null);
    if (g) {
      lat = g.lat;
      lng = g.lng;
      provider = g.provider;
    } else {
      provider = "failed";
      note = "A geokódolás nem sikerült — a GPS a Minőség fülön pótolható.";
    }
  }
  const sourceUrl = c.payload.source_url ?? r.sourceUrl;
  const dealerId = await withChangeSource(
    "dealer-sync",
    async (tx) => {
      const [d] = await tx<{ id: string }[]>`
        insert into dealers ${tx({
          brand_id: c.brand_id, name: r.name, city: r.city, zip_code: r.zip || null, street: r.street || null,
          lat, lng, ...contactPatch(r.emails, "email"), ...contactPatch(r.phones, "phone"),
          website: normalizeWebsite(r.website), source_url: sourceUrl, data_source: "official_source",
          last_checked_at: new Date().toISOString(), is_active: true, sort_order: 0,
          geocoded_at: provider ? new Date().toISOString() : null, geo_provider: provider,
          notes: `[${today()}] Felvéve a hivatalos forrásból (Kereskedő-frissítés): ${sourceUrl}`,
        } as never)}
        returning id`;
      return d.id;
    },
    { sourceUrl },
  );
  await setStatus(c.id, "accepted", { dealer_id: dealerId });
  await validateOne(dealerId);
  return { ok: true, status: "accepted", dealer_id: dealerId, note };
}

async function applyDiff(c: Candidate, fields?: string[]): Promise<DecisionResult> {
  if (!c.dealer_id) throw new Error("A jelölthöz nem tartozik kereskedő.");
  const [d] = await db()<DealerRow[]>`select * from dealers where id = ${c.dealer_id}`;
  if (!d) throw new Error("A kereskedő nem található.");
  const chosen = Object.keys(c.diff).filter((f) => !fields || fields.includes(f));
  if (!chosen.length) throw new Error("Nincs kiválasztott mező.");
  const patch: Record<string, unknown> = {};
  for (const f of chosen) {
    const v = c.diff[f].new;
    if (f === "zip_code" || f === "city" || f === "street") patch[f] = v;
    else if (f === "emails") Object.assign(patch, contactPatch(v as string[], "email"));
    else if (f === "phones") Object.assign(patch, contactPatch(v as string[], "phone"));
    else if (f === "website") patch.website = v;
    else if (f === "gps") {
      const g = v as { lat: number; lng: number };
      Object.assign(patch, { lat: g.lat, lng: g.lng, geocoded_at: new Date().toISOString(), geo_provider: "source" });
    } else if (f === "is_active") Object.assign(patch, { is_active: true, archived_at: null, missing_from_source: false });
  }
  const addressChanged = chosen.some((f) => ["zip_code", "city", "street"].includes(f)) && !chosen.includes("gps");
  // Released manual protections: the editor accepted the source value for that group.
  const override = { ...(d.manual_override ?? {}) };
  for (const f of chosen) if (DIFF_FIELD_GROUP[f]) delete override[DIFF_FIELD_GROUP[f]];
  const sourceUrl = c.payload.source_url ?? null;
  Object.assign(patch, {
    manual_override: jsonb(override),
    last_checked_at: new Date().toISOString(),
    missing_from_source: false,
    ...(sourceUrl ? { source_url: sourceUrl } : {}),
  });
  await withChangeSource("dealer-sync", (tx) => tx`update dealers set ${tx(patch as never)} where id = ${d.id}`, { sourceUrl });
  let note: string | undefined;
  if (addressChanged) {
    // New address → new coordinates. On failure the old ones stay (no data loss).
    const g = await geocodeAddress({
      zip: (patch.zip_code as string) ?? d.zip_code, city: (patch.city as string) ?? d.city, street: (patch.street as string) ?? d.street,
    }).catch(() => null);
    if (g) {
      await withChangeSource("dealer-sync", (tx) =>
        tx`update dealers set lat = ${g.lat}, lng = ${g.lng}, geocoded_at = now(), geo_provider = ${g.provider} where id = ${d.id}`,
      );
    } else note = "A cím változott, de a geokódolás nem sikerült — a régi GPS maradt, ellenőrizd.";
  }
  const partial = fields && chosen.length < Object.keys(c.diff).length;
  await setStatus(c.id, "accepted", { reason: partial ? `részben elfogadva: ${chosen.join(", ")}` : undefined });
  await validateOne(d.id);
  return { ok: true, status: "accepted", dealer_id: d.id, note };
}

async function mergeInto(c: Candidate, dealerId: string): Promise<DecisionResult> {
  const r = c.payload.record;
  if (!r) throw new Error("A jelöltben nincs rekord.");
  const [d] = await db()<DealerRow[]>`select * from dealers where id = ${dealerId}`;
  if (!d) throw new Error("A kiválasztott kereskedő nem található.");
  if (d.brand_id !== c.brand_id) throw new Error("Csak azonos márkájú kereskedőbe lehet összefűzni.");
  const cur = dealerContacts(d);
  const emails = [...cur.emails, ...r.emails.filter((e) => !cur.emails.includes(e))];
  const phoneDigits = cur.phones.map((p) => p.replace(/\D/g, "").slice(-8));
  const phones = [...cur.phones, ...r.phones.filter((p) => !phoneDigits.includes(p.replace(/\D/g, "").slice(-8)))];
  const sourceUrl = c.payload.source_url ?? r.sourceUrl;
  const patch: Record<string, unknown> = {
    ...contactPatch(emails, "email"),
    ...contactPatch(phones, "phone"),
    last_checked_at: new Date().toISOString(),
    missing_from_source: false,
    source_url: d.source_url || sourceUrl,
    notes: appendNote(d.notes, `[${today()}] Összefűzve a forrás rekordjával: ${r.name}, ${r.fullAddress} (${sourceUrl})`),
  };
  // Fill only EMPTY fields — existing curated values are kept.
  if (!d.zip_code && r.zip) patch.zip_code = r.zip;
  if (!d.street && r.street) patch.street = r.street;
  if (!d.website && r.website) patch.website = normalizeWebsite(r.website);
  if ((d.lat == null || d.lng == null) && r.lat != null && r.lng != null) Object.assign(patch, { lat: r.lat, lng: r.lng, geo_provider: "source", geocoded_at: new Date().toISOString() });
  await withChangeSource("dealer-sync", (tx) => tx`update dealers set ${tx(patch as never)} where id = ${d.id}`, { sourceUrl });
  await setStatus(c.id, "merged", { dealer_id: d.id });
  await validateOne(d.id);
  return { ok: true, status: "merged", dealer_id: d.id };
}

async function archive(c: Candidate, note?: string): Promise<DecisionResult> {
  if (!c.dealer_id) throw new Error("A jelölthöz nem tartozik kereskedő.");
  const [d] = await db()<DealerRow[]>`select * from dealers where id = ${c.dealer_id}`;
  if (!d) throw new Error("A kereskedő nem található.");
  const srcs = Array.isArray(c.payload.sources) ? (c.payload.sources as string[]).join(", ") : "hivatalos forrás";
  const line = `[${today()}] Archiválva (Kereskedő-frissítés): nem szerepel a hivatalos forrásban (${srcs}).${note ? ` ${note}` : ""}`;
  await withChangeSource("dealer-sync", (tx) =>
    tx`update dealers
          set is_active = false, archived_at = now(), missing_from_source = true,
              notes = ${appendNote(d.notes, line)}
        where id = ${d.id}`,
  );
  await setStatus(c.id, "accepted");
  return { ok: true, status: "accepted", dealer_id: d.id };
}

/** Pending candidates of OTHER brands that describe the same physical place (Omoda ⇄ Jaecoo). */
async function siblings(c: Candidate): Promise<Candidate[]> {
  const sql = db();
  const base = sql`brand_id <> ${c.brand_id} and kind = ${c.kind} and status in ('pending','deferred')`;
  if (c.kind === "new" && c.payload._identity) {
    return sql<Candidate[]>`select * from dealer_candidates where ${base} and payload->>'_identity' = ${c.payload._identity}`;
  }
  if ((c.kind === "update" || c.kind === "conflict") && c.payload.record?.fullAddress) {
    return sql<Candidate[]>`
      select * from dealer_candidates where ${base}
         and payload->'record'->>'fullAddress' = ${c.payload.record.fullAddress}
         and (select array_agg(k order by k) from jsonb_object_keys(diff) k) = ${sql.array(Object.keys(c.diff).sort())}`;
  }
  if (c.kind === "missing") {
    return sql<Candidate[]>`
      select * from dealer_candidates where ${base}
         and payload->>'zip_code' = ${String(c.payload.zip_code ?? "")} and payload->>'street' = ${String(c.payload.street ?? "")}`;
  }
  return [];
}

export async function decideCandidate(
  id: string,
  action: DecisionAction,
  opts: { dealerId?: string; fields?: string[]; note?: string; propagate?: boolean } = {},
): Promise<DecisionResult> {
  const [c] = await db()<Candidate[]>`select * from dealer_candidates where id = ${id}`;
  if (!c) throw new Error("A jelölt nem található.");
  if (action === "reopen") {
    await setStatus(c.id, "pending");
    return { ok: true, status: "pending" };
  }
  if (!["pending", "deferred"].includes(c.status)) throw new Error(`A jelölt már le van zárva (${c.status}).`);

  let res: DecisionResult;
  switch (action) {
    case "reject":
      await setStatus(c.id, "rejected", { reason: opts.note });
      res = { ok: true, status: "rejected" };
      break;
    case "defer":
      await setStatus(c.id, "deferred", { reason: opts.note });
      res = { ok: true, status: "deferred" };
      break;
    case "merge":
      if (c.kind !== "new") throw new Error("Összefűzni csak új jelöltet lehet.");
      if (!opts.dealerId) throw new Error("Válaszd ki a meglévő kereskedőt.");
      return mergeInto(c, opts.dealerId); // never propagated: the target dealer is brand-specific
    case "archive":
      if (c.kind !== "missing") throw new Error("Archiválni csak hiányzó kereskedőt lehet.");
      res = await archive(c, opts.note);
      break;
    case "accept":
      if (c.kind === "new") res = await acceptNew(c);
      else if (c.kind === "update" || c.kind === "conflict") res = await applyDiff(c, opts.fields);
      else if (c.kind === "missing") res = await archive(c, opts.note);
      else {
        await setStatus(c.id, "accepted", { reason: opts.note ?? "tudomásul véve" });
        res = { ok: true, status: "accepted" };
      }
      break;
    default:
      throw new Error(`Ismeretlen művelet: ${String(action)}`);
  }
  if (opts.propagate) {
    let n = 0;
    for (const s of await siblings(c)) {
      try {
        await decideCandidate(s.id, action, { fields: opts.fields, note: opts.note, propagate: false });
        n++;
      } catch {
        /* sibling already decided / not applicable */
      }
    }
    res.propagated = n;
  }
  return res;
}
