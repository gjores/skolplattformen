import { test, expect, type Page } from '@playwright/test';
import type { StudyPlanReadRequest } from '../lib/study-plan-contract.ts';
import type { StudyGroupCommand } from '../lib/study-group-contract.ts';
import type { ChangeRequest } from '../lib/pupil-register-model.ts';

const path = '/e2e/fixtures/pupil-review-preview.html';
const id = (n: number) => '59300000-0000-4000-8000-' + String(n).padStart(12, '0');
const unitId = id(1), pupilId = id(2), placementId = id(3), membershipId = id(32);
const headers = { 'X-Context-Epoch': '1' };
const start = '2026-08-24', end = '2027-06-11', change = '2027-02-01';
const course = { subjectCode: 'MODG', subjectVersion: 1, itemCode: 'MODG1000X', languageCode: 'es' };
const term = (term: string) => ({ kind: 'term', schoolYear: 2026, term });
const level = { id: id(4), kind: 'gy25_level', ...course, label: 'Spanska 1', points: 100, attempts: [{ id: id(5),
  plannedStart: term('HT'), plannedEnd: term('VT'), actual: { certainty: 'recorded', start: null, end: null } }] };
const metadata = { planId: id(13), revision: 1, state: 'current', effectiveOn: start, recordedAt: '2026-08-20T16:12:42.974781+00:00' };
const sourceToken = 'sha256:' + 'a'.repeat(64);
const current = { ...metadata, content: {
  path: { regime: 'national_gy25', programCode: 'SA25', orientationCode: 'SABEP', apprenticeship: false, specialVariantCode: null },
  source: { offeringId: id(11), placementStartsOn: start, placementEndsOn: null, catalogId: sourceToken, programVersion: 1, choices: [] },
  levels: [level], choices: [], decisions: [], compulsorySchoolSubjects: [], distanceTeaching: { kind: 'none', minutes: null },
  dialogue: null, sourceIssues: [],
} };
const groups = [30, 31].map((n, i) => ({ kind: 'group', name: 'Spanska ' + (i ? 'B' : 'A'), groupId: id(n),
  parallelSetId: id(33), course, startsOn: start, endsOn: end, revision: 1 }));
const member = { ...groups[0], kind: 'membership', membershipId, groupStartsOn: start, groupEndsOn: end };
const before = { groupId: groups[0].groupId, name: groups[0].name, startsOn: start, endsOn: end };
const groupData = { contractVersion: 'study_group_v1', unitId, schoolYear: 2026,
  groups: groups.map(group => ({ id: group.groupId, name: group.name, unitId, schoolYear: 2026, startsOn: start, endsOn: end,
    course: { ...course, points: 100 }, minutesHt: 1350, minutesVt: 1350, parallelSetId: group.parallelSetId,
    classIds: [id(20)], origin: { kind: 'classes' }, revision: 1, active: true })),
  memberships: [{ id: membershipId, groupId: id(30), pupilId, startsOn: start, endsOn: end, source: 'manual', sourceRef: null }],
  pupils: [{ id: pupilId, name: 'Syntetisk elev', classIds: [id(20)] }], classes: [{ id: id(20), name: 'SA26A' }] };

