# Lane replay scripts

Plain Node test commands for local workers. No AI in the loop. Packaging only: these scripts never bind a live executor, never install services, and never touch LIVE.

Each script clones or fetches its pinned commit into a **caller-supplied disposable directory**, runs the existing suite, prints one JSON line `{lane, commit, node, passed, failed, new_failures[], status}`, and exits `0` if `status` is `OK` and there are no new failures relative to `baselines/<lane>.json`, or `1` otherwise. A run with 0 tests, or with no parseable test count, is `status: UNRUN` and exits `1` (it is not green). `tools/replay/self-test-unrun.sh` covers that case.

## Disk rule (required)

`--dir PATH` is mandatory. There is no implicit `/tmp` or home default.

After `--dir` is accepted, the scripts export `TMPDIR`, `npm_config_cache`, `XDG_CACHE_HOME`, `PLAYWRIGHT_BROWSERS_PATH`, and `PIP_CACHE_DIR` to subfolders of that directory, before any clone, install, or test. The path must **not** be on the OS root filesystem unless you pass `--allow-root`. That flag is for the Grok box `/workspace` volume only if it were ever on `/` (it is not: `/workspace` is a separate disk). Do not use `--allow-root` on Aries or Loki.

Recommended platter paths:

- **Box:** `/workspace/replay-work/<lane>` (separate from `/`)
- **Loki:** `/home/chrishallberg/drives/big2/xiio-work/<lane>` — never `.../drives/big2/00_web/`
- **Loki (also allowed):** the fresh-install tree `/home/chrishallberg/drives/big1/Xibalba-Projects/xi-io_framework_dec_05_2026/` (a `--dir` under this folder is allowed)
- **Aries:** `/media/chrishallberg/Storage 22/xiio-work/<lane>` (Storage 22 only). **Storage 1 is reserved for case custody** and must not be used for software or replay work. The scripts refuse `/media/chrishallberg/Storage 11` and any path under `xiio-bins-custod`. Never write clones to the Aries root filesystem (`/` was 100% full, ~6.8G free).

## Node versions

- Loki (read-only inventory 2026-12-05): **v22.22.0** (nvm) and bun 1.4.5
- Switchboard `engines.node`: `>=22.13.0` (Loki satisfies this)
- Connector qualification on Aries used **v24.11.1**; cold-start receipt recorded **v24.22.3**
- Box proof of these scripts: recorded in this README after the run (see “Box proof”)

Workers should use a Node that matches the host: 22.22.x on Loki, 24.x on Aries if that is what is installed.

## Commands (local workers)

```sh
# From a checkout of this branch:
scripts='tools/replay'

# DataForge (10 tests)
$scripts/dataforge.sh --dir /workspace/replay-work/dataforge

# Switchboard executor (18 tests + 22 dispatcher checks; applies vendored cold-start patch)
$scripts/switchboard-executor.sh --dir /workspace/replay-work/switchboard-executor

# ChatGPT connector + Ward admission (needs network clones of Switchboard and Ward)
$scripts/connector.sh --dir /workspace/replay-work/connector

# Identity / web login (29 tests). Optional: point at the installed alpha.3-iba38
# oath/ward payload instead of the fallback clones:
#   XIIO_OATH_ROOT=... XIIO_WARD_ROOT=... $scripts/identity-login.sh --dir ...
$scripts/identity-login.sh --dir /workspace/replay-work/identity-login
```

On Loki, replace `--dir` with a path under `/home/chrishallberg/drives/big2/xiio-work/` or under `/home/chrishallberg/drives/big1/Xibalba-Projects/xi-io_framework_dec_05_2026/`. On Aries, use `/media/chrishallberg/Storage 22/xiio-work/<lane>` (never Storage 1, Storage 11, or xiio-bins-custod).

The JSON line is on stdout; progress and git/npm noise is on stderr. A worker should treat exit `0` plus `"status":"OK"` and `"new_failures":[]` as green, and escalate on exit `1` (including `UNRUN`).

## Lanes and pins

