import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { parseSwedishPlacementPreview, parseSwedishPlacementReceipt, parseSwedishPlacementRequest } from './study-group-swedish-placement.ts';

const id = n => '05300000-0000-4000-8000-' + String(n).padStart(12, '0');
const unitId = id(1), classId = id(2), pupilId = id(3), commandId = id(4), groupId = id(5);
const previewToken = 'sha256:' + 'b'.repeat(64);
const request = { unitId, schoolYear: 2026, classIds: [classId], on: '2026-08-16', level: 1, action: 'preview' };
const save = { ...request, action: 'save', pupilIds: [pupilId], previewToken, commandId };
const row = { pupilId, classId, subject: 'SVEA', source: 'choice', groupId, startsOn: '2026-09-11', endsOn: '2027-06-11', status: 'suggested' };
const preview = { previewToken, rows: [row] };
const receipt = { commandId, pupilIds: [pupilId], replayed: false };

test('Urvalet accepterar bara klasser, läsår, nivå och datum. Källor och grupp bestäms på servern.', () => {
  for (const input of [request, save]) assert.deepEqual(parseSwedishPlacementRequest(input), input);
  for (const bad of [{ ...request, on: '2027-02-29' }, { ...request, on: '2027-07-01' }, { ...request, level: 4 },
    { ...request, classIds: [classId, classId] }, { ...request, classIds: [] }, { ...request, commandId },
    { ...save, groupId }, { ...save, subject: 'SVEN' }, { ...save, startsOn: request.on }, { ...save, previewToken: 'stale' },
    { ...save, pupilIds: [pupilId, pupilId] }, { ...save, pupilIds: [] }]) {
    assert.throws(() => parseSwedishPlacementRequest(bad), { code: 'invalid_study_group' });
  }
});
test('En elev ska bara visas en gång och giltiga förslag har ämne, källa, grupp och period.', () => {
  assert.deepEqual(parseSwedishPlacementPreview(preview), preview);
  for (const rows of [[row, row], [{ ...row, groupId: null }], [{ ...row, status: 'choice_missing' }],
    [{ ...row, source: null }], [{ ...row, startsOn: '2027-08-01' }], [{ ...row, subject: null }]]) {
    assert.throws(() => parseSwedishPlacementPreview({ previewToken, rows }));
  }
  assert.deepEqual(parseSwedishPlacementReceipt(receipt), receipt);
  assert.throws(() => parseSwedishPlacementReceipt({ ...receipt, replayed: 1 }));
});

