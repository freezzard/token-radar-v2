# Token Launch Radar

[![Competition](https://make.fun/badge/token-radar-01.svg)](https://make.fun/competitions/token-radar-01)
[![Rank](https://make.fun/badge/freezzard/token-radar-v2/rank.svg)](https://make.fun/competitions/token-radar-01)
[![Reward](https://make.fun/badge/freezzard/token-radar-v2/reward.svg)](https://make.fun/competitions/token-radar-01)

Entry for the [token launch radar bounty](https://make.fun/competitions/token-radar-01).

The board ranks 198 clean pre-token protocols from the sealed snapshot by
expected value. Value if launched comes from a size curve fit at runtime on
the 128 snapshot protocols that record a market cap, with a shrunk category
residual, a 7-day momentum tilt and an age tilt. Token odds come from a
logistic regression fit at runtime on the clean field. Wrapped, staked and
bridged products of tokens that already trade are excluded before ranking;
all 40 watchlist protocols are covered.

Run `main.ts` with Node 22: it reads `--input <snapshot.json>` (or
`/input/snapshot.json`) and writes `board.json`, the dashboard and
`dossier.json` to `MAKEFUN_OUTPUT_DIR` (or `/output`).
