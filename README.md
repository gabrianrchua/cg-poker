# CG Poker

CG Poker is a no-limit Texas Hold’em game for 2–8 seats. Play with friends or practice with bots. Each human player uses their own browser on a phone, tablet, or computer. Sit around the same table or open the same room link while on a call. The game deals the cards, keeps track of the bets, and pays out the pots.

All chips are virtual and have no cash value. There are no deposits, purchases, cash-outs, or cash prizes.

## Start a table

One person creates a room and shares its link or code. Players enter a display name and take a seat. Before the first deal, the host can use **Add bot** to fill an open seat or remove a bot to free one. Bots start with the same chips as everyone else and are automatically ready. Human players agree on the starting stack and blinds, the forced bets at the start of each hand, and confirm the settings before the host deals. The blinds stay the same for the match.

## Play a hand

You get two private cards. Up to five shared cards are dealt to the table as betting progresses. On your turn, the game shows which actions are available and how many chips it costs to call or raise.

At showdown, the best eligible five-card hand wins each pot. Tied hands split it. If everyone else folds, the last player in the hand wins without showing their cards. You can go all-in with a short stack and win up to the amount you matched from each opponent. Extra bets between players with larger stacks go into separate side pots. [Poker Tournament Directors Association rules](https://www.pokertda.com/view-poker-tda-rules/)

Chips carry over from hand to hand. A player who finishes a hand with zero chips loses their seat and can keep watching. There are no rebuys. The last player still in the match wins. If only bots remain and several still have chips, the session ends with the final hand’s payouts visible. Between hands, any remaining human player can deal when the group is ready.

If you lose your connection, reopen the room in the same browser within 60 seconds to reclaim your seat. The table waits if your turn comes up or the group is ready to deal again. If you leave or your seat expires during a hand, the game checks when it can and folds when you face a bet. All-in hands can still win. After the hand, any chips you have left go out of play. If everyone withdraws before the match is decided, it ends without a winner.

## Watch a table

Use the room link or code and choose **Watch**. You can follow the live board, chip stacks, bets, pots, and results. You see players’ private cards only when the game reveals them to the whole table. Once play starts, new guests can watch, and a reconnecting player can return to their reserved seat during the reconnect window.

## Planned features

Taking over a bot’s seat and joining an in-progress match as a new player are planned for later. See [PLAN.md](PLAN.md) for the architecture and release checklist.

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

Playwright starts both modes and checks the health endpoint, WebSocket upgrade, a two-player match, a bot table with a spectator, a three-way all-in with a side pot, and an eight-seat table with a ninth guest watching. The browser cases also check keyboard play, card labels, payouts, and mobile and desktop layouts. The runner needs Chromium and free localhost ports 3000, 3001, and 5173.

To smoke-test the production build behind a local HTTPS proxy, run the following command with OpenSSL installed and ports 3001 and 3443 free. The test generates a temporary self-signed certificate for the loopback proxy. It verifies that the app upgrades to `wss:` and that independent browsers can open a direct HTTPS invite.

```sh
POKER_TEST_HTTPS=1 npm run test:e2e
```

For a physical second-device check, run `HOST=0.0.0.0 npm start` after building. On the same network, open `http://<host-LAN-IP>:3000` on the host browser and create a room. Open the copied invite on a phone or tablet, join or watch, and check that a deal and payout appear on both devices.
