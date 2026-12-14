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

Bash scripts (Git Bash on Windows). `./DEV` and `./DEPLOY` can run at the same time.

|                     | `./DEV`       | `./DEPLOY`                 |
| ------------------- | ------------- | -------------------------- |
| Port                | 3001          | 3000 + trycloudflare.com   |
| Chain RPC           | 8546          | 8545                       |
| Postgres (embedded) | 54330         | 54329                      |
| Data                | `.local/dev`  | `.local`                   |
| Wallet              | demo accounts | `USE_DEV_WALLET` in `.env` |

Options: `.env.example`.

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
