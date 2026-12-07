# Open Collections

An umbrella of fast, image-first browsers for open visual archives, sharing one interface (dense
masonry grid, viewer, boards, multi-select, batch downloads, contact sheets, similarity, halftone
editor):

- **Museums** (`/`) — 671k open-access objects and 3D models from 9 institutions, searched against
  our own SQLite/FTS5 index. Search “chair”, get a screen full of chairs from The Met, the
  Rijksmuseum, the Smithsonian, the National Gallery of Art, Cleveland, Chicago and NASA.
- **Patents** (`/patents`) — live image-first Google Patents browsing (the successor to the
  Patent Images Chrome extension): every result is a drawing sheet, with per-figure PNG and full
  PDF downloads.

**Live:** https://open-collections.com

## How it works

The museum APIs are *not* queried at search time. Instead, an ingestion pipeline pulls each
institution's open data (bulk dumps, OAI-PMH, public S3 buckets, or paged APIs), normalizes every
record into one common shape, and writes a single SQLite file with an FTS5 full-text index. That
file (`data/index.sqlite`, ~150–250 MB) is bundled into the Vercel serverless functions, so a search
is one local SQLite query — typically 10–100 ms — and a flaky museum API can never break search.
Images and downloads are served from the museums' own servers (proxied by `/api/download` so the
browser gets a real file with the right type and name).

```
scripts/ingest/sources/*.mjs   one adapter per institution  →  data/staging/<source>.sqlite
scripts/ingest/build-index.mjs merges + compacts + FTS5      →  data/index.sqlite
scripts/upload-index.mjs       publishes the index as a GitHub release asset (INDEX_URL)
scripts/fetch-index.mjs        convenience: download INDEX_URL locally instead of ingesting
api/*.ts                       Vercel Node functions (search, item, status, download, image)
src/                           Vite + React front end (no framework beyond React)
shared/                        types + per-source URL templates shared by API, app and scripts
```

See [docs/architecture.md](docs/architecture.md), [docs/sources.md](docs/sources.md) and
[docs/refresh.md](docs/refresh.md).

## Sources

| Key | Institution | Mechanism | Rights in index |
| --- | --- | --- | --- |
| `met` | The Metropolitan Museum of Art | Open Access CSV (GitHub) + object API for image URLs, plus Wikidata→Wikimedia Commons images for objects the crawl hasn't reached (`metwiki` adapter) | CC0 |
| `aic` | Art Institute of Chicago | Public API listing (`/artworks`, 1 req/s) | CC0 (public-domain works only) |
| `cma` | Cleveland Museum of Art | Open Access API, paged | CC0 |
| `nga` | National Gallery of Art | Open data CSVs (GitHub) + IIIF | CC0 (open-access images only) |
| `rijks` | Rijksmuseum | OAI-PMH (`oai_dc`) from data.rijksmuseum.nl + IIIF | Public Domain Mark / CC0 only |
| `harvard` | Harvard Art Museums | Official API (`HARVARD_API_KEY`, 2.5k req/day) | Not open license — labeled “verify rights”, hidden by the default PD filter |
| `smk` | SMK — National Gallery of Denmark | Open API, paged | Public domain / CC0 |
| `europeana` | Europeana (EU aggregator) | Search API (`EUROPEANA_API_KEY`), curated themes: art, photography, archaeology, industrial, fashion, music, manuscripts | PD / CC0 / CC BY / CC BY-SA per record |
| `flickr` | Flickr Commons + Internet Archive Book Images | Flickr API (`FLICKR_API_KEY`), per-account pagination | No known restrictions / CC0 |
| `wellcome` | Wellcome Collection | Official catalogue snapshot (works.json.gz) + IIIF | PDM / CC0 / CC BY (per work) |
| `nih3d` | NIH 3D | Per-entry JSON API scan | Public domain / CC0 / CC BY (per model) |
| `si` | Smithsonian (Cooper Hewitt, NMAH, SAAM, NPG, NASM, Freer, Hirshhorn, NMAAHC, NMAI, NMNH Anthropology, Postal Museum, Smithsonian 3D) | Open Access bulk metadata (public S3) + IDS images + Voyager 3D packages | CC0 |
| `nasa3d` | NASA 3D Resources | science.nasa.gov WordPress REST | Public domain (NASA) |

