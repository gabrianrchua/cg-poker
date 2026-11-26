import { expect, test, type Page } from '@playwright/test'

async function continueAs(page: Page, displayName: string) {
  await page.getByLabel('Display name').fill(displayName)
  await page.getByRole('button', { name: 'Continue as guest' }).click()
}

test('two players deal again and finish the match while a third browser watches', async ({ browser, baseURL }) => {
  const contexts = await Promise.all([
    browser.newContext({ baseURL }),
    browser.newContext({ baseURL }),
    browser.newContext({ baseURL }),
  ] as const)
  const [hostContext, playerContext, watcherContext] = contexts
  const [host, player, watcher] = await Promise.all([
    hostContext.newPage(), playerContext.newPage(), watcherContext.newPage(),
  ] as const)

  try {
    await host.goto('/')
    await continueAs(host, 'Sam')
    await host.getByRole('button', { name: 'Create room' }).click()
    await expect(host).toHaveURL(/\/room\/[A-Z2-9]{8}$/u)
    const invite = host.url()
    const code = new URL(invite).pathname.slice('/room/'.length)
    const deal = host.getByRole('button', { name: 'Deal first hand' })
    await expect(deal).toBeDisabled()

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
    await expect(watcher.getByRole('button', { name: 'Confirm settings and ready up' })).toHaveCount(0)
    expect(await watcher.evaluate(() => document.documentElement.scrollWidth)).toBe(320)

    const readyButton = 'Confirm settings and ready up'
    await host.getByRole('button', { name: readyButton }).click()
    await player.getByRole('button', { name: readyButton }).click()
    await expect(deal).toBeEnabled()
    await host.getByLabel('Starting stack', { exact: true }).fill('1500')
    await host.getByLabel('Small blind', { exact: true }).fill('10')
    await host.getByLabel('Big blind', { exact: true }).fill('20')
    await host.getByRole('button', { name: 'Save settings' }).click()
    await expect(watcher.getByText('10 / 20', { exact: true })).toBeVisible()
    await expect(deal).toBeDisabled()
    await expect(player.getByRole('button', { name: 'Deal first hand' })).toHaveCount(0)

    await player.reload()
    await expect(player.getByRole('listitem').filter({ hasText: 'Lee' })).toContainText('(you)')
    await host.getByRole('button', { name: readyButton }).click()
    await player.getByRole('button', { name: readyButton }).click()
    await expect(deal).toBeEnabled()
    await deal.click()
    for (const page of [host, player, watcher]) {
      await expect(page.getByRole('heading', { name: 'Poker table' })).toBeVisible()
    }
    const call = { name: 'Call 10', exact: true }
    const [button, bigBlind] = await host.getByRole('button', call).isVisible() ? [host, player] : [player, host]
    for (const page of [host, player]) {
      await expect(page.getByRole('region', { name: 'Your cards' }).getByRole('img')).toHaveCount(2)
    }
    await expect(watcher.getByRole('region', { name: 'Your cards' })).toHaveCount(0)
    await expect(watcher.getByRole('button', { name: 'Fold', exact: true })).toHaveCount(0)
    await button.getByRole('button', call).click()

    await bigBlind.reload()
    await bigBlind.getByRole('button', { name: 'Check', exact: true }).click()
    await expect(watcher.getByRole('group', { name: 'Community cards' }).getByRole('img')).toHaveCount(3)
    await bigBlind.getByLabel('Bet to', { exact: true }).fill('25')
    await bigBlind.getByRole('button', { name: 'Bet', exact: true }).click()
    await button.getByRole('button', { name: 'Fold', exact: true }).click()
    for (const page of [host, player, watcher]) {
      await expect(page.getByRole('heading', { name: 'Hand result' })).toBeVisible()
      await expect(page.getByText('Main pot · 40 chips')).toBeVisible()
      await expect(page.getByText(/25 uncalled chips returned/u)).toBeVisible()
      await expect(page.getByRole('list', { name: 'Revealed hands' })).toHaveCount(0)
    }
    expect(await watcher.evaluate(() => document.documentElement.scrollWidth)).toBe(320)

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
  } finally {
    await Promise.all(contexts.map((context) => context.close()))
  }
})
