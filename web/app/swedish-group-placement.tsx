'use client';

import { useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { api, ApiError } from '@/lib/server-client.ts';
import { parseStudyGroupRead, type StudyGroupRead } from '@/lib/study-group-contract.ts';
import {
  parseSwedishPlacementPreview, parseSwedishPlacementReceipt, type SwedishPlacementRequest,
  type SwedishPlacementRow, type SwedishPlacementPreview, type SwedishPlacementScope,
} from '@/lib/study-group-swedish-placement.ts';
import { useRequestDiscard, useUnsavedChanges } from '@/lib/unsaved-changes.tsx';
import MfaStepUpNotice from './mfa-step-up';

type Save = Extract<SwedishPlacementRequest, { action: 'save' }>;
type Level = SwedishPlacementScope['level'];
type Review = SwedishPlacementPreview & { read: StudyGroupRead };
type Props = { data: StudyGroupRead; initialOn: string; onClose: () => void; onSaved: (count: number, on: string) => void; onSessionLost: () => void };
const path = '/api/undervisningsgrupper/svenska';
const reason = {
  suggested: 'Föreslagen', placed: 'Redan placerad',
  choice_missing: 'Bekräfta svenskämne i Elevmottagande.',
  assessment_pending: 'Rektor behöver bekräfta målgruppen för SvA.',
  plan_unclear: 'Kontrollera nivå och period i studieplanen.',
  group_missing: 'Kontrollera att det finns en grupp för klassen, ämnet och perioden.',
  group_ambiguous: 'Flera grupper passar. Välj grupp manuellt.',
  conflict: 'Kontrollera elevens uppgifter och befintliga placeringar.',
} satisfies Record<SwedishPlacementRow['status'], string>;

function GroupTotals({ review, ids, selected, on }: { review: Review; ids: Set<string>; selected: Set<string>; on: string }) {
  const members = new Map<string, Set<string>>();
  for (const id of ids) members.set(id, new Set());
  for (const m of review.read.memberships) if (m.endsOn >= on) members.get(m.groupId)?.add(m.pupilId);
  const added = new Map<string, number>();
  for (const row of review.rows) if (row.groupId && selected.has(row.pupilId)) {
    added.set(row.groupId, (added.get(row.groupId) ?? 0) + 1);
  }
  return <ul className="grid gap-1" aria-label="Antal elever efter fördelning">{review.read.groups.filter(g => ids.has(g.id)).map(g => {
    const before = members.get(g.id)?.size ?? 0, after = before + (added.get(g.id) ?? 0);
    const { forecast, reservedSeats } = g.svenska ?? {};
    const seats = Math.max(forecast ?? 0, reservedSeats ?? 0, before);
    return <li key={g.id}><strong>{g.name}</strong> · {before} → {after} elever
      {forecast != null && ` · Prognos ${forecast}`}{reservedSeats && ` · ${reservedSeats} reserverade platser`}
      {after > seats && <span className="status-badge warning ml-2">Kontrollera salens storlek</span>}
    </li>;
  })}</ul>;
}

export default function SwedishGroupPlacement({ data, initialOn, onClose, onSaved, onSessionLost }: Props) {
  const id = useId(), running = useRef(false);
  const { unitId, schoolYear } = data;
  const min = `${schoolYear}-07-01`, max = `${schoolYear + 1}-06-30`;
  const sources = (data.svenskaSources ?? []).filter(source => source.groupIds.length);
  const levels = [...new Set(sources.map(source => source.level))].sort((a, b) => a - b);
  const classesFor = (level: Level) => sources.filter(s => s.level === level).map(s => s.classId);
  const [level, setLevel] = useState(levels[0]);
  const [classIds, setClassIds] = useState(() => classesFor(level));
  const [on, setOn] = useState(initialOn >= min && initialOn <= max ? initialOn : min);
  const [review, setReview] = useState<Review | null>(null);
  const [selected, setSelected] = useState(new Set<string>());
  const [busy, setBusy] = useState(false), [pending, setPending] = useState<Save | null>(null);
  const [error, setError] = useState(''), [mfa, setMfa] = useState(false);
  const requestDiscard = useRequestDiscard();
  useUnsavedChanges('svenska-fordelning', Boolean(pending));
  const close = async () => { if (!running.current && (!pending || await requestDiscard())) onClose(); };
  const names = new Map((review?.read ?? data).classes.map(c => [c.id, c.name]));
  const pupils = new Map(review?.read.pupils.map(p => [p.id, p.name]));
  const groups = new Map(review?.read.groups.map(g => [g.id, g.name]));
  const groupIds = new Set(review?.read.svenskaSources?.filter(s => s.level === level && classIds.includes(s.classId)).flatMap(s => s.groupIds));
  const rows = [...(review?.rows ?? [])].sort((a, b) =>
    (names.get(a.classId) ?? '').localeCompare(names.get(b.classId) ?? '', 'sv')
    || (pupils.get(a.pupilId) ?? '').localeCompare(pupils.get(b.pupilId) ?? '', 'sv'));
  const suggestions = rows.filter(row => row.status === 'suggested');
  const placed = rows.filter(row => row.status === 'placed');
  const followUp = rows.filter(row => !row.groupId);
  const scope = { unitId, schoolYear, level, classIds, on };

  async function submit(request: SwedishPlacementRequest) {
    if (running.current) return;
    running.current = true;
    setBusy(true); setError(''); setMfa(false);
    if (request.action === 'save') setPending(request);
    try {
      const result = await api.post(path, request);
      if (request.action === 'preview') {
        const preview = parseSwedishPlacementPreview(result);
        const school = { unitId, schoolYear };
        const read = parseStudyGroupRead(await api.post('/api/undervisningsgrupper/lasa', school), school);
        const pupilIds = new Set(read.pupils.map(p => p.id));
        const activeGroups = new Set(read.groups.filter(g => g.active && g.svenska).map(g => g.id));
        if (preview.rows.some(row => !pupilIds.has(row.pupilId) || !request.classIds.includes(row.classId)
          || row.groupId && !activeGroups.has(row.groupId))) {
          setError('Elevlistan eller grupperna har ändrats. Hämta aktuellt läge och granska igen.');
          return;
        }
        setReview({ ...preview, read });
        setSelected(new Set(preview.rows.filter(r => r.status === 'suggested').map(r => r.pupilId)));
      } else {
        const receipt = parseSwedishPlacementReceipt(result);
        if (receipt.commandId !== request.commandId || receipt.pupilIds.length !== request.pupilIds.length
          || receipt.pupilIds.some(id => !request.pupilIds.includes(id))) throw new Error();
        setPending(null);
        onSaved(receipt.pupilIds.length, request.on);
      }
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) { onSessionLost(); return; }
      if (caught instanceof ApiError && caught.status >= 400 && caught.status < 500) {
        setPending(null);
        if (caught.code === 'mfa_required') { setMfa(true); return; }
        setReview(null);
        setError(caught.status === 409 ? 'Underlaget har ändrats. Hämta ett nytt förslag och granska det igen.'
          : caught.status === 403 ? 'Ditt uppdrag tillåter inte den här åtgärden.'
          : 'Kontrollera datum och klassurval och hämta ett nytt förslag.');
      } else setError(request.action === 'save' ? 'Sparandet kunde inte bekräftas. Kontrollera sparstatus.' : 'Förslaget kunde inte hämtas. Försök igen.');
    } finally { running.current = false; setBusy(false); }
  }

  function detail(row: SwedishPlacementRow) {
    return <span><strong>{pupils.get(row.pupilId)}</strong> · {names.get(row.classId)}
      {row.subject && (row.subject === 'SVEN' ? ' · Svenska' : ' · SvA')}
      {row.source && (row.source === 'plan' ? ' · Studieplan' : row.groupId ? ' · Bekräftat val' : ' · Elevmottagande')}
      <small>{row.groupId ? `${groups.get(row.groupId)} · ${row.startsOn} – ${row.endsOn}` : reason[row.status]}</small>
    </span>;
  }
  const locked = busy || !!pending;
  return <Dialog open onOpenChange={open => { if (!open) void close(); }}>
    <DialogContent className="valplan-workspace max-h-[90dvh] overflow-y-auto sm:max-w-3xl" showCloseButton={false}>
      <DialogTitle>Fördela elever i Svenska/SvA</DialogTitle>
      <DialogDescription>Förslaget utgår från varje elevs studieplan eller, före första planen, bekräftat svenskämne. Endast markerade elever läggs till. Studieplaner och befintliga placeringar är oförändrade.</DialogDescription>
      {!review ? <form className="grid min-w-0 gap-4" onSubmit={event => { event.preventDefault(); void submit({ action: 'preview', ...scope }); }}>
        <fieldset className="grid min-w-0 gap-3" disabled={busy}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1"><label htmlFor={`${id}-level`}>Nivå</label>
              <NativeSelect id={`${id}-level`} className="[&_select]:bg-none" value={level} onChange={event => {
                const next = Number(event.target.value) as Level;
                setLevel(next); setClassIds(classesFor(next));
              }}>{levels.map(value => <NativeSelectOption key={value} value={value}>Nivå {value}</NativeSelectOption>)}</NativeSelect>
            </div>
            <div className="protected-date-field"><label htmlFor={`${id}-on`}>Tidigaste start</label>
              <DatePicker id={`${id}-on`} value={on} min={min} max={max} required onValueChange={setOn}/>
            </div>
          </div>
          <fieldset className="grid gap-1"><legend className="font-semibold">Klasser med planerade grupper</legend>
            {classesFor(level).map(classId => <label key={classId} className="valplan-check">
              <input type="checkbox" checked={classIds.includes(classId)} onChange={event => setClassIds(event.target.checked ? [...classIds, classId] : classIds.filter(value => value !== classId))}/>
              <span>{names.get(classId)}</span>
            </label>)}
          </fieldset>
          <div className="valplan-actions"><Button type="submit" disabled={!classIds.length || classIds.length > 500 || !on}>Hämta förslag</Button></div>
        </fieldset>
      </form> : <>
        <p>Nivå {level} · {classIds.map(id => names.get(id)).join(', ')} · Från {on}</p>
        <output className="valplan-notice">Förslag {suggestions.length} · Redan placerade {placed.length} · Att följa upp {followUp.length}</output>
        <h3 className="section-heading">Elever före och efter fördelningen</h3>
        <GroupTotals review={review} ids={groupIds} selected={selected} on={on}/>
        {!rows.length && <p className="empty-state">Inga elever i de valda klasserna under perioden.</p>}
        {!!suggestions.length && <fieldset className="grid min-w-0 gap-2" disabled={locked}>
          <legend className="font-semibold">Föreslagna placeringar</legend>
          <label className="valplan-check"><input type="checkbox" checked={selected.size === suggestions.length}
            onChange={event => setSelected(new Set(event.target.checked ? suggestions.map(r => r.pupilId) : []))}/><span>Markera alla förslag</span></label>
          <div className="max-h-72 overflow-y-auto">{suggestions.map(row => <label key={row.pupilId} className="valplan-check">
            <input type="checkbox" checked={selected.has(row.pupilId)} onChange={event => {
              const next = new Set(selected);
              if (event.target.checked) next.add(row.pupilId); else next.delete(row.pupilId);
              setSelected(next);
            }}/>{detail(row)}
          </label>)}</div>
          {selected.size > 500 && <p className="validation-warning">Välj högst 500 elever per sparande.</p>}
        </fieldset>}
        {!!followUp.length && <section><h3 className="section-heading">Att följa upp</h3>
          <ul>{followUp.map(row => <li className="valplan-check" key={row.pupilId}>{detail(row)}</li>)}</ul>
        </section>}
        {!!placed.length && <details><summary>Redan placerade ({placed.length})</summary>
          <ul>{placed.map(row => <li className="valplan-check" key={row.pupilId}>{detail(row)}</li>)}</ul>
        </details>}
      </>}
      {busy && <output>{pending ? 'Sparar placeringar…' : 'Hämtar förslag…'}</output>}
      {mfa && <MfaStepUpNotice message="Verifiera inloggningen för att fortsätta."/>}
      {error && <div className="valplan-alert" role="alert">{error}</div>}
      <div className="valplan-actions">
        {pending ? <Button disabled={busy} onClick={() => void submit(pending)}>Kontrollera sparstatus</Button>
          : review && !!suggestions.length && <Button disabled={locked || !selected.size || selected.size > 500} onClick={() => void submit({
            ...scope, action: 'save', commandId: crypto.randomUUID(), previewToken: review.previewToken, pupilIds: [...selected],
          })}>Placera valda elever ({selected.size})</Button>}
        {review && <Button variant="outline" disabled={locked} onClick={() => { setReview(null); setError(''); }}>Ändra urval</Button>}
        <Button variant="outline" disabled={busy} onClick={() => void close()}>Stäng</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
