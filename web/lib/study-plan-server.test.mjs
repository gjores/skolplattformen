// Actual protectedRoute handlers. Session and SQL are simulated; SP-02 and SP-06 exercise real storage.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import {
  parseStudyPlanCommand, parseStudyPlanCommandReply, parseStudyPlanReadReply, parseStudyPlanReadRequest,
  parseStudyPlanStatusReply, STUDY_PLAN_CONTRACT_VERSION,
} from './study-plan-contract.ts';

const id = n => `05300000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [identityId, assignmentId, membershipId, sessionId, customerId, organizerId] = [1, 2, 3, 4, 5, 6].map(id);
const pupilId = id(12), unitId = id(13), placementId = id(14), offeringId = id(15), planId = id(17);
const issuer = 'http://host.docker.internal:8180/realms/skolplattform-test';
const clientId = 'skolplattform-worker';
const origin = 'http://localhost';
const on = '2026-11-20';
const token = `sha256:${'a'.repeat(64)}`;
const catalog = JSON.parse(await readFile(new URL('./programplan-catalog.generated.json', import.meta.url)));
const scope = { unitId, pupilId, placementId, contractVersion: STUDY_PLAN_CONTRACT_VERSION };
const { catalogId } = catalog;
const studyPath = { regime: 'national_gy25', programCode: 'SA25', orientationCode: 'SABEP', apprenticeship: null, specialVariantCode: null };
const source = { offeringId, placementStartsOn: '2026-08-17', placementEndsOn: null, catalogId, programVersion: 4, choices: [] };
const createBasis = () => ({
  path: { ...studyPath }, source: structuredClone(source), token, startedOn: '2026-08-17', offeringRevision: 0,
  programPlan: null, choices: [], calendar: [],
});
const bfBasis = () => ({
  ...createBasis(), path: { ...studyPath, programCode: 'BF25', orientationCode: 'BFFRH' },
  source: { ...source, programVersion: 5, placementStartsOn: '2027-08-16' },
  programPlan: { id: id(70), revision: 2, version: 1, specializationRefs: [] },
  programTerms: { cohortStartYear: 2026, distribution: [
    { rowKey: 'meta:diplomaWork', points: [0, 0, 0, 0, 50, 50] },
    { rowKey: 'foundation:ENGE:1:ENGE1000X', points: [0, 50, 50, 0, 0, 0] },
    { rowKey: 'foundation:ENGE:1:ENGE2000X', points: [0, 0, 0, 50, 0, 0] },
    { rowKey: 'foundation:IDRO:1:IDRO1000X', points: [0, 50, 0, 50, 0, 0] },
    { rowKey: 'alternative:foundation:SVEN:1:SVEN1000X+SVEA:1:SVEA1000X', points: [100, 0, 0, 0, 0, 0] },
    { rowKey: 'alternative:foundation:SVEN:1:SVEN2000X+SVEA:1:SVEA2000X', points: [0, 0, 0, 0, 50, 50] },
    { rowKey: 'alternative:foundation:SVEN:1:SVEN3000X+SVEA:1:SVEA3000X', points: [0, 0, 50, 50, 0, 0] },
    { rowKey: 'block:iv1', points: [0, 0, 100, 0, 100, 0] },
  ] },
});
const baseContent = () => ({
  path: { ...studyPath, apprenticeship: false }, source: structuredClone(source),
  levels: [
    { id: id(18), kind: 'gy25_level', subjectCode: 'ENGE', subjectVersion: 1, itemCode: 'ENGE1000X',
      languageCode: null, label: 'Engelska, nivå 1', points: 100, attempts: [{
        id: id(19), plannedStart: { kind: 'term', schoolYear: 2028, term: 'HT' }, plannedEnd: { kind: 'term', schoolYear: 2028, term: 'VT' },
        actual: { certainty: 'recorded', start: null, end: null },
      }] },
    { id: id(20), kind: 'diploma_work', subjectCode: null, subjectVersion: null, itemCode: 'GYARSA25', languageCode: null,
      label: 'Gymnasiearbete', points: 100, attempts: [{ id: id(21), plannedStart: null, plannedEnd: null, actual: { certainty: 'recorded', start: null, end: null } }] },
  ],
  decisions: [], choices: [], sourceIssues: [], dialogue: null, compulsorySchoolSubjects: [],
  distanceTeaching: { kind: 'none', minutes: null },
});
const revision = (number, content = baseContent(), current = false, effectiveOn = '2026-11-14') => ({
  revision: number, planId, state: current ? 'current' : 'draft', effectiveOn: current ? effectiveOn : null,
  recordedAt: '2026-11-19T12:10:11.000000Z', content,
});
const metadata = ({ content: _content, ...rest }) => rest;
const currentRequest = (extra = {}) => ({ ...scope, view: 'current', on, ...extra });
const historyRequest = (extra = {}) => ({ ...scope, view: 'history', on, ...extra });
const statusRequest = (commandId = id(22)) => ({ ...scope, commandId });
const command = (action, payload, expectedRevision = 0, commandId = id(22)) => ({
  ...scope, expectedRevision, commandId, expectedSourceToken: token, action, payload,
});
const prepare = (distanceTeaching = { kind: 'applies', minutes: null }, expectedRevision = 0) =>
  command('prepare_draft', { dates: [], distanceTeaching, compulsorySchoolSubjects: [], apprenticeship: false }, expectedRevision);
const publish = (expectedRevision = 2) => command('make_current', { effectiveOn: '2026-11-14' }, expectedRevision, id(23));
const actual = () => command('record_actual', { levelId: id(18), attemptId: id(19),
  event: { kind: 'started', on: '2026-11-12', source: { kind: 'school_record', id: id(28) } } }, 3);
const decide = () => command('record_decision', { decision: {
  id: id(25), kind: 'reduced', reference: { kind: 'action_programme_decision', id: id(26) },
  decidedOn: '2026-11-18', effectiveOn: '2026-11-20', endsOn: null, scopePoints: 100,
  levelIds: [id(18)], replacementLevelIds: [],
} }, 3);
const wrap = (result, extra = {}) => ({
  contractVersion: 'individual_study_plan_sql_v1', actor: { identityId, assignmentId }, result, ...extra,
});
const readWrap = (result, basis = null, latest = null) => wrap(result, { basis, latest });
const currentReply = ({ includeDateSuggestions: _includeDateSuggestions, includeProgramTerms: _includeProgramTerms,
  includeTermDateSuggestions: _includeTermDateSuggestions, ...request }, { current = null, draft = null, basis = createBasis(), latest = draft ?? current,
  history = [current, draft].filter(Boolean).map(metadata), extra = {} } = {}) => readWrap({
  ...request, current, draft, latestRevision: latest?.revision ?? 0, history, canMakeCurrent: state.fn === 'rektor',
  sourceToken: basis.token, basisStatus: 'ready', basisIssues: [], availableLevels: [], calendar: basis.calendar, ...extra,
}, basis, latest);
const okReply = (input, snapshot) => wrap({ ...scope, commandId: input.commandId, status: 'saved',
  receipt: { commandId: input.commandId, action: input.action, snapshot } });
const deniedSql = code => Object.assign(new Error('Synthetic internal value must not leave SQL'), { code });

let state;
const fixture = globalThis.__studyPlanRouteTest = {
  get env() {
    return {
      APP_MODE: 'protected', DATABASE_URL: state.externalTarget ? 'postgres://synthetic@example.test:56322/postgres' : 'postgres://synthetic@127.0.0.1:56322/postgres',
      SUPABASE_URL: 'http://127.0.0.1:56321', OIDC_ISSUER: issuer, OIDC_CLIENT_ID: clientId,
      MFA_MAX_AGE_SECONDS: '28800', SESSION_SECRET: 'synthetic-study-plan-route-secret',
    };
  },
  session() {
    if (state.noSession) return null;
    const future = new Date(Date.now() + 60_000);
    return { session: { id: sessionId, identityId, membershipId, assignmentId, customerId, expiresAt: future, absoluteExpiresAt: future,
      revokedAt: null, epoch: 1 } };
  },
  async login(_corr, fn) { return fn(fixture.tx); },
  async context(hint, fn) {
    const eventCount = state.events.length, writeCount = state.writes.length;
    try {
      return await fn(fixture.tx, {
        sessionId, identityId, membershipId, assignmentId, customerId, organizerId, unitId,
        scopeKind: state.scopeKind, accessFunction: state.fn, identity: { issuer, subject: 'synthetic-route' },
        correlationId: hint.correlationId, epoch: 1, membershipStatus: 'active', assignmentValid: true,
        mfa: { issuer, clientId, audience: [clientId], profileId: 'local-keycloak-admin', profileVersion: 1,
          acr: state.mfa ? '2' : '1', amr: state.mfa ? ['pwd', 'otp'] : ['pwd'], authTime: new Date(Date.now() - 1000), checkedAt: new Date() },
      });
    } catch (error) {
      state.events.length = eventCount;
      state.writes.length = writeCount;
      throw error;
    }
  },
  tx: async (strings, ...values) => {
    const sql = strings.join('?');
    if (sql.includes('select i.auth_user_id')) return [{ function: state.fn }];
    if (sql.includes('insert into public.security_events')) {
      if (state.failAudit && values[11] === 'ok') throw new Error('Synthetic Worker audit fault');
      state.events.push({ action: values[8], objectType: values[9], objectId: values[10], outcome: values[11], details: values[12] });
      return [];
    }
    if (sql.includes('public.schema_study_schedule(')) {
      state.calls.push({ operation: 'schedule', values });
      return [{ result: structuredClone(state.script.schedule?.(values[0]) ?? []),
        uncovered: structuredClone(state.script.uncovered?.(values[1]) ?? []) }];
    }
    if (sql.includes('select to_regprocedure(')) return [{ present: !!state.script.intake_read_with_groups }];
    const operation = /\bpublic\.individual_study_plan_(read|command|status|intake_read_with_groups|intake)\(/u.exec(sql)?.[1];
    assert.ok(operation, 'test query must use protected study-plan RPC');
    state.calls.push({ operation, values });
    const handler = state.script[operation];
    assert.equal(typeof handler, 'function', `expected call to ${operation}`);
    const reply = handler(values[0]);
    if (operation === 'command' && reply?.result?.status === 'saved') state.writes.push(values[0]);
    return [{ result: structuredClone(reply) }];
  },
};
fixture.tx.json = value => value;
registerHooks({
  load(url, context, next) {
    const modules = {
      [new URL('./server/db.ts', import.meta.url).href]: `export class Deny extends Error {
        constructor(code,status,details){super(code);this.code=code;this.status=status;this.details=details;}
      } export const withLoginPhase=(...args)=>globalThis.__studyPlanRouteTest.login(...args);
      export const withSessionContext=(...args)=>globalThis.__studyPlanRouteTest.context(...args);`,
      [new URL('./server/session.ts', import.meta.url).href]: 'export const readSession=async()=>globalThis.__studyPlanRouteTest.session();',
      [new URL('./server/env.ts', import.meta.url).href]: 'export const serverEnv=()=>globalThis.__studyPlanRouteTest.env;',
    };
    return modules[url] ? { format: 'module', shortCircuit: true, source: modules[url] } : next(url, context);
  },
});
const { POST: read } = await import('../app/api/studieplaner/lasa/route.ts');
const { POST: write } = await import('../app/api/studieplaner/kommando/route.ts');
const { POST: status } = await import('../app/api/studieplaner/status/route.ts');
const { POST: intake } = await import('../app/api/studieplaner/mottagande/route.ts');

function reset(script = {}, options = {}) {
  state = { fn: 'rektor', scopeKind: 'school', mfa: true, script, failAudit: false, events: [], calls: [], writes: [], ...options };
}
function post(path, body, { requestOrigin = origin, epoch = '1' } = {}) {
  return new Request(`${origin}/api/studieplaner/${path}`, {
    method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', 'X-Context-Epoch': epoch, Origin: requestOrigin },
  });
}
const calls = () => state.calls.map(row => [row.operation, row.values[0]]);
const successes = () => state.events.filter(event => event.outcome === 'ok');
async function errorResponse(response, status, errorCode) {
  assert.equal(response.status, status);
  const json = await response.json();
  if (errorCode) assert.equal(json.code, errorCode);
  assert.equal(JSON.stringify(json).includes('Synthetic internal value'), false);
  assert.ok(!('current' in json || 'snapshot' in json || 'receipt' in json));
  return json;
}

test('studieplansläsning härleder nivåval från katalog och avgränsar svaret till placeringen', async () => {
  reset({ read: request => currentReply(request) }, { fn: 'administrator' });
  const request = currentRequest({ includeTermDateSuggestions: true }), response = await read(post('lasa', request));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-context-epoch'), '1');
  const body = parseStudyPlanReadReply(await response.json(), parseStudyPlanReadRequest(request));
  assert.equal(body.current, null);
  assert.equal(body.canMakeCurrent, false);
  assert.ok(body.availableLevels.some(item => item.itemCode === 'SVEN1000X' && item.choiceIds.includes('svenska')));
  assert.ok(!body.availableLevels.some(item => item.itemCode === 'ENGE1000X'));
  assert.deepEqual(calls(), [['read', { ...request, includeDateSuggestions: true, includeProgramTerms: true }]]);
  assert.equal(successes().length, 1);
  assert.equal(successes()[0].details.unitId, unitId);
  assert.ok(!('pupilId' in successes()[0].details || 'plan' in successes()[0].details));
});

test('källa som behöver kompletteras får en läsbar status utan nivåer från fel katalog', async () => {
  const basis = createBasis();
  basis.source.catalogId = null;
  basis.source.programVersion = null;
  reset({ read: request => currentReply(request, { basis, extra: { basisStatus: 'incomplete' } }) });
  const request = currentRequest(), response = await read(post('lasa', request));
  assert.equal(response.status, 200);
  const body = parseStudyPlanReadReply(await response.json(), parseStudyPlanReadRequest(request));
  assert.equal(body.basisStatus, 'incomplete');
  assert.deepEqual(body.availableLevels, []);
  assert.ok(body.basisIssues.some(item => item.field === 'path'));
});

test('valt SvA i väntan på bedömning döljer Gör gällande och spärrar manuellt svenskval', async () => {
  const basis = createBasis();
  basis.source.swedishSubject = { revision: 1, subject: 'SVEA', assessment: 'pending', effectiveOn: '2026-08-17' };
  const draft = revision(1, { ...baseContent(), source: basis.source });
  reset({ read: request => currentReply(request, { draft, basis }) });
  const request = currentRequest(), response = await read(post('lasa', request));
  const body = parseStudyPlanReadReply(await response.json(), parseStudyPlanReadRequest(request));
  assert.equal(body.canMakeCurrent, false);
  assert.ok(body.basisIssues.some(issue => issue.code === 'swedish_assessment_pending' && issue.field === 'svenska'));
  assert.ok(body.availableLevels.every(level => !level.choiceIds.includes('svenska')));
});

test('mottagandet binder utkast till exakt granskat urval och återanvänder sparat kvitto', async () => {
  const pupils = [{ pupilId, placementId }], commandId = id(67);
  const row = { pupilId, placementId, groupSubjects: ['SVEA'], plan: { planId: null, revision: 0, status: 'none' },
    swedish: { revision: 1, subject: 'SVEN', assessment: null, effectiveOn: '2026-08-17' } };
  const basis = createBasis();
  basis.source.swedishSubject = row.swedish;
  let stored = null;
  reset({ intake: input => {
    if (input.action === 'read') return { rows: [row], canConfirmAssessment: true };
    if (input.action === 'replay_drafts' || input.action === 'drafts_status') return stored;
    assert.deepEqual(input.pupils, pupils);
    if (input.action === 'preview_drafts') return { rows: [{ ...row, displayName: 'Syntetisk elev A', educationName: 'Syntetisk SA', closed: false, basis }],
      canConfirmAssessment: true };
    assert.equal(input.action, 'save_drafts');
    assert.equal(input.commands.length, 1);
    const [{ command, content }] = input.commands;
    assert.deepEqual([command.pupilId, command.placementId, command.expectedRevision, command.payload.requireSharedSwedish], [pupilId, placementId, 0, true]);
    assert.ok(content.levels.some(level => level.subjectCode === 'SVEN'));
    assert.ok(content.levels.every(level => level.subjectCode !== 'SVEA'));
    stored = { commandId, rows: [{ pupilId, placementId, outcome: 'saved', planId, revision: 1 }] };
    return stored;
  } });
  const request = { unitId, on, pupils };
  const overview = await intake(post('mottagande', { ...request, action: 'read' }));
  assert.deepEqual(await overview.json(), { rows: [row], canConfirmAssessment: true });
  const review = await intake(post('mottagande', { ...request, action: 'preview_drafts' }));
  assert.equal(review.status, 200);
  const { previewToken, rows } = await review.json();
  assert.match(previewToken, /^sha256:[0-9a-f]{64}$/u);
  assert.equal(rows.length, 1);
  const save = { ...request, commandId, previewToken, action: 'save_drafts' };
  basis.token = `sha256:${'b'.repeat(64)}`;
  assert.equal((await intake(post('mottagande', save))).status, 409);
  assert.ok(calls().every(([, input]) => input.action !== 'save_drafts'));
  basis.token = token;
  assert.deepEqual(await (await intake(post('mottagande', save))).json(), stored);
  assert.deepEqual(await (await intake(post('mottagande', save))).json(), stored);
  assert.deepEqual(await (await intake(post('mottagande', { unitId, commandId, action: 'drafts_status' }))).json(), stored);
  assert.equal(calls().filter(([, input]) => input.action === 'save_drafts').length, 1);
});

test('studieplanen läser schemabesked för rätt revision och pass utan registrerad start förblir planerade', async () => {
  const snapshot = revision(1, baseContent(), true), request = currentRequest({ on: '2026-11-21' });
  const level = snapshot.content.levels[0];
  const match = { levelId: level.id, attemptId: level.attempts[0].id, firstPassOn: '2026-08-20', scheduledNow: true };
  reset({ read: input => currentReply(input, { current: snapshot, history: [metadata(snapshot)] }),
    schedule: input => {
      assert.deepEqual(input, { ...scope, planId: snapshot.planId, revision: snapshot.revision, on: request.on });
      return [match];
    } });
  const response = await read(post('lasa', request));
  assert.equal(response.status, 200);
  const body = parseStudyPlanReadReply(await response.json(), parseStudyPlanReadRequest(request));
  assert.deepEqual(body.schedule, [{ ...match, revision: 1 }]);
  assert.deepEqual(body.current.content.levels[0].attempts[0].actual, level.attempts[0].actual);
  assert.equal(state.writes.length, 0);
});

test('läsning bevarar schemakällan för faktisk start och revisionsbinder saknade pass', async () => {
  const content = baseContent();
  const level = content.levels[0], attempt = level.attempts[0];
  const request = currentRequest({ on: '2026-11-21' });
  const start = { on: '2026-08-20', source: { kind: 'published_schedule', id: id(99) } };
  attempt.actual.start = start;
  const snapshot = revision(1, content, true);
  const uncovered = { levelId: level.id, attemptId: attempt.id };
  reset({ read: input => currentReply(input, { current: snapshot, history: [metadata(snapshot)] }),
    uncovered: input => {
      assert.deepEqual(input, { ...scope, planId: snapshot.planId, revision: snapshot.revision, on: request.on });
      return [uncovered];
    } });
  const response = await read(post('lasa', request));
  assert.equal(response.status, 200);
  const body = parseStudyPlanReadReply(await response.json(), parseStudyPlanReadRequest(request));
  assert.deepEqual(body.current.content.levels[0].attempts[0].actual.start, start);
  assert.deepEqual(body.uncoveredSchedule, [{ ...uncovered, revision: 1 }]);
  assert.throws(() => parseStudyPlanCommand({ ...actual(), payload: { ...actual().payload,
    event: { kind: 'started', ...start } } }));
});

test('aktuell läsning från annan origin kan inte synkronisera en studieplan', async () => {
  reset({ read: request => currentReply(request) });
  await errorResponse(await read(post('lasa', currentRequest(), { requestOrigin: 'https://foreign.test' })), 403, 'csrf');
  assert.deepEqual(calls(), []);
  assert.equal(state.writes.length, 0);
});

test('historisk läsning visar begärd revision utan kataloginläsning', async () => {
  const old = revision(2, baseContent(), true), request = historyRequest({ revision: 2, on: '2027-03-01' });
  reset({ read: input => readWrap({ ...scope, view: input.view, on: input.on, version: old, history: [metadata(old)] }) });
  const response = await read(post('lasa', request));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await response.json()).version.content.levels[0].attempts[0].plannedEnd, { kind: 'term', schoolYear: 2028, term: 'VT' });
  assert.deepEqual(calls(), [['read', request]]);
  assert.equal(state.calls.length, 1);
});

test('administratör bereder utkast från elevens underlag och får kvitto för exakt revision', async () => {
  const input = prepare();
  reset({
    read: request => currentReply(request),
    command: ({ command: passed, content }) => {
      assert.deepEqual(passed, input);
      assert.deepEqual(content.source, source);
      assert.equal(content.path.programCode, 'SA25');
      assert.equal(content.path.apprenticeship, false);
      assert.ok(content.levels.some(level => level.kind === 'diploma_work'));
      assert.ok(content.levels.some(level => level.kind === 'gy25_level'));
      assert.deepEqual(content.distanceTeaching, input.payload.distanceTeaching);
      assert.deepEqual(content.decisions, []);
      return okReply(passed, revision(1, content));
    },
  }, { fn: 'administrator' });
  const response = await write(post('kommando', input));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const result = parseStudyPlanCommandReply(await response.json(), parseStudyPlanCommand(input));
  assert.equal(result.receipt.snapshot.revision, 1);
  assert.deepEqual(calls().map(([operation]) => operation), ['read', 'command']);
  assert.equal(state.writes.length, 1);
  assert.equal(successes().length, 1);
});

test('ny BF26-plan får entydiga terminer från kullens programplan även vid sen placering utan läsårskalender', async () => {
  const basis = bfBasis();
  const swedish = ['SVEA1000X', 'SVEA2000X', 'SVEA3000X'].map(itemCode => ({
    choiceId: 'svenska', level: { subjectCode: 'SVEA', subjectVersion: 1, itemCode, languageCode: null },
  }));
  const individual = { choiceId: 'individual', level: { subjectCode: 'ENGE', subjectVersion: 1, itemCode: 'ENGE3000X', languageCode: null } };
  const input = command('prepare_draft', { dates: [], selections: [...swedish, individual], confirmedChoiceIds: ['svenska'] });
  reset({
    read: request => currentReply(request, { basis }),
    command: ({ command: passed, content }) => okReply(passed, revision(1, content)),
  });
  const response = await write(post('kommando', input));
  assert.equal(response.status, 200);
  const result = parseStudyPlanCommandReply(await response.json(), parseStudyPlanCommand(input));
  const { content } = result.receipt.snapshot;
  const terms = itemCode => {
    const { plannedStart, plannedEnd } = content.levels.find(item => item.itemCode === itemCode).attempts[0];
    return [plannedStart, plannedEnd];
  };
  const term = (schoolYear, semester) => ({ kind: 'term', schoolYear, term: semester });
  assert.deepEqual(terms('GYARBF25'), [term(2028, 'HT'), term(2028, 'VT')]);
  assert.deepEqual(terms('ENGE1000X'), [term(2026, 'VT'), term(2027, 'HT')]);
  assert.deepEqual(terms('SVEA1000X'), [term(2026, 'HT'), term(2026, 'HT')]);
  assert.ok(!content.levels.some(item => item.itemCode === 'SVEN1000X'));
  for (const itemCode of ['ENGE2000X', 'ENGE3000X', 'IDRO1000X', 'RELI1000X', 'SVEA3000X']) {
    assert.deepEqual(terms(itemCode), [null, null], itemCode);
  }
  assert.ok(content.levels.every(level => level.attempts.every(attempt => attempt.actual.start === null && attempt.actual.end === null)));
});

test('befintlig plan behåller individuella och faktiska datum när programplanens version ändras', async () => {
  const basis = bfBasis();
  basis.programPlan = { ...basis.programPlan, id: id(71), revision: 3, version: 2 };
  const previous = baseContent();
  previous.path = { ...basis.path, apprenticeship: false };
  previous.source = basis.source;
  previous.levels[0].attempts[0].plannedStart = { kind: 'day', date: '2027-08-19' };
  previous.levels[0].attempts[0].actual.start = { on: '2027-08-20', source: { kind: 'school_record', id: id(72) } };
  previous.levels[1].itemCode = 'GYARBF25';
  const draft = revision(3, previous);
  const input = prepare({ kind: 'none', minutes: null }, 3);
  reset({
    read: request => currentReply(request, { basis, draft }),
    command: ({ command: passed, content }) => okReply(passed, revision(4, content)),
  });
  const response = await write(post('kommando', input));
  assert.equal(response.status, 200);
  const result = parseStudyPlanCommandReply(await response.json(), parseStudyPlanCommand(input));
  assert.equal(result.receipt.snapshot.planId, draft.planId);
  const updated = result.receipt.snapshot.content.levels;
  for (const level of previous.levels) assert.deepEqual(updated.find(item => item.id === level.id).attempts, level.attempts);
});

test('bekräftat elevval tas med med källrevision och skiljs från samma nivåkod i ett annat språk', async () => {
  const basis = createBasis(), confirmedId = id(58);
  const subject = catalog.subjects.find(item => item.code === 'MODY' && item.items.some(level => level.code === 'MODY1000X'));
  const level = subject.items.find(item => item.code === 'MODY1000X');
  const spanish = { subjectCode: subject.code, subjectVersion: subject.version, itemCode: level.code,
    languageCode: 'es', label: 'Spanska', points: level.points };
  basis.source.choices = [{ id: confirmedId, revision: 5 }];
  basis.choices = [{ id: confirmedId, revision: 5, kind: 'language', state: 'confirmed', levels: [spanish] }];
  reset({
    read: request => currentReply(request, { basis }),
    command: ({ command: input, content }) => okReply(input, revision(1, content)),
  }, { fn: 'administrator' });
  const request = currentRequest(), readResponse = await read(post('lasa', request));
  assert.equal(readResponse.status, 200);
  const projection = await readResponse.json();
  assert.ok(projection.availableLevels.some(item => item.itemCode === level.code && item.languageCode === 'de'));
  assert.ok(!projection.availableLevels.some(item => item.itemCode === level.code && item.languageCode === 'es'));
  const input = prepare(), response = await write(post('kommando', input));
  assert.equal(response.status, 200);
  const { content } = (await response.json()).receipt.snapshot;
  assert.deepEqual(content.source.choices, basis.source.choices);
  const spanishLevel = content.levels.find(item => item.itemCode === level.code);
  assert.equal(spanishLevel.languageCode, 'es');
  assert.ok(content.choices.some(choice => choice.id === `valplan:${confirmedId}` && choice.levelIds.includes(spanishLevel.id)));
});

test('gör gällande ger riktat besked före komplettering och bevarar terminsdatum efter godkännande', async () => {
  const initial = publish();
  reset({ command: body => wrap({ ...scope, status: 'incomplete', commandId: body.command.commandId,
    issues: [{ code: 'distance_teaching_incomplete', field: 'distanceTeaching' }] }) });
  const missing = await write(post('kommando', initial));
  assert.equal(missing.status, 200);
  assert.equal(missing.headers.get('cache-control'), 'no-store');
  const issue = parseStudyPlanCommandReply(await missing.json(), parseStudyPlanCommand(initial));
  assert.equal(issue.status, 'incomplete');
  assert.deepEqual(issue.issues, [{ code: 'distance_teaching_incomplete', field: 'distanceTeaching' }]);
  assert.equal(state.writes.length, 0);
  const revised = publish(4);
  const complete = { ...baseContent(), distanceTeaching: { kind: 'applies', minutes: 120 } };
  reset({ command: ({ command: passed, content }) => {
    assert.equal(content, null);
    return okReply(passed, revision(5, complete, true));
  } });
  const response = await write(post('kommando', revised));
  assert.equal(response.status, 200);
  const result = parseStudyPlanCommandReply(await response.json(), parseStudyPlanCommand(revised));
  assert.equal(result.receipt.snapshot.effectiveOn, revised.payload.effectiveOn);
  assert.equal(result.receipt.snapshot.content.dialogue, null);
  assert.deepEqual(result.receipt.snapshot.content.levels[0].attempts[0].plannedStart, { kind: 'term', term: 'HT', schoolYear: 2028 });
  assert.equal(calls().length, 1);
});

test('ett skyddat sparande för två datumrader uppdaterar gällande plan och kräver ett exakt kvitto', async () => {
  const dates = [
    { levelId: id(18), attemptId: id(19), plannedStart: { kind: 'day', date: '2028-08-20' }, plannedEnd: { kind: 'day', date: '2029-06-11' } },
    { levelId: id(20), attemptId: id(21), plannedStart: null, plannedEnd: { kind: 'term', schoolYear: 2028, term: 'VT' } },
  ];
  const input = command('update_planned_dates', { dates }, 3);
  const changed = baseContent();
  dates.forEach(({ plannedStart, plannedEnd }, index) => Object.assign(changed.levels[index].attempts[0], { plannedStart, plannedEnd }));
  reset({ command: ({ command: passed, content }) => {
    assert.equal(content, null);
    assert.deepEqual(passed, input);
    return okReply(passed, revision(4, changed, true, on));
  } });
  const response = await write(post('kommando', input));
  assert.equal(response.status, 200);
  const result = parseStudyPlanCommandReply(await response.json(), parseStudyPlanCommand(input));
  assert.equal(result.receipt.snapshot.planId, planId);
  assert.equal(result.receipt.snapshot.state, 'current');
  assert.equal(calls().length, 1);
  reset({ command: ({ command: passed }) => okReply(passed, revision(4, baseContent(), true, on)) });
  await errorResponse(await write(post('kommando', input)), 500);
  assert.equal(state.writes.length, 0);
  reset({}, { fn: 'administrator' });
  await errorResponse(await write(post('kommando', input)), 403, 'forbidden');
  assert.equal(calls().length, 0);
});

test('Rektor registrerar beslutseffekt i skyddat kommando; endast beslutstypens nödvändiga uppgifter skickas', async () => {
  const input = decide();
  reset({ command: ({ command: passed, content }) => {
    assert.deepEqual(passed, input);
    assert.equal(content, null);
    return okReply(passed, revision(4, { ...baseContent(), decisions: [input.payload.decision] }));
  } });
  const response = await write(post('kommando', input));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).receipt.snapshot.content.decisions, [input.payload.decision]);
  assert.equal(successes().length, 1);
  assert.equal(JSON.stringify(successes()[0].details).includes(id(26)), false);
  assert.equal(JSON.stringify(successes()[0].details).includes('scopePoints'), false);
});

test('stark inloggning, levande roll och kontextversion kontrolleras före skyddad SQL på varje route', async () => {
  for (const [path, handler, input] of [
    ['lasa', read, currentRequest()], ['kommando', write, prepare()], ['status', status, statusRequest()],
  ]) {
    reset({}, { mfa: false });
    await errorResponse(await handler(post(path, input)), 403, 'mfa_required');
    assert.equal(calls().length, 0);
    reset({}, { noSession: true });
    await errorResponse(await handler(post(path, input)), 401, 'no_session');
    assert.equal(calls().length, 0);
    for (const fn of ['huvudman', 'larare', 'kundadmin', 'support']) {
      reset({}, { fn });
      await errorResponse(await handler(post(path, input)), 403, 'forbidden');
      assert.equal(calls().length, 0);
    }
    reset({}, { scopeKind: 'group' });
    await errorResponse(await handler(post(path, input)), 403, 'forbidden');
    assert.equal(calls().length, 0);
    reset({}, { externalTarget: true });
    await errorResponse(await handler(post(path, input)), 403, 'forbidden');
    assert.equal(calls().length, 0);
    reset();
    await errorResponse(await handler(post(path, input, { epoch: '2' })), 409, 'context_changed');
    assert.equal(calls().length, 0);
  }
  reset();
  await errorResponse(await write(post('kommando', prepare(), { requestOrigin: 'https://foreign.test' })), 403, 'csrf');
  assert.equal(calls().length, 0);
  for (const input of [publish(), decide()]) {
    reset({}, { fn: 'administrator' });
    await errorResponse(await write(post('kommando', input)), 403, 'forbidden');
    assert.equal(calls().length, 0);
  }
});

test('SQL avgränsar aktuell plan, historik, beslut och kvitto till levande skolplaceringsmandat', async () => {
  for (const [path, handler, input, operation] of [
    ['lasa', read, currentRequest({ unitId: id(50) }), 'read'],
    ['lasa', read, historyRequest({ placementId: id(51) }), 'read'],
    ['kommando', write, { ...decide(), unitId: id(50) }, 'command'],
    ['status', status, { ...statusRequest(), pupilId: id(52) }, 'status'],
  ]) {
    reset({ [operation]: () => { throw deniedSql('42501'); } });
    await errorResponse(await handler(post(path, input)), 403, 'forbidden');
    assert.equal(calls().length, 1);
    assert.equal(successes().length, 0);
  }
});

test('stängda och begränsade requestkontrakt avvisar aktör, fri text, ofullständig jämförelse och för stor kropp', async () => {
  for (const [path, handler, input] of [
    ['lasa', read, { ...currentRequest(), identityId: id(50) }],
    ['lasa', read, currentRequest({ view: 'impact', target: { kind: 'group_move', toGroupId: id(51) } })],
    ['lasa', read, currentRequest({ on: '2026-02-29' })],
    ['kommando', write, { ...prepare(), payload: { dates: [], note: 'Synthetic internal value' } }],
    ['kommando', write, '{'],
    ['status', status, { ...statusRequest(), placementId: '' }],
  ]) {
    reset();
    await errorResponse(await handler(post(path, input)), 400, 'bad_request');
    assert.equal(calls().length, 0);
  }
  reset();
  const oversized = { ...prepare(), payload: { dates: [], note: 'x'.repeat(512_001) } };
  const body = await errorResponse(await write(post('kommando', oversized)), 400, 'bad_request');
  assert.equal(body.details.reason, 'payload_too_large');
  assert.equal(calls().length, 0);
});

test('fel i RPC-aktör, version, scope eller jämförelseform lämnar ingen elevdata', async () => {
  const current = currentRequest(), history = historyRequest();
  const compare = currentRequest({ view: 'impact', target: { kind: 'group_move', membershipId: id(35), toGroupId: id(36) } });
  for (const [request, makeReply] of [
    [current, req => ({ ...currentReply(req), contractVersion: 'other' })],
    [current, req => ({ ...currentReply(req), actor: { identityId, assignmentId: id(40) } })],
    [current, req => ({ ...currentReply(req), actor: { identityId: id(40), assignmentId } })],
    [current, req => currentReply(req, { extra: { sourceToken: `sha256:${'b'.repeat(64)}` } })],
    [history, req => readWrap({ ...req, pupilId: id(41), history: [], version: null })],
    [compare, req => readWrap({ ...req, on: '2026-11-21', status: 'unavailable', impact: null })],
    [compare, req => readWrap({ ...req, target: { ...req.target, toGroupId: id(37) }, status: 'unavailable', impact: null })],
    [compare, req => readWrap({ ...req, roster: ['Synthetic internal value'], status: 'unavailable', impact: null })],
  ]) {
    reset({ read: makeReply });
    await errorResponse(await read(post('lasa', request)), 500, 'audit_unavailable');
    assert.equal(successes().length, 0);
  }
  reset({ read: req => readWrap({ ...req, status: 'unavailable', impact: null }) });
  const response = await read(post('lasa', compare));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ...compare, status: 'unavailable', impact: null });
  reset({ read: req => currentReply(req, { extra: { canMakeCurrent: true } }) }, { fn: 'administrator' });
  await errorResponse(await read(post('lasa', current)), 500, 'audit_unavailable');
  assert.equal(successes().length, 0);
});

test('återförsök får samma kommando och kvittots separata route är läsande', async () => {
  const input = actual();
  const content = baseContent();
  content.levels[0].attempts[0].actual.start = { on: input.payload.event.on, source: input.payload.event.source };
  const saved = okReply(input, revision(4, content));
  reset({ command: () => saved, status: req => wrap({ ...req, receipt: saved.result.receipt }) });
  const first = await write(post('kommando', input));
  const second = await write(post('kommando', input));
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.deepEqual(await first.json(), await second.json());
  const ref = statusRequest(input.commandId);
  const checked = await status(post('status', ref));
  assert.equal(checked.status, 200);
  assert.equal(checked.headers.get('cache-control'), 'no-store');
  assert.deepEqual(parseStudyPlanStatusReply(await checked.json(), ref).receipt, saved.result.receipt);
  assert.deepEqual(calls(), [['command', { command: input, content: null, keepCurrentActual: true }],
    ['command', { command: input, content: null, keepCurrentActual: true }], ['status', ref]]);
  reset({ status: req => wrap({ ...req, receipt: null }) });
  assert.deepEqual(await (await status(post('status', ref))).json(), { ...ref, receipt: null });
  reset({ status: req => wrap({ ...req, placementId: id(47), receipt: saved.result.receipt }) });
  await errorResponse(await status(post('status', ref)), 500, 'audit_unavailable');
  assert.equal(successes().length, 0);
});

test('omförsök att bereda ett redan sparat utkast återger kvittot efter att revisionen har ändrats', async () => {
  const input = prepare(), newest = revision(2), initial = revision(1);
  reset({
    read: request => currentReply(request, { draft: newest, history: [newest, initial].map(metadata) }),
    command: body => {
      assert.deepEqual(body, { command: input, content: null });
      return okReply(input, initial);
    },
  }, { fn: 'administrator' });
  const response = await write(post('kommando', input));
  assert.equal(response.status, 200);
  const body = parseStudyPlanCommandReply(await response.json(), input);
  assert.deepEqual(body.receipt.snapshot, initial);
});

test('katalog- och revisionskonflikter, förväxlat kvitto och auditfel ger inget sparbesked', async () => {
  const input = actual(), result = okReply(input, revision(4));
  for (const reason of ['revision', 'source', 'command']) {
    reset({ command: () => wrap({ ...scope, status: 'conflict', reason, latestRevision: 4, commandId: input.commandId }) });
    const response = await write(post('kommando', input));
    assert.equal(response.status, 200);
    assert.equal(parseStudyPlanCommandReply(await response.json(), input).reason, reason);
    assert.equal(state.writes.length, 0);
  }
  for (const reply of [
    { ...result, result: { ...result.result, unitId: id(47) } },
    { ...result, result: { ...result.result, placementId: id(46) } },
    { ...result, result: { ...result.result, receipt: { ...result.result.receipt, snapshot: revision(3) } } },
  ]) {
    reset({ command: () => reply });
    await errorResponse(await write(post('kommando', input)), 500, 'audit_unavailable');
    assert.equal(state.writes.length, 0);
  }
  reset({ command: () => result }, { failAudit: true });
  await errorResponse(await write(post('kommando', input)), 500, 'audit_unavailable');
  assert.equal(state.writes.length, 0);
  assert.equal(successes().length, 0);
  reset({ command: () => { throw deniedSql('55000'); } });
  await errorResponse(await write(post('kommando', input)), 500, 'audit_unavailable');
  assert.equal(state.writes.length, 0);
});

test('gruppmedlemskap lämnas bara till läsare som begär fältet och förstås även före migrationen', async () => {
  const pupil = { pupilId, placementId };
  const basic = { ...pupil, swedish: { revision: 1, subject: 'SVEN', assessment: null, effectiveOn: '2026-08-17' },
    groupSubjects: ['SVEA'], plan: { planId: null, revision: 0, status: 'none' } };
  const membership = { groupId: id(71), groupName: 'SvA i syntetisk grupp', membershipId: id(72),
    subject: 'SVEA', schoolYear: 2026, startsOn: '2026-08-17', endsOn: '2027-06-10' };
  const minimalInput = { action: 'read', unitId, on, pupils: [pupil] };
  const formerReply = { rows: [basic], canConfirmAssessment: true };
  const detailedReply = { rows: [{ ...basic, groupMemberships: [membership] }], canConfirmAssessment: true };

  reset({ intake: input => { assert.deepEqual(input, minimalInput); return formerReply; } });
  const fallback = await intake(post('mottagande', { ...minimalInput, includeGroupMemberships: true }));
  assert.equal(fallback.status, 200);
  assert.deepEqual(await fallback.json(), formerReply);

  reset({ intake: () => formerReply, intake_read_with_groups: input => { assert.deepEqual(input, minimalInput); return detailedReply; } });
  assert.deepEqual(await (await intake(post('mottagande', minimalInput))).json(), formerReply);
  const details = await intake(post('mottagande', { ...minimalInput, includeGroupMemberships: true }));
  assert.equal(details.status, 200);
  assert.deepEqual(await details.json(), detailedReply);

  const invalid = await intake(post('mottagande', { ...minimalInput, action: 'preview_drafts', includeGroupMemberships: true }));
  assert.equal(invalid.status, 400);
  const { parseStudyPlanIntakeRow } = await import('./study-plan-intake-contract.ts');
  assert.throws(() => parseStudyPlanIntakeRow({ ...basic, groupMemberships: [{ ...membership, pupilId }] }));
  assert.throws(() => parseStudyPlanIntakeRow({ ...basic, groupMemberships: [{ ...membership, startsOn: '2027-06-11' }] }));
  assert.throws(() => parseStudyPlanIntakeRow({ ...basic, groupMemberships: [{ ...membership, subject: 'SVEN' }] }));
});

test('flera faktiska händelser i ett kommando verifieras mot en revision och exakt kvitto', async () => {
  const content = baseContent();
  const edits = content.levels.map((level, i) => ({ levelId: level.id, attemptId: level.attempts[0].id,
    event: { kind: 'started', on: '2026-10-01', source: { kind: 'school_record', id: id(73 + i) } } }));
  const input = command('record_actual', { events: edits }, 3);
  const altered = structuredClone(content);
  for (const [i, { event }] of edits.entries()) {
    altered.levels[i].attempts[0].actual.start = { on: event.on, source: event.source };
  }
  reset({ command: ({ command: passed, content: prepared, keepCurrentActual }) => {
    assert.deepEqual(passed, input);
    assert.equal(prepared, null);
    assert.equal(keepCurrentActual, true);
    return okReply(passed, revision(4, altered, true));
  } }, { fn: 'administrator' });
  const response = await write(post('kommando', input));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).receipt.snapshot.revision, 4);
  assert.equal(state.calls.length, 1);
  assert.equal(state.writes.length, 1);

  reset({ command: ({ command: passed }) => okReply(passed, revision(4, content, true)) });
  const rejectedReceipt = await write(post('kommando', input));
  assert.equal(rejectedReceipt.status, 500);
  assert.equal((await rejectedReceipt.json()).code, 'audit_unavailable');
  assert.equal(state.writes.length, 0);

  const repeatedEnd = kind => ({ ...edits[0], event: { ...edits[0].event, kind } });
  for (const payload of [{ events: [] }, { events: [edits[0], edits[0]] },
    { events: ['completed', 'interrupted'].map(repeatedEnd) }, { ...edits[0], events: edits }]) {
    reset();
    const denied = await write(post('kommando', { ...input, payload }));
    assert.equal(denied.status, 400);
    assert.equal(state.calls.length, 0);
  }
});
