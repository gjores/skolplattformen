'use client';

import { Fragment, type ReactNode, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/server-client.ts';
import { useUnsavedChanges, useRequestConfirm, useRequestDiscard } from '@/lib/unsaved-changes.tsx';
import artifact from '@/lib/programplan-catalog.generated.json';
import type { ProgramplanCatalog } from '@/lib/programplan-catalog.ts';
import { PROGRAMPLAN_LANGUAGES, programplanLanguageName } from '@/lib/programplan-languages.ts';
import { gyGradeLevels, type CatalogLevel } from '@/lib/catalog-levels.ts';
import { formatTimplanMinutes, parseTimplanMinuteInput } from '@/lib/timplan-time.ts';
import { valplanCheck, valplanClassesReading, valplanClassLabel, valplanCourseReaders, valplanDiagnostics, valplanLanguageRule, valplanLinkClasses, valplanNames, valplanRowDoubled, valplanRowKey, valplanRowLink, valplanRowMissing, valplanRowStage, valplanSubjectAllowed, valplanTakesRow, valplanTimeShare, valplanWithRow, type Valplan, type ValplanCheckItem, type ValplanCourse, type ValplanDiagnostic, type ValplanKind, type ValplanRowLink } from '@/lib/valplan-model.ts';
import { parseValplanCommand, parseValplanRead, parseValplanReply, type ValplanCommand, type ValplanRead, type ValplanRowOption } from '@/lib/valplan-contract.ts';
import { planningYearLabel } from '@/lib/planning-year-model.ts';
import { formatTime } from './tjanst-service-summary';
import CatalogLevelSearch from './catalog-level-search';
import MfaStepUpNotice from './mfa-step-up';
import { TaskDialog } from './task-dialog';
import ProtectedValplanChoices from './protected-valplan-choices';
import './valplaner.css';

const catalog = artifact as ProgramplanCatalog;
export const VALPLAN_KIND_LABEL: Record<ValplanKind, string> = { individualChoice: 'Individuellt val', modernLanguage: 'Moderna språk', languageSubject: 'Språkämne', naturalScience: 'Naturvetenskapligt ämne', specialization: 'Programfördjupning' };
/** A course carries a language when its ladder requires one. The school picks it unless the ladder gives it (minority languages). */
const carriesLanguage = (subjectCode: string) => !!valplanLanguageRule(subjectCode)?.required;
const picksLanguage = (subjectCode: string) => carriesLanguage(subjectCode) && !valplanLanguageRule(subjectCode)?.fixed;
const SUBJECT_LIMIT: Partial<Record<ValplanKind, string>> = {
  languageSubject: 'Här finns moderna språk, engelska, klassisk grekiska och latin, enligt gymnasieförordningen.',
  naturalScience: 'Här finns biologi, bioteknik, fysik, fysik fördjupning och kemi, enligt gymnasieförordningen.',
};
const DIAGNOSTIC: Record<string, string> = {
  duplicate_course: 'Kursen finns redan i blocket.',
  course_not_in_catalog: 'Kursen finns inte i Skolverkets katalog med de här poängen.',
  course_not_valid: 'Kursen gäller inte när läsåret börjar.',
  language_required: 'Välj språk för kursen.',
  language_not_applicable: 'Språket passar inte kursen.',
  course_kind_mismatch: 'Ämnet är inte tillåtet i den här typen av block.',
  course_time_missing: 'Ange undervisningstid för HT eller VT.',
  course_class_not_linked: 'En vald klass ingår inte längre i blocket. Välj andra klasser eller ta bort kursen.',
  course_fits_no_row: 'Kursen ryms inte i någon kopplad rad. Kontrollera poängen och klasserna.',
  course_not_allowed_in_row: 'Kursen är inte tillåten i en av de kopplade raderna.',
  row_missing: 'En kopplad timplansrad finns inte längre för läsåret.',
  row_version_changed: 'Timplanen har en ny version. Koppla raden på nytt.',
  row_not_choice_block: 'Raden är inte en valbar rad.',
  row_kind_mismatch: 'Raden gäller en annan typ av val.',
  class_in_other_block: 'En klass finns redan i ett annat block. Kryssa ur klassen här eller i det andra blocket.',
  row_without_classes: 'Kryssa i minst en klass, eller ta bort raden från blocket.',
  row_class: 'En klass finns inte på skolan längre. Hämta aktuellt läge.',
  row_without_points: 'Raden har inga poäng läsåret.',
  class_in_several_rows: 'En klass finns i två kopplade rader. Koppla bara en rad per klass.',
};
const CHECK_AREA: Record<ValplanCheckItem['area'], string> = { classes: 'Klasser', courses: 'Kurser', time: 'Tid', points: 'Poäng' };
const CHECK_STATE: Record<ValplanCheckItem['state'], string> = { done: 'Klart', open: 'Återstår', notice: 'Att känna till' };
const newId = () => crypto.randomUUID();
const hours = (minutes: number | null) => minutes === null ? 'Tid okänd' : formatTime(minutes);
const amount = (n: number, one: string, many: string) => n === 1 ? `1 ${one}` : `${n} ${many}`;
const pupilCount = (pupils: number) => amount(pupils, 'elev', 'elever');
const levelLabel = (level: CatalogLevel) => `${level.subjectName} – ${level.itemName.toLocaleLowerCase('sv')}`;
type TimeText = Record<string, { ht: string; vt: string }>;
const noTime = (text = '') => { const value = parseTimplanMinuteInput(text); return value === 0 || value === null; };
function texts(plan: Valplan): TimeText { return Object.fromEntries(plan.courses.map(c => [c.id, { ht: formatTimplanMinutes(c.minutesHt), vt: formatTimplanMinutes(c.minutesVt) }])); }
function message(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.reason === 'valplan_revision_conflict') return 'Någon annan har ändrat blocket. Hämta aktuellt läge; dina ändringar finns kvar tills du gör det.';
    if (error.reason === 'valplan_row_conflict') return 'En vald timplansrad fylls redan av ett annat block eller finns inte längre. Hämta aktuellt läge.';
    if (error.reason?.startsWith('valplan_')) return DIAGNOSTIC[error.reason.slice(8)] ?? 'Kontrollera kurserna och de kopplade timplanerna. Blocket kunde inte sparas.';
    if (error.status === 409) return 'Underlaget har ändrats. Hämta aktuellt läge och granska ändringen igen.';
    if (error.status === 403) return 'Ditt uppdrag tillåter inte den här åtgärden.';
    if (error.status === 400) return 'Kontrollera kurserna och de kopplade timplanerna. Blocket kunde inte sparas.';
  }
  return 'Sparandet kunde inte bekräftas. Kontrollera sparstatus innan du försöker igen.';
}

