'use client';
import { useEffect, useEffectEvent, useState } from 'react';
import { api, ApiError } from '@/lib/server-client.ts';
import { schoolActionDate, type IntakeSummary, type IntakeTarget } from '@/lib/school-actions.ts';
import { TaskDialog, useTaskContext } from './task-dialog';
import PupilIntakeWorkspace from './pupil-intake-workspace';

export function useIntakeActions(unitId: string, schoolYear: number, enabled: boolean, version: number) {
  const env = useTaskContext(), role = env?.context;
  const allowed = !!role && role.unitId === unitId && role.scopeKind === 'school' && ['rektor', 'administrator'].includes(role.function);
  const on = schoolActionDate(env?.today ?? '', schoolYear);
  const [read, setRead] = useState<{ key: string; summary: IntakeSummary | null; forbidden: boolean } | null>(null);
  const key = enabled && allowed ? JSON.stringify([env?.scopeKey, unitId, schoolYear, on, version]) : '';
  const lost = useEffectEvent(() => env?.onSessionLost());
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    api.post<IntakeSummary>('/api/elevmottagande/uppgifter', { unitId, schoolYear, on }, controller.signal).then(summary => {
      if (summary.unitId !== unitId || summary.schoolYear !== schoolYear || summary.on !== on || !Array.isArray(summary.cohorts)) throw Error();
      if (!controller.signal.aborted) setRead({ key, summary, forbidden: false });
    }).catch(error => {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && error.status === 401) lost();
      else setRead({ key, summary: null, forbidden: error instanceof ApiError && error.status === 403 });
    });
    return () => controller.abort();
  }, [key, unitId, schoolYear, on]);
  const current = key && read?.key === key ? read : null;
  return { summary: current?.summary ?? null, loading: !!key && !current, failed: !!current && !current.summary,
    limited: !allowed || current?.forbidden, ready: !!env?.setup?.scope.schools.some(s => s.id === unitId) && env.setup.schoolYears.includes(schoolYear), on };
}

export function IntakeActionDialog({ unitId, schoolYear, target, onClose, backLabel }: {
  unitId: string; schoolYear: number; target: IntakeTarget; onClose: () => void; backLabel: string;
}) {
  const env = useTaskContext();
  if (!env?.setup || env.context.unitId !== unitId) return null;
  return <TaskDialog title="Elevmottagande" backLabel={backLabel} onClose={onClose} ownBack>
    <PupilIntakeWorkspace context={env.context} epoch={env.epoch} setup={env.setup} schoolYear={schoolYear}
      initialScope={{ unitId, offeringId: target.offeringId, on: target.on }} focusClassId={target.classId}
      initialFilter={target.unplaced ? 'unplaced' : 'all'} returnLabel={backLabel} onReturnToSource={onClose} onSessionLost={env.onSessionLost}/>
  </TaskDialog>;
}
