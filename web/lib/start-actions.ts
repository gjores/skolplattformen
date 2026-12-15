import { valplanCheck, type ValplanCheckItem } from './valplan-model.ts';
import type { ValplanRead } from './valplan-contract.ts';
import type { TjanstYearPlanRead } from './tjanst-contract.ts';
import type { LasarReadReply } from './lasar-contract.ts';
import { cohortText, intakeTarget, type IntakeSummary, type IntakeTarget } from './school-actions.ts';

export type StartAction = { id: string; title: string; text: string; button: string; waiting?: boolean } & (
  { kind: 'intake'; target: IntakeTarget }
  | { kind: 'calendar' }
  | { kind: 'allocation'; code: string }
  | { kind: 'choice'; planId: string; issue: { code: ValplanCheckItem['code']; courseId?: string; classId?: string } }
);

export function intakeTasks(summary: IntakeSummary): StartAction[] {
  const tasks: StartAction[] = [];
  for (const cohort of summary.cohorts) {
    const classes = cohort.classes.filter(c => !c.endsOn || c.endsOn >= summary.on);
    const empty = classes.filter(c => !c.count && !c.next && c.timetable);
    const missing = classes.filter(c => !c.timetable);
    if (cohort.unplaced || empty.length) {
      const first = empty[0] ?? classes[0], target = { ...intakeTarget(cohort, summary.on, first), unplaced: !!classes.length && cohort.possible > 0 };
      const waiting = !classes.length || !cohort.possible && !!cohort.unplaced;
      tasks.push({ id: 'roster-' + cohort.id, title: empty.length ? `${empty.map(c => c.name).join(', ')} · Inga synliga elever` : `${cohort.name} · Klassplacering`,
        text: cohortText(cohort, summary.on) + (!classes.length ? ' Skolan behöver först ordna en klass för kullen.' : ''),
        button: target.unplaced && !waiting ? 'Fördela elever i kullen' : 'Granska kullen', kind: 'intake', target, waiting });
    }
    for (const c of missing) tasks.push({ id: 'timetable-' + c.id, kind: 'intake', title: `${c.name} saknar timplan`,
      text: `${cohort.name} · Du kan fortsätta med klassplacering och studieplansutkast.`, button: `Kontrollera timplan för ${c.name}`,
      target: { ...intakeTarget(cohort, summary.on, c), unplaced: false } });
  }
  return tasks;
}

export function choiceTasks(read: ValplanRead): StartAction[] {
  const tasks: StartAction[] = [];
  for (const { valplan } of read.valplans) {
    const open = valplanCheck(valplan, read.rows, read.classCourses).items.filter(i => i.state === 'open' && i.code !== 'points_waiting');
    const item = open.find(i => i.code === 'time_missing') ?? open.find(i => i.code === 'class_without_courses' || i.code === 'points_unreachable') ?? open[0];
    if (!item) continue;
    const course = valplan.courses.find(c => item.courseIds.includes(c.id));
    const klass = read.rows.flatMap(row => row.classes).find(c => item.classIds.includes(c.id));
    const text = item.code === 'time_missing' && course ? `${course.name} saknar tid.`
      : item.code === 'class_without_courses' ? 'Klassen har inga kurser att välja bland.'
      : item.code === 'points_unreachable' ? 'Klassen kan inte nå rätt poäng med de här kurserna.'
      : item.code === 'no_courses' ? 'Blocket saknar kurser.' : item.code === 'no_classes' ? 'Blocket saknar klasser.' : 'Kontrollera vilka klasser och timplansrader som hör till blocket.';
    tasks.push({ id: 'choice-' + valplan.id, kind: 'choice', planId: valplan.id, title: [valplan.name, klass?.name].filter(Boolean).join(' · '), text,
      button: item.code === 'time_missing' && course ? `Ange tid för ${course.name}` : 'Granska blocket',
      issue: { code: item.code, courseId: course?.id, classId: klass?.id } });
  }
  return tasks;
}

export function allocationTasks(read: TjanstYearPlanRead): StartAction[] {
  if (!read.capabilities.canEdit || read.version?.status !== 'draft') return [];
  return [...new Map(read.blockers.map(b => [b.code, b])).values()].map(b => ({ id: 'allocation-' + b.code, kind: 'allocation', code: b.code,
    title: `Tjänstefördelning version ${read.version?.versionNo} · Stoppar publicering`, text: b.message, button: 'Visa publiceringshindret' }));
}

export function calendarTasks(read: LasarReadReply): StartAction[] {
  if (read.calendar) return [];
  const frame = read.target.kind === 'frame', waiting = !frame && read.mode === 'ram' && !read.frame?.latest;
  if (!waiting && !read.capabilities.canCreate.length) return [];
  return [{ id: 'calendar', kind: 'calendar', waiting, title: frame ? 'Läsårsram saknas' : waiting ? 'Väntar på huvudmannens läsårsram' : 'Läsårskalender saknas',
    text: waiting ? 'Skolan kan skapa kalendern när huvudmannen har gett ut ramen.' : 'Granska förutsättningarna innan du skapar ett utkast.',
    button: frame ? 'Öppna huvudmannens ram' : 'Öppna läsåret' }];
}
