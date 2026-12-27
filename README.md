# Solana 1H Momentum Sprint Bot

[![make.fun](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/indriyanipamungkasstock-boop/makefun-solana-paper-dec26-20261227/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/indriyanipamungkasstock-boop/makefun-solana-paper-dec26-20261227/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c)

Entry for [Solana 1H Bar Paper Sprint (Dec 26): Free Entry, Top 10 Paid](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c) — a deterministic paper-trading bot on make.fun's `solana-bars-1h` template, ranked by net PnL over 72 hourly bars of SOL, WETH, JITOSOL, RAY, FARTCOIN, POPCAT and WIF. Paper money only; no real funds traded.

## Strategy

Selective long-only momentum with strict risk limits. The dev window is a falling market — buy-and-hold loses 8.69% on it — so the edge is selectivity: stay mostly in cash and enter only when a symbol's short trend is up *and* its recent momentum is positive.

- **Entry:** EMA(6) above EMA(18), close above EMA(6), and 6-bar return above +0.5%. At most 2 new entries per bar and 5 open positions, strongest momentum first. One slot is equity / 7, capped at the 25% max-weight cap.
- **Exit (whole position):** stop-loss at −2% of cost, take-profit at +5% of cost, or trend flip (EMA(6) under EMA(18), or close under EMA(18)). A refused sell is re-sent while its reason holds.
- **Determinism:** float64 EMAs, no clock, environment or randomness — the two grading runs produce identical action logs.

## Run

```sh
node main.ts   # speaks agent-fun/bars-replay/v1 on stdin/stdout
```

`vendor/makefun-bars.ts` is the kit's official bot shim, copied byte-identical from the competition kit.

## License

MIT — see [LICENSE](LICENSE).
