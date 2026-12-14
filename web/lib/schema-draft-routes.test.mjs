// Faktiska POST-funktioner och protectedRoute, med syntetisk session/SQL/motor.
// Det här är ett routeprov, inte ett verkligt OIDC-/Worker-/PostgreSQL-prov.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { defaultSchemaVillkor } from './schema-contract.ts';
import { buildSchemaUnderlag, defaultSchemaTime, schemaForslag } from './schema-underlag.ts';
import { parseSchemaDraftSave, schemaDraftHash, schemaDraftResetHash, verifySchemaDraftReadReply, verifySchemaDraftResetReply, verifySchemaDraftSaveReply, parseSchemaDraftStatusReply } from './schema-draft-contract.ts';
import { schemaDatumOriginal } from './schema-datum.ts';
import { schemaTime } from './schema-kalender.ts';

const id = n => `83111600-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ISSUER = 'http://host.docker.internal:8180/realms/skolplattform-test';
const plan = { contractVersion: 1, unitId: id(1), schoolYear: 2026, schoolName: 'Syntetisk provskola', revision: 1, version: null, versions: [],
  teachers: [{ personId: id(20), displayName: 'Provlärare', draft: false, shareHere: 100 }],
  classes: [{ classId: id(10), name: 'Provklass', link: null, aplMinutes: null, needs: [{ sourceKind: 'class_timplan', sourceKey: 'source-1', rowKey: 'ma', label: 'Matematik', needHt: 2400, needVt: 2400, needBasis: 'terms' }] }],
  groups: [], rows: [{ id: id(40), lineageId: id(41), sourceKind: 'class_timplan', sourceKey: 'source-1', classId: id(10), rowKey: 'ma', personId: id(20), teacherHt: 2400, teacherVt: 2400,
    needHt: 2400, needVt: 2400, needBasis: 'terms', stale: false, jointGroupId: null, comment: '' }],
  specials: [], joints: [], sharing: [], actions: [], blockers: [], capabilities: { canEdit: true, canPublish: false, canReadHistory: false } };
let state;
const event = action => ({ action, objectType: 'school', objectId: id(1), details: { unitId: id(1), schoolYear: 2026 } });
const wire = result => ({ contractVersion: 'schema_draft_sql_v1', actor: { identityId: state.wrongActor ? id(99) : id(4), assignmentId: id(6) }, result });
const fake = globalThis.__schemaDraftRoutesTest = {
  env: { APP_MODE: 'protected', OIDC_ISSUER: ISSUER, OIDC_CLIENT_ID: 'skolplattform-worker', MFA_MAX_AGE_SECONDS: '28800' },
  session() {
    if (state.noSession) return null;
    const now = new Date(Date.now() - 1000), future = new Date(Date.now() + 60000);
    return { token: 'synthetic-session', session: { id: id(3), identityId: id(4), membershipId: id(5), assignmentId: id(6), customerId: id(7), issuer: ISSUER, subject: 'synthetic-person', epoch: 1,
      expiresAt: future, absoluteExpiresAt: future, revokedAt: state.revoked ? now : null, proofIssuer: ISSUER, proofClientId: 'skolplattform-worker', proofAudience: ['skolplattform-worker'],
      proofProfileId: 'local-keycloak-admin', proofProfileVersion: 1, acr: '2', amr: state.noMfa ? ['pwd'] : ['pwd', 'otp'], authTime: now, proofCheckedAt: now } };
  },
  async login(_corr, fn) { return fn(fake.tx); },
  async sessionContext(ctx, fn, ErrorClass) {
    if (state.liveDeny) throw new ErrorClass('assignment_ended', 403);
    const before = { events: structuredClone(state.events), draft: structuredClone(state.draft), commands: structuredClone(state.commands),
      provRevisions: structuredClone(state.provRevisions) };
    state.inTransaction = true;
    try { return await fn(fake.tx, { ...ctx, accessFunction: state.liveRole ?? state.role, epoch: state.liveEpoch ?? 1, scopeKind: 'school' }); }
    catch (error) { Object.assign(state, before); throw error; }
    finally { state.inTransaction = false; }
  },
  tx: async (strings, ...values) => {
    const sql = strings.join('?');
    if (sql.includes('insert into public.security_events')) {
      if (state.auditFails && values[11] === 'ok' && (!state.auditAction || values[8] === state.auditAction)) throw new Error('synthetic-audit-unavailable');
      state.events.push({ action: values[8], outcome: values[11], details: values[12] }); return [];
    }
    if (sql.includes('select i.auth_user_id')) return [{ auth_user_id: id(4), function: state.role, organizer_id: id(8), unit_id: id(1) }];
    if (sql.includes('pg_advisory_xact_lock')) {
      state.sqlCalls.push(sql);
      return [];
    }
    const q = values[0];
    if (sql.includes('public.schema_')) {
      state.sqlCalls.push(sql);
      if (q.unitId !== id(1)) throw Object.assign(new Error('synthetic-denied'), { code: '42501' });
    }
    if (sql.includes('public.schema_history')) {
      if (state.draft.id !== q.draftId || state.draft.revision !== q.expectedRevision) throw Object.assign(new Error('synthetic-stale'), { code: '40001' });
      const versions = [...state.commands.values()].map(({ draft: d }) => ({ revision: d.revision, savedAt: d.savedAt, publishedAt: null })).reverse();
      const prior = [...state.commands.values()].find(c => c.draft.revision === q.compareRevision)?.draft;
      return [{ result: wire({ current: state.draft, versions, references: prior ? [{ period: q.period, terms: [q.period], publicationId: null, draft: prior }] : [] }) }];
    }
    if (sql.includes('public.schema_read')) {
      const draft = structuredClone(state.draft); if (draft && state.wrongHash) draft.contentHash = `sha256:${'f'.repeat(64)}`;
      return [{ result: wire({ draft }) }];
    }
    if (sql.includes('public.schema_dated_basis')) return [{ result: { contractVersion: 'schema_dated_basis_sql_v1', actor: { identityId: id(4), assignmentId: id(6) },
      result: { unitId: id(1), schoolYear: 2026, complete: true, placements: state.datedParticipants ? [{ id: id(31), pupilId: id(30), startsOn: '2026-07-01', endsOn: null }] : [],
        classMemberships: state.datedParticipants ? [{ placementId: id(31), pupilId: id(30), classId: id(10), startsOn: '2026-07-01', endsOn: null }] : [], groups: [], memberships: [] } } }];
    if (sql.includes('public.schema_status')) {
      const completed = state.commands.get(q.commandId);
      const result = completed ? { state: 'completed', receipt: { ...completed.receipt, replayed: true }, draft: completed.draft } : { state: 'not_found', receipt: null, draft: null };
      if (state.wrongReceipt && result.receipt) result.receipt.commandId = id(99);
      return [{ result: wire(result) }];
    }
    if (sql.includes('public.schema_prov_reset_previous')) {
      assert.equal(q.includeDraft, false);
      assert.equal(q.expectedRevision, state.draft.revision);
      const clear = [...state.commands.values()].find(command => command.draft.revision === state.draft.revision);
      const companion = state.provRevisions.find(revision => revision.commandId === clear.receipt.commandId);
      return [{ result: companion ? { clearedRevision: companion.revision, previousRevision: companion.revision - 1 } : null }];
    }
    if (sql.includes('public.schema_reset_previous')) {
      const result = { previousRevision: null, draft: null }, head = state.draft;
      if (head?.id === q.draftId && head.revision === q.expectedRevision && head.document.base === null) {
        const revisions = [...state.commands.values()], current = revisions.find(r => r.draft.revision === head.revision);
        const previous = revisions.find(r => r.draft.revision === head.revision - 1)?.draft;
        if (current && previous?.document.placements.length && current.receipt.requestHash === await schemaDraftResetHash({ ...scope, period: q.period,
          commandId: current.receipt.commandId, draftId: head.id, expectedRevision: previous.revision, action: 'clear' })) {
          result.previousRevision = previous.revision;
          result.draft = q.includeDraft ? previous : null;
        }
      }
      return [{ result: wire(result) }];
    }
    if (sql.includes('public.schema_command')) {
      state.commandCalls++;
      if (state.draft && (q.draftId !== state.draft.id || q.expectedRevision !== state.draft.revision)) throw Object.assign(new Error('synthetic-conflict'), { code: '40001' });
      const draft = { id: state.draft?.id ?? id(50), name: q.name, revision: (state.draft?.revision ?? 0) + 1, savedAt: '2026-11-16T10:00:00.000Z',
        contentHash: await schemaDraftHash(q.document), sourceHash: q.sourceHash, document: q.document };
      const receipt = { commandId: q.commandId, draftId: draft.id, revision: draft.revision, requestHash: q.requestHash, contentHash: draft.contentHash, savedAt: draft.savedAt, replayed: false };
      state.draft = structuredClone(draft); state.commands.set(q.commandId, structuredClone({ draft, receipt }));
      return [{ result: wire({ draft, receipt }) }];
    }
    throw new Error('Unexpected synthetic SQL');
  },
  async planRead(_tx, input, ctx) {
    state.reads.push({ type: 'plan', input, role: ctx.accessFunction });
    if (input.unitId !== id(1)) throw new Deny('forbidden', 403);
    return { body: { ...plan, revision: state.planRevision, actions: ctx.accessFunction === 'rektor' ? ['publish'] : [],
      capabilities: { ...plan.capabilities, canPublish: ctx.accessFunction === 'rektor' } }, event: event('tjanst_plan_read') };
  },
  async personalRead() { state.reads.push({ type: 'personal' }); return { body: { people: [{ id: id(20), givenName: 'Provlärare', familyName: '', status: 'active',
    duties: [{ unitId: id(1), startsOn: '2026-07-01', endsOn: null }] }, ...(state.extraPersonal ? [{ id: id(21), givenName: 'Extra personal', familyName: '', status: 'active',
    duties: [{ unitId: id(1), startsOn: '2026-07-01', endsOn: null }] }] : [])] }, event: event('personal_read') }; },
  async elective() { return { body: { pupils: [{ id: id(30), name: 'Syntetisk provelev', classIds: [id(10)] }], placements: [] }, event: event('elective_blocks_read') }; },
  async study() { return { body: { pupils: [], memberships: [] }, event: event('study_groups_read') }; },
  async lasar() { return { body: state.lasar ?? { calendar: null, versions: [] }, event: event('lasar_read') }; },
  async readSkolsalar() { return state.schoolRooms ? { document: state.schoolRooms } : null; },
  async readNationellaProv(_tx, _ctx, unitId, schoolYear) {
    assert.ok(state.inTransaction);
    assert.equal(unitId, scope.unitId);
    assert.equal(schoolYear, scope.schoolYear);
    const latest = state.provRevisions.at(-1);
    return latest ? structuredClone(latest) : null;
  },
  async readNationellaProvMedMotorhistorik(_tx, _ctx, unitId, schoolYear, revision) {
    assert.ok(state.inTransaction);
    assert.equal(unitId, scope.unitId);
    assert.equal(schoolYear, scope.schoolYear);
    const history = state.provRevisions.find(value => value.revision === revision);
    return structuredClone(history?.withHistory ?? history?.document ?? null);
  },
  async sparaNationellaProv(_tx, _ctx, input, options) {
    assert.ok(state.inTransaction);
    assert.deepEqual(options, { onlyResources: true });
    assert.equal(input.unitId, scope.unitId);
    assert.equal(input.schoolYear, scope.schoolYear);
    assert.equal(input.expectedRevision, state.provRevisions.at(-1)?.revision);
    const register = pushProvRevision(input.document, input.commandId);
    return { register, replayed: false };
  },
  async validate(problem, placements) {
    assert.equal(state.inTransaction, false, 'motorn får inte hålla en DB-transaktion');
    assert.ok(state.events.some(e => e.action === 'tjanst_plan_read' && e.outcome === 'ok'), 'planläsningens audit måste vara skriven');
    state.validations.push(structuredClone({ problem, placements }));
    if (state.revokeDuringValidation) state.liveDeny = true;
    if (state.changeSourceDuringValidation) state.planRevision++;
    if (state.changeRoomsDuringValidation) state.schoolRooms = { ...state.schoolRooms, nasta: state.schoolRooms.nasta + 1 };
    if (state.engineFailure) throw new SchemaEngineError(state.engineFailure);
    return { violations: state.violation ? [{ code: 'teacher_clash', message: 'Syntetisk regelavvikelse.', lessons: [placements[0].lesson], resources: [] }] : [], metrics: { studentGapMin: 0, teacherGapMin: 0 } };
  },
};
fake.tx.json = x => x;
const server = new URL('./server/', import.meta.url);
registerHooks({ load(url, context, next) {
  let source; const is = name => url === new URL(name, server).href;
  if (is('db.ts')) source = `export class Deny extends Error { constructor(code,status=403,details){super(code);this.code=code;this.status=status;this.details=details;} }
    export const withLoginPhase=(...args)=>globalThis.__schemaDraftRoutesTest.login(...args);
    export const withSessionContext=(ctx,fn)=>globalThis.__schemaDraftRoutesTest.sessionContext(ctx,fn,Deny);`;
  if (is('session.ts')) source = 'export const readSession=async()=>globalThis.__schemaDraftRoutesTest.session();';
  if (is('env.ts')) source = 'export const serverEnv=()=>globalThis.__schemaDraftRoutesTest.env;';
  if (is('tjanst.ts')) source = 'export const planRead=(...a)=>globalThis.__schemaDraftRoutesTest.planRead(...a);export const personalRead=(...a)=>globalThis.__schemaDraftRoutesTest.personalRead(...a);export const tjanstRequest=async()=>{throw Error("unused");};';
  if (is('elective-block.ts')) source = 'export const readElectiveBlocks=(...a)=>globalThis.__schemaDraftRoutesTest.elective(...a);';
  if (is('study-groups.ts')) source = 'export const readStudyGroups=(...a)=>globalThis.__schemaDraftRoutesTest.study(...a);';
  if (is('lasar.ts')) source = 'export const lasarRead=(...a)=>globalThis.__schemaDraftRoutesTest.lasar(...a);';
  if (is('skolsalar.ts')) source = 'export const readSkolsalar=(...a)=>globalThis.__schemaDraftRoutesTest.readSkolsalar(...a);export const skolsalarDokument=r=>r?.document??null;';
  if (is('nationella-prov.ts')) source = `export const readNationellaProv=(...a)=>globalThis.__schemaDraftRoutesTest.readNationellaProv(...a);
    export const readNationellaProvMedMotorhistorik=(...a)=>globalThis.__schemaDraftRoutesTest.readNationellaProvMedMotorhistorik(...a);
    export const sparaNationellaProv=(...a)=>globalThis.__schemaDraftRoutesTest.sparaNationellaProv(...a);`;
  if (is('schemamotor.ts')) source = 'export class SchemaEngineError extends Error { constructor(reason){super(reason);this.reason=reason;} } export const validateSchema=(...a)=>globalThis.__schemaDraftRoutesTest.validate(...a);';
  return source ? { format: 'module', source, shortCircuit: true } : next(url, context);
} });
const { Deny } = await import('./server/db.ts');
const { SchemaEngineError } = await import('./server/schemamotor.ts');
const routes = Object.fromEntries(await Promise.all(['las', 'spara', 'status', 'aterstall', 'historik'].map(async name => [name, (await import(`../app/api/schema/utkast/${name}/route.ts`)).POST])));
const reset = () => { state = { role: 'rektor', planRevision: 1, reads: [], events: [], validations: [], sqlCalls: [], commandCalls: 0,
  draft: null, commands: new Map(), provRevisions: [] }; };
const scope = { contractVersion: 1, unitId: id(1), schoolYear: 2026, period: 'ht' };
const emptySave = extra => ({ ...scope, commandId: id(2), draftId: null, expectedRevision: 0, name: 'Schemautkast', basisVillkor: null, workingVillkor: defaultSchemaVillkor(),
  grundFingerprint: null, placements: [], locks: [], ...extra });
const statusInput = commandId => ({ ...scope, commandId: commandId ?? id(2), draftId: null });
const resetInput = (action = 'clear', number = 61, revision = state.draft?.revision ?? 1, period = scope.period) =>
  ({ ...scope, period, commandId: id(number), draftId: state.draft?.id ?? id(50), expectedRevision: revision, action });
function calculated(extra = {}) {
  const time = state.lasar ? schemaTime(state.lasar, [id(10)]) : defaultSchemaTime();
  const villkor = extra.basisVillkor ?? defaultSchemaVillkor(), basis = { members: { pupils: [{ id: id(30), classIds: [id(10)] }], memberships: [] }, time, personer: [{ ref: id(20), name: 'Provlärare' }] };
  const u = buildSchemaUnderlag(plan, { ...scope, period: extra.period ?? scope.period, villkor }, basis);
  return { ...emptySave(), basisVillkor: villkor, workingVillkor: villkor, grundFingerprint: u.grundFingerprint,
    placements: u.problem.lessons.map((l, i) => ({ lesson: l.id, day: l.locked?.day ?? 1, startMin: l.locked?.start_min ?? 600 + i * 120, room: null })), ...extra };
}
const schoolRooms = number => ({ nasta: number + 1, salar: [{ id: `sal-${number}`, name: `Sal ${number}`, typ: 'Allmän sal', platser: 30, utrustning: [] }] });
async function roomPreview(extra = {}, withLock = false) {
  const villkor = { ...defaultSchemaVillkor(), salar: state.schoolRooms.salar.map(s => s.name), salregister: { ...state.schoolRooms, kalla: 'skola', arv: [] },
    salbehov: [{ slag: 'amne', ref: 'Matematik', lage: 'allman', typ: null, utrustning: [], salar: [], onskad: [], form: null }] };
  const basis = { members: { pupils: [{ id: id(30), classIds: [id(10)] }], memberships: [] }, time: defaultSchemaTime(),
    personer: [{ ref: id(20), name: 'Provlärare' }], skolsalar: state.schoolRooms };
  const underlag = buildSchemaUnderlag(plan, { ...scope, villkor }, basis);
  const placements = underlag.problem.lessons.map((lesson, i) => ({ lesson: lesson.id, day: i % 5, startMin: 600, room: lesson.rooms.allowed[0] }));
  const locks = withLock ? placements.slice(0, 1) : [];
  const request = { ...scope, villkor, ...(locks.length && { locks: { grundFingerprint: underlag.grundFingerprint, placements: locks } }) };
  const effective = locks.length ? buildSchemaUnderlag(plan, request, basis) : underlag;
  const proposal = schemaForslag(plan, request, effective, { status: 'complete', placements, unplaced: [], diagnoses: [], elapsedMs: 0,
    metrics: { studentGapMin: 0, teacherGapMin: 0 } });
  return { ...emptySave(), basisVillkor: proposal.villkor, workingVillkor: proposal.villkor, grundFingerprint: proposal.grundFingerprint,
    forslagFingerprint: proposal.fingerprint, forslagKalenderHash: await schemaDraftHash(proposal.time), placements, locks, ...extra };
}
const request = (name, value, headers = {}) => new Request(`http://localhost:3012/api/schema/utkast/${name}`, { method: 'POST', headers: {
  Origin: 'http://localhost:3012', 'Content-Type': 'application/json', 'X-Context-Epoch': '1', ...headers }, body: JSON.stringify(value) });
