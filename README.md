# CG Poker

CG Poker is a planned no-limit Texas Hold’em game for 2–8 friends. Everyone plays in their own browser on a phone, tablet, or computer. Sit around the same table or open the same room link while on a call. The game deals the cards, keeps track of the bets, and pays out the pots.

All chips are virtual and have no cash value. There are no deposits, purchases, cash-outs, or cash prizes.

## Start a table

One person creates a room and shares its link or code. Players enter a display name and take a seat. The group agrees on an equal starting stack and on the blinds, the small forced bets posted at the start of each hand. Everyone confirms the settings before the host deals the first hand. The blinds stay the same for the match.

## Play a hand

You get two private cards. Up to five shared cards are dealt to the table as betting progresses. On your turn, the game shows which actions are available and how many chips it costs to call or raise.

At showdown, the best eligible five-card hand wins each pot. Tied hands split it. If everyone else folds, the last player in the hand wins without showing their cards. You can go all-in with a short stack and win up to the amount you matched from each opponent. Extra bets between players with larger stacks go into separate side pots. [Poker Tournament Directors Association rules](https://www.pokertda.com/view-poker-tda-rules/)

Chips carry over from hand to hand. A player who finishes a hand with zero chips loses their seat and can keep watching. There are no rebuys. The last player still in the match wins. Between hands, the table shows the result and a remaining player can deal when the group is ready.

## Watch a table

Use the room link or code and choose **Watch**. You can follow the live board, chip stacks, bets, pots, and results. You see players’ private cards only when the game reveals them to the whole table. Once play starts, new guests can watch, and a reconnecting player can return to their reserved seat during the reconnect window.

## Planned release

The first release covers human players, live spectating, and an entire match from the first deal to a winner. Bots, taking over a bot’s seat, and joining an in-progress match as a new player are ideas for later.

The lobby is available for creating invite rooms, joining or watching, and confirming settings. The host can lock seats once at least two players are connected and everyone is ready. Cards and betting are in development. See [PLAN.md](PLAN.md) for the architecture and build sequence.

## Local development

Use Node 24 and npm 11. From the repository root, install from the lockfile and start the development servers.

```sh
npm ci
npm run dev
```

Open `http://127.0.0.1:5173`. Vite forwards `/api` and `/socket.io` to the backend on port 3000.

To serve the production build from a single Node process, run the following commands and open `http://127.0.0.1:3000`.

```sh
npm run build
npm start
```

Set `HOST` and `PORT` to change the backend’s listen address and port. The health endpoint is `/api/health` in both modes.

```sh
npm run typecheck
npm test
npx playwright install chromium
npm run test:e2e
```

Playwright starts both modes and checks the homepage, health endpoint, WebSocket connection, and a three-browser lobby flow. It needs ports 3000, 3001, and 5173 free.
