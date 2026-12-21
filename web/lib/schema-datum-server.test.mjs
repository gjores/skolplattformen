// Riktiga POST-/mandat-/MFA-/CSRF-/auditfunktioner. Session, databassvar och motor är uttryckliga stubbar.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { SCHEMA_CONTRACT_VERSION } from './schema-contract.ts';
import { datumFixture } from './schema-datum-fixture.mjs';
import { parseSchemaDatumSvar } from './schema-datum.ts';
import { parseSchemaProvresursForslag, parseSchemaProvresursKvitto } from './schema-provresurser.ts';
import { parseSchemaProvforslagSvar } from './schema-provforslag.ts';
import { parseSchemaNyttProvForslag, parseSchemaNyttProvSaveReply } from './schema-nytt-prov.ts';
import { schemaDateradAktivitetsdefinition } from './schema-daterad-aktivitet.ts';
import { SCHEMA_DRAFT_VERSION, parseSchemaDraftRefreshConflicts, parseSchemaDraftRefreshPreviewReply, schemaDraftHash, verifySchemaDraftRefreshReply } from './schema-draft-contract.ts';
import { buildSchemaUnderlag } from './schema-underlag.ts';
const id = n => `73111600-0000-4000-8000-${String(n).padStart(12, '0')}`, issuer = 'http://host.docker.internal:8180/realms/skolplattform-test';
let state;
const fake = globalThis.__schemaDatumServerTest = {
  env: { APP_MODE: 'protected', OIDC_ISSUER: issuer, OIDC_CLIENT_ID: 'skolplattform-worker', MFA_MAX_AGE_SECONDS: '28800',
    DATABASE_URL: 'postgresql://127.0.0.1:56322/named_timplan_11111111111111111111111111111111', SUPABASE_URL: 'http://127.0.0.1:56331' },
  session() {
    if (state.noSession) return null;
    const now = new Date(Date.now() - 1000), future = new Date(Date.now() + 60000);
    return { token: 'synthetic-session', session: { id: id(3), identityId: id(4), membershipId: id(5), assignmentId: id(6), customerId: id(7), issuer, subject: 'synthetic-person', epoch: 1,
      expiresAt: future, absoluteExpiresAt: future, revokedAt: state.revoked ? now : null, proofIssuer: issuer, proofClientId: 'skolplattform-worker', proofAudience: ['skolplattform-worker'],
      proofProfileId: 'local-keycloak-admin', proofProfileVersion: 1, acr: '2', amr: state.noMfa ? ['pwd'] : ['pwd', 'otp'], authTime: now, proofCheckedAt: now } };
  },
  login: async (_corr, fn) => fn(fake.tx),
  async live(ctx, fn, ErrorClass) {
    if (state.liveDeny) throw new ErrorClass('assignment_ended', 403);
    const before = { draft: structuredClone(state.draft), receipts: structuredClone(state.receipts), prov: structuredClone(state.prov), provRevision: state.provRevision,
      publication: structuredClone(state.publication), extraProvs: structuredClone(state.extraProvs) };
    state.inTransaction = true;
    try { return await fn(fake.tx, { ...ctx, accessFunction: state.role, epoch: state.epoch ?? 1, scopeKind: 'school' }); }
    catch (error) { Object.assign(state, before); throw error; }
    finally { state.inTransaction = false; }
  },
  tx: async (strings, ...values) => {
    const sql = strings.join('?');
    if (sql.includes('insert into public.security_events')) {
      if ((state.auditFails && values[8] === 'schema_dated_basis_read' || values[8] === state.auditFailsAction) && values[11] === 'ok') throw Error('synthetic-audit-failure');
      if (state.publicationAuditFails && values[8] === 'schema_publication_published' && values[11] === 'ok') throw Error('synthetic-publication-audit-failure');
      state.events.push({ action: values[8], outcome: values[11] }); return [];
    }
    if (sql.includes('select i.auth_user_id')) return [{ auth_user_id: id(4), function: state.role, organizer_id: id(8), unit_id: id(1) }];
    if (sql.includes('pg_advisory_xact_lock')) return [];
    if (sql.includes('public.schema_read')) {
      if (values[0].unitId !== id(1)) throw Object.assign(Error('scope denied'), { code: '42501' });
      return [{ result: draftWire({ draft: state.draft }) }];
    }
    if (sql.includes('public.schema_status')) {
      const saved = state.receipts.get(values[0].commandId);
      return [{ result: draftWire(saved ? { state: 'completed', ...saved, receipt: { ...saved.receipt, replayed: true } }
        : { state: 'not_found', draft: null, receipt: null }) }];
    }
    if (sql.includes('public.schema_command')) {
      const input = values[0];
      if (state.rejectDraftCommit || input.expectedRevision !== (state.draft?.revision ?? 0)) throw Object.assign(Error('revision conflict'), { code: '40001' });
      const revision = input.expectedRevision + 1, savedAt = '2026-11-20T12:00:00.000Z';
      const draft = { id: state.draft?.id ?? id(110), name: input.name, revision, savedAt, contentHash: await schemaDraftHash(input.document),
        sourceHash: input.sourceHash, document: input.document };
      const receipt = { commandId: input.commandId, draftId: draft.id, revision, contentHash: draft.contentHash, requestHash: input.requestHash, savedAt, replayed: false };
      state.draft = draft; state.receipts.set(input.commandId, { draft, receipt });
      return [{ result: draftWire({ draft, receipt }) }];
    }
    if (sql.includes('public.schema_dated_basis')) {
      state.reads.push('dated');
      if (state.sqlDeny) throw Object.assign(Error('denied'), { code: '42501' });
      return [{ result: { contractVersion: 'schema_dated_basis_sql_v1', actor: { identityId: state.forgedActor ? id(99) : id(4), assignmentId: id(6) }, result: { ...state.fixture.datedBasis, complete: !state.incomplete } } }];
    }
    if (sql.includes('public.study_group_read')) {
      return [{ result: { contractVersion: 'study_group_sql_v1', actor: { identityId: id(4), assignmentId: id(6) }, result: {
        contractVersion: 'study_group_v1', unitId: id(1), schoolYear: 2026, groups: [state.publicationGroup], memberships: [], pupils: [], classes: [],
      } } }];
    }
    if (sql.includes('public.schema_publication_coverage')) {
      assert.equal(state.inTransaction, true);
      return [{ result: { digest: 'sha256:' + (state.changedCoverage ? 'b' : 'a').repeat(64), pupilsChecked: 0,
        ...(sql.includes('_coverage_preview') && !state.missingContinuity ? { continuity: { asOf: '2026-12-14', compared: [], losses: [], example: null } } : {}),
        pupilsWithoutPublishedLessons: 0, pupilsWithoutStudyPlan: 0, levelsWithoutPublishedLesson: 0, unresolvedLevels: 0, pupils: [] } }];
    }
    if (sql.includes('public.schema_publication(')) {
      const input = values[0];
      if (input.unitId !== id(1)) throw Object.assign(Error('scope denied'), { code: '42501' });
      if (input.action === 'publish') {
        assert.match(input.coverageDigest, /^sha256:[a-f0-9]{64}$/u);
        if (state.lostLessons || state.changedCoverage) throw Object.assign(Error('school year rechecked'),
          { code: '40001', hint: state.lostLessons ? 'schema_publication_continuity_blocked' : 'schema_publication_coverage_changed' });
        const { unitId, schoolYear, period, draftId, revision, contentHash } = input;
        state.publication = { unitId, schoolYear, period, draftId, revision, contentHash, id: id(120), publishedAt: '2026-11-20T12:00:00.000Z' };
        state.tracks = input.tracks;
      }
      return [{ result: { publication: state.publication ?? null } }];
    }
    throw Error('Unexpected SQL in synthetic date route');
  },
  async read(_request, _tx, _ctx, input) {
    state.reads.push('plan');
    if (input.unitId !== id(1)) throw new Deny('forbidden', 403);
    const { plan, basis } = state.fixture;
    return { plan: state.sourceChanged ? { ...plan, schoolName: 'Ändrad källa', classes: plan.classes.map(c => ({ ...c, name: 'Ändrad klass' })) } : plan,
      basis: state.prov ? { ...basis, skolsalar: { nasta: 3, salar: ['Provsal A', 'Provsal B'].map((name, i) => ({ id: `sal-${i + 1}`, name, typ: 'Allmän sal', platser: 30, utrustning: [] })) } } : basis,
      sourceRefs: { calendarVersionId: id(70) },
      schoolDuties: state.role === 'rektor' ? plan.teachers.map(t => ({ ref: t.personId, name: t.displayName, startsOn: '2026-07-01', endsOn: null })) : [],
      event: { action: 'tjanst_plan_read', objectType: 'school', objectId: id(1), details: { unitId: id(1), schoolYear: 2026 } } };
  },
  prov(_tx, _ctx, unitId, schoolYear) {
    state.reads.push('prov');
    if (unitId !== id(1) || schoolYear !== 2026) throw new Deny('forbidden', 403);
    return state.prov ? { revision: state.provRevision, savedAt: '2026-11-20T12:00:00.000Z', document: { granskad: false, bokningar: [state.prov, ...state.extraProvs] } } : null;
  },
  async saveProv(_tx, _ctx, input) {
    assert.equal(state.inTransaction, true);
    assert.equal(input.expectedRevision, state.provRevision);
    [state.prov, ...state.extraProvs] = input.document.bokningar;
    state.provRevision++;
    return { register: { revision: state.provRevision, document: input.document }, replayed: false };
  },
  async solve(problem) {
    assert.equal(state.inTransaction, false);
    state.solves++;
    const known = new Set(problem.lessons.map(lesson => lesson.id));
    const placements = state.fixture.placements.filter(p => known.has(p.lesson));
    const unplaced = problem.lessons.filter(lesson => !placements.some(p => p.lesson === lesson.id)).map(lesson => lesson.id);
    return { status: unplaced.length ? 'time_limit' : 'complete', placements, unplaced, diagnoses: [], metrics: { studentGapMin: 0, teacherGapMin: 0 }, elapsedMs: 1 };
  },
  async positions(problem, placements, lesson) {
    assert.equal(state.inTransaction, false);
    const before = placements.find(p => p.lesson === lesson);
    return { lesson, positions: Array.from({ length: 60 }, (_, i) =>
      ({ day: before.day, startMin: 480 + i * 5, room: before.room, state: 'fri', costDelta: 0, reasons: [] })) };
  },
  async validate(problem, placements) {
    assert.equal(state.inTransaction, false, 'motorn får inte köras medan DB-transaktionen hålls');
    assert.ok(state.events.some(e => e.action === 'schema_dated_basis_read' && e.outcome === 'ok'));
    state.validations.push({ problem, placements });
    if (state.changeDuringDatedValidation && problem.id.startsWith('datum-')) state.sourceChanged = true;
    if (state.engineFailure) throw new SchemaEngineError('schema_engine_unreachable');
    state.competitor?.();
    if (state.dubbelbokad && problem.id === 'datum-2026-11-02') {
      const par = placements.filter(p => p.room === 'sal-2' && p.startMin === 480);
      if (par.length === 2) return { violations: [{ code: 'room_clash', message: 'Provsal B är dubbelbokad.',
        lessons: par.map(p => p.lesson), resources: ['sal-2'] }], metrics: { studentGapMin: 0, teacherGapMin: 0 } };
    }
    const violation = state.violation || problem.id === state.violationDay || state.weeklyViolation && !problem.id.startsWith('datum-');
    return { violations: violation ? [{ code: 'room_clash', message: `${placements[0].lesson} krockar i provsalen.`, lessons: [placements[0].lesson], resources: ['sal-1'] }] : [], metrics: { studentGapMin: 0, teacherGapMin: 0 } };
  },
};
const draftWire = result => ({ contractVersion: 'schema_draft_sql_v1', actor: { identityId: id(4), assignmentId: id(6) }, result });
fake.tx.json = x => x;
const server = new URL('./server/', import.meta.url);
registerHooks({ load(url, context, next) {
  const is = file => url === new URL(file, server).href; let source;
  if (is('db.ts')) source = `export class Deny extends Error{constructor(code,status=403,details){super(code);this.code=code;this.status=status;this.details=details;}}
    export const withLoginPhase=(...a)=>globalThis.__schemaDatumServerTest.login(...a);export const withSessionContext=(ctx,fn)=>globalThis.__schemaDatumServerTest.live(ctx,fn,Deny);`;
  if (is('session.ts')) source = 'export const readSession=async()=>globalThis.__schemaDatumServerTest.session();';
  if (is('env.ts')) source = 'export const serverEnv=()=>globalThis.__schemaDatumServerTest.env;';
  if (is('schema-read.ts')) source = `import { Deny } from './db.ts';
    export const readSchemaBasis=(...a)=>globalThis.__schemaDatumServerTest.read(...a);
    export async function schemaBegaran(req, parse){try{return parse(await req.json());}catch{throw new Deny('bad_request',400);}}`;
  if (is('nationella-prov.ts')) source = `export const readNationellaProv=(...a)=>globalThis.__schemaDatumServerTest.prov(...a);
    export const readNationellaProvMedMotorhistorik=async()=>{throw new Error('Oväntad historikläsning utanför tömning');};
    export const sparaNationellaProv=(...a)=>globalThis.__schemaDatumServerTest.saveProv(...a);`;
  if (is('schemamotor.ts')) source = 'export class SchemaEngineError extends Error{constructor(reason){super(reason);this.reason=reason;}};export const validateSchema=(...a)=>globalThis.__schemaDatumServerTest.validate(...a); export const solveSchema=(...a)=>globalThis.__schemaDatumServerTest.solve(...a); export const positionsSchema=(...a)=>globalThis.__schemaDatumServerTest.positions(...a);';
  return source ? { format: 'module', source, shortCircuit: true } : next(url, context);
} });
const { Deny } = await import('./server/db.ts'), { SchemaEngineError } = await import('./server/schemamotor.ts');
const { POST } = await import('../app/api/schema/datum/route.ts');
const { POST: provresurser } = await import('../app/api/schema/provresurser/route.ts');
const { POST: provforslag } = await import('../app/api/schema/provforslag/route.ts');
const { POST: tillampa } = await import('../app/api/schema/provforslag/tillampa/route.ts');
const { POST: sparaUtkast } = await import('../app/api/schema/utkast/spara/route.ts');
const { POST: lasUtkast } = await import('../app/api/schema/utkast/las/route.ts');
const { POST: aktualiseraUtkast } = await import('../app/api/schema/utkast/aktualisera/route.ts');
const { POST: publicering } = await import('../app/api/schema/publicering/route.ts');
const { POST: nyttForslag } = await import('../app/api/schema/forslag/route.ts');
const { POST: sparaNyttForslag } = await import('../app/api/schema/forslag/spara/route.ts');
const reset = () => { state = { fixture: datumFixture(), role: 'rektor', reads: [], events: [], validations: [], solves: 0, draft: null, receipts: new Map(), provRevision: 1, extraProvs: [] }; };
const input = () => ({ ...state.fixture.request, contractVersion: SCHEMA_CONTRACT_VERSION, grundFingerprint: state.fixture.f.grundFingerprint,
  placements: state.fixture.placements, datedOverrides: [state.fixture.change()], dates: [] });
