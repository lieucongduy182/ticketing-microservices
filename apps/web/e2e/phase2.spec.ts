import { type BrowserContext, type Page, expect, test } from '@playwright/test';

const API = 'http://localhost:4000';
const password = 'Correct-horse-9battery';

async function register(page: Page, email: string) {
  await page.goto('/register');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL('/');
}

async function openSection105(page: Page) {
  await page.goto('/');
  await page.getByRole('link', { name: 'Demo Night' }).click();
  await page.getByLabel(/^Section 105/).click();
  await expect(page.getByTestId('seat')).toHaveCount(112);
}

const seat = (page: Page, n: number) => page.getByLabel(new RegExp(`^Row A seat ${n}(, (held|sold))?$`));

// A failed run must not leave A1/A2 held for the 10-minute TTL and break the next run.
// Best-effort: a cleanup failure must never mask the assertion that failed first.
async function releaseAnyHold(context: BrowserContext, eventId: string) {
  try {
    const mine = await context.request.get(`${API}/events/${eventId}/holds/me`);
    if (!mine.ok()) return;
    const { holdId } = (await mine.json()) as { holdId: string };
    await context.request.delete(`${API}/holds/${holdId}`);
  } catch (e) {
    console.warn(`cleanup: could not release hold (${e instanceof Error ? e.message : 'unknown error'})`);
  }
}

const holdResponse = (page: Page) =>
  page.waitForResponse((r) => r.request().method() === 'POST' && /\/events\/[^/]+\/holds$/.test(r.url()));

// Precondition: seats A1–A3 of section 105 in Demo Night are free.
test('two buyers race for the same seats: the loser gets a real 409 and keeps the rest', async ({ browser }) => {
  const baseURL = test.info().project.use.baseURL;
  const run = Date.now();
  const contextA = await browser.newContext({ baseURL });
  const contextB = await browser.newContext({ baseURL });
  const a = await contextA.newPage();
  const b = await contextB.newPage();
  let eventId = '';

  try {
    await register(a, `buyer-a-${run}@example.com`);
    await register(b, `buyer-b-${run}@example.com`);

    await openSection105(b);
    eventId = b.url().split('/events/')[1];
    await seat(b, 2).click();
    await seat(b, 3).click();

    await openSection105(a);
    await seat(a, 1).click();
    await seat(a, 2).click();
    const aHold = holdResponse(a);
    await a.getByRole('button', { name: 'Hold seats' }).click();
    const aStatus = (await aHold).status();
    if (aStatus === 409) {
      throw new Error('precondition: 105 A1–A3 must be free (a crashed run holds them for up to 10 min)');
    }
    expect(aStatus).toBe(201);
    await expect(a.getByTestId('countdown')).toHaveText(/^\d{1,2}:\d{2}$/);

    const bHold = holdResponse(b);
    await b.getByRole('button', { name: 'Hold seats' }).click();
    expect((await bHold).status()).toBe(409);
    const panel = b.getByRole('region', { name: 'Your selection' });
    await expect(panel.getByRole('alert')).toContainText('Just taken: 105 · A2');
    await expect(panel.getByRole('listitem')).toHaveCount(1);
    await expect(panel.getByRole('listitem')).toContainText('105 · A3');
    await expect(seat(b, 2)).toHaveClass(/seat-held/);
    await expect(b.getByLabel('Row A seat 2, held')).toBeVisible();
    await expect(seat(b, 3)).toHaveAttribute('aria-pressed', 'true');

    await b.reload();
    await b.getByLabel(/^Section 105/).click();
    await expect(seat(b, 1)).toHaveClass(/seat-held/);
    await expect(seat(b, 2)).toHaveClass(/seat-held/);

    await a.getByRole('button', { name: 'Release' }).click();
    await expect(a.getByTestId('countdown')).toHaveCount(0);

    await b.reload();
    await b.getByLabel(/^Section 105/).click();
    await expect(seat(b, 1)).toHaveClass(/seat-available/);
    await expect(seat(b, 2)).toHaveClass(/seat-available/);
  } finally {
    try {
      if (eventId) {
        await releaseAnyHold(contextA, eventId);
        await releaseAnyHold(contextB, eventId);
      }
    } finally {
      try {
        await contextA.close();
      } finally {
        await contextB.close();
      }
    }
  }
});
