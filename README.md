# CG Poker

CG Poker is a no-limit Texas Hold’em game for 2–16 seats. Play with friends or practice with bots. Each human player uses their own browser on a phone, tablet, or computer. Sit around the same table or open the same room link while on a call. The game deals the cards, keeps track of the bets, and pays out the pots.

All chips are virtual and have no cash value. There are no deposits, purchases, cash-outs, or cash prizes.

## Start a table

One person creates a room and chooses its visibility. **Private** is the default. Share the invite link or six-character room code to invite people to a private room. After choosing a display name, guests can see **Public** rooms on the home screen and join or watch directly from the list. Each room shows the host’s display name and seat availability. The host can change visibility from the room invite panel during the match. Finished matches leave the list.

Before the first deal, the host can use **Add bot** to fill an open seat or remove a bot to free one. Bots start with the same chips as everyone else and are automatically ready. The starting stack and blinds save after a brief pause in editing, and the other players see the updated settings. **Confirm settings and ready up** saves any valid edits immediately. Players stay ready through changes to seats or settings. The first hand is dealt automatically once there are at least two seats and all human players are connected and ready. The blinds stay the same for the match.

The host can set **Max players** from 2 to 16 when creating a room or while it’s still waiting for the first deal. New rooms default to eight seats. Lowering the limit removes extra bots starting with the highest-numbered bot seat. Every human seat, including one held for reconnect, counts toward the minimum the host can choose.

## Play a hand

You get two private cards. Up to five shared cards are dealt to the table as betting progresses. On your turn, the game shows which actions are available and how many chips it costs to call or raise.

At showdown, the best eligible five-card hand wins each pot. Tied hands split it. If everyone else folds, the last player in the hand wins without showing their cards. You can go all-in with a short stack and win up to the amount you matched from each opponent. Extra bets between players with larger stacks go into separate side pots. [Poker Tournament Directors Association rules](https://www.pokertda.com/view-poker-tda-rules/)

Chips carry over from hand to hand. A player who finishes a hand with zero chips loses their seat and can keep watching. There are no rebuys. The last player still in the match wins. If only bots remain and several still have chips, the session ends with the final hand’s payouts visible. Between hands, any remaining human player can deal when the group is ready.

If you lose your connection, you can still see the last board while the game reconnects. Your cards and betting controls are available again once your seat is restored. You can also reopen the room in the same browser within 60 seconds to reclaim your seat. The table waits if your turn comes up or the group is ready to deal again. During that window, a seated player can propose replacing you with a bot. Every connected seated player must agree, and a reconnect, rejection, or change to the connected players cancels the vote. If approved, the bot can finish the current hand with the same cards, chips, and bets. You can return to watch or request an available bot seat like any other guest.

If you leave or your seat expires without a replacement during a hand, the game checks when it can and folds when you face a bet. All-in hands can still win. After the hand, any chips you have left go out of play. If everyone withdraws before the match is decided, it ends without a winner.

## Watch a table

Choose **Watch** from the public room list or open a room link or code. You can follow the live board, chip stacks, bets, pots, and results. You see players’ private cards only when the game reveals them to the whole table.

An unseated guest can take over an available bot from the invite screen or while watching. During a hand, the guest can reserve a seat. The bot finishes the hand and the guest takes its place for the next deal if the bot has chips and the match continues. The guest inherits the seat’s stack and position and gets private cards starting with the next hand. Players who bust stay out of that match.

## Join after the first deal

If a seat is open, a guest who hasn’t held a seat in the match can join with the starting stack the group agreed on. Fresh seats stay open until the first bust-out or the deal for hand 4, whichever comes first. During a hand, choose **Reserve open seat**. The reservation commits after payouts if fresh seats are still open. If the window closes, you can keep watching.

Humans, bots, seats held for reconnect, and pending reservations for open seats count toward the room’s seat limit. Your stack enters the match when you take the seat, and the table records it under **Late arrivals**. You get cards and participate in the normal blind rotation on the next deal. Bot takeovers stay available later in the match whenever an eligible bot seat is open. See [PLAN.md](PLAN.md) for the architecture and release checklist.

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

Playwright starts both modes and checks the health endpoint, WebSocket upgrade, public room discovery, lobby resizing, a two-player match, bot play and takeovers, late seating, a three-way all-in with a side pot, and a sixteen-seat table with an extra guest watching. The browser cases also check keyboard play, card labels, payouts, and mobile and desktop layouts. The runner needs Chromium and free localhost ports 3000, 3001, and 5173.

To smoke-test the production build behind a local HTTPS proxy, run the following command with OpenSSL installed and ports 3001 and 3443 free. The test generates a temporary self-signed certificate for the loopback proxy. It verifies that the app upgrades to `wss:` and that independent browsers can open a direct HTTPS invite.

```sh
POKER_TEST_HTTPS=1 npm run test:e2e
```

For a physical second-device check, run `HOST=0.0.0.0 npm start` after building. On the same network, open `http://<host-LAN-IP>:3000` on the host browser and create a room. Open the copied invite on a phone or tablet, join or watch, and check that a deal and payout appear on both devices.

## Docker deployment

With Docker and Docker Compose v2 or newer, build and start CG Poker on this machine.

```sh
./deploy/build-and-deploy.sh
```

Open `http://localhost:3000`, or use the Docker host’s address on another device. Set `APP_PORT=3001` before the command to use a different host port. The container serves the frontend, Socket.IO, and `/api/health` on the same port.

To build the image locally and deploy it to a Linux Docker host over SSH, pass the SSH destination. The remote account needs Docker and Compose access. The script builds for the remote host’s architecture, transfers the image, and starts it from `~/cg-poker` on that host. To change the published port, set `APP_PORT` in `~/cg-poker/.env` on the remote host before deploying.

```sh
./deploy/build-and-deploy.sh user@ssh-host
```

Each deploy replaces the single container and clears active rooms and matches, which are stored in memory. The script waits for the container to become healthy and prints recent logs if startup fails. For public access, put the service behind an HTTPS reverse proxy that forwards WebSocket upgrades.

To build and run the image directly with Docker:

```sh
docker build -t cg-poker:local .
docker run --rm -p 3000:3000 cg-poker:local
```
