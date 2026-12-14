/** Jämförelse av sparade pass. Varken elevlistor eller hela gamla utkast lämnar servern. */
import type { SchemaPeriod, SchemaTerm } from './schema-contract.ts';
import type { SchemaDraft, SchemaDraftScope } from './schema-draft-contract.ts';
import { schemaDateradAktivitetsvecka } from './schema-daterad-aktivitet.ts';
import { addSchemaDays, schemaMonday } from './schema-vecka.ts';
import { schemaDatumNyckel, type SchemaDatumAndring } from './schema-datum.ts';
import type { SchemaPublicationPass } from './schema-publication-contract.ts';

export type HistoryRequest = SchemaDraftScope & { draftId: string; expectedRevision: number; compareRevision: number };
export type HistoryVersion = { revision: number; savedAt: string; publishedAt: string | null };
type Reference = { terms: SchemaTerm[]; period: SchemaPeriod; publicationId: string | null };
export type HistorySource = Reference & { draft: SchemaDraft };
export type PriorPasses = { passes: SchemaPublicationPass[]; published: { period: SchemaPeriod; revision: number; publicationId: string } };
export type HistorySlot = SchemaPublicationPass & {
  room: string | null; roomName: string | null; term: SchemaTerm; duration: number;
  title: string; classes: string[]; teachers: string[]; locked: boolean; editable: boolean;
};
export type HistoryRow = { before: HistorySlot | null; after: HistorySlot | null; kind: 'new' | 'removed' | 'moved' | 'room' | 'other' | 'same' };
export type HistoryReport = HistoryRequest & {
  versions: HistoryVersion[]; references: (Reference & { revision: number })[];
  rows: HistoryRow[]; unavailable: boolean; activities: boolean; stale: boolean; conditionsChanged: boolean;
};

function occurrences(draft: SchemaDraft, terms: SchemaTerm[]) {
  const base = draft.base, days = base?.time.calendar?.days;
  if (!base || !days?.length) return [];
  const sources = new Map(draft.source.lessonSources.map(s => [s.lesson, s]));
  const locks = new Set(draft.locks.map(p => p.lesson));
  const activities = draft.datedActivities ?? [];
  const fixed = new Set(activities.flatMap(a => a.moves.map(schemaDatumNyckel)));
  const list: { key: string; slot: HistorySlot }[] = [];
  // Samma projektion som i datumvyn. Den tar högst 28 dagar i taget.
  for (let from = days[0].date; from <= days.at(-1)!.date; from = addSchemaDays(from, 28)) {
    const view = { mode: 'intervall' as const, from, to: addSchemaDays(from, 27), monday: '' };
    for (const o of schemaDateradAktivitetsvecka(base, view, draft.datedOverrides, activities)) {
      const l = o.lesson, source = sources.get(l.id);
      if (!source || !o.term || !terms.includes(o.term) || l.startMin === null) continue;
      const slot: HistorySlot = { lessonId: l.id, on: o.date, originalOn: o.originalDate, term: o.term, startMin: l.startMin,
        duration: o.length, title: l.title, room: l.roomId, roomName: base.rooms.find(r => r.id === l.roomId)?.name ?? null,
        locked: locks.has(l.id), editable: !l.egenAktivitet && !locks.has(l.id) && !fixed.has(o.key),
        classes: l.classIds.map(id => base.classes.find(c => c.id === id)?.name ?? 'Okänd klass').sort(),
        teachers: l.teacherIds.map(id => base.teachers.find(t => t.id === id)?.name ?? 'Okänd lärare').sort() };
      // Löpnumret pass-N gäller bara inom en körning. Vid ändrad veckodag används
      // ursprungsveckan för jämförelsen. Återläggning kräver även samma originaldatum.
      list.push({ key: JSON.stringify([source.ref, source.ordinal, schemaMonday(o.originalDate)]), slot });
    }
  }
  return list;
}

function difference(before: HistorySlot, after: HistorySlot): HistoryRow['kind'] {
  if (before.on !== after.on || before.startMin !== after.startMin || before.duration !== after.duration) return 'moved';
  if (before.title !== after.title || before.locked !== after.locked || JSON.stringify(before.teachers) !== JSON.stringify(after.teachers)
    || JSON.stringify(before.classes) !== JSON.stringify(after.classes)) return 'other';
  return before.room !== after.room || before.roomName !== after.roomName ? 'room' : 'same';
}

