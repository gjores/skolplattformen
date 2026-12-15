import { test, expect, schemaTestDraft, type Page, type SchemaDraftTestServer } from './schema-test';
import fixture from './schema-fixture';
import { olagt } from './schema-underlag-mock';
import checked from './fixtures/schema-kontroll.json' with { type: 'json' };
import { SCHEMA_CONTRACT_VERSION, type SchemaForslag, type SchemaKontrollRequest } from '../lib/schema-contract.ts';
import { schemaDatumOriginal, type SchemaDatumRequest } from '../lib/schema-datum.ts';
import { SCHEMA_DRAFT_VERSION, parseSchemaDraftRefreshRequest, parseSchemaDraftSave, schemaDraftDocument, schemaDraftHash,
  schemaDraftRefreshHash, type SchemaDraft, type SchemaDraftRefreshRequest } from '../lib/schema-draft-contract.ts';
import { parseSchemaPublicationRequest, type SchemaPublication, type SchemaPublicationCoverage, type SchemaPublicationRequest } from '../lib/schema-publication-contract.ts';

const url = '/e2e/fixtures/schema-personal-preview.html';
const headers = { 'X-Context-Epoch': '1' };
const proposal = fixture as unknown as SchemaForslag;
const scope = { unitId: proposal.unitId, schoolYear: 2026, period: 'lasar' } as const;
const draftKey = `${scope.unitId}:${scope.schoolYear}:${scope.period}`;
const draftScope = { contractVersion: SCHEMA_DRAFT_VERSION, ...scope };
const panel = (page: Page) => page.getByRole('region', { name: 'Publicering', exact: true });
const publishButton = (page: Page) => panel(page).getByRole('button', { name: 'Publicera schema…', exact: true });
const savedDraft = (page: Page) => page.getByRole('region', { name: 'Sparat schemautkast', exact: true });
const refreshButton = (page: Page) => page.getByRole('button', { name: 'Kontrollera befintligt schema', exact: true });
const refreshHeading = (page: Page) => page.getByRole('heading', { name: 'Behåll det befintliga schemat', exact: true });
const refreshSave = (page: Page) => page.getByRole('button', { name: 'Spara med aktuellt underlag', exact: true });
type Command = Extract<SchemaPublicationRequest, { action: 'publish' }>;
const coverage: SchemaPublicationCoverage = { digest: 'sha256:' + 'a'.repeat(64), pupilsChecked: 2,
  pupilsWithoutPublishedLessons: 0, pupilsWithoutStudyPlan: 0, levelsWithoutPublishedLesson: 1, unresolvedLevels: 0,
  pupils: [{ pupilId: '00000000-0000-4000-8000-000000000001', placementId: '00000000-0000-4000-8000-000000000002',
    name: 'Syntetisk elev Alfa', classLabel: 'BF26', noLessons: false, planStatus: 'draft',
    levels: [{ levelId: '00000000-0000-4000-8000-000000000003', attemptId: '00000000-0000-4000-8000-000000000004',
      label: 'Svenska som andraspråk nivå 1', reason: 'no_published_lesson' }] }] };

async function setup(page: Page, drafts: SchemaDraftTestServer, canPublish = true) {
  const server = {
    statusReads: 0,
    report: { ...coverage, continuity: { asOf: '2026-12-14', compared: [], losses: [], example: null } } as SchemaPublicationCoverage,
    previews: 0,
    calculations: 0,
    commands: [] as Command[],
    publications: [] as SchemaPublication[],
    tjanstDraftVersion: null as number | null,
    nextError: null as 'stale' | 'bad_receipt' | 'forbidden' | null,
  };
  const receipts = new Map<string, SchemaPublication>();
  await page.route('**/api/schema/diagnos', route => route.fulfill({ headers, json: { version: SCHEMA_CONTRACT_VERSION, findings: [] } }));
  await page.route('**/api/schema/forslag', route => {
    server.calculations++;
    const input = route.request().postDataJSON();
    return route.fulfill({ headers, json: { ...proposal, unitId: input.unitId, schoolYear: input.schoolYear,
      period: input.period, villkor: input.villkor } });
  });
  await page.route('**/api/schema/kontroll', route => {
    const input = route.request().postDataJSON() as SchemaKontrollRequest;
    return route.fulfill({ headers, json: {
      ...checked.clash, contractVersion: SCHEMA_CONTRACT_VERSION, grundFingerprint: input.grundFingerprint,
      fingerprint: proposal.fingerprint, violations: [], total: 0, teachings: proposal.teachings, trims: proposal.trims,
      metrics: { ...proposal.metrics, placed: input.placements.length, unplaced: proposal.lessons.length - input.placements.length },
      rooms: Object.fromEntries(input.placements.filter(p => p.room !== null).map(p => [p.lesson, p.room])),
    } });
  });
  await page.route('**/api/schema/publicering', route => {
    const input = parseSchemaPublicationRequest(route.request().postDataJSON());
    expect(input).toMatchObject(scope);
    if (input.action === 'status') {
      server.statusReads++;
      const publication = server.publications.at(-1);
      return route.fulfill({ headers, json: publication ? { publication, coverage } : { publication: null } });
    }
    if (input.action === 'preview') {
      server.previews++;
      if (server.tjanstDraftVersion) return route.fulfill({ headers, status: 409, json: { code: 'conflict',
        details: { reason: 'schema_publication_tjanst_not_published', tjanstVersionNo: server.tjanstDraftVersion } } });
      return route.fulfill({ headers, json: { publication: null, coverage: server.report } });
    }
    expect(input.coverageDigest).toBe(coverage.digest);
    server.commands.push(input);
    const error = server.nextError;
    server.nextError = null;
    const receipt = receipts.get(input.commandId);
    if (receipt) return route.fulfill({ headers, json: { publication: receipt, coverage } });
    if (error === 'forbidden' || !canPublish) return route.fulfill({ headers, status: 403, json: { code: 'forbidden' } });
    const draft = drafts.drafts.get(draftKey);
    if (error === 'stale' || !draft || draft.id !== input.draftId || draft.revision !== input.revision || draft.contentHash !== input.contentHash) {
      return route.fulfill({ headers, status: 409, json: { code: 'conflict', details: { reason: 'schema_publication_draft_changed' } } });
    }
    const publication = { ...scope, id: crypto.randomUUID(), draftId: input.draftId, revision: input.revision,
      contentHash: input.contentHash, publishedAt: '2026-11-22T09:00:00.000Z' };
    server.publications.push(publication);
    receipts.set(input.commandId, publication);
    return route.fulfill({ headers, json: { publication: error === 'bad_receipt' ? { ...publication, revision: publication.revision + 1 } : publication, coverage } });
  });
  await page.goto(`${url}${canPublish ? '' : '?personal=0'}`);
  return server;
}

