# FITS upload tests

Run these commands from the repository root after `npm run setup`.

```sh
npx playwright install chromium
npm run test:e2e
```

With Google Chrome already installed, use `PLAYWRIGHT_CHANNEL=chrome npm run test:e2e` to skip the Chromium download.

Playwright starts the web app, API and Shaula on loopback ports 52444, 52442 and 52441. It uses a separate database in `tmp/`. The tests block external browser traffic and return a 404 for optional catalog details. Validation and extraction use the actual services. The suite stops before Fang scoring.

## Try the fixtures manually

Choose **Upload** on Home or Select. Pick a file from [fixtures](fixtures) or drag it onto the card.

| File                                                | Expected result                                    |
| --------------------------------------------------- | -------------------------------------------------- |
| [kepler_llc.fits](fixtures/kepler_llc.fits)         | KIC 12345678, quarter 6                            |
| [tess_lc.fits](fixtures/tess_lc.fits)               | TIC 87654321, sector 12                            |
| [pixels.fits](fixtures/pixels.fits)                 | Rejected at check 2 as a target pixel file         |
| [missing-star.fits](fixtures/missing-star.fits)     | Rejected at check 5 for missing star identity      |
| [varastro-night.fits](fixtures/varastro-night.fits) | Rejected at check 4 for insufficient time coverage |

All identifiers, positions and observations are synthetic. The two valid curves each contain 1,440 samples with a one-percent dip every three days. Regenerate the files with `uv run --project apps/shaula --locked python e2e/fixtures/generate.py`.

The VarAstro-style example models a four-hour ground-based run with 76 points. It reproduces the coverage failure seen when testing [Manfred Raetz’s TOI-3802 observation](https://var.astro.cz/en/Observations/134109) and [Yves Jongen’s HATS-52 b observation](https://var.astro.cz/en/Observations/134155) from the [VarAstro portal](https://var.astro.cz/en/Home/DataUsage) (Hykel J., Brát L., Dub M., Přibík V.). The fixture contains no measurements from either observer. A TIC identifier can identify the star but does not establish that TESS observed it.