const request = (body = input(), headers = {}) => new Request('http://localhost:5199/api/schema/datum', { method: 'POST', headers: { Origin: 'http://localhost:5199', 'Content-Type': 'application/json', 'X-Context-Epoch': '1', ...headers }, body: JSON.stringify(body) });

async function savedPublicationDraft({ moveLesson = false, lockLesson = false, version = { id: id(71), status: 'published', versionNo: 1 } } = {}) {
  reset();
  const { plan, basis, request: proposal } = state.fixture;
  plan.version = version;
  plan.classes.forEach((c, i) => {
    const key = i === 0 ? 'foundation:MATE:1:MATE1000X' : 'alternative:foundation:HIST:1:HIST1000X+MATE:1:MATE1000X';
    const sourceKey = `class_timplan:${c.classId}:2026:${key}`;
    c.link = { schoolform: 'gymnasium' };
    Object.assign(c.needs[0], { rowKey: key, sourceKey });
    Object.assign(plan.rows[i], { rowKey: key, sourceKey });
  });
  const g = plan.groups[0], groupId = g.groupId, sourceKey = `study_group:${groupId}:2026`;
  Object.assign(g, { sourceKind: 'study_group', sourceKey, subjectCode: 'MODY', levelCode: 'MODY1000X', language: 'fr' });
  Object.assign(plan.rows.at(-1), { sourceKind: 'study_group', sourceKey });
  state.publicationGroup = { id: groupId, unitId: id(1), schoolYear: 2026, name: 'Franska', startsOn: '2026-08-17', endsOn: '2027-06-11',
    course: { subjectCode: 'MODY', subjectVersion: 8, itemCode: 'MODY1000X', languageCode: 'fr', points: 100 },
    minutesHt: 900, minutesVt: 900, parallelSetId: id(41), classIds: g.classIds, origin: { kind: 'manual' }, revision: 1, active: true };
  const underlag = buildSchemaUnderlag(plan, proposal, basis);
  const placements = underlag.labels.lessons.map(l => ({ lesson: l.id, day: l.title === 'Franska' ? 1 : 0, startMin: 480, room: l.title === 'Matematik' ? 'sal-1' : 'sal-2' }));
  const frenchLesson = underlag.labels.lessons.find(lesson => lesson.title === 'Franska' && (lesson.term === null || lesson.term === 'ht'));
  const datedOverrides = moveLesson ? [state.fixture.change('2026-11-04', { lesson: frenchLesson.id })] : [];
  const { unitId, schoolYear, period, villkor } = proposal;
  const saved = await sparaUtkast(request({ contractVersion: SCHEMA_DRAFT_VERSION, unitId, schoolYear, period, commandId: id(109), draftId: null, expectedRevision: 0,
    name: 'Syntetiskt schema för publicering', basisVillkor: villkor, workingVillkor: villkor, grundFingerprint: underlag.grundFingerprint, placements,
    locks: lockLesson ? [placements[0]] : [], intentional: [], datedOverrides, activityTypes: [] }));
  assert.equal(saved.status, 200, await saved.clone().text());
  const { id: draftId, revision, contentHash } = state.draft;
  return { action: 'publish', unitId, schoolYear, period, draftId, revision, contentHash, commandId: id(119), coverageDigest: 'sha256:' + 'a'.repeat(64) };
}

