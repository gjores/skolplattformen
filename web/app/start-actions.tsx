'use client';
import { useState, useEffect, useEffectEvent, useRef } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/server-client.ts';
import { parseValplanRead } from '@/lib/valplan-contract.ts';
import { parsePlanReadReply } from '@/lib/tjanst-contract.ts';
import { parseLasarReadReply } from '@/lib/lasar-contract.ts';
import { currentSchoolYear, schoolYearLabel } from '@/lib/pupil-register-model.ts';
import { allocationTasks, calendarTasks, choiceTasks, intakeTasks, type StartAction } from '@/lib/start-actions.ts';
import { useTaskContext, TaskDialog, TaskRow } from './task-dialog';
import { IntakeActionDialog, useIntakeActions } from './intake-actions';
import { usePlanDecisions } from './plan-decision-context';
import ProtectedValplaner from './protected-valplaner';
import ProtectedLasarWorkspace from './protected-lasar-workspace';
import TjanstWorkspace from './tjanst-workspace';

const backLabel = 'Tillbaka till Start';
type Read = { key: string; checked: string; tasks: StartAction[]; failed: string[] };

export function StartActions({ initialYear, identityKey }: { initialYear?: number; identityKey: string | null }) {
  const env = useTaskContext();
  if (!env || env.context.scopeKind === 'self') return null;
  const frame = env.context.function === 'huvudman';
  if (!frame && (!env.context.unitId || env.context.scopeKind !== 'school' || !['rektor', 'administrator'].includes(env.context.function))) return null;
  return <ScopedActions key={env.scopeKey} unitId={frame ? 'ram' : env.context.unitId!} initialYear={initialYear ?? currentSchoolYear(env.today)} identityKey={identityKey}/>;
}

