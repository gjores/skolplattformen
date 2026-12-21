import type { NationellProvbokning } from '../nationella-prov.ts';
import { adaptPlacements, type PlacementIssue } from '../schema-anpassning.ts';
import { SCHEMA_LIMITS, schemaTerms, villkorNyckel, type SchemaCheck, type SchemaForslag, type SchemaPlacement } from '../schema-contract.ts';
import { schemaDateradeAktivitetsbortfall, schemaDateradeAktivitetsflyttar } from '../schema-daterad-aktivitet.ts';
import { schemaDatumTermTillaten, SchemaDatumError, schemaDatumOriginal } from '../schema-datum.ts';
import { schemaDatumUnderlag, type SchemaDatumDagUnderlag } from '../schema-datum-underlag.ts';
import { SchemaDraftError, type SchemaDraft, type SchemaDraftLessonSource, type SchemaDraftSave, type SchemaRepairReview } from '../schema-draft-contract.ts';
import { SCHEMA_NYTT_PROV_PROBLEMTEXT } from '../schema-nytt-prov.ts';
import { passKrock, schemaProvBerakning } from '../schema-provberakning.ts';
import { schemaProvdagProjektion } from '../schema-provdag-projektion.ts';
import { buildSchemaUnderlag, schemaForslag, type SchemaUnderlag } from '../schema-underlag.ts';
import { schemaWeekday } from '../schema-vecka.ts';
import { Deny } from './db.ts';
import { kontrolleraAktivitetensProv } from './schema-daterad-aktivitet.ts';
import type { readDraftBasis } from './schema-draft.ts';
import * as motor from './schemamotor.ts';

type ReadBasis = Awaited<ReturnType<typeof readDraftBasis>>;
type Blocker = SchemaRepairReview['blockers'][number];
type CalendarIssue = { date: string; lessons: string[]; reason: string; occurrences: string[]; bookings?: string[] };
type CheckCache = Map<string, SchemaCheck['violations']>;
const clock = (minutes: number) => [Math.floor(minutes / 60), minutes % 60].map(n => String(n).padStart(2, '0')).join(':');
const weekday = ['Måndag', 'Tisdag', 'Onsdag', 'Torsdag', 'Fredag', 'Lördag', 'Söndag'];
const reasonText: Record<string, string> = {
  student_clash: 'Eleverna har två pass samtidigt.', teacher_clash: 'Läraren har två pass samtidigt.',
  student_no_lunch: 'Eleverna får ingen sammanhängande lunch.', teacher_no_lunch: 'Läraren får ingen sammanhängande lunch.',
  teacher_day_too_long: 'Lärarens skoldag blir för lång.', student_day_too_long: 'Elevernas skoldag blir för lång.',
  room_clash: 'Salen är dubbelbokad.', room_unavailable: 'Salen är spärrad under passet.',
  room_unfit: 'Den tidigare salen uppfyller inte längre salbehovet.', room_missing: 'Passet behöver en sal som passar deltagarna.',
  outside_allowed: 'Passet ligger utanför den tillåtna tiden.', group_unavailable: 'Gruppen är upptagen under passet.',
  teacher_unavailable: 'Läraren är inte tillgänglig under passet.', missing: 'Passet saknar placering i det sparade schemat.',
  outside_day: 'Passet och dess marginaler ryms inte inom skoldagen.', off_grid: 'Starttiden följer inte skolans intervall för lektionsstart.',
  activity_responsible_unavailable: 'Den ansvariga är inte tillgänglig för aktiviteten.', lock_broken: 'Placeringen stämmer inte med passets lås.',
  room_count: 'Antalet salar stämmer inte med salbehovet.', overlap_forbidden: 'Villkoren tillåter inte att passen överlappar.',
  activity_time: 'Tiden för undervisningen stämmer inte med timplanen.', same_day: 'Undervisningen har flera pass samma dag.',
  not_simultaneous: 'Passen ska ligga samtidigt.', exam: 'Lektionen krockar med ett bokat prov.',
};
const reason = (code: string) => reasonText[code] ?? 'Placeringen strider mot ett schemavillkor.';
function passTitle(base: SchemaForslag, id: string) {
  const l = base.lessons.find(l => l.id === id);
  return l ? [l.title, base.classes.filter(c => l.classIds.includes(c.id)).map(c => c.name).join(', '), l.term?.toUpperCase()]
    .filter(Boolean).join(' · ').slice(0, 480).trim() : 'Pass';
}
function where(base: SchemaForslag, p: SchemaPlacement, length: number, date?: string) {
  const room = base.rooms.find(r => r.id === p.room)?.name;
  return [date ?? weekday[p.day], clock(p.startMin) + '–' + clock(p.startMin + length), room ?? 'Utan sal'].join(' · ');
}

