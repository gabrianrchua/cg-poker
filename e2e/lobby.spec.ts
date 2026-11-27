import { devices, expect, test as base, type BrowserContext, type BrowserContextOptions, type Page, type WebSocketRoute } from '@playwright/test'

const test = base.extend<{ openGuest: (options?: BrowserContextOptions) => Promise<Page> }>({
  openGuest: async ({ browser, baseURL, ignoreHTTPSErrors }, use) => {
    const contexts: BrowserContext[] = []
    try {
      await use(async (options) => {
        const context = await browser.newContext({ baseURL, ignoreHTTPSErrors, locale: 'en-US', ...options })
        contexts.push(context)
        return context.newPage()
      })
    } finally {
      await Promise.all(contexts.map((context) => context.close()))
    }
  },
})

const hostReady = 'Confirm settings and ready up'
const playerReady = 'Ready up'
const cardName = /^(?:[2-9]|Ten|Jack|Queen|King|Ace) of (?:clubs|diamonds|hearts|spades)$/u
const categoryName = /^(?:High card|One pair|Two pair|Three of a kind|Straight|Flush|Full house|Four of a kind|Straight flush)$/u
const roomUrl = /\/room\/[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/u

async function continueAs(page: Page, displayName: string) {
  await page.getByLabel('Display name').fill(displayName)
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
}

async function openRoom(host: Page, name: string, maxPlayers?: number) {
  await host.goto('/')
  await continueAs(host, name)
  if (maxPlayers !== undefined) await host.getByLabel('Max players').selectOption(String(maxPlayers))
  await host.getByRole('button', { name: 'Create room' }).click()
  await expect(host).toHaveURL(roomUrl)
  return host.url()
}

async function enterFromInvite(page: Page, invite: string, name: string, role: 'player' | 'watcher') {
  await page.goto(invite)
  await continueAs(page, name)
  await page.getByRole('button', { name: role === 'player' ? 'Join as player' : 'Watch', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Waiting room' })).toBeVisible()
}

async function actingGuest(players: readonly Page[]): Promise<Page> {
  let actor = -1
  await expect.poll(async () => {
    const turns = await Promise.all(players.map((page) => page.getByText('Your turn', { exact: true }).isVisible()))
    actor = turns.indexOf(true)
    return turns.filter(Boolean).length
  }).toBe(1)
  return players[actor]!
}

async function expectNoHorizontalScroll(page: Page) {
  const { width, scrollWidth } = await page.evaluate(() => ({
    width: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }))
  expect(scrollWidth).toBe(width)
}

async function readyAll(players: readonly Page[], maxPlayers = 8) {
  await Promise.all(players.map(async (player, index) => {
    await expect(player.getByRole('heading', { name: `Players ${players.length}/${maxPlayers}` })).toBeVisible()
    await player.getByRole('button', { name: index === 0 ? hostReady : playerReady, exact: true }).click()
  }))
}

async function startFlopOnHostTurn(host: Page, player: Page) {
  const invite = await openRoom(host, 'Sam')
  await enterFromInvite(player, invite, 'Lee', 'player')
  const players = [host, player]
  await readyAll(players)

  const button = await actingGuest(players)
  const bigBlind = button === host ? player : host
  const check = { name: 'Check', exact: true }
  await button.getByRole('button', { name: 'Call 5', exact: true }).click()
  await bigBlind.getByRole('button', check).click()
  await expect(host.getByRole('heading', { name: 'Hand 1 · Flop' })).toBeVisible()
  if (bigBlind === player) await player.getByRole('button', check).click()
  await expect(host.getByText('Your turn', { exact: true })).toBeVisible()
  return invite
}

async function interruptConnectionOnDemand(page: Page) {
  let transport: { client: WebSocketRoute; server: WebSocketRoute } | undefined
  await page.routeWebSocket((url) => url.pathname === '/socket.io/', (client) => {
    const server = client.connectToServer()
    client.onMessage((message) => {
      server.send(message)
      if (message === '5') transport = { client, server } // Engine.IO completed the WebSocket upgrade.
    })
  })
  return async () => {
    await expect.poll(() => transport !== undefined).toBe(true)
    await page.context().setOffline(true)
    await Promise.all([transport!.client.close(), transport!.server.close()])
  }
}

test('guests can join or watch a public room from the live home list', async ({ openGuest }) => {
  const [host, player, watcher] = await Promise.all([openGuest(), openGuest(), openGuest()] as const)
  await Promise.all([host.goto('/'), player.goto('/'), watcher.goto('/')])
  await continueAs(host, 'Sam')
  await expect(host.getByLabel('Room visibility')).toHaveValue('private')
  await host.getByLabel('Room visibility').selectOption('public')
  await host.getByRole('button', { name: 'Create room' }).click()
  await expect(host).toHaveURL(roomUrl)
  const invite = host.url()
  const code = new URL(invite).pathname.split('/').at(-1)!
  const listing = (page: Page) => page.getByRole('region', { name: 'Public rooms' }).getByRole('listitem').filter({ hasText: code })

  await expect(player.getByLabel('Display name')).toBeEnabled()
  await expect(player.getByRole('region', { name: 'Public rooms' })).toHaveCount(0)
  await expect(player.getByRole('button', { name: 'Create room' })).toHaveCount(0)
  await expect(player.getByRole('button', { name: 'Open room' })).toHaveCount(0)
  await host.getByRole('button', { name: hostReady, exact: true }).click()
  await expect(host.getByRole('button', { name: 'Mark not ready' })).toBeVisible()
  await continueAs(player, 'Lee')
  await expect(listing(player)).toContainText('Sam’s table')
  await listing(player).getByRole('button', { name: 'Join' }).click()
  await expect(player).toHaveURL(invite)
  await expect(player.getByRole('heading', { name: 'Players 2/8' })).toBeVisible()
  await expect(player.getByRole('listitem').filter({ hasText: 'Sam' }).getByText('Ready', { exact: true })).toBeVisible()
  await expect(player.getByLabel('Room visibility')).toHaveCount(0)
  await continueAs(watcher, 'Alex')
  await expect(listing(watcher)).toContainText('2/8 seats taken or reserved')

  await host.getByLabel('Room visibility').selectOption('private')
  await expect(listing(watcher)).toHaveCount(0)
  await expect(player.getByText('Private room', { exact: true })).toBeVisible()
  await host.getByLabel('Room visibility').selectOption('public')
  await listing(watcher).getByRole('button', { name: 'Watch' }).click()
  await expect(watcher).toHaveURL(invite)
  await expect(watcher.getByText('You’re watching this room.')).toBeVisible()

  player.once('dialog', (dialog) => dialog.accept())
  await player.getByRole('button', { name: 'Leave room' }).click()
  await expect(player).toHaveURL(new URL('/', invite).href)
  await expect(listing(player)).toContainText('1/8 seats taken or reserved')
})

test('an invite refreshes after another guest joins the last open seat', async ({ openGuest }) => {
  const [host, first, second] = await Promise.all([openGuest(), openGuest(), openGuest()] as const)
  const invite = await openRoom(host, 'Sam')
  for (let count = 2; count <= 7; count++) {
    await host.getByRole('button', { name: 'Add bot', exact: true }).click()
    await expect(host.getByRole('heading', { name: `Players ${count}/8` })).toBeVisible()
  }
  await Promise.all([first.goto(invite), second.goto(invite)])
  await Promise.all([continueAs(first, 'Lee'), continueAs(second, 'Alex')])
  const join = (page: Page) => page.getByRole('button', { name: 'Join as player' })
  await expect(join(second)).toBeEnabled()
  await expect(second.getByText('7 of 8 seats filled.')).toBeVisible()

  await join(first).click()
  await expect(first.getByRole('heading', { name: 'Players 8/8' })).toBeVisible()
  await expect(join(second)).toBeEnabled()
  await join(second).click()

  await expect(second.getByRole('alert')).toHaveText('All seats are taken or reserved. You can still watch.')
  await expect(second.getByText('8 of 8 seats filled.')).toBeVisible()
  await expect(join(second)).toBeDisabled()
  await second.getByRole('button', { name: 'Watch', exact: true }).click()
  await expect(second.getByText('You’re watching this room.')).toBeVisible()
})

test('a host can resize a public lobby, dropping only extra bots', async ({ openGuest }) => {
  const [host, first, second, visitor] = await Promise.all([openGuest(), openGuest(), openGuest(), openGuest()] as const)
  await host.goto('/')
  await continueAs(host, 'Sam')
  await host.getByLabel('Room visibility').selectOption('public')
  await host.getByLabel('Max players').selectOption('5')
  await host.getByRole('button', { name: 'Create room' }).click()
  await expect(host).toHaveURL(roomUrl)
  const invite = host.url()
  const code = new URL(invite).pathname.split('/').at(-1)!
  await Promise.all([enterFromInvite(first, invite, 'Lee', 'player'), enterFromInvite(second, invite, 'Alex', 'player')])
  await visitor.goto('/')
  await continueAs(visitor, 'Jo')
  const listing = visitor.getByRole('region', { name: 'Public rooms' }).getByRole('listitem').filter({ hasText: code })
  await expect(listing).toContainText('3/5 seats taken or reserved')

  const addBot = host.getByRole('button', { name: 'Add bot' })
  await addBot.click()
  await expect(host.getByRole('heading', { name: 'Players 4/5' })).toBeVisible()
  await addBot.click()
  await expect(addBot).toBeDisabled()
  await expect(listing).toContainText('5/5 seats taken or reserved')

  const limit = host.getByLabel('Max players')
  await expect(limit.locator('option[value="2"]')).toHaveCount(0)
  await expect(first.getByLabel('Max players')).toHaveCount(0)
  await limit.selectOption('3')
  await expect(first.getByRole('heading', { name: 'Players 3/3' })).toBeVisible()
  await expect(second.getByRole('heading', { name: 'Players 3/3' })).toBeVisible()
  await expect(host.getByRole('button', { name: /^Remove Bot/u })).toHaveCount(0)
  await expect(listing).toContainText('3/3 seats taken or reserved')
  await expect(listing.getByRole('button', { name: 'Join', exact: true })).toHaveCount(0)

  await visitor.goto(invite)
  await expect(visitor.getByText('3 of 3 seats filled.')).toBeVisible()
  const join = visitor.getByRole('button', { name: 'Join as player' })
  await expect(join).toBeDisabled()
  await limit.selectOption('4')
  await expect(host.getByRole('heading', { name: 'Players 3/4' })).toBeVisible()
  await visitor.getByRole('button', { name: 'Check again' }).click()
  await expect(visitor.getByText('3 of 4 seats filled.')).toBeVisible()
  await join.click()
  await expect(visitor.getByRole('heading', { name: 'Players 4/4' })).toBeVisible()
})

test('a room-code preview shows players and bots and refreshes after a takeover', async ({ openGuest }) => {
  const [host, first, second] = await Promise.all([
    openGuest(), openGuest(), openGuest({ viewport: { width: 320, height: 640 } }),
  ] as const)
  const invite = await openRoom(host, 'Sam')
  const addBot = host.getByRole('button', { name: 'Add bot', exact: true })
  await addBot.click()
  await expect(host.getByRole('button', { name: 'Remove Bot 1' })).toBeVisible()
  await Promise.all([first.goto(invite), second.goto('/')])
  await Promise.all([continueAs(first, 'Lee'), continueAs(second, 'Alex')])
  await second.getByLabel('Room code').fill(new URL(invite).pathname.split('/').at(-1)!)
  await second.getByRole('button', { name: 'Open room' }).click()
  const takeover = (page: Page) => page.getByRole('button', { name: 'Take over Bot 1' })
  const checkAgain = second.getByRole('button', { name: 'Check again' })
  const roster = second.getByRole('list', { name: 'Players', exact: true })
  await expect(roster.getByText('Sam', { exact: true })).toBeVisible()
  const bot = roster.getByRole('listitem').filter({ hasText: 'Bot 1' })
  await expect(bot.getByText('Bot', { exact: true })).toBeVisible()
  await expectNoHorizontalScroll(second)
  await expect(takeover(second)).toBeEnabled()
  await expect(checkAgain).toBeEnabled()

  await takeover(first).click()
  await expect(first.getByRole('heading', { name: 'Waiting room' })).toBeVisible()
  await expect(takeover(second)).toBeEnabled()
  await takeover(second).click()

  await expect(second.getByRole('alert')).toHaveText('That bot seat is no longer available.')
  await expect(roster.getByText('Lee', { exact: true })).toBeVisible()
  await expect(bot).toHaveCount(0)
  await expect(takeover(second)).toHaveCount(0)
  await expect(second.getByRole('button', { name: 'Join as player' })).toBeEnabled()
  await expect(second.getByRole('button', { name: 'Watch', exact: true })).toBeEnabled()

  await addBot.click()
  await expect(host.getByRole('heading', { name: 'Players 3/8' })).toBeVisible()
  await expect(takeover(second)).toHaveCount(0)
  await checkAgain.click()
  await expect(takeover(second)).toBeEnabled()
  await expect(roster.getByRole('listitem')).toHaveCount(3)
  await expect(bot).toBeVisible()
  await expect(second.getByRole('alert')).toHaveCount(0)
})

test('the table stays visible during reconnection and restores current play', async ({ openGuest }) => {
  const [host, player, watcher] = await Promise.all([openGuest(), openGuest(), openGuest()] as const)
  const interrupt = await interruptConnectionOnDemand(host)
  const invite = await startFlopOnHostTurn(host, player)
  const board = host.getByRole('group', { name: 'Community cards' }).getByRole('img')
  const hand = host.getByRole('region', { name: 'Your cards' }).getByRole('img')
  const check = host.getByRole('button', { name: 'Check', exact: true })
  await expect(board).toHaveCount(3)
  await expect(hand).toHaveCount(2)
  const communityCards = await board.evaluateAll((cards) => cards.map((card) => card.getAttribute('aria-label')))
  const privateCards = await hand.evaluateAll((cards) => cards.map((card) => card.getAttribute('aria-label')))

  await interrupt()
  const reconnecting = host.getByRole('status').filter({ hasText: 'Connection lost. Reconnecting…' })
  await expect(reconnecting).toBeVisible()
  await expect(board).toHaveCount(3)
  expect(await board.evaluateAll((cards) => cards.map((card) => card.getAttribute('aria-label')))).toEqual(communityCards)
  await expect(hand).toHaveCount(0)
  await expect(check).toBeDisabled()
  const enabledButtons = host.getByRole('button').and(host.locator('button:enabled'))
  await expect(enabledButtons).toHaveCount(1)
  await expect(enabledButtons).toHaveAccessibleName('Poker hand rankings')
  await expect(player.getByText('Waiting for Sam to reconnect')).toBeVisible()

  await watcher.goto(invite)
  await continueAs(watcher, 'Alex')
  await watcher.getByRole('button', { name: 'Watch', exact: true }).click()
  await expect(player.getByText('1 spectator', { exact: true })).toBeVisible()
  await expect(host.getByText('0 spectators', { exact: true })).toBeVisible()

  await host.context().setOffline(false)
  await expect(reconnecting).toHaveCount(0)
  await expect(host.getByText('1 spectator', { exact: true })).toBeVisible()
  await expect(check).toBeEnabled()
  await expect(hand).toHaveCount(2)
  expect(await hand.evaluateAll((cards) => cards.map((card) => card.getAttribute('aria-label')))).toEqual(privateCards)
  await check.click()
  await expect(player.getByText('Your turn', { exact: true })).toBeVisible()
  await expect(host.getByText('Sam checked.')).toBeVisible()
})

test('a rejected reconnect credential clears the old table and private cards', async ({ openGuest }) => {
  const [host, player] = await Promise.all([openGuest(), openGuest()] as const)
  const interrupt = await interruptConnectionOnDemand(host)
  await startFlopOnHostTurn(host, player)
  const hand = host.getByRole('region', { name: 'Your cards' })
  await expect(hand.getByRole('img')).toHaveCount(2)
  await interrupt()
  await expect(host.getByText('Connection lost. Reconnecting…')).toBeVisible()

  // Present an unrecognized credential to get the same session response as an expired seat.
  await host.route((url) => url.pathname === '/socket.io/' && url.searchParams.get('transport') === 'polling', async (route) => {
    const payload = route.request().postData()
    if (payload?.startsWith('40{"reconnectCredential":')) {
      await route.continue({ postData: `40${JSON.stringify({ reconnectCredential: 'A'.repeat(43) })}` })
    } else {
      await route.continue()
    }
  })
  await host.context().setOffline(false)
  await expect(host.getByLabel('Display name')).toBeEnabled()
  await expect(host.getByRole('heading', { name: /^Hand \d+ · /u })).toHaveCount(0)
  await expect(hand).toHaveCount(0)
})

test('taking control in another tab clears the old private view', async ({ openGuest }) => {
  const [host, player] = await Promise.all([openGuest(), openGuest()] as const)
  const invite = await startFlopOnHostTurn(host, player)
  const privateHand = (page: Page) => page.getByRole('region', { name: 'Your cards' })
  await expect(privateHand(host).getByRole('img')).toHaveCount(2)

  const nextTab = await host.context().newPage()
  await nextTab.goto(invite)
  await expect(nextTab.getByRole('button', { name: 'Check', exact: true })).toBeEnabled()
  await expect(privateHand(nextTab).getByRole('img')).toHaveCount(2)
  await expect(host.getByText('This tab was disconnected. Reload to reconnect.')).toBeVisible()
  await expect(host.getByRole('heading', { name: /^Hand \d+ · /u })).toHaveCount(0)
  await expect(privateHand(host)).toHaveCount(0)
})

test('keyboard focus returns to the turn status across two betting turns', async ({ openGuest }) => {
  const [host, player] = await Promise.all([openGuest(), openGuest()] as const)
  await startFlopOnHostTurn(host, player)
  await host.setViewportSize({ width: 320, height: 640 })
  await host.reload()

  const turnStatus = host.getByRole('region', { name: /^Hand 1 · /u }).getByRole('status')
  const fold = host.getByRole('button', { name: 'Fold', exact: true })
  const check = host.getByRole('button', { name: 'Check', exact: true })
  await expect(turnStatus).toHaveText('Your turn')
  await host.keyboard.press('Tab')
  const help = host.getByRole('button', { name: 'Poker hand rankings' })
  await expect(help).toBeFocused()
  await host.keyboard.press('Enter')
  const rankings = host.getByRole('dialog', { name: 'Poker hand rankings' })
  await expect(rankings.getByRole('button', { name: 'Close' })).toBeFocused()
  const hands = rankings.getByRole('listitem')
  await expect(hands).toHaveCount(9)
  await expect(hands.first()).toContainText('Straight flush')
  await expect(hands.first()).toContainText('royal flush')
  await expect(hands.last()).toContainText('High card')
  await expect(rankings.getByRole('group', { name: / example$/u })).toHaveCount(9)
  await expect(rankings.getByRole('img')).toHaveCount(45)
  const pair = rankings.getByRole('group', { name: 'One pair example' })
  const nineOfClubs = pair.getByRole('img', { name: '9 of clubs', exact: true })
  const nineOfDiamonds = pair.getByRole('img', { name: '9 of diamonds', exact: true })
  await expect(nineOfClubs).toHaveAccessibleDescription('Defines the rank')
  await expect(nineOfClubs).toHaveCSS('border-top-color', 'rgb(18, 101, 79)')
  await expect(nineOfDiamonds).toHaveCSS('border-top-color', 'rgb(18, 101, 79)')
  const kicker = pair.getByRole('img', { name: 'Ace of spades', exact: true })
  await expect(kicker).toHaveAccessibleDescription('Kicker')
  await expect(kicker).toHaveCSS('background-color', 'rgb(244, 246, 245)')
  expect(await rankings.evaluate((dialog) => dialog.scrollWidth)).toBe(await rankings.evaluate((dialog) => dialog.clientWidth))
  await host.keyboard.press('Escape')
  await expect(rankings).toBeHidden()
  await expect(help).toBeFocused()
  await host.keyboard.press('Tab')
  await expect(fold).toBeFocused()
  await host.keyboard.press('Tab')
  await expect(check).toBeFocused()
  await host.keyboard.press('Enter')
  await expect(turnStatus).toHaveText('Lee to act')
  await expect(turnStatus).toBeFocused()
  await expect(turnStatus).toHaveCSS('outline-style', 'solid')
  await expect(check).toHaveCount(0)

  await player.getByRole('button', { name: 'Check', exact: true }).click()
  await expect(turnStatus).toHaveText('Your turn')
  await expect(turnStatus).toBeFocused()
  await expect(fold).toBeEnabled()
  await host.keyboard.press('Tab')
  await expect(fold).toBeFocused()
  await host.keyboard.press('Tab')
  await expect(check).toBeFocused()
  await host.keyboard.press('Tab')
  await expect(host.getByRole('button', { name: /^All in ·/u })).toBeFocused()
  await host.keyboard.press('Tab')
  const betInput = host.getByLabel('Bet to')
  await expect(betInput).toBeFocused()
  const shortcuts = host.getByRole('group', { name: 'Wager shortcuts' })
  await expect(betInput).toHaveValue('10')
  await shortcuts.getByRole('button', { name: '+10', exact: true }).click()
  await expect(betInput).toHaveValue('20')
  const addFifty = shortcuts.getByRole('button', { name: '+50', exact: true })
  await addFifty.click()
  await expect(betInput).toHaveValue('70')
  const maximum = Number(await betInput.getAttribute('max'))
  await betInput.fill(String(maximum - 1))
  await addFifty.click()
  await expect(betInput).toHaveValue(String(maximum))
  await expect(addFifty).toBeDisabled()
  await expect(turnStatus).toHaveText('Your turn')

  await betInput.fill('70')
  await betInput.press('Enter')
  await expect(host.getByText('Sam bet 70.', { exact: true })).toBeVisible()
  await expect(turnStatus).toHaveText('Lee to act')
  await expect(turnStatus).toBeFocused()
})

test('only newly dealt cards animate and reduced motion skips the animation', async ({ openGuest }) => {
  const [host, player] = await Promise.all([openGuest(), openGuest({ reducedMotion: 'reduce' })] as const)
  for (const page of [host, player]) {
    await page.addInitScript(() => {
      const animate = Element.prototype.animate
      Element.prototype.animate = function (keyframes, options) {
        if (this.matches('.playing-card')) {
          const { dataset } = document.documentElement
          const key = this.closest('[aria-label="Community cards"]') ? 'boardDeals' : 'privateDeals'
          dataset[key] = String(Number(dataset[key] ?? 0) + 1)
        }
        return animate.call(this, keyframes, options)
      }
    })
  }

  const invite = await openRoom(host, 'Sam')
  await enterFromInvite(player, invite, 'Lee', 'player')
  await readyAll([host, player])
  const button = await actingGuest([host, player])
  const bigBlind = button === host ? player : host
  const check = { name: 'Check', exact: true }
  const hostMotion = host.locator('html')
  await expect(hostMotion).toHaveAttribute('data-private-deals', '2')
  await button.getByRole('button', { name: 'Call 5', exact: true }).click()
  await bigBlind.getByRole('button', check).click()

  for (const [street, cards] of [['Flop', '3'], ['Turn', '4'], ['River', '5']] as const) {
    await expect(host.getByRole('heading', { name: `Hand 1 · ${street}` })).toBeVisible()
    await expect(hostMotion).toHaveAttribute('data-board-deals', cards)
    await bigBlind.getByRole('button', check).click()
    await button.getByRole('button', check).click()
  }

  await expect(host.getByRole('heading', { name: 'Hand result' })).toBeVisible()
  await expect(hostMotion).toHaveAttribute('data-board-deals', '5')
  await expect(hostMotion).toHaveAttribute('data-private-deals', '2')
  await host.getByRole('button', { name: 'Deal next hand' }).click()
  await expect(hostMotion).toHaveAttribute('data-private-deals', '4')
  await expect(player.getByRole('heading', { name: 'Hand 2 · Preflop' })).toBeVisible()
  await expect(player.locator('html[data-private-deals], html[data-board-deals]')).toHaveCount(0)
})

test('a host can fill a seat with a bot and play a hand while a guest watches', async ({ openGuest }) => {
  const [host, watcher] = await Promise.all([openGuest(), openGuest()] as const)
  const invite = await openRoom(host, 'Sam')
  await enterFromInvite(watcher, invite, 'Alex', 'watcher')

  const addBot = host.getByRole('button', { name: 'Add bot' })
  const removeBot = host.getByRole('button', { name: 'Remove Bot 1' })
  await addBot.click()
  await expect(watcher.getByRole('listitem').filter({ hasText: 'Bot 1' })).toContainText('Ready')
  await expect(watcher.getByRole('button', { name: 'Add bot' })).toHaveCount(0)
  await removeBot.click()
  await host.getByRole('button', { name: hostReady, exact: true }).click()
  await expect(host.getByRole('button', { name: 'Mark not ready' })).toBeVisible()
  await addBot.click()

  await expect(host.getByRole('heading', { name: 'Hand 1 · Preflop' })).toBeVisible()
  const hostSeat = host.getByRole('listitem').filter({ hasText: 'Sam' })
  if (await hostSeat.getByText('Dealer', { exact: true }).isVisible()) {
    await host.getByRole('button', { name: 'Call 5', exact: true }).click()
  }
  await expect(watcher.getByText(/^Bot 1 (checked|called|folded|raised)/u)).toBeVisible()
  await expect(watcher.getByRole('region', { name: 'Your cards' })).toHaveCount(0)

  const result = host.getByRole('heading', { name: 'Hand result' })
  const fold = host.getByRole('button', { name: 'Fold', exact: true })
  await expect(result.or(fold)).toBeVisible()
  if (await fold.isVisible()) await fold.click()

  await expect(watcher.getByRole('heading', { name: 'Hand result' })).toBeVisible()
  await host.getByRole('button', { name: 'Deal next hand' }).click()
  await expect(watcher.getByRole('heading', { name: 'Hand 2 · Preflop' })).toBeVisible()
})

test('players replace a disconnected seat and a guest takes it over at the next hand', async ({ openGuest }) => {
  const players = await Promise.all([openGuest(), openGuest(), openGuest()] as const)
  const watcher = await openGuest()
  const [host, second, third] = players
  const invite = await openRoom(host, 'Sam')
  await enterFromInvite(second, invite, 'Lee', 'player')
  await enterFromInvite(third, invite, 'Jess', 'player')
  await enterFromInvite(watcher, invite, 'Alex', 'watcher')
  await readyAll(players)

  const disconnected = await actingGuest(players)
  const remaining = players.filter((page) => page !== disconnected)
  const [proposer, voter] = remaining as [Page, Page]
  await disconnected.goto('about:blank')
  await proposer.getByRole('button', { name: /^Replace .+ with a bot$/u }).click()
  await expect(watcher.getByText('1 of 2 players approved.', { exact: false })).toBeVisible()
  await expect(watcher.getByRole('button', { name: 'Approve replacement' })).toHaveCount(0)
  await voter.getByRole('button', { name: 'Approve replacement' }).click()

  await watcher.getByRole('button', { name: 'Reserve Bot 1' }).click()
  await expect(watcher.getByText(/You’ve reserved Bot 1/u)).toBeVisible()
  const privateHand = watcher.getByRole('region', { name: 'Your cards' })
  await expect(privateHand).toHaveCount(0)

  const first = await actingGuest(remaining)
  const last = first === proposer ? voter : proposer
  await first.getByRole('button', { name: 'Fold', exact: true }).click()
  const lastFold = last.getByRole('button', { name: 'Fold', exact: true })
  await expect(lastFold.or(last.getByRole('heading', { name: 'Hand result' }))).toBeVisible()
  if (await lastFold.isVisible()) await lastFold.click()

  await expect(watcher.getByRole('heading', { name: 'Hand result' })).toBeVisible()
  await expect(watcher.getByRole('listitem').filter({ hasText: 'Alex' })).toContainText('(you)')
  await expect(privateHand).toHaveCount(0)
  await watcher.getByRole('button', { name: 'Deal next hand' }).click()
  await expect(privateHand.getByRole('img', { name: cardName })).toHaveCount(2)
})

test('replacement votes identify two players named Sam by seat', async ({ openGuest }) => {
  const [host, first, second, voter] = await Promise.all([openGuest(), openGuest(), openGuest(), openGuest()] as const)
  const invite = await openRoom(host, 'Lee')
  await enterFromInvite(first, invite, 'Sam', 'player')
  await enterFromInvite(second, invite, 'Sam', 'player')
  await enterFromInvite(voter, invite, 'Jess', 'player')

  const roster = host.getByRole('region', { name: 'Players 4/8' })
  await expect(roster.getByText('Sam (Seat 2)', { exact: true })).toBeVisible()
  await expect(roster.getByText('Sam (Seat 3)', { exact: true })).toBeVisible()
  await Promise.all([first.goto('about:blank'), second.goto('about:blank')])

  const vote = (page: Page) => page.getByRole('region', { name: 'Replace a disconnected player' })
  await expect(vote(host).getByRole('button', { name: 'Replace Sam (Seat 2) with a bot' })).toBeEnabled()
  await vote(host).getByRole('button', { name: 'Replace Sam (Seat 3) with a bot' }).click()
  await expect(vote(voter).getByRole('status')).toHaveText('Replace Sam (Seat 3) with a bot? 1 of 2 players approved.')
  await vote(voter).getByRole('button', { name: 'Approve replacement' }).click()
  await expect(roster.getByRole('listitem').filter({ hasText: 'Bot 1' })).toBeVisible()
  await expect(roster.getByRole('listitem').filter({ hasText: 'Sam' })).toContainText('Disconnected')

  await second.goto(invite)
  await expect(second.getByText('You’re watching this room.')).toBeVisible()
})

test('payouts identify two players named Sam by seat', async ({ openGuest }) => {
  const [host, player, watcher] = await Promise.all([openGuest(), openGuest(), openGuest()] as const)
  const invite = await openRoom(host, 'Sam')
  await enterFromInvite(player, invite, 'Sam', 'player')
  await enterFromInvite(watcher, invite, 'Alex', 'watcher')
  const players = [host, player]
  await readyAll(players)

  const roster = watcher.getByRole('region', { name: 'Players', exact: true })
  await expect(roster.getByText('Sam (Seat 1)', { exact: true })).toBeVisible()
  await expect(roster.getByText('Sam (Seat 2)', { exact: true })).toBeVisible()
  const payouts = watcher.getByRole('list', { name: 'Payouts' })
  const winners = new Set<number>()
  for (const handId of [1, 2]) {
    const actor = await actingGuest(players)
    const winner = actor === host ? player : host
    const seatNumber = players.indexOf(winner) + 1
    winners.add(seatNumber)
    await actor.getByRole('button', { name: 'Fold', exact: true }).click()
    await expect(payouts).toContainText(`Sam (Seat ${seatNumber}) receives 10`)
    await expect(watcher.getByText(`5 uncalled chips returned to Sam (Seat ${seatNumber}).`, { exact: true })).toBeVisible()
    if (handId === 1) await winner.getByRole('button', { name: 'Deal next hand' }).click()
  }
  expect(winners).toEqual(new Set([1, 2]))
})

test('a guest reserves an open seat from an invite and gets chips after payouts', async ({ openGuest }) => {
  const [host, other, newcomer] = await Promise.all([openGuest(), openGuest(), openGuest()] as const)
  const invite = await openRoom(host, 'Sam')
  await enterFromInvite(other, invite, 'Lee', 'player')
  await readyAll([host, other])
  await expect(host.getByRole('heading', { name: 'Hand 1 · Preflop' })).toBeVisible()

  await newcomer.goto(invite)
  await continueAs(newcomer, 'Alex')
  await newcomer.getByRole('button', { name: 'Reserve open seat' }).click()
  await expect(newcomer.getByRole('status').filter({ hasText: 'Seat reserved.' })).toContainText('1,000 chips')
  const privateHand = newcomer.getByRole('region', { name: 'Your cards' })
  await expect(privateHand).toHaveCount(0)

  const actor = await actingGuest([host, other])
  await actor.getByRole('button', { name: 'Fold', exact: true }).click()
  const roster = newcomer.getByRole('region', { name: 'Players', exact: true })
  await expect(roster.getByRole('listitem').filter({ hasText: 'Alex' })).toContainText('1,000 chips')
  await expect(newcomer.getByRole('region', { name: 'Late arrivals' })).toContainText('Joined with 1,000 chips after hand 1')
  await expect(privateHand).toHaveCount(0)
  await newcomer.getByRole('button', { name: 'Deal next hand' }).click()
  await expect(newcomer.getByRole('heading', { name: 'Hand 2 · Preflop' })).toBeVisible()
  await expect(privateHand.getByRole('img', { name: cardName })).toHaveCount(2)
})

test('two players deal again and finish the match while a third browser watches', async ({ openGuest }) => {
  const [host, player, watcher] = await Promise.all([openGuest(), openGuest(), openGuest()] as const)

  await host.goto('/')
  const guestName = host.getByLabel('Display name')
  const continueButton = host.getByRole('button', { name: 'Continue', exact: true })
  await expect(guestName).toBeEnabled()
  await host.keyboard.press('Tab')
  await expect(host.getByRole('button', { name: 'Poker hand rankings' })).toBeFocused()
  await host.keyboard.press('Tab')
  await expect(guestName).toBeFocused()
  await host.keyboard.type('Sam')
  await host.keyboard.press('Tab')
  await expect(continueButton).toBeFocused()
  await expect(continueButton).toHaveCSS('outline-style', 'solid')
  await host.keyboard.press('Enter')
  await host.getByRole('button', { name: 'Create room' }).click()
  await expect(host).toHaveURL(roomUrl)
  const invite = host.url()
  const code = new URL(invite).pathname.slice('/room/'.length)

  await player.goto('/')
  await continueAs(player, 'Lee')
  await player.getByLabel('Room code').fill(code.toLowerCase())
  await player.getByRole('button', { name: 'Open room' }).click()
  await player.getByRole('button', { name: 'Join as player' }).click()
  await expect(player.getByRole('heading', { name: 'Waiting room' })).toBeVisible()

  await watcher.setViewportSize({ width: 320, height: 640 })
  await watcher.goto(invite)
  await continueAs(watcher, 'Alex')
  await watcher.getByRole('button', { name: 'Watch', exact: true }).click()
  await expect(watcher.getByText('You’re watching this room.')).toBeVisible()
  await expect(watcher.getByText('1 spectator')).toBeVisible()
  await expect(watcher.getByRole('listitem')).toHaveCount(2)
  await expect(watcher.getByRole('button', { name: /ready up$/iu })).toHaveCount(0)
  await expectNoHorizontalScroll(watcher)

  await player.reload()
  await expect(player.getByRole('listitem').filter({ hasText: 'Lee' })).toContainText('(you)')
  await expect(player.getByRole('button', { name: hostReady, exact: true })).toHaveCount(0)
  await player.getByRole('button', { name: playerReady, exact: true }).click()
  await expect(host.getByRole('listitem').filter({ hasText: 'Lee' }).getByText('Ready', { exact: true })).toBeVisible()

  const confirm = host.getByRole('button', { name: hostReady, exact: true })
  const matchSettings = (page: Page) => page.getByRole('region', { name: 'Match settings' })
  const stackField = host.getByLabel('Starting stack', { exact: true })
  const smallBlindField = host.getByLabel('Small blind', { exact: true })
  const bigBlindField = host.getByLabel('Big blind', { exact: true })
  await expect(matchSettings(host).getByText('Starting chips per player')).toHaveCount(0)
  await expect(matchSettings(host).getByRole('button', { name: 'Save settings' })).toHaveCount(0)
  await stackField.fill('1500')
  await expect(matchSettings(watcher).getByText('1,500', { exact: true })).toBeVisible()
  await expect(stackField).toBeFocused()
  await bigBlindField.fill('15')
  await expect(matchSettings(player).getByText('5 / 15', { exact: true })).toBeVisible()
  await smallBlindField.fill('15')
  await confirm.click()
  await expect(host.getByRole('alert')).toHaveText('The small blind must be lower than the big blind.')
  await expect(watcher.getByRole('heading', { name: 'Waiting room' })).toBeVisible()
  await expect(matchSettings(watcher).getByText('5 / 15', { exact: true })).toBeVisible()

  await smallBlindField.fill('10')
  await bigBlindField.fill('20')
  await confirm.click()
  for (const page of [host, player, watcher]) {
    await expect(page.getByRole('heading', { name: 'Hand 1 · Preflop', level: 1 })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Poker table' })).toHaveCount(0)
    await expect(page.getByText('Blinds 10 / 20', { exact: true })).toBeVisible()
    await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  }
  const call = { name: 'Call 10', exact: true }
  const button = await actingGuest([host, player])
  const bigBlind = button === host ? player : host
  for (const page of [host, player]) {
    const privateHand = page.getByRole('region', { name: 'Your cards' })
    await expect(privateHand.getByRole('img', { name: cardName })).toHaveCount(2)
    await expect(privateHand.getByText(categoryName)).toHaveCount(0)
    await expectNoHorizontalScroll(page)
  }
  await expect(watcher.getByRole('region', { name: 'Your cards' })).toHaveCount(0)
  await expect(watcher.getByRole('button', { name: 'Fold', exact: true })).toHaveCount(0)
  const callButton = button.getByRole('button', call)
  await expect(callButton).toBeEnabled()
  await callButton.press('Enter')

  await bigBlind.reload()
  await bigBlind.getByRole('button', { name: 'Check', exact: true }).click()
  await expect(watcher.getByRole('group', { name: 'Community cards' }).getByRole('img')).toHaveCount(3)
  for (const page of [host, player]) {
    await expect(page.getByRole('region', { name: 'Your cards' }).getByText(categoryName)).toBeVisible()
  }
  const betInput = bigBlind.getByLabel('Bet to', { exact: true })
  await betInput.fill('25')
  await betInput.press('Enter')
  await button.getByRole('button', { name: 'Fold', exact: true }).click()
  for (const page of [host, player, watcher]) {
    await expect(page.getByRole('heading', { name: 'Hand result' })).toBeVisible()
    await expect(page.getByText('Main pot · 40 chips')).toBeVisible()
    await expect(page.getByText(/25 uncalled chips returned/u)).toBeVisible()
    await expect(page.getByRole('list', { name: 'Revealed hands' })).toHaveCount(0)
  }
  await expectNoHorizontalScroll(watcher)

  await expect(watcher.getByRole('button', { name: 'Deal next hand' })).toHaveCount(0)
  await bigBlind.getByRole('button', { name: 'Deal next hand' }).click()
  await expect(watcher.getByRole('heading', { name: 'Hand 2 · Preflop' })).toBeVisible()
  bigBlind.once('dialog', (dialog) => dialog.accept())
  await bigBlind.getByRole('button', { name: 'Leave room' }).click()
  await expect(bigBlind).toHaveURL('/')
  for (const page of [button, watcher]) {
    await expect(page.getByRole('heading', { name: 'Match complete' })).toBeVisible()
    await expect(page.getByText(/wins the match!/u)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Deal next hand' })).toHaveCount(0)
  }
})

test('a mobile spectator sees the main pot and side pot from a three-way all-in', async ({ openGuest }) => {
  const players = await Promise.all([openGuest(), openGuest(), openGuest()] as const)
  const [host, second, third] = players
  const watcher = await openGuest(devices['Pixel 7'])
  const names = ['Sam', 'Lee', 'Jess'] as const
  const invite = await openRoom(host, names[0])
  await enterFromInvite(second, invite, names[1], 'player')
  await enterFromInvite(third, invite, names[2], 'player')
  await enterFromInvite(watcher, invite, 'Alex', 'watcher')
  await readyAll(players)

  const fold = { name: 'Fold', exact: true }
  const button = await actingGuest(players)
  await button.getByRole('button', fold).click()
  const shortStack = await actingGuest(players.filter((player) => player !== button))
  await shortStack.getByRole('button', fold).click()
  await expect(watcher.getByText('Main pot · 10 chips')).toBeVisible()
  await host.getByRole('button', { name: 'Deal next hand' }).click()

  await expect(shortStack.getByText('Your turn', { exact: true })).toBeVisible()
  await shortStack.getByRole('button', { name: 'All in · 995 total' }).click()
  const bigStack = players.find((player) => player !== button && player !== shortStack)!
  await bigStack.getByRole('button', { name: 'All in · 1,005 total' }).click()
  await button.getByRole('button', { name: 'All in · 1,000 total' }).click()

  const shortName = names[players.indexOf(shortStack)]
  const payouts = watcher.getByRole('list', { name: 'Payouts' })
  await expect(watcher.getByRole('heading', { name: 'Hand 2 · River' })).toBeVisible()
  await expect(watcher.getByRole('group', { name: 'Community cards' }).getByRole('img', { name: cardName })).toHaveCount(5)
  await expect(watcher.getByRole('list', { name: 'Revealed hands' }).getByRole('img', { name: cardName })).toHaveCount(6)
  await expect(watcher.getByRole('region', { name: 'Your cards' })).toHaveCount(0)
  const potRows = payouts.getByRole('listitem')
  await expect(potRows).toHaveCount(2)
  await expect(potRows.first()).toContainText('Main pot · 2,985 chips')
  await expect(potRows.last()).toContainText('Side pot 1 · 10 chips')
  await expect(potRows.last()).not.toContainText(shortName!)
  await expect(watcher.getByText(/5 uncalled chips returned to /u)).toBeVisible()
  const awards = await potRows.allTextContents()
  for (const player of players) {
    await expect(player.getByRole('list', { name: 'Payouts' }).getByRole('listitem')).toHaveText(awards)
  }
  await expectNoHorizontalScroll(watcher)
  await expectNoHorizontalScroll(host)
})

test('sixteen guests can take seats and an extra guest can watch the full table', async ({ openGuest }) => {
  test.setTimeout(60_000)
  const [host, watcher, guests] = await Promise.all([
    openGuest({ viewport: { width: 320, height: 640 } }),
    openGuest({ viewport: { width: 320, height: 640 } }),
    Promise.all(Array.from({ length: 15 }, () => openGuest())),
  ] as const)
  const invite = await openRoom(host, 'Host', 16)
  await Promise.all(guests.map((guest, index) => enterFromInvite(guest, invite, 'Guest ' + (index + 1), 'player')))
  await watcher.goto(invite)
  await continueAs(watcher, 'Extra guest')
  await expect(watcher.getByText('All seats are taken. You can still watch.')).toBeVisible()
  await expect(watcher.getByRole('button', { name: 'Join as player' })).toBeDisabled()
  await watcher.getByRole('button', { name: 'Watch', exact: true }).click()
  await expect(watcher.getByRole('heading', { name: 'Players 16/16' })).toBeVisible()
  await expect(watcher.getByRole('button', { name: 'Take a seat' })).toHaveCount(0)

  const players = [host, ...guests]
  await readyAll(players, 16)
  await expect(watcher.getByRole('region', { name: 'Players' }).getByRole('listitem')).toHaveCount(16)
  for (const page of players) {
    await expect(page.getByRole('region', { name: 'Your cards' }).getByRole('img', { name: cardName })).toHaveCount(2)
  }
  const actor = await actingGuest(players)
  await actor.getByRole('button', { name: 'Fold', exact: true }).click()
  const folded = watcher.getByRole('listitem').filter({ has: watcher.getByText('Folded', { exact: true }) })
  await expect(folded).toHaveCount(1)
  await expect(folded).toHaveCSS('background-color', 'rgb(244, 246, 245)')
  await expect(watcher.getByRole('region', { name: 'Your cards' })).toHaveCount(0)
  await expectNoHorizontalScroll(watcher)
  await expectNoHorizontalScroll(host)
})
