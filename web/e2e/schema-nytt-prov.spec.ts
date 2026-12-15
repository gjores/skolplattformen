// Skyddad arbetsyta med syntetiska rutter och samma samordnade sparanrop som produktflödet.
import { expect, schemaTestDraft, test, type Page, type SchemaDraftTestServer } from './schema-test';
import source from './schema-fixture';
import { mockUnderlag } from './schema-underlag-mock';
import { valjVeckoresurs } from './schema-vecko-val';
import { SCHEMA_CONTRACT_VERSION, type SchemaForslag, type SchemaKontrollRequest } from '../lib/schema-contract.ts';
import { SCHEMA_DRAFT_VERSION, parseSchemaDraftSave } from '../lib/schema-draft-contract.ts';
import { schemaDatumOriginal, type SchemaDatumRequest } from '../lib/schema-datum.ts';
import { parseSchemaNyttProvSave, type SchemaNyttProvSave } from '../lib/schema-nytt-prov.ts';
import { parseSchemaProvdagarRequest, schemaProvdagarScope } from '../lib/schema-provdagar.ts';
import { parseSchemaProvresursRequest, type SchemaProvresursApply, type SchemaProvresursPreview } from '../lib/schema-provresurser.ts';
import type { NationellProvbokning, NationellaProvUnderlag } from '../lib/nationella-prov.ts';

const headers = { 'X-Context-Epoch': '1' };
const originalDate = '2026-11-06', targetDate = '2026-11-13';
const lessonId = 'pass-55', durationMin = 75;
const base = structuredClone(source as unknown as SchemaForslag);
const exemplar = base.lessons.find(pass => pass.id === lessonId)!;
exemplar.durationMin = durationMin;
base.trims = base.trims.filter(trim => trim.lesson !== lessonId);
const occurrence = schemaDatumOriginal(base, { lesson: lessonId, originalDate })!;
const klass = base.resurser.klass.find(resource => resource.name === base.classes.find(c => exemplar.classIds.includes(c.id))?.name)!;
const kursrad = `${exemplar.title} · ${klass.name}`;
const scope = { contractVersion: SCHEMA_DRAFT_VERSION, unitId: base.unitId, schoolYear: base.schoolYear, period: base.period };
const key = `${scope.unitId}:${scope.schoolYear}:${scope.period}`;
const placements = base.lessons.flatMap(l => l.day === null || l.startMin === null ? [] : [{ lesson: l.id, day: l.day, startMin: l.startMin, room: l.roomId }]);
const replacement = { lesson: lessonId, originalDate, date: targetDate, startMin: 900, room: null, durationMin: occurrence.length };
const examId = '52a10000-0000-4000-8000-000000000090';
const sal = { id: 'sal-1', name: 'Provsalen' }, vakt = { ref: '52a10000-0000-4000-8000-000000000091', name: 'Provlärare Ada' };
const tidigareSal = { id: 'sal-2', name: 'Hörsalen' }, tidigareVakt = { ref: '52a10000-0000-4000-8000-000000000092', name: 'Provlärare Bo' };
const andraVakt = { ref: '52a10000-0000-4000-8000-000000000094', name: 'Provlärare Kim' };
const granskning = (page: Page) => page.getByRole('region', { name: 'Granska nytt schemaförslag', exact: true });