| Lane | Repo / pin | Existing commands | Expected (qualification) |
|---|---|---|---|
| identity-login | xi-io.net `996a7af66d4c01221ebeb3052b31d1949591aa26` | `node --experimental-strip-types --experimental-sqlite --no-warnings --test scripts/test-identity-web-sign-in.mjs scripts/test-identity-server-e2e.mjs scripts/test-identity-account-entry.mjs` with `XIIO_OATH_ROOT` + `XIIO_WARD_ROOT` | 10 + 16 + 3 |
| connector | Switchboard `15c7afc27641fb17cb1b1194c4c197e00d2d92a2` + sibling `ward-src` at `260022ec50f223f26e96aea6a44e9caada89a662` | `node --experimental-strip-types --experimental-sqlite --no-warnings --test` on the six Switchboard files and the three Ward admission files; `EVIDENCE_DIR`, `CUSTODY`, `OTHERVOL` mkdir’d in `--dir` | 6+4+5+5+17+5 and Ward 40 |
| switchboard-executor | Switchboard `7bb6feaa5bb2d2eee90024ef49f20c213dc49f79` + `patches/switchboard-coldstart.patch` | `node --test tests/ward-deployment-pre-effect.test.mjs` and `node scripts/check-ward-deployment-dispatch.mjs` | 18 + 22 |
| dataforge | xi-io-sdk `8b245c14e8732ac9e55c314e93402cd3447850a9` | `node --test packages/dataforge-schemas/test/dataforge-ingest.test.mjs` | 10 |

No new tests are added. Known pre-existing failures (none at packaging time) live in `baselines/*.json` as `known_failures` titles copied from TAP `not ok` lines. New names cause exit 1.

## Box proof (2026-12-05, America/Regina)

Host: Grok box, Node **v24.22.1**. Disposable dirs under `/workspace/replay-work/` (`/dev/vdb`, not the root filesystem). `--allow-root` was not used. Root-filesystem `--dir /tmp/...` refused as designed. Paths under `00_web`, `/media/chrishallberg/Storage 11`, and `xiio-bins-custod` are refused as designed.

| Lane | Box result | Notes |
|---|---|---|
| dataforge | **green** `{"lane":"dataforge","commit":"8b245c14e8732ac9e55c314e93402cd3447850a9","node":"v24.22.1","passed":10,"failed":0,"new_failures":[]}` exit 0 | Network clone of the public xi-io-sdk pin; existing 10-test command only. |
| switchboard-executor | **not run on box** | Script is packaged. The box can `git ls-remote` xi-io-sdk without auth, but xi-io-Switchboard, xi-io.net and xi-io-ward are private and `git fetch` prompts for credentials (`gh` is not logged in on the box). No credential was taken from Aries or Loki. |
| connector | **not run on box** | Same private-clone limit. Not Aries-keyring-only: these tests use D1 shims, disposable keys and mkdir’d `EVIDENCE_DIR`/`CUSTODY`/`OTHERVOL`. |
| identity-login | **not run on box** | Same private-clone limit (xi-io.net + oath/ward). **Not inherently Aries-only:** the e2e suite uses a mock Secret Service and software passkeys and does not open the real keyring. Qualification used the installed alpha.3-iba38 oath/ward payload read-only; set `XIIO_OATH_ROOT` and `XIIO_WARD_ROOT` to that payload when replaying on Aries (disposable `--dir` on `/media/chrishallberg/Storage 22/xiio-work/<lane>`, never Storage 1, Storage 11, xiio-bins-custod, or the root disk). Fallback clones of Switchboard `7bb6feaa5bb2` and Ward `260022e` plus `@simplewebauthn/server@14.1.0` are used when those env vars are unset. |

A worker with GitHub access can prove the three private lanes on the box (or on a platter path) with the same scripts. That is still packaging-only: no Loki rehearsal, no LIVE, no installs.

## Out of scope

- Loki rehearsal and any LIVE action (each needs its own approval)
- Installing identity-server or the DataForge CLI
- Ingest of real household / case records
- Writing clones or fixtures onto Aries or Loki OS drives
