// Syntetiskt underlag för 05.3-SVENSKA-SVA-FORSLAG. Kör från roten med
// node work/schema/prova-svenska-sva.mjs efter cargo build --release i schemamotor/.
// Läser inga elevregister. Avstämningen mot studieplansutkasten är ett separat facit.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSchemaUnderlag, defaultSchemaTime, schemaForslag } from '../../web/lib/schema-underlag.ts';
import { defaultSchemaVillkor, parseSchemaForslag, parseSchemaSolution } from '../../web/lib/schema-contract.ts';
import { schemaForbered } from '../../web/lib/schema-forbered.ts';
import { kontrolleraSvenskaSerier } from '../../web/lib/schema-svenska-serier.ts';
import { parseTjanstRow, parseTjanstTeachingGroup } from '../../web/lib/tjanst-contract.ts';
import catalog from '../../web/lib/programplan-catalog.generated.json' with { type: 'json' };
import { parseStudyPlanBasis, prepareStudyPlanDraft } from '../../web/lib/server/study-plan-basis.ts';

const id = n => '11000000-0000-4000-8000-' + String(n).padStart(12, '0');
const start = '2026-08-17';
async function draft(subject) {
  const basis = parseStudyPlanBasis({
    path: { regime: 'national_gy25', programCode: 'SA25', orientationCode: 'SABEP', apprenticeship: null, specialVariantCode: null },
    source: { offeringId: id(90), placementStartsOn: start, placementEndsOn: null, catalogId: catalog.catalogId, programVersion: 4, choices: [],
      swedishSubject: { revision: 1, subject, effectiveOn: start, assessment: subject === 'SVEA' ? 'confirmed' : null } },
    programPlan: { id: id(91), revision: 1, version: 1, specializationRefs: [] },
    programTerms: { cohortStartYear: 2026, distribution: [
      { rowKey: 'alternative:foundation:SVEN:1:SVEN1000X+SVEA:1:SVEA1000X', points: [50, 50, 0, 0, 0, 0] },
    ] },
    token: 'sha256:' + 'a'.repeat(64), startedOn: start, offeringRevision: 0, choices: [], calendar: [],
  });
  const plan = await prepareStudyPlanDraft(basis, null, { dates: [], requireSharedSwedish: true });

  const levels = plan.levels.filter(l => ['SVEN1000X', 'SVEA1000X'].includes(l.itemCode));
  assert.equal(levels.length, 1);
  assert.equal(levels[0].subjectCode, subject);
  const [attempt] = levels[0].attempts;
  assert.deepEqual(attempt.plannedStart, { kind: 'term', schoolYear: 2026, term: 'HT' });
  assert.deepEqual(attempt.plannedEnd, { kind: 'term', schoolYear: 2026, term: 'VT' });
  return levels[0].itemCode;
}

const scope = { unitId: id(50), schoolYear: 2026 };
const link = { timplanId: id(92), timplanVersion: 1, seriesId: id(93), seriesName: 'SA', column: 'ar1', schoolform: 'gymnasium', linkRevision: 1 };
const classes = ['A', 'B'].map((name, i) => ({ name, classId: id(i + 1), needs: [], link, aplMinutes: null }));
const pupils = Array.from({ length: 48 }, (_, i) => ({ id: id(i + 100), classIds: [id(i < 24 ? 1 : 2)] }));
const teachers = [10, 11, 12].map(i => ({ personId: id(i), displayName: 'Lärare ' + i, draft: false, shareHere: 100 }));
const salar = [22, 22, 12].map((platser, i) => ({ id: 'sal-' + (i + 1), name: 'Sal ' + (i + 1), typ: 'Allmän sal', platser, utrustning: [] }));
const time = defaultSchemaTime();
time.terms.ht.span = { start, end: '2026-12-18' };
time.terms.vt.span = { start: '2027-01-11', end: '2027-06-11' };
const engine = fileURLToPath(new URL('../../schemamotor/target/release/schemamotor', import.meta.url));

