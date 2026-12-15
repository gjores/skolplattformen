'use client';

import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { DatePicker } from '@/components/ui/date-picker';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { FUNCTION_LABEL, type AccessFunction } from '@/lib/access-rules.ts';
import { api, ApiError } from '@/lib/server-client.ts';
import { parsePersonalReadReply, type TjanstPerson } from '@/lib/tjanst-contract.ts';
import { useUnsavedChanges } from '@/lib/unsaved-changes.tsx';
import MfaStepUpNotice from './mfa-step-up';

type Item = { id: string; unitId: string; label: string };
type Options = {
  functions: AccessFunction[];
  recipients: { membershipId: string; displayName: string }[];
  schools: { id: string; name: string }[];
  groups: Item[];
  pupils: Item[];
  cases: Item[];
  validFrom: string;
  validTo: string | null;
};
type Scope = 'school' | 'group' | 'pupil' | 'case' | 'self';
type Draft = {
  fn: AccessFunction | '';
  recipient: string;
  scope: Scope;
  schoolIds: string[];
  groupIds: string[];
  groupKind: 'teaching' | 'mentor';
  pupilIds: string[];
  caseIds: string[];
  validFrom: string;
  validTo: string;
  supportMinutes: '15' | '30' | '60';
  staffPersonId: string;
};
type Field = 'fn' | 'recipient' | 'scope' | 'selection' | 'validFrom' | 'validTo';
type Props = {
  open: boolean;
  epoch: number;
  onOpenChange: (open: boolean) => void;
  onGranted: (recipientName: string) => void;
  onMfaRequired: () => void;
  onSessionLost: () => void;
};

const scopeText: Record<Scope, string> = {
  school: 'Hela skolan',
  group: 'Tilldelade grupper',
  pupil: 'Tilldelade elever',
  case: 'Tilldelade ärenden',
  self: 'Egen tjänst',
};
const emptyDraft = (validFrom = ''): Draft => ({
  fn: '', recipient: '', scope: 'school', schoolIds: [], groupIds: [], groupKind: 'teaching',
  pupilIds: [], caseIds: [], validFrom, validTo: '', supportMinutes: '30', staffPersonId: '',
});

// Tidsbegränsad support gäller en namngiven elev eller en eller flera grupper på
// en skola (användarbeslut 2026-09-27). Servern prövar samma regler.
const supportScopeText: Partial<Record<Scope, string>> = {
  pupil: 'En namngiven elev',
  group: 'En eller flera grupper på en skola',
};