/** Samma källnyckel vid lagring och vid matchning. Ett passnummer kan byta betydelse. */
export function lessonSources(underlag: SchemaUnderlag): SchemaDraftLessonSource[] {
  const ordinals = new Map<string, number>();
  return underlag.labels.lessons.map(lesson => {
    const ref = lesson.egenAktivitet ? 'aktivitet:' + lesson.egenAktivitet.id : underlag.labels.activities.find(a => a.id === lesson.activity)?.ref;
    if (!ref) throw new SchemaDraftError();
    const term = lesson.term ?? (underlag.terms.length === 1 ? underlag.terms[0] : null);
    const key = JSON.stringify([ref, term]), ordinal = (ordinals.get(key) ?? 0) + 1;
    ordinals.set(key, ordinal);
    return { lesson: lesson.id, ref, term, ordinal };
  });
}

/** Dagar med exakt samma deltagarproblem och placeringar behöver bara ett motoranrop under en granskning. */
async function dayViolations(day: SchemaDatumDagUnderlag, cache: CheckCache) {
  if (!day.problem.lessons.length) return [];
  const { id: _id, ...problem } = day.problem;
  const key = JSON.stringify([problem, day.placements]);
  const prior = cache.get(key);
  if (prior) return prior;
  const result = await motor.validateSchema(day.problem, day.placements);
  cache.set(key, result.violations);
  return result.violations;
}

export async function inspectCalendar(read: ReadBasis, underlag: SchemaUnderlag, base: SchemaForslag,
  save: Pick<SchemaDraftSave, 'datedOverrides' | 'datedActivities' | 'locks'>, bookings: NationellProvbokning[], cache: CheckCache = new Map()) {
  const dates = base.time.calendar?.days.filter(d => d.schoolDay && schemaWeekday(d.date) < 5 && schemaDatumTermTillaten(base.period, d.term));
  if (!dates || schemaTerms(base.period).some(term => !dates.some(day => day.term === term))) throw new SchemaDatumError('schema_datum_calendar_missing');
  const activities = save.datedActivities ?? [];
  const datedOverrides = schemaDateradeAktivitetsflyttar(save.datedOverrides, activities);
  const borttagnaTillfallen = schemaDateradeAktivitetsbortfall(activities);
  const dated = schemaDatumUnderlag(read.plan, underlag, base, read.datedBasis, datedOverrides,
    dates.map(day => day.date), false, 'allaAndringar', borttagnaTillfallen);
  const issues: CalendarIssue[] = dated.violations.map(v => ({ date: v.date, lessons: v.lessons, reason: v.message, occurrences: v.occurrences }));
  for (const day of dated.days) {
    for (const violation of await dayViolations(day, cache)) {
      const actual = violation.lessons.map(id => {
        const pass = day.occurrences.get(id);
        if (!pass) throw new SchemaDatumError();
        return pass;
      });
      issues.push({ date: day.date, lessons: actual.map(pass => pass.lesson.id), reason: violation.code === 'off_grid'
        ? 'Passet måste börja med ' + base.startGridMin + ' minuters intervall från skoldagens start.'
        : reason(violation.code),
        occurrences: actual.map(pass => pass.key) });
    }
  }
  if (bookings.length) {
    const fixedBookings: NationellProvbokning[] = [];
    for (const booking of bookings) {
      const details = { date: booking.datum, bookings: [booking.id], occurrences: [], lessons: [] };
      if (booking.salId === null || !booking.vakter.length) issues.push({ ...details, reason: 'Provet behöver både sal och provvakt.' });
      else fixedBookings.push(booking);
      for (const activity of activities) {
        try { kontrolleraAktivitetensProv([activity], [booking], read.plan); }
        catch (error) {
          if (!(error instanceof Deny) || error.details?.reason !== 'schema_daterad_aktivitet_prov') throw error;
          issues.push({ ...details, reason: 'Provet krockar med en daterad aktivitet.',
            lessons: activity.moves.filter(move => move.date === booking.datum).map(move => move.lesson) });
        }
      }
    }
    const examBasis = { plan: read.plan, underlag, forslag: base, datedBasis: read.datedBasis, datedOverrides,
      bokningar: fixedBookings, salar: read.basis.skolsalar?.salar ?? [], borttagnaTillfallen };
    const clash = (pass: { date: string; key: string; lesson: { id: string } }, bookingIds: string[]) => {
      if (!issues.some(i => i.bookings && i.occurrences.includes(pass.key))) issues.push({ date: pass.date, lessons: [pass.lesson.id],
        reason: reason('exam'), occurrences: [pass.key], bookings: bookingIds });
    };
    const exam = await schemaProvBerakning({ ...examBasis, vakter: read.schoolDuties, lastaPass: save.locks.map(p => p.lesson),
      befintligtSchema: true, validate: motor.validateSchema, onKvarvarandeKrock: clash });
    schemaProvdagProjektion(examBasis, fixedBookings.map(booking => booking.datum), clash);
    for (const booking of fixedBookings) {
      const result = exam.bokningar.find(b => b.id === booking.id);
      if (!result || result.problem.length || result.sal?.id !== booking.salId
        || villkorNyckel(result.vakter.map(v => v.ref).sort()) !== villkorNyckel([...booking.vakter].sort())) {
        if (issues.some(i => i.bookings?.includes(booking.id) && i.occurrences.length)) continue;
        issues.push({ date: booking.datum, lessons: [], occurrences: [], bookings: [booking.id],
          reason: result?.problem.length ? result.problem.map(code => SCHEMA_NYTT_PROV_PROBLEMTEXT[code]).join(' ') : 'Sal eller provvakter behöver kontrolleras.' });
      }
    }
    if (exam.bortfall.some(item => item.kvarMin > 0) && !issues.length) throw new SchemaDatumError();
  }
  return { issues, days: dated.days };
}