async function setup(page: Page) {
  const state = { pupilVersion: 1, match: false, comparisons: [] as StudyPlanReadRequest[],
    classWrites: [] as ChangeRequest[], groupWrites: [] as StudyGroupCommand[] };
  await page.route('**/api/elever/elev?*', route => route.fulfill({ headers, json: {
    id: pupilId, displayName: 'Syntetisk elev', unitId, unitName: 'Syntetisk skola', className: 'SA26A', classId: id(20),
    educationId: id(11), educationName: 'SA 2026', grade: 1, status: 'aktuell', capabilities: { canEdit: true },
    placements: [{ id: placementId, unitId, educationId: id(11), startsOn: start, endsOn: null }],
    classes: [{ id: id(22), placementId, classId: id(20), startsOn: start, endsOn: null }], version: state.pupilVersion,
  } }));
  await page.route('**/api/elever/andra', route => {
    state.classWrites.push(route.request().postDataJSON());
    return route.fulfill({ headers, json: { pupilId, version: 2, warnings: [] } });
  });
  await page.route('**/api/studieplaner/mottagande', route => route.fulfill({ headers, json: { rows: [], canConfirmAssessment: true } }));
  await page.route('**/api/studieplaner/lasa', route => {
    const input = route.request().postDataJSON() as StudyPlanReadRequest;
    const base = { contractVersion: input.contractVersion, view: input.view, pupilId, unitId, placementId, on: input.on };
    const row = { revision: 1, levelId: id(4), attemptId: id(5) };
    if (input.view === 'current') return route.fulfill({ headers, json: { ...base, history: [metadata], latestRevision: 1, draft: null, current,
      canMakeCurrent: true, sourceToken, basisStatus: 'ready', basisIssues: [], availableLevels: [],
      ...(state.match ? { schedule: [{ ...row, firstPassOn: '2027-01-15', scheduledNow: false }] }
        : { uncoveredSchedule: [{ ...row, reason: 'no_published_lesson' }] }) } });
    if (input.view === 'options') return route.fulfill({ headers, json: { ...base, status: 'available',
      options: [{ kind: 'class', name: 'SA26B', classId: id(21) }, ...groups, member,
        { ...member, membershipId: id(77), name: 'Franska A', course: { ...course, languageCode: 'fr' } }] } });
    if (input.view !== 'impact') return route.abort();
    state.comparisons.push(input);
    return route.fulfill({ headers, json: { ...base, target: input.target, status: 'compared', impact: {
      comparedOn: input.on, plan: { planId: id(13), revision: 1 }, result: 'same_level', issues: [], levels: [],
      ...(input.target.kind === 'group_move' ? { sourceRemainder: { ...before, endsOn: '2027-01-31' } } : {}),
      sources: { classId: id(20), classMembershipId: id(22), offeringId: id(11), targetOfferingId: id(11), pupilVersion: state.pupilVersion,
        groups: groups.map((group, i) => ({ groupId: group.groupId, membershipId: i ? null : membershipId, revision: 1, startsOn: start, endsOn: end })) },
    } } });
  });
  await page.route('**/api/undervisningsgrupper/lasa', route => route.fulfill({ headers, json: groupData }));
  await page.route('**/api/undervisningsgrupper/kommando', route => {
    const command = route.request().postDataJSON() as StudyGroupCommand;
    state.groupWrites.push(command);
    return route.fulfill({ headers, json: { receipt: { commandId: command.commandId, action: command.action, replayed: false,
      ...(command.action === 'add_members' ? { groupId: id(31) } : { membershipId }) }, read: groupData } });
  });
  await page.goto(path);
  return state;
}

async function compare(page: Page, kind: string) {
  await page.getByRole('button', { name: 'Jämför förändring' }).click();
  await page.getByLabel('Jämförelsedatum').fill(change);
  await page.getByRole('button', { name: 'Hämta alternativ' }).click();
  await page.getByLabel('Typ av förändring').selectOption(kind);
  if (kind === 'class_move') await page.getByLabel('Målklass').selectOption(id(21));
  if (kind === 'group_move' || kind === 'group_end') await page.getByLabel('Medlemskap', { exact: true }).selectOption(membershipId);
  if (kind === 'group_move' || kind === 'group_add') await page.getByLabel('Målgrupp').selectOption(id(31));
  await page.getByRole('button', { name: 'Visa jämförelse' }).click();
}

test('Klassbytet tar med vald klass och datum till ordinarie dialog och kontrolleras precis före sparande', async ({ page }) => {
  const state = await setup(page);
  await compare(page, 'class_move');
  await page.getByRole('button', { name: 'Öppna klassbytet' }).click();
  await expect(page.getByLabel('Ny klass')).toHaveValue(id(21));
  await expect(page.getByRole('dialog', { name: 'Byt klass' }).getByLabel('Gäller från', { exact: true })).toHaveValue(change);
  expect(state.classWrites).toHaveLength(0);
  await page.getByRole('button', { name: 'Spara klassbytet' }).click();
  await expect(page.getByText('Uppgiften är sparad.', { exact: false })).toBeVisible();
  expect(state.classWrites[0]).toMatchObject({ kind: 'class', expectedVersion: 1, payload: { placementId, classId: id(21), startsOn: change } });
  expect(state.comparisons).toHaveLength(2);
});