const call = async (name, value, headers) => { const response = await routes[name](request(name, value, headers)); return { response, body: await response.json() }; };

function pushProvRevision(document, commandId = id(90)) {
  const register = { revision: state.provRevisions.length + 1, savedAt: '2026-11-16T10:00:00.000Z', document: structuredClone(document), commandId };
  state.provRevisions.push(register);
  return register;
}
function provBokning(number, datum, extra = {}) {
  return { id: id(number), namn: `Syntetiskt prov ${number}`, undervisning: 'undervisning:source-1', mal: { slag: 'klass', ref: id(10) },
    datum, startMin: 540, slutMin: 600, tidsval: 'fast', salId: 'sal-1', vakter: [id(20), id(21)], kontrolleradDatum: '2026-03-18',
    kallprov: { id: 'syntetiskt-prov', revision: 1 }, ...extra };
}
async function savedWithCalendar(period = scope.period) {
  const versionId = id(88), status = 'faststalld';
  state.lasar = { target: { kind: 'school', unitId: scope.unitId }, schoolYear: scope.schoolYear, groups: [],
    calendar: { versionId, version: 1, status, terms: { ht: { start: '2026-08-17', end: '2026-12-18' }, vt: { start: '2027-01-11', end: '2027-06-11' } },
      exceptions: {}, groupDays: {}, shortWeeks: {}, history: [] },
    versions: [{ versionId, current: true }] };
  const result = await call('spara', calculated({ period }));
  assert.equal(result.response.status, 200);
  return result.body.draft;
}

