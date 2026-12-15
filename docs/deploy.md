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
- `$VPS_DEPLOY_PATH/.env` (kept across deploys) with at least `ANTARES_ALLOWED_ORIGINS=<url>` matching the URL users open.
- The external Docker network `proxy` (see TLS below).

## Model bundles

Copy a bundle directory to the VPS (e.g. `scp -r bundle vps:/opt/antares-models/v1`), then on the VPS:

```sh
make fang-models MODELS=/opt/antares-models/v1
```

This writes `FANG_MODELS_DIR` to `.env`, bind-mounts it at `/var/lib/fang/models` and recreates only the `fang` container, so the other services keep running. Without it, Fang uses the empty `antares-fang-models` volume.

### Training on the VPS

The manual **Train Fang model** workflow (Actions tab) downloads `data/extracted` from `rachzy/shaula`, runs `fang train` in a one-off Fang container that writes into the served models volume, and checks the run is listed. Inputs: model name (empty = timestamp), bundled config name (free text, default `default`, e.g. `recipe-v5`), skip evaluation, and the Shaula ref. Fang lists runs on every request, so no restart is needed. Add the `SHAULA_DATA_TOKEN` secret (a read-only token) if `rachzy/shaula` is private. By hand: `make fang-train RUN_ID=... CONFIG=... SKIP_EVAL=1`.

## TLS and the edge proxy

The prod stack publishes no ports. Its Caddy joins the external Docker network `proxy` with the alias `antares-proxy` and serves plain HTTP; the edge Caddy from [rachzy/vps-proxy](https://github.com/rachzy/vps-proxy) owns ports 80 and 443, gets the Let's Encrypt certificate and forwards `antares.rachzy.com` to `antares-proxy:80`. Create the network once on the VPS (`docker network create proxy`) and deploy vps-proxy before this stack. Set `ANTARES_ALLOWED_ORIGINS=https://antares.rachzy.com` in `.env`. `BIND` and `PROXY_PORT` no longer apply to prod; for a local stack use `make up-dev`.
