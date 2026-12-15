'use client';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/server-client.ts';
import { parseElectiveRead, type ElectiveRead } from '@/lib/elective-block-contract.ts';
import { cohortText, intakeTarget, preparationTasks, type IntakeTarget } from '@/lib/school-actions.ts';
import type { SchemaForslag } from '@/lib/schema-contract.ts';
import { IntakeActionDialog, useIntakeActions } from '../intake-actions';
import { TaskDialog, TaskRow, useTaskContext } from '../task-dialog';
import ProtectedStudyGroups from '../protected-study-groups';
import type { SchemaUnderlagLas } from './use-underlag';

type GroupTarget = { id: string; name: string; blockId: string | null };
const backLabel = 'Tillbaka till Förbered';

function BlockPlacements({ unitId, schoolYear, target }: { unitId: string; schoolYear: number; target: GroupTarget }) {
  const env = useTaskContext(), [data, setData] = useState<ElectiveRead | null>(null), [failed, setFailed] = useState(false), [attempt, retry] = useState(0);
  const lost = useEffectEvent(() => env?.onSessionLost());
  useEffect(() => {
    const controller = new AbortController(), scope = { unitId, schoolYear };
    api.post('/api/valbara-block/lasa', scope, controller.signal).then(result => {
      if (!controller.signal.aborted) setData(parseElectiveRead(result, scope));
    }).catch(error => {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && error.status === 401) lost(); else setFailed(true);
    });
    return () => controller.abort();
  }, [unitId, schoolYear, attempt]);
  if (!data) return failed ? <p>Placeringarna kunde inte läsas. <Button type="button" onClick={() => { setFailed(false); retry(n => n + 1); }}>Försök igen</Button></p> : <output>Hämtar placeringar…</output>;
  const block = data.blocks.find(b => b.id === target.blockId), group = block?.groups.find(g => g.id === target.id);
  if (!block || !group) return <p>Gruppen saknas nu i blocket. Gå tillbaka och läs in underlaget igen.</p>;
  const rows = data.placements?.filter(p => p.groupId === group.id);
  return <div className="space-y-2"><h3>{block.name} · {group.name}</h3><p>{group.startsOn} – {group.endsOn}</p>
    {!rows ? <p>Ditt uppdrag ger ingen insyn i placeringarna.</p> : rows.length ? <ul>{rows.map(p => <li key={p.id}>{data.pupils?.find(r => r.id === p.pupilId)?.name} · {p.startsOn} – {p.endsOn ?? 'tills vidare'}</li>)}</ul>
      : <p>Inga synliga placeringar i det äldre blocket. Kontrollera elevvalen med ansvarig för blocket innan du ändrar gruppindelningen.</p>}</div>;
}

function Teachings({ basis, classId }: { basis: SchemaForslag; classId: string }) {
  const refs = new Set(basis.participants?.teachingRefs.filter(t => t.classIds.includes(classId)).map(t => t.ref));
  const rows = basis.fordelning.filter(row => refs.has(row.ref));
  return rows.length ? <details className="text-sm"><summary className="cursor-pointer text-primary">Visa berörd undervisning ({rows.length})</summary>
    <ul className="list-disc pl-5">{rows.map(row => <li key={row.ref}>{row.title} · {row.terms.map(t => t.term.toUpperCase()).join(' och ')}</li>)}</ul></details> : null;
}

