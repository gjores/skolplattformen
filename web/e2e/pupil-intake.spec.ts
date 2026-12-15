import { test, expect, type Page } from '@playwright/test';
import type { ElevmottagandeAllocationRequest, ElevmottagandeRead, ElevmottagandeReceipt } from '../lib/elevmottagande';

const path = '/e2e/fixtures/pupil-intake-preview.html';
const source = path + '?vy=schema&skola=annan&lasar=2027&datum=2027-11-02';
const id = (n: number) => '59300000-0000-4000-8000-' + String(n).padStart(12, '0');
const headers = { 'X-Context-Epoch': '1' };
const scope = { unitId: id(1), schoolYear: 2026, offeringId: id(3), on: '2026-12-14' };
const back = (page: Page) => page.getByRole('button', { name: 'Tillbaka till Förbered' });
async function mock(page: Page) {
  const roster: ElevmottagandeRead = { ...scope, canAllocate: true, latestCommandId: null,
    offerings: [{ id: id(3), name: 'MOTT26' }], timetableChoices: [],
    classes: ['MOTT26A', 'MOTT26B'].map((name, i) => ({ id: id(4 + i), name, offeringId: id(3), count: 0,
      startsOn: '2026-08-19', endsOn: null, timetable: null })),
    rows: ['Alfa', 'Beta', 'Gamma'].map((name, i) => ({ name, pupilId: id(30 + i), placementId: id(40 + i), version: 1,
      offeringId: id(3), educationName: 'MOTT26', startsOn: '2026-08-19', endsOn: null, classification: i === 2 ? 'booked' : 'unplaced',
      membership: i === 2 ? { id: id(70), classId: id(4), className: 'MOTT26A', startsOn: '2027-01-11', endsOn: null } : null,
      canAllocate: i !== 2 })) };
  const state = { roster, reads: [] as unknown[], actions: [] as ElevmottagandeAllocationRequest[],
    lostReply: false, studyReads: 0, receipt: null as ElevmottagandeReceipt | null };
  await page.route('**/api/elevmottagande/lasa', route => {
    state.reads.push(route.request().postDataJSON());
    return route.fulfill({ json: roster, headers });
  });
  await page.route('**/api/studieplaner/mottagande', route => {
    state.studyReads++;
    return route.fulfill({ headers, json: { rows: [], canConfirmAssessment: true } });
  });
  await page.route('**/api/elevmottagande/fordela', route => {
    const input = route.request().postDataJSON() as ElevmottagandeAllocationRequest;
    state.actions.push(input);
    if (input.action === 'preview') {
      const rows = input.rows.map(row => {
        const person = roster.rows.find(p => p.placementId === row.placementId)!;
        return { ...row, name: person.name, pupilId: person.pupilId, className: 'MOTT26A',
          status: 'ready' as const, reason: null, membership: null };
      });
      state.receipt = { commandId: id(61), rows: rows.map((row, i) => i === 0 ? { ...row, status: 'saved' } :
        { ...row, status: 'changed', reason: 'source_changed', membership: { id: id(81), classId: id(5),
          className: 'MOTT26B', startsOn: '2026-12-15', endsOn: null } }) };
      return route.fulfill({ headers, json: { previewToken: id(60), rows,
        classes: [{ id: id(4), name: 'MOTT26A', on: input.rows[0].startsOn, before: 0, after: rows.length }] } });
    }
    if (input.action === 'save' && state.receipt) {
      state.receipt.commandId = input.commandId;
      if (state.lostReply) return route.fulfill({ headers, status: 503, json: { code: 'unavailable' } });
    }
    return route.fulfill({ headers, json: state.receipt });
  });
  return state;
}