type RowTarget = { timplanId: string; rowKey: string; year: number; classId?: string };
export type ValplanIssueTarget = { code: ValplanCheckItem['code']; courseId?: string; classId?: string };
function matchesIssue(item: ValplanCheckItem, target: ValplanIssueTarget) {
  return item.code === target.code && item.state === 'open' && (!target.courseId || item.courseIds.includes(target.courseId))
    && (!target.classId || item.classIds.includes(target.classId));
}
function BlockEditor({ inDialog, onBack, children }: { inDialog: boolean; onBack: () => void; children: ReactNode }) {
  return inDialog ? <TaskDialog title="Rätta blocket inför elevvalet" backLabel="Tillbaka till elevval" dirtyPrefix="valplan-block-" onClose={onBack}>
    <div className="valplan-workspace">{children}</div>
  </TaskDialog> : <>{children}</>;
}
type Props = { unitId: string | null; schoolYear: number; scopeKey: string; initialValplanId?: string | null; initialRow?: RowTarget | null; initialIssue?: ValplanIssueTarget | null; onInitialUsed?: () => void; onOpenGroups?: () => void; onSessionLost: () => void };
export default function ProtectedValplaner(props: Props) {
  if (!props.unitId) return <section className="valplan-workspace"><div className="page-heading"><div><h1>Valbara block<span className="heading-dot">.</span></h1></div></div><p className="empty-state">Välj en skola för att se läsårets valbara block.</p></section>;
  return <Workspace key={`${props.scopeKey}-${props.unitId}-${props.schoolYear}`} {...props} unitId={props.unitId}/>;
}

