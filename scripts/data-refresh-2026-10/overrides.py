# Manual review decisions for build-changes.py (2026-10-16). Executed by build-changes.py.

# ── Group b: Dongfeng / Voyah / BAIC / Maxus / Geely ────────────────────────
# S7 is sold only as the S7 REEV (range extender) → name + drive (plug-in-hibrid = 4)
for k in [k for k in db_models if db_models[k][1]["name"] == "S7"]:
    RENAMES[k] = "S7 REEV"
    EXTRA_PATCH[k] = {"drive_id": 4}

# Coming-soon models without a real model page / any price: not created yet
SKIP_NEW.update({
    ("BAIC", "X35"),                 # stub page with copied X55 text
    ("Maxus", "eTERRON 9 e-PICKUP"), # only a quote-form dropdown entry, 404 model page
})
NEW_NAME.update({
    ("Geely", "GEELY E2"): "E2",
    ("Geely", "MONJARO EM-i"): "Monjaro EM-i",
})

# ── Group c: NIO / Firefly / XPENG / Leapmotor ──────────────────────────────
def _id(name):
    return next(k for k in db_models if db_models[k][1]["name"] == name)
# Range-extender versions: official names; REEV counts as plug-in-hibrid (drive 4)
RENAMES[_id("B10 PHEV")] = "B10 Hibrid EV"
RENAMES[_id("C10 Hibrid-EV")] = "C10 Hibrid EV"
EXTRA_PATCH[_id("B10 PHEV")] = {"drive_id": 4}
EXTRA_PATCH[_id("C10 Hibrid-EV")] = {"drive_id": 4}
# Leapmotor's second column is an open-ended private-customer price, not a promo
DEAL_LABEL["Leapmotor"] = "Magánszemélyeknek"
# Official Hungarian sites (old values 404 / wrong)
BRAND_UPDATES += [
    {"brand_slug": "nio", "patch": {"importer_site": "nio-auto.hu"}},
    {"brand_slug": "xpeng", "patch": {"importer_site": "xpeng-hungary.hu"}},
    {"brand_slug": "firefly", "patch": {"importer_site": "firefly-auto.hu"}},
]

# ── Group a: BYD / MG / Chery / Omoda / Jaecoo ──────────────────────────────
ARCHIVE[_id("MG4 Electric")] = "Nincs a hivatalos kínálatban (modelloldal 404, nincs árlista) — 2026-10-16"
RENAMES[_id("Omoda E5")] = "Omoda 5 EV"
RENAMES[_id("Omoda 7 SHS")] = "Omoda 7 SHS-P"
NEW_NAME.update({
    ("BYD", "BYD DOLPHIN G DM-i"): "Dolphin G DM-i",
    ("Jaecoo", "JAECOO 5 SHS-H"): "Jaecoo 5 SHS-H",
    ("Jaecoo", "JAECOO 7 SHS-H"): "Jaecoo 7 SHS-H",
    ("Jaecoo", "JAECOO 8 SHS-P"): "Jaecoo 8 SHS-P",
})
# The Dolphin G DM-i PDF prints a 2105 mm width (with mirrors?) — leave it empty
SPEC_DROP = {("BYD", "BYD DOLPHIN G DM-i"): ["width_mm"]}
# mychery.hu is the Szolnok dealer; the importer (Grand Automotive East) is cherymotors.hu
BRAND_UPDATES.append({"brand_slug": "chery", "patch": {"importer_site": "cherymotors.hu"}})

# Trailing spaces in two DB names
for k, (_, m) in db_models.items():
    if m["name"] != m["name"].strip() and k not in RENAMES:
        RENAMES[k] = m["name"].strip()