async function setup(page: Page, server: SchemaDraftTestServer, medKrock: boolean | 'sal' | 'omplanering' = false,
  inaktuellYta?: 'Förbered' | 'Lägg schema') {
  const { draft } = await schemaTestDraft(parseSchemaDraftSave({ ...scope, commandId: crypto.randomUUID(), draftId: null, expectedRevision: 0,
    name: 'Sparat schema', basisVillkor: base.villkor, workingVillkor: base.villkor, grundFingerprint: base.grundFingerprint,
    placements: [placements.find(p => p.lesson === lessonId)!], locks: [], intentional: [],
    datedOverrides: medKrock === 'omplanering' ? [replacement] : [], activityTypes: [] }), base);
  if (inaktuellYta) {
    draft.stale = true;
    await mockUnderlag(page);
  }
  server.drafts.set(key, draft);
  const plan = { provrevision: 1, sourceHash: `sha256:${'a'.repeat(64)}`, resultHash: `sha256:${'b'.repeat(64)}` };
  const bokning: NationellProvbokning = { id: examId, namn: 'Läsförståelse', datum: originalDate, startMin: 540, slutMin: 660,
    undervisning: 'undervisning:prov', mal: { slag: 'klass', ref: klass.ref }, tidsval: 'fast', salId: null, vakter: [], kontrolleradDatum: '2026-10-19' };
  const underlag: NationellaProvUnderlag = { gallerGymnasiet: true, deltagare: [{ ...klass, slag: 'klass',
    undervisningar: [{ ref: bokning.undervisning, title: exemplar.title }] }], salar: [sal], vakter: [vakt], skoldagar: [originalDate] };
  const bokningar = [bokning];
  if (medKrock === 'omplanering') {
    await page.clock.setFixedTime(new Date('2026-10-19T10:00:00Z'));
    underlag.salar.push(tidigareSal);
    underlag.vakter.push(tidigareVakt, andraVakt);
    bokning.salId = tidigareSal.id;
    bokning.vakter = [tidigareVakt.ref, andraVakt.ref];
    bokningar.push({ ...bokning, id: '52a10000-0000-4000-8000-000000000093', namn: 'Skrivuppgift',
      tidsval: 'period', startMin: 780, slutMin: 850 });
    await page.route('**/api/schema/datum', route => {
      const input = route.request().postDataJSON() as SchemaDatumRequest;
      return route.fulfill({ headers, json: { contractVersion: SCHEMA_CONTRACT_VERSION, grundFingerprint: input.grundFingerprint,
        fingerprint: base.fingerprint, datedOverrides: input.datedOverrides,
        checkedDates: [...new Set([...input.dates, originalDate, targetDate])].sort(), violations: [], total: 0, timeChanges: [] } });
    });
  }
  const omval = { previews: [] as SchemaProvresursPreview[], saves: [] as SchemaProvresursApply[],
    scenario: 'nytt' as 'nytt' | 'andrat' | 'passerat' | 'hinder' | 'tappat-kvitto' };
  let revision = 1, calculations = 0, examReads = 0;
  const combinedSaves: SchemaNyttProvSave[] = [], separateExamSaves: unknown[] = [];
  let slappSparande!: () => void;
  const hallSparande = new Promise<void>(resolve => { slappSparande = resolve; });

  await page.route('**/api/schema/diagnos', route => route.fulfill({ headers, json: { version: SCHEMA_CONTRACT_VERSION, findings: [] } }));
  await page.route('**/api/lasar/nationella-prov/lasa', route => {
    examReads++;
    return route.fulfill({ headers, json: { ...route.request().postDataJSON(),
      register: { revision, savedAt: '2026-10-19T08:00:00.000Z', document: { granskad: true, bokningar } }, underlag } });
  });
  await page.route('**/api/lasar/nationella-prov/spara', route => { separateExamSaves.push(route.request().postDataJSON()); return route.abort(); });
  await page.route('**/api/schema/provresurser', async route => {
    const request = parseSchemaProvresursRequest(route.request().postDataJSON());
    const grund = { unitId: scope.unitId, schoolYear: scope.schoolYear, period: scope.period, draftId: draft.id,
      expectedRevision: draft.revision, contentHash: draft.contentHash, provrevision: revision, bokningIds: [examId] };
    const hashes = { sourceHash: plan.sourceHash, resultHash: plan.resultHash };
    if (request.action === 'preview') {
      omval.previews.push(request);
      expect(request).toEqual({ ...grund, action: 'preview' });
      if (omval.scenario === 'hinder') return route.fulfill({ headers, status: 409, json: { code: 'conflict', details: {
        reason: 'schema_nytt_prov_unresolved', bookings: bokningar.length, resourceIssues: 1, remainingMinutes: 0, dateIssues: 0,
        bokningarMedHinder: [{ id: examId, namn: bokning.namn, datum: bokning.datum, deltagarnamn: klass.name, problem: ['sal_saknas'] }],
      } } });
      return route.fulfill({ headers, json: { ...grund, ...hashes, passeradeIds: omval.scenario === 'passerat' ? [examId] : [],
        tilldelningar: [{ id: examId, salId: sal.id, vakter: [vakt.ref, andraVakt.ref] }] } });
    }
    omval.saves.push(request);
    expect(request).toEqual({ ...grund, ...hashes, action: 'apply', commandId: request.commandId });
    if (omval.scenario === 'andrat') {
      revision++;
      return route.fulfill({ status: 409, headers, json: { code: 'conflict', details: { reason: 'schema_provforslag_changed' } } });
    }
    await hallSparande;
    bokning.salId = sal.id;
    bokning.vakter = [vakt.ref, andraVakt.ref];
    bokning.motorval = { sal: draft.id, vakter: bokning.vakter.map(ref => ({ ref, draftId: draft.id })) };
    revision++;
    if (omval.scenario === 'tappat-kvitto') return route.abort();
    return route.fulfill({ headers, json: { draftId: draft.id, commandId: request.commandId, revision: draft.revision, provrevision: revision } });
  });
  await page.route('**/api/schema/provdagar', route => {
    const request = parseSchemaProvdagarRequest(route.request().postDataJSON());
    const key = { lesson: lessonId, originalDate };
    const flyttad = medKrock === 'omplanering' || revision === 2;
    const installda = !flyttad && request.dates.includes(originalDate) ? [{ ...key, date: originalDate }] : [];
    const ersatta = flyttad && (request.dates.includes(originalDate) || request.dates.includes(targetDate)) ? [{ ...key, date: targetDate }] : [];
    return route.fulfill({ headers, json: { ...schemaProvdagarScope(request), installda, ersatta, deltagare: bokningar.map(b => ({ provId: b.id, refs: [klass.ref] })) } });
  });
  await page.route('**/api/schema/forslag', route => {
    const request = route.request().postDataJSON();
    expect(request).toMatchObject({ planeraProv: true, unitId: scope.unitId, schoolYear: scope.schoolYear, period: scope.period });
    calculations++;
    if (medKrock === 'sal') {
      expect(request.jamforSalar).toBe(true);
      const rooms = [{ id: 'sal-2', name: 'Sal 2' }, { id: 'sal-8', name: 'Sal 8' }];
      const lessons = base.lessons.map(l => l.id === lessonId || l.id === 'pass-1' ? { ...l, roomIds: rooms.map(s => s.id) } : l);
      return route.fulfill({ headers, json: { ...base, rooms, lessons, villkor: request.villkor,
        saljamforelse: { fran: 'sal-2', hinder: { bookings: 1, resourceIssues: 0, remainingMinutes: 0, dateIssues: 1,
          datumkonflikter: [{ datum: targetDate, kod: 'room_clash', meddelande: 'Sal 2 är dubbelbokad.', bokningIds: [], pass: [
            { id: lessonId, titel: exemplar.title, deltagarnamn: klass.name, datum: targetDate, originalDatum: originalDate,
              tillfallesId: lessonId + '@' + originalDate, startMin: 900, slutMin: 975 },
            { id: 'pass-1', titel: 'Svenska', deltagarnamn: 'BF26', datum: targetDate, originalDatum: targetDate,
              tillfallesId: 'pass-1@' + targetDate, startMin: 970, slutMin: 1040 },
          ] }] },
        alternativ: [{ ...plan, draftId: draft.id, expectedRevision: draft.revision, bookings: 1, moveCount: 1, replacedMinutes: durationMin,
          salbyte: { fran: 'sal-2', till: { ...replacement, room: 'sal-8' } }, bevaradeDatum: [] }] },
      } });
    }
    if (medKrock) return route.fulfill({ status: 409, headers, json: { code: 'conflict', details: {
      reason: 'schema_nytt_prov_unresolved', bookings: bokningar.length, resourceIssues: 0, remainingMinutes: 0, dateIssues: 1,
      grundschema: { antalPass: 1, placerade: 1, pass: [{ id: lessonId, titel: exemplar.title, deltagarnamn: klass.name, dag: 4, startMin: 540, slutMin: 615 }] },
      datumkonflikter: medKrock === 'omplanering' ? [{ datum: originalDate, kod: 'room_clash',
        meddelande: 'Hörsalen är dubbelbokad.', bokningIds: [examId], pass: [
          { id: 'prov-' + examId, titel: bokning.namn, deltagarnamn: klass.name, datum: originalDate,
            originalDatum: null, tillfallesId: null, startMin: bokning.startMin, slutMin: bokning.slutMin },
          { id: 'pass-1', titel: 'Svenska', deltagarnamn: 'BF26', datum: originalDate,
            originalDatum: originalDate, tillfallesId: 'pass-1@' + originalDate, startMin: 600, slutMin: 665 },
        ] }] : [{ datum: targetDate, kod: 'class_clash', meddelande: 'Klassen har två samtidiga pass.', bokningIds: [],
        pass: [{ id: lessonId, titel: exemplar.title, deltagarnamn: klass.name, datum: targetDate, originalDatum: originalDate,
          tillfallesId: `${lessonId}@${originalDate}`, startMin: 900, slutMin: 975 }] }],
    } } });
    return route.fulfill({ headers, json: { ...base, villkor: request.villkor, provplanering: { ...plan, draftId: draft.id, expectedRevision: draft.revision,
      bookings: 1, moveCount: 1, replacedMinutes: durationMin, undervisning: [{ ref: 'undervisning:synthetic:pass-55', title: kursrad,
        bortfallMin: durationMin, ersattMin: durationMin, kvarMin: 0 }], bevaradeDatum: [] } } });
  });
  await page.route('**/api/schema/kontroll', route => {
    const request = route.request().postDataJSON() as SchemaKontrollRequest;
    const rooms = Object.fromEntries(request.placements.flatMap(p => p.room === null ? [] : [[p.lesson, p.room]]));
    return route.fulfill({ headers, json: { ...draft.control, grundFingerprint: request.grundFingerprint, fingerprint: base.fingerprint, rooms,
      metrics: { ...base.metrics, placed: request.placements.length, unplaced: base.metrics.lessons - request.placements.length } } });
  });
  await page.route('**/api/schema/forslag/spara', async route => {
    const request = parseSchemaNyttProvSave(route.request().postDataJSON());
    expect(request.prov).toEqual(medKrock === 'sal' ? { ...plan, salbyte: { fran: 'sal-2', till: { ...replacement, room: 'sal-8' } } } : plan);
    expect(request.save).toMatchObject({ ...scope, name: draft.name, draftId: draft.id, expectedRevision: draft.revision, placements, datedOverrides: [] });
    combinedSaves.push(request);
    await hallSparande;
    const stored = await schemaTestDraft({ ...request.save, datedOverrides: [request.prov.salbyte?.till ?? replacement] },
      medKrock === 'sal' ? { ...base, rooms: [{ id: 'sal-2', name: 'Sal 2' }, { id: 'sal-8', name: 'Sal 8' }] } : base, null, draft);
    server.drafts.set(key, stored.draft);
    bokning.salId = sal.id; bokning.vakter = [vakt.ref]; revision++;
    return route.fulfill({ headers, json: { ...scope, draftId: draft.id, commandId: request.save.commandId, revision: stored.draft.revision } });
  });

  await page.goto('/e2e/fixtures/schema-personal-preview.html');
  await expect(page.getByText(draft.stale ? 'Underlaget har ändrats' : 'Sparat på servern', { exact: true })).toBeVisible();
  await expect.poll(() => examReads).toBeGreaterThan(0);
  const yta = inaktuellYta ?? 'Granska';
  await page.getByRole('navigation', { name: 'Arbetsytor', exact: true }).getByRole('button', { name: yta, exact: true }).click();
  const knapp = inaktuellYta ? 'Ta fram nytt förslag från grunden' : 'Räkna om schemat';
  const start = page.getByRole('button', { name: knapp, exact: true });
  await expect(start).toBeEnabled();
  await start.click();
  const panel = granskning(page);
  if (!medKrock) await expect(panel).toContainText('1 nationella prov ingår. 75 minuter undervisning');
  await expect.poll(() => calculations).toBe(1);
  return { draft, panel, bokning, bokningar, omval, combinedSaves, separateExamSaves, provrevision: () => revision, antalBerakningar: () => calculations,
    provlasningar: () => examReads, slappSparande };
}