test('utkastsrutterna prövar verkligt uppdrag, MFA, epoch och ursprung före data och motor', async () => {
  const cases = [{ change: { noSession: true }, code: 'no_session', status: 401 }, { change: { revoked: true }, code: 'session_revoked', status: 401 },
    { change: { liveDeny: true }, code: 'assignment_ended', status: 403 }, { change: { liveRole: 'larare' }, code: 'forbidden', status: 403 },
    { change: { noMfa: true }, code: 'mfa_required', status: 403 }, { change: { liveEpoch: 2 }, code: 'context_changed', status: 409 },
    { change: {}, headers: { Origin: 'https://annan.example.test' }, code: 'csrf', status: 403 }];
  for (const name of Object.keys(routes)) for (const c of cases) {
    reset(); Object.assign(state, c.change); const result = await call(name, name === 'spara' ? emptySave() : name === 'status' ? statusInput() : name === 'aterstall' ? resetInput() : scope, c.headers);
    assert.equal(result.response.status, c.status, `${name}: ${c.code}`); assert.equal(result.body.code, c.code);
    assert.equal(state.sqlCalls.length + state.reads.length + state.validations.length, 0); assert.equal(result.response.headers.get('Cache-Control'), 'no-store');
  }
});
test('tömning bevarar aktivitetsvillkor och lägger till en revision som kan ångras exakt', async () => {
  reset();
  const villkor = defaultSchemaVillkor();
  villkor.aktiviteter = [{ id: 'aktivitet-1', typId: 'mentor', typ: 'Mentorstid', name: 'Mentorstid', classRefs: [id(10)], groupRefs: [], teacherRefs: [], rooms: [],
    durationMin: 20, veckor: { typ: 'alla' }, visibleFor: 'alla', margin: null, tid: { typ: 'fast', day: 0, startMin: 540 } }];
  villkor.egna.push({ slag: 'pass', ref: 'pass-1', typ: 'marginal', beforeMin: 0, afterMin: 5, occupies: ['elever'], label: 'Eget passvillkor', visibleFor: ['elever'], when: 'alltid' });
  const seeded = calculated({ basisVillkor: villkor });
  seeded.locks = [seeded.placements[0]];
  const original = await call('spara', seeded);
  assert.equal(original.response.status, 200);
  const before = original.body.draft;
  const clear = resetInput();
  const reply = await call('aterstall', clear);
  assert.equal(reply.response.status, 200);
  const { draft } = await verifySchemaDraftResetReply(reply.body, clear);
  assert.equal(draft.revision, 2);
  assert.equal(draft.base, null);
  assert.deepEqual(draft.placements, []);
  assert.deepEqual(draft.locks, []);
  assert.deepEqual(draft.workingVillkor.egna, []);
  assert.deepEqual(draft.workingVillkor.aktiviteter, villkor.aktiviteter);
  assert.equal((await call('aterstall', clear)).body.receipt.replayed, true);
  assert.equal((await call('aterstall', { ...clear, action: 'undo' })).body.details.reason, 'schema_draft_command_conflict');
  const reopened = await verifySchemaDraftReadReply((await call('las', scope)).body, scope);
  assert.equal(reopened.draft.resetUndoRevision, 1);
  const undo = resetInput('undo', 62);
  const restored = await verifySchemaDraftResetReply((await call('aterstall', undo)).body, undo);
  assert.equal(restored.draft.revision, 3);
  assert.equal(restored.draft.contentHash, before.contentHash);
  assert.deepEqual(restored.draft.placements, before.placements);
  assert.deepEqual(restored.draft.locks, before.locks);
  assert.equal((await call('las', scope)).body.draft.resetUndoRevision, undefined);
  assert.equal(state.commandCalls, 3);
});