export function usePreparationActions({ unitId, schoolYear, enabled, read, saved }: {
  unitId: string; schoolYear: number; enabled: boolean; read: SchemaUnderlagLas; saved: SchemaForslag | null;
}) {
  const env = useTaskContext(), [version, bump] = useState(0);
  const [opened, open] = useState<IntakeTarget | GroupTarget | null>(null);
  const panel = useRef<HTMLDivElement>(null), [checked, setChecked] = useState('');
  const intake = useIntakeActions(unitId, schoolYear, enabled, version);
  const basis = read.aktuell ? read.forslag : null;
  const tasks = basis ? preparationTasks(basis, intake.summary) : null;
  const busy = read.loading || intake.loading;
  const refresh = () => { bump(n => n + 1); read.reload(); };
  const returning = useEffectEvent(() => { if (!opened && !document.hidden) refresh(); });
  useEffect(() => {
    if (!enabled) return;
    const visible = () => returning();
    document.addEventListener('visibilitychange', visible);
    return () => document.removeEventListener('visibilitychange', visible);
  }, [enabled]);
  useEffect(() => {
    if (!enabled || !version || busy || !basis || intake.failed) return;
    const frame = requestAnimationFrame(() => setChecked(new Date().toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' })));
    return () => cancelAnimationFrame(frame);
  }, [version, busy, basis, enabled, intake.failed]);
  function close() {
    open(null); refresh();
    requestAnimationFrame(() => panel.current?.focus({ preventScroll: true }));
  }
  if (!env || !enabled) return { count: 0, content: null, refresh };
  const failure = intake.failed || !!read.error, canOpen = intake.ready && !intake.limited;
  const changed = saved && basis && saved.grundFingerprint !== basis.grundFingerprint;
  const count = (tasks?.count ?? 0) + (failure ? 1 : 0);
  const advice = 'Du kan ta fram ett förslag. Elevkrockar och plats i salar kan bara kontrolleras för kända deltagare.';
  if (!count && !busy && !version && !changed && !opened) return { count, content: null, refresh };
  return { count, refresh, content: <div tabIndex={-1} ref={panel} className="min-w-0 divide-y divide-border" data-preparation-actions>
    <output className="block text-sm text-muted-foreground">{busy ? 'Kontrollerar klasser och grupper…'
      : failure ? 'Alla uppgifter kunde inte kontrolleras.' : checked && basis ? `Kontrollerat igen kl. ${checked}. ${count ? 'Se vad som återstår nedan.' : 'Inga kvarstående uppgifter om deltagare i det lästa urvalet.'}` : null}</output>
    {failure && <TaskRow title={read.error ? 'Schemaunderlaget kunde inte läsas' : 'Elevmottagandet kunde inte kontrolleras'}
      detail={intake.limited ? 'Kontrollera elevplaceringarna med skolans rektor.' : 'Försök läsa in de aktuella uppgifterna på nytt.'}
      action={<Button type="button" variant="outline" onClick={refresh}>Försök läsa igen</Button>}/>}
    {basis && tasks && !busy && <>
      {tasks.cohorts.map(({ cohort, classes, empty }) => {
        const targets = empty.length ? empty : [classes[0]];
        return <div key={cohort.id}>{targets.map((c, i) => {
          const future = !c.count && c.next, target = intakeTarget(cohort, intake.on, c);
          const title = empty.length ? `${c.name} saknar elever i schemaunderlaget` : `${cohort.name} · Fördelningen är inte klar`;
          return <TaskRow key={c.id} title={title} detail={<>
            {empty.length === 0 && <p>{classes.map(x => `${x.name} har ${x.count} ${x.count === 1 ? 'elev' : 'elever'}`).join(' · ')} den {intake.on}.</p>}
            {future && <p>Första kommande placering gäller från {future}.</p>}
            {!!c.count && !!empty.length && <p>Elevregistret visar {c.count} i klassen den {intake.on}. Kontrollera perioden.</p>}
            {i === 0 && <p>{cohortText(cohort, intake.on)} {advice}</p>}
            {!canOpen && <p>Kontrollera kullen med skolans elevadministratör.</p>}</>}
            action={canOpen && <>
              {future && cohort.possible > 0 && <Button type="button" variant="outline" onClick={() => open({ ...target, unplaced: true })}>Fortsätt fördela</Button>}
              <Button type="button" variant="outline" onClick={() => open(target)}>{future ? 'Visa kommande placeringar'
                : target.unplaced ? empty.length ? 'Fördela elever i kullen' : 'Fortsätt fördela' : `Granska ${c.name}`}</Button>
            </>}>
            <Teachings basis={basis} classId={c.id}/>
          </TaskRow>;
        })}</div>;
      })}
      {tasks.missing.map(c => <TaskRow key={c.ref} title={`${c.name} saknar elever i schemaunderlaget`}
        detail={`Klassens placeringar kan inte bekräftas i ditt urval. Be skolans rektor kontrollera klassen. ${advice}`}><Teachings basis={basis} classId={c.ref}/></TaskRow>)}
      {tasks.groups.map(g => <TaskRow key={g.id} title={`${g.name} saknar deltagare i schemaunderlaget`} detail={advice}
        action={<Button type="button" variant="outline" onClick={() => open(g)}>{g.blockId ? 'Visa blockets placeringar' : `Granska ${g.name}`}</Button>}/>)}
      {changed && <p className="validation-warning">Underlaget skiljer sig från det sparade förslaget. Granska berörda pass innan du räknar om. Inga pass har flyttats.</p>}
    </>}
    {opened && ('offeringId' in opened ? <IntakeActionDialog unitId={unitId} schoolYear={schoolYear} target={opened} onClose={close} backLabel={backLabel}/>
      : <TaskDialog title={opened.name} backLabel={backLabel} dirtyPrefix="study-groups-" onClose={close}>
        {opened.blockId ? <BlockPlacements unitId={unitId} schoolYear={schoolYear} target={opened}/>
          : <ProtectedStudyGroups unitId={unitId} schoolYear={schoolYear} scopeKey={env.scopeKey} initialGroupId={opened.id} initialOn={intake.on} onSessionLost={env.onSessionLost}/>}
      </TaskDialog>)}
  </div> };
}