function blockCalendar(base: SchemaForslag, bookings: NationellProvbokning[], issues: CalendarIssue[], days: SchemaDatumDagUnderlag[]): Blocker[] {
  const unique = new Map<string, Blocker>();
  for (const issue of issues) {
    const day = days.find(d => d.date === issue.date);
    const titles = [...(issue.bookings ?? []).map(id => {
      const b = bookings.find(b => b.id === id);
      return b ? b.namn + ' ' + clock(b.startMin) + '–' + clock(b.slutMin) : 'Prov';
    }), ...issue.lessons.map((id, i) => {
      const occurrence = day && [...day.occurrences.values()].find(o => o.key === issue.occurrences[i]);
      const start = occurrence?.lesson.startMin;
      return passTitle(base, id) + (occurrence && start != null ? ' ' + clock(start) + '–' + clock(start + occurrence.length)
        + (occurrence.changed ? ' (flyttat från ' + occurrence.originalDate + ')' : '') : '');
    })];
    const lessonIds = [...new Set([...issue.lessons, ...(issue.bookings ?? []).map(id => 'prov-' + id)])].slice(0, 10);
    const message = { date: issue.date, lessonIds, title: titles.join(' och ').slice(0, 1000).trim() || 'Schema för dagen', reason: issue.reason,
      action: issue.bookings ? 'Kontrollera provets deltagare, sal och provvakter i provplanen.'
        : 'Kontrollera tider och villkor för passen. Låsta pass och tidigare flyttar ligger kvar.' };
    unique.set(JSON.stringify([issue.date, [...titles].sort(), issue.reason]), message);
  }
  return [...unique.values()].slice(0, SCHEMA_LIMITS.shownViolations);
}

/** Enbart ordinarie lektioner på den berörda dagen får nya undantag.
 * En tidigare flytt är en fast reservation, även när den kom från ett automatiskt provförslag. */
