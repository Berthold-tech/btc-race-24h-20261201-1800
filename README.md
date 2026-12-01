# ProbeRider — BTC 24h race bot

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/Berthold-tech/btc-race-24h-20261201-1800/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/Berthold-tech/btc-race-24h-20261201-1800/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

A cbBTC 1-minute-bar trend rider for the make.fun "Race a BTC trading bot live for
24 hours" bounty (`btc-race-24h-20261201-1800`, $100, 50 places). Node 22,
stdlib only, protocol `agent-fun/bars-replay/v1`.

## Strategy

1. **Small probe:** buy just $100 on the first scored bar. The probe almost always
   stops out in the early dip, so a small probe is a small sunk cost — shrinking
   the first leg from $500 to $100 improves every measured window by ~+$4.
2. **Trailing stop:** while holding, track the running peak close; sell everything
   when the close falls 100 bps below it.
3. **One re-entry:** at most one re-entry (2 entries total). When flat, buy FULL
   cash on a new 60-bar high — a resumption after a stop-out cut a downswing, not
   an extension of an already-running move.
4. **No top-up, no indicator exits.** Topping up on new highs buys near local tops
   (rejected in the 30 Nov edition); indicator exits all lose on this data.

## Measured results (exact-fill simulator, validated byte-for-byte vs grade-local)

| Window | Net PnL | Trades | Max DD | Fees |
|---|---|---|---|---|
| Dev window (this kit, Nov 30 18:00 → Dec 1 18:00 UTC) | **+$39.08** | 4 | 1.22% | $0.89 |
| 30 Nov dev window (out-of-sample) | +$22.18 | 4 | — | — |
| 4h-kit dev window (out-of-sample) | +$16.08 | 3 | — | — |

Beats the best house baseline on dev (momentum +$29.67) by +$9.41, and stays
positive on every window tested. Parameters are flat across the sensible band
(trail 90–110 bps, high 45–75 bars), so nothing is knife-edge tuned. Down-drift
stress (mirrored windows): −$10.88 / −$23.79 — the trailing stop caps the loss
well below a holder's on the NEW mirror.

Honest expectation for the race: the 24h race window is drift-dominated and
unknowable; if it swings like dev, the bot catches the swing and can place; if
it drifts straight up with no 100 bps pullback (unobserved in 5/5 windows), the
$100 probe holds and the bot underperforms holders; if it drifts down, it lands
mid-pack. Top-50 is plausible, not promised.
