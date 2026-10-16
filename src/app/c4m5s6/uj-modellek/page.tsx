export const dynamic = "force-dynamic";

import { CmsShell } from "@/components/cms/cms-shell";
import { ModelDiscoveryPage } from "@/components/cms/model-discovery-page";

export default function UjModellekPage() {
  return (
    <CmsShell>
      <div className="cms-toolbar">
        <h1 style={{ margin: 0 }}>Új modellek keresése</h1>
      </div>
      <p className="lede" style={{ marginBottom: 24 }}>
        A rendszer márkánként összeveti a hivatalos magyar oldal aktuális modellkínálatát
        az adatbázissal, és a választott időablakban friss hírekben, bejelentésekben is keres.
        A találatok a munkatáblába kerülnek: <strong>új modell</strong> (átemeléskor rejtett
        modellként jön létre, a szerkesztőben töltöd fel és kapcsolod láthatóra),
        <strong>megszűnt?</strong> (a hivatalos oldalon már nem szerepel — archiválható, nem
        törlődik), <strong>új márka</strong> (rejtett márkaként vehető fel). Semmi nem kerül ki
        automatikusan a publikus oldalra.
      </p>
      <ModelDiscoveryPage />
    </CmsShell>
  );
}
