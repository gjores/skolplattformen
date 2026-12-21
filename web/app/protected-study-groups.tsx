'use client';

import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { api, ApiError } from '@/lib/server-client.ts';
import { useUnsavedChanges } from '@/lib/unsaved-changes.tsx';
import artifact from '@/lib/programplan-catalog.generated.json';
import type { ProgramplanCatalog } from '@/lib/programplan-catalog.ts';
import { gyGradeLevels, type CatalogLevel } from '@/lib/catalog-levels.ts';
import { formatTimplanMinutes, parseTimplanMinuteInput } from '@/lib/timplan-time.ts';
import { planningYearLabel } from '@/lib/planning-year-model.ts';
import { distributeStudyGroupMembers, type StudyGroup, type StudyGroupMembership } from '@/lib/study-group-model.ts';
import { parseStudyGroupCommand, parseStudyGroupRead, parseStudyGroupReply, type StudyGroupCommand, type StudyGroupPayload, type StudyGroupRead } from '@/lib/study-group-contract.ts';
import CatalogLevelSearch from './catalog-level-search';
import LegacyBlockRetirement from './legacy-block-retirement';
import MfaStepUpNotice from './mfa-step-up';
import { studyGroupFinishMembership } from './study-group-member-dialog';
import SwedishGroupOrganization from './swedish-group-organization';
import SwedishGroupPlacement from './swedish-group-placement';
import './valplaner.css';

export { default as StudyGroupMemberDialog } from './study-group-member-dialog';
export type { StudyGroupMemberTarget } from './study-group-member-dialog';

const catalog = artifact as ProgramplanCatalog;
const SOURCE: Record<StudyGroupMembership['source'], string> = { class: 'Från klass', choice: 'Från val', manual: 'Manuell' };
const ORIGIN: Record<StudyGroup['origin']['kind'], string> = { valplan: 'Från valbart block', classes: 'Från klasser', manual: 'Manuell' };
const REASON: Record<string, string> = {
  study_group_pupil_not_placed: 'Eleven har ingen placering på skolan under hela perioden. Justera datum eller placering.',
  study_group_member_period: 'Datumet ligger utanför gruppens eller medlemskapets period.',
  study_group_member_overlap: 'Eleven finns redan i en parallell grupp den perioden.',
  study_group_in_use: 'Gruppen har pågående eller kommande medlemmar. Flytta eller avsluta dem först.',
  study_group_period: 'Perioden måste ligga inom läsåret.',
  study_group_class: 'Välj minst en klass.',
  study_group_valplan_course: 'Tiden måste vara samma som kursens tid i blocket. Ändra tiden där.',
  study_group_revision_conflict: 'Någon annan har ändrat gruppen. Hämta aktuellt läge.',
  study_group_swedish_class_period: 'Eleven behöver tillhöra en av gruppens klasser under hela perioden. Kontrollera datum och klasstillhörighet.',
  study_group_swedish_edit: 'Öppna Ändra organisation för att ändra den här gruppen.',
};
function message(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.reason && REASON[error.reason]) return REASON[error.reason];
    if (error.status === 409) return 'Underlaget har ändrats. Hämta aktuellt läge och granska ändringen igen.';
    if (error.status === 403) return 'Ditt uppdrag tillåter inte den här åtgärden.';
    if (error.status === 400) return 'Kontrollera uppgifterna. Ändringen kunde inte sparas.';
  }
  return 'Sparandet kunde inte bekräftas. Kontrollera sparstatus innan du försöker igen.';
}
const courseKey = (g: StudyGroup) => g.course ? `${g.course.subjectCode}:${g.course.itemCode}:${g.course.languageCode ?? ''}` : '';
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' });
const levelLabel = (level: CatalogLevel) => `${level.subjectName} – ${level.itemName.toLocaleLowerCase('sv')}`;
const clamp = (date: string, group: StudyGroup) => date < group.startsOn ? group.startsOn : date > group.endsOn ? group.endsOn : date;
type Draft = { id: string; revision: number; name: string; startsOn: string; endsOn: string; ht: string; vt: string; classIds: string[]; level: CatalogLevel | null; parallelSetId: string; base: StudyGroup | null; fetchPupils: boolean };