function openReview(page: Page) {
  return page.getByRole('navigation', { name: 'Arbetsytor', exact: true }).getByRole('button', { name: 'Granska', exact: true }).click();
}

async function seedStaleDraft(drafts: SchemaDraftTestServer, refreshEligible = true) {
  const datePass = 'pass-4', lockedPass = 'pass-7';
  const originalDate = '2027-05-04', date = '2027-05-11';
  const rooms = [{ id: 'sal-1', name: 'Syntetisk sal A' }, { id: 'sal-2', name: 'Syntetisk sal B' }];
  const source: SchemaForslag = {
    ...proposal, basis: { versionNo: 3, status: 'draft' }, rooms,
    villkor: { ...proposal.villkor, salar: rooms.map(room => room.name) },
    lessons: proposal.lessons.map(pass => [datePass, lockedPass].includes(pass.id)
      ? { ...pass, roomIds: rooms.map(room => room.id), roomId: rooms[0].id } : pass),
  };
  const original = schemaDatumOriginal(source, { lesson: datePass, originalDate })!;
  const placements = source.lessons.flatMap(pass => pass.day === null || pass.startMin === null ? [] :
    [{ lesson: pass.id, day: pass.day, startMin: pass.startMin, room: pass.roomId }]);
  const input = parseSchemaDraftSave({
    ...draftScope, name: 'Syntetiskt helårsutkast', commandId: crypto.randomUUID(), draftId: null, expectedRevision: 0,
    basisVillkor: source.villkor, workingVillkor: source.villkor, grundFingerprint: source.grundFingerprint,
    placements, locks: [placements.find(pass => pass.lesson === lockedPass)!],
    datedOverrides: [{ lesson: datePass, originalDate, date, startMin: 900, durationMin: original.length, room: rooms[1].id }],
  });
  const { draft } = await schemaTestDraft(input, source);
  const staleDraft = { ...draft, stale: true, refreshEligible };
  drafts.drafts.set(draftKey, staleDraft);
  return staleDraft;
}

