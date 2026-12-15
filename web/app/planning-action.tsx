'use client';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { PlanLocation } from '@/lib/protected-plan-location.ts';
import { PlanningContextProvider, usePlanningContext } from './planning-context';
import ProtectedGymTimplanWorkspace from './protected-gym-timplan-workspace';
import ProtectedProgramplanWorkspace from './protected-programplan-workspace';
import { TaskDialog, useTaskContext } from './task-dialog';

type Props = { unitId: string; schoolYear: number; offeringId: string; backLabel: string; onClose: () => void; program?: boolean };

export function PlanningAction(props: Props) {
  const env = useTaskContext(), { unitId, schoolYear, program, backLabel, onClose } = props;
  const planning = { unitId, schoolYear, schoolform: 'gymnasium' as const };
  const [location, setLocation] = useState<PlanLocation>(() => program
    ? { view: 'programplaner', programplan: null, planning } : { view: 'timplaner', gym: null, planning });
  if (!env) return null;
  return <TaskDialog title={location.view === 'programplaner' ? 'Programplaner' : 'Timplaner'} backLabel={backLabel} onClose={onClose} dirtyPrefix="">
    <PlanningContextProvider active contextKey={env.scopeKey} location={location} onTransition={setLocation} onSessionLost={env.onSessionLost}>
      <PlanTarget {...props} location={location} change={setLocation}/>
    </PlanningContextProvider>
  </TaskDialog>;
}

function PlanTarget({ unitId, schoolYear, offeringId, location, change }: Props & { location: PlanLocation; change: (location: PlanLocation) => void }) {
  const env = useTaskContext()!, { selection, setup, error, loading, retry } = usePlanningContext();
  if (loading) return <output>Hämtar skolans planeringsunderlag…</output>;
  if (error) return <p role="alert">{error} <Button type="button" onClick={retry}>Försök läsa igen</Button></p>;
  if (!selection || setup?.customerId !== env.context.customerId || selection.unitId !== unitId || selection.schoolYear !== schoolYear || selection.schoolform !== 'gymnasium')
    return <p role="alert">Utbildningen kan inte visas för vald skola och läsår. Gå tillbaka och kontrollera uppdraget.</p>;
  const common = { context: env.context, epoch: env.epoch, onSessionLost: env.onSessionLost, initialEducation: { offeringId, unitId } };
  const planning = { unitId, schoolYear, schoolform: 'gymnasium' as const };
  if (location.view === 'programplaner') return <ProtectedProgramplanWorkspace {...common} initialPlan={location.programplan}
    onTimplan={source => change({ view: 'timplaner', planning, gym: typeof source === 'string' ? { kind: 'source', id: source, unitId, offeringId } : source })}/>;
  return <ProtectedGymTimplanWorkspace {...common} initialTarget={location.gym} onOpened={() => {}}
    onProgramplan={programplan => change({ view: 'programplaner', planning, programplan })}/>;
}
