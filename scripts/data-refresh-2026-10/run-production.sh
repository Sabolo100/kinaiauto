#!/bin/bash
# 2026-10 data refresh — apply the reviewed changes to PRODUCTION (site/.env.local).
# Every step is logged in data_change_log / model_price_history; nothing is deleted.
#   1. dealers: accept 82 new + 22 updates, archive 11 missing (2 left for manual review)
#   2. models: 13 new (hidden), 7 renames, ~67 price updates (list price + promo text), 1 archive, 4 brand sites
#   3. dealers: geocode missing GPS + re-validate
#   4. photos: queue crawl jobs (new + weak models) and run the local worker once
set -euo pipefail
cd "$(dirname "$0")/../.."          # → site/
set -a; source .env.local; set +a
D=../data-refresh
TSX="npx tsx --tsconfig tsconfig.scripts.json"
LOG="$D/run-production-$(date +%Y%m%d-%H%M).log"
exec > >(tee -a "$LOG") 2>&1

echo "== 1/4 Kereskedők (jóváhagyott döntések)"
$TSX scripts/data-refresh-2026-10/decide-dealers.mts

echo "== 2/4 Modellek, árak, márkák"
$TSX scripts/apply-model-updates.mts "$D/changes-all.json" --apply

echo "== 3/4 Kereskedők: hiányzó GPS + validáció"
$TSX scripts/dealer-sync.mts geocode
$TSX scripts/dealer-sync.mts validate

echo "== 4/4 Fotógyűjtés (sorba állítás + helyi worker)"
$TSX scripts/data-refresh-2026-10/enqueue-photos.mts
npm run photo-worker -- --once

echo "== KÉSZ — napló: $LOG"
