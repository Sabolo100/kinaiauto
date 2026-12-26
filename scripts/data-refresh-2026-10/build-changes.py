#!/usr/bin/env python3
"""2026-10 data refresh — turn the verified lineups (data-refresh/verify-*.json)
into a changes file for scripts/apply-model-updates.mts.

Price policy (owner decision 2026-10-16, option "a"):
  price_min/max = lowest/highest official gross LIST price;
  a current promo becomes is_deal + deal_text ("Akciós ár: X M Ft-tól – <date>-ig").
New models are created HIDDEN (is_available=false); they are switched on after
photos are imported. Manual decisions live in OVERRIDES below.

  python3 build-changes.py ../../../data-refresh/verify-a.json … > changes.json
"""
import json, sys

DB = json.load(open(sys.argv[1]))  # db-snapshot.json
files = sys.argv[2:]
db_models = {m["id"]: (b, m) for b in DB["brands"] for m in (b["models"] or [])}
brand_slug = {b["brand"].lower(): b["slug"] for b in DB["brands"]}

# Manual decisions (reviewed by Claude, 2026-10-16) ---------------------------
SKIP_PRICE = set()          # db model ids whose price must not be touched
RENAMES = {}                # db model id -> new display name
EXTRA_PATCH = {}            # db model id -> extra columns
NEW_NAME = {}               # (brand, official_name) -> display name
SKIP_NEW = set()            # (brand, official_name)
ARCHIVE = {}                # db model id -> reason
BRAND_UPDATES = []          # {"brand_slug", "patch"}
DEAL_LABEL = {}             # brand -> label instead of "Akciós ár"
SPEC_DROP = {}              # (brand, official_name) -> spec keys to ignore
FORCE_SOURCE = set()        # brands whose model source_url must follow the new official site
PROMO_DROP = set()          # (brand, official_name) whose promo must not become deal_text
import os
try:
    exec(open(os.environ.get("OVERRIDES") or __file__.replace("build-changes.py", "overrides.py")).read())
except FileNotFoundError:
    pass

NUMERIC = {"length_mm","width_mm","height_mm","wheelbase_mm","trunk_l","seats","power_hp","battery_kwh",
           "range_km","charging_ac_kw","charging_dc_kw","acceleration_s","warranty_years","warranty_km",
           "battery_warranty_years","battery_warranty_km"}
INTEGER = NUMERIC - {"battery_kwh","charging_ac_kw","acceleration_s"}

def m_ft(huf):
    return None if huf in (None, 0) else round(huf / 1_000_000, 2)

def fmt(x):
    return f"{x:.2f}".replace(".", ",")

def hu_date(d):
    return d.replace("-", ".") if d else None

out = {"source": "data-refresh-2026-10", "new_models": [], "renames": [], "archive": [], "updates": [], "brand_updates": BRAND_UPDATES}
for f in files:
    data = json.load(open(f))
    for b in data["brands"]:
        bslug = brand_slug.get(b["brand"].lower())
        for m in b["models"]:
            lo, hi = m_ft(m.get("list_price_min_huf")), m_ft(m.get("list_price_max_huf"))
            promo = m_ft(m.get("promo_price_min_huf"))
            net = m.get("net")
            deal = None
            if (b["brand"], m["official_name"]) in PROMO_DROP:
                promo = None
            if promo and lo and promo < lo and not net:
                until = hu_date(m.get("promo_valid_until"))
                deal = f"{DEAL_LABEL.get(b['brand'], 'Akciós ár')}: {fmt(promo)} M Ft-tól" + (f" – {until}-ig" if until else "")
            mid = m.get("db_model_id")
            if mid:
                if mid not in db_models:
                    print(f"WARN unknown db id {mid} {m['official_name']}", file=sys.stderr); continue
                patch = {}
                if lo and not net and mid not in SKIP_PRICE:
                    patch.update(price_min_m_ft=lo, price_max_m_ft=hi or lo,
                                 is_deal=bool(deal), deal_text=deal)
                patch.update(EXTRA_PATCH.get(mid, {}))
                _, dbm = db_models[mid]
                if m.get("model_page_url") and (not dbm.get("source_url") or (
                        b["brand"] in FORCE_SOURCE and dbm.get("source_url") != m["model_page_url"])):
                    patch["source_url"] = m["model_page_url"]
                if patch:
                    out["updates"].append({"model_id": mid, "patch": patch,
                                           "source_url": m.get("price_source_url"),
                                           "note": f"Hivatalos árlista ({m.get('price_source_date') or 'dátum nélkül'})"})
            else:
                key = (b["brand"], m["official_name"])
                if key in SKIP_NEW or not bslug:
                    continue
                if not m.get("category_slug") or not m.get("drive_slug"):
                    print(f"WARN new model without category/drive: {key}", file=sys.stderr); continue
                specs = {k: v for k, v in (m.get("specs") or {}).items()
                         if v not in (None, "") and k not in SPEC_DROP.get(key, [])}
                # numeric columns: numbers only ("17 / 30" style texts are dropped)
                for k in list(specs):
                    if k in NUMERIC:
                        v = specs[k]
                        if isinstance(v, str):
                            try:
                                v = float(v.replace(",", ".").strip())
                            except ValueError:
                                print(f"WARN {key} {k}={specs[k]!r} dropped", file=sys.stderr)
                                del specs[k]; continue
                        if not isinstance(v, (int, float)):
                            del specs[k]; continue
                        specs[k] = int(v) if k in INTEGER else v
                warranty = specs.pop("warranty", None) or specs.pop("warranty_text", None)
                row = {"brand_slug": bslug, "name": NEW_NAME.get(key, m["official_name"]),
                       "category_slug": m["category_slug"], "drive_slug": m["drive_slug"],
                       "is_available": False, "source_url": m.get("model_page_url") or m.get("price_source_url"),
                       **specs}
                if warranty and isinstance(warranty, str):
                    row["warranty_text"] = warranty
                if lo and not net:
                    row.update(price_min_m_ft=lo, price_max_m_ft=hi or lo, is_deal=bool(deal), deal_text=deal)
                out["new_models"].append(row)
for mid, name in RENAMES.items():
    out["renames"].append({"model_id": mid, "name": name})
for mid, reason in ARCHIVE.items():
    out["archive"].append({"model_id": mid, "reason": reason})
json.dump(out, sys.stdout, ensure_ascii=False, indent=1)