function ScopedActions({ unitId, initialYear, identityKey }: { unitId: string; initialYear: number; identityKey: string | null }) {
  const env = useTaskContext()!, { context } = env, frame = unitId === 'ram';
  const [schoolYear, choose] = useState(initialYear), [version, bump] = useState(0), [read, setRead] = useState<Read | null>(null);
  const [opened, open] = useState<StartAction | null>(null), [last, remember] = useState<StartAction | null>(null);
  const panel = useRef<HTMLElement>(null), { refresh: updateDecisions } = usePlanDecisions();
  const year = currentSchoolYear(env.today);
  const years = [...new Set([schoolYear, year - 1, year, year + 1, ...(env.setup?.schoolYears ?? [])])].sort((a,b) => a - b);
  const intake = useIntakeActions(unitId, schoolYear, !frame, version);
  const key = JSON.stringify([env.scopeKey, unitId, schoolYear, version]);
  const lost = useEffectEvent(() => env.onSessionLost());
  const reload = () => bump(n => n + 1);
  const onVisible = useEffectEvent(() => { if (!document.hidden && !opened) reload(); });
  useEffect(() => {
    const visible = () => onVisible();
    document.addEventListener('visibilitychange', visible);
    return () => document.removeEventListener('visibilitychange', visible);
  }, []);
  useEffect(() => {
    const controller = new AbortController(), { signal } = controller, scope = { unitId, schoolYear };
    const request = { target: frame ? { kind: 'frame' as const } : { kind: 'school' as const, unitId }, schoolYear, versionId: null };
    const sources: [string, Promise<StartAction[]>][] = [
      ['Läsår', api.post('/api/lasar/lasa', request, signal).then(value => calendarTasks(parseLasarReadReply(value, request)))],
    ];
    if (!frame) sources.push(
      ['Valbara block', api.post('/api/valplaner/lasa', scope, signal).then(value => choiceTasks(parseValplanRead(value, scope)))],
      ['Tjänstefördelning', api.post('/api/tjanst/plan/lasa', scope, signal).then(value => allocationTasks(parsePlanReadReply(value, scope)))]);
    void Promise.allSettled(sources.map(([, result]) => result)).then(results => {
      if (signal.aborted) return;
      if (results.some(r => r.status === 'rejected' && r.reason instanceof ApiError && r.reason.status === 401)) { lost(); return; }
      setRead({ key, tasks: results.flatMap(r => r.status === 'fulfilled' ? r.value : []),
        failed: results.flatMap((r, i) => r.status === 'rejected' ? [sources[i][0]] : []),
        checked: new Date().toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' }) });
    });
    return () => controller.abort();
  }, [unitId, schoolYear, frame, key]);
  const current = read?.key === key ? read : null, loading = !current || intake.loading;
  const tasks = [...(intake.summary ? intakeTasks(intake.summary) : []), ...(current?.tasks ?? [])];
  const failed = [...(current?.failed ?? []), ...(intake.failed || !frame && !intake.ready && !intake.loading ? ['Elevmottagande'] : [])];
  const own = tasks.filter(task => !task.waiting), waiting = tasks.filter(task => task.waiting);
  const close = () => {
    remember(opened); open(null); reload(); updateDecisions();
    requestAnimationFrame(() => panel.current?.focus({ preventScroll: true }));
  };
  const stillOpen = last && tasks.find(t => t.id === last.id);
  const row = (task: StartAction) => <TaskRow key={task.id} title={task.title} detail={task.text}
    action={task.kind === 'intake' && !intake.ready ? null : <Button type="button" className="h-auto min-h-11 max-w-full whitespace-normal" variant="outline" onClick={() => open(task)}>{task.button}</Button>}/>;
  const common = { unitId, schoolYear, onSessionLost: env.onSessionLost };
  return <section ref={panel} tabIndex={-1} aria-labelledby="school-tasks-heading" className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="text-lg font-semibold" id="school-tasks-heading">Att åtgärda {!loading && <span className="status-badge">{own.length}</span>}</h2>
        <p className="text-sm text-muted-foreground">{frame ? context.organizerName : context.unitName} · {schoolYearLabel(schoolYear)}</p></div>
      <div className="flex flex-wrap items-center gap-2">
        <select className="min-h-11 rounded-md border border-input bg-background px-3" aria-label="Läsår för uppgifter" value={schoolYear} onChange={event => { remember(null); choose(Number(event.target.value)); }}>
          {years.map(y => <option value={y} key={y}>{schoolYearLabel(y)}</option>)}
        </select>
        <Button type="button" variant="outline" onClick={reload} disabled={loading}><RefreshCw aria-hidden/>Kontrollera igen</Button>
      </div>
    </div>
    <output className="block text-sm text-muted-foreground">{loading ? 'Kontrollerar uppgifter…' :
      <>Kontrollerat kl. {current?.checked}. {failed.length ? `Kunde inte kontrollera ${failed.join(', ')}. Försök igen.` :
        last ? stillOpen ? 'Uppgiften finns kvar. Se vad som återstår.' : `Uppgiften ”${last.title}” finns inte längre i urvalet.`
        : !own.length ? 'Inga egna åtgärder i de kontrollerade underlagen.' : null}</>}</output>
    {!loading && <><div className="divide-y divide-border">{own.slice(0, 4).map(row)}</div>
      {own.length > 4 && <details><summary className="cursor-pointer font-medium text-primary">Visa ytterligare {own.length - 4}</summary><div className="divide-y divide-border">{own.slice(4).map(row)}</div></details>}
      {!!waiting.length && <div className="divide-y divide-border"><h3 className="font-semibold">Väntar på andra ({waiting.length})</h3>{waiting.map(row)}</div>}</>}
    {opened?.kind === 'intake' ? <IntakeActionDialog {...common} target={opened.target} backLabel={backLabel} onClose={close}/> : opened &&
      <TaskDialog title={opened.title} backLabel={backLabel} onClose={close} dirtyPrefix="">
        {opened.kind === 'choice' ? <ProtectedValplaner {...common} scopeKey={env.scopeKey} initialValplanId={opened.planId} initialIssue={opened.issue}/>
          : opened.kind === 'allocation' ? <TjanstWorkspace {...common} context={context} epoch={env.epoch} identityKey={identityKey} initialBlocker={opened.code} embedded/>
          : <ProtectedLasarWorkspace {...common} schoolName={(frame ? context.organizerName : context.unitName) ?? ''} schoolTypes={[]}
            target={frame ? { kind: 'frame' } : undefined} actorRole={frame ? 'huvudman' : context.function === 'rektor' ? 'rektor' : 'skoladministrator'}/>}
      </TaskDialog>}
  </section>;
}
