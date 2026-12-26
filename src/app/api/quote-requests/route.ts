import { NextRequest, NextResponse } from "next/server";
import { db, insertOne } from "@/lib/db";
import { getSettings } from "@/lib/settings";
import {
  buildHtmlBody,
  buildSubject,
  buildTextBody,
  type EmailModel,
} from "@/lib/quote-email";

export const runtime = "nodejs";
export const maxDuration = 60;

type IncomingItem = {
  modelId: string;
  brandId: string;
  modelName: string;
  brandName: string;
  modelSlug: string;
  brandSlug: string;
};

type IncomingBody = {
  customer_name: string;
  customer_email: string;
  customer_phone: string;
  customer_notes?: string | null;
  gdpr_accepted: boolean;
  items: IncomingItem[];
  /** brand_id → dealer_id[] */
  dealer_ids_by_brand: Record<string, string[]>;
};

export async function POST(req: NextRequest) {
  let body: IncomingBody;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }

  // ── Validate ────────────────────────────────────────────────────────────
  const name = (body.customer_name ?? "").trim();
  const email = (body.customer_email ?? "").trim();
  const phone = (body.customer_phone ?? "").trim();
  const notes = (body.customer_notes ?? "").trim() || null;

  if (name.length < 2) {
    return NextResponse.json({ error: "Hiányzó vagy túl rövid név." }, { status: 400 });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: "Érvénytelen e-mail cím." }, { status: 400 });
  }
  if (phone.replace(/[^\d+]/g, "").length < 6) {
    return NextResponse.json({ error: "Érvénytelen telefonszám." }, { status: 400 });
  }
  if (!body.gdpr_accepted) {
    return NextResponse.json({ error: "GDPR hozzájárulás szükséges." }, { status: 400 });
  }
  if (!Array.isArray(body.items) || body.items.length === 0) {
    return NextResponse.json({ error: "A kosár üres." }, { status: 400 });
  }
  if (!body.dealer_ids_by_brand || typeof body.dealer_ids_by_brand !== "object") {
    return NextResponse.json(
      { error: "Hiányzik a kiválasztott kereskedők listája." },
      { status: 400 },
    );
  }

  // ── Load settings & max-cap ────────────────────────────────────────────
  const settings = await getSettings(
    [
      "resend_api_key",
      "resend_from_email",
      "resend_from_name",
      "quote_max_dealers_per_brand",
      "quote_email_subject_template",
      "contact_email",
    ],
    {
      resend_from_email: "ajanlat@kinaiauto.com",
      resend_from_name: "kinaiauto.com",
      quote_max_dealers_per_brand: "3",
    },
  );

  const maxDealers = Math.max(1, parseInt(settings.quote_max_dealers_per_brand, 10) || 3);
  const apiKey = settings.resend_api_key?.trim();
  const fromEmail = settings.resend_from_email?.trim() || "ajanlat@kinaiauto.com";
  const fromName = settings.resend_from_name?.trim() || "kinaiauto.com";
  const subjectTpl = settings.quote_email_subject_template?.trim() || undefined;

  // Group items by brand
  const itemsByBrand = new Map<string, IncomingItem[]>();
  for (const it of body.items) {
    if (!itemsByBrand.has(it.brandId)) itemsByBrand.set(it.brandId, []);
    itemsByBrand.get(it.brandId)!.push(it);
  }

  // Validate every brand has dealers and ≤ max
  for (const [brandId, ids] of Object.entries(body.dealer_ids_by_brand)) {
    if (!itemsByBrand.has(brandId)) continue; // dealer selected for brand not in cart — ignore
    if (!Array.isArray(ids) || ids.length === 0) {
      return NextResponse.json(
        { error: "Minden márkához legalább 1 kereskedőt ki kell választani." },
        { status: 400 },
      );
    }
    if (ids.length > maxDealers) {
      return NextResponse.json(
        { error: `Maximum ${maxDealers} kereskedő választható márkánként.` },
        { status: 400 },
      );
    }
  }

  // Every cart brand needs at least one dealer
  for (const brandId of itemsByBrand.keys()) {
    const sel = body.dealer_ids_by_brand[brandId];
    if (!sel || sel.length === 0) {
      return NextResponse.json(
        { error: "Minden kosárban szereplő márkához ki kell választani kereskedőket." },
        { status: 400 },
      );
    }
  }

  // ── Persist quote_request + items ───────────────────────────────────────
  const sql = db();
  const userAgent = req.headers.get("user-agent")?.slice(0, 500) ?? null;

  let quoteRequestId: string;
  try {
    const qr = await insertOne<{ id: string }>("quote_requests", {
      customer_name: name,
      customer_email: email,
      customer_phone: phone,
      notes,
      gdpr_accepted_at: new Date().toISOString(),
      status: "pending",
      user_agent: userAgent,
    });
    quoteRequestId = qr.id;
  } catch (e) {
    return NextResponse.json(
      { error: `DB hiba (quote_requests): ${(e as Error).message ?? "ismeretlen"}` },
      { status: 500 },
    );
  }

  // Insert items
  const itemRows = body.items.map((it) => ({
    quote_request_id: quoteRequestId,
    brand_id: it.brandId,
    model_id: it.modelId,
    brand_name_snapshot: it.brandName,
    model_name_snapshot: it.modelName,
    brand_slug_snapshot: it.brandSlug,
    model_slug_snapshot: it.modelSlug,
  }));
  try {
    await sql`insert into quote_request_items ${sql(itemRows)}`;
  } catch (e) {
    return NextResponse.json(
      { error: `DB hiba (items): ${(e as Error).message}` },
      { status: 500 },
    );
  }

  // ── Fetch dealer info for each selected dealer ──────────────────────────
  const allDealerIds = Array.from(
    new Set(Object.values(body.dealer_ids_by_brand).flat()),
  );
  let dealersData: { id: string; name: string; email: string | null; brand_id: string }[];
  try {
    dealersData = allDealerIds.length
      ? await sql<{ id: string; name: string; email: string | null; brand_id: string }[]>`
          select id, name, email, brand_id from dealers where id = any(${allDealerIds}) and is_active`
      : [];
  } catch (e) {
    return NextResponse.json(
      { error: `DB hiba (dealers): ${(e as Error).message}` },
      { status: 500 },
    );
  }
  const dealerById = new Map(dealersData.map((d) => [d.id, d]));

  // ── Build dispatch plan: one per (brand, dealer) ───────────────────────
  type Dispatch = {
    brandId: string;
    dealerId: string;
    dealerEmail: string;
    dealerName: string;
    brandName: string;
    models: EmailModel[];
  };
  const dispatches: Dispatch[] = [];

  for (const [brandId, dealerIds] of Object.entries(body.dealer_ids_by_brand)) {
    const items = itemsByBrand.get(brandId);
    if (!items || items.length === 0) continue;
    const brandName = items[0].brandName;
    const models: EmailModel[] = items.map((it) => ({
      modelName: it.modelName,
      brandName: it.brandName,
      brandSlug: it.brandSlug,
      modelSlug: it.modelSlug,
    }));

    for (const did of dealerIds) {
      const d = dealerById.get(did);
      if (!d) continue;
      const dealerEmail = (d.email ?? "").trim();
      if (!dealerEmail) {
        // skip dealers without an email, but still record the dispatch as failed
        dispatches.push({
          brandId,
          dealerId: did,
          dealerEmail: "",
          dealerName: d.name,
          brandName,
          models,
        });
        continue;
      }
      dispatches.push({
        brandId,
        dealerId: did,
        dealerEmail,
        dealerName: d.name,
        brandName,
        models,
      });
    }
  }

  // ── Send emails via Resend ─────────────────────────────────────────────
  console.log(`[quote] dispatches=${dispatches.length} apiKey=${apiKey ? `set(${apiKey.slice(0,6)}…)` : "MISSING"} from=${fromEmail}`);
  for (const d of dispatches) {
    console.log(`[quote]  → dealer=${d.dealerName} email=${d.dealerEmail || "EMPTY"} brand=${d.brandName}`);
  }

  let sentCount = 0;
  const errors: string[] = [];

  if (!apiKey) {
    // No API key — record dispatches as not-sent and return informative error,
    // but the DB rows still capture the user's intent.
    for (const d of dispatches) {
      await sql`insert into quote_request_dispatches ${sql({
        quote_request_id: quoteRequestId,
        brand_id: d.brandId,
        dealer_id: d.dealerId,
        dealer_email: d.dealerEmail || "",
        subject: buildSubject({
          brandName: d.brandName,
          customerName: name,
          customerEmail: email,
          customerPhone: phone,
          dealerName: d.dealerName,
          models: d.models,
          subjectTemplate: subjectTpl,
        }),
        success: false,
        error_message: "Resend API kulcs nincs beállítva az admin panelen.",
      })}`;
    }
    await sql`update quote_requests set status = 'error' where id = ${quoteRequestId}`;
    return NextResponse.json(
      {
        error:
          "A küldés most nem volt lehetséges, mert a kiszolgálón nincs e-mail kulcs konfigurálva. Az igényedet rögzítettük – kérjük, jelezd közvetlenül a kinaiauto.com csapatának.",
        request_id: quoteRequestId,
      },
      { status: 503 },
    );
  }

  // Dynamic import so build still works if dep is missing in some env
  const { Resend } = await import("resend");
  const resend = new Resend(apiKey);

  for (const d of dispatches) {
    const subject = buildSubject({
      brandName: d.brandName,
      customerName: name,
      customerEmail: email,
      customerPhone: phone,
      dealerName: d.dealerName,
      models: d.models,
      subjectTemplate: subjectTpl,
    });

    if (!d.dealerEmail) {
      await sql`insert into quote_request_dispatches ${sql({
        quote_request_id: quoteRequestId,
        brand_id: d.brandId,
        dealer_id: d.dealerId,
        dealer_email: "",
        subject,
        success: false,
        error_message: "A kereskedőnek nincs e-mail címe rögzítve.",
      })}`;
      errors.push(`${d.dealerName}: nincs e-mail cím`);
      continue;
    }

    const html = buildHtmlBody({
      brandName: d.brandName,
      customerName: name,
      customerEmail: email,
      customerPhone: phone,
      customerNotes: notes,
      dealerName: d.dealerName,
      models: d.models,
    });
    const text = buildTextBody({
      brandName: d.brandName,
      customerName: name,
      customerEmail: email,
      customerPhone: phone,
      customerNotes: notes,
      dealerName: d.dealerName,
      models: d.models,
    });

    try {
      const res = await resend.emails.send({
        from: `${fromName} <${fromEmail}>`,
        to: d.dealerEmail,
        cc: email,
        replyTo: email,
        subject,
        html,
        text,
      });
      console.log(`[quote] resend response for ${d.dealerEmail}:`, JSON.stringify(res));
      const messageId = (res as { data?: { id?: string } }).data?.id ?? null;
      const errorObj = (res as { error?: { message?: string } | null }).error ?? null;
      if (errorObj) {
        console.error(`[quote] resend error for ${d.dealerEmail}:`, errorObj);
        await sql`insert into quote_request_dispatches ${sql({
          quote_request_id: quoteRequestId,
          brand_id: d.brandId,
          dealer_id: d.dealerId,
          dealer_email: d.dealerEmail,
          subject,
          success: false,
          error_message: errorObj.message ?? "Ismeretlen Resend hiba",
        })}`;
        errors.push(`${d.dealerName}: ${errorObj.message ?? "küldési hiba"}`);
      } else {
        await sql`insert into quote_request_dispatches ${sql({
          quote_request_id: quoteRequestId,
          brand_id: d.brandId,
          dealer_id: d.dealerId,
          dealer_email: d.dealerEmail,
          subject,
          success: true,
          sent_at: new Date().toISOString(),
          resend_message_id: messageId,
        })}`;
        sentCount++;
      }
    } catch (e) {
      const msg = (e as Error).message ?? "unknown";
      await sql`insert into quote_request_dispatches ${sql({
        quote_request_id: quoteRequestId,
        brand_id: d.brandId,
        dealer_id: d.dealerId,
        dealer_email: d.dealerEmail,
        subject,
        success: false,
        error_message: msg,
      })}`;
      errors.push(`${d.dealerName}: ${msg}`);
    }
  }

  // Final status
  const finalStatus =
    sentCount > 0 && sentCount === dispatches.length
      ? "sent"
      : sentCount > 0
        ? "partial"
        : "error";
  await sql`update quote_requests set status = ${finalStatus} where id = ${quoteRequestId}`;

  // Nobody received the lead → tell the operator, so it can be rescued by hand.
  // No customer data in the alert; the details are in the database.
  const alertTo = settings.contact_email?.trim();
  if (sentCount === 0 && alertTo) {
    try {
      await resend.emails.send({
        from: `${fromName} <${fromEmail}>`,
        to: alertTo,
        subject: "Kézbesítetlen ajánlatkérés a kinaiauto.com-on",
        text: [
          "Egy ajánlatkérés egyetlen kereskedőhöz sem jutott el, kézi továbbítás kell.",
          `Azonosító: ${quoteRequestId}`,
          `Autók: ${body.items.map((it) => `${it.brandName} ${it.modelName}`).join(", ")}`,
          `Hibák: ${errors.join("; ") || "nincs érvényes kereskedő kiválasztva"}`,
        ].join("\n"),
      });
    } catch (e) {
      console.error("[quote] operator alert failed:", e);
    }
  }

  return NextResponse.json({
    ok: true,
    request_id: quoteRequestId,
    sent_count: sentCount,
    total_dispatches: dispatches.length,
    errors,
  });
}
