import test from 'node:test';
import assert from 'node:assert/strict';
import { adaptPlacements } from './schema-anpassning.ts';

const room = { count: 1, allowed: ['A', 'B'] };
const problem = { lessons: ['fast', 'flyttbar', 'ostörd'].map(id => ({ id, duration_min: 60, rooms: room })),
  time: { days: [{ start_min: 480, end_min: 960 }] }, rooms: [{ id: 'A' }, { id: 'B' }] };
const placements = problem.lessons.map(({ id }, index) => ({ lesson: id, room: 'A', startMin: index === 2 ? 720 : 480, day: 0 }));
const common = { problem, placements, fixed: new Set(['fast']), positions: async () => assert.fail('Ingen tidssökning behövs') };

test('en sal räcker, låset och de fungerande tiderna ligger kvar även vid dubbla kontrollrader', async () => {
  const validate = async rows => rows[0].room !== rows[1].room ? [] :
    [{ code: 'room_clash', lessons: ['fast', 'flyttbar'] }, { code: 'room_clash', lessons: ['flyttbar', 'fast'] }];
  const result = await adaptPlacements({ ...common, validate, budget: { left: 8 } });
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.placements, [placements[0], { ...placements[1], room: 'B' }, placements[2]]);
  assert.equal(placements[1].room, 'A');
});

test('prövar bara berört pass och avvisar en ny krock även om antalet fel sjunker', async () => {
  const positions = async (_problem, _rows, lesson) => {
    assert.equal(lesson, 'flyttbar');
    return { lesson, positions: [780, 530, 560].map(startMin => ({ startMin, day: 0, room: 'A', state: 'fri', costDelta: 0 })) };
  };
  const validate = async rows => rows[1].startMin === 480 ? ['student_clash', 'teacher_clash'].map(code => ({ code, lessons: ['fast', 'flyttbar'] }))
    : rows[1].startMin === 530 ? [{ code: 'outside_allowed', lessons: ['flyttbar'] }] : [];
  const result = await adaptPlacements({ ...common, validate, positions, budget: { left: 8 } });
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.placements, [placements[0], { ...placements[1], startMin: 560 }, placements[2]]);
});

test('olöst krock på ett enda datum får varken bli en annan dag eller leda till flytt av bundet pass', async () => {
  const validate = async () => [{ code: 'student_clash', lessons: ['fast', 'flyttbar'] }];
  const positions = async (_problem, _rows, lesson) => {
    assert.equal(lesson, 'flyttbar');
    return { lesson, positions: [{ startMin: 480, day: 1, room: 'A', state: 'fri', costDelta: 0 }] };
  };
  const result = await adaptPlacements({ ...common, validate, positions, budget: { left: 4 }, dated: true });
  assert.equal(result.issues.length, 1);
  assert.deepEqual(result.changes, []);
  assert.deepEqual(result.placements, placements);
});

test('andra passets sal kan ändras även om det första bara har en godkänd sal', async () => {
  const first = { ...problem.lessons[0], rooms: { count: 1, allowed: ['A'] } };
  const validate = async rows => rows[0].room === rows[1].room ? [{ code: 'room_clash', lessons: ['fast', 'flyttbar'] }] : [];
  const result = await adaptPlacements({ ...common, fixed: new Set(), problem: { ...problem, lessons: [first, ...problem.lessons.slice(1)] },
    validate, budget: { left: 8 } });
  assert.deepEqual(result.placements, [placements[0], { ...placements[1], room: 'B' }, placements[2]]);
});

test('en ny sal och ny tid löser två fel på samma pass utan att den utgångna salen når tidssökningen', async () => {
  const rows = placements.map(p => p.lesson === 'flyttbar' ? { ...p, room: 'utgången' } : p);
  const validate = async at => [
    ...(at[1].room === 'utgången' ? [{ code: 'room_unfit', lessons: ['flyttbar'] }] : []),
    ...(at[1].startMin === 480 ? [{ code: 'teacher_clash', lessons: ['fast', 'flyttbar'] }] : []),
  ];
  const positions = async (_problem, basis, lesson) => {
    assert.deepEqual(basis, [placements[0], placements[2]]);
    return { lesson, positions: [{ startMin: 560, day: 0, room: 'B', state: 'fri', costDelta: 0 }] };
  };
  const result = await adaptPlacements({ ...common, placements: rows, positions, validate, budget: { left: 8 } });
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.placements, [placements[0], { ...placements[1], room: 'B', startMin: 560 }, placements[2]]);
});
