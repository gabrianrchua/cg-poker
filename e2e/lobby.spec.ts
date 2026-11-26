import { expect, test, type Page } from '@playwright/test'

async function continueAs(page: Page, displayName: string) {
  await page.getByLabel('Display name').fill(displayName)
  await page.getByRole('button', { name: 'Continue as guest' }).click()
}

test('two players confirm settings and lock their room while a third browser watches', async ({ browser, baseURL }) => {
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
    const lockSeats = host.getByRole('button', { name: 'Lock seats' })
    await expect(lockSeats).toBeDisabled()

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
    await expect(lockSeats).toBeEnabled()
    await host.getByLabel('Starting stack', { exact: true }).fill('1500')
    await host.getByLabel('Small blind', { exact: true }).fill('10')
    await host.getByLabel('Big blind', { exact: true }).fill('20')
    await host.getByRole('button', { name: 'Save settings' }).click()
    await expect(watcher.getByText('10 / 20', { exact: true })).toBeVisible()
    await expect(lockSeats).toBeDisabled()
    await expect(player.getByRole('button', { name: 'Lock seats' })).toHaveCount(0)

    await player.reload()
    await expect(player.getByRole('listitem').filter({ hasText: 'Lee' })).toContainText('(you)')
    await host.getByRole('button', { name: readyButton }).click()
    await player.getByRole('button', { name: readyButton }).click()
    await expect(lockSeats).toBeEnabled()
    await lockSeats.click()
    for (const page of [host, player, watcher]) {
      await expect(page.getByRole('heading', { name: 'Lobby locked' })).toBeVisible()
    }
    await expect(watcher.getByRole('button', { name: 'Take a seat' })).toHaveCount(0)
  } finally {
    await Promise.all(contexts.map((context) => context.close()))
  }
})
