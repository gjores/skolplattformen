'use client';

import { Fragment, useCallback, useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, Pencil } from 'lucide-react';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api, ApiError } from '@/lib/server-client.ts';
import type { ContinueClassChange } from '@/lib/study-plan-change-review.ts';
import {
  parseStudyPlanCommand, parseStudyPlanCommandReply, parseStudyPlanReadReply, parseStudyPlanStatusReply, STUDY_PLAN_CONTRACT_VERSION,
  type StudyPlanCalendarYear, type StudyPlanCommand, type StudyPlanCurrentReply, type StudyPlanDateEdit, type StudyPlanReadRequest, type StudyPlanReceipt, type StudyPlanScope,
} from '@/lib/study-plan-contract.ts';
import {
  studyAttemptStatus, studyDecisionEffective, studyPlanContentIssues,
  type PlannedStudyDate, type StudyPlanIssue, type StudyPlanLevel, type StudyPlanSnapshot,
} from '@/lib/study-plan-model.ts';
import MfaStepUpNotice from './mfa-step-up';
import PupilStudyPlanImpact from './pupil-study-plan-impact';
import PupilStudyPlanSchedule, { type ScheduleReview } from './pupil-study-plan-schedule';
import PupilSwedishSubject, { type IntakeStudyRow } from './pupil-swedish-subject';
import { StudyPlanBatchDialog, type StudyPlanBatchRow } from './pupil-study-plan-batch';
import {
  parseStudyPlanPeriodEdit, studyPlanPeriodValues, StudyPlanActualForm, StudyPlanDecisionForm, StudyPlanEditor,
  StudyPlanPeriodFields, type StudyPlanPeriodEdit,
} from './pupil-study-plan-fields';

type Props = {
  unitId: string;
  pupilId: string;
  placementId: string;
  placementStartsOn: string;
  placementEndsOn: string | null;
  today: string;
  initialOn: string;
  schoolName: string;
  educationName: string;
  returnTo: string;
  onSessionLost: () => void;
  onOpenClassChange?: ContinueClassChange;
};

type ActionInput = StudyPlanCommand extends infer Command
  ? Command extends StudyPlanCommand ? Pick<Command, 'action' | 'payload'> : never
  : never;
type StudyPlanScheduleItem = NonNullable<StudyPlanCurrentReply['schedule']>[number];
type StudyPlanUncoveredItem = NonNullable<StudyPlanCurrentReply['uncoveredSchedule']>[number];

const progressLabels = {
  unknown: 'Tidigare uppgift okänd', upcoming: 'Kommande', started: 'Påbörjad', completed: 'Avslutad', interrupted: 'Avbruten',
};
const decisionLabels = {
  extended: 'Utökat program', adapted: 'Individuellt anpassat program', reduced: 'Reducerat program',
  eligibility_opt_out: 'Behörighetsbortval', replaced: 'Ersatt nivå',
};
const issueLabels: Record<string, string> = {
  unsupported_path: 'Studieplansflödet gäller nationella Gy25-program.',
  catalog_missing: 'Det saknas en katalogutgåva för elevens studieväg.',
  catalog_unavailable: 'Katalogutgåvan behöver göras tillgänglig.',
  catalog_program_missing: 'Programmet saknas i katalogutgåvan.',
  orientation_not_found: 'Inriktningen behöver kontrolleras i skolans utbildning.',
  orientation_required: 'Inriktning behöver registreras på skolans utbildning.',
  apprenticeship_unknown: 'Ange om eleven går lärlingsutbildning.',
  compulsory_school_subjects_unknown: 'Ange om grundskoleämnen ingår.',
  distance_teaching_incomplete: 'Ange fjärrundervisningens omfattning där den ingår.',
  choice_unresolved: 'Valet behöver kompletteras och bekräftas.',
  choice_scope_incomplete: 'Kontrollera valets poäng och nivåer.',
  levels_incomplete: 'Studienivåerna eller gymnasiearbetet behöver kompletteras.',
  source_choice_needs_review: 'Elevvalet behöver granskas i skolans underlag.',
  additional_level_decision_needed: 'Registrera det befintliga beslutet och spara utkastet igen.',
  examination_source_needs_review: 'Examensformen för elevkullen behöver granskas.',
  swedish_subject_required: 'Elevens svenskämne behöver bekräftas.',
  swedish_assessment_pending: 'Målgruppsbedömningen för svenska som andraspråk återstår.',
};

function plannedDate(value: NonNullable<PlannedStudyDate>) {
  return value.kind === 'day' ? value.date : value.term + ' ' + (value.term === 'HT' ? value.schoolYear : value.schoolYear + 1);
}

function periodLabel(start: PlannedStudyDate, end: PlannedStudyDate) {
  if (!start) return end ? 'Till ' + plannedDate(end) : 'Uppgift saknas';
  if (!end) return 'Från ' + plannedDate(start);
  const from = plannedDate(start), to = plannedDate(end);
  return from === to ? from : from + ' – ' + to;
}

function plannedStartHasPassed(start: PlannedStudyDate, today: string, calendar: readonly StudyPlanCalendarYear[]) {
  if (!start) return true;
  if (start.kind === 'day') return start.date <= today;
  const year = calendar.find(item => item.schoolYear === start.schoolYear);
  const firstDay = start.term === 'HT' ? year?.htStart ?? `${start.schoolYear}-07-01`
    : year?.vtStart ?? `${start.schoolYear + 1}-01-01`;
  return firstDay <= today;
}

const factSources = { school_record: 'Skolans registrering', previous_school: 'Tidigare skola', published_schedule: 'Publicerat schema' } as const;

// Safari needs explicit table semantics when the same native table stacks its rows in a narrow container.
const studyTableRoles = {
  table: { role: 'table' }, group: { role: 'rowgroup' }, row: { role: 'row' },
  column: { role: 'columnheader' }, header: { role: 'rowheader' }, cell: { role: 'cell' },
} as const;

function IssueList({ issues, snapshot, onEdit }: { issues: StudyPlanIssue[]; snapshot: StudyPlanSnapshot | null; onEdit?: (field: string) => void }) {
  if (!issues.length) return null;
  const unique = [...new Map(issues.map(issue => [issue.code + '/' + issue.field, issue])).values()];
  const choices = new Map(snapshot?.content.choices.map(choice => [choice.id, choice.label]));
  return <div className="rounded-lg border border-border bg-muted/40 p-3">
    <output className="font-medium">Uppgifter att komplettera</output>
    <ul className="list-disc space-y-1 pl-5 text-sm">
      {unique.map(issue => <li key={issue.code + '/' + issue.field}>
        {choices.has(issue.field) && <span className="font-medium">{choices.get(issue.field)}. </span>}
        {issueLabels[issue.code] ?? 'Kontrollera uppgiften i studieplanens underlag.'}
      </li>)}
    </ul>
    {onEdit && <Button variant="outline" className="mt-2" onClick={() => onEdit(unique[0].field)}>Komplettera utkastet</Button>}
  </div>;
}

const levelStatusOptions = [
  ['follow_up', 'Med uppföljningsbehov'], ['scheduled_now', 'Med schemapass just nu'], ['unknown', 'Okänt studieförlopp'],
  ['upcoming', 'Kommande studier'], ['started', 'Påbörjade studier'], ['completed', 'Avslutade studier'], ['interrupted', 'Avbrutna studier'],
  ['reduced', 'Reducerade nivåer'], ['eligibility_opt_out', 'Nivåer med behörighetsbortval'], ['replaced', 'Ersatta nivåer'],
] as const;
const levelSortOptions = {
  plan: 'Studieplanens ordning', level: 'Ämnesnivå', plannedStart: 'Planerad start', plannedEnd: 'Planerat slut',
  actualStart: 'Faktisk start', actualEnd: 'Faktiskt slut', status: 'Status',
} as const;
type LevelSort = keyof typeof levelSortOptions;
const levelHeadings: readonly [string, readonly LevelSort[]][] = [
  ['Ämnesnivå', ['level']], ['Planerad period', ['plannedStart', 'plannedEnd']], ['Faktisk start', ['actualStart']],
  ['Faktiskt slut', ['actualEnd']], ['Status', ['status']], ['Detaljer', []],
];
const levelCollator = new Intl.Collator('sv-SE', { numeric: true });
const levelSelectClass = 'w-full min-w-0 [&>select]:min-h-[var(--control-height)] [&>select]:text-base sm:[&>select]:text-sm';