No API keys are required for any source. The only optional key is `PHOTOROOM_API_KEY` or `FAL_KEY`
for the editor's “Precise cutout” (the standard cutout runs on-device and needs no key). Records whose rights cannot be confirmed are labeled
“Rights unclear — check source”, and the “Public domain / open access only” filter (on by default)
excludes them. Every item links to its original institutional record.

## Development

```bash
npm install
npm run ingest -- cma nga nasa3d      # small, fast sources to start with (minutes)
npm run index:build                   # → data/index.sqlite
node scripts/dev-api.mjs              # API on :3999 (uses Node's built-in node:sqlite, needs Node ≥ 22.13)
npm run dev                           # Vite on :5180, proxies /api → :3999
```

`npm run ingest -- all` runs every adapter; the Met (per-object API calls) and Rijksmuseum (OAI)
harvests are long-running and resumable — see docs/refresh.md.

## Deployment

The project is a plain Vite site plus `api/*.ts` Vercel functions. The index is *not* bundled
(it outgrew Vercel's 250 MB function limit): `api/_lib/db.ts` streams `INDEX_URL` into `/tmp` on the
first request of each instance.

Environment variables:

| Name | Where | Purpose |
| --- | --- | --- |
| `INDEX_URL` | Vercel (all envs) | URL of the built `index.sqlite` — a GitHub release asset (from `npm run index:upload`); downloaded into `/tmp` on cold start |
| `PHOTOROOM_API_KEY` or `FAL_KEY` | Vercel (production) | Optional; enables “Precise cutout” in the editor. Photoroom Remove Background API (monthly plan) or Bria RMBG 2.0 on fal.ai (pay per image). Replaces `REMOVE_BG_KEY`: remove.bg's API closed on 1 December 2026. `CUTOUT_PROVIDER=photoroom\|fal` picks one if both are set; `REMOVEBG_DAILY_CAP` sets the per-IP daily cap (default 20) |
| `ADMIN_USERS` | Vercel (production) | Optional; comma-separated usernames allowed to open the accounts page at `#/admin` (signup dates, optional emails, last synced save). Unset means nobody can |
| `SERPAPI_KEY` | Vercel (production + preview) | Patent search via SerpAPI's `google_patents` engine (also read as `SERPAPI_API_KEY` / `SERP_API_KEY`); without it, or when it fails, searches go straight to Google Patents, which throttles Vercel's IPs quickly |
| `BLOB_READ_WRITE_TOKEN` | auto (connected store) | Used only to persist precise-cutout quota counters |

Refreshing data = run the ingest scripts locally, `npm run index:build`, `npm run index:upload`,
then redeploy (push to `main` or `vercel deploy --prod`).

## Adding more collections

Adding a museum = one adapter file in `scripts/ingest/sources/` returning the shared record shape,
plus (optionally) a URL template in `shared/urls.ts` and a line in `api/_lib/sources.ts`. Evaluated
keyed candidates, ready to build once a (free) key exists as an env var:

| Source | Key signup | Env var | What it adds |
| --- | --- | --- | --- |
| DPLA | https://pro.dp.la/developers/policies#get-a-key (automated email) | `DPLA_API_KEY` | Tens of millions of US library/museum/archive records (the US Europeana) |
| NYPL Digital Collections | https://api.repo.nypl.org/ (instant signup) | `NYPL_API_TOKEN` | ~900k PD images: menus, maps, prints, ephemera |
| Biodiversity Heritage Library | https://www.biodiversitylibrary.org/getapikey.aspx (instant) | `BHL_API_KEY` | Historical botanical/zoological plates |
| Trove (National Library of Australia) | https://trove.nla.gov.au/about/create-something/using-api | `TROVE_API_KEY` | Australian pictures/newspapers |
| Digitalt Museum (Nordics) | https://dimu.org (key by email) | `DIMU_API_KEY` | Large Nordic CC0 collections |
| Paris Musées | https://www.parismusees.paris.fr/en/open-content (form) | `PARIS_MUSEES_TOKEN` | ~400k CC0 images (Carnavalet, Petit Palais…) |
| Finnish National Gallery | https://www.kansallisgalleria.fi/en/api-sale (email) | `FNG_API_KEY` | ~40k CC0 works |

No-key candidates still open: Library of Congress (needs a slow 20 req/min harvester), Getty
(Linked Art/IIIF), Yale LUX, Wikimedia Commons curated categories.

## Known limitations

- **The Met is partially indexed** (~73k of ~248k public-domain objects: a slow resumable API crawl —
  the Met's Imperva WAF rate-bans crawlers — plus ~33k objects whose images come via Wikidata/Wikimedia
  Commons). Re-running `npm run ingest -- met` keeps filling it in.
- **AIC's image host blocks Vercel's IPs**, so `/api/download` answers 302 for AIC files and the
  browser fetches the original directly (AIC allows CORS); the UI handles this transparently.
- Rijksmuseum, Smithsonian and AIC are capped (70k / 100k / all PD) to keep the index under Vercel's
  250 MB function limit; the Rijksmuseum sample is a random public-domain subset of ~600k eligible works.
- Rijksmuseum metadata is Dutch; common terms are translated for search but titles stay Dutch.
- “Similar” compares only the results already loaded (client-side image signatures), not the whole index.

## Accounts

Optional accounts sync boards, edits and canvases across browsers and devices. Sessions are
180-day HMAC-signed cookies (`SESSION_SECRET` env); passwords are salted scrypt hashes; user data
is stored in the project's Vercel Blob store as immutable per-save snapshots
(`userdata/{user}/{timestamp}.json` — overwriting a single blob is unsafe because Blob overwrites
can take ~60 s to propagate). Signed-out use keeps everything in localStorage; signing in
union-merges local and cloud.

**Email is optional and the user's choice.** A username + password account works exactly the same
without one, but has no password recovery. Adding an email (at signup or later, in the Account
panel) enables a six-digit reset code and marks the account for early access to experimental
tools. Reset codes are HMAC-hashed, expire in 15 minutes, allow 5 tries, and `forgot` always
answers identically so it never reveals which accounts exist. Sending needs `RESEND_API_KEY`
(and optionally `AUTH_EMAIL_FROM`, a verified sender); without it the endpoint returns a clean
501 and the UI says reset-by-email isn't set up yet.

## Boards, selection, downloads

Boards are stored in the browser (localStorage) behind a small `BoardStore` interface
(`src/lib/boards.ts`) so a synced backend can be added without touching the UI. Multi-select
supports click, shift-range, drag marquee, and “select all loaded”; selections can be downloaded as a
ZIP (assembled in the browser from `/api/download` streams), saved to a board, or printed as a
contact sheet. “Similar” ranks the already-loaded results by a small perceptual image signature
computed client-side.

## Patents tool

`/api/patents` proxies the same `/xhr/query` JSON endpoint patents.google.com uses internally (no
key) and normalizes results into the shared `Item` shape, so the whole UI works unchanged — boards
can mix museum objects and patents. Filters: date field (priority/filing/publication) + year range,
inventor, assignee, country, utility vs design, granted vs application, sort; Google Patents
operators (`inventor:`, `assignee:`, `cpc:`, `before:`/`after:`…) can also be typed straight into
the search box. Images come from the public `patentimages.storage.googleapis.com` CDN; because
patent items aren't in our index, `/api/download` and `/api/image` accept an allowlisted raw
`?url=` (that CDN only). Responses are edge-cached for an hour; if Google briefly rate-limits, the
UI shows a friendly retry message. US patent documents are treated as public record; other
jurisdictions are labeled “check jurisdiction”.

## Editor (Edit button on any image)

Every image item has an **Edit** action in the viewer: **background removal**
(on-device, or a hosted “Precise cutout” with `PHOTOROOM_API_KEY` / `FAL_KEY`), a **texture rack** — halftone (with vector SVG export), dither,
riso grain, riso 2-color (misregistered two-ink separation), stipple, glyphs, ASCII (with .txt
export), crosshatch, duotone/cyanotype, CMYK halftone (with 4× vector SVG plate export at classic
screen angles), pixelate, gradient (photo→mesh gradient), paper grain — all classic
print techniques implemented scale-aware in `src/lib/textures.ts` (client-side, transparency-aware,
identical at preview and print resolution), **Riso v3** (`src/lib/riso3.ts`: the picture is
separated into up to four spot inks by a least-squares fit cached in a LUT, screened with a
blue-noise stencil grain, printed lightest ink first with translucent multiply, slow density drift
and feed streaks, and per-pass misregistration with a touch of rotation; the older riso effects are
unchanged), **Letterpress** (`src/lib/letterpress.ts`: the printed area is pressed into the sheet
with lit and shadowed walls from the light angle, ink squash gives a dense rim and a faint halo
while large solids go starved and salty, coverage runs from dry to heavy), and four
**photographic processes** (`src/lib/altphoto.ts`, each built from how the real object forms:
Salt print — the calotype's soft paper negative on salted
paper, purplish-brown, fibre in the image, brushed borders; Cyanotype — Prussian blue with brushed
coating, bronzing when overexposed, tea toning; Lith print — infectious development, gritty shadows, creamy
split-toned highlights; Gum bichromate — thin watercolour pigment layers on rough paper, tri-colour
with misregistration), and three more **print processes** (`src/lib/printfx.ts`: Screenprint —
flat opaque spot inks printed lightest first, mesh weave, squeegee pull, dot gain, misregistration;
Linocut — solid block, cut-away paper, mid-tones as hand-gouged parallel cuts that widen with tone,
with wobble and chatter; Engraving — banknote-style lines that swell with darkness and bend around
the forms, crossed in the darks), and **Vectorize** (the engine and settings last used on the
vectorizer page, below — works on the original or on the background-removed cutout). The full-resolution image is loaded
through the same-origin proxy, optionally sent through the hosted cutout service (server-side, `/api/removebg`,
needs `PHOTOROOM_API_KEY` or `FAL_KEY`), then screened client-side (rotated dot/line/square grid, adjustable cell,
angle, gain, ink/paper colours, transparency-aware). The preview runs at ≤1800px; exports re-render
the identical screen from the full-res source as a **PNG up to ~8000px** (size picker: source / 1.5× / 2×,
64 MP ceiling) or as a **vector SVG** (each dot a real shape — resolution-independent, ready for
screenprint separations in Illustrator/Inkscape). TIFF-only originals fall back to the largest JPEG rendition.

**Studio (`#/studio`)** is the front door for your own images: two upload tiles (choose, drag or
paste) open the editor or the vectorizer, with Boards and Sign in on the same page. Both tools
save to the same boards as the rest of the site — in this browser (IndexedDB) until you sign in,
then on the account via `/api/upload-edit` (PNG/JPEG/WebP, and SVG for vectors). The older
`#/editor` and `#/vectorize` links land inside it. **`#/studio/editor`** opens the whole editor on
an uploaded file (Save to Edits works for uploads too), and **`#/studio/vectorize`** is just the
image→SVG step, built for plotter, CNC and embroidery output first (work in progress). Crop or
erase first (the editor's own tools), pick an engine, and tune it while the vector redraws
(`src/lib/vector/`; settings are remembered and shared with the editor's Vectorize button):

- **Centerline** — our own skeleton tracer (`centerline.ts`): ink mask → distance transform (line
  width) → Zhang–Suen thinning with staircase cleanup → skeleton graph → spur pruning → strokes
  carried straight through junctions → RDP simplify → optional Catmull–Rom smoothing → ordered to
  cut pen-up travel. Outputs single open strokes, each with its traced width as `data-width`.
- **Outline** — Potrace (`esm-potrace-wasm`, GPL-2.0) in `/api/vectorize`, kept server-side so no
  GPL code ships in the page. The browser sends the prepared mask, 1 bit per pixel.
- **Color** — VTracer 1.0 (`vtracer/`, MIT; the npm package's wasm with a browser loader), with
  non-overlapping "cut out" regions, colour count, despeckle, simplify and corner angle.

Centerline and Outline share the ink prep (`bitmap.ts`: auto/fixed/adaptive threshold, soften,
bridge gaps, despeckle). Centerline and Color run in a Web Worker (`worker.ts`). Every result gets
a clean root with a viewBox, an optional physical width in mm, and optionally outlines instead of
fills (`svgout.ts`).