async function adaptDates(read: ReadBasis, underlag: SchemaUnderlag, base: SchemaForslag, save: SchemaDraftSave,
  bookings: NationellProvbokning[], review: SchemaRepairReview, budget: { left: number }, cache: CheckCache) {
  const initial = await inspectCalendar(read, underlag, base, save, bookings, cache);
  const initialOverrideCount = save.datedOverrides.length;
  const locked = new Set(save.locks.map(p => p.lesson));
  const activities = save.datedActivities ?? [];
  const linked = new Set(underlag.problem.links?.filter(l => l.kind === 'simultaneous').flatMap(l => l.lessons));
  for (const date of new Set(initial.issues.filter(i => i.occurrences.length).map(i => i.date))) {
    const day = initial.days.find(d => d.date === date);
    if (!day || !budget.left) break;
    const fixed = new Set([...day.occurrences].filter(([, o]) => o.changed || o.lesson.egenAktivitet || locked.has(o.lesson.id)
      || linked.has(o.lesson.id)).map(([id]) => id));
    const overrides = (placements: SchemaPlacement[]) => placements.flatMap(p => {
      const o = day.occurrences.get(p.lesson)!;
      return o.lesson.startMin === p.startMin && o.lesson.roomId === p.room ? [] : [
        { lesson: o.lesson.id, originalDate: o.originalDate, date, startMin: p.startMin, room: p.room, durationMin: o.length }];
    });
    const exams = bookings.filter(b => b.datum === date);
    // Filtrera bort hela provtiden före rangordning. Annars kan alla närmaste
    // fem starter fortfarande ligga mitt i ett långt prov.
    const groups = new Map<string, Set<string>>();
    if (exams.length) {
      const projection = schemaProvdagProjektion({ plan: read.plan, underlag, forslag: base, datedBasis: read.datedBasis,
        datedOverrides: schemaDateradeAktivitetsflyttar(save.datedOverrides, activities),
        borttagnaTillfallen: schemaDateradeAktivitetsbortfall(activities), bokningar: exams, salar: read.basis.skolsalar?.salar ?? [] }, [date]);
      for (const { provId, refs } of projection.deltagare) groups.set(provId, new Set(refs.flatMap(ref => day.groupIdsByRef.get(ref) ?? [])));
    }
    const rooms = new Map(read.basis.skolsalar?.salar.map(sal => [sal.id, underlag.labels.rooms.find(r =>
      underlag.villkor.salregister?.kalla === 'skola' ? r.id === sal.id : r.name === sal.name)?.id]));
    const examConflict = (p: SchemaPlacement) => {
      const lesson = day.problem.lessons.find(l => l.id === p.lesson)!;
      const gap = day.problem.rules.break_min;
      return exams.find(b => lesson.groups.some(id => groups.get(b.id)?.has(id)) && passKrock(p.startMin, lesson, 'students', b, gap)
        || lesson.teachers.some(id => b.vakter.includes(underlag.teacherRefs[id])) && passKrock(p.startMin, lesson, 'teachers', b, gap)
        || b.salId && rooms.get(b.salId) === p.room && passKrock(p.startMin, lesson, 'rooms', b, 0));
    };
    const validate = async (placements: SchemaPlacement[]) => {
      const issues: PlacementIssue[] = [...await dayViolations({ ...day, placements }, cache)];
      for (const p of placements) if (examConflict(p)) issues.push({ code: 'exam', lessons: [p.lesson] });
      return issues;
    };
    const result = await adaptPlacements({ problem: day.problem, placements: day.placements, fixed, validate,
      positions: motor.positionsSchema, budget, dated: true, allowed: p => !examConflict(p) });
    if (!result.changes.length) continue;
    save.datedOverrides.push(...overrides(result.placements));
    for (const change of result.changes) {
      const o = day.occurrences.get(change.lesson)!;
      const exam = change.issue.code === 'exam' && examConflict(change.before!);
      const other = change.issue.lessons.find(id => id !== change.lesson);
      const counterpart = other && day.occurrences.get(other);
      const detail = exam ? ' Provet ' + exam.namn + ' ligger ' + clock(exam.startMin) + '–' + clock(exam.slutMin) + '.'
        : counterpart ? ' Det andra passet är ' + passTitle(base, counterpart.lesson.id)
          + (counterpart.changed ? ', flyttat från ' + counterpart.originalDate : '') + '.' : '';
      review.changes.push({ lesson: o.lesson.id, title: passTitle(base, o.lesson.id), before: where(base, change.before!, o.length, date),
        after: where(base, change.after, o.length, date), reason: reason(change.issue.code) + detail + ' Bara detta datum ändras.' });
    }
  }
  const final = save.datedOverrides.length > initialOverrideCount ? await inspectCalendar(read, underlag, base, save, bookings, cache) : initial;
  review.blockers = blockCalendar(base, bookings, final.issues, final.days);
}