async function refreshScope() {
  const version = { id: id(71), status: 'draft', versionNo: 3, contentHash: 'sha256:' + 'b'.repeat(64), basedOnVersionId: id(72), publishedAt: null, publishedByName: null };
  const { unitId, schoolYear, period, draftId, revision, contentHash } = await savedPublicationDraft({ moveLesson: true, lockLesson: true, version });
  const scope = { contractVersion: SCHEMA_DRAFT_VERSION, unitId, schoolYear, period };
  const plan = state.fixture.plan;
  plan.version = { ...version, status: 'published', publishedAt: '2026-11-20T12:15:00.000Z', publishedByName: 'Syntetisk rektor' };
  plan.revision += 1;
  return { scope, target: { ...scope, draftId, expectedRevision: revision, contentHash, commandId: id(123) }, before: structuredClone(state.draft) };
}

test('oförändrad publicering kan kontrolleras och knytas till exakt sparat schema, med prov, lås och datumändring', async () => {
  const { scope, target, before } = await refreshScope();
  state.prov = provbokning({ datum: '2027-01-27', salId: 'sal-1', vakter: [id(20)] });
  const read = await (await lasUtkast(request(scope))).json();
  assert.equal(read.draft.stale, true);
  assert.equal(read.draft.refreshEligible, true);
  const checked = { ...target, action: 'preview' };
  const preview = await aktualiseraUtkast(request(checked));
  assert.equal(preview.status, 200, await preview.clone().text());
  assert.equal(parseSchemaDraftRefreshPreviewReply(await preview.json(), checked).ready, true);
  assert.deepEqual(state.draft, before);
  assert.equal(state.receipts.has(target.commandId), false);

  const apply = { ...target, action: 'apply' };
  const applied = await aktualiseraUtkast(request(apply));
  assert.equal(applied.status, 200, await applied.clone().text());
  const { draft, receipt } = await verifySchemaDraftRefreshReply(await applied.json(), apply);
  assert.equal(draft.id, before.id);
  assert.equal(draft.revision, before.revision + 1);
  assert.equal(draft.base.basis.status, 'published');
  for (const key of ['placements', 'locks', 'datedOverrides', 'workingVillkor', 'basisVillkor', 'activityTypes']) assert.deepEqual(draft[key], before.document[key]);
  assert.equal(draft.source.planRevision, before.document.source.planRevision + 1);
  assert.equal(receipt.replayed, false);
  assert.equal(state.solves, 0);
  assert.ok(state.validations.some(v => v.problem.id.startsWith('datum-2027')));
  assert.equal(state.provRevision, 1);
  assert.equal((await (await lasUtkast(request(scope))).json()).draft.stale, false);
  assert.equal((await verifySchemaDraftRefreshReply(await (await aktualiseraUtkast(request(apply))).json(), apply)).receipt.replayed, true);
  assert.equal(state.draft.revision, before.revision + 1);
  assert.equal(state.publication, undefined);
});

test('aktualisering avvisar fel skola, fel revision och verkligt ändrat planeringsinnehåll', async () => {
  const { scope, target, before } = await refreshScope();
  const call = (overrides = {}) => aktualiseraUtkast(request({ ...target, action: 'preview', ...overrides }));
  assert.equal((await call({ unitId: id(2) })).status, 403);
  assert.equal((await (await call({ expectedRevision: target.expectedRevision + 1 })).json()).details.reason, 'schema_draft_conflict');
  state.fixture.plan.rows[0].personId = id(21);
  assert.equal((await (await call()).json()).details.reason, 'schema_draft_refresh_not_applicable');
  assert.equal((await (await lasUtkast(request(scope))).json()).draft.refreshEligible, undefined);
  assert.deepEqual(state.draft, before);
  assert.equal(state.solves, 0);
});

test('aktualisering visar krockdatum och originalpass samt stoppar aktivitet mellan kontroll och sparande', async () => {
  const { target, before } = await refreshScope();
  state.violationDay = 'datum-2026-11-04';
  const preview = await aktualiseraUtkast(request({ ...target, action: 'preview' }));
  assert.equal(preview.status, 409);
  const { details } = await preview.json();
  assert.equal(details.reason, 'schema_draft_refresh_conflicts');
  assert.deepEqual(parseSchemaDraftRefreshConflicts(details.conflicts), [{ date: '2026-11-04', lessonIds: [before.document.datedOverrides[0].lesson] }]);
  assert.deepEqual(state.draft, before);
  state.violationDay = undefined;
  assert.equal((await aktualiseraUtkast(request({ ...target, action: 'preview' }))).status, 200);
  state.changeDuringDatedValidation = true;
  const sourceChanged = await aktualiseraUtkast(request({ ...target, action: 'apply' }));
  assert.equal(sourceChanged.status, 409);
  assert.equal((await sourceChanged.json()).details.reason, 'schema_draft_source_changed');
  assert.deepEqual(state.draft, before);
  state.changeDuringDatedValidation = false;
  state.sourceChanged = false;
  state.rejectDraftCommit = true;
  const changed = await aktualiseraUtkast(request({ ...target, action: 'apply' }));
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).details.reason, 'schema_draft_conflict');
  assert.deepEqual(state.draft, before);
});

test('aktualisering flyttar varken fast bokat prov eller kolliderande datumpass och kontrollerar provrevision vid sparande', async () => {
  const { scope, target, before } = await refreshScope();
  const moved = before.document.datedOverrides[0];
  state.prov = provbokning({ datum: moved.date, salId: moved.room, vakter: [id(20)] });
  const requestInput = { ...target, action: 'preview' };
  const conflict = await aktualiseraUtkast(request(requestInput));
  assert.equal(conflict.status, 409);
  const { details } = await conflict.json();
  assert.equal(details.reason, 'schema_draft_refresh_conflicts');
  assert.ok(parseSchemaDraftRefreshConflicts(details.conflicts).some(day => day.date === moved.date && day.lessonIds.includes(moved.lesson)));
  assert.deepEqual(state.draft, before);
  assert.equal(state.provRevision, 1);
  assert.equal(state.solves, 0);

  state.prov = provbokning({ datum: '2027-01-27', salId: 'sal-1', vakter: [id(20)] });
  state.role = 'administrator';
  assert.equal((await (await lasUtkast(request(scope))).json()).draft.refreshEligible, false);
  assert.equal((await aktualiseraUtkast(request(requestInput))).status, 403);
  state.role = 'rektor';
  state.competitor = () => { state.provRevision++; state.competitor = null; };
  const changed = await aktualiseraUtkast(request({ ...target, action: 'apply' }));
  assert.equal(changed.status, 409, await changed.clone().text());
  assert.equal((await changed.json()).details.reason, 'schema_draft_source_changed');
  assert.deepEqual(state.draft, before);
  assert.equal(state.provRevision, 2);
});

test('publicering använder bara aktuell sparad revision och exakta Gy25-källor och kan läsas om utan motorkontroll', async () => {
  const publication = await savedPublicationDraft();
  const { unitId, schoolYear, period } = publication, status = { action: 'status', unitId, schoolYear, period };
  assert.deepEqual(await (await publicering(request(status))).json(), { publication: null });
  state.role = 'administrator';
  assert.equal((await publicering(request(publication))).status, 403);
  state.role = 'rektor';
  assert.equal((await publicering(request(publication, { Origin: 'https://annan.example.test' }))).status, 403);
  assert.equal((await publicering(request({ ...publication, revision: publication.revision + 1 }))).status, 409);
  const { coverageDigest, ...requestData } = publication;
  const preview = await publicering(request({ ...requestData, action: 'preview' }));
  assert.equal(preview.status, 200, await preview.clone().text());
  const checked = await preview.json();
  assert.equal(checked.publication, null);
  assert.equal(checked.coverage.digest, coverageDigest);
  assert.deepEqual(checked.coverage.continuity, { asOf: '2026-12-14', compared: [], losses: [], example: null });
  assert.equal(state.publication, undefined);
  state.lostLessons = true;
  const blocked = await publicering(request(publication));
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).details.reason, 'schema_publication_continuity_blocked');
  assert.equal(state.publication, undefined);
  state.lostLessons = false;
  state.changedCoverage = true;
  const changed = await publicering(request(publication));
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).details.reason, 'schema_publication_coverage_changed');
  assert.equal(state.publication, undefined);
  state.changedCoverage = false;
  const published = await publicering(request(publication));
  assert.equal(published.status, 200, await published.clone().text());
  assert.equal((await published.json()).publication.draftId, publication.draftId);
  const ht = state.tracks.filter(track => track.term === 'ht');
  assert.deepEqual(ht.map(({ kind, subjectCode, subjectVersion, languageCode }) => ({ kind, subjectCode, subjectVersion, languageCode })), [
    { kind: 'class', subjectCode: 'MATE', subjectVersion: 1, languageCode: null },
    { kind: 'group', subjectCode: 'MODY', subjectVersion: 8, languageCode: 'fr' },
  ]);
  assert.equal(ht[0].days[0], '2026-08-17');
  assert.deepEqual(ht[0].passes[0], { lessonId: ht[0].passes[0].lessonId, on: '2026-08-17', originalOn: '2026-08-17', startMin: 480 });
  assert.equal(ht[0].days.includes('2026-11-09'), false);
  assert.equal(ht[1].days[0], '2026-08-18');
  const validations = state.validations.length;
  state.engineFailure = true;
  assert.equal((await publicering(request(publication))).status, 200);
  state.role = 'administrator';
  assert.equal((await publicering(request(status))).status, 200);
  assert.equal((await publicering(request({ ...status, unitId: id(2) }))).status, 403);
  assert.equal(state.validations.length, validations);
});

