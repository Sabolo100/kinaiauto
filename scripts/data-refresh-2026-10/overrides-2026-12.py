# Manual review decisions for the 2026-12-26 refresh (verify-*-2026-12.json).
#   OVERRIDES=overrides-2026-12.py python3 build-changes.py ../../../data-refresh/db-snapshot-2026-12.json …
def _id(name, brand=None):
    return next(k for k, (b, m) in db_models.items() if m["name"] == name and (brand is None or b["brand"] == brand))

# ── Group b ─────────────────────────────────────────────────────────────────
# dongfengmotor.hu became the importer's company page; models moved to
# dongfeng-hungary.hu / forthing-hungary.hu / mherohungary.hu / voyah-hungary.hu
FORCE_SOURCE.update({"Dongfeng", "Voyah", "Leapmotor", "XPENG"})
BRAND_UPDATES += [
    {"brand_slug": "dongfeng", "patch": {"importer_site": "dongfeng-hungary.hu"}},
    {"brand_slug": "voyah", "patch": {"importer_site": "voyah-hungary.hu"}},
    {"brand_slug": "leapmotor", "patch": {"importer_site": "leapmotor.net/hu-hu"}},
]
ARCHIVE[_id("DF6")] = "Kikerült a hivatalos kínálatból (a rich-6 oldal a Z9 GT-re irányít) — 2026-12-26"
ARCHIVE[_id("T5 EVO EV")] = "Kikerült a hivatalos kínálatból (Forthing oldalon 404) — 2026-12-26"
RENAMES[_id("Box")] = "Box EV"
# Monjaro EM-i got its price list → visible (photos imported 2026-12-26)
EXTRA_PATCH[_id("Monjaro EM-i")] = {"is_available": True}
NEW_NAME.update({("Maxus", "Új T60 PICKUP"): "T60 Pickup"})
# Új T60: the promo is a NET business price (gross is only our calculation)
PROMO_DROP.add(("Maxus", "Új T60 PICKUP"))
SKIP_NEW.add(("BAIC", "X35"))   # still a stub page, no price

# ── Group c ─────────────────────────────────────────────────────────────────
DEAL_LABEL["Leapmotor"] = "Magánszemélyeknek"

# ── Group a ─────────────────────────────────────────────────────────────────
ARCHIVE[_id("Atto 3", "BYD")] = "Kikerült a hivatalos kínálatból (menüből eltűnt, modelloldal 404) — 2026-12-26"
ARCHIVE[_id("Dolphin", "BYD")] = "Kikerült a hivatalos kínálatból (menüből eltűnt, modelloldal 404) — 2026-12-26"
EXTRA_PATCH[_id("MG4 EV Urban")] = {"is_available": True}   # priced since Nov, photos imported
FORCE_SOURCE.add("MG")                                        # redesigned site, new model URLs
