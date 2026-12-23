# Deploying to a VPS

Publishing a GitHub Release runs `.github/workflows/deploy.yml` for the release tag (it can also be run by hand from the Actions tab on any branch): it rsyncs the repository to the VPS over SSH and runs `make build-up ENV=prod` there.

## Releasing

1. Open a PR from `dev` to `main` and merge it once reviewed.
2. On GitHub, go to Releases > Draft a new release, create a new `vX.Y.Z` tag on `main`, click **Generate release notes** and publish.

Publishing the release deploys that tag. Use Actions > Deploy > Run workflow to redeploy a branch without releasing.

## GitHub secrets

Add these under Settings > Secrets and variables > Actions.

| Secret            | Required | Value                                                                                           |
| ----------------- | -------- | ----------------------------------------------------------------------------------------------- |
| `VPS_HOST`        | yes      | VPS hostname or IP                                                                              |
| `VPS_USER`        | yes      | SSH user, which must be in the `docker` group                                                   |
| `VPS_SSH_KEY`     | yes      | Private key (full PEM/OpenSSH text) whose public half is in the user's `~/.ssh/authorized_keys` |
| `VPS_KNOWN_HOSTS` | yes      | Output of `ssh-keyscan -p <port> <host>`                                                        |
| `VPS_DEPLOY_PATH` | yes      | Absolute checkout path on the VPS, e.g. `/opt/antares`                                          |
| `VPS_PORT`        | no       | SSH port, defaults to `22`                                                                      |

## VPS prerequisites

- Docker with the compose plugin, `make` and `rsync` installed.
- `$VPS_DEPLOY_PATH/.env` (kept across deploys) with `ANTARES_ALLOWED_ORIGINS=<url>` matching the URL users open.
- The external Docker network `proxy` (see [TLS](#tls)).

## Model bundles

Copy a bundle directory to the VPS (e.g. `scp -r bundle vps:/opt/antares-models/v1`), then on the VPS:

```sh
make fang-models MODELS=/opt/antares-models/v1
```

This writes `FANG_MODELS_DIR` to `.env`, bind-mounts it at `/var/lib/fang/models` and recreates only the `fang` container, so the other services keep running. Without it, Fang uses the empty `antares-fang-models` volume.

### Training on the VPS

The manual **Train Fang model** workflow (Actions tab) downloads `data/store` (Parquet) from `rachzy/shaula`, unpacks it into the per-star CSVs with `shaula-data unpack` (the VPS needs `uv`), runs `fang train` in a one-off Fang container that writes into the served models volume, and checks the run is listed. Inputs: model name (empty = timestamp), bundled config name (free text, default `default`, e.g. `recipe-v5`), skip evaluation, the Shaula ref, and `fang_schema_ref` (default `main`). Fang lists runs on every request, so no restart is needed. Add the `SHAULA_DATA_TOKEN` secret (a read-only token) if `rachzy/shaula` is private. By hand: `make fang-train RUN_ID=... CONFIG=... SKIP_EVAL=1 FANG_SCHEMA_REF=main`.

The workflow resolves the Fang schema ref to a commit in the run summary. Use that SHA to repeat the schema selection. The VPS mounts the YAML and Shaula's `data/targets/holdout_stars.csv` read-only, separately from the CSVs. Choose a Shaula revision containing both the store and manifest. Holdout exclusions apply to all training recipes.

Deploy the updated Fang image before running this workflow. Metadata-only schema revisions can coexist. Changes to ordered features, labels, required fields or mission rules require a compatible runtime. The schema ref selects YAML only and does not install new Fang code.

## TLS and the edge proxy

TLS is handled by the shared edge proxy in [`rachzy/vps-proxy`](https://github.com/rachzy/vps-proxy), which owns ports 80 and 443 on the VPS and forwards `antares.rachzy.com` to this stack's proxy over the external Docker network `proxy`. Create the network once on the VPS, before the first deploy:

```sh
docker network create proxy
```

The proxy in this stack serves plain HTTP on port 80 inside that network and publishes no host ports. Set `ANTARES_ALLOWED_ORIGINS=https://antares.rachzy.com` in `.env`.
