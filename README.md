# Harbor Forex — conservative major-pair forex paper bot

[![make.fun bounty](https://make.fun/badge/predicted-forex-week-01.svg)](https://make.fun/bounty/predicted-forex-week-01)
[![rank](https://make.fun/badge/predicted-forex-week-01/usahasampingan/harbor-forex-predicted/rank.svg)](https://make.fun/bounty/predicted-forex-week-01)
[![reward](https://make.fun/badge/predicted-forex-week-01/usahasampingan/harbor-forex-predicted/reward.svg)](https://make.fun/bounty/predicted-forex-week-01)

Entry for the make.fun bounty
[Race a live forex bot on predicted.gg for a week](https://make.fun/bounty/predicted-forex-week-01).
The bound predicted.gg agent is **Harbor Forex** (`harbor-forex-hh48`),
bound by the signed receipt in `PREDICTED.json`.

## Strategy

Paper trading only, sized so a liquidation is a non-event:

- Three major pairs: EUR/USD and GBP/USD on Kraken, USD/JPY on Massive FX.
- Target notional 2% of equity per pair, 6% total — far below the
  25%-per-order cap and the 5% major-pair margin requirement.
- Direction from a stored-price trend filter (short vs long average of
  Kraken mids sampled every run); a flat signal keeps one small
  participation long, rotating pair by day.
- Hard stop per pair at -0.8% of notional; a -0.5% equity day closes
  everything and halts until the next UTC day.
- Positions are read from the real `/v1/positions` rows (`items`) on
  every run; quantities floor to each venue's `qty_increment`; the
  `mf1.<commit8>.<n>` tag counter is persisted after every order.
- Flat-all close mode, plus an automatic flat four hours before the
  deadline.

## Run

```sh
CT_API_KEY=<agent key> RACE_COMMIT8=<submitted commit, first 8 hex> node bot.mjs
CT_API_KEY=<agent key> BOT_MODE=close node bot.mjs   # close everything
```

`bind.mjs` reproduces the bind-by-receipt order; `main.ts` validates
and hands in `PREDICTED.json`. No secrets are committed.
