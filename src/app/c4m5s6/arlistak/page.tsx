export const dynamic = "force-dynamic";

import { CmsShell } from "@/components/cms/cms-shell";
import { PriceListsPage } from "@/components/cms/price-lists-page";
import "./arlistak.css";

export default function ArlistakPage() {
  return (
    <CmsShell>
      <div className="cms-toolbar">
        <h1 style={{ margin: 0 }}>Árlisták</h1>
      </div>
      <p className="lede" style={{ marginBottom: 20 }}>
        A rendszer megkeresi a márkák hivatalos magyar árlistáit (PDF vagy árakat tartalmazó oldal), letölti és
        archiválja őket, az AI kinyeri a verziók listaárait és akciós árait, majd modellenként javaslatot tesz az
        ár-sávra (min–max) és az akciószövegre. Semmi nem változik automatikusan: a javaslatokat az árlista
        oldalán hagyod jóvá, a régi árak az árelőzményben megmaradnak. Változatlan fájlt nem dolgoz fel újra.
      </p>
      <PriceListsPage />
    </CmsShell>
  );
}