test('Granska ersätter hela undervisningstillfället när schema och prov sparas tillsammans', async ({ page, schemaDraftServer: server }) => {
  const state = await setup(page, server);
  await state.panel.getByText('Undervisning som ersätts efter nationella prov', { exact: true }).click();
  const row = state.panel.getByRole('row', { name: new RegExp(kursrad) });
  await expect(row.getByRole('cell', { name: '75 min', exact: true })).toHaveCount(2);
  expect(state.combinedSaves).toHaveLength(0);
  expect(server.drafts.get(key)).toEqual(state.draft);
  try {
    await state.panel.getByRole('button', { name: 'Använd förslaget', exact: true }).click();
    await expect.poll(() => state.combinedSaves.length).toBe(1);
    await expect(state.panel.getByRole('button', { name: 'Sparar förslaget…', exact: true })).toBeDisabled();
    expect(state.provrevision()).toBe(1);
    expect(server.drafts.get(key)).toEqual(state.draft);
  } finally {
    state.slappSparande();
  }

  await expect(state.panel).toHaveCount(0);
  await expect(page.getByText('Sparat på servern', { exact: true })).toBeVisible();
  expect(server.drafts.get(key)).toMatchObject({ revision: state.draft.revision + 1, datedOverrides: [replacement] });
  expect(state.provrevision()).toBe(2);
  expect(state.bokning).toMatchObject({ salId: sal.id, vakter: [vakt.ref] });
  expect(server.saves).toHaveLength(0);
  expect(state.separateExamSaves).toHaveLength(0);

  await page.locator('summary').filter({ hasText: 'Bokade nationella prov' }).click();
  await page.getByRole('button', { name: /Visa provdagen för/u }).click();
  const kalenderpass = page.locator(`[data-prov="${examId}"]`);
  await expect(kalenderpass).toContainText(sal.name);
  await expect(kalenderpass).toContainText(vakt.name);
  await expect(page.locator(`[data-occurrence="${occurrence.key}"]`)).toHaveCount(0);
});

