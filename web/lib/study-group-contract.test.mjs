import assert from 'node:assert/strict';
import test from 'node:test';
import { parseStudyGroupCommand, parseStudyGroupReply } from './study-group-contract.ts';
import { parseTjanstTeachingGroup } from './tjanst-contract.ts';

const id = n => `57000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const scope = { unitId: id(1), schoolYear: 2027 };
const classId = id(2), groupId = id(3), simultaneousSetId = id(4);
const sv = { groupId, expectedRevision: 0, name: 'Svenska', subjectCode: 'SVEN', classIds: [classId], forecast: 20 };
const sva = { ...sv, groupId: id(5), name: 'SvA', subjectCode: 'SVEA', forecast: 8 };
const simultaneous = [{ ...sv, reservedSeats: 24, simultaneousSetId }, { ...sva, reservedSeats: 12, simultaneousSetId }];
const command = groups => ({
  ...scope, contractVersion: 'study_group_v1', commandId: id(6), action: 'organize_swedish',
  payload: { sources: [{ classId, sourceKey: `class_timplan:${classId}:2027:alternative:foundation:SVEN:1:SVEN1000X+SVEA:1:SVEA1000X` }], groups },
});
const invalid = { code: 'invalid_study_group' };

test('salreserv och samtidighet är valfria och går att läsa i både nya och äldre tjänsteversioner', () => {
  const need = {
    groupId, blockId: null, optionId: null, name: sv.name, label: sv.name, language: null,
    subjectCode: sv.subjectCode, levelCode: 'SVEN1000X', groupRevision: 1, classIds: sv.classIds, sourceRefs: [],
    sourceKind: 'study_group', sourceKey: `study_group:${groupId}:2027`, rowKey: `group:${groupId}`,
    needHt: 3000, needVt: 3000, needBasis: 'terms', stale: false,
  };
  for (const svenska of [{ forecast: null }, { forecast: 20 }, { forecast: null, reservedSeats: 1 },
    { forecast: 20, reservedSeats: 8 }, { forecast: 20, simultaneousSetId }, { forecast: 20, reservedSeats: 999, simultaneousSetId }]) {
    const snapshot = { ...need, svenska };
    assert.deepEqual(parseTjanstTeachingGroup(snapshot, scope), snapshot);
  }
  for (const groups of [[sv], [{ ...sv, reservedSeats: 12 }], simultaneous]) {
    assert.deepEqual(parseStudyGroupCommand(command(groups)), command(groups));
  }
});

test('felaktiga salplatser, okända fält och ensamma grupper i en ny samtidig serie avvisas', () => {
  for (const input of [{ reservedSeats: null }, { reservedSeats: 0 }, { reservedSeats: 1000 }, { reservedSeats: 2.5 },
    { reservedSeats: '20' }, { simultaneousSetId: null }, { simultaneousSetId: 'ej uuid' }, { simultaneousSetId }, { pupils: [] }]) {
    assert.throws(() => parseStudyGroupCommand(command([{ ...sv, ...input }, sva])), invalid);
  }
});

test('svaret ska bevara salreserv, serie och gemensam nivå på oförändrade gruppidentiteter', () => {
  const request = command(simultaneous);
  const groups = simultaneous.map(plan => ({
    ...scope, id: plan.groupId, name: plan.name, startsOn: '2027-07-01', endsOn: '2028-06-30', minutesHt: 3000, minutesVt: 3000,
    course: { subjectCode: plan.subjectCode, itemCode: plan.subjectCode + '1000X', subjectVersion: 1, points: 100, languageCode: null },
    parallelSetId: plan.groupId, classIds: plan.classIds, origin: { kind: 'classes' }, revision: 1, active: true,
    svenska: { forecast: plan.forecast, reservedSeats: plan.reservedSeats, simultaneousSetId },
  }));
  const reply = {
    receipt: { action: request.action, commandId: request.commandId, replayed: false },
    read: { ...scope, contractVersion: request.contractVersion, groups, memberships: [], pupils: [], classes: [{ id: classId, name: 'A' }] },
  };
  assert.deepEqual(parseStudyGroupReply(reply, request), reply);
  for (const change of [g => delete g.svenska.reservedSeats, g => g.svenska.simultaneousSetId = id(7), g => g.course.itemCode = 'SVEN2000X']) {
    const altered = structuredClone(reply);
    change(altered.read.groups[0]);
    assert.throws(() => parseStudyGroupReply(altered, request), invalid);
  }
  const retry = structuredClone(reply);
  retry.receipt.replayed = true;
  retry.read.groups[0].revision += 1;
  retry.read.groups[0].svenska.reservedSeats = 26;
  assert.deepEqual(parseStudyGroupReply(retry, request), retry);
  assert.throws(() => parseStudyGroupReply(retry, { ...request, commandId: id(8) }), invalid);
  retry.read.groups[0].svenska.reservedSeats = -1;
  assert.throws(() => parseStudyGroupReply(retry, request), invalid);
});