function scopesFor(fn: AccessFunction | '', options: Options | null): Scope[] {
  // Egen tjänst (05.1-04B): läraren ser bara sin publicerade tjänst, inga grupper eller elever (D-03).
  if (fn === 'larare') return ['group', 'self'];
  if (fn === 'support') return ['pupil', ...(options?.groups.length ? ['group' as const] : [])];
  if (fn === 'elevhalsa') {
    return ['school', ...(options?.pupils.length ? ['pupil' as const] : []), ...(options?.cases.length ? ['case' as const] : [])];
  }
  return ['school'];
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

export default function MandateGrantDialog(props: Props) {
  const [options, setOptions] = useState<Options | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft());
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [mfaNeeded, setMfaNeeded] = useState(false);
  const [busy, setBusy] = useState(false);
  // Stängning spärras bara medan tilldelningen sparas; en pågående hämtning av
  // urvalet avbryts i stället när dialogen stängs.
  const [saving, setSaving] = useState(false);
  const generation = useRef(0);
  // Personer med skoluppdrag på vald skola, för Egen tjänst. Läses från personalen per skola (D-11).
  const [staff, setStaff] = useState<{ unitId: string; people: TjanstPerson[] | null; error: string | null } | null>(null);
  // Fokus flyttas till dialogen när den öppnas. Standardvalet (första fokuserbara
  // elementet) blev stängknappen, som döljs medan urvalet hämtas; då föll fokus
  // tillbaka till sidan bakom dialogen.
  const popup = useRef<HTMLDivElement>(null);
  const callbacks = useRef(props);
  useEffect(() => { callbacks.current = props; });
  const dirty = draft.fn !== '' || draft.recipient !== '' || draft.schoolIds.length > 0 || draft.groupIds.length > 0 || draft.staffPersonId !== ''
    || draft.pupilIds.length > 0 || draft.caseIds.length > 0 || draft.validTo !== '';
  useUnsavedChanges(`mandate-grant-${props.epoch}`, props.open && dirty);

  const fail = useCallback((caught: unknown) => {
    if (caught instanceof DOMException && caught.name === 'AbortError') return;
    if (!(caught instanceof ApiError)) { setServerError('Tjänsten kunde inte nås. Dina uppgifter finns kvar; försök igen.'); return; }
    if (caught.status === 401) { callbacks.current.onSessionLost(); return; }
    if (caught.code === 'mfa_required') {
      // Verifieringen erbjuds i dialogen: sidan bakom är oåtkomlig så länge dialogen är öppen.
      callbacks.current.onMfaRequired();
      setServerError(null);
      setMfaNeeded(true);
      return;
    }
    const message = caught.code === 'audit_unavailable' ? 'Åtgärden kunde inte slutföras eftersom säkerhetsloggen inte är tillgänglig.'
      : caught.code === 'context_changed' ? 'Uppdraget har ändrats. Ladda om arbetsytan.'
      : caught.status === 400 ? 'Tilldelningen godtogs inte. Kontrollera mottagare, omfattning och giltighet mot ditt eget uppdrag.'
      : caught.status === 403 ? 'Ditt aktuella uppdrag tillåter inte den här tilldelningen.'
      : caught.status === 404 ? 'Mottagaren eller urvalet finns inte längre i ditt uppdrag. Hämta urvalet igen.'
      : caught.status === 409 ? 'Uppgifterna har ändrats. Hämta urvalet igen innan du fortsätter.'
      : 'Tilldelningen kunde inte sparas. Försök igen.';
    setServerError(`${message}${caught.correlationId ? ` Referens: ${caught.correlationId}` : ''}`);
  }, []);

  const loadOptions = useCallback(async () => {
    const current = ++generation.current;
    setBusy(true); setServerError(null); setMfaNeeded(false);
    try {
      const loaded = await api.get<Options>('/api/kund/mandat/urval');
      if (current !== generation.current) return;
      setOptions(loaded);
      setDraft((previous) => ({
        ...previous,
        fn: previous.fn || (loaded.functions.length === 1 ? loaded.functions[0] : ''),
        validFrom: previous.validFrom || loaded.validFrom,
        schoolIds: previous.schoolIds.length === 0 && loaded.schools.length === 1 ? [loaded.schools[0].id] : previous.schoolIds,
      }));
    } catch (caught) { if (current === generation.current) fail(caught); }
    finally { if (current === generation.current) setBusy(false); }
  }, [fail]);

  useEffect(() => {
    if (!props.open) return undefined;
    queueMicrotask(() => void loadOptions());
    return () => { generation.current += 1; };
  }, [props.open, loadOptions]);

  const scopes = scopesFor(draft.fn, options);
  const scope = scopes.includes(draft.scope) ? draft.scope : scopes[0];
  const selfUnit = scope === 'self' ? draft.schoolIds[0] ?? '' : '';
  useEffect(() => {
    if (!selfUnit) return undefined;
    let current = true;
    queueMicrotask(() => { if (current) setStaff({ unitId: selfUnit, people: null, error: null }); });
    api.post('/api/tjanst/personal/lasa', { unitId: selfUnit }).then(value => parsePersonalReadReply(value, { unitId: selfUnit })).then(read => {
      if (current) setStaff({ unitId: selfUnit, people: read.people, error: null });
    }).catch(caught => {
      if (!current) return;
      if (caught instanceof ApiError && caught.status === 401) { callbacks.current.onSessionLost(); return; }
      setStaff({ unitId: selfUnit, people: null, error: caught instanceof ApiError && caught.status === 403 ? 'Ditt aktuella uppdrag tillåter inte att läsa personal för skolan.' : 'Personalen kunde inte hämtas. Välj skolan igen.' });
    });
    return () => { current = false; };
  }, [selfUnit]);
  const staffPeople = staff?.unitId === selfUnit ? staff.people : null;
  const update = (patch: Partial<Draft>) => { setDraft((previous) => ({ ...previous, ...patch })); setServerError(null); setMfaNeeded(false); };
  const toggle = (key: 'schoolIds' | 'groupIds' | 'pupilIds' | 'caseIds', id: string, single = false) => {
    setDraft((previous) => ({
      ...previous,
      [key]: single ? [id] : previous[key].includes(id) ? previous[key].filter((value) => value !== id) : [...previous[key], id],
    }));
    setErrors((previous) => ({ ...previous, selection: undefined }));
  };

  function validate(): Partial<Record<Field, string>> {
    const found: Partial<Record<Field, string>> = {};
    if (!draft.fn) found.fn = 'Välj vilket uppdrag som ska tilldelas.';
    if (!draft.recipient) found.recipient = 'Välj mottagare.';
    const selected = scope === 'school' || scope === 'self' ? draft.schoolIds : scope === 'group' ? draft.groupIds : scope === 'pupil' ? draft.pupilIds : draft.caseIds;
    if (scope === 'self') {
      if (draft.schoolIds.length !== 1) found.selection = 'Välj skola.';
      else if (!draft.staffPersonId || !staffPeople?.some(p => p.id === draft.staffPersonId)) found.selection = 'Välj person.';
    } else if (selected.length === 0) found.selection = scope === 'school' ? 'Välj minst en skola.' : scope === 'group' ? 'Välj minst en grupp.' : scope === 'pupil' ? 'Välj elev.' : 'Välj minst ett ärende.';
    if (draft.fn === 'support' && scope === 'pupil' && draft.pupilIds.length !== 1) found.selection = 'Supportuppdrag gäller exakt en elev.';
    if (draft.fn === 'support' && scope === 'group' && draft.groupIds.length > 0) {
      const schools = unique((options?.groups ?? []).filter((item) => draft.groupIds.includes(item.id)).map((item) => item.unitId));
      if (schools.length > 1) found.selection = 'Support kan bara gälla grupper på en skola åt gången.';
    }
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(draft.validFrom)) found.validFrom = 'Ange startdatum.';
    else if (options && draft.validFrom < options.validFrom) found.validFrom = `Uppdraget kan börja tidigast ${options.validFrom}.`;
    if (draft.fn !== 'support' && draft.validTo) {
      if (draft.validTo < draft.validFrom) found.validTo = 'Slutdatum kan inte vara före startdatum.';
      else if (options?.validTo && draft.validTo > options.validTo) found.validTo = `Uppdraget kan inte gälla längre än ditt eget (${options.validTo}).`;
    } else if (draft.fn !== 'support' && options?.validTo) found.validTo = `Ange slutdatum, senast ${options.validTo}.`;
    return found;
  }

  function focusError(field: Field) {
    const form = popup.current;
    const element = form?.querySelector<HTMLElement>(`[aria-describedby~="grant-${field}-error"]`)
      ?? form?.querySelector<HTMLElement>(`#grant-${field}-error`)?.closest('label,fieldset');
    const control = element?.matches('input,select,button') ? element : element?.querySelector<HTMLElement>('input:not(:disabled),select:not(:disabled),button:not(:disabled)');
    control?.scrollIntoView({ block: 'center' }); control?.focus({ preventScroll: true });
  }
  async function submit(event: SyntheticEvent<HTMLFormElement>, now: number) {
    event.preventDefault();
    if (busy || !options) return;
    const found = validate();
    setErrors(found);
    const first = Object.keys(found)[0] as Field | undefined;
    if (first) { setServerError(null); requestAnimationFrame(() => focusError(first)); return; }
    const unitsOf = (items: Item[], ids: string[]) => unique(items.filter((item) => ids.includes(item.id)).map((item) => item.unitId));
    const payload = {
      membershipId: draft.recipient,
      function: draft.fn,
      scopeKind: scope,
      unitIds: scope === 'school' || scope === 'self' ? draft.schoolIds
        : scope === 'group' ? unitsOf(options.groups, draft.groupIds)
        : scope === 'pupil' ? unitsOf(options.pupils, draft.pupilIds)
        : unitsOf(options.cases, draft.caseIds),
      // Support har ingen grupproll; relationen lagras med standardvärdet och
      // används endast för att avgränsa vilka elever supporten får se.
      groups: scope === 'group' ? draft.groupIds.map((id) => ({ id, kind: draft.fn === 'support' ? 'teaching' as const : draft.groupKind })) : [],
      pupilIds: scope === 'pupil' ? draft.pupilIds : [],
      caseIds: scope === 'case' ? draft.caseIds : [],
      validFrom: draft.validFrom,
      validTo: draft.fn === 'support' ? null : draft.validTo || null,
      ...(scope === 'self' ? { staffPersonId: draft.staffPersonId } : {}),
      ...(draft.fn === 'support' ? {
        purposeCode: 'synthetic-troubleshooting',
        startsAt: new Date(now).toISOString(),
        endsAt: new Date(now + Number(draft.supportMinutes) * 60_000).toISOString(),
      } : {}),
    };
    const current = ++generation.current;
    setBusy(true); setSaving(true); setServerError(null); setMfaNeeded(false);
    try {
      await api.post<{ assignmentId: string }>(draft.fn === 'rektor' ? '/api/kund/rektor' : '/api/kund/mandat', payload);
      if (current !== generation.current) return;
      const name = options.recipients.find((recipient) => recipient.membershipId === draft.recipient)?.displayName ?? 'Mottagaren';
      setDraft(emptyDraft(options.validFrom)); setErrors({});
      callbacks.current.onGranted(name);
    } catch (caught) { if (current === generation.current) fail(caught); }
    finally { setSaving(false); if (current === generation.current) setBusy(false); }
  }

  const fieldError = (field: Field) => errors[field] ? <small id={`grant-${field}-error`} className="field-error">{errors[field]}</small> : null;
  const invalid = (field: Field) => errors[field] ? { 'aria-invalid': true, 'aria-describedby': `grant-${field}-error` } as const : {};
  const items = scope === 'group' ? options?.groups ?? [] : scope === 'pupil' ? options?.pupils ?? [] : scope === 'case' ? options?.cases ?? [] : [];
  const itemKey = scope === 'group' ? 'groupIds' : scope === 'pupil' ? 'pupilIds' : 'caseIds';
  const schoolName = (unitId: string) => options?.schools.find((school) => school.id === unitId)?.name ?? '';

  return (
    <Dialog open={props.open} onOpenChange={(open) => { if (!saving) props.onOpenChange(open); }}>
      <DialogContent ref={popup} initialFocus={popup} className="mandate-dialog mandate-grant-dialog" showCloseButton={!saving}>
        <DialogTitle>Tilldela uppdrag</DialogTitle>
        <DialogDescription>Mottagare, skolor och urval kommer från ditt aktuella uppdrag. Servern prövar tilldelningen igen när du sparar.</DialogDescription>
        {Object.values(errors).some(Boolean) && <div className="space-y-2 rounded-lg border border-border p-3">
          <p role="alert">Uppdraget har inte sparats. Rätta de markerade uppgifterna.</p>
          <div className="flex flex-wrap gap-2">{(Object.keys(errors) as Field[]).filter(field => errors[field]).map(field =>
            <Button type="button" key={field} variant="outline" onClick={() => focusError(field)}>Rätta {{ fn: 'uppdrag', recipient: 'mottagare', scope: 'omfattning', selection: 'urval', validFrom: 'startdatum', validTo: 'slutdatum' }[field]}</Button>)}</div>
        </div>}
        {serverError && <output role="alert" className="validation-warning">{serverError}</output>}
        {mfaNeeded && <MfaStepUpNotice message="Tilldelning kräver verifiering med engångskod." detail="Efter verifieringen kommer du tillbaka till arbetsytan och gör tilldelningen igen; det du fyllt i här sparas inte." />}
        {!options && busy && <output>Hämtar tillåtet urval…</output>}
        {options && <form className="protected-form mandate-grant-form" noValidate onSubmit={(event) => void submit(event, Date.now())}>
          <label>Uppdrag
            <select value={draft.fn} disabled={busy} {...invalid('fn')} onChange={(event) => { update({ fn: event.target.value as AccessFunction, scope: scopesFor(event.target.value as AccessFunction, options)[0], groupIds: [], pupilIds: [], caseIds: [] }); setErrors((previous) => ({ ...previous, fn: undefined })); }}>
              <option value="">Välj uppdrag</option>
              {options.functions.map((fn) => <option key={fn} value={fn}>{FUNCTION_LABEL[fn]}</option>)}
            </select>{fieldError('fn')}
          </label>
          <label>Mottagare
            <select value={draft.recipient} disabled={busy} {...invalid('recipient')} onChange={(event) => { update({ recipient: event.target.value }); setErrors((previous) => ({ ...previous, recipient: undefined })); }}>
              <option value="">Välj mottagare</option>
              {options.recipients.map((recipient) => <option key={recipient.membershipId} value={recipient.membershipId}>{recipient.displayName}</option>)}
            </select>{fieldError('recipient')}
            {options.recipients.length === 0 && <small>Det finns ingen annan aktiv personal hos kunden att tilldela.</small>}
          </label>
          <label>Omfattning
            <select value={scope} disabled={busy || scopes.length < 2} onChange={(event) => { update({ scope: event.target.value as Scope, groupIds: [], pupilIds: [], caseIds: [], staffPersonId: '',
              ...(event.target.value === 'self' ? { schoolIds: draft.schoolIds.slice(0, 1) } : {}) }); setErrors((previous) => ({ ...previous, selection: undefined })); }}>
              {scopes.map((value) => <option key={value} value={value}>{(draft.fn === 'support' ? supportScopeText[value] : undefined) ?? scopeText[value]}</option>)}
            </select>
          </label>
          <fieldset className="mandate-choice" aria-describedby={errors.selection ? 'grant-selection-error' : undefined}>
            <legend>{scope === 'school' ? 'Skolor' : scope === 'self' ? 'Skola' : scope === 'group' ? 'Grupper' : scope === 'pupil' ? 'Elever (syntetiska)' : 'Ärenden (syntetiska)'}</legend>
            {scope === 'school' && options.schools.map((school) => <label key={school.id} className="mandate-check"><input type="checkbox" checked={draft.schoolIds.includes(school.id)} disabled={busy} onChange={() => toggle('schoolIds', school.id)} />{school.name}</label>)}
            {scope === 'self' && options.schools.map((school) => <label key={school.id} className="mandate-check"><input type="radio" name="grant-self-school" checked={draft.schoolIds.includes(school.id)} disabled={busy} onChange={() => { toggle('schoolIds', school.id, true); update({ staffPersonId: '' }); }} />{school.name}</label>)}
            {scope === 'self' && <small>Läraren ser bara sin publicerade tjänst på skolan i Min tjänst. Uppdraget ger inga grupper och inga elever.</small>}
            {scope !== 'school' && scope !== 'self' && items.map((item) => <label key={item.id} className="mandate-check"><input type={draft.fn === 'support' && scope === 'pupil' ? 'radio' : 'checkbox'} name={`grant-${scope}`} checked={draft[itemKey].includes(item.id)} disabled={busy} onChange={() => toggle(itemKey, item.id, draft.fn === 'support' && scope === 'pupil')} />{item.label}{scope === 'pupil' && <small> · {schoolName(item.unitId)}</small>}</label>)}
            {scope !== 'school' && scope !== 'self' && items.length === 0 && <p>Det finns inget sådant urval i ditt uppdrag.</p>}
            {fieldError('selection')}
          </fieldset>
          {scope === 'self' && selfUnit && <label>Person i personalen
            <select value={draft.staffPersonId} disabled={busy || !staffPeople} {...(errors.selection && draft.schoolIds.length === 1 ? { 'aria-invalid': true, 'aria-describedby': 'grant-selection-error' } as const : {})}
              onChange={(event) => { update({ staffPersonId: event.target.value }); setErrors((previous) => ({ ...previous, selection: undefined })); }}>
              <option value="">Välj person</option>
              {(staffPeople ?? []).map((person) => <option key={person.id} value={person.id}>{person.givenName} {person.familyName}</option>)}
            </select>
            {staff?.unitId === selfUnit && staff.people === null && !staff.error && <small>Hämtar personal…</small>}
            {staff?.unitId === selfUnit && staff.error && <small role="alert" className="field-error">{staff.error}</small>}
            {staffPeople && staffPeople.length === 0 && <small>Ingen person har skoluppdrag på skolan. Huvudmannen lägger upp personal och andelar.</small>}
          </label>}
          {scope === 'group' && draft.fn !== 'support' && <label>Grupproll
            <select value={draft.groupKind} disabled={busy} onChange={(event) => update({ groupKind: event.target.value as Draft['groupKind'] })}>
              <option value="teaching">Undervisning</option><option value="mentor">Mentor</option>
            </select>
          </label>}
          {draft.fn === 'support' ? <>
            <label>Varaktighet från nu
              <select value={draft.supportMinutes} disabled={busy} onChange={(event) => update({ supportMinutes: event.target.value as Draft['supportMinutes'] })}>
                <option value="15">15 minuter</option><option value="30">30 minuter</option><option value="60">60 minuter</option>
              </select>
              <small>Syfte: syntetisk felsökning. Du godkänner uppdraget; det upphör automatiskt. Supporten ser bara den valda eleven eller eleverna i de valda grupperna och kan inte exportera.</small>
            </label>
          </> : <>
            <div className="protected-date-field"><label htmlFor="grant-valid-from">Gäller från</label>
              <DatePicker id="grant-valid-from" value={draft.validFrom} min={options.validFrom} max={options.validTo ?? undefined} disabled={busy} {...invalid('validFrom')} onValueChange={value => { update({ validFrom: value }); setErrors((previous) => ({ ...previous, validFrom: undefined })); }} />{fieldError('validFrom')}
            </div>
            <div className="protected-date-field"><label htmlFor="grant-valid-to">Gäller till{options.validTo ? '' : ' (valfritt)'}</label>
              <DatePicker id="grant-valid-to" value={draft.validTo} min={draft.validFrom || options.validFrom} max={options.validTo ?? undefined} disabled={busy} {...invalid('validTo')} onValueChange={value => { update({ validTo: value }); setErrors((previous) => ({ ...previous, validTo: undefined })); }} />{fieldError('validTo')}
            </div>
          </>}
          <div className="mandate-actions">
            <DialogClose render={<Button type="button" variant="outline" disabled={busy} />}>Avbryt</DialogClose>
            <Button type="submit" disabled={busy}>Tilldela uppdraget</Button>
          </div>
        </form>}
      </DialogContent>
    </Dialog>
  );
}