test('publicering räknar ett flyttat pass på det nya datumet och tar bort det ursprungliga', async () => {
  const publication = await savedPublicationDraft({ moveLesson: true });
  const response = await publicering(request(publication));
  assert.equal(response.status, 200, await response.text());
  const track = state.tracks.find(track => track.languageCode === 'fr' && track.term === 'ht');
  assert.ok(track.days.includes('2026-11-04'));
  assert.equal(track.days.includes('2026-11-03'), false);
  assert.ok(track.passes.some(pass => pass.originalOn === '2026-11-03' && pass.on === '2026-11-04'));
});

test('publicering anger att schemats egen tjänstefördelning ännu är ett utkast', async () => {
  const version = { id: id(73), status: 'draft', versionNo: 3 };
  const publication = await savedPublicationDraft({ version });
  state.fixture.plan.versions = [version, { id: id(72), status: 'published', versionNo: 2 }];
  const { coverageDigest: _coverageDigest, ...preview } = publication;
  const validations = state.validations.length;
  for (const input of [{ ...preview, action: 'preview' }, publication]) {
    const response = await publicering(request(input));
    assert.equal(response.status, 409);
    assert.deepEqual((await response.json()).details, { reason: 'schema_publication_tjanst_not_published', tjanstVersionNo: 3 });
  }
  assert.equal(state.publication, undefined);
  assert.equal(state.validations.length, validations, 'spärren stoppar före en ny motorprövning');

  state.sourceChanged = true;
  const changedDraft = await publicering(request({ ...preview, action: 'preview' }));
  assert.equal(changedDraft.status, 409);
  assert.deepEqual((await changedDraft.json()).details, { reason: 'schema_publication_draft_changed' });

  state.sourceChanged = false;
  state.fixture.plan.version = { ...version, status: 'published' };
  const stale = await publicering(request({ ...preview, action: 'preview' }));
  assert.equal(stale.status, 409);
  assert.deepEqual((await stale.json()).details, { reason: 'schema_publication_draft_changed' });
  assert.equal(state.publication, undefined);
  assert.equal(state.validations.length, validations);
});

test('publicering rullas tillbaka vid auditfel och stoppas om källan ändras under daterad kontroll', async () => {
  const publication = await savedPublicationDraft();
  state.publicationAuditFails = true;
  assert.equal((await publicering(request(publication))).status, 500);
  assert.equal(state.publication, undefined);
  state.publicationAuditFails = false;
  state.changeDuringDatedValidation = true;
  const stale = await publicering(request(publication));
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).details.reason, 'schema_publication_draft_changed');
  assert.equal(state.publication, undefined);
});

test('datumrutt stoppar session, live-mandat, roll, MFA, epoch och ursprung före käll-/motorläsning', async () => {
  for (const c of [{ change: { noSession: true }, status: 401 }, { change: { revoked: true }, status: 401 }, { change: { liveDeny: true }, status: 403 },
    { change: { role: 'larare' }, status: 403 }, { change: { noMfa: true }, status: 403 }, { change: { epoch: 2 }, status: 409 }, { change: {}, headers: { Origin: 'https://annan.example.test' }, status: 403 }]) {
    reset(); Object.assign(state, c.change); const response = await POST(request(input(), c.headers));
    assert.equal(response.status, c.status); assert.deepEqual(state.reads, []); assert.deepEqual(state.validations, []);
  }
});

test('riktig rutt kontrollerar samtliga original/mål efter audit utanför transaktion och lämnar exakt bundet kontrollsvar', async () => {
  reset(); state.violation = true; const q = input(), response = await POST(request(q)); assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store'); const body = parseSchemaDatumSvar(await response.json(), q);
  assert.deepEqual(body.checkedDates, ['2026-11-02', '2026-11-03']); assert.equal(state.validations.length, 1); assert.equal(body.total, 1);
  assert.ok(body.violations.every(v => v.lessons.every(id => id.startsWith('pass-')) && v.occurrences.every(id => /@2026-/u.test(id))));
  assert.ok(!JSON.stringify(state.validations).includes('73111600')); assert.equal(body.datedOverrides[0].originalDate, q.datedOverrides[0].originalDate);
});

test('fel original, stale grund, ofullständig deltagarläsning, falsk aktör och auditfel lämnar inga kontrollerade data', async () => {
  for (const c of [{ change: { sourceChanged: true }, status: 409 }, { change: { incomplete: true }, status: 409 }, { change: { forgedActor: true }, status: 500 },
    { change: { auditFails: true }, status: 500 }, { change: { sqlDeny: true }, status: 403 }, { change: {}, status: 400, mutate: q => { q.datedOverrides[0].originalDate = '2026-11-04'; } }]) {
    reset(); Object.assign(state, c.change); const q = input(); c.mutate?.(q); const response = await POST(request(q));
    assert.equal(response.status, c.status); const body = await response.json(); assert.equal(body.checkedDates, undefined); assert.deepEqual(state.validations, []);
  }
});

test('för stor eller främmande begäran nekas före deltagarläsning och motorfel visas utan falskt lyckat svar', async () => {
  reset(); const q = input(); let response = await POST(request({ ...q, pupils: [] })); assert.equal(response.status, 400); assert.deepEqual(state.reads, []);
  response = await POST(request(q, { 'Content-Length': String(8 * 1024 * 1024 + 1) })); assert.equal(response.status, 400); assert.deepEqual(state.reads, []);
  reset(); state.engineFailure = true; response = await POST(request()); assert.equal(response.status, 503); assert.equal((await response.json()).code, 'schema_engine_unavailable');
});

test('provförslaget läser bara rätt skolårs provplan och svarar med separata prov- och bortfallsrader', async () => {
  reset();
  const { plan } = state.fixture;
  state.prov = { id: id(101), datum: '2027-01-25', startMin: 480, slutMin: 540, namn: 'Syntetiskt läsprov', undervisning: `undervisning:${plan.classes[1].needs[0].sourceKey}`,
    mal: { slag: 'klass', ref: plan.classes[1].classId }, tidsval: 'period', salId: null, vakter: [], kontrolleradDatum: '2026-11-19' };
  const q = { ...input(), datedOverrides: [] };
  const res = await provforslag(request(q));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  const reply = parseSchemaProvforslagSvar(await res.json(), q);
  assert.deepEqual(state.reads, ['prov', 'plan', 'dated']);
  assert.equal(reply.provrevision, 1);
  assert.equal(reply.bokningar[0].deltagare, 1);
  assert.equal(reply.bokningar[0].deltagarnamn, 'Provklass 2');
  assert.equal(reply.bokningar[0].vakter[0].name, 'Provlärare 2');
  assert.ok(reply.bortfall.some(row => row.title.includes('Historia') && row.bortfallMin > 0));
  assert.ok(!JSON.stringify(reply).includes(id(80)));
  assert.throws(() => parseSchemaProvforslagSvar({ ...reply, unitId: id(99) }, q));
  assert.throws(() => parseSchemaProvforslagSvar({ ...reply, bortfall: [{ ...reply.bortfall[0], kvarMin: -60 }] }, q));
});

test('provförslaget lämnar inget underlag utan mandat, och tom provplan läser inga elever', async () => {
  for (const scenario of [{ noSession: true, status: 401 }, { role: 'larare', status: 403 }, { noMfa: true, status: 403 }]) {
    reset(); Object.assign(state, scenario);
    assert.equal((await provforslag(request())).status, scenario.status);
    assert.deepEqual(state.reads, []);
  }
  reset();
  const q = { ...input(), datedOverrides: [] };
  assert.equal((await provforslag(request({ ...q, unitId: id(99) }))).status, 403);
  const response = await provforslag(request(q));
  assert.equal(response.status, 200);
  assert.deepEqual(parseSchemaProvforslagSvar(await response.json(), q).bokningar, []);
  assert.deepEqual(state.reads, ['prov', 'prov']);
  assert.equal(state.validations.length, 0);
});