function solve(problem) {
  const directory = mkdtempSync(join(tmpdir(), 'svenska-sva-'));
  const input = join(directory, 'underlag.json'), output = join(directory, 'resultat.json');
  try {
    writeFileSync(input, JSON.stringify(problem));
    execFileSync(engine, ['solve', input, '--out', output, '--threads', '1', '--iters', '1200']);
    const check = execFileSync(engine, ['validate', input, output], { encoding: 'utf8' });
    assert.match(check, /^0 regelbrott/u);
    return parseSchemaSolution(JSON.parse(readFileSync(output, 'utf8')), problem);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function organization({ parallel, sameTeacher, move, forecasts, reservedSeats } = {}) {
  const groups = ['Svenska A', 'Svenska B', 'SvA AB'].map((label, i) => {
    const groupId = id(60 + i), subjectCode = i === 2 ? 'SVEA' : 'SVEN';
    return parseTjanstTeachingGroup({
      sourceKind: 'study_group', sourceKey: 'study_group:' + groupId + ':2026', rowKey: 'group:' + groupId,
      label, name: label, groupId, subjectCode, levelCode: subjectCode + '1000X', groupRevision: 1,
      classIds: i === 2 || (move && i === 1) ? [id(1), id(2)] : [id(i + 1)], sourceRefs: [], stale: false, language: null,
      needHt: 2160, needVt: 2160, needBasis: 'terms', blockId: null, optionId: null,
      svenska: { forecast: forecasts?.[i] ?? null, ...(reservedSeats && { reservedSeats: reservedSeats[i] }), ...(parallel && { simultaneousSetId: id(80) }) },
    }, scope);
  });
  const rows = groups.map(({ sourceKind, sourceKey, rowKey, groupId, classIds, sourceRefs, groupRevision, needHt, needVt, needBasis }, i) =>
    parseTjanstRow({ sourceKind, sourceKey, rowKey, groupId, classIds, sourceRefs, groupRevision, needHt, needVt, needBasis,
      id: id(20 + i), lineageId: id(30 + i), classId: null, personId: teachers[sameTeacher && i === 1 ? 0 : i].personId,
      teacherHt: needHt, teacherVt: needVt, stale: false, jointGroupId: null, comment: '' }));
  const plan = { ...scope, contractVersion: 1, schoolName: 'Provskolan', revision: 1, teachers, classes, rows, groups,
    version: { id: id(51), versionNo: 1, status: 'draft', contentHash: 'x', basedOnVersionId: null, publishedByName: null, publishedAt: null },
    versions: [], specials: [], joints: [], actions: [], blockers: [], sharing: [] };
  const villkor = { ...defaultSchemaVillkor(), salar: salar.map(s => s.name), salregister: { nasta: 4, arv: [], salar } };
  return { plan, request: { ...scope, period: 'lasar', villkor } };
}

function beforeStudyPlans() {
  const forecasts = [20, 20, 8];
  const { plan, request } = organization({ parallel: true, forecasts });
  const build = (members, locks) => buildSchemaUnderlag(plan, { ...request, locks }, { time, members });
  const spring = build({ pupils: [], memberships: [] });
  assert.equal(spring.members.pupils, 0);
  assert.deepEqual(spring.members.svenskaPrognoser.map(p => [p.forecast, p.known]), forecasts.map(n => [n, 0]));
  assert.equal(spring.problem.links.length, 2);
  assert.equal(spring.svenskaSerier[0].status, 'aktivt');
  assert.deepEqual(spring.block, []);
  assert.ok(!JSON.stringify(spring.problem).includes(id(80)));
  const { placements } = solve(spring.problem);
  assert.equal(placements.length, 6);
  assert.ok(placements.every(p => p.room));
  for (const { lessons } of spring.problem.links) {
    const starter = placements.filter(p => lessons.includes(p.lesson));
    assert.equal(starter.length, 3);
    assert.equal(new Set(starter.map(p => [p.day, p.startMin].join('/'))).size, 1);
    assert.equal(new Set(starter.map(p => p.room)).size, 3);
  }
  // Syntetiska, separat bekräftade val. Ingen studieplan finns i de här fallen.
  const roster = (a, b) => pupils.map(({ id: pupilId }, i) => {
    const classIndex = i < 24 ? 0 : 1;
    const sva = i % 24 >= 24 - [a, b][classIndex];
    return { pupilId, startsOn: start, endsOn: time.terms.vt.span.end, groupId: plan.groups[sva ? 2 : classIndex].groupId };
  });
  const known = roster(4, 5);
  const identity = u => u.labels.lessons.map(l => [l.id, u.labels.activities.find(a => a.id === l.activity).ref,
    l.term, l.durationMin, l.teacherIds]);
  const stages = [[], known.filter((_, i) => ![42, 46, 47].includes(i)), known];
  for (const memberships of stages) {
    const members = { pupils, memberships };
    const next = build(members);
    assert.deepEqual(identity(next), identity(spring));
    assert.equal(next.problem.links.length, 2);
    const locked = build(members, { grundFingerprint: next.grundFingerprint, placements });
    assert.deepEqual(solve(locked.problem).placements, placements);
    console.log('Före studieplaner', { deltagare: memberships.length, oförändradePass: placements.length });
  }
  // Lika många i SvA, men alla nio från A. B behöver nu 24 platser.
  const unevenMembers = { pupils, memberships: roster(9, 0) };
  const uneven = build(unevenMembers);
  const affected = uneven.labels.lessons.filter(l => l.title === 'Svenska B');
  assert.equal(affected.length, 2);
  assert.ok(affected.every(l => l.sal.elever === 24 && l.roomIds.length === 0));
  console.log('Nio SvA-elever från A', { utanLämpligSal: affected.length, platserSomBehövs: 24 });
  // Pröva alternativet att redan på våren ge båda svenskgrupperna varsin helklassal.
  const { plan: reservedPlan, request: large } = organization({ parallel: true, forecasts, reservedSeats: [24, 24, 12] });
  for (const room of large.villkor.salregister.salar.slice(0, 2)) room.platser = 24;
  const empty = buildSchemaUnderlag(reservedPlan, large, { time, members: { pupils: [], memberships: [] } });
  assert.equal(empty.members.pupils, 0);
  assert.deepEqual(empty.members.svenskaPrognoser.map(p => [p.forecast, p.reservedSeats, p.known]), [[20, 24, 0], [20, 24, 0], [8, 12, 0]]);
  assert.deepEqual(empty.problem.lessons.map(l => l.rooms.min_capacity), [24, 24, 24, 24, 12, 12]);
  const reserved = solve(empty.problem);
  for (const memberships of [...stages, unevenMembers.memberships]) {
    const members = { pupils, memberships };
    const updated = buildSchemaUnderlag(reservedPlan, large, { time, members });
    assert.deepEqual(identity(updated), identity(empty));
    assert.equal(updated.svenskaSerier[0].status, 'aktivt');
    assert.equal(updated.problem.links.length, 2);
    const locks = { grundFingerprint: updated.grundFingerprint, placements: reserved.placements };
    const unchanged = solve(buildSchemaUnderlag(reservedPlan, { ...large, locks }, { time, members }).problem);
    assert.equal(unchanged.placements.length, 6);
    assert.deepEqual(unchanged.placements, reserved.placements);
    console.log('Reserverat 24/24/12', { deltagare: updated.members.svenskaPrognoser.map(p => p.known).join('/'), oförändradePass: unchanged.placements.length });
  }
}

function run(name, { missing, swap, autumnOnly, parallel, sameTeacher, move, overlap } = {}) {
  const { plan, request } = organization({ parallel, sameTeacher, move });
  const { groups } = plan, { villkor } = request;
  const memberships = expected.map(({ pupilId, itemCode }, i) => ({ pupilId, startsOn: start, endsOn: time.terms.vt.span.end,
    groupId: groups[itemCode === 'SVEA1000X' ? 2 : i < 24 ? 0 : 1].groupId }));
  if (missing) memberships.splice(23, 1);
  if (autumnOnly) memberships[23].endsOn = time.terms.ht.span.end;
  if (swap) [memberships[0].groupId, memberships[23].groupId] = [memberships[23].groupId, memberships[0].groupId];
  if (move) {
    memberships.push({ ...memberships[0], groupId: groups[1].groupId, startsOn: time.terms.vt.span.start });
    memberships[0].endsOn = overlap ? time.terms.vt.span.start : '2026-12-31';
  }
  const basis = buildSchemaUnderlag(plan, request, { time, members: { pupils, memberships } });
  // Årsunderlaget slår fortfarande ihop gruppmedlemskap över terminsgränsen.
  if (parallel && (sameTeacher || move)) {
    assert.equal(basis.svenskaSerier[0].status, 'hinder');
    assert.throws(() => kontrolleraSvenskaSerier(basis.svenskaSerier), /kan inte läggas samtidigt/u);
    assert.equal(basis.problem.links, undefined);
    console.log(name, { stoppFöreBeräkning: basis.svenskaSerier[0].text });
    return;
  }
  kontrolleraSvenskaSerier(basis.svenskaSerier);
  assert.equal(basis.problem.links?.length ?? 0, parallel ? 2 : 0);
  const result = schemaForslag(plan, request, basis, solve(basis.problem));
  const kalla = parseSchemaForslag(JSON.parse(JSON.stringify(result)), request);
  const first = schemaForbered({ kalla, villkor, las: 0 }).find(p => p.id === 'underlag');
  // Facit för två stickprov. Bara nivå 1, ett försök per elev och samma ämnesversion i hela exemplet.
  const dates = [start, time.terms.vt.span.start];
  const errors = expected.filter(e => dates.some(on => {
    const active = memberships.filter(m => m.pupilId === e.pupilId && m.startsOn <= on && on <= m.endsOn);
    return active.length !== 1 || groups.find(g => g.groupId === active[0].groupId)?.levelCode !== e.itemCode;
  }));
  assert.equal(errors.length, swap ? 2 : missing || autumnOnly || overlap ? 1 : 0);
  assert.equal(kalla.metrics.placed, 6);
  const counts = dates.map(on => groups.map(g => memberships.filter(m =>
    m.groupId === g.groupId && m.startsOn <= on && on <= m.endsOn).length).join('/'));
  console.log(name, { ht: counts[0], vt: counts[1], avvikelserIFacit: errors.length, besked: first.kontroll,
    placerade: kalla.metrics.placed, gemensammaStarter: basis.problem.links?.length ?? 0, seriebesked: basis.svenskaSerier?.[0]?.text ?? '–' });
}

beforeStudyPlans();
const expected = [];
for (const [i, pupil] of pupils.entries()) {
  const subject = i < 20 || (i >= 24 && i < 43) ? 'SVEN' : 'SVEA';
  expected.push({ pupilId: pupil.id, itemCode: await draft(subject) });
}
run('Rätt fördelning');
run('En utan grupp', { missing: true });
run('Två omkastade inom A', { swap: true });
run('Medlemskap saknas på våren', { autumnOnly: true });
run('Tre lärare', { parallel: true });
run('Delad lärare med fria tider', { sameTeacher: true });
run('Delad lärare för svenska', { parallel: true, sameTeacher: true });
run('Byte av svenskgrupp mellan terminer', { parallel: true, move: true });
run('Kontrollfall med en dags överlapp i underlaget', { parallel: true, move: true, overlap: true });