export function emptyReview(draft: SchemaDraft, bookings: NationellProvbokning[]): SchemaRepairReview {
  return { unchanged: draft.placements.length, locks: draft.locks.length, exams: bookings.length,
    moves: schemaDateradeAktivitetsflyttar(draft.datedOverrides, draft.datedActivities ?? []).length, changes: [], blockers: [], reviewHash: null };
}

/** Bygg en separat kandidat. Motorn får endast söka för identifierade avvikelser. */
export async function adaptSchedule(read: ReadBasis, draft: SchemaDraft, save: SchemaDraftSave, bookings: NationellProvbokning[]) {
  const review = emptyReview(draft, bookings), old = draft.base!;
  const stop = (title: string, reason: string, action: string, lessonIds: string[] = [], date: string | null = null) => {
    review.blockers.push({ date, title, reason, action, lessonIds });
    return review;
  };
  if (!read.basis.time.current || read.basis.time.status !== 'faststalld' || !read.sourceRefs.calendarVersionId || !read.datedBasis.complete)
    return stop('Läsår och deltagare', 'Aktuell kalender eller daterade deltagare saknas.', 'Kontrollera Läsår och skoldagar samt klass- och gruppplaceringar.');
  if (draft.datedActivityDefinitions?.length || draft.intentional.length)
    return stop('Särskilda villkor', 'Schemat har en oplanerad aktivitet eller en medveten krock.', 'Granska aktiviteten eller den markerade krockens villkor innan du tar fram ett nytt förslag.');
  const request = { unitId: save.unitId, schoolYear: save.schoolYear, period: save.period, villkor: draft.workingVillkor };
  const underlag = buildSchemaUnderlag(read.plan, request, read.basis);
  const seriesConflict = underlag.svenskaSerier?.find(serie => serie.status === 'hinder');
  if (seriesConflict) return stop(seriesConflict.namn, seriesConflict.text,
    'Kontrollera gemensam start för Svenska och SvA under Förbered, Lektioner och block.');
  if (underlag.omitted.some(o => o.reason === 'stale') || !underlag.problem.lessons.length)
    return stop('Tjänstefördelning', 'Undervisningsunderlaget är ofullständigt.', 'Kontrollera de berörda undervisningarna i Tjänstefördelning.');
  const mapped = lessonSources(underlag);
  const key = (s: SchemaDraftLessonSource) => JSON.stringify([s.ref, s.term, s.ordinal]);
  const ids = new Map(mapped.map(s => [key(s), s.lesson]));
  const nextId = new Map<string, string>();
  const current = new Map(underlag.labels.lessons.map(l => [l.id, l]));
  const existing = new Map(old.lessons.map(l => [l.id, l]));
  for (const source of draft.source.lessonSources) {
    const id = ids.get(key(source)), previous = existing.get(source.lesson)!;
    if (!id || current.get(id)?.durationMin !== previous.durationMin)
      return stop(passTitle(old, previous.id), 'Undervisningen har tagits bort eller fått en annan passlängd.',
        'Kontrollera passindelningen under Förbered. Granska tidigare flyttar innan du byter veckoschema.', [source.lesson]);
    nextId.set(source.lesson, id);
  }
  const oldId = new Map([...nextId].map(([from, to]) => [to, from]));
  const remap = <T extends { lesson: string }>(p: T) => ({ ...p, lesson: nextId.get(p.lesson)! });
  if (draft.workingVillkor.egna.some(r => r.slag === 'pass' && nextId.get(r.ref) !== r.ref))
    return stop('Villkor för enskilt pass', 'Ett pass har bytt plats i underlaget.', 'Kontrollera passvillkoren under Förbered innan du räknar om.');
  save.locks = draft.locks.map(remap);
  save.datedOverrides = draft.datedOverrides.map(remap);
  save.datedActivities = draft.datedActivities?.map(a => ({ ...a, cancelled: a.cancelled.map(remap), moves: a.moves.map(remap) }));
  save.workingVillkor = underlag.villkor;
  save.basisVillkor = underlag.villkor;
  save.grundFingerprint = underlag.grundFingerprint;
  const before = draft.placements.map(remap), fixed = new Set(save.locks.map(l => l.lesson));
  const moves = schemaDateradeAktivitetsflyttar(save.datedOverrides, save.datedActivities ?? []);
  for (const p of [...moves, ...save.datedActivities?.flatMap(a => a.cancelled) ?? []]) fixed.add(p.lesson);
  for (const l of current.values()) {
    if (l.egenAktivitet) fixed.add(l.id);
    if (l.sal?.hinder) return stop(oldId.has(l.id) ? passTitle(old, oldId.get(l.id)!) : l.title, l.sal.hinder,
      'Kontrollera salbehov och kapacitet under Förbered.', [oldId.get(l.id) ?? ''].filter(Boolean));
  }
  const problem = underlag.problem;
  const rooms = (p: { lesson: string; room: string | null }) => current.get(p.lesson)!.roomIds;
  for (const change of moves) if (change.room !== null && !rooms(change).includes(change.room))
    return stop(passTitle(old, oldId.get(change.lesson)!), 'Den tidigare flyttens sal passar inte längre.',
      'Kontrollera salens kapacitet och undervisningens salbehov.', [oldId.get(change.lesson)!], change.date);
  const validate = async (placements: SchemaPlacement[]) => {
    const at = new Map(placements.map(p => [p.lesson, p]));
    const issues: PlacementIssue[] = [];
    for (const l of current.values()) {
      const p = at.get(l.id);
      if (!p) issues.push({ code: 'missing', lessons: [l.id] });
      else if (p.room ? !l.roomIds.includes(p.room) : l.roomIds.length) issues.push({ code: p.room ? 'room_unfit' : 'room_missing', lessons: [l.id] });
    }
    const clean = placements.map(p => p.room && !rooms(p).includes(p.room) ? { ...p, room: null } : p);
    return [...issues, ...(await motor.validateSchema(problem, clean)).violations];
  };
  const budget = { left: 80 };
  const week = await adaptPlacements({ problem, placements: before, fixed, validate, positions: motor.positionsSchema, budget });
  const result = schemaForslag(read.plan, request, underlag, { status: 'complete', placements: week.placements, unplaced: [],
    diagnoses: [], elapsedMs: 0, metrics: { studentGapMin: 0, teacherGapMin: 0 } }, false);
  for (const { lesson, before: from, after, issue } of week.changes) {
    const length = current.get(lesson)!.durationMin;
    const other = issue.lessons.find(id => id !== lesson);
    const detail = other && issue.code.endsWith('_clash') ? ' Det andra passet är ' + passTitle(result, other) + '.' : '';
    review.changes.push({ lesson, title: passTitle(result, lesson), before: from ? where(old, from, length) : 'Ej placerat',
      after: where(result, after, length), reason: reason(issue.code) + detail });
  }
  review.unchanged = before.filter(p => !review.changes.some(c => c.lesson === p.lesson)).length;
  if (week.issues.length) {
    review.blockers = week.issues.slice(0, SCHEMA_LIMITS.shownViolations).map(issue => ({
      date: null, title: issue.lessons.map(id => passTitle(result, id)).join(' och ').slice(0, 1000).trim() || 'Grundschemat',
      lessonIds: issue.lessons.flatMap(id => oldId.get(id) ?? []).slice(0, 10), reason: reason(issue.code),
      action: issue.lessons.some(id => fixed.has(id)) ? 'Kontrollera det bundna passet och dess villkor. Lås och tidigare flyttar ligger kvar.'
        : 'Ingen lämplig placering hittades i sökningen. Kontrollera tillgängliga tider och salar under Förbered.' }));
    return review;
  }
  save.placements = week.placements;
  const oldMoves = schemaDateradeAktivitetsflyttar(draft.datedOverrides, draft.datedActivities ?? []);
  for (const [i, move] of moves.entries()) {
    const original = schemaDatumOriginal(result, move);
    if (!original || original.term !== schemaDatumOriginal(old, oldMoves[i])?.term || original.length !== move.durationMin
      || old.time.calendar?.days.find(d => d.date === move.date)?.term !== result.time.calendar?.days.find(d => d.date === move.date)?.term)
      return stop(passTitle(result, move.lesson), 'En tidigare flytt har förlorat sin ursprungstid eller bytt termin.',
        'Kontrollera skoldagen och passets längd för ' + move.originalDate + '.', [oldMoves[i].lesson], move.date);
  }
  await adaptDates(read, underlag, result, save, bookings, review, budget, new Map());
  review.unchanged = before.filter(p => !review.changes.some(c => c.lesson === p.lesson)).length;
  for (const b of review.blockers) b.lessonIds = b.lessonIds.flatMap(id => id.startsWith('prov-') ? id : oldId.get(id) ?? []);
  return review;
}