test('tömning behåller daterad aktivitets avsikt och ångring återställer valda resurser och undervisningseffekter', async () => {
  reset();
  state.datedParticipants = true;
  const source = await savedWithCalendar();
  const date = '2026-11-17', lesson = source.placements[0].lesson;
  const original = schemaDatumOriginal(source.base, { lesson, originalDate: date });
  assert.ok(original);
  const ref = 'undervisning:source-1';
  const definition = { id: id(62), name: 'Syntetisk friluftsdag', date,
    startMin: original.lesson.startMin, endMin: original.lesson.startMin + original.length, classRefs: [id(10)],
    credit: { ref, minutes: original.length }, resourceLocks: { roomId: 'ingen', teacherRef: null } };
  const activity = { ...definition, resources: { roomId: null, teacherRef: id(20) }, credits: [ref],
    cancelled: [{ lesson, originalDate: date }], moves: [] };
  state.role = 'administrator';
  const saved = await call('spara', calculated({ commandId: id(64), draftId: source.id, expectedRevision: source.revision, datedActivities: [activity] }));
  assert.equal(saved.response.status, 200, JSON.stringify(saved.body));

  const clear = resetInput();
  const emptied = await verifySchemaDraftResetReply((await call('aterstall', clear)).body, clear);
  assert.equal(emptied.draft.base, null);
  assert.deepEqual(emptied.draft.datedActivityDefinitions, [definition]);
  assert.equal(Object.hasOwn(emptied.draft, 'datedActivities'), false);
  assert.deepEqual((await verifySchemaDraftReadReply((await call('las', scope)).body, scope)).draft.datedActivityDefinitions, [definition]);

  const undo = resetInput('undo', 63);
  const restored = await verifySchemaDraftResetReply((await call('aterstall', undo)).body, undo);
  assert.equal(restored.draft.contentHash, saved.body.draft.contentHash);
  assert.deepEqual(restored.draft.datedActivities, [activity]);
  assert.equal(Object.hasOwn(restored.draft, 'datedActivityDefinitions'), false);

  const refClear = resetInput('clear', 65);
  await verifySchemaDraftResetReply((await call('aterstall', refClear)).body, refClear);
  const oldClientSave = parseSchemaDraftSave(calculated({ commandId: id(66), draftId: source.id, expectedRevision: state.draft.revision }));
  const inherited = await verifySchemaDraftSaveReply((await call('spara', oldClientSave)).body, oldClientSave);
  assert.deepEqual(inherited.draft.datedActivityDefinitions, [definition]);
  const approve = parseSchemaDraftSave({ ...oldClientSave, commandId: id(67), expectedRevision: inherited.draft.revision,
    datedActivityDefinitions: [], datedActivities: [activity] });
  const approved = await verifySchemaDraftSaveReply((await call('spara', approve)).body, approve);
  assert.equal(Object.hasOwn(approved.draft, 'datedActivityDefinitions'), false);
  assert.deepEqual(approved.draft.datedActivities, [activity]);
});