async function applyFixture(retainActivity = false) {
  reset();
  const { plan } = state.fixture;
  state.prov = { id: id(101), datum: '2027-01-25', startMin: 480, slutMin: 540, namn: 'Syntetiskt läsprov', undervisning: `undervisning:${plan.classes[1].needs[0].sourceKey}`,
    mal: { slag: 'klass', ref: plan.classes[1].classId }, tidsval: 'period', salId: null, vakter: [], kontrolleradDatum: '2026-11-19' };
  const preview = { ...input(), datedOverrides: [] };
  const { unitId, schoolYear, period, grundFingerprint, villkor, placements } = preview;
  const definition = { id: id(105), name: 'Syntetisk friluftsdag', date: '2027-01-27', startMin: 540, endMin: 600,
    classRefs: [plan.classes[1].classId], credit: null, resourceLocks: { roomId: 'ingen', teacherRef: null } };
  const saved = await sparaUtkast(request({ contractVersion: SCHEMA_DRAFT_VERSION, unitId, schoolYear, period, commandId: id(109), draftId: null, expectedRevision: 0,
    name: 'Syntetiskt utkast', basisVillkor: villkor, workingVillkor: villkor, grundFingerprint, placements, locks: [],
    ...(retainActivity && { datedActivityDefinitions: [definition] }) }));
  assert.equal(saved.status, 200);
  const calculated = await provforslag(request(preview));
  assert.equal(calculated.status, 200);
  const { bokningar, bortfall, ersattningar } = parseSchemaProvforslagSvar(await calculated.json(), preview);
  assert.ok(bokningar[0].sal && bokningar[0].vakter.length);
  assert.ok(ersattningar.length && bortfall.every(b => b.kvarMin === 0));
  return { input: { contractVersion: SCHEMA_CONTRACT_VERSION, unitId, schoolYear, period, grundFingerprint, commandId: id(108), expectedRevision: 1,
    provrevision: 1, resultHash: await schemaDraftHash({ bokningar, bortfall, ersattningar }) }, bokningar, ersattningar, definition };
}

test('prov och ersättningstid sparas med ett rektorskommando och svarar med samma kvittens vid omförsök', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-20T12:00:00.000Z') });
  const { input: command, bokningar, ersattningar, definition } = await applyFixture(true);
  const response = await tillampa(request(command));
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.revision, 2); assert.equal(body.provrevision, 2);
  assert.deepEqual(state.draft.document.datedOverrides, ersattningar);
  assert.deepEqual(state.draft.document.datedActivityDefinitions, [definition]);
  assert.equal(Object.hasOwn(state.draft.document, 'datedActivities'), false);
  assert.equal(state.prov.salId, bokningar[0].sal.id); assert.deepEqual(state.prov.vakter, bokningar[0].vakter.map(v => v.ref));
  const repeat = await tillampa(request(command));
  assert.equal(repeat.status, 200); assert.deepEqual(await repeat.json(), body);
  assert.equal(state.draft.revision, 2); assert.equal(state.provRevision, 2);
});

test('tillämpning kräver rätt mandat och revision och rullar tillbaka provet om utkastet får konflikt', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-20T12:00:00.000Z') });
  const { input: command } = await applyFixture();
  state.role = 'administrator';
  assert.equal((await tillampa(request(command))).status, 403);
  state.role = 'rektor';
  assert.equal((await tillampa(request({ ...command, expectedRevision: 2 }))).status, 409);
  assert.equal((await tillampa(request({ ...command, provrevision: 2 }))).status, 409);
  assert.equal((await tillampa(request({ ...command, resultHash: `sha256:${'a'.repeat(64)}` }))).status, 409);
  state.rejectDraftCommit = true;
  const out = await tillampa(request(command));
  assert.equal(out.status, 409);
  assert.equal((await out.json()).details.reason, 'schema_draft_conflict');
  assert.equal(state.draft.revision, 1); assert.equal(state.provRevision, 1);
  assert.deepEqual(state.draft.document.datedOverrides, []);
  assert.equal(state.prov.salId, null); assert.deepEqual(state.prov.vakter, []);
});

function provbokning(override = {}) {
  const klass = state.fixture.plan.classes[1];
  return { id: id(101), datum: '2027-01-25', startMin: 480, slutMin: 540, namn: 'Syntetiskt läsprov', undervisning: `undervisning:${klass.needs[0].sourceKey}`,
    mal: { slag: 'klass', ref: klass.classId }, tidsval: 'period', salId: null, vakter: [], kontrolleradDatum: '2026-11-19', ...override };
}
async function resursunderlag(t, override = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-20T12:00:00.000Z') });
  reset();
  state.prov = provbokning({ datum: '2027-01-27', salId: 'sal-999', vakter: [id(998), id(999)], ...override });
  const { unitId, schoolYear, period, grundFingerprint, villkor, placements } = input();
  const response = await sparaUtkast(request({ contractVersion: SCHEMA_DRAFT_VERSION, unitId, schoolYear, period, commandId: id(109),
    draftId: null, expectedRevision: 0, name: 'Syntetiskt utkast', basisVillkor: villkor, workingVillkor: villkor,
    grundFingerprint, placements, locks: [placements[0]], datedOverrides: [state.fixture.change('2026-11-04')] }));
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
  return { action: 'preview', unitId, schoolYear, period, draftId: state.draft.id, expectedRevision: state.draft.revision,
    contentHash: state.draft.contentHash, provrevision: state.provRevision, bokningIds: [state.prov.id] };
}

async function granskaResurser(preview) {
  const response = await provresurser(request(preview)), raw = await response.json();
  assert.equal(response.status, 200, JSON.stringify(raw));
  const { tilldelningar, passeradeIds, ...grund } = parseSchemaProvresursForslag(raw, preview);
  return { tilldelningar, passeradeIds, raw, apply: { ...grund, action: 'apply', commandId: id(120) } };
}

test('provresurser ändrar bara valda resurser och bevarar vaktantal, lås, utkast, datumflyttar och övriga prov', async t => {
  const preview = await resursunderlag(t);
  const annan = provbokning({ id: id(102), datum: state.prov.datum, mal: { slag: 'klass', ref: id(10) },
    undervisning: 'undervisning:annan', salId: 'sal-1', vakter: [id(20)] });
  state.extraProvs = [annan, provbokning({ id: id(103), datum: '2027-01-28' }),
    provbokning({ id: id(104), datum: '2027-01-29', salId: 'sal-2', vakter: [id(20), id(21)], motorval: { sal: state.draft.id } })];
  const före = structuredClone(state.prov), övriga = structuredClone(state.extraProvs), utkast = structuredClone(state.draft);
  // Ändrade elevkluster ger ett annat grundfingeravtryck. Den daterade kontrollen använder aktuella deltagare.
  state.fixture.basis.members.pupils.push({ id: id(81), classIds: [id(11)] });
  state.fixture.datedBasis.placements.push({ id: id(91), pupilId: id(81), startsOn: '2026-07-01', endsOn: null });
  state.fixture.datedBasis.classMemberships.push({ placementId: id(91), pupilId: id(81), classId: id(11), startsOn: '2026-07-01', endsOn: null });
  const { apply, raw, tilldelningar } = await granskaResurser(preview);
  assert.deepEqual(tilldelningar, [{ id: state.prov.id, salId: 'sal-2', vakter: [id(21), id(22)] }]);
  assert.throws(() => parseSchemaProvresursForslag({ ...raw, tilldelningar: [] }, preview));
  assert.throws(() => parseSchemaProvresursForslag({ ...raw, tilldelningar: [{ ...tilldelningar[0], vakter: [id(20), id(20)] }] }, preview));
  assert.throws(() => parseSchemaProvresursForslag(raw, { ...preview, bokningIds: [annan.id] }));
  assert.deepEqual(state.prov, före);
  assert.equal(state.provRevision, 1);
  assert.deepEqual(state.draft, utkast);
  const response = await provresurser(request(apply)), body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.deepEqual(parseSchemaProvresursKvitto(body, apply), { commandId: apply.commandId, draftId: utkast.id, revision: 1, provrevision: 2 });
  assert.throws(() => parseSchemaProvresursKvitto({ ...body, revision: 2 }, apply));
  assert.deepEqual(state.prov, { ...före, ...tilldelningar[0], motorval: { sal: utkast.id, vakter: [id(21), id(22)].map(ref => ({ ref, draftId: utkast.id })) } });
  assert.deepEqual(state.extraProvs, övriga);
  assert.deepEqual(state.draft, utkast);
  assert.equal(state.solves, 0);
  assert.equal((await provresurser(request(apply))).status, 409);
  assert.equal(state.provRevision, 2);
});

