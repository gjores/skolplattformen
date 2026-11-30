'use client';

import { useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { STUDY_PLAN_ROW_EDIT_LIMIT, type StudyPlanActualEdit, type StudyPlanCalendarYear, type StudyPlanDateEdit, type StudyPlanEvent } from '@/lib/study-plan-contract.ts';
import { studyPlanDate, studyPlanUuid, type PlannedStudyDate, type StudyPlanAttempt, type StudyPlanLevel } from '@/lib/study-plan-model.ts';
import { parseStudyPlanPeriodEdit, StudyPlanDateFields, studyPlanPeriodValues, type StudyPlanPeriodEdit } from './pupil-study-plan-fields';

export type StudyPlanBatchRow = { key: string; label: string; level: StudyPlanLevel; attempt: StudyPlanAttempt };

type Change = 'planned' | StudyPlanEvent['kind'];
type PlannedEdge = 'start' | 'end' | 'both';
type Preview<T> = {
  key: string;
  label: string;
  before: string;
  after?: string;
  problem?: string;
  edit?: T;
};

const selectStyle = 'min-w-0 w-full [&>select]:min-h-[var(--control-height)] [&>select]:text-base sm:[&>select]:text-sm';
const eventLabels = { started: 'Faktisk start', completed: 'Faktiskt avslut', interrupted: 'Avbrott' } as const;
const sourceLabels = { school_record: 'Skolans registrering', previous_school: 'Tidigare skola' } as const;

function dateLabel(value: PlannedStudyDate) {
  if (!value) return 'Ej planerat';
  return value.kind === 'day' ? value.date : value.term + ' ' + (value.schoolYear + Number(value.term === 'VT'));
}

function periodText(start: PlannedStudyDate, end: PlannedStudyDate, field: PlannedEdge) {
  if (field === 'start') return dateLabel(start);
  if (field === 'end') return dateLabel(end);
  return dateLabel(start) + ' – ' + dateLabel(end);
}

function plannedPreview(row: StudyPlanBatchRow, field: PlannedEdge, value: StudyPlanPeriodEdit, ready: boolean): Preview<StudyPlanDateEdit> {
  const { key, label, level, attempt } = row;
  const before = periodText(attempt.plannedStart, attempt.plannedEnd, field);
  if (!ready) return { key, label, before };
  const previous = studyPlanPeriodValues(attempt);
  try {
    const dates = parseStudyPlanPeriodEdit({
      start: field === 'end' ? previous.start : value.start,
      end: field === 'start' ? previous.end : value.end,
    });
    const after = periodText(dates.plannedStart, dates.plannedEnd, field);
    return { key, label, before, after, edit: before !== after ? { levelId: level.id, attemptId: attempt.id, ...dates } : undefined };
  } catch {
    return { key, label, before, problem: 'Starten måste ligga före eller på slutdagen. Kontrollera också datum och termin.' };
  }
}

function actualPreview(row: StudyPlanBatchRow, kind: StudyPlanEvent['kind'], date: string,
  source: StudyPlanEvent['source']['kind'], reference: string, ready: boolean): Preview<StudyPlanBatchRow> {
  const { key, label, attempt } = row;
  const { start, end, certainty } = attempt.actual;
  const previous = kind === 'started' ? start : end;
  const before = previous
    ? (kind !== 'started' && end ? eventLabels[end.kind] + ' · ' : '') + previous.on + ' · ' + sourceLabels[previous.source.kind]
    : 'Uppgift saknas';
  if (!ready) return { key, label, before };
  if (kind === 'started' && end && end.on < date) return { key, label, before, problem: 'Det registrerade avslutet ligger före den nya starten.' };
  if (kind !== 'started' && !start && certainty === 'recorded') return { key, label, before, problem: 'Faktisk start behöver registreras först.' };
  if (kind !== 'started' && start && date < start.on) return { key, label, before, problem: 'Det nya avslutet ligger före den registrerade starten.' };
  const unchanged = previous?.on === date && previous.source.kind === source
    && (kind === 'started' || end?.kind === kind) && (source === 'school_record' || previous.source.id === reference);
  const after = date + ' · ' + sourceLabels[source];
  return { key, label, before, after, edit: unchanged ? undefined : row };
}

export function StudyPlanBatchDialog({ rows, calendar, today, placementStartsOn, placementEndsOn, disabled,
  onClose, onApplyDates, onRecordActual, returnFocus }: {
  rows: readonly StudyPlanBatchRow[];
  calendar: readonly StudyPlanCalendarYear[];
  today: string;
  on: string;
  placementStartsOn: string;
  placementEndsOn?: string | null;
  disabled: boolean;
  onClose: () => void;
  onApplyDates: (dates: StudyPlanDateEdit[]) => void;
  onRecordActual: (events: StudyPlanActualEdit[]) => void;
  returnFocus?: HTMLElement | null;
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [change, setChange] = useState<Change>('planned');
  const [field, setField] = useState<PlannedEdge>('start');
  const [period, setPeriod] = useState<StudyPlanPeriodEdit>(() => {
    const blank = studyPlanPeriodValues({ plannedStart: null, plannedEnd: null });
    return { start: { ...blank.start, precision: 'term' }, end: { ...blank.end, precision: 'term' } };
  });
  const [date, setDate] = useState('');
  const [source, setSource] = useState<StudyPlanEvent['source']['kind']>('school_record');
  const [reference, setReference] = useState('');
  const earliest = source === 'school_record' ? placementStartsOn : undefined;
  const latest = source === 'school_record' && placementEndsOn && placementEndsOn < today ? placementEndsOn : today;
  let ready = false;
  try {
    if (change === 'planned') {
      const blank = studyPlanPeriodValues({ plannedStart: null, plannedEnd: null });
      parseStudyPlanPeriodEdit({ start: field === 'end' ? blank.start : period.start, end: field === 'start' ? blank.end : period.end });
      ready = true;
    } else {
      studyPlanDate(date);
      if (source === 'previous_school') studyPlanUuid(reference.trim());
      ready = date <= latest && (!earliest || date >= earliest);
    }
  } catch { /* Granska först när formulärets datum och eventuell källreferens är giltiga. */ }
  const planned = change === 'planned' ? rows.map(row => plannedPreview(row, field, period, ready)) : [];
  const actual = change !== 'planned' ? rows.map(row => actualPreview(row, change, date, source, reference.trim(), ready)) : [];
  const preview = change === 'planned' ? planned : actual;
  const count = preview.filter(row => row.edit).length;
  const hasProblem = preview.some(row => row.problem);
  const tooMany = count > STUDY_PLAN_ROW_EDIT_LIMIT;

  function apply() {
    if (!count || hasProblem || tooMany || disabled) return;
    if (change === 'planned') onApplyDates(planned.flatMap(row => row.edit ? [row.edit] : []));
    else onRecordActual(actual.flatMap(({ edit }) => edit ? [{
      levelId: edit.level.id, attemptId: edit.attempt.id,
      event: { kind: change, on: date, source: { kind: source, id: source === 'previous_school' ? reference.trim() : crypto.randomUUID() } },
    }] : []));
  }

  return <Dialog open onOpenChange={open => { if (!open && !disabled) onClose(); }}>
    <DialogContent className="@container/study-plan max-h-[90dvh] min-w-0 overflow-y-auto sm:max-w-2xl"
      initialFocus={heading} finalFocus={() => returnFocus?.isConnected ? returnFocus : true} showCloseButton={false}>
      <DialogTitle ref={heading} tabIndex={-1}>Ändra markerade rader</DialogTitle>
      <DialogDescription>{rows.length} markerade rader i elevens studieplan.</DialogDescription>
      <div className="grid min-w-0 gap-2">
        <Label htmlFor={id + '-change'}>Uppgift att ändra</Label>
        <NativeSelect id={id + '-change'} className={selectStyle} value={change} disabled={disabled}
          onChange={event => setChange(event.target.value as Change)}>
          <NativeSelectOption value="planned">Planerade datum</NativeSelectOption>
          <NativeSelectOption value="started">Faktisk start</NativeSelectOption>
          <NativeSelectOption value="completed">Faktiskt avslut</NativeSelectOption>
          <NativeSelectOption value="interrupted">Avbrott</NativeSelectOption>
        </NativeSelect>
      </div>
      {change === 'planned' ? <>
        <div className="grid min-w-0 gap-2">
          <Label htmlFor={id + '-field'}>Planerade datum som ändras</Label>
          <NativeSelect id={id + '-field'} className={selectStyle} value={field} disabled={disabled}
            onChange={event => setField(event.target.value as PlannedEdge)}>
            <NativeSelectOption value="start">Start</NativeSelectOption>
            <NativeSelectOption value="end">Slut</NativeSelectOption>
            <NativeSelectOption value="both">Start och slut</NativeSelectOption>
          </NativeSelect>
        </div>
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          {field !== 'end' && <StudyPlanDateFields edge="start" value={period.start} calendar={calendar} disabled={disabled}
            onChange={start => setPeriod(previous => ({ ...previous, start }))} />}
          {field !== 'start' && <StudyPlanDateFields edge="end" value={period.end} calendar={calendar} disabled={disabled}
            onChange={end => setPeriod(previous => ({ ...previous, end }))} />}
        </div>
      </> : <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <div className="grid min-w-0 gap-2">
          <Label htmlFor={id + '-date'}>Datum för studiehändelse</Label>
          <DatePicker id={id + '-date'} value={date} min={earliest} max={latest} disabled={disabled} required onValueChange={setDate} />
        </div>
        <div className="grid min-w-0 gap-2">
          <Label htmlFor={id + '-source'}>Uppgiftskälla</Label>
          <NativeSelect id={id + '-source'} className={selectStyle} value={source} disabled={disabled}
            onChange={event => setSource(event.target.value as StudyPlanEvent['source']['kind'])}>
            <NativeSelectOption value="school_record">Skolans registrering</NativeSelectOption>
            <NativeSelectOption value="previous_school">Tidigare skola</NativeSelectOption>
          </NativeSelect>
        </div>
        {source === 'previous_school' && <div className="grid min-w-0 gap-2">
          <Label htmlFor={id + '-reference'}>Källreferens (UUID)</Label>
          <Input id={id + '-reference'} className="min-h-[var(--control-height)]" value={reference} maxLength={36}
            disabled={disabled} spellCheck={false} onChange={event => setReference(event.target.value)} />
        </div>}
      </div>}
      <div className="grid min-w-0 gap-2">
        <h3 id={id + '-review'} className="font-semibold">Granska markerade rader</h3>
        <ul aria-labelledby={id + '-review'} className="max-h-56 min-w-0 divide-y divide-border overflow-y-auto rounded-lg border border-border">
          {preview.map(row => <li key={row.key} className="min-w-0 space-y-1 p-2 wrap-anywhere">
            <p className="font-medium">{row.label}</p>
            <p>Före · {row.before}</p>
            {row.after && <p>{row.edit ? 'Efter · ' + row.after : 'Oförändrad'}</p>}
            {row.problem && <p className="text-destructive">{row.problem}</p>}
          </li>)}
        </ul>
      </div>
      {tooMany && <p className="validation-warning" role="alert">Välj högst {STUDY_PLAN_ROW_EDIT_LIMIT} ändringar per sparande.</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" className="min-h-[var(--control-height)] max-w-full whitespace-normal"
          disabled={disabled || !count || hasProblem || tooMany} onClick={apply}>
          {change === 'planned' ? 'Lägg in planerade datum' : 'Spara studiehändelser'}
        </Button>
        <Button type="button" variant="outline" className="min-h-[var(--control-height)]" disabled={disabled} onClick={onClose}>Avbryt</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