test('Granska kan avvisa provomräkningen utan att skriva någon av planerna', async ({ page, schemaDraftServer: server }) => {
  const state = await setup(page, server);
  await state.panel.getByRole('button', { name: 'Behåll nuvarande schema', exact: true }).click();
  await expect(state.panel).toHaveCount(0);
  expect(state.combinedSaves).toHaveLength(0);
  expect(state.separateExamSaves).toHaveLength(0);
  expect(server.saves).toHaveLength(0);
  expect(state.provrevision()).toBe(1);
  expect(server.drafts.get(key)).toEqual(state.draft);
});

test('Det berörda tillfället visas rött i det stoppade schemaförslaget', async ({ page, schemaDraftServer: server }) => {
  const state = await setup(page, server, true);
  await expect(page.getByRole('heading', { name: 'Provplaneringen behöver ses över', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Visa krockarna i förslaget', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Förhandsgranskning av schemaförslaget', exact: true });
  const row = dialog.locator(`[data-provkonflikt-tillfalle="${lessonId}@${originalDate}"]`);
  await expect(row).toHaveClass(/border-destructive/u);
  await expect(row).toContainText('Krock');
  await expect(row).toContainText('15:00–16:15');
  await expect(dialog.getByText('Klassen har två samtidiga pass.')).toBeVisible();
  await dialog.getByText('Visa grundschemat', { exact: true }).click();
  await expect(dialog.getByRole('table', { name: 'Undervisningspass i grundschemat' }).getByText('09:00–10:15')).toBeVisible();
  expect(state.antalBerakningar()).toBe(1);
  expect(server.drafts.get(key)).toEqual(state.draft);
  expect(state.combinedSaves).toHaveLength(0);
  expect(state.separateExamSaves).toHaveLength(0);
});

for (const yta of ['Förbered', 'Lägg schema'] as const) test(`${yta} med inaktuellt utkast kan granska datumkrocken och öppna läsårets provbokningar`, async ({ page, schemaDraftServer: server }) => {
  const state = await setup(page, server, true, yta);
  await expect(page.getByRole('heading', { name: 'Provplaneringen behöver ses över', exact: true })).toBeVisible();
  const granska = page.getByRole('button', { name: 'Granska provbokningarna', exact: true });
  const visa = page.getByRole('button', { name: 'Visa krockarna i förslaget', exact: true });
  await expect(granska).toBeEnabled();
  await expect(visa).toBeEnabled();
  await visa.click();
  const dialog = page.getByRole('dialog', { name: 'Förhandsgranskning av schemaförslaget', exact: true });
  await expect(dialog.getByText('Klassen har två samtidiga pass.')).toBeVisible();
  await expect(dialog.locator(`[data-provkonflikt-tillfalle="${lessonId}@${originalDate}"]`)).toContainText('15:00–16:15');
  await dialog.getByRole('button', { name: 'Stäng', exact: true }).click();
  await expect(visa).toBeFocused();
  await granska.click();
  const plan = page.locator('[data-nationella-prov]');
  await expect(plan.getByRole('heading', { name: 'Provplan 2026/27', exact: true })).toBeInViewport();
  const rad = plan.getByRole('row').filter({ hasText: state.bokning.namn });
  await expect(rad).toContainText(klass.name);
  await expect(rad).toContainText('09:00–11:00');
  await rad.getByRole('button', { name: `Ändra ${state.bokning.namn} för ${klass.name}` }).click();
  const redigera = page.getByRole('dialog', { name: 'Ändra provbokning' });
  await expect(redigera.getByLabel('Provets namn')).toHaveValue(state.bokning.namn);
  await expect(redigera.getByLabel('Provdatum')).toHaveValue(originalDate);
  await redigera.getByRole('button', { name: 'Avbryt', exact: true }).click();
  expect(state.antalBerakningar()).toBe(1);
  expect(state.combinedSaves).toHaveLength(0);
  expect(state.separateExamSaves).toHaveLength(0);
  expect(server.saves).toHaveLength(0);
  expect(server.drafts.get(key)).toEqual(state.draft);
});

for (const stale of [true, false]) test(`Godkänd kontroll av ${stale ? 'inaktuellt' : 'aktuellt'} schema rensar gamla provfel även efter byte av arbetsyta`, async ({ page, schemaDraftServer: server }) => {
  const state = await setup(page, server, 'omplanering', stale ? 'Lägg schema' : undefined);
  const { draft } = state;
  const warning = page.getByRole('heading', { name: 'Provplaneringen behöver ses över', exact: true });
  const conflicts = page.getByRole('button', { name: 'Visa krockarna i förslaget', exact: true });
  await expect(warning).toBeVisible();
  await expect(conflicts).toBeEnabled();
  let checks = 0;
  await page.route('**/api/schema/utkast/aktualisera', route => {
    expect(route.request().postDataJSON()).toMatchObject({ ...scope, draftId: draft.id, expectedRevision: draft.revision,
      contentHash: draft.contentHash, repair: true, action: 'preview' });
    checks++;
    const blockers = !stale && checks === 1 ? [{ date: targetDate, title: kursrad, reason: 'Provsalen saknar platser.',
      action: 'Kontrollera salens kapacitet.', lessonIds: [lessonId] }] : [];
    return route.fulfill({ headers, json: { ...scope, ready: true, draftId: draft.id, revision: draft.revision, contentHash: draft.contentHash,
      repair: { unchanged: draft.placements.length, moves: draft.datedOverrides.length, locks: 0, exams: state.bokningar.length,
        changes: [], blockers, reviewHash: stale ? 'sha256:' + 'a'.repeat(64) : null, ...(!stale && !blockers.length && { current: true }) } } });
  });
  await page.getByRole('button', { name: 'Kontrollera och anpassa schemat', exact: true }).click();
  if (!stale) {
    const blocked = page.getByRole('region', { name: 'Schemat behöver åtgärdas' });
    await expect(blocked).toContainText('Provsalen saknar platser.');
    await expect(warning).toBeVisible();
    await expect(blocked.getByRole('button', { name: /Spara/u })).toHaveCount(0);
    await blocked.getByRole('button', { name: 'Kontrollera anpassningen igen' }).click();
  }
  const review = page.getByRole('region', { name: stale ? 'Granska anpassningen' : 'Schemat är aktuellt', exact: true });
  await expect(review).toContainText(stale ? 'Klar att spara' : 'Inga hinder');
  await expect(warning).toHaveCount(0);
  await expect(conflicts).toHaveCount(0);
  await expect(page.getByText('Provsalen saknar platser.')).toHaveCount(0);
  await review.getByRole('button', { name: stale ? 'Avbryt' : 'Stäng', exact: true }).click();
  await expect(review).toHaveCount(0);
  const tabs = page.getByRole('navigation', { name: 'Arbetsytor', exact: true });
  for (const name of ['Förbered', 'Lägg schema', 'Granska']) {
    await tabs.getByRole('button', { name, exact: true }).click();
    await expect(warning).toHaveCount(0);
    await expect(conflicts).toHaveCount(0);
  }
  // Ett nytt misslyckat försök ska fortfarande visa sitt eget hinder.
  await page.getByRole('button', { name: stale ? 'Ta fram nytt förslag från grunden' : 'Räkna om schemat', exact: true }).click();
  await expect(warning).toBeVisible();
  await expect(conflicts).toBeEnabled();
  expect(checks).toBe(stale ? 1 : 2);
  expect(state.antalBerakningar()).toBe(2);
  expect(state.combinedSaves).toHaveLength(0);
  expect(state.separateExamSaves).toHaveLength(0);
  expect(server.saves).toHaveLength(0);
  expect(server.drafts.get(key)).toEqual(draft);
});

const omvalsKnapp = (page: Page) => page.getByRole('button', { name: 'Planera om valda prov…', exact: true });
const omvalsDialog = (page: Page) => page.getByRole('dialog', { name: 'Planera om prov', exact: true });
const granskaResurser = (page: Page) => omvalsDialog(page).getByRole('button', { name: 'Granska nya salar och provvakter', exact: true });
const sparaResurser = (page: Page) => omvalsDialog(page).getByRole('button', { name: 'Spara sal och provvakter', exact: true });

function oforandratSchema(server: SchemaDraftTestServer, state: Awaited<ReturnType<typeof setup>>) {
  expect(state.antalBerakningar()).toBe(1);
  expect(state.combinedSaves).toHaveLength(0);
  expect(state.separateExamSaves).toHaveLength(0);
  expect(server.saves).toHaveLength(0);
  expect(server.drafts.get(key)).toEqual(state.draft);
  expect(server.drafts.get(key)?.datedOverrides).toEqual([replacement]);
}

async function franBokadeProv(page: Page, passerat = false) {
  await page.reload();
  await expect(page.getByText('Sparat på servern', { exact: true })).toBeVisible();
  await page.getByRole('navigation', { name: 'Arbetsytor' }).getByRole('button', { name: 'Lägg schema', exact: true }).click();
  await page.locator('summary').filter({ hasText: 'Bokade nationella prov' }).click();
  await omvalsKnapp(page).click();
  const dialog = omvalsDialog(page);
  await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(0);
  if (passerat) await expect(dialog.getByRole('checkbox', { name: /Läsförståelse.*Starttiden har passerat/u })).toBeEnabled();
  await dialog.getByRole('checkbox', { name: /Läsförståelse/u }).check();
  if (passerat && process.env.SCHEMA_SHOTS) {
    await page.screenshot({ path: `${process.env.SCHEMA_SHOTS}/prov-val-${page.viewportSize()?.width}.png`, animations: 'disabled' });
  }
  await granskaResurser(page).click();
  await expect(dialog.getByRole('heading', { name: 'Omplanerade prov' })).toBeVisible();
  return dialog;
}

for (const yta of ['Lägg schema', 'Granska'] as const) test(`Planera om valda prov i ${yta} ändrar bara sal och provvakter på valt prov och bevarar tidigare flyttar`, async ({ page, schemaDraftServer: server }) => {
  const state = await setup(page, server, 'omplanering', yta === 'Lägg schema' ? yta : undefined);
  const tidigare = structuredClone(state.bokningar);
  const oppna = omvalsKnapp(page);
  await expect(oppna).toBeEnabled();
  await oppna.click();
  const dialog = omvalsDialog(page);
  await expect(dialog.getByRole('checkbox')).toHaveCount(2);
  await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await expect(granskaResurser(page)).toBeDisabled();
  await expect(dialog.getByText('Berörs av avvikelse')).toHaveCount(1);
  await dialog.getByRole('checkbox', { name: /Skrivuppgift/u }).check();
  await dialog.getByRole('button', { name: 'Avbryt', exact: true }).click();
  await expect(oppna).toBeFocused();
  expect(state.omval.previews).toHaveLength(0);
  await oppna.click();
  await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await dialog.getByRole('checkbox', { name: /Läsförståelse/u }).check();
  await expect(dialog.getByRole('checkbox', { name: /Skrivuppgift/u })).not.toBeChecked();
  await granskaResurser(page).click();
  await expect(dialog.getByRole('heading', { name: 'Omplanerade prov' })).toBeVisible();
  await expect(dialog).toContainText(state.bokning.namn);
  await expect(dialog).not.toContainText('Skrivuppgift');
  await expect(dialog).toContainText(tidigareSal.name);
  await expect(dialog).toContainText(tidigareVakt.name);
  await expect(dialog).toContainText(sal.name);
  await expect(dialog).toContainText(`${vakt.name}, ${andraVakt.name}`);
  expect(state.omval.previews).toHaveLength(1);
  expect(state.bokningar).toEqual(tidigare);
  expect(state.omval.saves).toHaveLength(0);
  try {
    await sparaResurser(page).click();
    await expect.poll(() => state.omval.saves.length).toBe(1);
    expect(state.bokningar).toEqual(tidigare);
    await expect(dialog.getByRole('button', { name: 'Avbryt', exact: true })).toBeDisabled();
  } finally {
    state.slappSparande();
  }
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(/Sal och provvakter har sparats/u)).toBeVisible();
  if (state.draft.stale) await expect(page.getByText('Underlaget har ändrats', { exact: true })).toBeVisible();
  await page.getByRole('navigation', { name: 'Arbetsytor' }).getByRole('button', { name: 'Förbered', exact: true }).click();
  await page.getByRole('navigation', { name: 'Förbered arbetsområden' }).getByRole('button', { name: 'Prov och aktiviteter' }).click();
  const rader = page.locator('[data-nationella-prov]').getByRole('row');
  await expect(rader.filter({ hasText: 'Läsförståelse' })).toContainText(sal.name);
  await expect(rader.filter({ hasText: 'Läsförståelse' })).toContainText(`${vakt.name}, ${andraVakt.name}`);
  await expect(rader.filter({ hasText: 'Skrivuppgift' })).toContainText(tidigareSal.name);
  await expect(rader.filter({ hasText: 'Skrivuppgift' })).toContainText(tidigareVakt.name);
  expect(state.bokningar[1]).toEqual(tidigare[1]);
  expect(state.omval.saves).toHaveLength(1);
  expect(state.provrevision()).toBe(2);
  if (!state.draft.stale) {
    await page.reload();
    await expect(page.getByText('Sparat på servern', { exact: true })).toBeVisible();
    await page.getByRole('navigation', { name: 'Arbetsytor' }).getByRole('button', { name: 'Lägg schema', exact: true }).click();
    await valjVeckoresurs(page, klass.name, 'Klass');
    const datum = page.getByRole('region', { name: 'Grundschema eller faktiska tillfällen' });
    await datum.getByRole('button', { name: 'Datumintervall', exact: true }).click();
    await datum.getByLabel('Från', { exact: true }).fill(targetDate);
    await datum.getByLabel('Till', { exact: true }).fill(targetDate);
    await expect(page.locator(`[data-date="${targetDate}"] [data-occurrence="${occurrence.key}"]`)).toContainText('15:00–16:15');
  }
  oforandratSchema(server, state);
});

