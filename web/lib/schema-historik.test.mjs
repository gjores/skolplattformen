import test from 'node:test';
import assert from 'node:assert/strict';
import { compareSchedule, previousTimes } from './schema-historik.ts';
import { parseSchemaHistoryRequest } from './schema-draft-contract.ts';

const id = '22000111-0000-4000-8000-000000000001';
const scope = { contractVersion: 1, unitId: id, schoolYear: 2026, period: 'lasar', draftId: id, expectedRevision: 3, compareRevision: 0 };
const day = (date, term) => ({ date, term, schoolDay: true, classes: {} });
const days = [day('2026-12-14', 'ht'), day('2026-12-15', 'ht'), day('2027-01-11', 'vt'), day('2027-01-18', 'vt')];
function draft(lesson = 'pass-1', roomId = 'sal-1', ref = 'undervisning:1') {
  return { base: { period: 'lasar', time: { calendar: { days } }, trims: [], classes: [{ id: 'k', name: 'BF26' }], teachers: [],
    rooms: [{ id: 'sal-1', name: 'Sal 1' }, { id: 'sal-2', name: 'Sal 2' }],
    lessons: [{ id: lesson, title: 'Svenska', day: 0, startMin: 540, durationMin: 60, term: null, classIds: ['k'], teacherIds: [], roomId }] },
    locks: [], source: { lessonSources: [{ lesson, ref, ordinal: 1, term: null }] }, datedOverrides: [] };
}
const publication = { period: 'lasar', publicationId: id, revision: 1, terms: ['ht', 'vt'] };
const compare = (current, old = draft()) => ({ ...compareSchedule(current, ['ht','vt'], [{ ...publication, draft: old }]),
  references: [publication], stale: false });
const moved = { lesson: 'pass-1', originalDate: '2027-01-11', date: '2026-12-15', startMin: 600, durationMin: 60, room: 'sal-2' };

test('historik gäller egen tidigare revision eller aktuell publicering', () => {
  assert.deepEqual(parseSchemaHistoryRequest(scope), scope);
  for (const extra of [{ compareRevision: 3 }, { compareRevision: -1 }, { compareRevision: '1' }, { schoolYear: 0 }, { pupilId: id }])
    assert.throws(() => parseSchemaHistoryRequest({ ...scope, ...extra }));
});
test('löpnummer får ändras, samma passnummer får inte para olika undervisningar', () => {
  assert.deepEqual(compare(draft('pass-9')).rows.map(r => r.kind), ['same', 'same', 'same']);
  const rows = compare(draft('pass-1', null, 'undervisning:2')).rows;
  assert.equal(rows.filter(r => r.kind === 'removed').length, 3);
  assert.equal(rows.filter(r => r.kind === 'new').length, 3);
});
test('olika publiceringar per termin, ny sal på våren och kortat pass', () => {
  const prior = draft('pass-3','sal-2');
  const current = draft();
  current.base.trims = [{ lesson: 'pass-1', term: 'vt', occasions: [{ date: '2027-01-18', minutes: 5 }] }];
  const report = compareSchedule(current, ['ht','vt'], [{ terms: ['ht'], draft: draft() }, { terms: ['vt'], draft: prior }]);
  assert.deepEqual(report.rows.map(r => r.kind), ['same', 'room', 'moved']);
  assert.equal(report.rows[1].before.roomName, 'Sal 2');
  assert.equal(report.rows[2].after.duration, 55);
  assert.equal(compareSchedule(draft(), ['vt'], []).rows.filter(r => r.kind === 'new').length, 2);
  current.base.time.calendar = null;
  assert.equal(compare(current).unavailable, true);
});
test('tidigare tid över terminsgräns behåller aktuell sal och övriga ändringar, skyddar lås och ny publicering', () => {
  const current = draft();
  current.datedOverrides = [moved, { ...moved, originalDate: '2027-01-18', date: '2027-01-18', startMin: 650 }];
  const report = compare(current);
  const selection = { passes: report.rows.filter(r => r.before?.on === moved.originalDate).map(r => r.before), published: publication };
  const proposal = previousTimes(report, selection, current.datedOverrides);
  assert.equal(proposal.changes.length, 1);
  assert.deepEqual(proposal.overrides, [{ ...moved, date: moved.originalDate, startMin: 540 }, current.datedOverrides[1]]);
  assert.equal(current.datedOverrides[0].date, '2026-12-15');
  assert.match(previousTimes({ ...report, references: [] }, selection, []).error, /ändrats/);
  current.locks = [{ lesson: 'pass-1' }];
  assert.match(previousTimes(compare(current), selection, []).error, /låst/);
  assert.match(previousTimes(compare(draft('pass-1', null, 'undervisning:annan')), selection, []).error, /tjänstefördelningen/);
});
