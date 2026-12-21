import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { TaskContext } from '../../app/task-dialog';
import { StartActions } from '../../app/start-actions';
import PupilIntakeWorkspace from '../../app/pupil-intake-workspace';
import { UnsavedChangesProvider, useHasUnsaved } from '../../lib/unsaved-changes';
import { Dialog, DialogContent, DialogTitle } from '../../components/ui/dialog';
import { setKnownEpoch } from '../../lib/server-client';
import '../../app/globals.css';

setKnownEpoch(1);
const id = (n: number) => '59300000-0000-4000-8000-' + String(n).padStart(12, '0');
const query = new URLSearchParams(location.search);
const setup = { schoolYears: [2026, 2027], currentSchoolYear: 2026, endsAt: null, approverName: null, purposeCode: null,
  serverNow: '2026-12-14T09:00:00Z', scope: { schools: [{ id: id(1), name: 'Syntetisk skola A' }, { id: id(2), name: 'Syntetisk skola B' }], cases: [], groups: [] } };
const props = { context: { assignmentId: id(20), membershipId: id(21), customerId: id(22), organizerId: id(23),
  customerName: 'Kund', organizerName: 'Huvudman', unitId: id(1), unitName: 'Syntetisk skola A', function: 'rektor' as const,
  scopeKind: 'school', label: 'Rektor', valid: true, blocked: false }, epoch: 1, schoolYear: 2026, setup,
  onSessionLost: () => { document.title = 'Utloggad'; } };

function Example() {
  const [open, setOpen] = useState(true);
  const blocked = useHasUnsaved('navigation-block:');
  if (query.get('vy') === 'start') return <TaskContext.Provider value={{ ...props, scopeKey: 'example', today: '2026-12-14' }}><StartActions identityKey={null}/></TaskContext.Provider>;
  if (query.get('vy') === 'elevmottagande') return <TaskContext.Provider value={{ ...props, today: '2026-12-14', scopeKey: 'test' }}>
    <PupilIntakeWorkspace {...props} onRegister={() => {}} onGroups={(unitId, year) => { document.title = `Grupper ${unitId} ${year}`; }} />
  </TaskContext.Provider>;
  if (!open) return <p>Åter i Förbered</p>;
  return <Dialog open onOpenChange={visible => { if (!visible && !blocked) setOpen(false); }}>
    <DialogContent className="max-h-[92dvh] min-w-0 overflow-y-auto sm:max-w-5xl" showCloseButton={false}>
      <DialogTitle>Fördela i kullen</DialogTitle>
      <PupilIntakeWorkspace {...props} initialScope={{ unitId: query.has('saknarMandat') ? id(99) : id(1), offeringId: id(3), on: '2026-12-14' }}
        initialFilter="unplaced" focusClassId={id(4)} returnLabel="Tillbaka till Förbered" onReturnToSource={() => setOpen(false)} />
    </DialogContent>
  </Dialog>;
}

createRoot(document.getElementById('root')!).render(<UnsavedChangesProvider><main><Example /></main></UnsavedChangesProvider>);
