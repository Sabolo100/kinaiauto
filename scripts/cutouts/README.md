# Autókivágások a főoldal Élő nézetéhez

A lebegő körökben háttér nélküli autók vannak. Ezeket ez a mappa készíti a
modellek saját fotóiból, helyben, a Mac beépített képfelismerőjével (macOS Vision).
Külső szolgáltatás nem kell hozzá, az adatbázist csak olvassa.

```bash
npm run cutouts
```

Csak az új modelleket és a lecserélt fotókat dolgozza fel. Mikor kell lefuttatni:
új modell felvétele vagy a fő fotó cseréje után. Amíg nem futott le, az új modell a
saját, kerekre vágott fotójával szerepel, tehát semmi nem törik el.

| Kapcsoló | Mire jó |
| --- | --- |
| `-- --force` | mindent újra elkészít (kb. egy perc) |
| `-- --only nio/EL_8` | csak ezt az egyet (`márka-slug/modell-slug`) |

## Ha egy kivágás nem szép

A `picks.json` fájlban modellenként megadható:

- `photo`: másik fotó útvonala, ha a fő fotón nem látszik jól az autó,
- `face`: merre néz az autó, `-1` balra, `1` jobbra (erre hajt ki, amikor kiesik),
- `turn`: hány fokkal kell az óramutató irányába fordítani, ha ferde a fotó.

## Mi hova kerül

- `public/cutouts/`: a képek négy méretben, a fájlnévben tartalom-ujjlenyomattal,
- `src/data/car-cutouts.json`: a jegyzék, ebből dolgozik az oldal,
- `src/data/panel-images.json`: a márkalogók és a típus-rajzok kicsi változatai (ha a
  CMS-ben logót cserélsz, a szkript lefutásáig az eredeti kép látszik),
- `sources.json`: melyik kivágás melyik fotóból készült.

Futtatás után nézd meg a képeket, mielőtt élesbe mennek.