test('tömning och ångring ändrar provets motorval enbart i utkastets verkliga kalenderperiod', async () => {
  for (const period of ['ht', 'vt', 'lasar']) {
    reset();
    const original = await savedWithCalendar(period);
    const motorval = { sal: original.id, vakter: [{ ref: id(20), draftId: original.id }] };
    const autumn = provBokning(70, '2026-11-16', { motorval });
    const spring = provBokning(71, '2027-02-15', { motorval });
    const outsideTerms = provBokning(72, '2026-12-28', { motorval });
    const legacy = provBokning(73, '2026-11-17');
    const independent = provBokning(74, '2027-02-16', { motorval: { sal: id(80) } });
    const document = { granskad: true, bokningar: [autumn, spring, outsideTerms, legacy, independent] };
    pushProvRevision(document);
    const clear = resetInput('clear', 61, original.revision, period);
    const cleared = await call('aterstall', clear);
    assert.equal(cleared.response.status, 200, JSON.stringify(cleared.body));
    assert.equal(cleared.body.draft.base, null);
    const { motorval: _motorval, ...bokning } = autumn;
    const emptyAutumn = { ...bokning, salId: null, vakter: [id(21)] };
    const { motorval: _springMotorval, ...springBooking } = spring;
    const emptySpring = { ...springBooking, salId: null, vakter: [id(21)] };
    assert.deepEqual(state.provRevisions.at(-1).document, { ...document, bokningar: [
      period === 'vt' ? autumn : emptyAutumn, period === 'ht' ? spring : emptySpring, outsideTerms, legacy, independent,
    ] });
    assert.equal(state.provRevisions.at(-1).commandId, clear.commandId);
    const replay = await call('aterstall', clear);
    assert.equal(replay.body.receipt.replayed, true);
    assert.equal(state.provRevisions.length, 2);

    const reopened = await verifySchemaDraftReadReply((await call('las', { ...scope, period })).body, { ...scope, period });
    assert.equal(reopened.draft.resetUndoRevision, original.revision);
    const undo = resetInput('undo', 62, reopened.draft.revision, period);
    const reply = await call('aterstall', undo);
    assert.equal(reply.response.status, 200, JSON.stringify(reply.body));
    assert.deepEqual(state.provRevisions.at(-1).document, document);
    assert.equal(state.provRevisions.at(-1).commandId, undo.commandId);
    assert.equal(reply.body.draft.contentHash, original.contentHash);
    assert.equal((await call('aterstall', undo)).body.receipt.replayed, true);
    assert.equal(state.provRevisions.length, 3);
  }
});

test('tömning utan ett känt motorval ger ingen provrevision och Ångra ändrar bara schemat', async () => {
  reset();
  await savedWithCalendar();
  const manual = pushProvRevision({ granskad: false, bokningar: [provBokning(70, '2026-11-16')] });
  assert.equal((await call('aterstall', resetInput())).response.status, 200);
  assert.deepEqual(state.provRevisions, [manual]);
  pushProvRevision({ ...manual.document, granskad: true }, id(91));
  assert.equal((await call('aterstall', resetInput('undo', 62))).response.status, 200);
  assert.equal(state.provRevisions.length, 2);
  assert.equal(state.provRevisions.at(-1).document.granskad, true);
});

test('kompletterad historik kan återställa val, men en senare provplansrevision får aldrig skrivas över', async () => {
  reset();
  const original = await savedWithCalendar();
  const booking = provBokning(70, '2026-11-16');
  const spring = provBokning(71, '2027-02-15');
  const initial = pushProvRevision({ granskad: true, bokningar: [booking, spring] });
  const inferred = { ...booking, motorval: { sal: original.id } };
  initial.withHistory = { ...initial.document, bokningar: [inferred, { ...spring, motorval: { sal: original.id } }] };
  const clear = resetInput();
  state.auditFails = true;
  state.auditAction = 'schema_draft_cleared';
  assert.equal((await call('aterstall', clear)).response.status, 500);
  assert.equal(state.draft.revision, original.revision);
  assert.equal(state.provRevisions.length, 1);
  state.auditFails = false;

  assert.equal((await call('aterstall', clear)).response.status, 200);
  assert.equal(state.provRevisions.at(-1).document.bokningar[0].salId, null);
  assert.deepEqual(state.provRevisions.at(-1).document.bokningar[0].vakter, booking.vakter);
  assert.deepEqual(state.provRevisions.at(-1).document.bokningar[1], spring);
  assert.equal((await call('aterstall', resetInput('undo', 62))).response.status, 200);
  assert.deepEqual(state.provRevisions.at(-1).document, { ...initial.document, bokningar: [inferred, spring] });

  assert.equal((await call('aterstall', resetInput('clear', 63))).response.status, 200);
  const manual = pushProvRevision({ granskad: true, bokningar: [{ ...booking, salId: 'sal-2' }, spring] }, id(91));
  const undo = await call('aterstall', resetInput('undo', 64));
  assert.equal(undo.response.status, 409);
  assert.equal(undo.body.details.reason, 'schema_reset_prov_changed');
  assert.deepEqual(state.provRevisions.at(-1), manual);
  assert.equal(state.draft.revision, original.revision + 3);
  assert.equal(state.draft.document.base, null);
});

