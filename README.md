# Kaufland Extra Finder

Find Kaufland stores near your postcode (PLZ) that currently publish an **Extra-Angebote** leaflet —
the store-specific offers that mydealz users call "Kaufland Extra Filialen".

**→ [hannesgao.github.io/Kaufland-Extra-Finder](https://hannesgao.github.io/Kaufland-Extra-Finder/)**
(German UI; data updated once a day, from 03:30 Berlin time)

> **Unofficial project.** Not affiliated with, endorsed by, or connected to Kaufland.
> "Kaufland" is a trademark of its respective owner. Data may be incomplete or outdated —
> always check the official leaflet before shopping.

## How it works

1. A scheduled GitHub Actions job scans every store's page on `filiale.kaufland.de`
   (four times a week, low concurrency).
2. Stores with an Extra leaflet are written to `extra.json` on the `data` branch. Each new Extra
   PDF is downloaded once to read which store(s) it names ("NUR IN …"): Kaufland also shows such a
   leaflet to neighbouring stores it does not apply to.
3. A static frontend (GitHub Pages) loads that JSON and filters by distance from your PLZ —
   entirely in your browser. No tracking, no cookies, no backend. By default it lists only stores
   whose PDF names them.

## Development

### Scraper (`scraper/`)

Requires [uv](https://docs.astral.sh/uv/). Python 3.12 is installed by uv if needed.

```sh
cd scraper
uv sync                                   # create .venv with runtime + dev dependencies
uv run ruff check . && uv run ruff format --check .
uv run mypy                               # strict type check of src/ and tests/
uv run pytest                             # offline; tests never touch the network
uv run kef-scrape --stores DE4453,DE8530  # live check of a few stores, writes ./data/
```

Please don't run full scans locally; they run on a schedule in GitHub Actions.

`kef-scrape` options:

| Option             | Default | Meaning                                                                                                                  |
| ------------------ | ------- | ------------------------------------------------------------------------------------------------------------------------ |
| `--out DIR`        | `data`  | Where `extra.json`, `history.csv`, `snapshots/` (and with `--offers` `cards.json`, `deals.json`, `offers/`) are written. |
| `--previous DIR`   | `--out` | Previous run's output (CI: the `data` branch checkout), used for `history.csv` and the diff.                             |
| `--stores IDS`     | all     | Comma-separated store ids; skips the minimum-store-count check.                                                          |
| `--workers N`      | 4       | Concurrent requests, 1–4.                                                                                                |
| `--delay S`        | 0.25    | Pause before each request.                                                                                               |
| `--summary FILE`   | –       | Append a Markdown report (e.g. `$GITHUB_STEP_SUMMARY`).                                                                  |
| `--skip-pdf-check` | off     | Don't download new Extra PDFs for the PDF check, nor weekly leaflets for multi-buy quantities (see below).               |
| `--offers`         | off     | Also read every store's offer overview and write `cards.json`, `deals.json` and `offers/` (see below).                   |

Exit codes: `0` success, `1` error (store list unavailable, unknown store id, …),
`2` sanity check failed (fewer than 700 stores or more than 5 % failures) — nothing is written.

**What is requested.** The stores come from the site's sitemap (`/.sitemap.xml`, named in its
`robots.txt`), which lists one page per store (`/service/filiale/<name>-<number>.html`; the number
is the store id without `DE`). That page carries the store's name, address, position and special
opening days as well as its leaflets, so a scan is one request per store. Every run reads
`robots.txt` first and requests nothing it disallows; paths are matched as in RFC 9309, including
the `*` and `$` wildcards (`robots.py`).

### `extra.json` format

```jsonc
{
  "schema_version": 1,
  "generated_at": "2026-10-06T06:31:12+02:00", // Europe/Berlin
  "store_count": 788, // stores scanned
  "failed_count": 0,
  "history_since": "2026-10-06", // first day of the Extra history
  "stores": [
    // every store that has had an Extra leaflet since history_since
    {
      "id": "DE4453",
      "name": "Kassel-Wesertor",
      "plz": "34125",
      "city": "Kassel",
      "street": "Franzgraben 40-42",
      "lat": 51.321132,
      "lng": 9.517428,
      "url": "https://filiale.kaufland.de/service/filiale/kassel-wesertor-4453.html", // optional
      "leaflets": [
        // listed leaflets; empty when the store has none at the moment;
        // two entries when the next leaflet is already listed (e.g. on the weekend)
        {
          "valid_from": "2026-10-08",
          "valid_to": "2026-10-14",
          "cluster": "<PDF uuid>",
          "viewer": "https://leaflets.kaufland.com/…",
          "pdf": "https://…pdf",
          "pdf_store": "KARLSRUHE-OSTSTADT, IM DURLACH CENTER", // optional, see below
          "pdf_store_match": false,
        },
      ],
      "past": [
        // optional; earlier Extra leaflets, newest first (links are gone, so dates and PDF check only)
        {
          "valid_from": "2026-10-12",
          "valid_to": "2026-10-17",
          "pdf_store": "KASSEL-WESERTOR, FRANZGRABEN 40-42",
          "pdf_store_match": true,
        },
      ],
      "special_days": [
        // optional; only today and later
        { "date": "2026-10-08", "closed": true },
        { "date": "2026-12-24", "open": "07:00", "close": "13:30" },
      ],
    },
  ],
  "clusters": { "<PDF uuid>": ["DE4453", "…"] }, // stores sharing the identical leaflet
}
```

Expired leaflets are not filtered by the scraper; consumers compare `valid_to` with today's date.

**History.** Kaufland does not publish an Extra leaflet every week (none from 19.10. to 31.10.2026),
so a store stays in `extra.json` when its leaflet is gone: each run reads the previous
`extra.json` and moves leaflets that are no longer listed (or have expired) into the store's
`past` (`with_history()` in `build.py`). A store whose page could not be read keeps its leaflets
that are still valid; a store that is no longer in Kaufland's sitemap (closed) is dropped. The
first run after this was added seeded the history once from `snapshots/` (since 2026-10-06).

### PDF check

Page 1 of every Extra PDF names the store(s) it is valid in ("NUR IN KARLSRUHE-OSTSTADT, IM DURLACH
CENTER"; several stores are separated by "•"). Kaufland also serves such a PDF to neighbouring
stores that the PDF does not name. The scraper downloads every **new** PDF once (5 s apart, ~6 MB
each), reads that block (`pypdf`) and sets `pdf_store` / `pdf_store_match` per leaflet. Results are
cached per PDF in `pdf_checks.json` next to `extra.json`. The PDF host answers 503 when hurried:
failed downloads get a second pass in the same run (after 60 s, 15 s apart); what still fails is
retried on the next run and leaves both fields out, which the web page shows as "PDF-Prüfung
ausstehend". `--skip-pdf-check` disables the downloads (cached results are still used). The footer code in the PDF ("1_D41-H_8530_TS") does not identify the store reliably.

The cache also keeps the text of all pages of each PDF (lower case, without accents and
punctuation), which `deals.json` below compares with the store's offers.

### Offers of the Extra leaflets (`deals.json`)

With `--offers`, the scraper also writes `deals.json` from the section "Extra-Angebote" of each
store's offer overview (see the next section for the page). Stores named by their Extra PDF list
about 35 offers there; every other store only a handful that almost all stores have (bakery).

Only stores named by their Extra PDF count. An offer of such a store is listed if

- its title is printed in the store's PDF (the cached text of all pages, compared without case,
  accents, punctuation and spaces), or
- its title is not found there, but no store outside the named ones has the offer: the PDF may
  word it differently. Such offers are named in the store's `unconfirmed`.

Everything else in that section is left out. Offers that other stores have as well stay listed
when they are printed in the PDF; `other_stores` says how many stores those are.

```jsonc
{
  "schema_version": 1,
  "generated_at": "2026-11-12T07:11:15+01:00",
  "store_count": 785, // offer overviews read
  "extra_store_count": 51, // of them named by an Extra PDF
  "left_out": 196, // offers of named stores that are not listed
  "products": {
    "20683585|2026-11-08": {
      "kl_nr": "20683585",
      "title": "MÜLLER",
      "subtitle": "Müllermilch",
      "price": "0.59", // the price most stores have
      "old_price": "1.49", // Kaufland's comparison price, optional
      "unit": "je 400-ml-Fl.",
      "shown_from": "2026-11-08",
      "shown_to": "2026-11-14",
      "week": "current",
      "sections": ["Molkereiprodukte, Fette"], // other categories that list it
      "other_stores": 37, // stores not named by an Extra PDF that have it too
      "thumbnail": "https://kaufland.media.schwarz/…", // optional, as in cards.json
    },
  },
  "stores": [
    {
      "id": "DE4443",
      "name": "Karlsruhe-Oststadt",
      // plz, city, street, lat, lng, url as in extra.json
      "products": ["20683585|2026-11-08"],
      "prices": { "00010960|2026-11-08": "3.99" }, // only where the store's price differs
      "unconfirmed": ["00012321|2026-11-08"], // listed without their title in the PDF
    },
  ],
}
```

The file is written together with `cards.json` and under the same conditions. In a week without
Extra leaflets it has no products. The report shows the number of offers per group of stores and,
for the most common offers, in how many stores they are and whether the title is in the PDF.

### Trading-card offers (`cards.json`)

With `--offers`, the scraper also reads each store's offer overview
(`/angebote/uebersicht.html`, cookie `x-aem-variant=<store id>`). The page embeds every offer of
the current and the next week, plus announced offers ("Vorwerbung", advertised about a week
before the sale), as JSON; offers differ between stores. Offers whose title or subtitle contains
a keyword from `CARD_KEYWORDS` in `scraper/src/kef_scraper/offers.py` (accents and case ignored;
so far only `pokemon`) **and** says that it is a card product (Sammelkarten, Kartenspiel,
Booster, Trading Card, TCG), and that are not an accessory (album, sleeves, folder, deck box,
playmat, …), are written to `cards.json`; other products with the brand (e.g. a chocolate advent
calendar or an album for cards) are left out. The report lists offers that may be trading cards but
are not listed (card wording or another card brand such as Yu-Gi-Oh! without a keyword, or a
keyword without card wording), so a new brand or unusual wording shows up there.

```jsonc
{
  "schema_version": 1,
  "generated_at": "2026-10-06T06:30:00+02:00",
  "keywords": ["pokemon"],
  "store_count": 784, // offer overviews read (stores without offers included)
  "products": {
    "20973783|2026-10-04": {
      // article number | first day shown
      "kl_nr": "20973783",
      "title": "POKÉMON",
      "subtitle": "Sammelkartenspiel »Top-Trainer-Box«",
      "price": "55.00",
      "unit": "je",
      "shown_from": "2026-10-04",
      "shown_to": "2026-10-09", // advertised on kaufland.de
      "sales_from": "2026-10-12",
      "sales_to": "2026-10-17", // announced offers only: the sale
      "category": "Vorwerbung",
      "week": "current", // where the offer overview lists it
      "thumbnail": "https://kaufland.media.schwarz/…?…", // 150 px wide; thumbnail_2x: 322 px
      "thumbnail_2x": "https://kaufland.media.schwarz/…?…",
    },
  },
  "stores": [
    // only stores with at least one product
    {
      "id": "DE4443",
      "name": "Karlsruhe-Oststadt",
      "plz": "76137",
      "city": "Karlsruhe",
      "street": "…",
      "lat": 49.0,
      "lng": 8.4,
      "url": "https://filiale.kaufland.de/…",
      "products": ["20941886|2026-10-08", "20973783|2026-10-04"],
    },
  ],
}
```

### Every offer of every store (`offers/`)

With `--offers`, a full scan also writes all offers of all stores, about 1200 per store. Most of
them are the same in most stores, so they are stored once:

- `offers/catalog.json`: every offer once, as most stores have it (`products`), and the keys of
  the offers that more than half of the stores have (`common`).
- `offers/index.json`: the stores with address, coordinates and their number of offers.
- `offers/stores/<store id>.json`: how the store differs. Its offers are `common` without its
  `missing` plus its `added`; `overrides` holds the fields in which one of its offers differs from
  the catalog, mostly prices (`null`: the store's offer has no such field).

**Multi-buy offers.** The price of an offer like "12 for 8.00" is the total. Kaufland's offer data
names the quantity in a message (`multi_buy`) that is often missing: for the offers that start on
Thursday until that Thursday, in some weeks for all of them. The weekly leaflet prints it as a
line like "12 x je 1-l-Packg. (1 l = 0.67)", with the offer's `unit` and `base_price`; for an
offer without a base price the line has only the unit ("3 x je Stück") and counts for offers of
a multi-buy category only. With `--offers`, the scraper therefore downloads the weekly leaflet
most stores share (about 20 MB, before Christmas up to 100 MB; one per leaflet week, four PDFs
per run at most) and writes `pack` for every offer it identifies that way or from Kaufland's
message (`multibuy.py`). Kaufland's message wins; a different quantity in the leaflet is
reported. The price per piece is rounded up to the cent, as Kaufland does.

```jsonc
// offers/catalog.json
{
  "schema_version": 1,
  "generated_at": "2026-11-14T07:11:15+01:00",
  "common": ["00424937|2026-11-08"],
  "products": {
    "00424937|2026-11-08": {
      "kl_nr": "00424937",
      "title": "KINDER",
      "subtitle": "Pingui",
      "description": "Schoko-Milch-Dessert, gekühlt", // omitted when equal to the subtitle
      "price": "2.49",
      "old_price": "3.29",
      "unit": "je 8 St. = 240-g-Packg.",
      "base_price": "(1 kg = 10.38)",
      "card_price": "2.22", // with the Kaufland Card
      "card_base_price": "(1 kg = 9.25)",
      "multi_buy": ["3 Stück", "entspr. pro Packg. 1.34"], // Kaufland's message, if there is one
      // multi-buy offers: pieces the price is for, price of one, and who names the quantity
      "pack": { "count": 3, "each": "1.34", "source": "kaufland" }, // or "leaflet"
      // "pack_unknown": true  — in a multi-buy category, but nobody names the quantity
      "sales_from": "2026-11-09", // days the price applies ("Ab Do." offers start on Thursday)
      "sales_to": "2026-11-14",
      "shown_from": "2026-11-08", // days the offer is on the website
      "shown_to": "2026-11-14",
      "thumbnail": "https://kaufland.media.schwarz/is/image/schwarz/…?…", // 150 px
      "thumbnail_2x": "https://kaufland.media.schwarz/is/image/schwarz/…?…", // 322 px
      "department": "Molkereiprodukte, Fette", // first assortment category; promotions have none
      "sections": ["Molkereiprodukte, Fette", "Ab Mo.: Jetzt sparen mit Kaufland Card XTRA"],
    },
  },
}

// offers/stores/DE4453.json
{
  "schema_version": 1,
  "generated_at": "2026-11-14T07:11:15+01:00",
  "id": "DE4453",
  "added": ["00010536|2026-11-15"],
  "missing": [],
  "overrides": { "00424937|2026-11-08": { "old_price": null, "price": "2.79" } },
}
```

A full scan removes the files of stores it no longer has. A scan of a few stores (`--stores`)
only writes those stores' files and leaves the catalog and the index alone. Optional fields are
omitted when Kaufland gives no value.

A store whose page has no offer data (e.g. a closed store) counts as a store without offers. If
more than 5 % of the offer overviews fail or have no offer data, `cards.json`, `deals.json` and `offers/` are not written (the
previous ones stay) while `extra.json` is still updated. An offer means the store advertises it,
not that it is in stock.

### Postcode coordinates (`web/public/plz.json`)

`plz.json` maps every German PLZ to one coordinate: `{"76137":[49.0019,8.4287], …}`, one PLZ per
line, ~87 KB gzipped. It rarely changes and is committed to `main`. To regenerate it:

```sh
uv run scripts/build_plz.py                   # downloads GeoNames DE.zip, writes web/public/plz.json
uv run scripts/build_plz.py --source DE.zip   # or use a local DE.zip / DE.txt
```

GeoNames has one row per PLZ _and place_, so a PLZ covering several villages has several rows; each
PLZ is reduced to the median latitude/longitude of its rows. The script refuses to write the file if
fewer than 8,000 PLZ or more than 1 % invalid rows are found.

Checks for `scripts/` reuse the scraper's dev environment:

```sh
cd scripts
uv run --project ../scraper ruff check . && uv run --project ../scraper ruff format --check .
uv run --project ../scraper mypy
uv run --project ../scraper pytest
```

### Frontend (`web/`)

Vite + TypeScript (no framework), Leaflet for the map. Requires Node 24 (`.nvmrc`).

```sh
cd web
npm ci
npm run dev                                   # http://localhost:5173/Kaufland-Extra-Finder/
KEF_EXTRA_JSON=../scraper/data/extra.json npm run dev   # use a local scraper run instead
npm run lint && npm run typecheck && npm run format:check
npm test                                      # vitest, offline
KEF_EXTRA_JSON=fixtures/extra.json npm run build && npm run preview
```

- `data/extra.json` is served from `fixtures/extra.json` in development (a sample; dates are shifted
  by whole weeks so it always looks current). Production builds **require** `KEF_EXTRA_JSON`, so a
  fixture can never be deployed by accident; the deploy job passes the `data` branch's file.
- On page load the default PLZ 76131 (25 km) is searched, so the map and the store cards show
  right away. Map tiles therefore come from `tile.openstreetmap.org` on every visit of the search
  tab (the _Alle Extra-Filialen_ tab loads no map). No cookies and no external fonts; only the
  shopping list is kept in the browser's local storage.
- Five tabs: _Umkreissuche_ (radius search with map), _Alle Extra-Filialen_ (all stores with a
  current or upcoming Extra leaflet, sortable by PLZ), _Extra-Angebote_ (the offers of the Extra
  leaflets, from `deals.json`), _Pokémon-Angebote_ (stores near the PLZ with Pokémon offers,
  from `cards.json`) and _Einkaufszettel_ (a printable shopping list from one store's offers,
  from `offers/`); on narrow screens the tabs read _Umkreis_, _Filialen_, _Angebote_,
  _Pokémon_, _Zettel_, and below 600px they become a navigation bar fixed to the bottom edge. PLZ and radius are shared by the three search forms. State lives in the URL
  (`?plz=76137&r=50&tab=all&sort=plz-desc`, `tab=deals`, `tab=cards`, `tab=zettel`); geolocation results never
  put coordinates into it.
- _Einkaufszettel_ (`src/offers.ts`, `src/shopping.ts`, `src/shopping-tab.ts`, `ui/shopping.ts`;
  its own chunk, loaded when the tab is first shown): choose a store (nearest to the PLZ, or by
  name), then pick from its offers (search, sale week, category, sort by discount, price or name)
  and add own entries. Each entry has a quantity and a note. The list belongs to one store and is
  kept in `localStorage` (`kef.einkaufszettel.v1`) with a copy of each offer, so it still prints
  when the data has moved on; entries whose offer has ended, is gone or has another price are
  marked. "Zettel exportieren" saves the list as a JSON file (`format: "kef.einkaufszettel"`),
  "Zettel importieren" reads such a file back, in another browser or on a site built from this
  code: it replaces the list or adds what the list lacks, and the file's content is checked like
  stored data. "PDF öffnen" (not on phones) makes an A4 PDF in the browser and opens it in a new tab
  (`export/sheet.ts` on the small PDF writer `export/pdfdoc.ts`; the pictures are fetched as
  JPEGs and embedded as they are): clippings with picture, name, price, comparison price, unit,
  card price and the days the price applies, or compact rows by category. Pages that are
  followed by another one are filled to the bottom. With "Nach Starttag gruppieren" (on by
  default) the offers of every start day stand under a band of their own, one after the other on
  the same page. The list estimates its sum (`src/estimate.ts`): every offer at its lowest price
  (with the Kaufland Card where there is one) times its quantity, deposits included. Offers sold
  by weight ("je kg", "je 100 g") count once their weight in grams is entered; own entries and
  offers that have ended are left out, and the sum says how many entries it lacks. It is shown
  above the list, beside each shopping trip, in the band of each start day of the PDF and under
  the PDF's last entry. `data/offers/` is optional (`fixtures/offers/` in development, `KEF_OFFERS_DIR` for a
  build); without it the list still takes own entries.
- _Extra-Angebote_: `data/deals.json` is loaded after the Extra stores and is optional like
  `cards.json` (`fixtures/deals.json` in development, `KEF_DEALS_JSON` for a build). One card per
  offer: thumbnail, price ("ab …" when stores differ, then every store shows its price),
  Kaufland's comparison price, the discount computed from the two, "bis …"/"ab …", "in N von M
  Extra-Filialen" and "auch in N anderen Filialen" for offers that stores without an Extra
  leaflet have too. Below it the stores, nearest to the PLZ first (five, then "Alle … anzeigen"),
  each with a link to the offer in that store. Controls: sort by discount, number of stores or
  price (`dsort=filialen|preis`), category (`cat=`; a dropdown with an icon and the number of offers
  per category, `ui/select.ts`), "Nur verbreitete Angebote" (on by default:
  offers that at least half of the Extra stores have; `dall=1` shows all), "Nur Filialen im
  Umkreis" (`near=1`) and "Auch nicht im PDF gefundene" (`unconf=1`, offers listed in a store's
  `unconfirmed`). Each card names the offer's first category with its icon. On screens below
  600px the controls under the PLZ row are folded into "Filter und Sortierung", with the number
  of changed settings. The store cards of the two Extra tabs get a button "N Extra-Angebote" for
  stores with offers; it opens this tab with that store only (`store=<store id>`: all of the
  store's offers with its prices; "Alle Filialen" clears it).
- _Pokémon-Angebote_: `data/cards.json` is loaded when the tab is first shown. It is
  optional: in development it is served from `fixtures/cards.json` (dates shifted like
  `extra.json`) or `KEF_CARDS_JSON`; a production build includes it only when `KEF_CARDS_JSON` is
  set, otherwise the tab says that no offers are available yet. Each store card lists its offers
  with a thumbnail (loaded from `kaufland.media.schwarz` without a referrer), price, "ab …" (not on
  sale yet) or "bis …" (on sale) and a link to Kaufland's offer overview for that store
  (`?kloffer-articleID=<article number>&storeName=<store id>`: Kaufland's page switches the
  visitor's selected store to it and adds category and week itself; without `storeName` the
  article may be missing in whatever store the visitor has selected).
  Above the store cards, one toggle per article (price, date, "in N Filialen", distance of the
  nearest store with it) filters the stores by that article (`p=<article number>`). A second view
  "Nach Artikeln" (`view=artikel`) shows one card per article, fewest stores first, with its stores
  sorted by distance (no radius; five at first, "Alle … anzeigen" for the rest).
- Stores without a current Extra leaflet (`past` only) are listed below the others, in both
  _Umkreissuche_ ("Im Umkreis derzeit ohne Extra-Prospekt", grey map markers) and _Alle
  Extra-Filialen_ ("Derzeit ohne Extra-Prospekt"), as compact cards with the last leaflet's dates,
  the number of past leaflets and whether its PDF named the store. With the PDF switch on, only
  past leaflets whose PDF named the store count. When no store has a current leaflet, the status
  says when the last Extra leaflets were.
- _Alle Extra-Filialen_ can export the list as shown (PDF switch, sort order) as HTML, PNG or PDF
  (`src/export/`), generated in the browser without libraries or network: a standalone HTML file
  with inline styles, a canvas-drawn PNG at 2×, and an A4 PDF written by hand (standard fonts
  Helvetica/Helvetica-Bold in WinAnsiEncoding, text measured with their AFM widths, header row
  and page numbers on every page). Columns: PLZ, store, street, validity, and "Im PDF genannt"
  when the PDF switch is off. Stores without a current leaflet follow under a section row, in grey,
  with "zuletzt …" as their validity.
- `package.json` overrides `minimatch` to `^11.0.5` (GHSA-g3hv-75wg-m249): eslint and
  typescript-eslint still ask for `^10`, where the issue is not fixed. Remove the override once
  both accept minimatch 11.
- The footer is one shared partial (`partials/footer.html`) included into every page at build time.
- Both tabs show a collapsed note "Woher stammen die Angaben?" (`partials/source-note.html`):
  data comes from Kaufland's store pages, Kaufland lists one Extra PDF at several neighbouring
  stores, and only the PDF's "NUR IN …" line says where it applies. The card of stores sharing a
  leaflet ("Dieser Extra-Prospekt ist auf kaufland.de auch bei diesen Filialen gelistet") marks
  each one as named or not named in the PDF.
- XSS: all data is rendered through `h()` (`src/dom.ts`), which only creates text nodes and refuses
  `on*` attributes and non-http(s) URLs; ESLint forbids `innerHTML` & co. Leaflet tooltips get DOM
  nodes, not strings. A CSP meta tag (production build) allows only same-origin resources plus OSM
  tiles and images from `kaufland.media.schwarz`.
- `impressum.html` and `datenschutz.html` (German) describe the actual data flows: GitHub Pages
  hosting, OSM tiles, product thumbnails from Kaufland, local-only geolocation, the PLZ in the URL,
  GitHub Sponsors as a plain link.
  Update them when a new external service or request is added.
- External links open in a new tab with `rel="noopener noreferrer"` (except `mailto:`).
- Look and feel follow Material Design 3 (hand-written CSS with M3 colour roles, shape, elevation
  and state layers; no component library). Icons are Material Symbols path data built with
  `createElementNS` (`src/icons.ts`).
- `fixtures/extra.json` is real scraper output for 6 stores; edge cases (two validity periods,
  closure days) are derived from it in the tests.

## CI/CD (`.github/workflows/`)

| Workflow                | Trigger                          | What it does                                                                                                                                                                                            |
| ----------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci.yml`                | pull requests, push to `main`    | Scraper and scripts (ruff, mypy, pytest) and web (lint, typecheck, format, tests, build with the fixture). The job `ci` sums them up and is the required check for `main`.                              |
| `scrape-and-deploy.yml` | schedule, manual, push to `main` | Scrapes all stores, commits the output to the `data` branch and deploys the site to GitHub Pages. On push to `main`, and when run manually with `mode=deploy`, it only redeploys with the current data. |
| `release.yml`           | GitHub Release published, manual | Checks that the release tag matches the versions of web and scraper, then starts a deploy-only run so the footer shows the release date.                                                                |

**Schedule.** Once a day, as soon as possible after 03:30 Berlin time. Since 12.10.2026 Kaufland's
offer week runs Monday to Saturday (before: Thursday to Wednesday), so no Extra leaflet is valid on
Sundays, and new leaflets go online shortly before the week starts. GitHub starts scheduled runs
late (6–7 hours in October and November 2026), so the workflow has cron entries every two hours
from 19:30 to 07:30 UTC; a gate job lets the first run after 03:30 Berlin time scrape and skips
the others once the `data` branch has a scan from today. If a scrape fails, the next entry tries
again; a failed push to `data` is retried twice.
The Saturday, Sunday and Thursday runs also scan the offer overviews (`--offers`, about 330 MB
more and a few minutes): on Saturday the overview already lists the coming week, including the
Thursday–Saturday and weekend offers (seen on 12.12.2026), so next week's shopping can be planned
at the weekend; the Sunday and Thursday runs pick up late changes. Manual runs scan them unless
`-f offers=false`.

**Data.** The scrape job reads the previous `extra.json`, `pdf_checks.json` and `history.csv` from
the `data` branch, so only new PDFs are downloaded. If the sanity check fails (exit code 2), the
job fails, nothing is committed and the site keeps the previous data. The report appears on the
run's summary page. Without `extra.json` on the `data` branch, deploy is skipped with a notice.

Run a scrape and deploy by hand:

```sh
gh workflow run scrape-and-deploy.yml                # scrape and deploy
gh workflow run scrape-and-deploy.yml -f mode=deploy # only rebuild and deploy
gh run watch
```

**60-day limit.** GitHub disables scheduled workflows in public repositories after 60 days without
repository activity and sends an e-mail beforehand. To re-enable: Actions → "Scrape and deploy" →
"Enable workflow", or `gh workflow enable scrape-and-deploy.yml`.

**Supply chain.** Only GitHub-owned actions, pinned to full commit SHAs (the repository requires
SHA pinning). uv is installed with `pip --require-hashes` from `.github/uv/requirements.txt`.
Dependabot updates actions, uv, the scraper's and the web's dependencies weekly. Every job gets
the minimal `permissions`: only the scrape job may push (to `data`), only the deploy job may
deploy to Pages.

## Releasing

Every merge to `main` deploys; a release marks a version worth naming. The footer shows the
version and when it was released (Berlin time): the deploy job looks up the GitHub Release
`v<version>` and passes its publish time to the build (`KEF_RELEASED_AT`). A version without a
release shows its build time instead ("Build: …").

1. Open a pull request that sets the same `version` in `web/package.json` and
   `scraper/pyproject.toml`, and merge it.
2. Publish a GitHub Release with the tag `v<version>` on `main`, named
   "Kaufland Extra Finder <version>", with notes (what changed, known limitations). Create the
   tag on GitHub (web UI or `gh release create v<version> --target main`), not locally.
3. Publishing runs `release.yml`: it fails if the tag does not match both versions, otherwise it
   starts a deploy-only run of `scrape-and-deploy.yml` on `main` (the Pages environment only
   deploys from `main`), and the footer switches to "Released: <date>". It can also be run by
   hand for an existing tag.

## Data & attribution

- Store, leaflet and offer data, product images: © Kaufland, retrieved from public web pages. Not
  covered by this repository's license.
- Postcode coordinates: `web/public/plz.json` is derived from the
  [GeoNames](https://www.geonames.org/) postal code dataset
  ([download](https://download.geonames.org/export/zip/)) by GeoNames, licensed under
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Changes: rows aggregated to one
  coordinate per PLZ (median of all places), rounded to 4 decimals. The derived file is likewise
  available under CC BY 4.0, not under this repository's MIT license.
- Map tiles: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.
- Icons: [Material Symbols](https://github.com/google/material-design-icons) by Google,
  [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).

## Support

The project is private, non-commercial and open source. If it saves you a trip, you can support it
via [GitHub Sponsors](https://github.com/sponsors/hannesgao). Bugs and ideas:
[issues](https://github.com/hannesgao/Kaufland-Extra-Finder/issues).

## License

Code: [MIT](LICENSE)