function Workspace({ unitId, schoolYear, scopeKey, initialValplanId = null, initialRow = null, initialIssue, onInitialUsed, onOpenGroups, onSessionLost }: Props & { unitId: string }) {
  const requestDiscard = useRequestDiscard(), requestConfirm = useRequestConfirm();
  const heading = useId(), work = useRef<HTMLDivElement>(null);
  const [data, setData] = useState<ValplanRead | null>(null), [loadError, setLoadError] = useState(false);
  const [selected, setSelected] = useState<string | null>(initialValplanId), [draft, setDraft] = useState<Valplan | null>(null), [time, setTime] = useState<TimeText>({});
  const [repair, setRepair] = useState<ValplanIssueTarget | null>(null);
  const [focus, setFocus] = useState<ValplanIssueTarget | null>(null);
  const [review, setReview] = useState<{ generation: number; result: string } | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null), [mfa, setMfa] = useState(false);
  const [adding, setAdding] = useState(false), [language, setLanguage] = useState(''), [tried, setTried] = useState(false);
  const [pending, setPending] = useState<ValplanCommand | null>(null), [uncertain, setUncertain] = useState(false), [choices, setChoices] = useState(false), [classesOf, setClassesOf] = useState<string | null>(null), [addedNote, setAddedNote] = useState<string | null>(null);
  // A new plan is compared with its untouched start, so merely opening one does not block navigation.
  const [start, setStart] = useState<Valplan | null>(null);
  // A row with blocks of the same kind asks which one it joins before any draft exists.
  const [pick, setPick] = useState<(ValplanRowOption & { focusClassId?: string }) | null>(null);
  const saved = data?.valplans.find(v => v.valplan.id === draft?.id)?.valplan ?? null;
  const timeErrors = draft ? draft.courses.filter(c => parseTimplanMinuteInput(time[c.id]?.ht ?? '') === undefined || parseTimplanMinuteInput(time[c.id]?.vt ?? '') === undefined).map(c => c.id) : [];
  const dirty = !!draft && (timeErrors.length > 0 || JSON.stringify(withTime(draft, time)) !== JSON.stringify(saved ?? start));
  useUnsavedChanges(`valplan-block-${unitId}-${schoolYear}`, dirty);
  useUnsavedChanges('navigation-block:valplan', busy || uncertain);

  async function load(): Promise<ValplanRead | null> {
    setLoadError(false);
    try { const value = parseValplanRead(await api.post('/api/valplaner/lasa', { unitId, schoolYear }), { unitId, schoolYear }); setData(value); return value; }
    catch (caught) { if (caught instanceof ApiError && (caught.status === 401 || caught.status === 403 && caught.code !== 'mfa_required')) { setData(null); onSessionLost(); } else setLoadError(true); return null; }
  }

  function open(plan: Valplan, keepChoices = false) { if (!keepChoices) setReview(null); setAddedNote(null); setPick(null); setChoices(keepChoices); setClassesOf(null); setStart(null); setSelected(plan.id); setDraft(structuredClone(plan)); setTime(texts(plan)); setError(null); setNotice(null); setTried(false); setAdding(false); setUncertain(false); setPending(null); }
  async function choose(plan: Valplan) { if (dirty && !(await requestDiscard())) return; open(plan); }
  // On a phone the work area lies below the list, so the next step has to come into view.
  const showWork = () => requestAnimationFrame(() => work.current?.focus());
  // Bara klassen på den valda tjänsteraden förväljs. Behåll andra klasser som redan ingår i blocket.
  function forClass(plan: Valplan, row: ValplanRowOption, classId?: string): Valplan {
    if (!classId) return plan;
    const free = valplanRowMissing(row).filter(id => id !== classId);
    return { ...plan, rows: plan.rows.map(link => valplanRowKey(row) !== valplanRowKey(link) ? link :
      { ...link, excludedClassIds: [...new Set([...link.excludedClassIds, ...free])].sort() }) };
  }
  function draftFrom(row: ValplanRowOption, classId?: string) {
    const id = newId(), free = classId ? `${classNames(row, [classId]).join('')} ` : row.blocks.length ? `${classNames(row, valplanRowMissing(row)).join(', ')} ` : '';
    const plan = forClass({ id, unitId, schoolYear, kind: row.blockKind, name: `${row.rowLabel} ${free}${planningYearLabel(schoolYear)}`, revision: 1, courses: [], rows: [valplanRowLink(row, id)] }, row, classId);
    setAddedNote(null); setPick(null); setChoices(false); setClassesOf(null); setStart(plan); setSelected(plan.id); setDraft(structuredClone(plan)); setTime({}); setError(null); setNotice(null); setTried(false); setAdding(true); setUncertain(false); setPending(null); showWork();
  }
  function joinBlock(plan: Valplan, row: ValplanRowOption, classId?: string) { open(plan); setDraft(value => value && forClass(valplanWithRow(value, row), row, classId)); showWork(); }
  function fromRow(row: ValplanRowOption, read: ValplanRead, classId?: string) {
    // A class in two blocks is resolved in one of them; a row with every class placed simply opens its block.
    const doubled = valplanRowDoubled(row), holder = classId ? undefined : doubled.length ? row.blocks.find(b => b.classIds.includes(doubled[0])) : valplanRowMissing(row).length ? undefined : row.blocks[0];
    const linked = read.valplans.find(v => v.valplan.id === holder?.valplanId)?.valplan;
    if (linked) { open(linked); showWork(); return; }
    if (!read.valplans.some(v => valplanTakesRow(v.valplan, read.rows, row))) { draftFrom(row, classId); return; }
    setStart(null); setSelected(null); setDraft(null); setTime({}); setError(null); setNotice(null); setPick({ ...row, focusClassId: classId }); showWork();
  }
  async function createFrom(row: ValplanRowOption) { if (data && (!dirty || await requestDiscard())) fromRow(row, data); }
  function acceptInitial(value: ValplanRead) {
    setData(value);
    const row = initialRow && value.rows.find(r => r.timplanId === initialRow.timplanId && r.rowKey === initialRow.rowKey && r.year === initialRow.year), first = value.valplans.find(v => v.valplan.id === initialValplanId);
    if (first) {
      open(first.valplan);
      if (initialIssue) setFocus(initialIssue);
    } else if (row && initialRow?.classId) {
      const cls = row.classes.find(c => c.id === initialRow.classId);
      const owners = row.blocks.filter(b => b.classIds.includes(initialRow.classId!));
      const target = owners.length === 1 && value.valplans.find(v => v.valplan.id === owners[0].valplanId);
      if (cls && target) { open(target.valplan); showWork(); setNotice(`${cls.name} ingår i ${target.valplan.name}. Öppna Elevval för att kontrollera grupperna från valet.`); }
      else if (cls && !owners.length) fromRow(row, value, cls.id);
      else setError(cls ? `${cls.name} finns i flera block. Kontrollera klassens kopplingar i listan.` : 'Klassen finns inte kvar på timplansraden.');
    } else if (row) fromRow(row, value);
    else if (initialValplanId || initialRow) setError('Blocket eller timplansraden finns inte i det aktuella underlaget. Kontrollera skola och läsår.');
    onInitialUsed?.();
  }
  const acceptReply = useEffectEvent(acceptInitial);
  const initialFailure = useEffectEvent((caught: unknown) => { if (caught instanceof ApiError && (caught.status === 401 || caught.status === 403 && caught.code !== 'mfa_required')) { setData(null); onSessionLost(); } else setLoadError(true); });
  useEffect(() => {
    const controller = new AbortController(), scope = { unitId, schoolYear };
    api.post('/api/valplaner/lasa', scope, controller.signal).then(value => acceptReply(parseValplanRead(value, scope))).catch(caught => { if (!controller.signal.aborted) initialFailure(caught); });
    return () => controller.abort();
  }, [unitId, schoolYear]);
  function discardNew() { setAddedNote(null); setPick(null); setStart(null); setSelected(null); setDraft(null); setTime({}); setError(null); setNotice(null); setTried(false); setAdding(false); setPending(null); }
  const update = (change: (plan: Valplan) => Valplan) => { setDraft(value => value && change(structuredClone(value))); setNotice(null); };

  const rows = useMemo(() => data?.rows.filter(r => r.blockKind === draft?.kind) ?? [], [data, draft?.kind]);
  const linkedRows = useMemo(() => rows.filter(r => draft?.rows.some(l => valplanRowKey(l) === valplanRowKey(r))), [rows, draft?.rows]);
  // A link the list cannot show: the row left the timplan or changed type. Removing it is the only way forward.
  const strayLinks = useMemo(() => draft?.rows.filter(l => !rows.some(r => valplanRowKey(r) === valplanRowKey(l))) ?? [], [rows, draft?.rows]);
  const linkedClasses = useMemo(() => linkedRows.flatMap(r => {
    const link = draft?.rows.find(l => valplanRowKey(l) === valplanRowKey(r)), ids = link ? valplanLinkClasses(link, r) : [];
    return r.classes.filter(c => ids.includes(c.id));
  }).filter((c, i, all) => all.findIndex(x => x.id === c.id) === i), [linkedRows, draft?.rows]);
  const diagnostics: ValplanDiagnostic[] = draft && data ? valplanDiagnostics(withTime(draft, time), data.rows, catalog) : [];
  const errors = diagnostics.filter(d => d.severity === 'error');
  const check = useMemo(() => draft && data ? valplanCheck(withTime(draft, time), data.rows, data.classCourses) : null, [draft, time, data]);
  const remaining = useMemo(() => check?.items.filter(i => i.state === 'open') ?? [], [check]);
  const kind = draft?.kind;
  const levels = useMemo(() => gyGradeLevels(catalog, `${schoolYear}-07-01`, code => !!kind && valplanSubjectAllowed(kind, code)), [schoolYear, kind]);

  const readers = linkedClasses.map(c => c.id);
  const reading = (course: Pick<ValplanCourse, 'subjectCode' | 'itemCode' | 'languageCode'>, classIds: readonly string[] = readers) => valplanClassesReading(course, data?.classCourses ?? [], classIds);
  const readingNames = (ids: readonly string[]) => valplanNames(linkedClasses.filter(c => ids.includes(c.id)).map(c => c.name));
  /** G6: a fixed row has no language, so a course with a language is never stopped here. */
  const readByAll = (l: CatalogLevel) => readers.length > 0 && !carriesLanguage(l.subjectCode) && reading({ ...l, languageCode: null }).length === readers.length;
  function addCourse(level: CatalogLevel) {
    if (!draft) return;
    const fixed = valplanLanguageRule(level.subjectCode)?.fixed ?? null;
    const lang = carriesLanguage(level.subjectCode) ? fixed ?? (language || null) : null;
    if (carriesLanguage(level.subjectCode) && !lang) { setError('Välj språk innan du lägger till kursen.'); return; }
    // Suggest time from the first linked row; the school adjusts it. Classes that already read the course leave it, and the user is told.
    const held = reading({ ...level, languageCode: lang }), left = readers.filter(id => !held.includes(id));
    const course: ValplanCourse = { id: newId(), subjectCode: level.subjectCode, subjectVersion: level.subjectVersion, itemCode: level.itemCode, points: level.points, languageCode: lang,
      name: `${levelLabel(level)}${lang && !fixed ? `, ${programplanLanguageName(lang).toLocaleLowerCase('sv')}` : ''}`, ...valplanTimeShare(level.points, linkedRows[0]), classIds: held.length ? left : null };
    update(p => ({ ...p, courses: [...p.courses, course] }));
    setAddedNote(held.length ? `${readingNames(held)} läser redan ${course.name} och har tagits bort från kursen.` : null);
    setTime(t => ({ ...t, [course.id]: { ht: formatTimplanMinutes(course.minutesHt), vt: formatTimplanMinutes(course.minutesVt) } })); setError(null);
  }
  const savedEntry = () => data?.valplans.find(v => v.valplan.id === draft?.id);
  /** G8: pupils in the classes who have made a choice in the saved block. */
  function askAboutChoices(ids: readonly string[], row: ValplanRowOption, confirmLabel: string, cancelLabel: string): Promise<boolean> {
    const counts = savedEntry()?.choiceCounts.filter(c => ids.includes(c.classId)) ?? [];
    const pupils = counts.reduce((n, c) => n + c.pupils, 0);
    if (!pupils) return Promise.resolve(true);
    const who = classNames(row, counts.map(c => c.classId)).join(', ');
    return requestConfirm({ title: 'Elever har lämnat val', confirmLabel, cancelLabel,
      description: `${pupilCount(pupils)} i ${who} har lämnat val i blocket. Valen finns kvar under Elevval, men klassen ingår inte längre och eleverna kan inte välja i blocket.` });
  }
  async function toggleRow(row: ValplanRowOption, on: boolean) {
    const link = draft?.rows.find(l => valplanRowKey(l) === valplanRowKey(row));
    if (!on && link && !(await askAboutChoices(valplanLinkClasses(link, row), row, 'Ta bort raden', 'Behåll raden'))) return;
    update(p => ({ ...p, rows: on ? [...p.rows, valplanRowLink(row, p.id)] : p.rows.filter(l => valplanRowKey(l) !== valplanRowKey(row)) }));
    // Courses added before the row get its time now; entered time is never replaced.
    if (on) setTime(t => { const next = { ...t }; for (const c of draft?.courses ?? []) { const { minutesHt, minutesVt } = valplanTimeShare(c.points, row); if (minutesHt + minutesVt > 0 && noTime(t[c.id]?.ht) && noTime(t[c.id]?.vt)) next[c.id] = { ht: formatTimplanMinutes(minutesHt), vt: formatTimplanMinutes(minutesVt) }; } return next; });
  }
  async function removeStrayLink(link: ValplanRowLink) {
    // The row's classes may be unknown now, so count every pupil outside the classes that remain.
    const pupils = savedEntry()?.choiceCounts.filter(c => !linkedClasses.some(k => k.id === c.classId)).reduce((n, c) => n + c.pupils, 0) ?? 0;
    if (pupils && !(await requestConfirm({ title: 'Elever har lämnat val', confirmLabel: 'Ta bort kopplingen', cancelLabel: 'Behåll kopplingen',
      description: `${pupilCount(pupils)} utanför blockets klasser har lämnat val. Valen finns kvar under Elevval, men eleverna kan inte välja i blocket.` }))) return;
    update(p => ({ ...p, rows: p.rows.filter(l => valplanRowKey(l) !== valplanRowKey(link)) }));
  }
  async function toggleRowClass(row: ValplanRowOption, classId: string, on: boolean) {
    if (!on && !(await askAboutChoices([classId], row, 'Kryssa ur klassen', 'Behåll klassen'))) return;
    const key = valplanRowKey(row);
    update(p => ({ ...p,
      rows: p.rows.map(l => valplanRowKey(l) !== key ? l : { ...l, excludedClassIds: on ? l.excludedClassIds.filter(id => id !== classId) : [...l.excludedClassIds, classId].sort() }),
      // A course limited to this class alone keeps it, so the course shows the error instead of opening to every class.
      courses: on ? p.courses : p.courses.map(c => c.classIds?.includes(classId) && c.classIds.length > 1 ? { ...c, classIds: c.classIds.filter(id => id !== classId) } : c) }));
  }
  async function toggleClass(course: ValplanCourse, classId: string, on: boolean) {
    const pupils = savedEntry()?.courseChoices.find(c => c.courseId === course.id)?.classes.find(c => c.classId === classId)?.pupils ?? 0;
    if (!on && pupils && !(await requestConfirm({ title: 'Elever har valt kursen', confirmLabel: 'Ta bort klassen från kursen', cancelLabel: 'Behåll klassen',
      description: `${pupilCount(pupils)} i ${linkedClasses.find(c => c.id === classId)?.name} har valt ${course.name}. Valen finns kvar under Elevval, men klassen kan inte längre välja kursen.` }))) return;
    const all = linkedClasses.map(c => c.id), current = course.classIds ?? all, next = on ? [...current, classId] : current.filter(id => id !== classId);
    update(p => ({ ...p, courses: p.courses.map(c => c.id === course.id ? { ...c, classIds: next.length === all.length && all.every(id => next.includes(id)) ? null : all.filter(id => next.includes(id)) } : c) }));
  }
  async function removeCourse(course: ValplanCourse) {
    const pupils = savedEntry()?.courseChoices.find(c => c.courseId === course.id)?.pupils ?? 0;
    if (pupils && !(await requestConfirm({ title: 'Elever har valt kursen', confirmLabel: 'Ta bort kursen', cancelLabel: 'Behåll kursen',
      description: `${pupilCount(pupils)} har valt ${course.name}. Valen finns kvar under Elevval med status Kurs borttagen, och eleverna behöver välja om.` }))) return;
    update(p => ({ ...p, courses: p.courses.filter(x => x.id !== course.id) }));
  }

  async function send(command: ValplanCommand) {
    setBusy(true); setError(null); setMfa(false);
    try {
      const reply = parseValplanReply(await api.post('/api/valplaner/kommando', command), command);
      setPending(null); setUncertain(false); setData(reply.read);
      const fresh = reply.read.valplans.find(v => v.valplan.id === command.valplan.id)?.valplan;
      if (fresh) open(fresh, !!repair);
      setNotice('Blocket är sparat.');
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) { onSessionLost(); return; }
      if (caught instanceof ApiError && caught.code === 'mfa_required') { setMfa(true); setError('Verifiera inloggningen för att spara.'); return; }
      if (caught instanceof ApiError) setPending(null); else setUncertain(true);
      setError(message(caught));
    } finally { setBusy(false); }
  }
  function save() {
    setTried(true);
    if (!draft || busy) return;
    if (timeErrors.length || errors.length || !draft.name.trim()) { requestAnimationFrame(() => work.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()); return; }
    const plan = withTime(draft, time), command = parseValplanCommand({ contractVersion: 'valplan_v1', commandId: newId(), action: 'save', unitId, schoolYear,
      expectedRevision: saved ? saved.revision : 0, catalogId: catalog.catalogId, valplan: { ...plan, revision: saved ? saved.revision : 1 } });
    setPending(command); void send(command);
  }
  async function refresh() { const value = await load(); const fresh = value?.valplans.find(v => v.valplan.id === draft?.id)?.valplan; if (fresh && (!dirty || await requestDiscard())) open(fresh, !!repair); }

  const courseErrors = (id: string) => diagnostics.filter(d => d.courseId === id);
  const rowLabel = (r: ValplanRowOption) => `${r.planName} · ${r.rowLabel} · åk ${r.year}`;
  const otherName = (id: string) => data?.valplans.find(v => v.valplan.id === id)?.valplan.name ?? 'ett annat block';
  const otherBlocks = (r: ValplanRowOption) => r.blocks.filter(b => b.valplanId !== draft?.id);
  const missing = data?.rows.filter(r => !r.blocks.length || valplanRowMissing(r).length > 0 || valplanRowDoubled(r).length > 0) ?? [];
  const stageOf = (r: ValplanRowOption) => valplanRowStage({ approved: true, classCount: r.classes.length, blockCount: r.blocks.length, missingCount: valplanRowMissing(r).length, doubledCount: valplanRowDoubled(r).length });
  const openClasses = (r: ValplanRowOption) => classNames(r, stageOf(r) === 'doubled' ? valplanRowDoubled(r) : valplanRowMissing(r));
  const blockMissing = (plan: Valplan) => (data?.rows ?? []).filter(r => plan.rows.some(l => valplanRowKey(l) === valplanRowKey(r))).flatMap(r => classNames(r, valplanRowMissing(r)));
  const inBlock = (l: CatalogLevel) => !picksLanguage(l.subjectCode) && !!draft?.courses.some(c => c.subjectCode === l.subjectCode && c.itemCode === l.itemCode);

  const classNamesOf = (ids: readonly string[]) => [...new Set((data?.rows ?? []).flatMap(r => classNames(r, ids)))];
  const courseNames = (ids: readonly string[]) => draft?.courses.filter(c => ids.includes(c.id)).map(c => c.name).join(', ') ?? '';
  function checkText(item: ValplanCheckItem): string {
    const who = valplanClassLabel(classNamesOf(item.classIds)), which = courseNames(item.courseIds);
    switch (item.code) {
      case 'classes_ok': return `${who} ingår.`;
      case 'no_classes': return 'Inga klasser ingår. Kryssa i en klass, eller koppla klasser under Klasser och läsår i timplanen.';
      case 'row_missing': return `${DIAGNOSTIC.row_missing} Ta bort kopplingen och spara blocket.`;
      case 'class_doubled': return `${who} finns också i ${item.valplanIds.map(otherName).join(', ')}. Kryssa ur klassen här eller i det blocket.`;
      case 'class_in_several_rows': return `${who} finns i två rader i blocket. Koppla bara en rad per klass.`;
      case 'classes_waiting': return `${who} saknar block och kan inte välja förrän klassen ligger i ett block. Det stoppar inte det här blocket.`;
      case 'courses_ok': return `${amount(item.courseIds.length, 'kurs', 'kurser')} att välja.`;
      case 'no_courses': return 'Lägg till minst en kurs.';
      case 'time_ok': return 'Alla kurser har undervisningstid.';
      case 'time_missing': return `Ange timmar för HT eller VT: ${which}.`;
      case 'time_deviates': return `Tiden avviker från timplanens rad: ${which}. Det stoppar inte elevvalet.`;
      case 'points_ok': return 'Varje klass kan nå exakt sina poäng med kurser den får läsa.';
      case 'points_waiting': return 'Poängen prövas när blocket har klasser.';
      case 'class_without_courses': return `${who} har ingen kurs att välja, och ${item.points} p ska fyllas. Lägg till en kurs eller ändra klasserna på kurserna.`;
      case 'points_unreachable': return `${who} når inte exakt ${item.points} p. Närmast går ${item.closest} p med kurser klassen får läsa och inte redan läser. Lägg till en kurs eller ändra klasserna på kurserna.`;
    }
  }
  const targets = (item: ValplanCheckItem): { label: string; target: ValplanIssueTarget }[] => {
    const target = { code: item.code, classId: item.classIds[0] };
    if (item.code === 'time_missing') return item.courseIds.map(courseId => ({ target: { code: item.code, courseId },
      label: 'Ange tid för ' + courseNames([courseId]) }));
    return [{ target, label: item.area === 'classes' || item.code === 'points_waiting' ? 'Till klasserna' : 'Till kurserna' }];
  };
  // Fält väljs alltid i det aktuella blocket, aldrig utifrån text eller radnummer.
  useEffect(() => {
    if (!focus || !draft) return;
    // Vänta in dialogens portal och dess inledande fokus innan kursfältet väljs.
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => {
      const item = remaining.find(i => matchesIssue(i, focus));
      const course = focus.courseId ?? item?.courseIds[0], cls = focus.classId ?? item?.classIds[0];
      const field = item?.code === 'time_missing' && course ? document.getElementById(`${heading}-ht-${course}`)
        : item?.area === 'classes' && cls ? work.current?.querySelector<HTMLElement>(`[data-block-class="${CSS.escape(cls)}"]:not(:disabled)`) : null;
      const section = item?.area === 'classes' || item?.code === 'points_waiting' ? 'rows' : 'courses';
      const target = item ? field ?? document.getElementById(`${heading}-${section}`) : work.current;
      if (!item) setNotice('Den valda uppgiften är inte längre aktuell. Kontrollera blockets övriga uppgifter.');
      target?.focus({ preventScroll: true }); target?.scrollIntoView({ block: 'center' });
      if (field instanceof HTMLInputElement && field.type === 'text') field.select();
      setFocus(null);
    }); });
    return () => cancelAnimationFrame(frame);
  }, [focus, draft, heading, remaining]);
  async function checkAgain() {
    if (!draft || busy || uncertain) return;
    setBusy(true);
    if (repair && saved) open(saved, true);
    setRepair(null);
    try {
      const value = await load();
      if (!value) return;
      const fresh = value.valplans.find(v => v.valplan.id === draft.id)?.valplan;
      if (!fresh) { setChoices(false); discardNew(); setError('Blocket finns inte längre i det aktuella underlaget.'); return; }
      open(fresh, true);
      const left = valplanCheck(fresh, value.rows, value.classCourses).items.filter(i => i.state === 'open');
      const result = !left.length ? 'Kontrollen är klar. Blocket uppfyller kraven för elevval.'
        : repair && !left.some(i => matchesIssue(i, repair)) ? 'Uppgiften är åtgärdad. Fler uppgifter återstår i blocket.'
        : 'Blocket är kontrollerat. Det finns uppgifter kvar att rätta.';
      setReview(prev => ({ generation: (prev?.generation ?? 0) + 1, result }));
    } finally { setBusy(false); }
  }

  return <section className="valplan-workspace" aria-labelledby={heading}>
    <div className="page-heading"><div><p className="eyebrow">LÄSÅR {planningYearLabel(schoolYear)}</p><h1 id={heading}>Valbara block<span className="heading-dot">.</span></h1>
      <p className="page-subtitle">Kurser som eleverna väljer mellan. Ett block kan fylla valbara rader i flera timplaner.</p></div></div>
    {!draft && error && <p className="valplan-alert" role="alert">{error}</p>}
    {loadError && <div className="valplan-alert" role="alert"><p>Blocken kunde inte hämtas. Uppgifterna har inte kontrollerats.</p><Button variant="outline" disabled={busy} onClick={() => choices ? void checkAgain() : void load().then(value => { if (value && !draft) acceptInitial(value); })}>Försök igen</Button></div>}
    {!data && !loadError && <p className="valplan-muted">Hämtar valbara block…</p>}
    {data && <div className="valplan-columns">
      <aside inert={busy || uncertain} className="valplan-card" aria-label="Läsårets valbara block">
        {missing.length > 0 && <section className="valplan-missing" aria-labelledby={`${heading}-missing`}>
          <div className="section-heading"><h2 id={`${heading}-missing`}>Rader som saknar block</h2></div>
          <ul className="valplan-rows">{missing.map(r => <li key={valplanRowKey(r)}><strong>{rowLabel(r)}</strong>
            <small>{r.points} p · {stageOf(r) === 'doubled' ? `Finns i två block: ${openClasses(r).join(', ')}` : stageOf(r) === 'partial' ? `Klasser utan block: ${openClasses(r).join(', ')}` : r.classes.length ? `Klasser: ${r.classes.map(c => c.name).join(', ')}` : 'Koppla klasser under Klasser och läsår i timplanen först.'}</small>
            {stageOf(r) === 'missing' && <Button variant="outline" disabled={busy} aria-label={`Skapa valbart block för ${rowLabel(r)}`} onClick={() => void createFrom(r)}>Skapa valbart block</Button>}
            {['partial', 'doubled'].includes(stageOf(r)) && <Button variant="outline" disabled={busy} aria-label={`Välj block för ${valplanClassLabel(openClasses(r))}, ${rowLabel(r)}`} onClick={() => void createFrom(r)}>Välj block för {valplanClassLabel(openClasses(r))}</Button>}</li>)}</ul>
        </section>}
        <div className="section-heading"><h2>Läsårets block</h2></div>
        {data.valplans.length ? <ul className="valplan-list">{data.valplans.map(({ valplan }) => <li key={valplan.id}>
          <button type="button" aria-pressed={selected === valplan.id} onClick={() => choose(valplan)}><strong>{valplan.name}</strong>
            <small>{VALPLAN_KIND_LABEL[valplan.kind]} · {amount(valplan.courses.length, 'kurs', 'kurser')} · {amount(valplan.rows.length, 'timplansrad', 'timplansrader')}</small>
            {blockMissing(valplan).length > 0 && <small>Utan block: {blockMissing(valplan).join(', ')}</small>}</button></li>)}</ul>
          : <p className="empty-state">{data.rows.length ? 'Inga block ännu. Skapa ett från en rad ovan.' : `Inga valbara rader ${planningYearLabel(schoolYear)}. Raderna visas här när en timplan med valbara block är fastställd och gäller läsåret.`}</p>}
      </aside>
      {draft && choices && <ProtectedValplanChoices key={draft.id} unitId={unitId} schoolYear={schoolYear} valplanId={draft.id} scopeKey={scopeKey}
        remaining={remaining.map(item => ({ text: checkText(item), actions: targets(item) }))}
        onFix={target => { setRepair(target); setFocus(target); }}
        review={review} checking={busy} unchecked={loadError} onRecheck={() => void checkAgain()}
        onBack={() => { setChoices(false); setReview(null); void refresh(); }} onOpenGroups={onOpenGroups} onSessionLost={onSessionLost}/>}
      {(!choices || repair) && <BlockEditor inDialog={!!repair} onBack={() => void checkAgain()}>
      {pick ? <div className="valplan-card" ref={work} tabIndex={-1}>
        <div className="section-heading"><h2>{rowLabel(pick)}</h2></div>
        <p>{pick.focusClassId ? `Välj ett befintligt block för ${classNames(pick, [pick.focusClassId]).join('')} eller skapa ett nytt.` : pick.blocks.length ? `${classNames(pick, valplanRowMissing(pick)).join(', ')} saknar block. Välj ett block om eleverna ska läsa bland samma kurser, annars skapar du ett nytt.` : `Det finns redan ett block av samma typ ${planningYearLabel(schoolYear)}. Lägg till raden i blocket om klasserna ska välja bland samma kurser.`}</p>
        <div className="valplan-actions">
          {data.valplans.filter(v => valplanTakesRow(v.valplan, data.rows, pick)).map(({ valplan }, i) => <Button key={valplan.id} variant={i ? 'outline' : 'default'} onClick={() => joinBlock(valplan, pick, pick.focusClassId)}>Lägg till i {valplan.name}</Button>)}
          <Button variant="outline" onClick={() => draftFrom(pick, pick.focusClassId)}>Skapa nytt block</Button>
          <Button variant="outline" onClick={discardNew}>Avbryt</Button>
        </div>
      </div>
      : draft ? <div className="valplan-card valplan-editor" ref={work} tabIndex={-1}>
        <div className="section-heading"><h2>{saved ? draft.name : 'Nytt valbart block'}</h2><span className={saved && !dirty ? 'status-badge success' : 'status-badge'}>{saved ? dirty ? 'Osparade ändringar' : 'Sparad' : 'Inte sparad'}</span></div>
        <div className="valplan-fields">
          <div><label>Namn<input value={draft.name} maxLength={200} disabled={busy} aria-invalid={tried && !draft.name.trim()} aria-describedby={`${heading}-name`} onChange={e => update(p => ({ ...p, name: e.target.value }))}/></label>
            {tried && !draft.name.trim() && <p id={`${heading}-name`} className="valplan-field-error">Ange ett namn.</p>}</div>
          <p><span className="valplan-muted">Typ</span><br/><strong>{VALPLAN_KIND_LABEL[draft.kind]}</strong></p>
        </div>

        <section aria-labelledby={`${heading}-rows`} className="valplan-section">
          <h3 id={`${heading}-rows`} tabIndex={-1}>Timplaner och klasser</h3>
          <p className="valplan-muted">Eleverna i de ikryssade klasserna väljer kurser ur blocket. Kryssa ur en klass som ska välja i ett annat block, och lägg till fler rader om klasser i andra timplaner ska välja bland samma kurser.</p>
          {rows.length ? <ul className="valplan-rows">{rows.map(r => {
            const key = valplanRowKey(r), link = draft.rows.find(l => valplanRowKey(l) === key), on = !!link, others = otherBlocks(r);
            const holder = (classId: string) => others.find(b => b.classIds.includes(classId)), taken = others.length > 0 && r.classIds.every(id => holder(id));
            return <li key={key}><label className="valplan-check"><input type="checkbox" aria-label={rowLabel(r)} checked={on} disabled={busy || taken && !on} onChange={e => void toggleRow(r, e.target.checked)}/>
              <span><strong>{rowLabel(r)}</strong><small>{r.points} p · HT {hours(r.minutesHt)} · VT {hours(r.minutesVt)} · {r.classes.length ? `Klasser: ${r.classes.map(c => c.name).join(', ')}` : `Inga klasser kopplade ${planningYearLabel(schoolYear)}`}
                {taken && ` · Fylls av ${others.map(b => otherName(b.valplanId)).join(', ')}`}</small></span></label>
              {link && r.classes.length > 0 && <fieldset className="valplan-class-picks"><legend className="sr-only">Klasser i blocket från {rowLabel(r)}</legend>{r.classes.map(k => {
                const checked = !link.excludedClassIds.includes(k.id), other = holder(k.id);
                return <label key={k.id} className="valplan-check"><input type="checkbox" data-block-class={k.id} aria-label={`Klass ${k.name}, ${r.planName}, ${r.rowLabel}, åk ${r.year}`} aria-invalid={checked && !!other} checked={checked} disabled={busy || !checked && !!other} onChange={e => void toggleRowClass(r, k.id, e.target.checked)}/>
                  <span>{k.name}{checked && other ? <small className="valplan-field-error">Finns också i {otherName(other.valplanId)}. Kryssa ur klassen här eller i det blocket.</small> : !checked && <small>{other ? `Ingår i ${otherName(other.valplanId)}` : 'Saknar block'}</small>}</span></label>;
              })}</fieldset>}</li>;
          })}</ul> : <p className="validation-warning">Inga godkända timplaner har en rad för {VALPLAN_KIND_LABEL[draft.kind].toLocaleLowerCase('sv')} läsåret {planningYearLabel(schoolYear)}.</p>}
          {strayLinks.length > 0 && <ul className="valplan-rows valplan-stray-rows">{strayLinks.map(l => {
            const row = data?.rows.find(r => valplanRowKey(r) === valplanRowKey(l)), label = row ? rowLabel(row) : `Timplansrad i åk ${l.year}`;
            return <li key={valplanRowKey(l)}><div><strong>{label}</strong><p className="valplan-field-error">{DIAGNOSTIC[row ? 'row_kind_mismatch' : 'row_missing']}</p></div>
              <Button size="sm" variant="outline" disabled={busy} aria-label={`Ta bort kopplingen till ${label}`} onClick={() => void removeStrayLink(l)}>Ta bort kopplingen</Button></li>;
          })}</ul>}
          {diagnostics.filter(d => d.rowKey && !d.courseId && d.code !== 'class_in_other_block' && d.code !== 'row_missing' && d.code !== 'row_kind_mismatch').map((d, i) => <p key={i} className="valplan-field-error">{DIAGNOSTIC[d.code] ?? d.code}</p>)}
        </section>

        <section aria-labelledby={`${heading}-courses`} className="valplan-section">
          <h3 id={`${heading}-courses`} tabIndex={-1}>Kurser</h3>
          {draft.courses.length ? <div className="valplan-table-wrap"><table className="valplan-table">
            <thead><tr><th scope="col">Kurs</th><th scope="col">Poäng</th><th scope="col">HT, timmar</th><th scope="col">VT, timmar</th><th scope="col">Får läsas av</th><th scope="col"><span className="sr-only">Åtgärd</span></th></tr></thead>
            <tbody>{draft.courses.map(c => {
              const own = courseErrors(c.id), badTime = (tried || !!repair) && timeErrors.includes(c.id);
              const missingTime = own.some(d => d.code === 'course_time_missing');
              const editing = classesOf === c.id, picks = `${heading}-classes-${c.id}`, alreadyReading = reading(c, c.classIds ?? readers);
              return <Fragment key={c.id}><tr>
                <td data-label="Kurs"><input aria-label={`Namn på kursen ${c.itemCode}`} value={c.name} maxLength={200} disabled={busy} onChange={e => update(p => ({ ...p, courses: p.courses.map(x => x.id === c.id ? { ...x, name: e.target.value } : x) }))}/>
                  <small>{c.itemCode}{c.languageCode ? ` · ${programplanLanguageName(c.languageCode)}` : ''}</small>
                  {(tried ? own : own.filter(d => d.severity === 'notice' || d.code === 'course_time_missing' || d.code === 'duplicate_course' || d.code === 'course_class_not_linked')).map((d, i) => <p key={i} className={d.severity === 'error' ? 'valplan-field-error' : 'valplan-muted'}>{DIAGNOSTIC[d.code] ?? d.code}</p>)}
                  {badTime && <p className="valplan-field-error">Ange timmar, till exempel 40, eller timmar:minuter, till exempel 39:30.</p>}</td>
                <td data-label="Poäng">{c.points}</td>
                {(['ht', 'vt'] as const).map(term => <td key={term} data-label={`${term.toUpperCase()}, timmar`}><input id={`${heading}-${term}-${c.id}`} className="valplan-time" inputMode="text" aria-label={`${c.name}, ${term.toUpperCase()} timmar`} aria-invalid={badTime || missingTime} value={time[c.id]?.[term] ?? ''} disabled={busy}
                  onChange={e => setTime(t => ({ ...t, [c.id]: { ...(t[c.id] ?? { ht: '', vt: '' }), [term]: e.target.value } }))}/></td>)}
                <td data-label="Får läsas av"><div className="valplan-readers"><span>{valplanCourseReaders(linkedClasses, c.classIds)}</span>
                  {linkedClasses.length > 0 && <Button size="sm" variant="outline" disabled={busy} aria-label={`Ändra klasser för ${c.name}`} aria-expanded={editing} aria-controls={picks} onClick={() => setClassesOf(editing ? null : c.id)}>Ändra klasser</Button>}</div>
                  {alreadyReading.length > 0 && <p className="valplan-muted">{readingNames(alreadyReading)} läser redan kursen, så eleverna kan inte välja den.</p>}
                  {!linkedClasses.length && <p className="valplan-muted">{linkedRows.length ? `Inga klasser är kopplade till timplanerna ${planningYearLabel(schoolYear)}. Koppla klasser under Klasser och läsår i timplanen.` : 'Kryssa i en timplan ovan för att välja klasser.'}</p>}</td>
                <td className="valplan-remove"><Button size="sm" variant="outline" disabled={busy} aria-label={`Ta bort ${c.name}`} onClick={() => void removeCourse(c)}>Ta bort</Button></td>
              </tr>
              {editing && <tr className="valplan-readers-row"><td colSpan={6}><fieldset id={picks} className="valplan-class-picks"><legend>Klasser som får läsa {c.name}</legend>
                {linkedClasses.map(k => <label key={k.id} className="valplan-check"><input type="checkbox" disabled={busy} checked={!c.classIds || c.classIds.includes(k.id)} onChange={e => void toggleClass(c, k.id, e.target.checked)}/>{k.name}</label>)}</fieldset></td></tr>}</Fragment>;
            })}</tbody></table></div> : <p className="valplan-muted">Inga kurser ännu. Lägg till de kurser som eleverna kan välja.</p>}
          {adding ? <div className="valplan-add">
            {SUBJECT_LIMIT[draft.kind] && <p className="valplan-muted">{SUBJECT_LIMIT[draft.kind]}</p>}
            {levels.some(l => picksLanguage(l.subjectCode)) ? <label>Språk<small>För moderna språk och modersmål.</small><select value={language} disabled={busy} onChange={e => setLanguage(e.target.value)}>
              <option value="">Välj språk</option>{PROGRAMPLAN_LANGUAGES.map(l => <option key={l.code} value={l.code}>{l.name}</option>)}</select></label> : null}
            <CatalogLevelSearch levels={levels} searchLabel="Sök kurs att lägga till" listLabel="Kurser i katalogen" disabled={busy}
              unavailable={l => inBlock(l) || readByAll(l)}
              label={l => `${levelLabel(l)} · ${l.itemCode} · ${l.points} p${inBlock(l) ? ' · finns i blocket' : readByAll(l) ? ' · alla klasser läser kursen redan' : ''}`} onPick={addCourse}/>
            {addedNote && <output className="valplan-notice">{addedNote}</output>}
            <Button variant="outline" onClick={() => { setAdding(false); setAddedNote(null); }}>Klar med kurser</Button></div>
            : <Button variant="outline" disabled={busy} onClick={() => setAdding(true)}>Lägg till kurs</Button>}
        </section>

        {check && <section aria-labelledby={`${heading}-check`} className="valplan-section">
          <h3 id={`${heading}-check`}>Kontroll</h3>
          <output className="valplan-notice">{check.ready ? 'Allt är klart för elevval.' : `${remaining.length === 1 ? '1 sak återstår' : `${remaining.length} saker återstår`} innan elevvalet kan öppnas.`}</output>
          <ul className="valplan-rows valplan-check-list">{check.items.map(item => <li key={`${item.code}-${item.classIds[0] ?? ''}-${item.points ?? ''}-${item.closest ?? ''}`}>
            <span className={item.state === 'done' ? 'status-badge success' : 'status-badge'}>{CHECK_STATE[item.state]}</span>
            <span><strong>{CHECK_AREA[item.area]}</strong><small>{checkText(item)}</small></span>
            {item.state === 'open' && <div className="grid min-w-0 gap-1 sm:max-w-56">{targets(item).map(({ label, target }) =>
              <Button key={target.courseId ?? target.code} className="h-auto max-w-full whitespace-normal text-left" size="sm" variant="outline" disabled={busy} onClick={() => setFocus(target)}>{label}</Button>)}</div>}</li>)}</ul>
        </section>}

        <div className="valplan-footer">
          {tried && (errors.length > 0 || timeErrors.length > 0 || !draft.name.trim()) && <p className="valplan-field-error" role="alert">Rätta markerade uppgifter innan du sparar.</p>}
          {mfa ? <MfaStepUpNotice message={error ?? 'Verifiering med engångskod krävs.'}/> : error && <p className="valplan-alert" role="alert">{error}</p>}
          {notice && <output className="valplan-notice">{notice}</output>}
          <div className="valplan-actions">
            {uncertain && pending ? <Button disabled={busy} onClick={() => void send(pending)}>Kontrollera sparstatus</Button>
              : saved && !dirty ? !repair && <Button disabled={busy} onClick={() => setChoices(true)}>Elevval</Button>
              : <Button disabled={busy || !dirty} onClick={save}>{busy ? 'Sparar…' : 'Spara valbart block'}</Button>}
            {saved && dirty && <Button variant="outline" disabled={busy} onClick={() => open(saved, !!repair)}>Ångra ändringar</Button>}
            {!saved && !uncertain && <Button variant="outline" disabled={busy} onClick={discardNew}>Släng utkastet</Button>}
            {error && !uncertain && <Button variant="outline" disabled={busy} onClick={() => void refresh()}>Hämta aktuellt läge</Button>}
          </div>
          {!dirty && !saved && !uncertain && <p className="valplan-muted">Lägg till minst en kurs innan du sparar.</p>}
          {dirty && <p className="valplan-muted">Elevvalet öppnas från ett sparat block.</p>}
          {saved && !dirty && remaining.length > 0 && <p className="valplan-muted">Elevvalet går inte att öppna förrän det som återstår under Kontroll är löst.</p>}
        </div>
      </div> : <div className="valplan-card"><p className="valplan-muted">{missing.length ? 'Välj ett block eller skapa ett från en rad som saknar block.' : 'Välj ett block i listan.'}</p></div>}
      </BlockEditor>}
    </div>}
  </section>;
}

function classNames(row: ValplanRowOption, ids: readonly string[]): string[] { return row.classes.filter(c => ids.includes(c.id)).map(c => c.name); }

function withTime(plan: Valplan, time: TimeText): Valplan {
  return { ...plan, courses: plan.courses.map(c => {
    const ht = parseTimplanMinuteInput(time[c.id]?.ht ?? formatTimplanMinutes(c.minutesHt)), vt = parseTimplanMinuteInput(time[c.id]?.vt ?? formatTimplanMinutes(c.minutesVt));
    return { ...c, minutesHt: typeof ht === 'number' ? ht : ht === null ? 0 : c.minutesHt, minutesVt: typeof vt === 'number' ? vt : vt === null ? 0 : c.minutesVt };
  }) };
}