test('ångra spärras efter ny revision eller ändrat underlag och kräver audit', async () => {
  reset();
  assert.equal((await call('spara', calculated())).response.status, 200);
  const clear = resetInput();
  state.auditFails = true; state.auditAction = 'schema_draft_cleared';
  assert.equal((await call('aterstall', clear)).response.status, 500);
  assert.equal(state.draft.revision, 1);
  state.auditFails = false;
  assert.equal((await call('aterstall', clear)).response.status, 200);
  const undo = resetInput('undo', 62);
  state.planRevision++;
  assert.equal((await call('aterstall', undo)).body.details.reason, 'schema_draft_source_changed');
  state.planRevision--;
  assert.equal((await call('spara', emptySave({ commandId: id(63), draftId: state.draft.id, expectedRevision: 2, name: 'Nyare utkast' }))).response.status, 200);
  assert.equal((await call('las', scope)).body.draft.resetUndoRevision, undefined);
  assert.equal((await call('aterstall', undo)).response.status, 409);
  assert.equal((await call('aterstall', resetInput('undo', 64))).response.status, 409);
  assert.equal(state.draft.revision, 3);
});
test('utkastsrutterna stoppar klientens snapshot, elevdata, gammal version och överstor kropp', async () => {
  for (const extra of [{ base: {} }, { pupilNames: ['otillåtet'] }, { role: 'rektor' }, { contractVersion: 0 }]) {
    reset(); const result = await call('spara', emptySave(extra)); assert.equal(result.response.status, 400); assert.equal(state.reads.length + state.sqlCalls.length, 0);
  }
  reset(); const result = await call('spara', emptySave(), { 'Content-Length': '9000000' });
  assert.equal(result.response.status, 400); assert.equal(result.body.details.reason, 'schema_draft_too_large'); assert.equal(state.sqlCalls.length, 0);
  reset(); const denied = await call('las', { ...scope, unitId: id(99) }); assert.equal(denied.response.status, 403);
});
test('arbetsvillkor före första förslag sparas, hashverifieras och återöppnas utan motor', async () => {
  reset(); const input = parseSchemaDraftSave(emptySave({ workingVillkor: { ...defaultSchemaVillkor(), breakMin: 15 } }));
  const saved = await call('spara', input); assert.equal(saved.response.status, 200);
  const proof = await verifySchemaDraftSaveReply(saved.body, input); assert.equal(proof.draft.base, null); assert.equal(proof.draft.workingVillkor.breakMin, 15);
  const read = await call('las', scope); assert.equal(read.response.status, 200);
  const reopened = await verifySchemaDraftReadReply(read.body, scope); assert.equal(reopened.draft.contentHash, proof.draft.contentHash); assert.equal(reopened.draft.stale, false);
  assert.equal(state.validations.length, 0); assert.equal(state.commandCalls, 1); assert.ok(!JSON.stringify(read.body).includes(id(30)));
  state.role = 'administrator'; const admin = await call('las', scope); assert.equal(admin.response.status, 200); assert.equal(admin.body.draft.stale, false);
});
test('hela serverbyggda dokumentet kan hashbindas med verkliga bråkveckor i kalenderprojektionen', async () => {
  reset(); state.inTransaction = false; state.events.push({ action: 'tjanst_plan_read', outcome: 'ok' });
  const time = defaultSchemaTime(), weekdays = [18, 18, 18, 18, 17], first = Date.parse('2026-08-17T00:00:00Z');
  time.source = 'kalender'; time.version = 1; time.current = true;
  time.terms.ht = { span: { start: '2026-08-17', end: '2026-12-18' }, perWeekday: weekdays, classes: {},
    weeks: Array.from({ length: 18 }, (_, week) => ({ monday: new Date(first + week * 7 * 86400000).toISOString().slice(0, 10), label: `Vecka ${week + 1}`,
      perWeekday: weekdays.map(n => week < n ? 1 : 0), classes: {} })) };
  time.dates = Array.from({ length: 126 }, (_, day) => { const date = new Date(first + day * 86400000).toISOString().slice(0, 10), schoolDay = day % 7 < 5 && day !== 123;
    return { date, term: 'ht', schoolDay, reason: schoolDay ? null : day % 7 > 4 ? 'Helg' : 'Lovdag', classes: {} }; });
  const basis = { time, members: { pupils: [{ id: id(30), classIds: [id(10)] }], memberships: [] }, personer: [{ ref: id(20), name: 'Provlärare' }] };
  const input = calculated(); input.grundFingerprint = buildSchemaUnderlag(plan, { ...scope, villkor: input.basisVillkor }, basis).grundFingerprint;
  const { prepareSchemaDraft } = await import('./server/schema-draft.ts');
  const datedBasis = { unitId: id(1), schoolYear: 2026, complete: true,
    placements: [{ id: id(70), pupilId: id(30), startsOn: '2026-07-01', endsOn: null }],
    classMemberships: [{ placementId: id(70), pupilId: id(30), classId: id(10), startsOn: '2026-07-01', endsOn: null }], groups: [], memberships: [] };
  const read = { plan, basis, datedBasis, sourceRefs: { calendarVersionId: id(88) } }, document = await prepareSchemaDraft(read, parseSchemaDraftSave(input));
  assert.equal(document.base.time.weeks, 17.8); assert.ok(document.base.teachings[0].weeklyMin > 0);
  assert.ok(document.base.time.calendar.days.length > 100); assert.match(await schemaDraftHash(document), /^sha256:[0-9a-f]{64}$/u);
  assert.equal(await schemaDraftHash(document), await schemaDraftHash(JSON.parse(JSON.stringify(document))));
  const approved = parseSchemaDraftSave({ ...input, forslagFingerprint: document.base.fingerprint, forslagKalenderHash: await schemaDraftHash(document.base.time) });
  await prepareSchemaDraft(read, approved);
  const updatedTime = { ...time, version: 2 };
  assert.equal(buildSchemaUnderlag(plan, { ...scope, villkor: input.basisVillkor }, { ...basis, time: updatedTime }).fingerprint, approved.forslagFingerprint);
  await assert.rejects(() => prepareSchemaDraft({ ...read, basis: { ...basis, time: updatedTime } }, approved), e => e.reason === 'schema_preview_outdated');
  const original = schemaDatumOriginal(document.base, { lesson: input.placements[0].lesson, originalDate: '2026-08-18' }); assert.ok(original);
  const datedOverrides = [{ lesson: original.lesson.id, originalDate: original.originalDate, date: '2026-08-19', startMin: 600, room: null, durationMin: original.length }];
  const changed = await prepareSchemaDraft(read, parseSchemaDraftSave({ ...input, datedOverrides }));
  assert.deepEqual(changed.datedOverrides, datedOverrides); assert.deepEqual(changed.placements, document.placements);
  assert.ok(state.validations.some(v => v.problem.id === 'datum-2026-08-18')); assert.ok(state.validations.some(v => v.problem.id === 'datum-2026-08-19'));
  await assert.rejects(() => prepareSchemaDraft({ ...read, datedBasis: { ...datedBasis, complete: false } }, parseSchemaDraftSave({ ...input, datedOverrides })), e => e.reason === 'schema_datum_participants_unavailable');
});
test('beräknade pass, viloyta, lås, källkopplingar och regelavvikelser bevaras', async () => {
  reset(); const input = calculated(); assert.ok(input.placements.length > 1); input.placements = input.placements.slice(0, 1); input.locks = [...input.placements]; state.violation = true;
  const saved = await call('spara', input); assert.equal(saved.response.status, 200, JSON.stringify({ body: saved.body, placements: input.placements, validations: state.validations.length }));
  const proof = await verifySchemaDraftSaveReply(saved.body, parseSchemaDraftSave(input)), d = proof.draft;
  assert.equal(d.base.lessons.filter(l => l.day === null).length, d.base.lessons.length - 1); assert.deepEqual(d.locks, input.locks); assert.equal(d.control.total, 1);
  assert.equal(d.source.lessonSources.length, d.base.lessons.length); assert.ok(d.source.lessonSources.every(s => s.ref === 'undervisning:source-1' && s.term === 'ht'));
  assert.deepEqual(d.source.lessonSources.map(s => s.ordinal), d.source.lessonSources.map((_, i) => i + 1));
  assert.equal(state.validations.length, 1); const sent = JSON.stringify(state.validations[0]);
  assert.ok(!sent.includes(id(30)) && !sent.includes(id(20)) && !sent.includes('source-1') && !sent.includes('Provlärare'));
  const reopened = await call('las', scope); assert.equal(reopened.response.status, 200); assert.equal((await verifySchemaDraftReadReply(reopened.body, scope)).draft.contentHash, d.contentHash);
});
test('ändrad grund sparar nya arbetsvillkor och den oförändrade gamla placeringsgrunden separat', async () => {
  reset(); const input = calculated({ workingVillkor: { ...defaultSchemaVillkor(), maxLessonMin: 40 } });
  const saved = await call('spara', input);
  assert.equal(saved.response.status, 200, JSON.stringify({ body: saved.body, placements: input.placements, validations: state.validations.length }));
  assert.equal(saved.body.draft.requiresRecalculation, true); assert.equal(saved.body.draft.basisVillkor.maxLessonMin, 80); assert.equal(saved.body.draft.workingVillkor.maxLessonMin, 40);
  assert.equal(saved.body.draft.base.grundFingerprint, input.grundFingerprint); assert.deepEqual(saved.body.draft.placements, input.placements);
});
test('samma kommando återspelar bundet kvitto och status; ändrad begäran får konflikt', async () => {
  reset(); const input = parseSchemaDraftSave(emptySave()), first = await call('spara', input), replay = await call('spara', input);
  assert.equal(replay.response.status, 200); assert.equal((await verifySchemaDraftSaveReply(replay.body, input)).receipt.replayed, true);
  assert.equal(replay.body.receipt.contentHash, first.body.receipt.contentHash); assert.equal(state.commandCalls, 1);
  const found = await call('status', statusInput()); assert.equal(parseSchemaDraftStatusReply(found.body, statusInput()).found, true);
  const unknown = await call('status', statusInput(id(90))); assert.equal(parseSchemaDraftStatusReply(unknown.body, statusInput(id(90))).found, false);
  const changed = await call('spara', { ...input, name: 'Annat namn' }); assert.equal(changed.response.status, 409); assert.equal(changed.body.details.reason, 'schema_draft_command_conflict');
});
test('källbyte, indraget mandat och auditfel mellan läsning och sparande ger ingen revision', async () => {
  for (const change of [{ changeSourceDuringValidation: true }, { revokeDuringValidation: true }, { auditFails: true, auditAction: 'schema_draft_saved' }]) {
    reset(); const input = calculated(); Object.assign(state, change); const result = await call('spara', input);
    assert.equal(result.response.status, change.changeSourceDuringValidation ? 409 : change.revokeDuringValidation ? 403 : 500);
    assert.equal(state.draft, null); assert.equal(state.commands.size, 0); assert.equal(state.validations.length, 1);
    if (!change.auditFails) assert.equal(state.commandCalls, 0);
  }
  reset(); const input = calculated(); state.auditFails = true; state.auditAction = 'tjanst_plan_read';
  const failed = await call('spara', input); assert.equal(failed.response.status, 500); assert.equal(failed.body.code, 'audit_unavailable'); assert.equal(state.validations.length, 0);
});
test('ett nytt val ersätter det sparade schemat först efter kontroll även när den gamla salen saknas', async () => {
  reset();
  state.schoolRooms = schoolRooms(1);
  const original = await roomPreview();
  const first = await call('spara', original);
  assert.equal(first.response.status, 200, JSON.stringify(first.body));
  state.schoolRooms = schoolRooms(2);
  const revision = { draftId: first.body.draft.id, expectedRevision: first.body.draft.revision };
  const { forslagFingerprint: _fingerprint, forslagKalenderHash: _calendar, ...legacy } = original;
  const badOld = await call('spara', { ...legacy, ...revision, commandId: id(66) });
  assert.equal(badOld.response.status, 400);
  const oldPreview = await call('spara', { ...original, ...revision, commandId: id(67) });
  assert.equal(oldPreview.response.status, 409);
  assert.equal(oldPreview.body.details.reason, 'schema_preview_outdated');
  assert.equal((await call('las', scope)).body.draft.contentHash, first.body.draft.contentHash);
  const next = await roomPreview({ ...revision, commandId: id(68) }, true);
  assert.equal(next.grundFingerprint, original.grundFingerprint);
  const saved = await call('spara', next);
  assert.equal(saved.response.status, 200, JSON.stringify(saved.body));
  const verified = await verifySchemaDraftSaveReply(saved.body, parseSchemaDraftSave(next));
  assert.deepEqual(verified.draft.placements, next.placements);
  assert.deepEqual(verified.draft.locks, next.locks);
  assert.equal(verified.draft.control.fingerprint, next.forslagFingerprint);
  assert.equal(verified.draft.revision, first.body.draft.revision + 1);
  assert.equal((await call('spara', next)).body.receipt.replayed, true);
  const oldRevision = await call('spara', { ...next, commandId: id(69) });
  assert.equal(oldRevision.body.details.reason, 'schema_draft_conflict');
  assert.equal((await call('las', scope)).body.draft.revision, verified.draft.revision);
});
test('ändrat salregister under kontrollen lämnar den förra revisionen även när motorns fingeravtryck är samma', async () => {
  reset();
  state.schoolRooms = schoolRooms(1);
  const first = await call('spara', emptySave());
  assert.equal(first.response.status, 200);
  const next = await roomPreview({ draftId: first.body.draft.id, expectedRevision: first.body.draft.revision, commandId: id(68) });
  state.changeRoomsDuringValidation = true;
  const result = await call('spara', next);
  assert.equal(result.response.status, 409);
  assert.equal(result.body.details.reason, 'schema_preview_outdated');
  assert.equal(state.commandCalls, 1);
  assert.equal(state.validations.length, 1);
  assert.equal((await roomPreview()).forslagFingerprint, next.forslagFingerprint);
  assert.equal((await call('las', scope)).body.draft.contentHash, first.body.draft.contentHash);
});
test('okänt pass, sal eller gammal grund ger ett kontrollerat fel före skrivning', async () => {
  for (const changed of [x => ({ ...x, grundFingerprint: 'a'.repeat(28) }), x => ({ ...x, placements: [{ ...x.placements[0], lesson: 'pass-99999' }] }),
    x => ({ ...x, placements: [{ ...x.placements[0], room: 'sal-99' }] })]) {
    reset(); const input = changed(calculated()), result = await call('spara', input);
    assert.equal(result.response.status, input.grundFingerprint === 'a'.repeat(28) ? 409 : 400); assert.equal(state.commandCalls, 0); assert.equal(state.validations.length, 0);
  }
});
test('fel aktör, dokumenthash eller statuskvitto lämnar inget utkast', async () => {
  reset(); await call('spara', emptySave()); state.wrongActor = true;
  let result = await call('las', scope); assert.equal(result.response.status, 500); assert.equal(result.body.code, 'audit_unavailable');
  state.wrongActor = false; state.wrongHash = true; result = await call('las', scope); assert.equal(result.response.status, 500);
  state.wrongHash = false; state.wrongReceipt = true; result = await call('status', statusInput()); assert.equal(result.response.status, 500);
  result = await call('spara', emptySave()); assert.equal(result.response.status, 500);
});
test('inaktuell källa märks vid återöppning utan att sparad revision eller placering ändras', async () => {
  reset(); const saved = await call('spara', calculated()); state.planRevision++;
  const read = await call('las', scope); assert.equal(read.response.status, 200); assert.equal(read.body.draft.stale, true);
  assert.equal(read.body.draft.revision, saved.body.draft.revision); assert.equal(read.body.draft.contentHash, saved.body.draft.contentHash); assert.equal(state.validations.length, 1);
});
test('oanvänd personal minimeras så rektorns vanliga utkast kan öppnas av administratören', async () => {
  reset(); state.extraPersonal = true;
  const basis = { members: { pupils: [{ id: id(30), classIds: [id(10)] }], memberships: [] }, time: defaultSchemaTime(), personer: [{ ref: id(20), name: 'Provlärare' }, { ref: id(21), name: 'Extra personal' }] };
  const input = calculated(); input.grundFingerprint = buildSchemaUnderlag(plan, { ...scope, villkor: input.basisVillkor }, basis).grundFingerprint;
  const saved = await call('spara', input); assert.equal(saved.response.status, 200); assert.ok(!JSON.stringify(saved.body).includes('Extra personal'));
  state.role = 'administrator';
  for (const name of ['las', 'spara']) { const result = await call(name, name === 'las' ? scope : input); assert.equal(result.response.status, 200); assert.ok(!JSON.stringify(result.body).includes('Extra personal')); }
});
test('faktiskt använda extra personalreferenser utvidgar inte administratörens läsmandat', async () => {
  reset(); state.extraPersonal = true;
  const basisVillkor = { ...defaultSchemaVillkor(), egna: [{ slag: 'larare', ref: id(21), typ: 'dag', maxMin: 480 }] };
  const basis = { members: { pupils: [{ id: id(30), classIds: [id(10)] }], memberships: [] }, time: defaultSchemaTime(), personer: [{ ref: id(20), name: 'Provlärare' }, { ref: id(21), name: 'Extra personal' }] };
  const input = calculated({ basisVillkor, workingVillkor: basisVillkor }); input.grundFingerprint = buildSchemaUnderlag(plan, { ...scope, villkor: basisVillkor }, basis).grundFingerprint;
  assert.equal((await call('spara', input)).response.status, 200); state.role = 'administrator';
  for (const name of ['las', 'spara']) { const result = await call(name, name === 'las' ? scope : input); assert.equal(result.response.status, 403); assert.ok(!JSON.stringify(result.body).includes('Extra personal')); }
});