test('provresurser avvisar fel urval, roll, källbyte, manipulerad granskning och partiell sparning', async t => {
  const preview = await resursunderlag(t);
  const { apply, tilldelningar } = await granskaResurser(preview);
  const före = structuredClone(state.prov), draft = structuredClone(state.draft);
  for (const extra of [{ bokningIds: [] }, { bokningIds: [id(101), id(101)] }, { tilldelningar }, { datedOverrides: [] }]) {
    assert.equal((await provresurser(request({ ...apply, ...extra }))).status, 400);
  }
  assert.equal((await nyttForslag(request({ ...state.fixture.request, planeraProv: true, omplaneraProv: { provrevision: 1, bokningIds: [id(101)] } }))).status, 400);
  for (const extra of [{ expectedRevision: 2 }, { provrevision: 2 }, { bokningIds: [id(101), id(199)] },
    { resultHash: apply.sourceHash }, { sourceHash: apply.resultHash }]) {
    assert.equal((await provresurser(request({ ...apply, ...extra }))).status, 409);
  }
  assert.equal((await provresurser(request({ ...apply, unitId: id(2) }))).status, 403);
  state.role = 'administrator';
  assert.equal((await provresurser(request(preview))).status, 403);
  assert.equal((await provresurser(request(apply))).status, 403);
  state.role = 'rektor'; state.noMfa = true;
  assert.equal((await provresurser(request(apply))).status, 403);
  state.noMfa = false;
  assert.equal((await provresurser(request(apply, { Origin: 'https://annan.example.test' }))).status, 403);
  state.sourceChanged = true;
  assert.equal((await provresurser(request(apply))).status, 409);
  state.sourceChanged = false;
  state.auditFailsAction = 'schema_provresurser_saved';
  assert.equal((await provresurser(request(apply))).status, 500);
  assert.deepEqual(state.prov, före);
  assert.equal(state.provRevision, 1);
  assert.deepEqual(state.draft, draft);
});

test('provresurser granskar påbörjade prov på nytt och flyttar aldrig en krockande lektion', async t => {
  const preview = await resursunderlag(t, { datum: '2027-01-25' });
  const draft = structuredClone(state.draft);
  const krock = await provresurser(request(preview));
  assert.equal(krock.status, 409);
  const { details } = await krock.json();
  assert.ok(details.bokningarMedHinder[0].problem.includes('last_pass_krock'));
  assert.ok(details.datumkonflikter.some(d => d.kod === 'prov_krock_med_undervisning'));
  assert.ok(details.datumkonflikter.every(d => d.bokningIds.includes(state.prov.id)));
  assert.deepEqual(state.draft, draft);
  state.prov.datum = '2027-01-27';
  state.extraProvs = [provbokning({ id: id(102), datum: '2026-11-18' })];
  preview.bokningIds.push(id(102));
  const { apply, passeradeIds, raw } = await granskaResurser(preview);
  assert.deepEqual(passeradeIds, [id(102)]);
  for (const fel of [[id(102), id(102)], [id(108)], null, undefined]) {
    assert.throws(() => parseSchemaProvresursForslag({ ...raw, passeradeIds: fel }, preview));
  }
  t.mock.timers.setTime(new Date('2027-01-27T07:00:00.000Z').getTime());
  const tidigare = await provresurser(request(apply));
  assert.equal(tidigare.status, 409);
  assert.equal((await tidigare.json()).details.reason, 'schema_provforslag_changed');
  assert.equal(state.provRevision, 1);
  const ny = await granskaResurser(preview);
  assert.deepEqual(ny.passeradeIds, [id(101), id(102)]);
  assert.equal(ny.apply.sourceHash, apply.sourceHash);
  assert.notEqual(ny.apply.resultHash, apply.resultHash);
  assert.equal((await provresurser(request(ny.apply))).status, 200);
  assert.equal(state.provRevision, 2);
  assert.deepEqual(state.draft, draft);
  assert.equal(state.solves, 0);
});

test('provresurser reserverar aktivitetens sal och lärare, pekar ut klasskrock och minskar aldrig antalet vakter', async t => {
  const preview = await resursunderlag(t);
  const aktivitet = { id: id(106), name: 'Syntetisk friluftsdag', date: state.prov.datum, startMin: 480, endMin: 540,
    classRefs: [id(10)], credit: null, cancelled: [], moves: [], credits: [], resources: { roomId: 'sal-1', teacherRef: id(20) } };
  state.draft.document.datedActivities = [aktivitet];
  state.draft.contentHash = preview.contentHash = await schemaDraftHash(state.draft.document);
  const { tilldelningar } = await granskaResurser(preview);
  assert.deepEqual(tilldelningar, [{ id: id(101), salId: 'sal-2', vakter: [id(21), id(22)] }]);
  state.prov.vakter.push(id(997));
  const brist = await provresurser(request(preview));
  assert.equal(brist.status, 409);
  assert.ok((await brist.json()).details.bokningarMedHinder[0].problem.includes('vakt_saknas'));
  state.prov.vakter.pop();
  aktivitet.classRefs = [id(11)];
  state.draft.contentHash = preview.contentHash = await schemaDraftHash(state.draft.document);
  const krock = await provresurser(request(preview));
  assert.equal(krock.status, 409);
  const { details } = await krock.json();
  assert.ok(details.datumkonflikter.some(d => d.kod === 'aktivitet_krock' && d.bokningIds.includes(state.prov.id)));
  assert.equal(state.provRevision, 1);
  assert.deepEqual(state.draft.document.datedActivities, [aktivitet]);
});

async function nyttProvkommando(commandId = id(107), period = 'lasar') {
  const requestInput = { ...state.fixture.request, period };
  const response = await nyttForslag(request({ ...requestInput, planeraProv: true }));
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  const document = state.draft?.document;
  const placedActivity = document?.datedActivities?.[0];
  const definition = document?.datedActivityDefinitions?.[0] ?? (placedActivity && schemaDateradAktivitetsdefinition(placedActivity));
  const { forslag, provplanering } = parseSchemaNyttProvForslag(body, requestInput, definition);
  assert.ok(provplanering);
  const { unitId, schoolYear, grundFingerprint, villkor, lessons } = forslag;
  const { draftId, expectedRevision, provrevision, resultHash, sourceHash } = provplanering;
  return { save: { contractVersion: SCHEMA_DRAFT_VERSION, commandId, unitId, schoolYear, period, draftId, expectedRevision,
    name: 'Syntetiskt utkast', basisVillkor: villkor, workingVillkor: villkor, grundFingerprint,
    placements: lessons.map(l => ({ lesson: l.id, day: l.day, startMin: l.startMin, room: l.roomId })), locks: [], datedOverrides: [], intentional: [], activityTypes: [] },
  prov: { provrevision, resultHash, sourceHash } };
}

test('nytt schema med prov förhandsvisas skrivskyddat och sparar båda dokumenten för ett första utkast', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-20T12:00:00.000Z') });
  reset(); state.prov = provbokning();
  const command = await nyttProvkommando();
  assert.equal(state.draft, null);
  assert.equal(state.provRevision, 1);
  assert.equal(state.prov.salId, null);
  const response = await sparaNyttForslag(request(command));
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(parseSchemaNyttProvSaveReply(body, command).revision, 1);
  assert.ok(state.draft.document.datedOverrides.length);
  assert.deepEqual(state.draft.document.placements, command.save.placements);
  assert.equal(state.provRevision, 2);
  assert.equal(state.prov.salId, 'sal-2');
  assert.deepEqual(state.prov.vakter, [id(21)]);
  const validations = state.validations.length;
  const retry = await sparaNyttForslag(request(command));
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), body);
  assert.equal(state.validations.length, validations);
  assert.equal(state.provRevision, 2);
  assert.equal((await sparaNyttForslag(request({ ...command, save: { ...command.save, name: 'Annat utkast' } }))).status, 409);
  assert.equal(state.draft.revision, 1);
});

test('samma resursval lämnar provrevisionen och bokningar utanför terminen orörda', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-20T12:00:00.000Z') });
  reset();
  state.prov = provbokning({ salId: 'sal-2', vakter: [id(21)] });
  state.extraProvs = [provbokning({ id: id(102), datum: '2026-12-01' })];
  const before = structuredClone({ prov: state.prov, extraProvs: state.extraProvs });
  const command = await nyttProvkommando(id(107), 'vt');
  const response = await sparaNyttForslag(request(command));
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
  assert.equal(state.provRevision, 1);
  assert.deepEqual({ prov: state.prov, extraProvs: state.extraProvs }, before);
  assert.equal(state.draft.document.base.period, 'vt');
  assert.ok(state.draft.document.datedOverrides.length);
});

