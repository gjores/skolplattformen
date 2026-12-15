'use client';

import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { api, ApiError } from '@/lib/server-client.ts';
import { parseStudyGroupCommand, parseStudyGroupRead, parseStudyGroupReply, type StudyGroupCommand,
  type StudyGroupRead, type StudyGroupScope } from '@/lib/study-group-contract.ts';
import type { StudyGroupMembership } from '@/lib/study-group-model.ts';
import { reviewedGroupChange, reviewStillCurrent, type ReviewedChange } from '@/lib/study-plan-change-review.ts';
import { useUnsavedChanges } from '@/lib/unsaved-changes.tsx';
import MfaStepUpNotice from './mfa-step-up';

export type StudyGroupMemberTarget = StudyGroupScope & { groupId: string; membershipId: string | null; pupilId: string; on: string };
export type StudyGroupMemberDialogProps = {
  target: StudyGroupMemberTarget;
  review?: ReviewedChange;
  canEdit: boolean;
  returnTo?: string;
  returnLabel?: string;
  returnFocus?: HTMLElement | null;
  onClose: () => void;
  onChanged: () => void | Promise<void>;
  onSessionLost: () => void;
};

const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' });

export function studyGroupFinishMembership(scope: StudyGroupScope, member: StudyGroupMembership, on: string): StudyGroupCommand {
  const base = { contractVersion: 'study_group_v1', commandId: crypto.randomUUID(), ...scope };
  return parseStudyGroupCommand(member.startsOn > on
    ? { ...base, action: 'cancel_member', payload: { membershipId: member.id } }
    : { ...base, action: 'end_member', payload: { membershipId: member.id, endsOn: on } });
}

export default function StudyGroupMemberDialog(props: StudyGroupMemberDialogProps) {
  const { unitId, schoolYear, groupId, membershipId, pupilId, on } = props.target;
  return <MembershipDialog key={`${unitId}/${schoolYear}/${groupId}/${membershipId}/${pupilId}/${on}`} {...props} />;
}

