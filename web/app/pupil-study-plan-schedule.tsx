'use client';

import { useEffect, useRef, useState } from 'react';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { schoolYearLabel } from '@/lib/pupil-register-model.ts';
import { api, ApiError } from '@/lib/server-client.ts';
import { groupYear } from '@/lib/study-plan-change-review.ts';
import { parseStudyPlanReadReply, type StudyPlanCurrentReply, type StudyPlanImpactOption, type StudyPlanScope } from '@/lib/study-plan-contract.ts';
import type { StudyPlanLevel, StudyPlanSnapshot } from '@/lib/study-plan-model.ts';
import StudyGroupMemberDialog, { type StudyGroupMemberTarget } from './study-group-member-dialog';

type Membership = Extract<StudyPlanImpactOption, { kind: 'membership' }>;
export type ScheduleReview = { level: StudyPlanLevel; label: string; attemptId: string; period: string; trigger: HTMLElement };
type Props = {
  scope: StudyPlanScope; on: string; snapshot: StudyPlanSnapshot; review: ScheduleReview;
  returnTo: string; onSessionLost: () => void; onClose: (changed: boolean) => void; fallbackFocus: () => HTMLElement | null;
};

export default function PupilStudyPlanSchedule({ scope, on, snapshot, review, returnTo, onSessionLost, onClose, fallbackFocus }: Props) {
  const { unitId, placementId, pupilId, contractVersion } = scope;
  const { level, label, period, attemptId, trigger } = review;
  const schoolYear = groupYear(on);
  const title = useRef<HTMLHeadingElement>(null);
  const [generation, setGeneration] = useState(0);
  const [checked, setChecked] = useState<{ current: StudyPlanCurrentReply; members: Membership[] | null } | null>(null);
  const [failed, setFailed] = useState(false);
  const [target, setTarget] = useState<StudyGroupMemberTarget | null>(null);
  const changed = useRef(false);

  function refresh() { setFailed(false); setChecked(null); setGeneration(n => n + 1); }
  useEffect(() => {
    if (target) return;
    const controller = new AbortController();
    const base = { contractVersion, unitId, pupilId, placementId, on };
    async function check() {
      const currentRequest = { ...base, view: 'current' as const };
      const current = parseStudyPlanReadReply(await api.post('/api/studieplaner/lasa', currentRequest, controller.signal), currentRequest);
      if (current.view !== 'current' || controller.signal.aborted) return;
      const request = { ...base, view: 'options' as const };
      const options = parseStudyPlanReadReply(await api.post('/api/studieplaner/lasa', request, controller.signal), request);
      if (controller.signal.aborted) return;
      const members = options.view === 'options' && options.status === 'available' ? options.options.filter((item): item is Membership =>
        item.kind === 'membership' && !!item.course && item.course.subjectCode === level.subjectCode
        && item.course.subjectVersion === level.subjectVersion && item.course.itemCode === level.itemCode
        && item.course.languageCode === level.languageCode) : null;
      setChecked({ current, members });
    }
    void check().catch(error => {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && (error.status === 401 || error.code === 'context_changed')) onSessionLost();
      else setFailed(true);
    });
    window.addEventListener('focus', refresh);
    return () => { controller.abort(); window.removeEventListener('focus', refresh); };
  }, [unitId, pupilId, placementId, contractVersion, on, level, generation, onSessionLost, target]);

  const current = checked?.current;
  const same = current && [current.current, current.draft].some(plan => plan?.planId === snapshot.planId && plan.revision === snapshot.revision);
  const matches = (item: { revision: number; levelId: string; attemptId: string }) =>
    item.revision === snapshot.revision && item.levelId === level.id && item.attemptId === attemptId;
  const gap = current?.uncoveredSchedule?.find(matches);
  const schedule = current?.schedule?.find(matches);
  function close() { if (!target) onClose(changed.current); }
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="max-h-[90dvh] min-w-0 overflow-y-auto sm:max-w-xl" initialFocus={title}
      finalFocus={() => trigger.isConnected ? trigger : fallbackFocus()} showCloseButton={false}>
      <DialogTitle ref={title} tabIndex={-1}>Publicerat schema · {label}</DialogTitle>
      <DialogDescription>Läsår {schoolYearLabel(schoolYear)} · Studieplan version {snapshot.revision} · Planerad period {period}</DialogDescription>
      {failed && <p role="alert" className="validation-warning">Schemat och gruppmedlemskapen kunde inte kontrolleras. Försök igen.</p>}
      {!checked && !failed && <output>Kontrollerar publicerade ämnespass och medlemskap…</output>}
      {checked && (!same ? <p className="validation-warning">Studieplanen har ändrats. Gå tillbaka och granska den nya versionen.</p> : <>
        {gap ? <p className="validation-warning">{gap.reason === 'unsupported_level'
          ? 'Aktiviteten behöver kontrolleras manuellt. Det går inte att avgöra vilka pass som hör till den.'
          : gap.reason === 'ambiguous_attempt' ? 'Flera studieförsök gör att passen inte kan kopplas entydigt till denna rad.'
          : 'Det saknas ett entydigt ämnespass i minst en publicerad del av den planerade perioden. Kontrollen visar inte vilken termin som berörs.'}</p>
          : <output>Den tidigare avvikelsen finns inte i den senaste kontrollen.</output>}
        {schedule && <p>Första matchade passet · {schedule.firstPassOn}{schedule.scheduledNow && ' · Schemalagd nu'}</p>}
        <div className="space-y-2">
          <h3 className="section-heading">Medlemskap på samma ämnesnivå</h3>
          <p className="text-sm text-muted-foreground">Visar aktiva och kommande medlemskap från {on}. Eleven kan också få undervisning via klassen.</p>
          {checked.members === null ? <p>Uppgifter om undervisningsgrupper saknas för datumet.</p> :
            checked.members.length ? <ul className="divide-y divide-border">{checked.members.map(member =>
              <li className="flex flex-wrap items-center justify-between gap-2 py-2" key={member.membershipId}>
                <span className="grid"><strong>{member.name}</strong>{member.startsOn} – {member.endsOn}</span>
                <Button type="button" variant="outline" aria-label={'Granska medlemskapet i ' + member.name} onClick={() =>
                  setTarget({ unitId, pupilId, schoolYear, membershipId: member.membershipId, groupId: member.groupId,
                    on: member.startsOn > on ? member.startsOn : on })}>Granska medlemskapet</Button>
              </li>)}</ul> : <p>Inget matchande medlemskap hittades. Använd Jämför förändring på studieplanen för att granska en klass eller grupp.</p>}
        </div>
        <div className="space-y-2">
          <p>Öppna skolans utkast i en ny flik för att granska planeringen. Ändringar i utkastet syns på elevkortet först efter publicering.</p>
          <a target="_blank" rel="noopener" className={buttonVariants({ variant: 'outline' })} href={'/?' + new URLSearchParams({
            vy: 'schema', planeringsskola: unitId, planeringslasar: String(schoolYear), fran: 'studieplan',
          })}>Granska schemautkastet</a>
        </div>
      </>)}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={!checked && !failed} onClick={refresh}>Kontrollera igen</Button>
        <Button type="button" onClick={close}>Tillbaka till studieplanen</Button>
      </div>
      {target && <StudyGroupMemberDialog target={target} canEdit returnTo={returnTo} returnLabel="Tillbaka till schemakontrollen"
        onSessionLost={onSessionLost} onChanged={() => { changed.current = true; }}
        onClose={() => { setTarget(null); refresh(); requestAnimationFrame(() => title.current?.focus()); }} />}
    </DialogContent>
  </Dialog>;
}
