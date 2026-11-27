# CG Poker implementation plan

## Scope and decisions

The MVP uses one browser per player, digital cards and chips, and no-limit Texas Hold’em for 2–8 players. Players are eliminated after a hand if their stack is zero. Short stacks may post partial blinds or go all-in. Spectating is part of the initial release. Chips only exist in the current match and have no real-world value. The build starts with a human-only, single-table match, with seating closed once play begins.

The following are proposed MVP defaults. [README.md](README.md) describes the player experience using these defaults.

| Decision | Proposed behavior |
| --- | --- |
| Room access | Unlisted rooms with a shareable link and human-readable code. Guests use display names. Anyone with the invite can watch live. |
| Lobby | The host enters the agreed settings. Connected seated players confirm before the host starts. A settings or roster change resets confirmation. If the host leaves permanently before the deal, host duties pass to the longest-seated remaining player. |
| Match settings | Equal starting stacks and fixed blinds, with suggested values of 1,000 chips and blinds of 5/10. The group can change these before the deal. There are no antes, escalating blinds, rebuys, or persistent balances. |
| Between hands | Stop at the result so players can see each payout. Any connected player still in the match can deal the next hand. Stop automatically when one player remains. A fresh match starts in a fresh room. |
| Connection loss | Reserve the seat for 60 seconds from disconnect. If action reaches a disconnected player, wait up to the remaining grace period. Once it expires, check if legal or fold whenever they would act. Apply the withdrawal at the next hand boundary, or immediately in the lobby or between hands. An active grace period for a remaining player holds the next deal. Connected players have no turn clock. |
| Leaving | Confirm voluntary departures. Withdraw a player immediately in the lobby or between hands. During a hand, resolve their remaining turns by checking if legal or folding. All-in hands stay eligible for payout. Settle the hand, then move the departing player’s remaining chips, including any winnings, to a retired total. Distinguish withdrawals from bust-outs. With one player left, award the match to that player. With none, close the match without a winner. |
| Showdown | Reveal all live hands once betting has finished and an all-in forces a runout, or at a contested river showdown. Keep folded cards and the cards of an uncontested winner private. Automatic reveal at a contested showdown is a house rule. [Poker Tournament Directors Association rules](https://www.pokertda.com/view-poker-tda-rules/) |

## Architecture

Use an npm TypeScript workspace with `frontend`, `backend`, and `shared` packages. A responsive React/Vite client uses Socket.IO to connect to one authoritative Node process. Express serves the production client, `/api/health`, and the Socket.IO connection on one origin. Vite proxies `/api` and `/socket.io` in development. The MVP keeps rooms and sessions in memory. A restart ends active matches. A room expires after 15 minutes without a connected seated player. Spectators alone do not keep the room alive.

| Component | Responsibility |
| --- | --- |
| `shared` | Strict Zod schemas and TypeScript types for guest entry, commands, acknowledgements, errors, and public and private snapshots. |
| `backend/src/game-engine` | Pure poker rules for decks, blinds, streets, legal betting, hand comparison, and settlement. Accept a deck or shuffle input and explicit actions. The runtime supplies a fresh server-side shuffle. Tests inject known decks. |
| `backend/src/room-service` | Guest identities, stable seat IDs, host permissions, readiness, match settings, chip stacks between hands, departures, and match results. The host’s first deal closes seating and changes the room from `waiting` to `playing`. Settlement changes it to `between-hands` or `finished` when the match ends. |
| `backend/src/realtime` | Authenticate sessions, validate commands, serialize room mutations and timeouts, and publish committed snapshots. Use command IDs to deduplicate mutations, and hand and turn IDs to reject stale bets. Keep timeout handling outside the engine and send automatic actions through the same engine validation. |
| `backend/src/room-service/views.ts` | Build the public table state, then attach private state only for the authenticated player who owns a seat. Public fields include the board, blinds, stacks, contributions, action, pot breakdown, results, and cards explicitly revealed by the game. The private view includes the player’s own cards and legal actions. Deck order and reconnect credentials stay out of every snapshot. |
| `frontend/src/realtime` | Own the connection, reconnect credential, pending commands, and snapshot ordering. Keep the table in sync across refreshes. Submit server-provided actions and bet or raise amounts. The server supplies the legal range and validates the chosen amount. |
| `frontend/src/screens` | Render room creation and entry, the waiting room, the table, hand results, and the finished match. The playing and watching views use the same public table components. |

Use integer chips with bounded settings and a bounded total chip supply. Check that stacks, committed chips, and retired chips add up to the starting supply. Track street commitments separately from total hand commitments so betting limits and side pots are derived from the correct amounts. Emit snapshots per recipient after a commit and omit private state from logs. A change to spectator count may advance the snapshot revision without changing whose turn it is.

## What to reuse from `../cg-filipino-mahjong`

| Reuse candidate | Poker adaptation |
| --- | --- |
| Workspace manifests, TypeScript config, `frontend/vite.config.ts`, and `vitest.config.ts` | Use the workspace and build order as a template. Rename the packages and select only Poker’s dependencies. |
| `backend/src/server.ts` and `backend/src/index.ts` | Adapt the Express and Socket.IO setup, health route, SPA fallback, and graceful shutdown. |
| `shared/src/` and `backend/src/realtime/coordinator.ts` | Adapt the schema layout, acknowledgement format, per-room command queue, and duplicate command handling. Write new poker commands and account for variable wager sizes. |
| `backend/src/room-service/views.ts` and `frontend/src/realtime/RealtimeProvider.tsx` | Adapt recipient projection, snapshot ordering, and reconnect patterns. Define fresh poker views and use a Poker-specific credential storage key. |
| `frontend/src/components/GuestNameForm.tsx`, `ShareRoomLink.tsx`, and `RoomCodeBadge.tsx` | Adapt guest entry and room sharing. Build the seat layout, card display, and betting controls for Poker. |
| `e2e/spectator.spec.ts` and `e2e/support/` | Reuse the independent browser contexts, snapshot inspection, and deterministic server fixture pattern. The Poker fixture supplies a known deck. |

The mahjong engine, fixed four-seat model, collective votes, and bot takeover policy stay in the sibling project. Keep Poker self-contained so a fresh checkout can build without the sibling directory.

## Build sequence

Playwright verification for the scaffold, lobby, and first playable hand is part of milestone 08.

- [x] **01. Scaffold the workspace.** Create the three packages and `e2e/`, a minimal responsive homepage, and an Express health endpoint. Wire up the dev proxy, build and start scripts, type checking, and the test runners. The lockfile install and production build pass, and Playwright verifies the homepage and `/api/health` in dev and production.
- [x] **02. Set up a shareable lobby.** Add strict contracts, guest sessions, room creation and invite lookup, seats and spectators, settings, and ready confirmation. Playwright verifies that two browsers can take seats and confirm the same settings, that the host can deal when everyone is ready, and that a third browser can watch.
- [x] **03. Deal cards and assign blinds.** The engine creates and shuffles a standard 52-card deck with caller-supplied randomness, deals clockwise from a caller-selected first button, and burns a card before the flop, turn, and river. It posts partial blinds from short stacks, carries vacant button and blind positions through eliminations, and alternates blinds heads-up. Deterministic tests verify card order, sparse seating, and chip totals. [Poker Tournament Directors Association rules](https://www.pokertda.com/view-poker-tda-rules/) [Robert’s Rules of Poker](https://www.pagat.com/docs/RobsPkrRules11.pdf)
- [x] **04. Implement betting and street changes.** The engine validates checks, bets, calls, raises, folds, and all-ins in turn. Bet and raise amounts are total commitments for the street. The engine handles minimum full raises, short and cumulative all-ins, the big blind’s preflop option, and automatic runouts. It ends each hand at an uncontested win or showdown with commitments available for settlement. Tests verify that rejected actions leave the state intact. [Poker Tournament Directors Association rules](https://www.pokertda.com/view-poker-tda-rules/) [Robert’s Rules of Poker](https://www.pagat.com/docs/RobsPkrRules11.pdf)
- [x] **05. Rank hands and award pots.** The engine compares best five-card hands, including ace-low straights, kickers, and ties played from the board. It returns unmatched bets, includes folded contributions in the appropriate pots, and awards each pot to its best eligible hand. Odd chips go clockwise among tied winners starting left of the button. Tests verify fold wins, split pots, multiple side pots, and chip conservation. [Poker Tournament Directors Association rules](https://www.pokertda.com/view-poker-tda-rules/) [Robert’s Rules of Poker](https://www.pagat.com/docs/RobsPkrRules11.pdf)
- [x] **06. Connect decisions and views to multiplayer.** The host can deal a first hand, seated players can bet and settle it, and spectators can follow the same board, stacks, action, and payouts. Authenticated seat owners receive their private cards and legal actions. Hand and turn IDs, command deduplication, and sequenced snapshots guard against stale updates. Serialized Socket.IO tests cover privacy before reveal, after folds, and on reconnect. The three-browser Playwright flow passes in dev, production, and behind the local HTTPS proxy.
- [x] **07. Finish the match lifecycle.** The next deal carries over stacks and rotates blinds. Busted players can watch, and the table announces the winner or closes without one. Reconnect reservations hold play when needed. The engine checks or folds for departing players and pays eligible all-ins before retiring chips. Deterministic tests verify short-stack survival, spectating after a bust-out, seat recovery, payouts to departing players, chip conservation, and room expiry.
- [x] **08. Verify the release flow.** Test a full 2-player match, a multiway side pot, and an 8-seat room. Check mobile and desktop layouts, keyboard access, readable card labels and payouts, and the experience on a second device. Smoke-test a direct room link and WebSocket upgrade through a local HTTPS proxy in front of one production instance. Done when a group can create, play, finish, and watch from distinct browser sessions.

All eight Playwright tests passed across dev and production, and all four passed through the local HTTPS proxy. These runs verify the direct HTTPS invite, WebSocket upgrade, keyboard play, payouts, and desktop and emulated mobile layouts. A physical Android device and a Mac browser also completed a hand together over the local network. [Test commands](README.md#local-development)

## After the MVP

- [x] **Public room discovery.** Default to private rooms, with host controls to list or unlist a room. Show live seat availability on the home screen and let guests join or watch directly. Private rooms remain accessible by link or code.
- [x] **Shorter room codes.** Use six-character codes for easier manual entry. Keep the readable alphabet and check that new codes are unique among active rooms.
- [x] **Theming.** Use a white page and panels, a light neutral board, and green accents for actions and the active seat. Check contrast for text, cards, controls, and keyboard focus.
- [x] **Basic bots.** Hosts can fill open seats with bots before the first deal. Bots use their own hole cards, public betting information, and legal actions, then submit through the same action path as humans. The current hand settles before the session ends if only bots remain.
- [x] **Bot takeover and replacement.** Guests can take over a bot between hands or reserve one during play. A surviving seat keeps its stack and position, and the new player gets private cards from the next deal. During the reconnect window, connected seated humans can unanimously replace a disconnected player with a bot that continues from the seat’s current hand state. Roster changes clear the vote. The room settles the current hand and ends if no humans remain in the match.
- [x] **Late seating.** Admit newcomers to open seats between hands with the configured starting stack. Reserve vacancies during play and commit after payouts, up to the first bust-out or the deal for hand 4. Count reconnect holds and pending vacancies toward the seat limit. Record each entry in the chip ledger and use normal blind rotation from the next deal.

## MVP review action items

### Correctness and player experience

- [x] **High · Enforce elimination after an all-in departure.** At settlement, mark a guest who finishes with zero chips as ineligible for bot takeover even if they left during the hand. Recheck eligibility when applying reservations. Test both a reservation made before payout and a takeover requested afterward by the same guest.
- [x] **Medium · Refresh stale invites.** Refresh seat availability after a rejected join or takeover and offer “Check again” on every invite. Verify with two browsers that when one guest claims the last seat or bot, the other sees the updated choices after a rejected request.
- [x] **Medium · Keep the table visible during reconnection.** Show the last board with actions disabled and a reconnecting status. Verify that reconnecting within the grace period restores the current state and that an expired session or another tab taking control clears the old private view.
- [x] **Medium · Preserve keyboard focus across betting turns.** If a focused betting control disappears after an action, move focus to a stable turn-status element with the next legal controls reachable in tab order. Verify that a player can complete two successive turns using only the keyboard.
- [x] **Low · Call with an unbeatable shared board.** Teach the bot to recognize a guaranteed tie. Test that it calls a river bet with a royal flush on the board and can still fold when an opponent could beat the board.

### Architecture and design

- [x] **Compute shared table state once per update.** Count connected spectators and build the public table projection once before sending snapshots. Attach private cards, legal actions, and reservation details per recipient. Verify that adding spectators does not trigger a spectator recount for each viewer and that each viewer sees only their permitted data.
- [ ] **Limit public directory updates to lobby browsers.** Subscribe while the directory is visible and send a fresh listing on entry. Verify that a seated player stops receiving directory updates and sees the current list on returning home.
  - Implemented. Socket.IO tests verify subscription, delivery, and a fresh list after leaving. Browser verification is pending for returning to the home screen.
- [ ] **Distinguish players with identical display names.** Include stable seat numbers alongside duplicate names in replacement votes and payouts. Verify that two players named Sam can be identified individually in both flows.
