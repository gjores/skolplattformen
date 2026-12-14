// Dialogens periodgränser. Full datumkontroll/lagring prövas separat mot den skyddade motorkedjan.
import { test, expect } from './schema-test';
import { parseSchemaSalRequest, schemaSalInputFingerprint } from '../lib/schema-salar';
import { datumFixture } from '../lib/schema-datum-fixture.mjs';
import { schemaDatumOriginal } from '../lib/schema-datum';
const URL = '/e2e/fixtures/schema-datum-dialog-preview.html';
test('terminsutkast förklarar att terminsflytt kräver ett läsårsutkast och behåller datumvalet', async ({ page }, info) => {
  await page.goto(URL);
  const dialog = page.getByRole('dialog', { name: 'Ändra ett tillfälle' }), date = dialog.getByLabel('Datum', { exact: true });
  await expect(date).toHaveAttribute('min', '2026-08-17'); await expect(date).toHaveAttribute('max', '2026-12-18');
  await date.fill('2027-01-12'); await dialog.getByRole('button', { name: 'Spara ändringen för detta tillfälle', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('ett utkast för hela läsåret'); await expect(date).toHaveValue('2027-01-12'); await expect(page.locator('[data-saved]')).toHaveText('Ingen ändring');
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await dialog.getByRole('button', { name: 'Spara ändringen för detta tillfälle', exact: true }).scrollIntoViewIfNeeded();
  await expect(dialog.getByRole('button', { name: 'Spara ändringen för detta tillfälle', exact: true })).toBeInViewport(); await page.screenshot({ path: info.outputPath('datum-periodgranser-200.png'), fullPage: false });
});
test('läsårsutkast kan förbereda flytt över terminsgränsen med originalets längd', async ({ page }) => {
  await page.goto(URL + '?period=lasar'); const dialog = page.getByRole('dialog', { name: 'Ändra ett tillfälle' });
  await dialog.getByLabel('Datum', { exact: true }).fill('2027-01-12'); await dialog.getByRole('button', { name: 'Spara ändringen för detta tillfälle', exact: true }).click();
  await expect(page.locator('[data-saved]')).toContainText('"originalDate":"2026-11-03"'); await expect(page.locator('[data-saved]')).toContainText('"date":"2027-01-12"'); await expect(dialog.getByRole('alert')).toHaveCount(0);
});

test('salbyte för ett vanligt datum behåller original, tid och längd och kan avbrytas', async ({ page }) => {
  const x = datumFixture(), o = schemaDatumOriginal(x.f, { lesson: x.of('Franska')!.id, originalDate: '2026-11-03' })!;
  await page.route('**/api/schema/salar', async route => {
    const input = parseSchemaSalRequest(route.request().postDataJSON());
    const rooms = x.f.rooms.map(r => ({ ...r, status: 'ledig', reasons: [], total: 0 }));
    await route.fulfill({ json: { contractVersion: input.contractVersion, grundFingerprint: input.grundFingerprint, fingerprint: x.f.fingerprint,
      inputFingerprint: schemaSalInputFingerprint(input), lesson: input.lesson, target: input.target, datedTarget: input.datedTarget,
      durationMin: o.length, marginBeforeMin: 0, marginAfterMin: 0, rooms, checkedRooms: rooms.length, timedOut: false, explanation: 'Kontrollerat.' } });
  });
  await page.goto(URL + '?sal');
  const dialog = page.getByRole('dialog', { name: 'Ändra ett tillfälle' });
  for (const avsta of [true, false]) {
    await dialog.getByRole('button', { name: 'Pröva salbyte' }).click();
    await dialog.getByRole('button', { name: 'Provsal A' }).click();
    await expect(dialog).toContainText('Provsal B → Provsal A');
    await expect(page.locator('[data-saved]')).toHaveText('Ingen ändring');
    await dialog.getByRole('button', { name: avsta ? 'Avstå från salbytet' : 'Spara salbytet i utkastet' }).click();
  }
  expect(JSON.parse((await page.locator('[data-saved]').textContent())!)).toEqual({ lesson: o.lesson.id, originalDate: o.originalDate,
    date: o.date, startMin: o.lesson.startMin, durationMin: o.length, room: 'sal-1' });
});