test('versionshistorik kräver aktuell skola, mandat, revision och loggning och returnerar endast projektionen', async () => {
  reset();
  const first = await savedWithCalendar();
  const input = { ...scope, draftId: first.id, expectedRevision: 1, compareRevision: 0 };
  const response = await call('historik', input);
  assert.equal(response.response.status, 200);
  assert.ok(response.body.rows.length > 0);
  assert.ok(response.body.rows.every(r => r.kind === 'new'));
  assert.doesNotMatch(JSON.stringify(response.body), /sourceHash|actor|lessonSources|pupilId|workingVillkor/);
  assert.equal((await call('historik', { ...input, unitId: id(2) })).response.status, 403);
  assert.equal((await call('historik', { ...input, expectedRevision: 2 })).response.status, 409);
  assert.equal((await call('historik', { ...input, compareRevision: 1 })).response.status, 400);
  const next = await call('spara', calculated({ draftId: first.id, expectedRevision: 1, commandId: id(9) }));
  assert.equal(next.response.status, 200);
  const previous = await call('historik', { ...input, expectedRevision: 2, compareRevision: 1 });
  assert.equal(previous.response.status, 200);
  assert.equal(previous.body.versions.length, 2);
  assert.ok(previous.body.rows.every(r => r.kind === 'same'));
  state.wrongActor = true;
  assert.equal((await call('historik', { ...input, expectedRevision: 2 })).body.code, 'audit_unavailable');
  state.wrongActor = false; state.liveDeny = true;
  assert.equal((await call('historik', input)).response.status, 403);
  state.liveDeny = false; state.auditFails = true; state.auditAction = 'schema_draft_read';
  assert.equal((await call('historik', { ...input, expectedRevision: 2 })).body.code, 'audit_unavailable');
});