function levelTerm(date: NonNullable<PlannedStudyDate>) {
  if (date.kind === 'term') return date.schoolYear * 2 + (date.term === 'VT' ? 1 : 0);
  const year = Number(date.date.slice(0, 4));
  return year * 2 - (date.date.slice(5, 7) < '07' ? 1 : 0);
}

function levelTermLabel(ordinal: number) {
  const spring = ordinal % 2 === 1;
  return `${spring ? 'VT' : 'HT'} ${Math.floor(ordinal / 2) + (spring ? 1 : 0)}`;
}

function sortablePlannedDate(date: PlannedStudyDate, edge: 'start' | 'end', calendar: readonly StudyPlanCalendarYear[]) {
  if (!date || date.kind === 'day') return date?.date ?? null;
  const year = calendar.find(item => item.schoolYear === date.schoolYear);
  if (date.term === 'HT') return edge === 'start' ? year?.htStart ?? `${date.schoolYear}-07-01` : year?.htEnd ?? `${date.schoolYear}-12-31`;
  return edge === 'start' ? year?.vtStart ?? `${date.schoolYear + 1}-01-01` : year?.vtEnd ?? `${date.schoolYear + 1}-06-30`;
}

function LevelTable({ snapshot, calendar, suggestions, schedule, uncovered, on, today, placementStartsOn, placementEndsOn, canEdit, disabled, onPending, onSave, onActual, onCheck }: {
  onCheck: (review: ScheduleReview) => void;
  snapshot: StudyPlanSnapshot; calendar: readonly StudyPlanCalendarYear[]; suggestions: readonly StudyPlanDateEdit[];
  schedule: readonly StudyPlanScheduleItem[];
  uncovered: readonly StudyPlanUncoveredItem[];
  on: string; today: string; placementStartsOn: string; placementEndsOn?: string | null; canEdit: boolean; disabled: boolean;
  onPending: (pending: boolean) => void;
  onSave: (dates: StudyPlanDateEdit[]) => void;
  onActual: (payload: Extract<StudyPlanCommand, { action: 'record_actual' }>['payload']) => void;
}) {
  const id = useId();
  const [batchTrigger, setBatchTrigger] = useState<HTMLButtonElement | null>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const [revision, setRevision] = useState(snapshot.revision);
  const [search, setSearch] = useState('');
  const [filterStatus, setFilterStatus] = useState('all');
  const [filterTerm, setFilterTerm] = useState('all');
  const [sort, setSort] = useState<LevelSort>('plan');
  const [descending, setDescending] = useState(false);
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [batchRows, setBatchRows] = useState<StudyPlanBatchRow[] | null>(null);
  const [openPeriods, setOpenPeriods] = useState<Set<string>>(() => new Set());
  const [openRow, setOpenRow] = useState<{ key: string; mode: 'details' | 'confirm-start' | 'confirm-end'; fromFollowUp?: true } | null>(null);
  const [periods, setPeriods] = useState<Record<string, StudyPlanPeriodEdit>>({});
  const [formError, setFormError] = useState<string | null>(null);
  if (revision !== snapshot.revision) {
    setRevision(snapshot.revision);
    setSelected(new Set()); setSelectedOnly(false); setBatchRows(null);
    setOpenPeriods(new Set()); setOpenRow(null); setPeriods({}); setFormError(null);
  }
  const { levels, decisions } = snapshot.content;
  const pending = Object.keys(periods).length;
  const suggested = new Map(suggestions.flatMap(suggestion => {
    const key = suggestion.levelId + '-' + suggestion.attemptId;
    return periods[key] ? [] : [[key, suggestion] as const];
  }));
  const scheduleByAttempt = new Map(schedule.map(item => [item.levelId + '-' + item.attemptId, item]));
  const uncoveredAttempts = new Map(uncovered.map(item => [item.levelId + '-' + item.attemptId, item]));
  const rows = levels.flatMap(level => level.attempts.map((attempt, index) => {
    const key = level.id + '-' + attempt.id;
    const label = level.label + (level.attempts.length > 1 ? ` · Försök ${index + 1}` : '');
    const status = studyAttemptStatus(attempt, on, decisions, level.id, today);
    const relevant = decisions.filter(decision => decision.levelIds.includes(level.id) || decision.replacementLevelIds.includes(level.id));
    const inactiveDecisions = relevant.filter(decision => decision.levelIds.includes(level.id) && studyDecisionEffective(decision, on)
      && (decision.kind === 'eligibility_opt_out' || decision.kind === 'replaced'));
    const active = !status.reduced && inactiveDecisions.length === 0 && status.progress !== 'completed' && status.progress !== 'interrupted';
    const timetable = active ? scheduleByAttempt.get(key) : undefined;
    const scheduleGap = active ? uncoveredAttempts.get(key) : undefined;
    const firstPassOn = timetable?.firstPassOn;
    const canConfirmStart = canEdit && on === today && placementStartsOn <= today && !attempt.actual.start && !attempt.actual.end
      && active && (plannedStartHasPassed(attempt.plannedStart, today, calendar) || (!!firstPassOn && firstPassOn <= today));
    const actualStart = attempt.actual.start && attempt.actual.start.on <= on ? attempt.actual.start : null;
    const actualEnd = attempt.actual.end && attempt.actual.end.on <= on ? attempt.actual.end : null;
    const termStart = attempt.plannedStart ?? attempt.plannedEnd, termEnd = attempt.plannedEnd ?? attempt.plannedStart;
    const termRange = termStart && termEnd ? [levelTerm(termStart), levelTerm(termEnd)] as const : null;
    const statuses: string[] = [status.reduced ? 'reduced' : status.progress, ...inactiveDecisions.map(decision => decision.kind)];
    if (status.needsFollowUp || scheduleGap) statuses.push('follow_up');
    if (timetable?.scheduledNow) statuses.push('scheduled_now');
    return { level, attempt, key, label, status, statuses, relevant, inactiveDecisions, timetable, firstPassOn, canConfirmStart, scheduleGap,
      actualStart, actualEnd, termRange, suggestion: suggested.get(key) };
  }));
  const followUp = rows.filter(row => row.status.needsFollowUp || row.scheduleGap).length;
  const termChoices = new Set<number>();
  const termRanges = rows.flatMap(({ termRange }) => termRange ? [termRange] : []).sort(([first], [last]) => first - last);
  let lastOfferedTerm = 0;
  for (const [from, to] of termRanges) {
    for (let term = Math.max(from, lastOfferedTerm + 1); term <= to; term++) termChoices.add(term);
    lastOfferedTerm = Math.max(lastOfferedTerm, to);
  }
  // Keep a chosen period visible in the control if a save removed the last matching row.
  if (filterTerm.startsWith('year:')) termChoices.add(Number(filterTerm.slice(5)) * 2);
  else if (/^\d+$/u.test(filterTerm)) termChoices.add(Number(filterTerm));
  const terms = [...termChoices].sort((first, last) => first - last);
  const schoolYears = [...new Set(terms.map(term => Math.floor(term / 2)))];
  const searchWords = search.trim().toLocaleLowerCase('sv-SE').split(/\s+/u).filter(Boolean);
  const isFiltered = searchWords.length > 0 || filterStatus !== 'all' || filterTerm !== 'all' || selectedOnly;
  const visibleRows = rows.filter(row => {
    const name = `${row.label} ${row.level.itemCode} ${row.level.subjectCode ?? ''}`.toLocaleLowerCase('sv-SE');
    if (!searchWords.every(word => name.includes(word)) || (selectedOnly && !selected.has(row.key))) return false;
    if (filterStatus !== 'all' && !row.statuses.includes(filterStatus)) return false;
    if (filterTerm === 'all') return true;
    if (filterTerm === 'missing') return !row.termRange;
    const isYear = filterTerm.startsWith('year:');
    const first = isYear ? Number(filterTerm.slice(5)) * 2 : Number(filterTerm);
    const last = isYear ? first + 1 : first;
    return !!row.termRange && row.termRange[0] <= last && row.termRange[1] >= first;
  });
  if (sort !== 'plan') {
    const value = (row: (typeof rows)[number]): string | null => {
      switch (sort) {
        case 'level': return row.label;
        case 'plannedStart': return sortablePlannedDate(row.attempt.plannedStart, 'start', calendar);
        case 'plannedEnd': return sortablePlannedDate(row.attempt.plannedEnd, 'end', calendar);
        case 'actualStart': return row.actualStart?.on ?? null;
        case 'actualEnd': return row.actualEnd?.on ?? null;
        case 'status': return row.status.reduced ? 'Reducerad' : progressLabels[row.status.progress];
        default: return null;
      }
    };
    visibleRows.sort((left, right) => {
      const a = value(left), b = value(right);
      if (a === null || b === null) return Number(a === null) - Number(b === null);
      return (descending ? -1 : 1) * levelCollator.compare(a, b);
    });
  }
  const selectedRows = rows.filter(row => selected.has(row.key));
  const visibleMarked = visibleRows.filter(row => selected.has(row.key)).length;
  const hiddenMarked = selectedRows.length - visibleMarked;
  const allVisibleMarked = visibleRows.length > 0 && visibleMarked === visibleRows.length;
  const visibleSuggestions = visibleRows.flatMap(row => row.suggestion ? [[row.key, row.suggestion] as const] : []);

  function clearFilters() {
    setSearch(''); setFilterStatus('all'); setFilterTerm('all'); setSelectedOnly(false);
  }

  function markVisible() {
    setSelected(previous => {
      const next = new Set(previous);
      for (const row of visibleRows) {
        if (allVisibleMarked) next.delete(row.key);
        else next.add(row.key);
      }
      return next;
    });
    if (selectedOnly && allVisibleMarked) setSelectedOnly(false);
  }

  function save() {
    const dates: StudyPlanDateEdit[] = [];
    setFormError(null);
    for (const { key, level, attempt, label } of rows) {
      const value = periods[key];
      if (!value) continue;
      try {
        dates.push({ levelId: level.id, attemptId: attempt.id, ...parseStudyPlanPeriodEdit(value) });
      } catch {
        setFormError(`Kontrollera perioden för ${label}. Välj ett giltigt datum eller en termin. Starten ska ligga före eller på slutdagen.`);
        clearFilters();
        setOpenPeriods(previous => new Set(previous).add(key));
        requestAnimationFrame(() => document.getElementById(id + '-' + key)?.querySelector('select')?.focus());
        return;
      }
    }
    if (dates.length) onSave(dates);
  }

  function cancelPeriods() {
    setOpenPeriods(new Set());
    setPeriods({});
    setFormError(null);
    onPending(false);
  }

  function applyPeriods(entries: [string, StudyPlanPeriodEdit][]) {
    if (!entries.length) return;
    setPeriods(previous => ({ ...previous, ...Object.fromEntries(entries) }));
    setFormError(null);
    onPending(true);
  }

  function openPeriodEditor(key: string, edge: 'start' | 'end') {
    setOpenPeriods(previous => new Set(previous).add(key));
    requestAnimationFrame(() => {
      const fields = document.getElementById(id + '-' + key)?.querySelectorAll('fieldset');
      fields?.item(edge === 'start' ? 0 : 1)?.querySelector('select')?.focus();
    });
  }

  return <section className="study-plan-levels @container/study-plan grid min-w-0 gap-3" aria-labelledby={id + '-heading'}>
    <h3 className="font-semibold" id={id + '-heading'}>Ämnesnivåer och gymnasiearbete</h3>
    <div className="grid min-w-0 gap-2 @sm/study-plan:grid-cols-2 @4xl/study-plan:grid-cols-4">
      <div className="grid min-w-0 gap-1">
        <Label htmlFor={id + '-search'}>Sök nivåer</Label>
        <Input id={id + '-search'} type="search" value={search} className="min-h-[var(--control-height)] min-w-0 text-base sm:text-sm"
          onChange={event => { setSearch(event.target.value); setSelectedOnly(false); }} />
      </div>
      <div className="grid min-w-0 gap-1">
        <Label htmlFor={id + '-status'}>Status</Label>
        <NativeSelect id={id + '-status'} className={levelSelectClass} value={filterStatus}
          onChange={event => { setFilterStatus(event.target.value); setSelectedOnly(false); }}>
          <NativeSelectOption value="all">Alla statusar</NativeSelectOption>
          {levelStatusOptions.map(([value, label]) => <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}
        </NativeSelect>
      </div>
      <div className="grid min-w-0 gap-1">
        <Label htmlFor={id + '-term'}>Planerad termin eller läsår</Label>
        <NativeSelect id={id + '-term'} className={levelSelectClass} value={filterTerm}
          onChange={event => { setFilterTerm(event.target.value); setSelectedOnly(false); }}>
          <NativeSelectOption value="all">Alla perioder</NativeSelectOption>
          <NativeSelectOption value="missing">Saknar planerad period</NativeSelectOption>
          {schoolYears.map(year => <NativeSelectOption key={year} value={'year:' + year}>Läsår {year}/{String(year + 1).slice(-2)}</NativeSelectOption>)}
          {terms.map(term => <NativeSelectOption key={term} value={term}>{levelTermLabel(term)}</NativeSelectOption>)}
        </NativeSelect>
      </div>
      <div className="grid min-w-0 gap-1">
        <Label htmlFor={id + '-sort'}>Sortera nivåer</Label>
        <NativeSelect id={id + '-sort'} className={levelSelectClass} value={sort} onChange={event => { setSort(event.target.value as LevelSort); setDescending(false); }}>
          {Object.entries(levelSortOptions).map(([value, label]) => <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}
        </NativeSelect>
      </div>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <Button variant={isFiltered ? 'outline' : 'secondary'} aria-pressed={!isFiltered} onClick={clearFilters}>Alla nivåer</Button>
      <Button variant={filterStatus === 'follow_up' ? 'secondary' : 'outline'} aria-pressed={filterStatus === 'follow_up'}
        onClick={() => { setFilterStatus('follow_up'); setSelectedOnly(false); }}>
        Behöver följas upp <span className="tabular-nums" aria-hidden="true">{followUp}</span>
      </Button>
      {sort !== 'plan' && <Button variant={descending ? 'secondary' : 'outline'} aria-pressed={descending}
        onClick={() => setDescending(value => !value)}>Fallande</Button>}
      {canEdit && visibleSuggestions.length > 1 && <Button variant="outline" disabled={disabled}
        onClick={() => applyPeriods(visibleSuggestions.map(([key, value]) => [key, studyPlanPeriodValues(value)]))}>
        {isFiltered ? 'Använd visade datumförslag' : 'Använd datumförslag'}</Button>}
      {isFiltered && <output className="text-sm text-muted-foreground">{visibleRows.length} av {rows.length} rader visas</output>}
    </div>
    {canEdit && <fieldset className="min-w-0 rounded-lg border border-border bg-muted/30 p-2">
      <legend className="sr-only">Markera rader</legend>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" disabled={disabled || !visibleRows.length} onClick={markVisible}>
          {allVisibleMarked ? 'Avmarkera visade rader' : 'Markera visade rader'}</Button>
        {!!selectedRows.length && <>
          <output className="text-sm">{selectedRows.length} {selectedRows.length === 1 ? 'markerad rad' : 'markerade rader'}
            {hiddenMarked > 0 ? ` · ${hiddenMarked} utanför filtret` : ''}</output>
          {hiddenMarked > 0 && <Button variant="ghost" disabled={disabled} onClick={() => { clearFilters(); setSelectedOnly(true); }}>Visa markerade</Button>}
          <Button variant="ghost" disabled={disabled} onClick={() => { setSelected(new Set()); setSelectedOnly(false); }}>Rensa markering</Button>
          <Button ref={setBatchTrigger} disabled={disabled || pending > 0} onClick={() => setBatchRows(selectedRows)}>Ändra markerade</Button>
          {pending > 0 && <small className="text-muted-foreground">Spara eller avbryt de osparade datumen innan du ändrar markerade rader.</small>}
        </>}
      </div>
    </fieldset>}
    <Table className="study-plan-table" {...studyTableRoles.table} aria-labelledby={id + '-heading'}>
      <TableHeader {...studyTableRoles.group}>
        <TableRow {...studyTableRoles.row}>
          {levelHeadings.map(([label, keys]) =>
            <TableHead key={label} {...studyTableRoles.column} scope="col" aria-sort={keys.includes(sort) ? descending ? 'descending' : 'ascending' : undefined}
              className="whitespace-normal">{label}</TableHead>)}
        </TableRow>
      </TableHeader>
      <TableBody {...studyTableRoles.group}>
        {visibleRows.map(({ level, attempt, key, label, status, relevant, inactiveDecisions, timetable, firstPassOn, canConfirmStart, scheduleGap, actualStart, actualEnd, suggestion }) => {
          const editId = id + '-' + key;
          const rowDetails = editId + '-details';
          const editing = canEdit && openPeriods.has(key);
          const pendingPeriod = periods[key] && !openPeriods.has(key) ? parseStudyPlanPeriodEdit(periods[key]) : null;
          const period = pendingPeriod ? periodLabel(pendingPeriod.plannedStart, pendingPeriod.plannedEnd)
            : periodLabel(attempt.plannedStart, attempt.plannedEnd);
          const displayedPeriod = periods[key] ?? studyPlanPeriodValues(attempt);
          const alreadyUsesFirstPass = displayedPeriod.start.precision === 'day' && displayedPeriod.start.day === firstPassOn;
          let proposedPeriod: StudyPlanPeriodEdit | null = null;
          if (canEdit && firstPassOn && !alreadyUsesFirstPass) {
            const proposed = { ...displayedPeriod, start: { ...displayedPeriod.start, precision: 'day' as const, day: firstPassOn } };
            try {
              parseStudyPlanPeriodEdit(proposed);
              proposedPeriod = proposed;
            } catch { /* Låt personalen ändra det planerade slutet innan förslaget används. */ }
          }
          const showDetails = openRow?.key === key && openRow.mode === 'details';
          const overdueEnd = status.needsFollowUp && attempt.plannedEnd?.kind === 'day' ? attempt.plannedEnd.date : null;
          const canFollowUpStart = !!overdueEnd && canEdit && placementStartsOn <= today && !attempt.actual.start && !attempt.actual.end;
          const canFollowUpEnd = !!overdueEnd && canEdit && !attempt.actual.end
            && (!!attempt.actual.start && attempt.actual.start.on <= today || attempt.actual.certainty === 'unknown');
          const showStart = (canConfirmStart || canFollowUpStart) && openRow?.key === key && openRow.mode === 'confirm-start';
          const showEnd = canFollowUpEnd && openRow?.key === key && openRow.mode === 'confirm-end';
          const showRow = showDetails || showStart || showEnd;
          const periodButtonId = editId + '-period';
          const startButtonId = editId + '-confirm-start';
          const startDateId = editId + '-actual-start';
          const endDateId = editId + '-actual-end';
          const followUpButtonId = editId + '-follow-up';
          const followUpReasonId = editId + '-follow-up-reason';
          const reviewPasses = (trigger: HTMLElement) => onCheck({ level, label, period, attemptId: attempt.id, trigger });
          const unclearSchedule = scheduleGap?.reason === 'ambiguous_attempt' || scheduleGap?.reason === 'unsupported_level';
          const scheduleGapLabel = unclearSchedule ? 'Kontrollera schemakoppling' : 'Saknar publicerat ämnespass';
          const endEarliest = attempt.actual.start?.on && attempt.actual.start.on > placementStartsOn ? attempt.actual.start.on : placementStartsOn;
          const actualFormDisabled = disabled || pending > 0;
          const closeActual = () => {
            const fromFollowUp = openRow?.fromFollowUp;
            setOpenRow(fromFollowUp ? { key, mode: 'details' } : null);
            requestAnimationFrame(() => document.getElementById(fromFollowUp ? followUpButtonId : startButtonId)?.focus());
          };
          return <Fragment key={key}>
            <TableRow {...studyTableRoles.row} className="study-plan-level align-top">
              <th scope="row" {...studyTableRoles.header} className="px-2 py-3 text-left font-medium wrap-anywhere">
                <div className="flex min-w-0 items-start gap-2">
                  {canEdit && <span className="flex min-h-[var(--control-height)] min-w-8 shrink-0 items-start justify-center pt-1">
                    <Checkbox aria-label={'Markera ' + label} checked={selected.has(key)} disabled={disabled} onCheckedChange={checked => {
                      setSelected(previous => {
                        const next = new Set(previous);
                        if (checked) next.add(key); else next.delete(key);
                        return next;
                      });
                      if (selectedOnly && !checked && selected.size === 1) setSelectedOnly(false);
                    }} />
                  </span>}
                  <div className="min-w-0">{label}
                    <span className="block text-xs font-normal text-muted-foreground">{level.itemCode} · {level.points} p</span>
                  </div>
                </div>
              </th>
              <TableCell {...studyTableRoles.cell} data-label="Planerad period" className="study-plan-period whitespace-normal align-top">
                {editing ? <div id={editId}><StudyPlanPeriodFields value={periods[key] ?? studyPlanPeriodValues(attempt)}
                  calendar={calendar} disabled={disabled} onChange={value => {
                    setPeriods(previous => ({ ...previous, [key]: value }));
                    setFormError(null);
                    onPending(true);
                  }} /></div>
                  : canEdit
                    ? <Button id={periodButtonId} variant="ghost" aria-label={'Ändra planerad period för ' + label}
                      className="h-auto min-h-[var(--control-height)] max-w-full justify-start whitespace-normal px-1.5 text-left"
                      disabled={disabled} onClick={() => openPeriodEditor(key, 'start')}><Pencil aria-hidden="true" />{period}</Button>
                    : period}
                {pendingPeriod && <small className="block text-muted-foreground">Osparat</small>}
                {canEdit && suggestion && <div className="grid justify-items-start">
                  <small className="text-muted-foreground">{periodLabel(suggestion.plannedStart, suggestion.plannedEnd)}</small>
                  <Button variant="ghost" className="h-auto min-h-[var(--control-height)] whitespace-normal px-1.5 text-primary" disabled={disabled}
                    onClick={() => applyPeriods([[key, studyPlanPeriodValues(suggestion)]])}>Använd gruppens datum</Button>
                </div>}
                {firstPassOn && <div className="grid justify-items-start">
                  <small className="text-muted-foreground">Första passet i publicerat schema · <time dateTime={firstPassOn}>{firstPassOn}</time></small>
                  {canEdit && !alreadyUsesFirstPass && (proposedPeriod
                    ? <Button variant="ghost" className="h-auto min-h-[var(--control-height)] max-w-full whitespace-normal px-1.5 text-left text-primary"
                      disabled={disabled} onClick={() => {
                        applyPeriods([[key, proposedPeriod]]);
                        requestAnimationFrame(() => (document.getElementById(editId)?.querySelector<HTMLInputElement>('input[type="date"]')
                          ?? document.getElementById(periodButtonId))?.focus());
                      }}
                      aria-label={'Använd första passets datum för ' + label}>Använd första passets datum</Button>
                    : <small className="text-muted-foreground">Kontrollera planerat slut för att använda datumet.</small>)}
                </div>}
              </TableCell>
              <TableCell {...studyTableRoles.cell} data-label="Faktisk start" className="whitespace-normal tabular-nums align-top">
                {canConfirmStart
                  ? <Button id={startButtonId} variant="outline"
                    className="h-auto min-h-[var(--control-height)] max-w-full whitespace-normal text-left"
                    disabled={disabled || pending > 0} aria-expanded={showStart} aria-controls={rowDetails}
                    aria-label={'Bekräfta faktisk start för ' + label} onClick={() => {
                      setOpenRow({ key, mode: 'confirm-start' });
                      requestAnimationFrame(() => document.getElementById(startDateId)?.focus());
                    }}>Bekräfta faktisk start</Button>
                  : actualStart?.on ?? '—'}
              </TableCell>
              <TableCell {...studyTableRoles.cell} data-label="Faktiskt slut" className="whitespace-normal tabular-nums align-top">
                {actualEnd?.on ?? '—'}
              </TableCell>
              <TableCell {...studyTableRoles.cell} data-label="Status" className="whitespace-normal align-top">
                <div className="flex flex-wrap items-start gap-1">
                  <span className={'status-badge whitespace-normal' + (!status.reduced && status.progress === 'completed' ? ' success' : '')}>
                    {status.reduced ? 'Reducerad' : progressLabels[status.progress]}
                  </span>
                  {timetable?.scheduledNow && <span className="status-badge whitespace-normal">Schemalagd nu</span>}
                  {scheduleGap && <Button type="button" variant="ghost"
                    className="status-badge warning h-auto min-h-[var(--control-height)] max-w-full justify-start whitespace-normal text-left"
                    aria-label={scheduleGapLabel + ' för ' + label} aria-haspopup="dialog" disabled={disabled || pending > 0}
                    onClick={event => reviewPasses(event.currentTarget)}>{scheduleGapLabel}</Button>}
                  {overdueEnd && <Button id={followUpButtonId} type="button" variant="ghost"
                    className="status-badge warning h-auto min-h-[var(--control-height)] max-w-full justify-start whitespace-normal text-left"
                    aria-label={'Planerat slut passerat för ' + label} aria-expanded={showRow} aria-controls={rowDetails}
                    onClick={() => {
                      setOpenRow(showRow ? null : { key, mode: 'details' });
                      if (!showRow) requestAnimationFrame(() => document.getElementById(followUpReasonId)?.focus());
                    }}>Planerat slut passerat <ChevronDown className={showRow ? 'rotate-180' : undefined} aria-hidden="true" /></Button>}
                  {inactiveDecisions.map(decision =>
                    <span key={decision.id} className="status-badge whitespace-normal">{decisionLabels[decision.kind]}</span>)}
                </div>
              </TableCell>
              <TableCell {...studyTableRoles.cell} className="study-plan-details-toggle whitespace-normal align-top">
                <Button variant="ghost" className="min-h-[var(--control-height)]" aria-expanded={showDetails} aria-controls={rowDetails}
                  aria-label={(showDetails ? 'Dölj' : 'Visa') + ' detaljer för ' + label}
                  onClick={() => setOpenRow(showDetails ? null : { key, mode: 'details' })}>
                  <ChevronDown className={showDetails ? 'rotate-180' : undefined} aria-hidden="true" />
                  <span className="study-plan-details-label">Detaljer</span>
                </Button>
              </TableCell>
            </TableRow>
            {showRow && <TableRow className="study-plan-row-details bg-muted/25" {...studyTableRoles.row} id={rowDetails}>
              <TableCell colSpan={6} {...studyTableRoles.cell} className="whitespace-normal">
                {showStart ? <div className="grid min-w-0 gap-2 px-1">
                  <p className="font-medium">{label}</p>
                  <StudyPlanActualForm key="confirm-start" level={level} attempt={attempt} today={today} disabled={actualFormDisabled}
                    confirmStart={{ dateId: startDateId, earliest: placementStartsOn,
                      suggestedOn: firstPassOn && firstPassOn >= placementStartsOn && firstPassOn <= today ? firstPassOn : undefined, onCancel: closeActual }}
                    onRecord={onActual} />
                </div> : showEnd ? <div className="grid min-w-0 gap-2 px-1">
                  <p className="font-medium">{label}</p>
                  <StudyPlanActualForm key="confirm-end" level={level} attempt={attempt} today={today} disabled={actualFormDisabled}
                    confirmEnd={{ dateId: endDateId, earliest: endEarliest, latest: placementEndsOn ?? undefined, onCancel: closeActual }} onRecord={onActual} />
                </div> : <div className="grid min-w-0 gap-2 px-1">
                  {scheduleGap && <div className="space-y-2">
                    <p className="font-medium">{scheduleGap.reason === 'unsupported_level'
                      ? 'Den här aktiviteten behöver kontrolleras manuellt i det publicerade schemat.'
                      : 'Nivån saknar ett entydigt ämnespass i den publicerade delen av den planerade perioden.'}</p>
                    <Button type="button" variant="outline" aria-haspopup="dialog" disabled={disabled || pending > 0}
                      onClick={event => reviewPasses(event.currentTarget)}>Kontrollera publicerade pass</Button>
                  </div>}
                  {overdueEnd && <div className="grid min-w-0 gap-2">
                    <p className="font-medium" id={followUpReasonId} tabIndex={-1}>Planerat slut var <time dateTime={overdueEnd}>{overdueEnd}</time>.</p>
                    <p>{on < today ? 'På visat datum saknades ett registrerat faktiskt slut.' : 'Faktiskt slut är inte registrerat.'}</p>
                    {canEdit && <div className="grid min-w-0 gap-2">
                      {!attempt.actual.start && attempt.actual.certainty !== 'unknown' && <p>Faktisk start behöver registreras före faktiskt slut.</p>}
                      <div className="flex flex-wrap gap-2">
                        {canFollowUpEnd && <Button type="button" variant="outline" className="h-auto min-h-[var(--control-height)] max-w-full whitespace-normal text-left"
                          disabled={actualFormDisabled} onClick={() => {
                            setOpenRow({ key, mode: 'confirm-end', fromFollowUp: true });
                            requestAnimationFrame(() => document.getElementById(endDateId)?.focus());
                          }}>Registrera faktiskt slut</Button>}
                        {canFollowUpStart && <Button type="button" variant="outline" className="h-auto min-h-[var(--control-height)] max-w-full whitespace-normal text-left"
                          disabled={actualFormDisabled} onClick={() => {
                            setOpenRow({ key, mode: 'confirm-start', fromFollowUp: true });
                            requestAnimationFrame(() => document.getElementById(startDateId)?.focus());
                          }}>Registrera faktisk start</Button>}
                        <Button type="button" variant="outline" className="h-auto min-h-[var(--control-height)] max-w-full whitespace-normal text-left"
                          disabled={disabled} onClick={() => openPeriodEditor(key, 'end')}>Ändra planerat slut</Button>
                      </div>
                      <small className="text-muted-foreground">Ändra planerat slut om eleven fortfarande läser nivån.</small>
                    </div>}
                  </div>}
                  {status.reduced && <p>Studieförlopp · {progressLabels[status.progress]}</p>}
                  <dl className="grid min-w-0 gap-2 sm:grid-cols-2">
                    <div><dt className="font-medium">Faktisk start</dt><dd>{actualStart
                      ? <><time dateTime={actualStart.on}>{actualStart.on}</time> · {factSources[actualStart.source.kind]}</>
                      : 'Inget startdatum registrerat'}</dd></div>
                    <div><dt className="font-medium">Faktiskt slut</dt><dd>{actualEnd
                      ? <><time dateTime={actualEnd.on}>{actualEnd.on}</time> · {progressLabels[actualEnd.kind]} · {factSources[actualEnd.source.kind]}</>
                      : 'Inget slutdatum registrerat'}</dd></div>
                  </dl>
                  {relevant.length > 0 && <ul className="list-disc space-y-1 pl-5">
                    {relevant.map(decision => <li key={decision.id}>{decisionLabels[decision.kind]} · Beslut {decision.decidedOn} · Gäller från {decision.effectiveOn}</li>)}
                  </ul>}
                  {canEdit && <details>
                    <summary className="flex min-h-[var(--control-height)] cursor-pointer items-center font-medium text-primary">Rätta eller registrera studiehändelse</summary>
                    <StudyPlanActualForm level={level} attempt={attempt} today={today} disabled={disabled || pending > 0} onRecord={onActual} />
                  </details>}
                </div>}
              </TableCell>
            </TableRow>}
          </Fragment>;
        })}
      </TableBody>
    </Table>
    {!visibleRows.length && <p className="empty-state">{filterStatus === 'follow_up' && followUp === 0 ? 'Inga nivåer behöver följas upp.' : 'Inga rader matchar filtret.'}</p>}
    {formError && <p role="alert" className="validation-warning">{formError}</p>}
    {(openPeriods.size > 0 || pending > 0) && <div className="study-plan-save flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-2">
      <Button ref={saveButton} disabled={disabled || pending === 0} onClick={save}>Spara ändringar</Button>
      <Button variant="outline" aria-label="Avbryt datumändringar" disabled={disabled} onClick={cancelPeriods}>Avbryt</Button>
      {pending > 0 && <output className="text-sm text-muted-foreground">{pending === 1 ? '1 rad har ändrats' : `${pending} rader har ändrats`}</output>}
    </div>}
    {batchRows && <StudyPlanBatchDialog rows={batchRows} calendar={calendar} today={today} on={on} placementStartsOn={placementStartsOn}
      placementEndsOn={placementEndsOn} disabled={disabled || !canEdit} returnFocus={batchTrigger} onClose={() => setBatchRows(null)}
      onApplyDates={dates => {
        applyPeriods(dates.map(date => [date.levelId + '-' + date.attemptId, studyPlanPeriodValues(date)]));
        setBatchRows(null); requestAnimationFrame(() => saveButton.current?.focus());
      }}
      onRecordActual={events => { setBatchRows(null); onActual({ events }); }} />}
  </section>;
}

function Decisions({ snapshot, on, canShowReference }: { snapshot: StudyPlanSnapshot; on: string; canShowReference: boolean }) {
  const { decisions, levels } = snapshot.content;
  const names = new Map<string, StudyPlanLevel>(levels.map(level => [level.id, level]));
  if (!decisions.length) return null;
  return <section className="grid gap-2">
    <h3 className="font-semibold">Registrerade beslut</h3>
    <ul className="grid list-none gap-2 p-0">
      {decisions.map(decision => <li key={decision.id} className="min-w-0 rounded-lg border border-border p-3 text-sm">
        <p className="font-medium">{decisionLabels[decision.kind]}</p>
        <p>Beslut den {decision.decidedOn} · Gäller från {decision.effectiveOn}{decision.endsOn && ' till ' + decision.endsOn}</p>
        {decision.scopePoints && <p>Omfattning {decision.scopePoints} poäng</p>}
        {decision.levelIds.length > 0 ? <p>Berör {decision.levelIds.map(id => names.get(id)?.label).filter(Boolean).join(', ')}</p>
          : decision.kind === 'reduced' && <p>Beslutet anger omfattningen för studieplanen.</p>}
        {decision.replacementLevelIds.length > 0 && <p>Ersättningsnivåer {decision.replacementLevelIds.map(id => names.get(id)?.label).filter(Boolean).join(', ')}</p>}
        {studyDecisionEffective(decision, on) && <span className="status-badge mt-1">Gäller på visat datum</span>}
        {canShowReference && <details className="mt-1">
          <summary className="min-h-[var(--control-height)] cursor-pointer py-2 text-primary">Visa beslutsreferens</summary>
          <p className="break-all">{decision.reference.id}</p>
        </details>}
      </li>)}
    </ul>
  </section>;
}

export default function PupilStudyPlan(props: Props) {
  const { unitId, pupilId, placementId, today, initialOn, onSessionLost } = props;
  const scope: StudyPlanScope = { contractVersion: STUDY_PLAN_CONTRACT_VERSION, unitId, pupilId, placementId };
  const [read, setRead] = useState<StudyPlanCurrentReply | null>(null);
  const [selected, setSelected] = useState<'current' | 'draft'>('current');
  const [history, setHistory] = useState<{ version: StudyPlanSnapshot | null; on: string } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyOn, setHistoryOn] = useState(initialOn);
  const [editor, setEditor] = useState(false);
  const [periodsPending, setPeriodsPending] = useState(false);
  const [effectiveOn, setEffectiveOn] = useState(today);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [requiresMfa, setRequiresMfa] = useState(false);
  const [notice, setNotice] = useState('');
  const [issues, setIssues] = useState<StudyPlanIssue[]>([]);
  const [swedish, setSwedish] = useState<IntakeStudyRow['swedish'] | null>(null);
  const [groupRevision, setGroupRevision] = useState(0);
  const [scheduleReview, setScheduleReview] = useState<ScheduleReview | null>(null);
  const readSwedish = useCallback((row: IntakeStudyRow) => setSwedish(row.swedish), []);
  const [uncertain, setUncertain] = useState<{ command: StudyPlanCommand; checked: boolean } | null>(null);
  const nextRequest = useRef<AbortController | null>(null);
  const changing = useRef(false);
  const title = useRef<HTMLHeadingElement>(null);
  const editTitle = useRef<HTMLHeadingElement>(null);
  const editArea = useRef<HTMLDivElement>(null);
  const publishButton = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const historyDateId = useId();
  const publishDateId = useId();

  function reportFailure(caught: unknown, write?: StudyPlanCommand) {
    if (caught instanceof ApiError) {
      if (caught.status === 401) { onSessionLost(); return; }
      if (caught.status === 403 || caught.status === 404 || caught.code === 'context_changed') {
        setRead(null); setHistory(null); setEditor(false); setPeriodsPending(false); setUncertain(null);
        if (caught.code === 'mfa_required') setRequiresMfa(true);
        else setError('Studieplanen är inte tillgänglig i ditt aktuella uppdrag.');
        return;
      }
      if (caught.code === 'audit_unavailable') {
        if (!write) { setRead(null); setHistory(null); setEditor(false); setPeriodsPending(false); }
        setError(write ? 'Ändringen kunde inte sparas. Den tidigare versionen finns kvar.' : 'Studieplanen kunde inte läsas just nu.');
        return;
      }
      if (caught.status === 400) { setError('Kontrollera datum och val och försök igen.'); return; }
    }
    if (write) {
      setUncertain({ command: write, checked: false });
      setError('Svaret på sparandet uteblev. Kontrollera sparandet innan du fortsätter.');
    } else {
      setError('Studieplanen kunde inte hämtas. Försök igen.');
    }
  }

  const reload = useCallback(async (signal: AbortSignal) => {
    const request: StudyPlanReadRequest = { contractVersion: STUDY_PLAN_CONTRACT_VERSION, unitId, pupilId, placementId,
      on: initialOn, view: 'current', includeTermDateSuggestions: true };
    const body = parseStudyPlanReadReply(await api.post<unknown>('/api/studieplaner/lasa', request, signal), request);
    if (signal.aborted || body.view !== 'current') return;
    setRead(body);
    setRequiresMfa(false);
  }, [initialOn, placementId, pupilId, unitId]);

  // Each mounted panel belongs to a single placement and login context.
  const report = useRef(reportFailure);
  useEffect(() => { report.current = reportFailure; });
  useEffect(() => {
    const controller = new AbortController();
    nextRequest.current = controller;
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      void reload(controller.signal).catch(error => {
        if (!controller.signal.aborted) report.current(error);
      }).finally(() => {
        if (!controller.signal.aborted) {
          setBusy(false);
          title.current?.focus();
        }
      });
    });
    return () => nextRequest.current?.abort();
  }, [reload]);

  async function run(task: (signal: AbortSignal) => Promise<void>, write?: StudyPlanCommand) {
    if (changing.current) return;
    changing.current = true;
    const controller = new AbortController();
    nextRequest.current?.abort();
    nextRequest.current = controller;
    setBusy(true);
    setError('');
    try { await task(controller.signal); }
    catch (caught) {
      if (!controller.signal.aborted) reportFailure(caught, write);
    } finally {
      if (!controller.signal.aborted) {
        setBusy(false);
        changing.current = false;
      }
    }
  }

  async function applyReceipt(receipt: StudyPlanReceipt, signal: AbortSignal, command: StudyPlanCommand) {
    setUncertain(null); setEditor(false); setPeriodsPending(false); setIssues([]); setHistory(null);
    setSelected(receipt.snapshot.state === 'current' ? 'current' : 'draft');
    const events = command.action === 'record_actual' && 'events' in command.payload ? command.payload.events.length : 1;
    setNotice(receipt.action === 'record_actual' ? events === 1 ? 'Studiehändelsen är sparad.' : events + ' studiehändelser är sparade.'
      : receipt.action === 'update_planned_dates' ? 'Ändringarna är sparade.'
      : receipt.snapshot.effectiveOn ? 'Version ' + receipt.snapshot.revision + ' gäller från ' + receipt.snapshot.effectiveOn + '.'
      : 'Utkastet är sparat.');
    await reload(signal);
    if (!signal.aborted && receipt.action === 'record_actual') title.current?.focus();
  }

  async function send(command: StudyPlanCommand) {
    await run(async signal => {
      const result = parseStudyPlanCommandReply(await api.post<unknown>('/api/studieplaner/kommando', command, signal), command);
      if (signal.aborted) return;
      if (result.status === 'saved') {
        try { await applyReceipt(result.receipt, signal, command); }
        catch (caught) { if (!signal.aborted) reportFailure(caught); }
        return;
      }
      setUncertain(null);
      if (result.status === 'incomplete') {
        setNotice('Utkastet behöver kompletteras inför nästa steg.');
        setIssues(result.issues);
        return;
      }
      setNotice('Uppgifterna har ändrats. Hämta den senaste versionen innan du fortsätter.');
      setIssues([]); setHistory(null);
      setRead(null); setEditor(false); setPeriodsPending(false);
    }, command);
  }

  function submit(action: ActionInput) {
    if (!read || busy || uncertain) return;
    let command: StudyPlanCommand;
    try {
      command = parseStudyPlanCommand({ ...scope, ...action, commandId: crypto.randomUUID(),
        expectedRevision: read.latestRevision, expectedSourceToken: read.sourceToken });
    } catch { setError('Kontrollera datum och val och försök igen.'); return; }
    void send(command);
  }

  function recover() {
    if (!uncertain) return;
    const request = { ...scope, commandId: uncertain.command.commandId };
    void run(async signal => {
      const reply = parseStudyPlanStatusReply(await api.post<unknown>('/api/studieplaner/status', request, signal), request);
      if (signal.aborted) return;
      if (reply.receipt) await applyReceipt(reply.receipt, signal, uncertain.command);
      else {
        setNotice('Inget kvitto hittades. Du kan försöka spara samma ändring igen.');
        setUncertain({ ...uncertain, checked: true });
      }
    });
  }

  function readHistory(on: string, revision?: number) {
    const request: StudyPlanReadRequest = { ...scope, view: 'history', on, ...(revision === undefined ? {} : { revision }) };
    void run(async signal => {
      const reply = parseStudyPlanReadReply(await api.post<unknown>('/api/studieplaner/lasa', request, signal), request);
      if (!signal.aborted && reply.view === 'history') {
        setEditor(false);
        setHistory({ version: reply.version, on });
      }
    });
  }

  const currentSnapshot = selected === 'draft' ? read?.draft ?? read?.current : read?.current ?? read?.draft;
  const snapshot = history ? history.version : currentSnapshot ?? null;
  const latest = !history && snapshot?.revision === read?.latestRevision;
  const writable = Boolean(read && (!props.placementEndsOn || props.placementEndsOn >= today));
  const disabled = busy || Boolean(uncertain);
  const canEdit = writable && latest && read?.basisStatus !== 'unsupported';
  const canPublish = canEdit && read?.canMakeCurrent && snapshot?.state === 'draft';
  const updateSwedish = canEdit && snapshot?.state === 'draft' && !!swedish?.subject && swedish.assessment !== 'pending'
    && swedish.revision !== snapshot.content.source.swedishSubject?.revision;
  const contextIssues = issues.length ? issues : snapshot?.state === 'draft' ? studyPlanContentIssues(snapshot.content) : read?.basisIssues ?? [];
  const on = history?.on ?? initialOn;
  const showEditor = (field?: string) => {
    setEditor(true); setNotice(''); setIssues([]);
    requestAnimationFrame(() => {
      const target = field && editArea.current?.querySelector<HTMLElement>('[data-study-plan-field="' + CSS.escape(field) + '"]');
      if (target instanceof HTMLDetailsElement) target.open = true;
      const control = target && target.querySelector<HTMLElement>('select:not([disabled]), input:not([disabled]), button:not([disabled]), summary');
      (control || editTitle.current)?.focus();
    });
  };
  const firstEffectiveDate = props.placementStartsOn > today ? props.placementStartsOn : today;

  return <section className="grid w-full min-w-0 gap-4" aria-busy={busy} aria-labelledby={titleId}>
    <div><h3 id={titleId} ref={title} tabIndex={-1} className="section-heading">Studieplan för {props.schoolName}</h3>
      <p className="text-sm text-muted-foreground">{props.educationName}</p></div>
    {requiresMfa && <MfaStepUpNotice returnTo={props.returnTo} message="Studieplanen kräver verifiering med engångskod." />}
    {error && <p role="alert" className="validation-warning">{error}</p>}
    {notice && <output className="admin-notice">{notice}</output>}
    {uncertain && <div className="flex flex-wrap gap-2">
      <Button variant="outline" disabled={busy} onClick={recover}>Kontrollera sparandet</Button>
      {uncertain.checked && <Button disabled={busy} onClick={() => void send(uncertain.command)}>Försök spara igen</Button>}
    </div>}
    {busy && !read && <output>Hämtar studieplanen…</output>}
    {!read && !busy && !requiresMfa && <Button variant="outline" className="w-fit" onClick={() => void run(reload)}>Hämta aktuell version</Button>}
    {read && <>
      {!history && read.basisStatus !== 'unsupported' && <div className="rounded-lg border border-border p-3">
        <PupilSwedishSubject unitId={unitId} pupilId={pupilId} placementId={placementId} on={initialOn} groupRevision={groupRevision}
          disabled={!writable || disabled || periodsPending} returnTo={props.returnTo} onSessionLost={onSessionLost}
          onGroupChanged={() => void run(reload)} onRead={readSwedish} onSaved={row => { readSwedish(row); void run(reload); }} />
        {updateSwedish && <div className="mt-3 space-y-2"><p className="text-sm">Det bekräftade svenskämnet kan läggas in i elevens befintliga utkast.</p>
          {!!read.swedishLevels?.length && <ul className="grid gap-1 text-sm" aria-label="Nivåer som läggs in">
            {read.swedishLevels.map(level => <li key={`${level.subjectCode}-${level.itemCode}`}>{level.label} · {level.points} poäng</li>)}
          </ul>}
          <Button type="button" variant="outline" disabled={disabled || periodsPending} onClick={() => submit({ action: 'prepare_draft', payload: { dates: [], requireSharedSwedish: true } })}>Tillämpa svenskämnet på utkastet</Button></div>}
      </div>}
      <IssueList issues={contextIssues} snapshot={snapshot} onEdit={canEdit && !editor && !disabled && !periodsPending ? showEditor : undefined} />
      {read.current && read.draft && !history && <div className="flex flex-wrap gap-2">
        <Button variant={selected === 'current' ? 'secondary' : 'outline'} aria-pressed={selected === 'current'} disabled={disabled || periodsPending}
          onClick={() => { setSelected('current'); setEditor(false); setNotice(''); setIssues([]); }}>Gällande version</Button>
        <Button variant={selected === 'draft' ? 'secondary' : 'outline'} aria-pressed={selected === 'draft'} disabled={disabled || periodsPending}
          onClick={() => { setSelected('draft'); setEditor(false); setNotice(''); setIssues([]); }}>Visa utkast</Button>
      </div>}
      {history && <Button variant="outline" className="w-fit" onClick={() => setHistory(null)}>Till studieplanen</Button>}
      {!snapshot && <p className="empty-state">{history ? 'Ingen gällande version fanns på det datumet.' : 'Det finns ingen gällande studieplan på visat datum.'}</p>}
      {writable && !history && !canEdit && !read.draft && read.basisStatus !== 'unsupported' && <div>
        <Button disabled={disabled} onClick={() => submit({ action: 'prepare_draft', payload: { dates: [], ...(read.latestRevision === 0 ? { requireSharedSwedish: true } : {}) } })}>
          {read.latestRevision > 0 ? 'Bered utkast från senaste version' : 'Skapa utkast'}
        </Button>
      </div>}
      {snapshot && <>
        <div className="flex flex-wrap items-center gap-2">
          <span className={'status-badge' + (snapshot.state === 'current' && !history ? ' success' : '')}>{history ? 'Historik' : snapshot.state === 'current' ? 'Gällande' : 'Utkast'}</span>
          <span className="text-sm">Version {snapshot.revision}{snapshot.effectiveOn && ' · Gäller från ' + snapshot.effectiveOn}</span>
        </div>
        <dl className="mandate-facts">
          <div><dt>Studieväg</dt><dd>{snapshot.content.path.programCode}{snapshot.content.path.orientationCode && ' · ' + snapshot.content.path.orientationCode}</dd></div>
          {snapshot.content.path.apprenticeship && <div><dt>Utbildningsform</dt><dd>Lärlingsutbildning</dd></div>}
          {snapshot.content.path.specialVariantCode && <div><dt>Särskild variant</dt><dd>{snapshot.content.path.specialVariantCode}</dd></div>}
          {snapshot.content.compulsorySchoolSubjects?.length ? <div><dt>Grundskoleämnen</dt><dd>{snapshot.content.compulsorySchoolSubjects.map(s => s.label).join(', ')}</dd></div> : null}
          {snapshot.content.distanceTeaching.kind === 'applies' && <div><dt>Fjärrundervisning</dt><dd>{snapshot.content.distanceTeaching.minutes
            ? snapshot.content.distanceTeaching.minutes + ' minuter' : 'Omfattning behöver anges'}</dd></div>}
          {history && snapshot.content.dialogue && <div><dt>Elevdialog</dt><dd>{snapshot.content.dialogue.on}</dd></div>}
        </dl>
        {canEdit && !editor && <div className="flex flex-wrap gap-2">
          {canPublish && <Button ref={publishButton} disabled={disabled || periodsPending}
            onClick={() => { setEffectiveOn(firstEffectiveDate); setConfirm(true); }}>Gör gällande</Button>}
          <Button variant="outline" disabled={disabled || periodsPending} onClick={() => showEditor()}>Ändra övriga uppgifter</Button>
        </div>}
        {editor && canEdit
          ? <div className="grid min-w-0 gap-2" ref={editArea}><h4 ref={editTitle} tabIndex={-1} className="font-semibold">Ändra övriga uppgifter</h4>
            <StudyPlanEditor key={snapshot.revision} snapshot={snapshot} availableLevels={read.availableLevels}
              disabled={disabled} onSave={payload => submit({ action: 'prepare_draft', payload })} onCancel={() => setEditor(false)} /></div>
          : <>
            {snapshot.content.levels.length > 0 ? <LevelTable key={snapshot.planId + '/' + snapshot.state + '/' + (history?.on ?? '')}
              snapshot={snapshot} calendar={read.calendar ?? []} suggestions={read.dateSuggestions ?? []}
              schedule={history ? [] : read.schedule?.filter(item => item.revision === snapshot.revision) ?? []}
              uncovered={history ? [] : read.uncoveredSchedule?.filter(item => item.revision === snapshot.revision) ?? []}
              on={on} today={today} placementStartsOn={props.placementStartsOn} placementEndsOn={props.placementEndsOn}
              canEdit={Boolean(canEdit)} disabled={disabled} onPending={setPeriodsPending} onCheck={setScheduleReview}
              onSave={dates => snapshot.state === 'current' && read.canMakeCurrent
                ? submit({ action: 'update_planned_dates', payload: { dates } })
                : submit({ action: 'prepare_draft', payload: { dates } })}
              onActual={payload => submit({ action: 'record_actual', payload })} />
              : <p className="empty-state">Nivåerna kan visas när källunderlaget finns.</p>}
            {snapshot.content.choices.length > 0 && <details>
              <summary className="min-h-[var(--control-height)] cursor-pointer py-2 font-medium">Val i studieplanen</summary>
              <ul className="grid list-none gap-1 p-0 text-sm">{snapshot.content.choices.map(choice => <li key={choice.id}>
                {choice.label} · {choice.state === 'confirmed' ? 'Bekräftat' : choice.state === 'unresolved' ? 'Återstår' : 'Ej aktuellt'}
              </li>)}</ul>
            </details>}
            <Decisions snapshot={snapshot} on={on} canShowReference={read.canMakeCurrent} />
            {canEdit && read.canMakeCurrent && snapshot.content.levels.length > 0 && <details>
              <summary className="min-h-[var(--control-height)] cursor-pointer py-2 font-medium text-primary">Registrera beslut</summary>
              <StudyPlanDecisionForm levels={snapshot.content.levels} today={today} disabled={disabled || periodsPending}
                onRecord={decision => submit({ action: 'record_decision', payload: { decision } })} />
            </details>}
          </>}
      </>}
      {read.history.length > 0 && <div className="grid gap-2">
        <Button variant="outline" className="w-fit" aria-expanded={historyOpen} disabled={disabled || periodsPending} onClick={() => {
          setHistoryOpen(value => !value); if (historyOpen) setHistory(null);
        }}>{historyOpen ? 'Dölj historik' : 'Visa historik'}</Button>
        {historyOpen && <section className="grid gap-3">
          <h3 className="font-semibold">Versioner av studieplanen</h3>
          <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); if (!periodsPending) readHistory(historyOn); }}>
            <div><label htmlFor={historyDateId}>Visa vad som gällde den</label>
              <Input id={historyDateId} type="date" className="min-h-[var(--control-height)]" value={historyOn} onChange={event => setHistoryOn(event.target.value)} required /></div>
            <Button variant="outline" type="submit" disabled={disabled || periodsPending}>Läs på datum</Button>
          </form>
          <ul className="grid max-h-80 list-none gap-1 overflow-auto p-0">
            {read.history.map(version => <li key={version.revision} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>Version {version.revision} · {version.effectiveOn ? 'Gäller från ' + version.effectiveOn : 'Utkast'}</span>
              <Button variant="outline" disabled={disabled || periodsPending} onClick={() => readHistory(version.effectiveOn ?? historyOn, version.revision)}>Läs version {version.revision}</Button>
            </li>)}
          </ul>
        </section>}
      </div>}
      {snapshot && scheduleReview && <PupilStudyPlanSchedule scope={scope} on={initialOn} snapshot={snapshot}
        review={scheduleReview} returnTo={props.returnTo} onSessionLost={onSessionLost} fallbackFocus={() => title.current}
        onClose={changed => {
          setScheduleReview(null);
          if (changed) setGroupRevision(value => value + 1);
          void run(reload);
        }} />}
      <PupilStudyPlanImpact key={(read.current?.planId ?? 'ingen') + '/' + (read.current?.revision ?? 0)} scope={scope}
        initialOn={initialOn} placementStartsOn={props.placementStartsOn} placementEndsOn={props.placementEndsOn}
        returnTo={props.returnTo} disabled={disabled || periodsPending || editor || !!history || !writable}
        onChanged={() => { setGroupRevision(value => value + 1); void run(reload); }}
        onSessionLost={onSessionLost} onOpenClassChange={props.onOpenClassChange} />
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent className="pupil-register-dialog" initialFocus={cancel} finalFocus={() => publishButton.current ?? title.current}>
          <AlertDialogHeader><AlertDialogTitle>Gör studieplanen gällande</AlertDialogTitle>
            <AlertDialogDescription>Välj från vilket datum studieplanen ska gälla.</AlertDialogDescription></AlertDialogHeader>
          <form className="grid gap-3" onSubmit={event => {
            event.preventDefault();
            if (effectiveOn) { setConfirm(false); submit({ action: 'make_current', payload: { effectiveOn } }); }
          }}>
            <div><label htmlFor={publishDateId}>Gäller från</label>
              <Input id={publishDateId} type="date" className="min-h-[var(--control-height)]" required value={effectiveOn}
                min={props.placementStartsOn} max={props.placementEndsOn ?? undefined}
                onChange={event => setEffectiveOn(event.target.value)} /></div>
            <AlertDialogFooter>
              <AlertDialogCancel ref={cancel}>Avbryt</AlertDialogCancel>
              <Button disabled={disabled} type="submit">Bekräfta gällande</Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </>}
  </section>;
}