// Riktig skyddad POST-hanterare. En lokal syntetisk session och SQL-ersättning avgränsar provet.
const identityId = id(6), assignmentId = id(7), membershipId = id(8), sessionId = id(9), customerId = id(10);
const issuer = 'http://host.docker.internal:8180/realms/skolplattform-test', clientId = 'skolplattform-worker';
const origin = 'http://localhost';
const bindings = globalThis.__swedishPlacementTest = {
  env: { APP_MODE: 'protected', DATABASE_URL: 'postgres://synthetic@127.0.0.1:56322/postgres',
    SUPABASE_URL: 'http://127.0.0.1:56321', OIDC_ISSUER: issuer, OIDC_CLIENT_ID: clientId, MFA_MAX_AGE_SECONDS: '28800' },
};
registerHooks({
  load(url, ctx, next) {
    const replacements = {
      [new URL('./server/db.ts', import.meta.url).href]: `
        export class Deny extends Error {
          constructor(code,status,details){super(code);this.code=code;this.status=status;this.details=details;}
        }
        export const withLoginPhase=(_corr,fn)=>fn(globalThis.__swedishPlacementTest.tx);
        export const withSessionContext=(ctx,fn)=>globalThis.__swedishPlacementTest.context(ctx,fn);`,
      [new URL('./server/session.ts', import.meta.url).href]: 'export const readSession=()=>globalThis.__swedishPlacementTest.session;',
      [new URL('./server/env.ts', import.meta.url).href]: 'export const serverEnv=()=>globalThis.__swedishPlacementTest.env;',
    };
    return replacements[url] ? { format: 'module', source: replacements[url], shortCircuit: true } : next(url, ctx);
  },
});
const { POST } = await import('../app/api/undervisningsgrupper/svenska/route.ts');
async function post(input, answer, { role = 'rektor', scopeKind = 'school', mfa = true, actor = { identityId, assignmentId }, failAudit = false } = {}) {
  const calls = [], events = [];
  const future = new Date(Date.now() + 60_000);
  bindings.session = { session: { id: sessionId, identityId, assignmentId, membershipId, customerId, revokedAt: null, epoch: 1,
    expiresAt: future, absoluteExpiresAt: future } };
  bindings.context = (hint, fn) => fn(bindings.tx, {
    sessionId, identityId, assignmentId, membershipId, customerId, organizerId: id(11), unitId,
    scopeKind, accessFunction: role, identity: { issuer, subject: 'synthetic' },
    correlationId: hint.correlationId, epoch: 1, membershipStatus: 'active', assignmentValid: true,
    mfa: { issuer, clientId, audience: [clientId], profileId: 'local-keycloak-admin', profileVersion: 1, acr: mfa ? '2' : '1',
      amr: mfa ? ['pwd', 'otp'] : ['pwd'], authTime: new Date(Date.now() - 1000), checkedAt: new Date() },
  });
  bindings.tx = async (strings, ...values) => {
    const sql = strings.join('?');
    if (sql.includes('select i.auth_user_id')) return [{ function: role }];
    if (sql.includes('insert into public.security_events')) {
      if (failAudit && values[11] === 'ok') throw new Error('simulated failure');
      events.push(values);
      return [];
    }
    assert.match(sql, /public\.study_group_swedish_placement\(/u);
    calls.push(values[0]);
    if (answer instanceof Error) throw answer;
    return [{ result: { actor, contractVersion: 'study_group_sql_v1', result: answer } }];
  };
  bindings.tx.json = v => v;
  const response = await POST(new Request(origin + '/api/undervisningsgrupper/svenska', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  }));
  return { calls, events, status: response.status, body: await response.json() };
}

test('Behörig rektor och administratör får granska och spara. Elev-id följer inte med i händelsens detaljer.', async () => {
  for (const [input, answer, role] of [[request, preview, 'rektor'], [save, receipt, 'administrator']]) {
    const result = await post(input, answer, { role });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, answer);
    assert.deepEqual(result.calls, [input]);
    assert.ok(result.events.some(e => e[11] === 'ok'));
    assert.equal(JSON.stringify(result.events).includes(pupilId), false);
  }
});
test('Maskerade fel, giltigt skolmandat, MFA, audit och kvitto krävs.', async () => {
  for (const options of [{ role: 'larare' }, { mfa: false }, { scopeKind: 'group' }]) {
    const result = await post(request, preview, options);
    assert.equal(result.calls.length, 0);
    assert.equal(result.status, 403);
  }
  assert.equal((await post({ ...save, groupId }, receipt)).status, 400);
  const conflict = await post(save, Object.assign(new Error('secret'), { code: '40001' }));
  assert.equal(conflict.status, 409);
  assert.equal(JSON.stringify(conflict.body).includes('secret'), false);
  for (const failed of [await post(save, receipt, { failAudit: true }), await post(save, { ...receipt, pupilIds: [id(80)] }),
    await post(request, { ...preview, rows: [{ ...row, classId: id(81) }] }), await post(request, preview, { actor: { identityId, assignmentId: id(82) } })]) {
    assert.equal(failed.status, 500);
    assert.equal(failed.body.code, 'audit_unavailable');
    assert.equal(JSON.stringify(failed.body).includes(pupilId), false);
  }
});
