import { test, expect, type Page } from '@playwright/test';
import type { ElevmottagandeAllocationRequest, ElevmottagandeRead, ElevmottagandeReceipt } from '../lib/elevmottagande';
import { operationPlan } from './fixtures/operational-data';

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

test('Klassvalen visar registrerat elevantal på visningsdagen oberoende av förslag och filter', async ({ page }) => {
  const state = await mock(page);
  state.roster.classes[1].count = 12;
  state.roster.classes.push({ ...state.roster.classes[0], id: id(6), name: 'MOTT26C', count: 1 });
  await page.goto(source);
  await page.getByRole('button', { name: 'Markera synliga' }).click();
  await page.getByLabel('Sök elev').fill('Alfa');
  await page.getByRole('button', { name: 'Fördela 2 elever' }).click();
  const dialog = page.getByRole('dialog', { name: 'Fördela i klasser' });
  const common = dialog.getByLabel('Gemensam klass');
  const single = dialog.getByLabel('Klass för Alfa', { exact: true });
  const labels = ['Välj klass', 'MOTT26A (0 elever)', 'MOTT26B (12 elever)', 'MOTT26C (1 elev)'];
  await expect(common.locator('option')).toHaveText(labels);
  await expect(single.locator('option')).toHaveText(labels);
  await common.selectOption(id(5));
  await single.selectOption(id(6));
  await dialog.getByLabel('Klasstillhörighet från', { exact: true }).fill('2027-01-12');
  await expect(common).toHaveAccessibleDescription(/14 dec.*2026.*före fördelningen.*varje startdatum/);
  await expect(single).toHaveAccessibleDescription(/14 dec.*2026/);
  await expect(common.locator('option:checked')).toHaveText('MOTT26B (12 elever)');
  await expect(single.locator('option:checked')).toHaveText('MOTT26C (1 elev)');
  await dialog.getByRole('button', { name: 'Föreslå jämn fördelning' }).click();
  await expect(single).toHaveValue(id(6));
  await expect(dialog.getByLabel('Klass för Beta', { exact: true })).toHaveValue(id(4));
  await expect(common.locator('option')).toHaveText(labels);
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(state.actions).toHaveLength(0);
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

test('genvägen till grupper för Svenska/SvA använder mottagandets skola och läsår', async ({ page }) => {
  const state = await mock(page);
  await page.goto(path + '?vy=elevmottagande&skola=' + id(1) + '&kull=' + id(3));
  await page.getByRole('button', { name: 'Öppna undervisningsgrupper för Svenska/SvA' }).click();
  await expect(page).toHaveTitle(`Grupper ${id(1)} 2026`);
  expect(state.actions).toHaveLength(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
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

test('Start skiljer läsfel från tomma uppgifter och hämtar på nytt vid återgång', async ({ page }) => {
  const state = await mock(page);
  let reads = 0;
  await page.route('**/api/lasar/lasa', route => route.fulfill({ status: 503, headers }));
  await page.route('**/api/valplaner/lasa', route => route.fulfill({ status: 503, headers }));
  await page.route('**/api/tjanst/plan/lasa', route => route.fulfill({ status: 503, headers }));
  await page.route('**/api/elevmottagande/uppgifter', route => {
    reads++;
    const request = route.request().postDataJSON();
    return route.fulfill({ headers, json: { ...request, cohorts: [{ id: scope.offeringId, name: 'MOTT26', possible: reads === 1 ? 2 : 1,
      unplaced: reads === 1 ? 2 : 1, classes: [{ name: 'MOTT26A', id: id(4), count: reads - 1, timetable: true }] }] } });
  });
  await page.goto(path + '?vy=start');
  await expect(page.getByText(/Kunde inte kontrollera Läsår/)).toBeVisible();
  await page.getByRole('button', { name: 'Fördela elever i kullen' }).click();
  await expect(page.getByRole('button', { name: 'Att fördela · 2' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Tillbaka till Start' }).click();
  await expect(page.getByText(/1 elev i kullen/)).toBeVisible();
  expect(state.actions).toHaveLength(0);
  expect(reads).toBe(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
});

test('Saknad fastställd timplan öppnar underlaget och återgår till samma klass med urvalet kvar', async ({ page }) => {
  const state = await mock(page);
  await page.route('**/api/planering/urval', route => route.fulfill({ status: 403, headers, json: { code: 'forbidden' } }));
  await page.goto(path + '?vy=elevmottagande&skola=' + id(1) + '&kull=' + id(3));
  await page.getByLabel('Markera Alfa').check();
  await page.getByRole('button', { name: 'Koppla timplan för MOTT26B' }).click();
  await page.getByRole('button', { name: 'Öppna utbildningens timplaner' }).click();
  await expect(page.getByRole('dialog', { name: 'Timplaner', exact: true })).toBeVisible();
  state.roster.timetableChoices = [11, 12].map(version => ({ id: id(version), version, offeringId: id(3), name: 'MOTT' }));
  await page.getByRole('button', { name: 'Tillbaka till MOTT26B' }).click();
  const dialog = page.getByRole('dialog', { name: 'Timplan för MOTT26B' });
  await expect(dialog.getByRole('option', { name: 'MOTT · version 12' })).toHaveCount(1);
  await dialog.getByRole('button', { name: 'Tillbaka till Elevmottagande' }).click();
  await expect(page.getByLabel('Markera Alfa')).toBeChecked();
  expect(state.actions).toEqual([]);
});

test('Timplansväljaren visar rätt utbildning och skola, läser om klassen och bevarar elevurvalet', async ({ page }) => {
  const state = await mock(page);
  const schoolName = 'Syntetisk skola A';
  const { unitId, offeringId } = scope;
  const education = { ...operationPlan.source.education, name: 'MOTT26' };
  const sourcePlan = { ...operationPlan.source, planId: id(90), offeringId, education, version: 2, status: 'faststalld' };
  const requests: unknown[] = [];
  await page.route('**/api/planering/urval', route => route.fulfill({ headers, json: {
    customerId: id(22), serverDate: scope.on, currentYear: 2026, minimumYear: 2000, maximumYear: 2100,
    units: [{ unitId, schoolName, canRead: { programplan: true, gymnasium: true, grundskola: true, introduktionsprogram: true } }],
  } }));
  await page.route('**/api/planering/lista', route => route.fulfill({ headers, json: {
    selection: route.request().postDataJSON(), selectionRevision: 'sha256:' + 'a'.repeat(64), count: 0, pageSize: 50, rows: [],
  } }));
  await page.route('**/api/programplaner/underlag', route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ headers, json: {
      education: { ...education, id: offeringId, unitId, schoolName, kind: 'gymnasium', localCode: null, startYear: 2026, status: 'aktiv', latestVersion: 2, draftId: null },
      lifecycle: { phase: 'pagaende', startsOn: sourcePlan.startedOn, archived: false, revision: 0,
        units: [{ id: unitId, name: schoolName, primary: true, inMandate: true }] },
      versions: [2, 1].map(version => ({ id: id(92 - version), version, revision: 2, status: version === 2 ? 'faststalld' : 'ersatt',
        decidedOn: '2026-08-12', catalogId: null, basisReference: null, legacySpecialization: [] })),
      versionCount: 2, versionPage: 1, pageSize: 50, decisionReady: false, catalogs: [],
      catalog: { status: 'unselected', catalogId: null, diagnostic: null, source: null, program: null, subjects: [] },
    } });
  });
  await page.route('**/api/timplaner/gym/**', route => {
    requests.push(route.request().postDataJSON());
    expect(new URL(route.request().url()).pathname).toBe('/api/timplaner/gym/underlag');
    return route.fulfill({ headers, json: {
      source: sourcePlan, rows: operationPlan.rows, readiness: { ready: true, missing: [] },
      units: [{ unitId, schoolName, canPlan: true, plans: [] },
        { unitId: id(2), schoolName: 'Syntetisk skola B', canPlan: false, plans: [] }],
    } });
  });
  await page.goto(path + '?vy=elevmottagande&skola=' + unitId + '&kull=' + offeringId);
  await page.getByLabel('Markera Alfa').check();
  await page.getByRole('button', { name: 'Koppla timplan för MOTT26B' }).click();
  await page.getByRole('button', { name: 'Öppna utbildningens timplaner' }).click();
  const planning = page.getByRole('dialog', { name: 'Timplaner', exact: true });
  await expect(planning.getByRole('button', { name: /Välj programunderlag/ })).toHaveCount(2);
  await planning.getByRole('button', { name: 'Välj programunderlag, version 2, MOTT26' }).click();
  await expect(planning.getByRole('button', { name: 'Skapa ny timplan för ' + schoolName })).toBeEnabled();
  await expect(planning.getByText('Syntetisk skola B')).toHaveCount(0);
  expect(await planning.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(requests).toEqual([{ offeringId, versionPage: 1, catalogId: null }, { sourcePlanId: sourcePlan.planId }]);
  state.roster.timetableChoices = [11, 12].map(version => ({ id: id(version), version, offeringId, name: 'MOTT' }));
  await planning.getByRole('button', { name: 'Tillbaka till MOTT26B' }).click();
  const timetable = page.getByRole('dialog', { name: 'Timplan för MOTT26B' });
  await expect(timetable.getByRole('option', { name: 'MOTT · version 12' })).toHaveCount(1);
  await timetable.getByRole('button', { name: 'Tillbaka till Elevmottagande' }).click();
  await expect(page.getByLabel('Markera Alfa')).toBeChecked();
  expect(state.actions).toEqual([]);
});

test('Timplansväljaren avvisar en timplan för samma utbildning vid en annan skola', async ({ page }) => {
  const state = await mock(page);
  const { unitId, offeringId } = scope;
  state.roster.timetableChoices = [{ id: operationPlan.id, version: 1, offeringId, name: 'MOTT' }];
  const wrongSchool = { ...operationPlan, offeringId, unitId: id(2), schoolName: 'Syntetisk skola B',
    source: { ...operationPlan.source, offeringId } };
  await page.route('**/api/timplaner/gym/lasa', route => route.fulfill({ json: wrongSchool, headers }));
  await page.goto(path + '?vy=elevmottagande&skola=' + unitId + '&kull=' + offeringId);
  await page.getByRole('button', { name: 'Koppla timplan för MOTT26B' }).click();
  const timetable = page.getByRole('dialog', { name: 'Timplan för MOTT26B' });
  await expect(timetable.getByRole('alert')).toContainText('Timplanen kunde inte läsas.');
  await expect(timetable.getByText('Syntetisk skola B')).toHaveCount(0);
  await timetable.getByRole('button', { name: 'Tillbaka till Elevmottagande' }).click();
  expect(state.actions).toEqual([]);
});
