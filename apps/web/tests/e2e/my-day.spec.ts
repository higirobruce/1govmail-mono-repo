import { test, expect } from '@playwright/test';

/**
 * My Day first-run flow against stubbed API responses. Requires the web app on
 * the Playwright baseURL; no backend is needed because every call is routed here.
 */
const C = { items: [], total: 0 };
const payload = {
  date: '2026-12-11', tz: 'UTC', generatedAt: '2026-12-11T09:00:00Z', unavailable: [],
  events: { items: [], available: true }, mail: C,
  tasks: { overdue: C, today: C, reminders: C },
  commitments: { owe: C, waiting: C, resolveHints: C }, docs: C,
};

test('first login shows the My Day modal once; choosing the tab lands on /today', async ({ page }) => {
  let prefs: Record<string, unknown> = { todayMode: null, todayIntroSeenAt: null, todayLastShownDate: null, timeZone: null };

  await page.addInitScript(() => {
    localStorage.setItem(
      'auth',
      JSON.stringify({ state: { token: 't', isAuthenticated: true, user: { id: 'u1', email: 'a@risa.gov.rw', displayName: 'Ada' } }, version: 0 }),
    );
  });
  await page.route('**/api/auth/me', (r) => r.fulfill({ json: { id: 'u1', email: 'a@risa.gov.rw', displayName: 'Ada', zimbraHost: 'h', ...prefs } }));
  await page.route('**/api/today/prefs', async (r) => {
    const b = r.request().postDataJSON() as any;
    if (b.mode) prefs.todayMode = b.mode;
    if (b.introSeen) prefs.todayIntroSeenAt = new Date().toISOString();
    await r.fulfill({ json: prefs });
  });
  await page.route('**/api/today?**', (r) => r.fulfill({ json: payload }));
  await page.route('**/api/mail/**', (r) => r.fulfill({ json: [] }));
  await page.route('**/api/notifications**', (r) => r.fulfill({ json: [] }));

  await page.goto('/calendar');
  const tabBtn = page.getByRole('button', { name: /Show as a tab/ });
  await expect(tabBtn).toBeVisible();
  await tabBtn.click();
  await expect(page).toHaveURL(/\/today$/);

  // A reload must not reopen the intro.
  await page.reload();
  await expect(page.getByRole('button', { name: /Show as a tab/ })).toHaveCount(0);
});