test('Förbered öppnar rätt kull utan målval, hanterar en samtidig ändring och återgår från kvittot', async ({ page }) => {
  const state = await mock(page);
  await page.goto(source);
  await expect(page.getByRole('button', { name: 'Att fördela · 2' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Berörd klass').locator('..')).toContainText('MOTT26A');
  await expect(page.getByText(/1 kommande placering/)).toContainText('11 jan');
  await expect(page.getByLabel('Skola för elevmottagande')).toHaveCount(0);
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Fördela \d/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Alla elever · 3' }).click();
  await expect(page.getByLabel('Markera Gamma')).toBeDisabled();
  await page.getByRole('button', { name: 'Markera synliga' }).click();
  await page.getByLabel('Sök elev').fill('Alfa');
  await expect(page.getByText(/2 markerade · 1 utanför filtret/)).toBeVisible();
  expect(await page.getByRole('dialog').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.getByRole('button', { name: 'Fördela 2 elever' }).click();
  await expect(page.getByLabel('Gemensam klass')).toHaveValue('');
  await expect(page.getByLabel('Klasstillhörighet från', { exact: true })).toHaveValue(scope.on);
  await page.getByLabel('Gemensam klass').selectOption(id(4));
  await page.getByRole('button', { name: 'Granska placeringar' }).click();
  await expect(page.getByText(/0 → 2 elever/)).toBeVisible();
  expect(state.actions).toEqual([{ action: 'preview', ...scope, rows: [40, 41].map(n => ({ placementId: id(n), classId: id(4), startsOn: scope.on })) }]);
  await page.getByRole('button', { name: 'Spara 2 klasstillhörigheter' }).click();
  await expect(page.getByText('1 sparade · 1 att följa upp')).toBeVisible();
  await expect(page.getByText(/Aktuell uppgift · MOTT26B/)).toBeVisible();
  await page.getByRole('dialog', { name: 'Sparbesked' }).getByRole('button', { name: 'Tillbaka till Förbered' }).click();
  await expect(page.getByText('Åter i Förbered')).toBeVisible();
  expect(state.studyReads).toBe(0);
  expect(state.reads).toEqual([scope, scope]);
  expect(page.url()).toContain(source);
});

test('Avstå skyddar en påbörjad klassfördelning och sparar inget', async ({ page }) => {
  const state = await mock(page);
  await page.goto(source);
  await page.getByLabel('Markera Alfa').check();
  await page.getByRole('button', { name: 'Fördela 1 elev' }).click();
  await page.getByLabel('Gemensam klass').selectOption(id(5));
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Stanna kvar' }).click();
  await expect(page.getByLabel('Gemensam klass')).toHaveValue(id(5));
  await page.getByRole('button', { name: /Avstå och gå tillbaka/ }).click();
  await page.getByRole('button', { name: 'Lämna ändringarna' }).click();
  await back(page).click();
  await expect(page.getByText('Åter i Förbered')).toBeVisible();
  expect(state.actions).toHaveLength(0);
});

test('Okänt sparresultat behöver kontrolleras före återgång', async ({ page }) => {
  const state = await mock(page);
  state.lostReply = true;
  await page.goto(source);
  await page.getByLabel('Markera Alfa').check();
  await page.getByRole('button', { name: 'Fördela 1 elev' }).click();
  await page.getByLabel('Gemensam klass').selectOption(id(4));
  await page.getByLabel('Klasstillhörighet från', { exact: true }).fill('2027-01-12');
  await page.getByRole('button', { name: 'Granska placeringar' }).click();
  await page.getByRole('button', { name: 'Spara 1 klasstillhörighet' }).click();
  await expect(page.getByRole('button', { name: /Avstå och gå tillbaka/ })).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Kontrollera sparandet' }).click();
  await expect(page.getByText(/räknas in först/)).toBeVisible();
  expect(state.actions.map(row => row.action)).toEqual(['preview', 'save', 'status']);
  expect(state.actions[2]).toMatchObject({ commandId: state.receipt!.commandId });
});

test('Läsbehörighet, saknad klass och fel skola ger inga fördelningsåtgärder', async ({ page }) => {
  const state = await mock(page);
  state.roster.canAllocate = false;
  await page.goto(source);
  await expect(page.getByText(/Du kan läsa klasserna/)).toBeVisible();
  await expect(page.getByLabel('Markera Alfa')).toBeDisabled();
  state.roster.classes.shift();
  await page.getByRole('button', { name: 'Hämta aktuellt läge' }).click();
  await expect(page.getByRole('alert')).toContainText('klassen finns inte längre');
  await expect(page.getByText('Alfa')).toHaveCount(0);
  await page.goto(source + '&saknarMandat');
  await expect(page.getByRole('alert')).toContainText('kan inte längre öppnas');
  expect(state.reads).toHaveLength(2);
  expect(state.actions).toHaveLength(0);
  await back(page).click();
});

test('Ordinarie Elevmottagande har kvar sitt skolval och läser studieplaner', async ({ page }) => {
  const state = await mock(page);
  await page.goto(path + '?vy=elevmottagande&skola=' + id(1) + '&kull=' + id(3));
  await expect(page.getByLabel('Skola för elevmottagande')).toHaveValue(id(1));
  await expect(page.getByRole('button', { name: 'Bekräfta svenskämne för flera' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Fördela 2 elever' })).toBeEnabled();
  expect(state.studyReads).toBe(1);
  expect(page.url()).toContain('datum=2026-12-14');
});
