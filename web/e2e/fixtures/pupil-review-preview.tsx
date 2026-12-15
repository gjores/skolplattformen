import { createRoot } from 'react-dom/client';
import PupilCard from '../../app/pupil-card';
import { UnsavedChangesProvider } from '../../lib/unsaved-changes';
import { setKnownEpoch } from '../../lib/server-client';
import '../../app/globals.css';

setKnownEpoch(1);
const id = (n: number) => '59300000-0000-4000-8000-' + String(n).padStart(12, '0');
const unitId = id(1), educationId = id(11);
const options = { schools: [{ id: unitId, name: 'Syntetisk skola' }],
  classes: ['SA26A', 'SA26B'].map((name, i) => ({ id: id(20 + i), name, unitId, educationId })),
  educations: [{ id: educationId, name: 'SA 2026', unitId, startYear: 2026 }], statuses: [], grades: [] };
createRoot(document.getElementById('root')!).render(<UnsavedChangesProvider><main className="pupil-register p-3">
  <PupilCard pupilId={id(2)} schoolYear={2026} today="2026-12-14" epoch={1} caseId={null} accessFunction="administrator"
    scopeKind="school" returnTo="/?vy=elever" initialStudyPlacementId={id(3)} options={options} schools={options.schools}
    loadUnitOptions={async () => options} onSessionLost={() => { document.title = 'Utloggad'; }} onChanged={() => {}} onBack={() => {}} />
</main></UnsavedChangesProvider>);