type RepairScenario = 'unchanged' | 'adjust' | 'blocker' | 'changedOnApply' | 'retry' | 'current';
const reviewHash = 'sha256:' + 'c'.repeat(64);
const examId = '52a10000-0000-4000-8000-000000000090';
const repairs = [
  { lesson: 'pass-1', title: 'Svenska', before: 'Fredag 12:50', after: 'Fredag 13:00', reason: 'Extra tid till lunch behövs.' },
  { lesson: 'pass-8', title: 'Matematik', before: 'Onsdag 11:40', after: 'Onsdag 11:50', reason: 'Läraren slutar ett annat pass 11:40.' },
];
async function mockRefresh(page: Page, drafts: SchemaDraftTestServer, draft: SchemaDraft, scenario?: 'conflict' | 'changed' | RepairScenario) {
  const commands: SchemaDraftRefreshRequest[] = [];
  const changes = scenario === 'adjust' ? repairs : [];
  const repair = draft.refreshEligible ? undefined : {
    unchanged: draft.placements.length - changes.length, moves: draft.datedOverrides.length, locks: draft.locks.length, exams: scenario === 'blocker' ? 1 : 0,
    changes, reviewHash: scenario === 'blocker' || scenario === 'current' ? null : reviewHash, ...(scenario === 'current' && { current: true }),
    blockers: scenario === 'blocker' ? [{ date: '2027-05-11', title: 'Svenska', reason: 'Salen används redan vid det flyttade tillfället.',
      action: 'Kontrollera sal och tid för passet.', lessonIds: ['pass-4', `prov-${examId}`] }] : [],
  };
  if (scenario === 'blocker') {
    const klass = proposal.resurser.klass[0];
    const bokning = { id: examId, namn: 'Läsförståelse', datum: '2027-05-11', startMin: 900, slutMin: 960,
      undervisning: 'undervisning:prov', mal: { slag: 'klass', ref: klass.ref }, tidsval: 'period', salId: 'sal-2', vakter: [], kontrolleradDatum: '2026-10-19' };
    await page.route('**/api/lasar/nationella-prov/lasa', route => route.fulfill({ headers, json: { ...route.request().postDataJSON(),
      register: { revision: 1, savedAt: '2026-10-19T08:00:00.000Z', document: { granskad: true, bokningar: [bokning] } },
      underlag: { gallerGymnasiet: true, deltagare: [{ ...klass, slag: 'klass', undervisningar: [{ ref: bokning.undervisning, title: 'Svenska' }] }],
        salar: [{ id: 'sal-2', name: 'Syntetisk sal B' }], vakter: [], skoldagar: [bokning.datum] },
    } }));
  }
  await page.route('**/api/schema/underlag', route => {
    const request = route.request().postDataJSON();
    const forslag = { ...olagt(request.villkor), basis: { versionNo: scenario === 'changed' ? 4 : 3, status: 'published' } };
    return route.fulfill({ headers, json: { contractVersion: SCHEMA_CONTRACT_VERSION, beraknat: false, forslag } });
  });
  await page.route('**/api/schema/datum', route => {
    const request = route.request().postDataJSON() as SchemaDatumRequest;
    return route.fulfill({ headers, json: { contractVersion: request.contractVersion, grundFingerprint: request.grundFingerprint,
      fingerprint: proposal.fingerprint, datedOverrides: request.datedOverrides,
      checkedDates: [...new Set(request.datedOverrides.flatMap(change => [change.originalDate, change.date]))].sort(),
      violations: [], total: 0, timeChanges: [] } });
  });
  await page.route('**/api/schema/utkast/aktualisera', async route => {
    const command = parseSchemaDraftRefreshRequest(route.request().postDataJSON());
    expect(command).toMatchObject({ ...draftScope, draftId: draft.id, expectedRevision: draft.revision, contentHash: draft.contentHash });
    commands.push(command);
    if (scenario === 'conflict' || scenario === 'changed') {
      expect(command.action).toBe('preview');
      const details = scenario === 'conflict'
        ? { reason: 'schema_draft_refresh_conflicts', conflicts: [{ date: '2027-05-11', lessonIds: ['pass-4'] }] }
        : { reason: 'schema_draft_refresh_not_applicable' };
      return route.fulfill({ headers, status: 409, json: { code: 'conflict', details } });
    }
    expect(!!command.repair).toBe(!!repair);
    if (command.action === 'preview') return route.fulfill({ headers, json: { ...draftScope, ready: true, draftId: draft.id,
      revision: draft.revision, contentHash: draft.contentHash, repair } });
    if (repair) expect(command.reviewHash).toBe(reviewHash);
    if (scenario === 'changedOnApply') return route.fulfill({ headers, status: 409,
      json: { code: 'conflict', details: { reason: 'schema_draft_source_changed' } } });

    const sourceHash = `sha256:${'b'.repeat(64)}`;
    const document = schemaDraftDocument({
      ...draft, base: { ...draft.base!, basis: { versionNo: 3, status: 'published' },
        lessons: draft.base!.lessons.map(pass => changes.some(change => change.lesson === pass.id) ? { ...pass, startMin: pass.startMin! + 10 } : pass) },
      placements: draft.placements.map(pass => changes.some(change => change.lesson === pass.lesson) ? { ...pass, startMin: pass.startMin + 10 } : pass),
      source: { ...draft.source, planRevision: draft.source.planRevision + 1, digest: sourceHash },
    });
    const { id, name } = draft;
    const next = { ...document, id, name, revision: draft.revision + 1, savedAt: '2026-12-01T10:00:00.000Z',
      contentHash: await schemaDraftHash(document), sourceHash, stale: false };
    const receipt = { commandId: command.commandId, draftId: id, revision: next.revision, requestHash: await schemaDraftRefreshHash(command),
      contentHash: next.contentHash, savedAt: next.savedAt, replayed: false };
    drafts.drafts.set(draftKey, next);
    if (scenario === 'retry' && commands.filter(c => c.action === 'apply').length === 1) return route.abort();
    return route.fulfill({ headers, json: { ...draftScope, draft: next, receipt } });
  });
  return commands;
}

async function calculate(page: Page) {
  const prepare = page.getByRole('navigation', { name: 'Arbetsytor', exact: true }).getByRole('button', { name: 'Förbered', exact: true });
  await prepare.click();
  await page.getByRole('button', { name: 'Ta fram schemaförslag', exact: true }).click();
  await expect(page.locator('.schema-week')).toBeVisible();
  await expect(savedDraft(page).getByText('Sparat på servern', { exact: true })).toBeVisible();
  await openReview(page);
}

