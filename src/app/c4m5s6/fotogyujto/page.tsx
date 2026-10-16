export const dynamic = "force-dynamic";

import "./fotogyujto.css";
import { CmsShell } from "@/components/cms/cms-shell";
import { PhotoCollectorPage } from "@/components/cms/photo-collector-page";

export default function FotogyujtoPage() {
  return (
    <CmsShell>
      <div className="cms-toolbar">
        <h1 style={{ margin: 0 }}>📷 Fotógyűjtő</h1>
      </div>
      <p className="lede" style={{ marginBottom: 20 }}>
        Add meg a modell hivatalos magyar oldalát (vagy több oldalát). A helyi gépen futó gyűjtő
        végiggörgeti az oldalt, letölti a nagy felbontású képeket, kiszűri a logókat, ikonokat és
        méretvariánsokat, majd a képek ellenőrzésre várnak. Az élő oldalra csak az kerül, amit
        a review után te importálsz a modellhez.
      </p>
      <PhotoCollectorPage />
    </CmsShell>
  );
}