export function compareSchedule(current: SchemaDraft, terms: SchemaTerm[], refs: HistorySource[]) {
  const all = [current, ...refs.map(ref => ref.draft)];
  const unavailable = all.some(d => d.base && !d.base.time.calendar?.days.length);
  const activities = all.some(d => d.datedActivities?.length || d.datedActivityDefinitions?.length);
  const conditionsChanged = refs.some(r => JSON.stringify(r.draft.workingVillkor) !== JSON.stringify(current.workingVillkor));
  const rows: HistoryRow[] = [];
  if (unavailable) return { rows, unavailable, activities, conditionsChanged };
  const old = refs.flatMap(r => occurrences(r.draft, r.terms)), fresh = occurrences(current, terms);
  const count = (items: typeof old) => {
    const map = new Map<string, number>();
    for (const { key } of items) map.set(key, (map.get(key) ?? 0) + 1);
    return map;
  };
  const left = count(old), right = count(fresh);
  const pairs = new Map(old.filter(o => left.get(o.key) === 1 && right.get(o.key) === 1).map(o => [o.key, o.slot]));
  for (const { key, slot: before } of old) if (!pairs.has(key)) rows.push({ before, after: null, kind: 'removed' });
  for (const { key, slot: after } of fresh) {
    const before = pairs.get(key) ?? null;
    rows.push({ before, after, kind: before ? difference(before, after) : 'new' });
  }
  const first = (r: HistoryRow) => !r.after || r.before && r.before.on < r.after.on ? r.before! : r.after;
  rows.sort((a, b) => first(a).on.localeCompare(first(b).on) || first(a).startMin - first(b).startMin);
  return { rows, unavailable, activities, conditionsChanged };
}

/** Pröva bara den valda seriens tider. Behåll utkastets sal, lärare, längd och övriga ändringar. */
export function previousTimes(report: HistoryReport, selection: PriorPasses, overrides: SchemaDatumAndring[]) {
  const { published, passes } = selection;
  const ref = report.references.find(r => r.publicationId === published.publicationId && r.revision === published.revision && r.period === published.period);
  if (!ref || report.stale || report.unavailable || !passes.length) return { error: 'Underlaget har ändrats. Hämta utkastet och kontrollera elevens pass på nytt.' };
  const candidates = new Map(report.rows.flatMap(row => {
    const { before } = row;
    return before && ref.terms.includes(before.term) ? [[before.lessonId + '@' + before.originalOn, row] as const] : [];
  }));
  const next = new Map(overrides.map(o => [schemaDatumNyckel(o), o]));
  const changes: { from: HistorySlot; to: SchemaDatumAndring }[] = [];
  for (const pass of passes) {
    const row = candidates.get(pass.lessonId + '@' + pass.originalOn);
    const before = row?.before, after = row?.after;
    if (!before || before.on !== pass.on || before.startMin !== pass.startMin || !after || before.originalOn !== after.originalOn
      || before.duration !== after.duration || JSON.stringify(before.classes) !== JSON.stringify(after.classes)) {
      return { error: 'Samma tillfälle saknas i utkastet eller har ändrad omfattning. Kontrollera tjänstefördelningen, läsårstider och aktiviteter först.' };
    }
    if (before.on === after.on && before.startMin === after.startMin) continue;
    if (!after.editable || report.activities) return { error: 'Passet är låst eller schemat har en daterad aktivitet. Granska lås och aktiviteter innan du ändrar tiden.' };
    const to = { lesson: after.lessonId, originalDate: after.originalOn, date: before.on, startMin: before.startMin, room: after.room, durationMin: after.duration };
    next.set(schemaDatumNyckel(to), to);
    changes.push({ from: after, to });
  }
  if (!changes.length) return { error: 'Tiderna är redan desamma i utkastet. Kontrollera elevens grupp och studieväg för de berörda datumen.' };
  return { overrides: [...next.values()], changes };
}
