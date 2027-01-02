export const revalidate = 300;

import type { Metadata } from "next";
import { JsonLd } from "@/components/json-ld";
import { pageMeta, webPageSchema, ORG_ID } from "@/lib/seo";
import {
  getBrands,
  getCategories,
  getDrives,
  getModels,
  getPriceBands,
} from "@/lib/data";
import { HomeApp } from "@/components/home/home-app";
import { homeAnswer } from "@/lib/answers";

function homeCopy(modelCount: number, brandCount: number) {
  return {
    title: `kinaiauto.com — kínai autók Magyarországon, ${modelCount} modell`,
    description: `Független magyar kínai autó-iránytű: ${modelCount} Magyarországon kapható modell ${brandCount} márkától, kategória, ársáv és hajtás szerint szűrve. Árak, adatok, összehasonlítás, kereskedők.`,
  };
}

export async function generateMetadata(): Promise<Metadata> {
  const models = await getModels();
  const brandCount = new Set(models.map((m) => m.brand_name)).size;
  const { title, description } = homeCopy(models.length, brandCount);
  return pageMeta({ title, description, path: "/" });
}

export default async function HomePage() {
  const [models, brands, categories, drives, bands] = await Promise.all([
    getModels(),
    getBrands(),
    getCategories(),
    getDrives(),
    getPriceBands(),
  ]);

  const copy = homeCopy(models.length, new Set(models.map((m) => m.brand_name)).size);
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Budapest" }).format(new Date());

  return (
    <main>
      {/* The page is served with the live view. Visitors who chose the list last
          time must not see it flash by before the script swaps the views. And for
          those about to get the cookie banner, the view ends above it from the start. */}
      <script
        suppressHydrationWarning
        dangerouslySetInnerHTML={{
          __html:
            'try{var d=document.currentScript.dataset,n=new URLSearchParams(location.search).get("nezet")||localStorage.getItem("kinaiauto:nezet");if(n==="lista")d.nezet=n;if(!localStorage.getItem("cookie_consent"))d.suti=""}catch(e){}',
        }}
      />
      <HomeApp
        answer={homeAnswer(models, new Set(models.map((m) => m.brand_name)).size)}
        models={models}
        brands={brands}
        categories={categories}
        drives={drives}
        bands={bands}
        today={today}
      />

      <JsonLd
        data={webPageSchema({
          path: "/",
          name: copy.title,
          description: copy.description,
          about: { "@id": ORG_ID },
          speakable: true,
        })}
      />
    </main>
  );
}