async function confirmation(page: Page, revision: number) {
  const review = page.getByRole('region', { name: 'Kontrollera studiestarter före publicering', exact: true });
  if (!await review.isVisible()) await publishButton(page).click();
  await expect(review).toContainText('Syntetisk elev Alfa');
  await expect(review).toContainText('Svenska som andraspråk nivå 1 · Saknar publicerat ämnespass');
  await review.getByRole('button', { name: 'Fortsätt trots uppföljningar', exact: true }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Publicera schemat?', exact: true });
  await expect(dialog).toContainText(`den sparade versionen ${revision} för hela läsåret`);
  return dialog;
}

test('Publicering väntar på sparat komplett schema och verifierar kvittot för exakt version', async ({ page, schemaDraftServer }) => {
  const server = await setup(page, schemaDraftServer);
  await openReview(page);
  await expect(panel(page)).toContainText('Inget schema har publicerats');
  await expect(publishButton(page)).toBeDisabled();
  await calculate(page);
  await expect(publishButton(page)).toBeEnabled();

  const first = schemaDraftServer.drafts.get(draftKey)!;
  await (await confirmation(page, first.revision)).getByRole('button', { name: 'Avbryt', exact: true }).click();
  expect(server.commands).toHaveLength(0);
  server.nextError = 'bad_receipt';
  await (await confirmation(page, first.revision)).getByRole('button', { name: 'Publicera schema', exact: true }).click();
  await expect(panel(page).getByRole('alert')).toContainText('Svaret från publiceringen kunde inte bekräftas');
  await expect(panel(page).getByText('Senaste publiceringen', { exact: true })).toHaveCount(0);
  expect(server.commands).toHaveLength(1);
  expect(server.commands[0]).toMatchObject({ draftId: first.id, revision: first.revision, contentHash: first.contentHash });

  await panel(page).getByRole('button', { name: 'Kontrollera publiceringen', exact: true }).click();
  await expect(panel(page)).toContainText(`Version ${first.revision} · hela läsåret`);
  await expect(panel(page).getByRole('region', { name: 'Uppföljning av publicerat schema', exact: true })).toContainText('Syntetisk elev Alfa');
  await expect(publishButton(page)).toHaveCount(0);
  expect(server.commands).toEqual([server.commands[0], server.commands[0]]);
  expect(server.publications).toHaveLength(1);

  await savedDraft(page).getByRole('textbox', { name: 'Namn på utkastet', exact: true }).fill('Nästa syntetiska version');
  await expect(publishButton(page)).toBeDisabled();
  await expect(panel(page)).toContainText(`Version ${first.revision} · hela läsåret`);
  await expect(publishButton(page)).toBeEnabled();
  const next = schemaDraftServer.drafts.get(draftKey)!;
  expect(next.revision).toBe(first.revision + 1);
  await (await confirmation(page, next.revision)).getByRole('button', { name: 'Publicera schema', exact: true }).click();
  await expect(panel(page)).toContainText(`Version ${next.revision} · hela läsåret`);
  expect(server.commands[2]).toMatchObject({ draftId: next.id, revision: next.revision, contentHash: next.contentHash });
  expect(server.commands[2].commandId).not.toBe(server.commands[0].commandId);
  expect(server.publications.map(p => p.revision)).toEqual([first.revision, next.revision]);
  await page.reload();
  await expect(panel(page)).toContainText(`Version ${next.revision} · hela läsåret`);
  await expect(panel(page).getByRole('region', { name: 'Uppföljning av publicerat schema', exact: true })).toContainText('Syntetisk elev Alfa');
  await expect(publishButton(page)).toHaveCount(0);
  expect(server.commands).toHaveLength(3);
});

test('Publicering begär omläsning vid ändrad version och visar serverns nekade mandat', async ({ page, schemaDraftServer }) => {
  const server = await setup(page, schemaDraftServer);
  await calculate(page);
  await expect(publishButton(page)).toBeEnabled();
  const draft = schemaDraftServer.drafts.get(draftKey)!;
  server.nextError = 'stale';
  await (await confirmation(page, draft.revision)).getByRole('button', { name: 'Publicera schema', exact: true }).click();
  await expect(panel(page).getByRole('alert')).toContainText('Schemat eller publiceringen har ändrats');
  await expect(publishButton(page)).toBeDisabled();
  expect(server.publications).toHaveLength(0);
  const reads = server.statusReads;
  await panel(page).getByRole('button', { name: 'Läs publiceringen igen', exact: true }).click();
  await expect(publishButton(page)).toBeEnabled();
  expect(server.statusReads).toBe(reads + 1);
  expect(server.commands).toHaveLength(1);

  server.nextError = 'forbidden';
  await (await confirmation(page, draft.revision)).getByRole('button', { name: 'Publicera schema', exact: true }).click();
  await expect(panel(page).getByRole('alert')).toContainText('Ditt aktuella uppdrag tillåter inte den här publiceringen');
  await expect(publishButton(page)).toHaveCount(0);
  expect(server.publications).toHaveLength(0);
});

test('Granskaren utan publiceringsmandat kan läsa publiceringsstatus', async ({ page, schemaDraftServer }) => {
  const server = await setup(page, schemaDraftServer, false);
  await calculate(page);
  await expect(panel(page)).toContainText('Inget schema har publicerats');
  await expect(publishButton(page)).toHaveCount(0);
  expect(server.statusReads).toBe(1);
  expect(server.commands).toHaveLength(0);
});

test('Granska visar vårens bortfall per elev och stoppar publicering tills kontrollen går igenom', async ({ page, schemaDraftServer }) => {
  const server = await setup(page, schemaDraftServer);
  const groupId = crypto.randomUUID();
  const before = ['2027-01-11', '2027-02-01', '2027-03-08'].map((on, i) =>
    ({ lessonId: 'pass-2', originalOn: i === 0 ? '2027-01-08' : on, on, startMin: 540 }));
  const day = [
    { room: null, proposed: false, label: 'Svenska som andraspråk nivå 1', lessonId: 'pass-2', originalOn: '2027-01-08', startMin: 540 },
    ...[false, true].map(proposed => ({ room: null, proposed, label: 'Engelska nivå 1', lessonId: 'pass-3', originalOn: '2027-01-11', startMin: 645 })),
  ];
  server.report = { ...coverage, pupils: [], levelsWithoutPublishedLesson: 0, continuity: {
    asOf: '2026-12-14', example: null, compared: [{ term: 'vt', period: 'vt', revision: 18, publicationId: crypto.randomUUID() }],
    losses: ['Alfa', 'Beta'].map(name => ({ name: 'Syntetisk elev ' + name, pupilId: crypto.randomUUID(), placementId: crypto.randomUUID(),
      levelId: crypto.randomUUID(), attemptId: crypto.randomUUID(), groupId, groupLabel: 'SvA BF26', classLabel: 'BF26',
      term: 'vt', reason: 'lost', label: 'Svenska som andraspråk nivå 1', firstOn: before[0].on, before, after: [], day })),
  } };
  await calculate(page);
  await publishButton(page).click();
  const region = panel(page).getByRole('region', { name: 'Återstående ämnespass', exact: true });
  await expect(region.getByRole('alert')).toContainText('2 elever förlorar alla återstående pass');
  await expect(region).toContainText('VT 2027 · version 18');
  await expect(region.getByText('3 → 0 pass')).toHaveCount(2);
  await expect(panel(page).getByRole('button', { name: /^Fortsätt/u })).toHaveCount(0);
  await expect(panel(page).getByText(/Inga luckor/u)).toHaveCount(0);
  await region.getByText('Visa tillfällena i båda versionerna').click();
  await expect(region.getByText(/Flyttat från 8 jan/u)).toBeVisible();
  await region.getByText(/Visa elevens ämnespass den 11 jan/u).first().click();
  await expect(region.getByText('10:45 · Engelska nivå 1').first()).toBeVisible();
  await expect(region.getByRole('link', { name: 'Öppna gruppen' })).toHaveAttribute('href',
    '/?vy=undervisningsgrupper&planeringsskola=' + scope.unitId + '&planeringslasar=2026&fran=schemakontroll&grupp=' + groupId + '&datum=2027-01-11');
  expect(server.commands).toEqual([]);
  expect(await region.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  server.report.continuity!.losses = server.report.continuity!.losses.map(row => ({ ...row, reason: 'partial', after: before.slice(1) }));
  await panel(page).getByRole('button', { name: 'Kontrollera eleverna igen' }).click();
  await expect(region.getByText('3 → 2 pass')).toHaveCount(2);
  await expect(region.getByRole('alert')).toHaveCount(0);
  await expect(panel(page).getByRole('button', { name: 'Fortsätt trots uppföljningar' })).toBeVisible();
  server.report.continuity!.losses = [];
  server.report.continuity!.example = { name: 'Syntetisk elev Beta', on: '2027-01-11',
    day: day.slice(1).map(p => ({ ...p, room: p.proposed ? 'Sal 8' : 'Sal 4' })) };
  await panel(page).getByRole('button', { name: 'Kontrollera eleverna igen' }).click();
  await expect(region).toContainText('Ingen minskning hittades');
  await region.getByText(/Förhandsvisa första ändrade elevdagen/u).click();
  await expect(region.getByText(/Engelska nivå 1 · Sal 4/u)).toBeVisible();
  await expect(region.getByText(/Engelska nivå 1 · Sal 8/u)).toBeVisible();
  await expect(panel(page).getByRole('button', { name: 'Fortsätt till publicering' })).toBeVisible();
  expect(server.commands).toEqual([]);
});

test('Publicering visar vilken tjänstefördelning som behöver fastställas', async ({ page, schemaDraftServer }) => {
  const server = await setup(page, schemaDraftServer);
  server.tjanstDraftVersion = 3;
  await calculate(page);
  const draft = schemaDraftServer.drafts.get(draftKey)!;
  await publishButton(page).click();
  await expect(panel(page).getByRole('alert')).toContainText('tjänstefördelning version 3');
  await expect(panel(page).getByRole('alert')).toContainText('fastställas och publiceras av rektor');
  await expect(publishButton(page)).toBeDisabled();

  const teaching = panel(page).getByRole('link', { name: 'Öppna tjänstefördelningen' });
  await expect(teaching).toHaveAttribute('href', `/?vy=tjanst&planeringsskola=${scope.unitId}&planeringslasar=2026&tjpanel=publicering`);
  await expect(teaching).toHaveAttribute('target', '_blank');
  const read = page.waitForResponse(response => response.url().endsWith('/api/schema/utkast/las'));
  await panel(page).getByRole('button', { name: 'Läs schemautkastet igen' }).click();
  expect((await read).ok()).toBe(true);
  await expect(publishButton(page)).toBeEnabled();
  expect(schemaDraftServer.drafts.get(draftKey)).toEqual(draft);
  expect(server.commands).toHaveLength(0);
});

const repairButton = (page: Page) => page.getByRole('button', { name: 'Kontrollera och anpassa schemat', exact: true });

async function startRepair(page: Page, drafts: SchemaDraftTestServer, scenario: RepairScenario, start: 'Förbered' | 'Lägg schema' | 'Granska') {
  const saved = await seedStaleDraft(drafts, false);
  const commands = await mockRefresh(page, drafts, saved, scenario);
  const server = await setup(page, drafts);
  await expect(savedDraft(page)).toContainText('Underlaget har ändrats');
  await page.getByRole('navigation', { name: 'Arbetsytor', exact: true }).getByRole('button', { name: start, exact: true }).click();
  await expect(page.getByRole('button', { name: 'Ta fram nytt förslag från grunden', exact: true })).toBeVisible();
  if (start !== 'Granska') await expect(savedDraft(page)).toContainText('Kontrollera och anpassa schemat');
  if (start === 'Lägg schema' && process.env.SCHEMA_SHOTS) {
    await page.screenshot({ path: `${process.env.SCHEMA_SHOTS}/anpassa-start-${page.viewportSize()?.width}.png`, animations: 'disabled' });
  }
  await repairButton(page).click();
  const title = scenario === 'blocker' ? 'Schemat behöver åtgärdas' : 'Granska anpassningen';
  const review = page.getByRole('region', { name: title, exact: true });
  const heading = review.getByRole('heading', { name: title, exact: true });
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
  await expect(publishButton(page)).toBeDisabled();
  expect(commands.map(c => c.action)).toEqual(['preview']);
  expect(commands[0]).toMatchObject({ repair: true });
  expect(commands[0]).not.toHaveProperty('reviewHash');
  expect(drafts.drafts.get(draftKey)).toEqual(saved);
  expect(server.calculations).toBe(0);
  if (process.env.SCHEMA_SHOTS) {
    await page.screenshot({ path: `${process.env.SCHEMA_SHOTS}/anpassa-${scenario}-${page.viewportSize()?.width}.png`, animations: 'disabled' });
  }
  return { review, commands, saved, server };
}

test('Anpassning av ett aktuellt sparat schema ger besked utan att spara en ny version', async ({ page, schemaDraftServer }) => {
  const saved = { ...await seedStaleDraft(schemaDraftServer, false), stale: false };
  schemaDraftServer.drafts.set(draftKey, saved);
  const commands = await mockRefresh(page, schemaDraftServer, saved, 'current');
  const server = await setup(page, schemaDraftServer);
  await expect(savedDraft(page)).toContainText('Sparat på servern');
  await openReview(page);
  await expect(page.getByRole('heading', { name: 'Anpassa det sparade schemat' })).toHaveCount(0);
  await repairButton(page).click();
  const region = page.getByRole('region', { name: 'Schemat är aktuellt', exact: true });
  await expect(region.getByRole('heading')).toBeFocused();
  await expect(region).toContainText('Inga hinder');
  await expect(region).toContainText('Du behöver inte spara någon ny version.');
  await expect(region.getByRole('button')).toHaveCount(1);
  if (process.env.SCHEMA_SHOTS) {
    await page.screenshot({ path: `${process.env.SCHEMA_SHOTS}/anpassa-aktuellt-${page.viewportSize()?.width}.png`, animations: 'disabled' });
  }
  await region.getByRole('button', { name: 'Stäng', exact: true }).click();
  await expect(region).toHaveCount(0);
  await expect(repairButton(page)).toBeFocused();
  expect(commands.map(c => c.action)).toEqual(['preview']);
  expect(schemaDraftServer.drafts.get(draftKey)).toEqual(saved);
  expect(schemaDraftServer.saves).toHaveLength(0);
  expect(server.calculations).toBe(0);
});

test('Anpassning från Lägg schema visar före, efter och orsak, kan avbrytas och sparar bara det granskade förslaget', async ({ page, schemaDraftServer }) => {
  const { review, commands, saved, server } = await startRepair(page, schemaDraftServer, 'adjust', 'Lägg schema');
  await expect(review).toContainText('Dina tidigare datumändringar följer med.');
  for (const change of repairs) {
    const row = review.getByRole('listitem').filter({ hasText: change.title });
    for (const message of [change.before, change.after, change.reason]) await expect(row).toContainText(message);
  }
  await review.getByRole('button', { name: 'Avbryt', exact: true }).click();
  await expect(repairButton(page)).toBeFocused();
  expect(commands).toHaveLength(1);
  expect(schemaDraftServer.drafts.get(draftKey)).toEqual(saved);
  await repairButton(page).click();
  await review.getByRole('button', { name: 'Spara anpassningen', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Schemat är uppdaterat', exact: true })).toBeFocused();
  await expect(savedDraft(page)).toContainText('Sparat på servern');
  await expect(savedDraft(page)).not.toContainText('Underlaget har ändrats');
  await expect(savedDraft(page).getByRole('button', { name: 'Kontrollera och anpassa schemat' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Granska anpassningen' })).toHaveCount(0);
  expect(commands.map(c => c.action)).toEqual(['preview', 'preview', 'apply']);
  expect(commands[2]).toMatchObject({ commandId: commands[1].commandId, repair: true, reviewHash });
  const updated = schemaDraftServer.drafts.get(draftKey)!;
  expect(updated).toMatchObject({ id: saved.id, revision: saved.revision + 1, locks: saved.locks, datedOverrides: saved.datedOverrides });
  expect(updated.placements.filter((p, index) => p.startMin !== saved.placements[index].startMin).map(p => p.lesson)).toEqual(repairs.map(r => r.lesson));
  expect(schemaDraftServer.saves).toHaveLength(0);
  expect(server.calculations).toBe(0);
  await page.reload();
  await expect(savedDraft(page)).toContainText('Sparat på servern');
  await expect(savedDraft(page).getByRole('button', { name: 'Kontrollera och anpassa schemat' })).toHaveCount(0);
  expect(commands).toHaveLength(3);
});

test('Anpassning från Förbered kan spara utan flytt när alla pass ligger kvar', async ({ page, schemaDraftServer }) => {
  const { review, commands, saved, server } = await startRepair(page, schemaDraftServer, 'unchanged', 'Förbered');
  await expect(review).toContainText('Inga pass behöver ändras.');
  await refreshSave(page).click();
  await expect(savedDraft(page)).toContainText('Sparat på servern');
  expect(commands.map(c => c.action)).toEqual(['preview', 'apply']);
  expect(schemaDraftServer.drafts.get(draftKey)).toMatchObject({ id: saved.id, placements: saved.placements, locks: saved.locks, datedOverrides: saved.datedOverrides });
  expect(server.calculations).toBe(0);
});

test('Anpassning från Granska stoppar sparande vid hinder och visar det flyttade tillfället med återgång', async ({ page, schemaDraftServer }) => {
  const { review, commands, saved } = await startRepair(page, schemaDraftServer, 'blocker', 'Granska');
  await expect(review).toContainText('Kan inte sparas');
  await expect(review).toContainText('Salen används redan vid det flyttade tillfället.');
  await expect(review).toContainText('Kontrollera sal och tid för passet.');
  await expect(review.getByRole('button', { name: /Spara/u })).toHaveCount(0);
  await review.getByRole('button', { name: 'Visa passet · Svenska' }).click();
  const context = page.getByRole('region', { name: 'Pass från granskningen', exact: true });
  await expect(context).toContainText(/11 maj.*15:00/u);
  await expect(context).toContainText('Veckovyn visar provet i stället.');
  await expect(context.getByRole('button', { name: 'Ändra tillfället' })).toHaveCount(0);
  await context.getByRole('button', { name: 'Tillbaka till granskningen' }).click();
  await expect(review.getByRole('heading', { name: 'Schemat behöver åtgärdas' })).toBeFocused();
  await review.getByRole('button', { name: 'Kontrollera anpassningen igen' }).click();
  await expect.poll(() => commands.map(c => c.action)).toEqual(['preview', 'preview']);
  const oppnaProv = review.getByRole('button', { name: 'Öppna provbokningen · Läsförståelse' });
  await expect(oppnaProv).toBeEnabled();
  await oppnaProv.click();
  const bokning = page.getByRole('dialog', { name: 'Ändra provbokning' });
  await expect(bokning.getByLabel('Provets namn')).toHaveValue('Läsförståelse');
  await expect(bokning.getByLabel('Provdatum')).toHaveValue('2027-05-11');
  await expect(bokning.getByLabel('Start', { exact: true })).toHaveValue('15:00');
  await expect(bokning.getByLabel('Slut', { exact: true })).toHaveValue('16:00');
  await bokning.getByRole('button', { name: 'Avbryt', exact: true }).click();
  await openReview(page);
  await expect(review.getByRole('heading', { name: 'Schemat behöver åtgärdas' })).toBeFocused();
  expect(schemaDraftServer.drafts.get(draftKey)).toEqual(saved);
  expect(schemaDraftServer.saves).toHaveLength(0);
});

test('Anpassning kräver ny granskning när underlaget ändras före sparandet', async ({ page, schemaDraftServer }) => {
  const { commands, saved } = await startRepair(page, schemaDraftServer, 'changedOnApply', 'Granska');
  await refreshSave(page).click();
  const region = page.getByRole('region', { name: 'Anpassa det sparade schemat', exact: true });
  await expect(region).toContainText('Schemat eller underlaget har ändrats sedan kontrollen.');
  await expect(refreshSave(page)).toHaveCount(0);
  await region.getByRole('button', { name: 'Läs schemautkastet igen', exact: true }).click();
  await expect(repairButton(page)).toBeEnabled();
  expect(commands.map(c => c.action)).toEqual(['preview', 'apply']);
  expect(schemaDraftServer.drafts.get(draftKey)).toEqual(saved);
});

test('Anpassning kontrollerar samma sparande vid förlorat svar', async ({ page, schemaDraftServer }) => {
  const { commands, saved } = await startRepair(page, schemaDraftServer, 'retry', 'Granska');
  await refreshSave(page).click();
  const region = page.getByRole('region', { name: 'Anpassa det sparade schemat', exact: true });
  await expect(region).toContainText('Sparandet kunde inte bekräftas.');
  await expect(page.getByRole('combobox', { name: 'Schemat gäller' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Ta fram nytt förslag från grunden' })).toBeDisabled();
  await region.getByRole('button', { name: 'Kontrollera sparandet', exact: true }).click();
  await expect(savedDraft(page)).toContainText('Sparat på servern');
  await expect(page.getByRole('combobox', { name: 'Schemat gäller' })).toBeEnabled();
  expect(commands.map(c => c.action)).toEqual(['preview', 'apply', 'apply']);
  expect(commands[2]).toEqual(commands[1]);
  expect(schemaDraftServer.drafts.get(draftKey)?.revision).toBe(saved.revision + 1);
});

test('Granska bevarar sal, tid, lås och datum när samma tjänstefördelning har publicerats', async ({ page, schemaDraftServer }) => {
  const saved = await seedStaleDraft(schemaDraftServer);
  const commands = await mockRefresh(page, schemaDraftServer, saved);
  const server = await setup(page, schemaDraftServer);
  await openReview(page);
  await expect(savedDraft(page)).toContainText('Underlaget har ändrats');
  await expect(publishButton(page)).toBeDisabled();

  await refreshButton(page).click();
  await expect(refreshHeading(page)).toBeVisible();
  await expect(refreshSave(page)).toBeEnabled();
  expect(commands.map(command => command.action)).toEqual(['preview']);
  expect(schemaDraftServer.drafts.get(draftKey)).toEqual(saved);
  await page.getByRole('button', { name: 'Avbryt', exact: true }).click();
  await expect(refreshHeading(page)).toHaveCount(0);
  expect(commands.map(command => command.action)).toEqual(['preview']);
  expect(schemaDraftServer.drafts.get(draftKey)).toEqual(saved);

  await refreshButton(page).click();
  await refreshSave(page).click();
  await expect(page.getByText('Schemat är kontrollerat mot den publicerade tjänstefördelningen.', { exact: true })).toBeVisible();
  await expect(publishButton(page)).toBeEnabled();
  expect(commands.map(command => command.action)).toEqual(['preview', 'preview', 'apply']);
  expect(commands[2].commandId).toBe(commands[1].commandId);
  expect(schemaDraftServer.drafts.get(draftKey)).toMatchObject({
    id: saved.id, revision: saved.revision + 1, stale: false, placements: saved.placements,
    locks: saved.locks, datedOverrides: saved.datedOverrides, base: { basis: { versionNo: 3, status: 'published' } },
  });

  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(savedDraft(page).getByText('Sparat på servern', { exact: true })).toBeVisible();
  expect(schemaDraftServer.drafts.get(draftKey)?.revision).toBe(saved.revision + 1);
  await page.getByRole('navigation', { name: 'Arbetsytor', exact: true }).getByRole('button', { name: 'Lägg schema', exact: true }).click();
  const locked = page.locator('.schema-week [data-lesson="pass-7"]');
  await expect(locked).toContainText('11:10');
  await expect(locked).toContainText('Syntetisk sal A');
  await expect(locked).toContainText('Låst');
  const interval = page.getByRole('region', { name: 'Grundschema eller faktiska tillfällen', exact: true });
  await interval.getByRole('button', { name: 'Datumintervall', exact: true }).click();
  await interval.getByLabel('Från', { exact: true }).fill('2027-05-11');
  await interval.getByLabel('Till', { exact: true }).fill('2027-05-11');
  const occurrence = page.locator('section[data-date="2027-05-11"] [data-occurrence="pass-4@2027-05-04"]');
  await expect(occurrence).toContainText('15:00');
  await expect(occurrence).toContainText('Syntetisk sal B');
  await expect(occurrence).toContainText('Ändrat tillfälle');
  expect(server.calculations).toBe(0);
  expect(server.commands).toEqual([]);
  expect(schemaDraftServer.saves).toEqual([]);
});

test('Granska visar datum och pass vid krock och sparar inget nytt schema', async ({ page, schemaDraftServer }) => {
  const saved = await seedStaleDraft(schemaDraftServer);
  const commands = await mockRefresh(page, schemaDraftServer, saved, 'conflict');
  const server = await setup(page, schemaDraftServer);
  await openReview(page);
  await refreshButton(page).click();
  await expect(page.getByText('Det sparade schemat behöver följas upp innan det kan kopplas till det aktuella underlaget.', { exact: true })).toBeVisible();
  await expect(page.getByText(/11 maj.*Svenska|Svenska.*11 maj/u)).toBeVisible();
  await expect(refreshSave(page)).toHaveCount(0);
  await expect(publishButton(page)).toBeDisabled();
  expect(commands.map(command => command.action)).toEqual(['preview']);
  expect(schemaDraftServer.drafts.get(draftKey)).toEqual(saved);
  expect(schemaDraftServer.saves).toEqual([]);
  expect(server.calculations).toBe(0);
});

test('En ny ändring i tjänstefördelningen stoppar kopplingen och läser om utkastet', async ({ page, schemaDraftServer }) => {
  const saved = await seedStaleDraft(schemaDraftServer);
  const commands = await mockRefresh(page, schemaDraftServer, saved, 'changed');
  const server = await setup(page, schemaDraftServer);
  await openReview(page);
  await refreshButton(page).click();
  await expect(page.getByText('Planeringsunderlaget har ändrats. Granska vad som påverkas innan du tar fram ett nytt förslag.', { exact: true })).toBeVisible();
  await expect(refreshSave(page)).toHaveCount(0);
  expect(schemaDraftServer.drafts.get(draftKey)).toEqual(saved);
  const { refreshEligible: _eligible, ...ineligible } = saved;
  schemaDraftServer.drafts.set(draftKey, ineligible);
  const reread = page.waitForResponse(response => response.url().endsWith('/api/schema/utkast/las'));
  await page.getByRole('button', { name: 'Läs schemautkastet igen', exact: true }).click();
  expect((await reread).ok()).toBe(true);
  await expect(refreshButton(page)).toHaveCount(0);
  await expect(repairButton(page)).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Ta fram nytt förslag från grunden', exact: true })).toBeVisible();
  await expect(publishButton(page)).toBeDisabled();
  expect(commands.map(command => command.action)).toEqual(['preview']);
  expect(schemaDraftServer.drafts.get(draftKey)).toEqual(ineligible);
  expect(schemaDraftServer.saves).toEqual([]);
  expect(server.calculations).toBe(0);
});

test('historik och tidigare tid prövas innan en ny revision sparas, publicerat lämnas orört', async ({ page, schemaDraftServer }) => {
  const prior = crypto.randomUUID();
  await page.route('**/api/lasar/nationella-prov/lasa', route => route.fulfill({ headers, json: {
    ...route.request().postDataJSON(), register: null, underlag: { gallerGymnasiet: true, deltagare: [], salar: [], vakter: [], skoldagar: null },
  } }));
  await page.route('**/api/schema/datum', route => {
    const input = route.request().postDataJSON() as SchemaDatumRequest;
    return route.fulfill({ headers, json: { contractVersion: input.contractVersion, grundFingerprint: input.grundFingerprint,
      fingerprint: proposal.fingerprint, datedOverrides: input.datedOverrides,
      checkedDates: [...new Set([...input.dates, ...input.datedOverrides.flatMap(d => [d.originalDate, d.date])])].sort(), violations: [], total: 0, timeChanges: [] } });
  });
  const originalDate = '2027-05-04';
  const original = schemaDatumOriginal(proposal, { lesson: 'pass-4', originalDate })!;
  const after = { title: original.lesson.title, lessonId: 'pass-4', term: 'vt', on: originalDate, originalOn: originalDate,
    startMin: original.lesson.startMin!, duration: original.length, teachers: ['Provlärare'], classes: ['BF26'], roomName: null, room: null, editable: true, locked: false };
  const before = { ...after, startMin: after.startMin - 10 };
  await page.route('**/api/schema/utkast/historik', route => route.fulfill({ headers, json: {
    ...route.request().postDataJSON(), versions: [], references: [{ publicationId: prior, period: 'vt', revision: 1, terms: ['vt'] }],
    rows: [{ kind: 'moved', before, after }], stale: false, unavailable: false, activities: false, conditionsChanged: false,
  } }));
  const server = await setup(page, schemaDraftServer);
  await calculate(page);
  const history = page.getByRole('region', { name: 'Versionshistorik' });
  await history.getByRole('button', { name: 'Jämför versioner' }).click();
  await expect(history).toContainText('VT · Publicerat 1');
  await history.getByRole('button', { name: 'Jämför dagen 2027-05-04' }).click();
  await expect(history.getByRole('heading', { name: 'Publicerat · 1 pass' })).toBeVisible();
  await history.getByRole('button', { name: 'Stäng dagen' }).click();
  const tries = schemaDraftServer.saves.length;
  const testTime = history.getByRole('button', { name: 'Pröva tidigare tid' });
  await testTime.click();
  await expect(history).toContainText('Tidigare tid fungerar');
  await history.getByRole('button', { name: 'Behåll utkastet' }).click();
  expect(schemaDraftServer.saves).toHaveLength(tries);
  await testTime.click();
  await history.getByRole('button', { name: 'Spara 1 tillfälle i utkastet' }).click();
  await expect(history).toContainText('Utkast 2');
  expect(schemaDraftServer.saves).toHaveLength(tries + 1);
  expect(schemaDraftServer.saves.at(-1)?.datedOverrides).toEqual([{ lesson: 'pass-4', originalDate, date: originalDate,
    startMin: before.startMin, durationMin: before.duration, room: null }]);
  expect(server.commands).toHaveLength(0);
});