test('nya provschemat kräver rektor, aktuell källa och helt planerad veckogrund', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-20T12:00:00.000Z') });
  reset(); state.prov = provbokning();
  const command = await nyttProvkommando();
  state.role = 'administrator';
  assert.equal((await sparaNyttForslag(request(command))).status, 403);
  state.role = 'rektor'; state.noMfa = true;
  assert.equal((await sparaNyttForslag(request(command))).status, 403);
  state.noMfa = false;
  assert.equal((await sparaNyttForslag(request(command, { Origin: 'https://annan.example.test' }))).status, 403);
  assert.equal((await sparaNyttForslag(request({ ...command, prov: { ...command.prov, resultHash: `sha256:${'a'.repeat(64)}` } }))).status, 409);
  const placements = command.save.placements.filter(p => p.day !== 1);
  const partial = await sparaNyttForslag(request({ ...command, save: { ...command.save, placements } }));
  assert.equal(partial.status, 409);
  assert.equal((await partial.json()).details.reason, 'schema_provforslag_unresolved');
  state.weeklyViolation = true;
  const invalid = await sparaNyttForslag(request(command));
  assert.equal(invalid.status, 409);
  assert.equal((await invalid.json()).details.reason, 'schema_nytt_prov_weekly');
  state.weeklyViolation = false;
  state.competitor = () => { state.sourceChanged = true; state.competitor = undefined; };
  const raced = await sparaNyttForslag(request(command));
  assert.equal(raced.status, 409);
  assert.ok(state.sourceChanged);
  assert.equal((await raced.json()).details.reason, 'schema_provforslag_changed');
  assert.equal(state.draft, null);
  assert.equal(state.provRevision, 1);
});

test('sparfel och obligatoriskt auditfel återställer både provplanen och det nya utkastet', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-20T12:00:00.000Z') });
  reset(); state.prov = provbokning();
  const command = await nyttProvkommando();
  state.rejectDraftCommit = true;
  assert.equal((await sparaNyttForslag(request(command))).status, 409);
  assert.equal(state.draft, null);
  assert.equal(state.provRevision, 1);
  assert.equal(state.prov.salId, null);
  state.rejectDraftCommit = false;
  state.auditFailsAction = 'schema_nytt_prov_saved';
  assert.equal((await sparaNyttForslag(request(command))).status, 500);
  assert.equal(state.draft, null);
  assert.equal(state.receipts.size, 0);
  assert.equal(state.provRevision, 1);
  assert.equal(state.prov.salId, null);
});

test('provomräkning samplanerar en väntande aktivitet och nekar en inskickad ändring av den', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-20T12:00:00.000Z') });
  reset(); state.prov = provbokning();
  const { unitId, schoolYear, villkor } = state.fixture.request;
  const definition = { id: id(106), name: 'Syntetisk friluftsdag', date: '2027-01-27', startMin: 540, endMin: 600,
    classRefs: [state.fixture.plan.classes[1].classId], credit: null, resourceLocks: { roomId: 'ingen', teacherRef: null } };
  const initial = await sparaUtkast(request({ contractVersion: SCHEMA_DRAFT_VERSION, unitId, schoolYear, period: 'lasar', commandId: id(109),
    draftId: null, expectedRevision: 0, name: 'Syntetiskt utkast', basisVillkor: null, workingVillkor: villkor,
    grundFingerprint: null, placements: [], locks: [], datedActivityDefinitions: [definition] }));
  assert.equal(initial.status, 200, JSON.stringify(await initial.json()));
  const command = await nyttProvkommando();
  const invalid = await sparaNyttForslag(request({ ...command, save: { ...command.save, datedActivityDefinitions: [] } }));
  assert.equal(invalid.status, 409);
  assert.equal((await invalid.json()).details.reason, 'schema_daterad_aktivitet_changed');
  assert.equal(state.draft.revision, 1);
  assert.equal(state.provRevision, 1);
  const response = await sparaNyttForslag(request(command));
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(parseSchemaNyttProvSaveReply(body, command).revision, 2);
  assert.deepEqual(schemaDateradAktivitetsdefinition(state.draft.document.datedActivities[0]), definition);
  assert.equal(Object.hasOwn(state.draft.document, 'datedActivityDefinitions'), false);
  assert.ok(state.draft.document.datedOverrides.length);
  assert.equal(state.provRevision, 2);

  // Samma redan placerade aktivitet måste finnas kvar om en ny bokning krockar med den.
  state.prov = { ...state.prov, datum: definition.date, startMin: definition.startMin, slutMin: definition.endMin };
  state.provRevision++;
  const kolliderar = await nyttProvkommando(id(108));
  const before = structuredClone(state.draft);
  const blockerad = await sparaNyttForslag(request(kolliderar));
  assert.equal(blockerad.status, 409, JSON.stringify(await blockerad.json()));
  assert.deepEqual(state.draft, before);
  assert.equal(state.provRevision, 3);
});

test('gemensam omräkning behåller en manuell datumflytt och väljer resurser på nytt för det aktuella utkastet', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-20T12:00:00.000Z') });
  reset();
  const motorval = { sal: id(110), vakter: [{ ref: id(20), draftId: id(110) }] };
  state.prov = provbokning({ salId: 'sal-1', vakter: [id(20)], motorval });
  const { unitId, schoolYear, period, grundFingerprint, villkor, placements } = input();
  const manuell = state.fixture.change('2026-11-04');
  const initial = await sparaUtkast(request({ contractVersion: SCHEMA_DRAFT_VERSION, unitId, schoolYear, period, commandId: id(109),
    draftId: null, expectedRevision: 0, name: 'Syntetiskt utkast', basisVillkor: villkor, workingVillkor: villkor,
    grundFingerprint, placements, locks: [], datedOverrides: [manuell] }));
  assert.equal(initial.status, 200, JSON.stringify(await initial.json()));
  const command = await nyttProvkommando();
  assert.equal(state.prov.salId, 'sal-1');
  assert.deepEqual(state.draft.document.datedOverrides, [manuell]);
  const response = await sparaNyttForslag(request(command));
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(parseSchemaNyttProvSaveReply(body, command).revision, 2);
  assert.ok(state.draft.document.datedOverrides.some(flytt => JSON.stringify(flytt) === JSON.stringify(manuell)));
  assert.ok(state.draft.document.datedOverrides.some(flytt => flytt.originalDate === state.prov.datum));
  assert.equal(state.prov.salId, 'sal-2');
  assert.deepEqual(state.prov.vakter, [id(21)]);
  assert.deepEqual(state.prov.motorval, { sal: id(110), vakter: [{ ref: id(21), draftId: id(110) }] });
});

test('salskrock i nytt förslag kan rättas på rätt datum med samma tider, undantag, lås och provrevision', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-20T12:00:00Z') });
  reset();
  state.prov = provbokning();
  const { unitId, schoolYear, period, grundFingerprint, villkor, placements } = input();
  villkor.salregister = { nasta: 3, kalla: 'skola', arv: [...villkor.salar], salar: villkor.salar.map((name, i) => ({
    id: 'sal-' + (i + 1), name, typ: 'Allmän sal', platser: 30, utrustning: [],
  })) };
  const manuell = state.fixture.change('2026-11-02');
  const matte = placements.find(p => p.lesson === state.fixture.of('Matematik').id);
  matte.startMin = 600;
  const locks = [matte];
  const initial = await sparaUtkast(request({ contractVersion: SCHEMA_DRAFT_VERSION, unitId, schoolYear, period, commandId: id(109),
    draftId: null, expectedRevision: 0, name: 'Syntetiskt utkast', basisVillkor: villkor, workingVillkor: villkor,
    grundFingerprint, placements: placements.map(p => p.lesson === state.fixture.of('Historia').id ? { ...p, startMin: 660 } : p),
    locks, datedOverrides: [manuell] }));
  assert.equal(initial.status, 200, JSON.stringify(await initial.json()));
  const saved = structuredClone(state.draft);
  state.dubbelbokad = true;
  const inputVal = { ...state.fixture.request, locks: { grundFingerprint, placements: locks } };
  const preview = await nyttForslag(request({ ...inputVal, planeraProv: true, jamforSalar: true }));
  const svar = await preview.json();
  assert.equal(preview.status, 200, JSON.stringify(svar).slice(0, 450));
  const { saljamforelse, forslag } = parseSchemaNyttProvForslag(svar, inputVal);
  assert.equal(saljamforelse.fran, 'sal-2');
  assert.equal(saljamforelse.hinder.datumkonflikter[0].pass.length, 2);
  assert.equal(state.solves, 1);
  assert.equal(state.provRevision, 1);
  assert.deepEqual(state.draft, saved);
  const plan = saljamforelse.alternativ.find(a => a.salbyte.till.lesson === manuell.lesson);
  assert.deepEqual(plan.salbyte, { fran: 'sal-2', till: { ...manuell, room: 'sal-1' } });
  const { draftId, expectedRevision, provrevision, sourceHash, resultHash, salbyte } = plan;
  const save = { contractVersion: SCHEMA_DRAFT_VERSION, unitId, schoolYear, period, commandId: id(115), draftId, expectedRevision,
    name: 'Syntetiskt utkast', basisVillkor: forslag.villkor, workingVillkor: forslag.villkor,
    grundFingerprint, placements, locks, datedOverrides: [], intentional: [], activityTypes: [] };
  const command = { save, prov: { provrevision, sourceHash, resultHash, salbyte } };
  const fel = structuredClone(command);
  fel.prov.salbyte.till.startMin += 5;
  assert.equal((await sparaNyttForslag(request(fel))).status, 409);
  assert.deepEqual(state.draft, saved);
  const response = await sparaNyttForslag(request(command));
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(parseSchemaNyttProvSaveReply(body, command).revision, 2);
  assert.deepEqual(state.draft.document.datedOverrides.find(p => p.lesson === manuell.lesson), salbyte.till);
  assert.deepEqual(state.draft.document.locks, locks);
  assert.deepEqual(state.draft.document.placements, placements);
  assert.equal(state.solves, 1);
  assert.equal((await sparaNyttForslag(request(command))).status, 200);
  assert.equal(state.draft.revision, 2);
});