test('Planera om valda prov från Bokade nationella prov går att ändra och avvisa utan skrivning', async ({ page, schemaDraftServer: server }) => {
  const state = await setup(page, server, 'omplanering');
  await expect(omvalsKnapp(page)).toBeEnabled();
  const tidigare = structuredClone(state.bokningar);
  const dialog = await franBokadeProv(page);
  await dialog.getByRole('button', { name: 'Ändra urval' }).click();
  await expect(dialog.getByRole('checkbox', { name: /Läsförståelse/u })).toBeChecked();
  await expect(sparaResurser(page)).toHaveCount(0);
  await granskaResurser(page).click();
  await expect(sparaResurser(page)).toBeEnabled();
  await dialog.getByRole('button', { name: 'Avbryt', exact: true }).click();
  await expect(omvalsKnapp(page)).toBeFocused();
  expect(state.omval.previews).toHaveLength(2);
  expect(state.omval.saves).toHaveLength(0);
  expect(state.bokningar).toEqual(tidigare);
  oforandratSchema(server, state);
});

test('Planera om valda prov kräver nytt urval om provplanen ändrats efter granskning', async ({ page, schemaDraftServer: server }) => {
  const state = await setup(page, server, 'omplanering');
  await expect(omvalsKnapp(page)).toBeEnabled();
  state.omval.scenario = 'andrat';
  const tidigare = structuredClone(state.bokningar);
  const dialog = await franBokadeProv(page);
  const antal = state.provlasningar();
  await sparaResurser(page).click();
  await expect(dialog).toContainText('Provplanen eller underlaget har ändrats');
  await dialog.getByRole('button', { name: 'Läs in provplanen igen', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(state.provlasningar).toBeGreaterThan(antal);
  await omvalsKnapp(page).click();
  await expect(dialog.getByRole('checkbox')).toHaveCount(2);
  await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await expect(granskaResurser(page)).toBeDisabled();
  expect(state.omval.saves).toHaveLength(1);
  expect(state.bokningar).toEqual(tidigare);
  oforandratSchema(server, state);
});

test('Planera om valda prov tillåter ett passerat prov efter en särskild bekräftelse', async ({ page, schemaDraftServer: server }) => {
  const state = await setup(page, server, 'omplanering');
  await expect(omvalsKnapp(page)).toBeEnabled();
  state.omval.scenario = 'passerat';
  await page.clock.setFixedTime(new Date('2026-11-09T10:00:00Z'));
  const dialog = await franBokadeProv(page, true);
  await expect(dialog.getByRole('alert')).toContainText('Provets starttid har passerat. Det du sparar ändrar planeringen i efterhand.');
  const bekrafta = dialog.getByRole('checkbox', { name: /Jag vill ändra provplanen trots att starttiden har passerat/u });
  await expect(bekrafta).not.toBeChecked();
  await expect(sparaResurser(page)).toBeDisabled();
  if (process.env.SCHEMA_SHOTS) {
    await page.screenshot({ path: `${process.env.SCHEMA_SHOTS}/prov-granskning-${page.viewportSize()?.width}.png`, animations: 'disabled' });
  }
  expect(state.omval.saves).toHaveLength(0);
  await bekrafta.check();
  await expect(sparaResurser(page)).toBeEnabled();
  await dialog.getByRole('button', { name: 'Ändra urval' }).click();
  await granskaResurser(page).click();
  await expect(sparaResurser(page)).toBeDisabled();
  await expect(bekrafta).not.toBeChecked();
  await bekrafta.check();
  state.slappSparande();
  await sparaResurser(page).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(/Sal och provvakter har sparats/u)).toBeVisible();
  expect(state.omval.saves).toHaveLength(1);
  oforandratSchema(server, state);
});

test('Planera om valda prov öppnar rätt provbokning om det saknas ledig sal', async ({ page, schemaDraftServer: server }) => {
  const state = await setup(page, server, 'omplanering', 'Förbered');
  state.omval.scenario = 'hinder';
  await omvalsKnapp(page).click();
  const dialog = omvalsDialog(page);
  await dialog.getByRole('checkbox', { name: /Läsförståelse/u }).check();
  await granskaResurser(page).click();
  await expect(dialog).toContainText('Ingen ledig sal rymmer deltagarna.');
  await dialog.getByRole('button', { name: /Öppna provbokningen/u }).click();
  const redigera = page.getByRole('dialog', { name: 'Ändra provbokning' });
  await expect(redigera.getByLabel('Provets namn')).toHaveValue(state.bokning.namn);
  await expect(redigera.getByLabel('Provdatum')).toHaveValue(originalDate);
  await expect(redigera.getByLabel('Lås sal')).toHaveValue(tidigareSal.id);
  await redigera.getByRole('button', { name: 'Avbryt', exact: true }).click();
  expect(state.omval.saves).toHaveLength(0);
  oforandratSchema(server, state);
});

test('Planera om valda prov kan hämta aktuella bokningar vid tappat kvitto utan ny skrivning', async ({ page, schemaDraftServer: server }) => {
  const state = await setup(page, server, 'omplanering');
  await expect(omvalsKnapp(page)).toBeEnabled();
  state.omval.scenario = 'tappat-kvitto';
  const dialog = await franBokadeProv(page);
  const antal = state.provlasningar();
  state.slappSparande();
  await sparaResurser(page).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(page.getByText(/Sal och provvakter har sparats/u)).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Hämta aktuella provbokningar' }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(state.provlasningar).toBeGreaterThan(antal);
  const bokning = page.getByRole('dialog', { name: 'Ändra provbokning' });
  await expect(bokning.getByLabel('Provets namn')).toHaveValue(state.bokning.namn);
  await expect(bokning.getByLabel('Lås sal')).toHaveValue(sal.id);
  await expect(bokning.getByRole('checkbox', { name: vakt.name })).toBeChecked();
  await expect(bokning.getByRole('checkbox', { name: andraVakt.name })).toBeChecked();
  expect(state.omval.saves).toHaveLength(1);
  oforandratSchema(server, state);
});

test('en enda salskrock går att pröva, jämföra och spara utan ny veckoberäkning', async ({ page, schemaDraftServer: server }) => {
  const state = await setup(page, server, 'sal');
  await page.getByRole('button', { name: 'Pröva salbyte', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Förhandsgranskning av schemaförslaget', exact: true });
  await expect(dialog).toContainText('Sal 2 är dubbelbokad 16:10–16:15 (5 minuter)');
  await expect(dialog.locator('[data-provkonflikt-tillfalle]')).toHaveCount(2);
  await dialog.getByRole('button', { name: /Pröva Sal 8/ }).click();
  await expect(dialog).toContainText('Sal 2 → Sal 8');
  await expect(dialog).toContainText('15:00–16:15');
  await dialog.getByRole('button', { name: 'Granska förslaget med salbytet' }).click();
  await expect(state.panel).toContainText('Sal 2 → Sal 8');
  expect(state.antalBerakningar()).toBe(1);
  expect(state.combinedSaves).toHaveLength(0);
  expect(server.drafts.get(key)).toEqual(state.draft);
  state.slappSparande();
  await state.panel.getByRole('button', { name: 'Använd förslaget', exact: true }).click();
  await expect(state.panel).toHaveCount(0);
  await expect(page.getByText('Sparat på servern', { exact: true })).toBeVisible();
  expect(state.antalBerakningar()).toBe(1);
  expect(state.combinedSaves).toHaveLength(1);
  expect(server.drafts.get(key)).toMatchObject({ datedOverrides: [{ ...replacement, room: 'sal-8' }] });
});

test('en föreslagen salskrock kan avvisas innan granskningen', async ({ page, schemaDraftServer: server }) => {
  const state = await setup(page, server, 'sal');
  await page.getByRole('button', { name: 'Behåll nuvarande schema', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pröva salbyte' })).toHaveCount(0);
  expect(server.drafts.get(key)).toEqual(state.draft);
  expect(state.combinedSaves).toHaveLength(0);
  expect(server.saves).toHaveLength(0);
});
