export const dynamic = "force-dynamic";

import { CmsShell } from "@/components/cms/cms-shell";
import { DealerSyncPage } from "@/components/cms/dealer-sync/dealer-sync-page";
import "./dealer-sync.css";

export default function KereskedoFrissitesPage() {
  return (
    <CmsShell>
      <div className="cms-toolbar">
        <h1 style={{ margin: 0 }}>Kereskedő-frissítés</h1>
      </div>
      <p className="lede" style={{ marginBottom: 8 }}>
        A márkák hivatalos magyar kereskedőkeresőiből összeveti a kereskedőlistát az adatbázissal. Az eltérések
        (új, módosult, eltűnt kereskedők) a <strong>Felülvizsgálat</strong> fülre kerülnek — az éles adatbázis csak
        a te jóváhagyásod után változik. Semmi nem törlődik: a megszűnt kereskedők archiválódnak.
      </p>
      <DealerSyncPage />
    </CmsShell>
  );
}
