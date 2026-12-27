# Antares API

The only public surface of Antares. It resolves stars, answers from caches when it can, queues the ten-minute feature extractions otherwise, streams their progress over WebSockets, and calls the private Shaula (feature extraction), Fang (classifier) and Lesath (Gaia check) gRPC services.

## Running

```sh
npx nx serve api          # go run; npm run dev:api stores the database in .data/api
npx nx test api           # go test -race ./...
npx nx run api:docker-build
npx nx run api:sqlc       # regenerate internal/db after editing internal/store/queries or migrations
npx nx run api:sqlc-check # fail if the committed internal/db is stale
```

The API starts even when Shaula or Fang is unreachable; `/healthz` then reports `ready: false` until both have answered. Lesath is optional: without it analyses work as usual and only `/vet` answers `503`.

Configuration is via `ANTARES_*` environment variables, all listed with their defaults and explanations in [`.env.example`](.env.example). Copy it to `.env` for local development; `npm run dev:api` and `make dev-api` load it.

## Reference

Routes, bodies, limits and errors are specified in [`openapi.yaml`](openapi.yaml) (embedded in the binary). A running API serves it at `/openapi.yaml` and as Swagger UI at `/docs`.

`GET /targets/features` (by `query` or `ra_deg`+`dec_deg`) and archive subscriptions at `GET /subscription/<token>/features` return a star's latest cached features without starting a job. Both return `404` when none exist yet.

## Private light curves

Send one uncompressed Kepler, K2 or TESS file as the raw body of `POST /uploads` with `Content-Type: application/octet-stream`. The limit defaults to 50,000,000 bytes. Do not send a path or filename.

Read one JSON object per line. Step 0 returns a private `upload_token`. Steps 1 through 5 check FITS structure, table, columns, usable coverage and target identity. Stop on an `error` code or an incomplete stream. Only the final `ready` object authorizes extraction. It supplies the target, mission, observation, span in days, usable points and expiry.

Send `{"upload_token":"..."}` alone to `POST /pipeline/extract`. Use the resulting subscription token for progress and results. For uploads, `GET /subscription/<token>/features` returns only that job's rows. Send those rows to `POST /ml/predict` for scoring. The archive cache and `/analyze` remain separate.

Use `POST /uploads/remove` with the same upload body as extraction to cancel validation or revoke the file. The API stores up to 32 files in a private directory beside the database and admits two transfers or validations at once. Files expire one hour after validation or when the API restarts. Queued and running jobs keep their files until completion. Raw files are removed independently of subscription results, which follow `ANTARES_TOKEN_RETENTION`.

## Gaia check

`POST /vet` checks the candidates Fang marked `POTENTIAL` in a saved analysis of a TESS star. Send the star and settings given to `/analyze`; the candidates come from the saved scores, never from the client. Add the `features_hash` of the result you are showing, and the check is refused with `404` once a newer analysis has replaced it. Checks run in their own queue (`ANTARES_MAX_VET_ACTIVE`), take about a minute per star the first time and never hold up an extraction. A warning rejects nothing and changes no score, and `nothing_found` is not evidence for a planet.

Answers are saved per TIC number, candidate inputs, Lesath rules version and Gaia release, so they are asked again when any of these changes. An archive that does not answer fails the job and saves nothing.

This work has made use of data from the European Space Agency (ESA) mission [Gaia](https://www.cosmos.esa.int/gaia), processed by the Gaia Data Processing and Analysis Consortium ([DPAC](https://www.cosmos.esa.int/web/gaia/dpac/consortium)). Funding for the DPAC has been provided by national institutions, in particular the institutions participating in the Gaia Multilateral Agreement. The page shows the same credit below the checks.

## Subscription stream

`POST /pipeline/extract`, `POST /analyze` and `POST /vet` answer `202` with a `token` when a job is queued. Open a WebSocket on `GET /subscription/<token>` (same path as the JSON snapshot, with `Upgrade: websocket`) to follow it.

- Frames are `{"events":[...]}`; progress is batched into one frame per `ANTARES_COALESCE_INTERVAL`. Each event is `{"seq","type","stage","message","fraction","at","payload"}`; `stage`, `message`, `fraction` and `payload` are omitted when empty.
- `type` is `state` (a milestone such as `queued`, `running`, `predicting`), `progress` (`fraction`, normally 0 to 1, is omitted when unknown), `result` (`payload` is the result object from the spec) or `error` (`message` says why). The stream ends with a `result` or an `error`, then a normal close (1000).
- `seq` starts at 1 and increases. Reconnect with `?since=<last seq>` to receive only what you missed. Replay comes from a bounded in-memory buffer (`ANTARES_RING_SIZE`, 500 events), so a reconnect after a long gap may skip progress lines.
- A connection that falls behind (`ANTARES_CONN_BUFFER` frames) is closed with 1013; reconnect with `?since=`. Any other close before the terminal event is also safe to retry the same way.
- The server pings every 20 seconds and closes a connection that does not answer.
- Browsers must connect from an origin in `ANTARES_ALLOWED_ORIGINS` or the API's own host (others get `403`); clients without an `Origin` header are accepted.
- Once a job has finished, a connection receives one frame with its persisted milestones and the terminal event (newer than `since`), then a normal close.
- The token is the credential. It is stored hashed, is valid for `ANTARES_TOKEN_RETENTION`, and is never logged. Store it (for example in `localStorage`) to resume after a refresh.

## Behaviour worth knowing

- `GET /targets/info` takes a name (resolved through Shaula) or a position (matched to the nearest SIMBAD object, no Shaula involved). It queries SIMBAD and the NASA Exoplanet Archive from the server (never from the browser) and caches each star for `ANTARES_CATALOG_TTL`. A service that is down only leaves its fields out; the answer is `503` when both are down. Lookups cover KIC and TIC stars fully; EPIC stars get SIMBAD details only.
- Until a job is `running`, keep a WebSocket open or poll the snapshot: a waiting job with nobody connected or polling for longer than `ANTARES_PROMOTION_GRACE` is dropped.
- Archive features are cached per star, extraction parameters and Shaula version; a new Shaula version supersedes (never deletes) older entries, and TESS entries expire after `ANTARES_TESS_TTL`. Predictions are cached per features and model run. A failed or stalled job writes nothing; features survive a later prediction failure.
- On shutdown, queued jobs stay queued; the next start fails every unfinished job with `interrupted by an API restart; resubmit`. Tokens issued before the restart keep working and report that state.
- A timeout or stall abandons the upstream call from the Go side only; the Python worker keeps running to completion.
