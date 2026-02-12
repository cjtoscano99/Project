# Kalshi Live Edge Scanner

This web app now pulls **live Kalshi markets** automatically and then fetches matching sportsbook prices (via The Odds API) to compute averaged implied probabilities and betting edge.

## Features

- Loads open Kalshi markets directly from Kalshi's public API.
- Builds the event list from live Kalshi data (no manual row entry).
- Attempts team-vs-team matchup detection from Kalshi market titles.
- Pulls live bookmaker odds from multiple books and averages them.
- Calculates per-market:
  - Kalshi implied probability from YES ask price
  - Average sportsbook implied probability
  - Edge %, EV per $1, and half-Kelly stake sizing
  - Recommendation: BET YES or PASS

## Requirements

- Node.js 18+ (uses built-in `fetch`)
- A [The Odds API](https://the-odds-api.com/) key for sportsbook prices

## Run locally

```bash
node server.js
```

Then open [http://localhost:4173](http://localhost:4173).

## Notes

- Sportsbook event matching is best-effort and depends on market naming similarity.
- Non-sports Kalshi markets can still load, but may not have sportsbook matches.
- This is analytical tooling and **not financial advice**.
