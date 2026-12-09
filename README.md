# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/pebzremote-debug/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/pebzremote-debug/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar: it reads a sealed DefiLlama snapshot of 758 protocols and ranks the 178 that have not issued a token by implied launch value — each protocol's TVL priced at the median market-cap/TVL multiple of its own category (calibrated on the 128 protocols in the same snapshot that already trade), then adjusted for 7-day growth, age and chain reach. The board covers all 40 watchlist protocols plus every eligible pre-token protocol below the $50M floor, and every row carries a concrete farm plan. The static dashboard (no network, data in `data.js`) offers a sortable, filterable board, a per-protocol detail view with the full valuation breakdown, and the calibration table the model was built from.

## The model

```
implied = round( TVL × category_multiple × growth_adj × age_adj × chain_adj )
```

- **category_multiple** — median mcap/TVL of the category's trading protocols, shrunk toward the global median (×0.2138) by three phantom observations and clamped to [0.02, 3.0]; a category with no trading protocol uses the global median.
- **growth_adj** — `1 + clamp(change_7d, −60%, +150%) × 0.35`.
- **age_adj** — `0.75 + 0.35 × min(age_days, 1825) / 1825`; an unrecorded listing date scores the midpoint 0.925.
- **chain_adj** — `1 + 0.02 × min(chains − 1, 8)`.

Every factor is rounded to 6 decimals before use, so the dashboard's breakdown multiplies out exactly. The run is deterministic: same snapshot in, same board out — no randomness, no clock, no network.

## Run it

```sh
node main.ts --input /input/snapshot.json
# Outside the grader's container, with a local snapshot file:
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ./snapshot.json
```

Node 22 or later, standard library only — no install, no build step. The program writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and `dossier.json` (via the vendored `vendor/makefun-board.ts`) into the output directory.

---

<sub>Entered on [make.fun](https://make.fun/?ref=fwkhgmfd&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