type Props = { initialGroupId?: string; initialOn?: string; unitId: string | null; schoolYear: number; scopeKey: string; onSessionLost: () => void };
export default function ProtectedStudyGroups(props: Props) {
  if (!props.unitId) return <section className="valplan-workspace"><div className="page-heading"><div><h1>Undervisningsgrupper<span className="heading-dot">.</span></h1></div></div><p className="empty-state">Välj en skola för att se läsårets grupper.</p></section>;
  return <Workspace key={`${props.scopeKey}-${props.unitId}-${props.schoolYear}`} {...props} unitId={props.unitId}/>;
}
function Workspace({ initialGroupId, initialOn, unitId, schoolYear, onSessionLost }: Props & { unitId: string }) {
  const heading = useId();
  const [data, setData] = useState<StudyGroupRead | null>(null), [loadError, setLoadError] = useState(false), [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null), [mfa, setMfa] = useState(false), [pending, setPending] = useState<StudyGroupCommand | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null), [on, setOn] = useState(today), [adding, setAdding] = useState<string | null>(null), [courseFilter, setCourseFilter] = useState('');
  const [pickedPupils, setPickedPupils] = useState<string[]>([]);
  const [swedishOrganization, setSwedishOrganization] = useState<{ groupId?: string; trigger: HTMLButtonElement } | null>(null);
  const [placementTrigger, setPlacementTrigger] = useState<HTMLButtonElement | null>(null);
  const [fromSchedule] = useState(() => {
    if (initialGroupId) return { groupId: initialGroupId, date: initialOn ?? today() };
    if (typeof window === 'undefined') return null;
    const query = new URLSearchParams(window.location.search);
    if (query.get('fran') !== 'schemakontroll' || query.get('vy') !== 'undervisningsgrupper'
      || query.get('planeringsskola') !== unitId || query.get('planeringslasar') !== String(schoolYear)) return null;
    return { groupId: query.get('grupp'), date: query.get('datum') };
  });
  const scheduleGroup = useRef<HTMLHeadingElement>(null);
  const focusGroup = data?.groups.find(g => g.active && g.id === fromSchedule?.groupId);
  useEffect(() => {
    if (!focusGroup?.id) return;
    const frame = requestAnimationFrame(() => {
      scheduleGroup.current?.focus({ preventScroll: true });
      scheduleGroup.current?.scrollIntoView({ block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusGroup?.id]);
  useUnsavedChanges(`navigation-block:study-groups-${unitId}-${schoolYear}`, busy || pending !== null);
  useUnsavedChanges(`study-groups-${unitId}-${schoolYear}`, busy || pending !== null || draft !== null || pickedPupils.length > 0);
  const scope = useMemo(() => ({ unitId, schoolYear }), [unitId, schoolYear]);
  const failedRead = useEffectEvent((caught: unknown) => { if (caught instanceof ApiError && caught.status === 401) onSessionLost(); else setLoadError(true); });
  useEffect(() => {
    const controller = new AbortController();
    api.post('/api/undervisningsgrupper/lasa', scope, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      const read = parseStudyGroupRead(value, scope);
      const group = read.groups.find(g => g.active && g.id === fromSchedule?.groupId);
      const date = fromSchedule?.date;
      if (group && date && /^\d{4}-\d{2}-\d{2}$/u.test(date) && date >= group.startsOn && date <= group.endsOn
        && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date) setOn(date);
      setData(read);
      setLoadError(false);
    }).catch(caught => { if (!controller.signal.aborted) failedRead(caught); });
    return () => controller.abort();
  }, [scope, fromSchedule]);
  async function refresh() { setError(null); setPending(null); try { setData(parseStudyGroupRead(await api.post('/api/undervisningsgrupper/lasa', scope), scope)); setLoadError(false); } catch (caught) { if (caught instanceof ApiError && caught.status === 401) onSessionLost(); else setLoadError(true); } }
  const command = (action: StudyGroupPayload['action'], payload: unknown) => parseStudyGroupCommand({ contractVersion: 'study_group_v1', commandId: crypto.randomUUID(), action, ...scope, payload });
  /** The same command id is resent after a lost answer, so the database replays instead of acting twice. */
  async function send(value: StudyGroupCommand, done: string): Promise<boolean> {
    setBusy(true); setError(null); setNotice(null); setMfa(false); setPending(value);
    try {
      const reply = parseStudyGroupReply(await api.post('/api/undervisningsgrupper/kommando', value), value);
      setData(reply.read); setPending(null); setNotice(done);
      if (value.action === 'add_members' && pickedPupils.length) { setPickedPupils([]); setAdding(null); }
      return true;
    }
    catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) { onSessionLost(); return false; }
      if (caught instanceof ApiError && caught.code === 'mfa_required') { setPending(null); setMfa(true); setError('Verifiera inloggningen för att fortsätta.'); return false; }
      if (caught instanceof ApiError) setPending(null);
      setError(message(caught)); return false;
    } finally { setBusy(false); }
  }

  const groups = useMemo(() => data?.groups.filter(g => g.active) ?? [], [data]);
  const sets = useMemo(() => { const map = new Map<string, StudyGroup[]>(); for (const g of groups) map.set(g.parallelSetId, [...(map.get(g.parallelSetId) ?? []), g]); return [...map.values()]; }, [groups]);
  const courseOptions = useMemo(() => [...new Map(groups.filter(g => g.course).map(g => [courseKey(g), g.course!.itemCode + (g.course!.languageCode ? ` ${g.course!.languageCode}` : '')])).entries()], [groups]);
  const shownSets = sets.filter(set => !courseFilter || courseKey(set[0]) === courseFilter);
  const levels = useMemo(() => gyGradeLevels(catalog, `${schoolYear}-07-01`, code => code !== 'MODE'), [schoolYear]);
  const memberships = (g: StudyGroup) => data?.memberships.filter(m => m.groupId === g.id) ?? [];
  const pupilName = (id: string) => data?.pupils.find(p => p.id === id)?.name ?? 'Elev';
  const classNames = (ids: string[]) => ids.map(id => data?.classes.find(c => c.id === id)?.name).filter(Boolean).join(', ');
  const current = (m: StudyGroupMembership) => m.endsOn >= on;
  function closeSwedishOrganization() {
    const trigger = swedishOrganization?.trigger;
    setSwedishOrganization(null);
    requestAnimationFrame(() => trigger?.focus());
  }
  function closePlacement() {
    setPlacementTrigger(null);
    requestAnimationFrame(() => placementTrigger?.focus());
  }

  function newGroup() {
    setError(null); setNotice(null); setDraft({ id: crypto.randomUUID(), revision: 0, name: '', startsOn: `${schoolYear}-07-01`, endsOn: `${schoolYear + 1}-06-30`, ht: '', vt: '', classIds: [], level: null, parallelSetId: crypto.randomUUID(), base: null, fetchPupils: true });
  }
  function parallel(set: StudyGroup[]) {
    const g = set[0]; setError(null); setNotice(null);
    setDraft({ id: crypto.randomUUID(), revision: 0, name: `${g.name} ${set.length + 1}`, startsOn: g.startsOn, endsOn: g.endsOn, ht: formatTimplanMinutes(g.minutesHt), vt: formatTimplanMinutes(g.minutesVt), classIds: g.classIds, level: null, parallelSetId: g.parallelSetId, base: g, fetchPupils: false });
  }
  function change(g: StudyGroup) {
    setError(null); setNotice(null);
    setDraft({ id: g.id, revision: g.revision, name: g.name, startsOn: g.startsOn, endsOn: g.endsOn, ht: formatTimplanMinutes(g.minutesHt), vt: formatTimplanMinutes(g.minutesVt), classIds: g.classIds, level: null, parallelSetId: g.parallelSetId, base: g, fetchPupils: false });
  }
  async function save() {
    if (!draft) return;
    const ht = parseTimplanMinuteInput(draft.ht), vt = parseTimplanMinuteInput(draft.vt);
    if (!draft.name.trim() || ht === undefined || vt === undefined) { setError('Ange namn och undervisningstid i timmar, till exempel 40 eller 39:30.'); return; }
    const course = draft.base?.course ?? (draft.level ? { subjectCode: draft.level.subjectCode, subjectVersion: draft.level.subjectVersion, itemCode: draft.level.itemCode, points: draft.level.points, languageCode: null } : null);
    const origin = draft.base?.origin ?? (draft.classIds.length ? { kind: 'classes' } : { kind: 'manual' });
    const ok = await send(command('save_group', { id: draft.id, expectedRevision: draft.revision, name: draft.name.trim(), startsOn: draft.startsOn, endsOn: draft.endsOn, course, minutesHt: ht ?? 0, minutesVt: vt ?? 0, parallelSetId: draft.parallelSetId, classIds: draft.classIds, origin }), 'Gruppen är sparad.');
    if (!ok) return;
    const pupils = draft.fetchPupils ? (data?.pupils.filter(p => p.classIds.some(id => draft.classIds.includes(id))) ?? []) : [];
    const groupId = draft.id, startsOn = clamp(on, { startsOn: draft.startsOn, endsOn: draft.endsOn } as StudyGroup), endsOn = draft.endsOn;
    setDraft(null);
    if (pupils.length) await send(command('add_members', { groupId, members: pupils.map(p => ({ pupilId: p.id, startsOn, endsOn, source: 'class', sourceRef: null })) }), `Gruppen är sparad och ${pupils.length} elever är tillagda.`);
  }
  async function distribute(set: StudyGroup[]) {
    const ids = new Set(set.flatMap(g => g.classIds)), date = clamp(on, set[0]);
    const pupils = (data?.pupils ?? []).filter(p => p.classIds.some(id => ids.has(id))).map(p => p.id);
    const drafts = distributeStudyGroupMembers(set, data!.memberships, pupils, date, 'class');
    if (!drafts.length) { setNotice('Alla elever i gruppernas klasser har redan en plats.'); return; }
    for (const g of set) { const own = drafts.filter(d => d.groupId === g.id); if (own.length && !await send(command('add_members', { groupId: g.id, members: own.map(({ pupilId, startsOn, endsOn, source, sourceRef }) => ({ pupilId, startsOn, endsOn, source, sourceRef })) }), `${drafts.length} elever är fördelade.`)) return; }
  }
  function endMember(m: StudyGroupMembership) {
    const finish = studyGroupFinishMembership(scope, m, on);
    return send(finish, finish.action === 'cancel_member' ? `${pupilName(m.pupilId)} är borttagen ur gruppen.` : `Medlemskapet för ${pupilName(m.pupilId)} avslutas ${on}.`);
  }
  async function addPupils(group: StudyGroup, pupilIds: string[]) {
    const startsOn = clamp(on, group);
    return send(command('add_members', { groupId: group.id, members: pupilIds.map(pupilId => ({ pupilId, startsOn, endsOn: group.endsOn, source: 'manual', sourceRef: null })) }),
      pupilIds.length === 1 ? `${pupilName(pupilIds[0])} är tillagd.` : `${pupilIds.length} elever är tillagda.`);
  }

  return <section className="valplan-workspace" aria-labelledby={heading}>
    <div className="page-heading"><div><p className="eyebrow">LÄSÅR {planningYearLabel(schoolYear)}</p><h1 id={heading}>Undervisningsgrupper<span className="heading-dot">.</span></h1>
      <p className="page-subtitle">Grupper för undervisning i en kurs. Elevernas klass ändras inte. Grupperna är behov i tjänstefördelningen.</p></div></div>
    {loadError && <div className="valplan-alert" role="alert"><p>Grupperna kunde inte hämtas.</p><Button variant="outline" onClick={() => void refresh()}>Försök igen</Button></div>}
    {!data && !loadError && <p className="valplan-muted">Hämtar grupper…</p>}
    {data && <>
      {fromSchedule && !focusGroup && <p className="validation-warning">{initialGroupId ? 'Den valda gruppen finns inte längre i underlaget. Gå tillbaka och kontrollera uppgifterna igen.' : 'Gruppen från schemakontrollen finns inte längre i det aktuella underlaget. Kontrollera grupperna och läs in schemat igen.'}</p>}
      <div className="valplan-card">
        <div className="valplan-open">
          <div className="protected-date-field"><label htmlFor={`${heading}-on`}>Ändringar gäller från</label><DatePicker id={`${heading}-on`} value={on} disabled={busy} onValueChange={setOn}/></div>
          {courseOptions.length > 0 && <label>Kurs<select value={courseFilter} onChange={e => setCourseFilter(e.target.value)}><option value="">Alla</option>{courseOptions.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>}
          {!draft && <div className="valplan-actions"><Button disabled={busy} onClick={newGroup}>Ny grupp</Button>
            {!!data.svenskaSources?.length && <Button variant="outline" disabled={busy || !!pending} onClick={event => setSwedishOrganization({ trigger: event.currentTarget })}>Organisera Svenska/SvA</Button>}
            {data.svenskaSources?.some(source => source.groupIds.length) && <Button variant="outline" disabled={busy || !!pending}
              onClick={event => setPlacementTrigger(event.currentTarget)}>Fördela elever i Svenska/SvA</Button>}
          </div>}
        </div>
        {mfa ? <MfaStepUpNotice message={error ?? 'Verifiering med engångskod krävs.'}/> : error && <div className="valplan-alert" role="alert"><p>{error}</p>
          {pending ? <Button disabled={busy} onClick={() => void send(pending, 'Sparandet är bekräftat.')}>Kontrollera sparstatus</Button> : <Button variant="outline" disabled={busy} onClick={() => void refresh()}>Hämta aktuellt läge</Button>}</div>}
        {notice && <output className="valplan-notice">{notice}</output>}
      </div>
      {draft && <fieldset className="valplan-card valplan-group-form"><legend>{draft.revision ? `Ändra ${draft.base?.name}` : draft.base ? 'Ny parallell grupp' : 'Ny grupp'}</legend>
        <label>Namn<input value={draft.name} maxLength={200} disabled={busy} onChange={e => setDraft({ ...draft, name: e.target.value })}/></label>
        {!draft.base && (draft.level ? <p>Kurs: <strong>{levelLabel(draft.level)}</strong> <Button size="sm" variant="outline" disabled={busy} onClick={() => setDraft({ ...draft, level: null })}>Byt kurs</Button></p>
          : <CatalogLevelSearch levels={levels} searchLabel="Sök kurs (valfritt)" listLabel="Kurser i katalogen" disabled={busy} unavailable={() => false} label={l => `${levelLabel(l)} · ${l.itemCode} · ${l.points} p`} onPick={level => setDraft({ ...draft, level, name: draft.name || levelLabel(level) })}/>)}
        <div className="valplan-open">
          <div className="protected-date-field"><label htmlFor={`${heading}-from`}>Från</label><DatePicker id={`${heading}-from`} value={draft.startsOn} disabled={busy} onValueChange={startsOn => setDraft({ ...draft, startsOn })}/></div>
          <div className="protected-date-field"><label htmlFor={`${heading}-to`}>Till</label><DatePicker id={`${heading}-to`} value={draft.endsOn} disabled={busy} onValueChange={endsOn => setDraft({ ...draft, endsOn })}/></div>
          <label>HT, timmar<input className="valplan-time" value={draft.ht} disabled={busy || draft.base?.origin.kind === 'valplan'} onChange={e => setDraft({ ...draft, ht: e.target.value })}/></label>
          <label>VT, timmar<input className="valplan-time" value={draft.vt} disabled={busy || draft.base?.origin.kind === 'valplan'} onChange={e => setDraft({ ...draft, vt: e.target.value })}/></label>
        </div>
        {draft.base?.origin.kind === 'valplan' && <p className="valplan-muted">Tiden kommer från blocket.</p>}
        <fieldset className="valplan-new"><legend>Klasser</legend>
          {data.classes.map(c => <label key={c.id} className="valplan-check"><input type="checkbox" disabled={busy} checked={draft.classIds.includes(c.id)} onChange={e => setDraft({ ...draft, classIds: e.target.checked ? [...draft.classIds, c.id] : draft.classIds.filter(id => id !== c.id) })}/><span>{c.name}</span></label>)}
          {!data.classes.length && <p className="valplan-muted">Skolan har inga klasser ännu.</p>}</fieldset>
        {!draft.base && <label className="valplan-check"><input type="checkbox" disabled={busy} checked={draft.fetchPupils} onChange={e => setDraft({ ...draft, fetchPupils: e.target.checked })}/><span>Hämta elever från valda klasser</span></label>}
        <div className="valplan-actions"><Button disabled={busy} onClick={() => void save()}>Spara grupp</Button><Button variant="outline" disabled={busy} onClick={() => setDraft(null)}>Avbryt</Button></div>
      </fieldset>}
      {!shownSets.length && <p className="empty-state">{groups.length ? 'Inga grupper matchar filtret.' : 'Inga grupper ännu. Skapa en grupp här eller från elevvalet i ett valbart block.'}</p>}
      {shownSets.map(set => <section className="valplan-card" key={set[0].parallelSetId} aria-label={set[0].course?.itemCode ?? set[0].name}>
        <div className="section-heading"><h2>{set.length > 1 ? `${set[0].course?.itemCode ?? set[0].name} · ${set.length} parallella grupper` : set[0].name}</h2><span className="status-badge">{ORIGIN[set[0].origin.kind]}</span></div>
        <div className="valplan-group-board">{set.map(g => { const members = memberships(g).filter(current), others = set.filter(x => x.id !== g.id);
          const placed = new Set(members.map(member => member.pupilId)).size, forecast = g.svenska?.forecast;
          const relatedGroups = g.svenska ? data.svenskaSources?.filter(source => source.groupIds.includes(g.id)).flatMap(source => source.groupIds) ?? [g.id] : set.map(group => group.id);
          const alreadyPlaced = adding === g.id ? new Set(data.memberships.filter(m => relatedGroups.includes(m.groupId) && current(m)).map(m => m.pupilId)) : null;
          const eligible = alreadyPlaced ? data.pupils.filter(p => !alreadyPlaced.has(p.id) && (!g.svenska || p.classIds.some(id => g.classIds.includes(id)))) : [];
          return <article key={g.id} className="valplan-group">
          <header><h3 ref={g.id === focusGroup?.id ? scheduleGroup : undefined} tabIndex={g.id === focusGroup?.id ? -1 : undefined}>{g.name}</h3>
            {g.id === focusGroup?.id && <span className="status-badge">{initialGroupId ? 'Berörd grupp' : 'Från schemakontrollen'} · Ändringar gäller från {on}</span>}
            <small>{g.startsOn} – {g.endsOn} · HT {formatTimplanMinutes(g.minutesHt) || '0'} · VT {formatTimplanMinutes(g.minutesVt) || '0'} h{g.classIds.length ? ` · ${classNames(g.classIds)}` : ''}</small>
            {g.svenska ? <small>{forecast != null && `Prognos ${forecast} · `}{placed} {placed === 1 ? 'placerad' : 'placerade'}{forecast != null && placed > forecast ? ' · Över prognosen' : ''}
              {g.svenska.reservedSeats && ` · ${g.svenska.reservedSeats} reserverade platser`}{g.svenska.simultaneousSetId && ' · Gemensam start'}</small> : <small>{members.length} elever</small>}
          </header>
          {members.length ? <ul>{members.map(m => <li key={m.id}><span><strong>{pupilName(m.pupilId)}</strong><small>{SOURCE[m.source]}{m.endsOn < g.endsOn ? ` · till ${m.endsOn}` : ''}</small></span><div className="valplan-actions">
            {others.length > 0 && <label><span className="sr-only">Flytta {pupilName(m.pupilId)}</span><select value="" disabled={busy} onChange={e => { if (e.target.value) void send(command('move_member', { membershipId: m.id, toGroupId: e.target.value, on: clamp(on, others.find(o => o.id === e.target.value)!) }), `${pupilName(m.pupilId)} är flyttad.`); }}><option value="">Flytta till…</option>{others.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>}
            <Button size="sm" variant="outline" disabled={busy} aria-label={`Avsluta ${pupilName(m.pupilId)}`} onClick={() => void endMember(m)}>Avsluta</Button></div></li>)}</ul> : <p className="valplan-muted">Inga elever ännu.</p>}
          {adding === g.id && (g.svenska ? <fieldset className="grid min-w-0 gap-2" disabled={busy || !!pending}>
            <legend className="font-semibold">Elever att lägga till</legend>
            {eligible.length ? <><div className="max-h-56 overflow-y-auto">{eligible.map(pupil => <label key={pupil.id} className="valplan-check">
              <input type="checkbox" checked={pickedPupils.includes(pupil.id)} onChange={event => setPickedPupils(previous => event.target.checked ? [...previous, pupil.id] : previous.filter(id => id !== pupil.id))}/><span>{pupil.name}</span>
            </label>)}</div><div className="valplan-actions"><Button disabled={!pickedPupils.length} onClick={() => void addPupils(g, pickedPupils)}>Lägg till valda elever</Button></div></> : <p className="valplan-muted">Inga oplacerade elever i gruppens klasser.</p>}
          </fieldset> : <label>Lägg till elev<select value="" disabled={busy} onChange={e => { const pupilId = e.target.value; if (pupilId) void addPupils(g, [pupilId]); }}><option value="">Välj elev</option>
            {eligible.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>)}
          <div className="valplan-actions">
            <Button size="sm" variant="outline" disabled={busy || !!pending} onClick={() => { setPickedPupils([]); setAdding(adding === g.id ? null : g.id); }}>{adding === g.id ? 'Klar' : g.svenska ? 'Lägg till elever' : 'Lägg till elev'}</Button>
            {!draft && (g.svenska ? <Button size="sm" variant="outline" disabled={busy || !!pending} onClick={event => setSwedishOrganization({ groupId: g.id, trigger: event.currentTarget })}>Ändra organisation</Button>
              : <Button size="sm" variant="outline" disabled={busy} onClick={() => change(g)}>Ändra</Button>)}
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void send(command('retire_group', { groupId: g.id, expectedRevision: g.revision }), 'Gruppen är avvecklad.')}>Avveckla</Button></div>
        </article>; })}</div>
        {!set.some(group => group.svenska) && <div className="valplan-actions">
          {!draft && <Button variant="outline" disabled={busy} onClick={() => parallel(set)}>Ny parallell grupp</Button>}
          <Button variant="outline" disabled={busy || !set.some(g => g.classIds.length)} onClick={() => void distribute(set)}>Fördela jämnt</Button></div>}
        {!set.some(g => g.classIds.length) && <p className="valplan-muted">Fördela jämnt hämtar eleverna från klasserna, och gruppen har inga klasser.</p>}
      </section>)}
      <LegacyBlockRetirement unitId={unitId} schoolYear={schoolYear} onSessionLost={onSessionLost}/>
    </>}
    {placementTrigger && data && <SwedishGroupPlacement data={data} initialOn={on} onClose={closePlacement} onSessionLost={onSessionLost}
      onSaved={(count, date) => {
        closePlacement(); setOn(date); setPickedPupils([]); setAdding(null); setCourseFilter('');
        setNotice(`${count === 1 ? 'En elev är placerad' : count + ' elever är placerade'}. Kontrollera schemat med de nya deltagarna.`);
        void refresh();
      }}/>}
    {swedishOrganization && <SwedishGroupOrganization unitId={unitId} schoolYear={schoolYear} initialGroupId={swedishOrganization.groupId}
      onClose={closeSwedishOrganization} onSessionLost={onSessionLost} onSaved={read => {
        setData(read); setNotice('Grupporganisationen är sparad.'); closeSwedishOrganization();
      }}/>}
  </section>;
}