async function changedClass() {
  const { target, before, scope } = await refreshScope();
  const { basis, datedBasis } = state.fixture;
  basis.members.pupils.push({ id: id(87), classIds: [id(10)] });
  datedBasis.placements.push({ id: id(98), pupilId: id(87), startsOn: '2026-09-01', endsOn: null });
  datedBasis.classMemberships.push({ classId: id(10), placementId: id(98), pupilId: id(87), startsOn: '2026-09-01', endsOn: null });
  return { before, scope, input: { ...target, repair: true, action: 'preview' } };
}

async function repairPreview(input) {
  const reply = await aktualiseraUtkast(request(input));
  assert.equal(reply.status, 200, await reply.clone().text());
  return parseSchemaDraftRefreshPreviewReply(await reply.json(), input).repair;
}

test('anpassning behåller det sparade schemat och visar hinder när en samtidig svenskserie inte längre är komplett', async () => {
  const { input, before } = await changedClass();
  const { plan } = state.fixture;
  const group = plan.groups[0], sourceKey = `study_group:${group.groupId}:2026`;
  const row = plan.rows.find(r => r.sourceKey === group.sourceKey);
  Object.assign(group, { sourceKind: 'study_group', sourceKey, name: 'Svenska A', label: 'Svenska', subjectCode: 'SVEN',
    levelCode: 'SVEN1000X', blockId: null, optionId: null, svenska: { forecast: 20, simultaneousSetId: id(95) } });
  Object.assign(row, { sourceKind: 'study_group', sourceKey });
  const result = await repairPreview(input);
  assert.equal(result.reviewHash, null);
  assert.match(result.blockers[0].action, /gemensam start för Svenska och SvA/u);
  assert.deepEqual(state.draft, before);
  assert.equal(state.solves, 0);
});

test('efter klassfördelning kan granskade tider, lås och datum behållas med aktuella deltagare och oförändrade prov', async () => {
  const { input, before, scope } = await changedClass();
  state.prov = provbokning({ datum: '2027-01-27', salId: 'sal-1', vakter: [id(20)] });
  const result = await repairPreview(input);
  assert.deepEqual(result.blockers, []);
  assert.deepEqual(result.changes, []);
  assert.equal(result.unchanged, before.document.placements.length);
  assert.equal(result.locks, 1);
  assert.equal(result.moves, 1);
  assert.equal(result.exams, 1);
  assert.deepEqual(state.draft, before);
  assert.equal(state.receipts.size, 1);
  const apply = { ...input, action: 'apply', reviewHash: result.reviewHash };
  const write = async () => verifySchemaDraftRefreshReply(await (await aktualiseraUtkast(request(apply))).json(), apply);
  const { draft } = await write();
  assert.equal(draft.revision, before.revision + 1);
  assert.notEqual(draft.sourceHash, before.sourceHash);
  assert.notEqual(draft.base.grundFingerprint, before.document.base.grundFingerprint);
  for (const key of ['placements', 'locks', 'datedOverrides']) assert.deepEqual(draft[key], before.document[key]);
  assert.equal((await write()).receipt.replayed, true);
  assert.equal((await (await lasUtkast(request(scope))).json()).draft.stale, false);
  assert.equal(state.solves, 0);
  assert.equal(state.provRevision, 1);
  assert.equal(state.publication, undefined);
});

test('anpassning nekar fel skola, fel roll med prov, saknat MFA, inaktuellt granskningsbesked och klientens egna placeringar', async () => {
  const { input, before } = await changedClass();
  state.prov = provbokning({ datum: '2027-01-27', salId: 'sal-1', vakter: [id(20)] });
  const make = async changes => (await aktualiseraUtkast(request({ ...input, ...changes }))).status;
  assert.equal(await make({ unitId: id(2) }), 403);
  state.noMfa = true;
  assert.equal(await make({}), 403);
  state.noMfa = false;
  state.role = 'administrator';
  assert.equal(await make({}), 403);
  state.role = 'rektor';
  const review = await repairPreview(input);
  assert.equal(await make({ placements: [] }), 400);
  assert.equal(await make({ action: 'apply' }), 400);
  const apply = { action: 'apply', reviewHash: review.reviewHash };
  assert.equal(await make({ ...apply, reviewHash: 'sha256:' + '0'.repeat(64) }), 409);
  state.provRevision++;
  assert.equal(await make(apply), 409);
  state.provRevision--;
  state.sourceChanged = true;
  assert.equal(await make(apply), 409);
  state.sourceChanged = false;
  state.changeDuringDatedValidation = true;
  assert.equal(await make(apply), 409);
  assert.deepEqual(state.draft, before);
});

test('när bara den tidigare flytten krockar lämnas den kvar och hindret pekar ut pass och prov', async () => {
  const { input, before } = await changedClass();
  const moved = before.document.datedOverrides[0];
  state.prov = provbokning({ datum: moved.date, salId: moved.room, vakter: [id(20)] });
  const { blockers, reviewHash } = await repairPreview(input);
  assert.equal(reviewHash, null);
  assert.ok(blockers.some(b => b.date === moved.date && b.lessonIds.includes(moved.lesson) && b.lessonIds.includes('prov-' + state.prov.id)
    && b.title.includes(moved.originalDate)));
  assert.equal((await aktualiseraUtkast(request({ ...input, action: 'apply', reviewHash: 'sha256:' + '0'.repeat(64) }))).status, 409);
  assert.deepEqual(state.draft, before);
  assert.equal(state.solves, 0);
});

test('ett långt prov ger bara ett nytt datumundantag. En tidigare flytt bevaras och hela lektionen får plats', async () => {
  const { input, before } = await changedClass();
  state.prov = provbokning({ salId: 'sal-2', vakter: [id(21)], slutMin: 630 });
  const result = await repairPreview(input);
  assert.deepEqual(result.blockers, []);
  assert.equal(result.changes.length, 1);
  assert.match(result.changes[0].reason, /Syntetiskt läsprov/);
  assert.match(result.changes[0].after, /2027-01-25 · 10:30/);
  assert.deepEqual(state.draft, before);
  const apply = { ...input, action: 'apply', reviewHash: result.reviewHash };
  const { draft } = await verifySchemaDraftRefreshReply(await (await aktualiseraUtkast(request(apply))).json(), apply);
  assert.deepEqual(draft.placements, before.document.placements);
  assert.deepEqual(draft.locks, before.document.locks);
  assert.equal(draft.datedOverrides.length, 2);
  assert.deepEqual(draft.datedOverrides.filter(o => o.date === '2026-11-04'), before.document.datedOverrides);
  const added = draft.datedOverrides.find(o => o.date === state.prov.datum);
  assert.equal(added.originalDate, added.date);
  assert.equal(added.startMin, 630);
  assert.equal(state.solves, 0);
});

test('en ny källnyckel kan inte ärva föregående undervisnings pass, lås eller flytt', async () => {
  const { input, before } = await changedClass();
  const next = state.fixture.plan.classes[0].needs[0].sourceKey + '-2';
  state.fixture.plan.classes[0].needs[0].sourceKey = next;
  state.fixture.plan.rows[0].sourceKey = next;
  const result = await repairPreview(input);
  assert.equal(result.reviewHash, null);
  assert.match(result.blockers[0].reason, /tagits bort/);
  assert.deepEqual(state.draft, before);
});

test('ett redan aktuellt utkast kan kontrolleras utan en ny revision och kan sedan anpassas till ett nytillkommet prov', async () => {
  const { unitId, schoolYear, period, draftId, revision, contentHash } = await savedPublicationDraft({ moveLesson: true, lockLesson: true });
  const input = { contractVersion: SCHEMA_DRAFT_VERSION, unitId, schoolYear, period, draftId, expectedRevision: revision, contentHash,
    commandId: id(151), action: 'preview', repair: true };
  const clean = await repairPreview(input);
  assert.equal(clean.current, true);
  assert.equal(clean.reviewHash, null);
  assert.deepEqual(clean.blockers, []);
  assert.equal((await aktualiseraUtkast(request({ ...input, action: 'apply', reviewHash: 'sha256:' + '0'.repeat(64) }))).status, 409);
  state.prov = provbokning({ salId: 'sal-2', vakter: [id(21)], slutMin: 570 });
  const after = await repairPreview(input);
  assert.equal(after.changes.length, 1);
  assert.ok(after.reviewHash);
  assert.equal(after.current, undefined);
  assert.equal(state.draft.revision, revision);
});
