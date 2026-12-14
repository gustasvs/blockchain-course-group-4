# Group#4

![The marketplace in the browser: browsing commissions and products](docs/demo.gif)

## Run

Install:

```sh
corepack pnpm install
```

Local: http://localhost:3001, demo accounts, no MetaMask:

```sh
./DEV
```

Wipe chain + database, redeploy, reseed:

```sh
./DEV reset
```

Public: port 3000 + Cloudflare quick tunnel, prints the URL:

```sh
./DEPLOY
```

Not dockerised: plain Node processes (Hardhat node + embedded PostgreSQL), no Docker needed.

Bash scripts (Git Bash on Windows). `./DEV` and `./DEPLOY` can run at the same time.

|                     | `./DEV`       | `./DEPLOY`                 |
| ------------------- | ------------- | -------------------------- |
| Port                | 3001          | 3000 + trycloudflare.com   |
| Chain RPC           | 8546          | 8545                       |
| Postgres (embedded) | 54330         | 54329                      |
| Data                | `.local/dev`  | `.local`                   |
| Wallet              | demo accounts | `USE_DEV_WALLET` in `.env` |

## Env

`.env` in the repo root (template: `.env.example`). Shell env wins over `.env`.

| Variable               | Default                            | What                                                      |
| ---------------------- | ---------------------------------- | --------------------------------------------------------- |
| `USE_DEV_WALLET`       | `false`                            | In-page demo accounts instead of MetaMask                 |
| `APP_DEPLOYED`         | `false`                            | Deployed mode (`./DEPLOY` sets it)                        |
| `PUBLIC_ORIGIN`        | `http://localhost:<PORT>`          | Public URL, `https://` when deployed (`./DEPLOY` sets it) |
| `PORT`                 | `3000`                             | Web + API                                                 |
| `NODE_RPC_PORT`        | `8545`                             | Local Hardhat chain                                       |
| `DB_PORT`              | `54329`                            | Embedded PostgreSQL                                       |
| `CHAIN_ID`             | `31337` local, `31338` deployed    | Chain ID                                                  |
| `LOCAL_DIR`            | `.local`                           | Data folder, must stay inside `.local`                    |
| `WEB_DIST`             | `dist`                             | Web build folder in `apps/web` (`dist` or `dist-<name>`)  |
| `MAX_FINAL_FILE_BYTES` | `20971520` (20 MiB)                | Max final delivery file, hard cap 80 MiB                  |
| `STORAGE_QUOTA_BYTES`  | `1073741824` (1 GiB)               | Total upload storage                                      |
| `USE_SOFT_DELETE`      | `true`                             | Mark deleted rows instead of erasing them                 |
| `MALWARE_SCANNER`      | `defender` on Windows, else `none` | `defender`, `clamav` or `none`                            |
| `MALWARE_SCANNER_PATH` | Defender's `MpCmdRun.exe`          | Scanner binary, required for `clamav`                     |
| `API_RATE_LIMIT`       | `600`                              | Requests per minute per client under `/api/v1`            |
| `DEMO_RESET_CONFIRM`   | unset                              | `true` skips the `./DEV reset` prompt                     |

## Versions

|              |                        |
| ------------ | ---------------------- |
| Node         | 24                     |
| pnpm         | 12.26.0 (corepack)     |
| Solidity     | 0.8.28 (EVM cancun)    |
| Hardhat      | 3.8                    |
| OpenZeppelin | 5.4                    |
| ethers       | 6.15                   |
| Vue          | 3.5                    |
| Vue Router   | 5                      |
| Vite         | 8                      |
| three.js     | 0.187                  |
| Express      | 5.1                    |
| PostgreSQL   | 18 (embedded-postgres) |
| zod          | 4.1                    |
| TypeScript   | 6.0                    |
| Vitest       | 5                      |
| Playwright   | 1.60                   |