test('Ändrad elevversion avbryter klassbytet och begär ny jämförelse', async ({ page }) => {
  const state = await setup(page);
  await compare(page, 'class_move');
  await page.getByRole('button', { name: 'Öppna klassbytet' }).click();
  state.pupilVersion++;
  await page.getByRole('button', { name: 'Spara klassbytet' }).click();
  await expect(page.getByRole('alert')).toContainText('Underlaget har ändrats');
  expect(state.classWrites).toHaveLength(0);
  await page.getByRole('button', { name: 'Tillbaka till jämförelsen' }).click();
  await expect(page.getByRole('button', { name: 'Hämta alternativ' })).toBeVisible();
  await expect(page.getByLabel('Jämförelsedatum')).toHaveValue(change);
});

test('Ny jämförelse fångar en ändring före gruppbytet och skickar inget gruppkommando', async ({ page }) => {
  const state = await setup(page);
  await compare(page, 'group_move');
  await page.getByRole('button', { name: 'Granska gruppbytet' }).click();
  state.pupilVersion++;
  await page.getByRole('button', { name: 'Spara gruppbytet' }).click();
  await expect(page.getByRole('alert')).toContainText('jämför igen');
  await expect(page.getByRole('button', { name: 'Spara gruppbytet' })).toHaveCount(0);
  expect(state.groupWrites).toHaveLength(0);
});

test('Ett saknat pass öppnar rätt språk och medlemskap, och kontrollen kan läsas om', async ({ page }) => {
  const state = await setup(page);
  const gap = page.getByRole('button', { name: /Saknar publicerat ämnespass för Spanska/ });
  await gap.click();
  const dialog = page.getByRole('dialog', { name: /Publicerat schema/ });
  await expect(dialog.getByText(/Kontrollen visar inte vilken termin/)).toBeVisible();
  await expect(dialog.getByText('Franska A')).toHaveCount(0);
  await expect(dialog.getByRole('link', { name: 'Granska schemautkastet' })).toHaveAttribute('href',
    '/?vy=schema&planeringsskola=' + unitId + '&planeringslasar=2026&fran=studieplan');
  await dialog.getByRole('button', { name: 'Granska medlemskapet i Spanska A' }).click();
  await expect(page.getByRole('dialog', { name: 'Gruppmedlemskap' })).toContainText('Syntetisk elev · Spanska A');
  state.match = true;
  await page.getByRole('button', { name: 'Tillbaka till schemakontrollen' }).click();
  await expect(dialog.getByText(/Första matchade passet/)).toContainText('2027-01-15');
  await dialog.getByRole('button', { name: 'Tillbaka till studieplanen' }).click();
  await expect(gap).toHaveCount(0);
  expect(state.groupWrites).toHaveLength(0);
});

for (const [kind, next, save, expected] of [
  ['group_move', 'Granska gruppbytet', 'Spara gruppbytet', { action: 'move_member', payload: { membershipId, toGroupId: id(31), on: change } }],
  ['group_end', 'Granska avslut', 'Avsluta medlemskapet', { action: 'end_member', payload: { membershipId, endsOn: change } }],
  ['group_add', 'Granska nytt medlemskap', 'Lägg till i gruppen', { action: 'add_members', payload: { groupId: id(31), members: [{ pupilId, startsOn: change, endsOn: end }] } }],
] as const) test(kind + ' kräver ett aktivt val och använder den granskade perioden', async ({ page }) => {
  const state = await setup(page);
  await compare(page, kind);
  await page.getByRole('button', { name: next }).click();
  const dialog = page.getByRole('dialog', { name: 'Gruppmedlemskap' });
  await expect(dialog).toContainText(change);
  expect(state.groupWrites).toHaveLength(0);
  await dialog.getByRole('button', { name: save }).click();
  await expect(page.getByRole('button', { name: 'Tillbaka till jämförelsen' })).toBeEnabled();
  expect(state.groupWrites[0]).toMatchObject(expected);
  expect(state.comparisons).toHaveLength(2);
  await page.getByRole('button', { name: 'Tillbaka till jämförelsen' }).click();
  await expect(page.getByText(/Uppgiften är sparad/)).toBeVisible();
});
