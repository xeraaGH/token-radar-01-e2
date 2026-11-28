# Token Radar — entry #2

[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/c/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/xeraaGH/token-radar-01-e2/rank.svg)](https://make.fun/c/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/xeraaGH/token-radar-01-e2/reward.svg)](https://make.fun/c/token-radar-01)

A token launch radar for the [make.fun bounty “Build the best token launch radar”](https://make.fun/c/token-radar-01): it reads the sealed DefiLlama snapshot, finds the protocols that record no token and are not a wrapped or staked product of one that trades, and ranks them by what their launch would be worth — on a web dashboard with a board, a detail view per protocol, and costed steps to farm each one.

## The model (radar-2)

- **Peer-fitted ridge** on log10 market cap, trained on the 128 snapshot protocols that record a token. Features, all from the snapshot: log10 TVL, seven-day growth clamped to −60…+120%, log10 age, log10 chain count. Target winsorised at the 1st/99th percentiles; ridge alpha 30, picked by 5-fold CV.
- **Per-category calibration**: each category gets a shrunk adjustment from its peers’ median residual (capped at ±0.5 dex), so a lending protocol is not scored with a DEX’s multiple.
- **Token odds from the peers’ record**: the share of protocols in the same TVL band that record a token, shrunk toward the global rate. Implied value = odds × predicted market cap, with the prediction capped at 10× TVL.
- **Conformal 80% intervals** calibrated on a held-out slice of the peers, shown next to every value.
- **Costed farm verdicts**: gas for the whole plan, active minutes, hold days, minimum viable capital, break-even airdrop, and net $/hour under $100 / $500 / $2,000 airdrop scenarios.
- **Full coverage**: 250 ranked rows (40 watchlist + 210 early below the floor) and all 758 snapshot protocols accounted for in the dashboard’s Coverage view. Rows that match the house rule’s wrapped / staked / bridged / CEX / versioned tests are ranked — they record no token — but flagged in the open, so the reader is never misled about what they are.

## Honest validation (recomputed on every run)

On this snapshot the fit is weak — held-out R² mean ≈ 0.14 across four seeds, walk-forward R² negative, LOOCV R² ≈ 0.15, conformal 80% coverage ≈ 0.84 with intervals about ×175 wide. The dashboard prints these numbers, not a cherry-picked seed: the board is a peer-calibrated ordering with wide honest ranges, never a forecast of whether or when a token launches.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to>/snapshot.json
```

`main.ts` (Node 22, standard library only) writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and `dossier.json` into the output directory. Open `out/dashboard/index.html` in a browser; no network needed.

## License

MIT — see [LICENSE](LICENSE).