function MembershipDialog({ target, review, canEdit, returnTo, returnLabel = 'Tillbaka till studieplanen', returnFocus, onClose, onChanged, onSessionLost }: StudyGroupMemberDialogProps) {
  const title = useRef<HTMLHeadingElement>(null);
  const failure = useRef<HTMLParagraphElement>(null);
  const writing = useRef(false);
  const dateId = useId();
  const { unitId, schoolYear, groupId, membershipId, pupilId, on } = target;
  const [data, setData] = useState<StudyGroupRead | null>(null);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [endsOn, setEndsOn] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<StudyGroupCommand | null>(null);
  const [error, setError] = useState('');
  const [mfa, setMfa] = useState(false);
  const [saved, setSaved] = useState('');
  const [changed, setChanged] = useState(false);
  const [commandId] = useState(() => crypto.randomUUID());
  const sessionLost = useEffectEvent(onSessionLost);
  useUnsavedChanges(`navigation-block:study-group-member:${membershipId}`, busy || !!pending);

  useEffect(() => {
    const controller = new AbortController();
    const scope = { unitId, schoolYear };
    void api.post<unknown>('/api/undervisningsgrupper/lasa', scope, controller.signal).then(value => {
      if (!controller.signal.aborted) setData(parseStudyGroupRead(value, scope));
    }).catch(caught => {
      if (controller.signal.aborted) return;
      if (caught instanceof ApiError && (caught.status === 401 || caught.code === 'context_changed')) sessionLost();
      else if (caught instanceof ApiError && caught.code === 'mfa_required') setMfa(true);
      else setError(caught instanceof ApiError && caught.status === 403 ? 'Medlemskapet är inte tillgängligt i ditt uppdrag.' : 'Gruppmedlemskapet kunde inte läsas.');
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [unitId, schoolYear, retry]);

  const group = data?.groups.find(group => group.id === groupId && group.active);
  const member = group && data?.memberships.find(member => member.id === membershipId && member.groupId === groupId && member.pupilId === pupilId
    && on >= member.startsOn && on <= member.endsOn);
  const pupil = (member || review) && data?.pupils.find(person => person.id === pupilId);
  const reviewedCommand = review && data && !changed ? reviewedGroupChange(review, data, commandId) : null;
  const proposed = review?.target;
  const destinationId = proposed?.kind === 'group_add' ? proposed.groupId : proposed?.kind === 'group_move' ? proposed.toGroupId : null;
  const destination = data?.groups.find(g => g.id === destinationId);
  const currentDay = today();
  const future = !!member && member.startsOn > currentDay;
  const lastOn = endsOn || (member && currentDay < member.endsOn ? currentDay : member?.endsOn) || '';
  const editable = !review && canEdit && !!member && !!pupil && member.endsOn >= currentDay && !saved;
  const controlsLocked = busy || !!pending || mfa;

  function readAgain() {
    setData(null); setLoading(true); setError(''); setMfa(false); setEndsOn(''); setRetry(value => value + 1);
  }

  async function send(command: StudyGroupCommand) {
    if (writing.current || !canEdit) return;
    writing.current = true;
    setBusy(true); setError(''); setMfa(false);
    let submitted = !!pending;
    try {
      if (review && !pending && !await reviewStillCurrent(review)) { setChanged(true); return; }
      submitted = true;
      setPending(command);
      const reply = parseStudyGroupReply(await api.post<unknown>('/api/undervisningsgrupper/kommando', command), command);
      setData(reply.read);
      setSaved(command.action === 'cancel_member' ? 'Det kommande medlemskapet är borttaget.'
        : command.action === 'move_member' ? 'Gruppbytet är sparat från ' + command.payload.on + '.'
        : command.action === 'add_members' ? 'Medlemskapet är sparat från ' + command.payload.members[0].startsOn + '.'
        : command.action === 'end_member' ? 'Gruppmedlemskapet är avslutat. Sista dagen i gruppen är ' + command.payload.endsOn + '.'
        : 'Ändringen är sparad.');
      setPending(null);
      requestAnimationFrame(() => title.current?.focus());
      void onChanged();
    } catch (caught) {
      if (caught instanceof ApiError && (caught.status === 401 || caught.code === 'context_changed')) { onSessionLost(); return; }
      if (caught instanceof ApiError && caught.code === 'mfa_required') {
        setPending(null); setMfa(true);
      } else if (caught instanceof ApiError && caught.hasExplicitCode && caught.status >= 400 && caught.status < 500) {
        setPending(null); setData(null);
        setError(caught.status === 403 ? 'Ditt uppdrag tillåter inte ändringen.' : 'Medlemskapet kunde inte ändras. Läs aktuellt läge och granska datumet igen.');
      } else setError(submitted ? 'Sparandet kunde inte bekräftas. Kontrollera samma begäran för att få besked.'
        : 'Jämförelsen kunde inte kontrolleras. Ingen ändring har skickats.');
      requestAnimationFrame(() => failure.current?.focus());
    } finally { writing.current = false; setBusy(false); }
  }

  function submit() {
    if (!editable || !member || controlsLocked || (!future && (lastOn < member.startsOn || lastOn >= member.endsOn))) return;
    void send(studyGroupFinishMembership({ unitId, schoolYear }, member, future ? currentDay : lastOn));
  }

  function close() { if (!busy && !pending) onClose(); }
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="max-h-[90dvh] min-w-0 overflow-y-auto sm:max-w-lg" aria-busy={loading || busy} showCloseButton={false}
      initialFocus={title} finalFocus={() => returnFocus?.isConnected ? returnFocus : true}>
      <DialogTitle ref={title} tabIndex={-1}>Gruppmedlemskap</DialogTitle>
      <DialogDescription>{pupil && group && member ? `${pupil.name} · ${group.name} · ${member.startsOn}–${member.endsOn}`
        : pupil && destination ? pupil.name + ' · ' + destination.name
        : 'Medlemskap i skolans undervisningsgrupp.'}</DialogDescription>
      {loading && <output>Hämtar aktuellt medlemskap…</output>}
      {mfa && <MfaStepUpNotice message="Verifiera med engångskod för att öppna eller ändra gruppmedlemskapet." returnTo={returnTo} />}
      {error && <p ref={failure} tabIndex={-1} role="alert" className="validation-warning">{error}</p>}
      {!review && !loading && !error && !mfa && !saved && (!member || !pupil) && <output>Medlemskapet finns inte längre i det här urvalet.</output>}
      {review && !loading && !error && !mfa && !saved && (reviewedCommand ? <div className="space-y-2">
        <p className="font-medium">{destination ? destination.name + ' från ' + review.impact.comparedOn
          + (proposed?.kind === 'group_add' ? ' till och med ' + proposed.endsOn : '') : 'Sista dagen i gruppen är ' + review.impact.comparedOn + '.'}</p>
        <p>Kontrollera grupp och datum. Gå tillbaka till jämförelsen för att välja andra uppgifter.</p>
      </div> : <p role="alert" className="validation-warning">Gruppen eller perioden kan inte användas i den här ändringen. Hämta aktuella alternativ och jämför igen.</p>)}
      {!loading && error && !pending && <div><Button type="button" variant="outline" onClick={readAgain}>Läs aktuellt läge</Button></div>}
      {saved && <output>{saved}</output>}
      {editable && !future && <label htmlFor={dateId} className="grid gap-1">Sista dagen i gruppen
        <DatePicker id={dateId} value={lastOn} onValueChange={setEndsOn} min={member.startsOn} max={member.endsOn} disabled={controlsLocked} required />
        <span className="text-sm text-muted-foreground">Eleven tillhör gruppen även den dagen.</span>
      </label>}
      {pending && !busy && <div><Button type="button" variant="outline" onClick={() => void send(pending)}>Kontrollera sparandet</Button></div>}
      <div className="flex flex-wrap gap-2">
        {canEdit && !saved && reviewedCommand && <Button type="button" disabled={controlsLocked || loading} onClick={() => void send(reviewedCommand)}>
          {proposed?.kind === 'group_move' ? 'Spara gruppbytet' : proposed?.kind === 'group_add' ? 'Lägg till i gruppen' : 'Avsluta medlemskapet'}
        </Button>}
        {editable && <Button type="button" disabled={controlsLocked || !future && (lastOn < member.startsOn || lastOn >= member.endsOn)} onClick={submit}>
          {future ? 'Ta bort kommande medlemskap' : 'Avsluta medlemskapet'}
        </Button>}
        <Button type="button" variant="outline" disabled={busy || !!pending} onClick={close}>{returnLabel}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
