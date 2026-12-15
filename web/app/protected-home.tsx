'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { TaskContext } from './task-dialog';
import ProtectedValplaner from './protected-valplaner';
import ProtectedStudyGroups from './protected-study-groups';
import SchemaWorkspace from './schema-workspace';
import Link from 'next/link';
import {
  BriefcaseBusiness,
  CalendarCheck,
  CalendarClock,
  CalendarDays,
  ClipboardList,
  GraduationCap,
  IdCard,
  House,
  LifeBuoy,
  ListChecks,
  ScrollText,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar';
import { aplJournalIdentityKey } from '@/lib/apl-plan-journal.ts';
import { tjanstJournalIdentityKey } from '@/lib/tjanst-journal.ts';
import { contextLabel } from '@/lib/access-rules.ts';
import { selectionFromQuery, selectionToQuery, type Selection } from '@/lib/pupil-register-model.ts';
import { api, ApiError, onEpochChange, setKnownEpoch } from '@/lib/server-client.ts';
import { announce, onSessionMessage, shouldLock, type LockReason } from '@/lib/session-channel.ts';
import {
  useRequestDiscard,
  UnsavedChangesProvider,
  useHasUnsaved,
} from '@/lib/unsaved-changes.tsx';
import ContextSwitch, {
  type ActiveContext,
  type AssignmentGroups,
  type SessionAssignment,
} from './context-switch';
import KundWorkspace from './kund-workspace';
import ProtectedSchoolWorkspace from './protected-school-workspace';
import LoggWorkspace from './logg-workspace';
import MandateWorkspace from './mandate-workspace';
import MfaStepUpNotice from './mfa-step-up';
import PupilRegisterWorkspace, { clearRegisterLocation } from './pupil-register-workspace';
import PupilIntakeWorkspace from './pupil-intake-workspace';
import ProtectedTimplanWorkspace from './protected-timplan-workspace';
import ProtectedGymTimplanWorkspace from './protected-gym-timplan-workspace';
import ProtectedProgramplanWorkspace, { type ClassStepTarget } from './protected-programplan-workspace';
import ProtectedPlanningOverview from './protected-planning-overview';
import { planningRowLocation } from '@/lib/protected-plan-location.ts';
import { normalizePlanLocation, planningCollectionLocation, planLocationQuery, readPlanLocation, type GymTimplanLocation, type OtherTimplanLocation, type PlanLocation, type ProgramplanLocation } from '@/lib/protected-plan-location.ts';
import { PlanningContextProvider, PlanningContextBar, usePlanningContext } from './planning-context';
import type { PlanningSelection, PlanningSetup } from '@/lib/planning-year-contract.ts';
import SchoolYearPicker, { type RegisterSetup } from './school-year-picker';
import WorkspaceStart from './workspace-start';
import { PlanDecisionProvider, DecisionIndicator } from './plan-decision-context';
import type { PlanDecisionItem } from '@/lib/plan-decision.ts';
import BemanningWorkspace from './bemanning-workspace';
import MinTjanst from './min-tjanst';
import PersonalWorkspace from './personal-workspace';
import TjanstPlanningArea, { type TjanstPlanningSelection } from './tjanst-planning-bar';
import TjanstWorkspace from './tjanst-workspace';
import LasarPlanningArea, { rememberLasarPlanning } from './lasar-planning-bar';
import ProtectedLasarWorkspace from './protected-lasar-workspace';
import { LasarOverviewContext, type LasarOpenTarget } from './protected-lasar-overview';
import type { LasarActorRole } from '@/lib/lasar-contract.ts';

export type ProtectedView = 'start' | 'skolor' | 'kund' | 'logg' | 'mandat' | 'anslutning' | 'elever' | 'elevmottagande' | 'timplaner' | 'programplaner'
  | 'lasar' | 'tjanst' | 'valplaner' | 'undervisningsgrupper' | 'schema' | 'min-tjanst' | 'personal' | 'bemanning' | 'stangt';

const PUPIL_FUNCTIONS = ['rektor', 'larare', 'administrator', 'elevhalsa', 'support'];
const canOpenIntake = (context: ActiveContext | null) => context?.scopeKind === 'school' && ['rektor', 'administrator'].includes(context.function);

export type SessionResponse = {
  identity: {
    issuer: string;
    subject: string;
    displayName: string | null;
    email: string | null;
  };
  assignments: SessionAssignment[];
  assignmentGroups: AssignmentGroups;
  context: ActiveContext | null;
  today: string;
  mfa: { acr: string | null; amr: string[]; authTime: string | null; proof: boolean };
  epoch: number;
  expiresAt: string;
  correlationId: string;
};

const PLANNING_FUNCTIONS = ['huvudman', 'rektor', 'administrator'];
const TJANST_FUNCTIONS = ['rektor', 'administrator'];
/** Läsår & skoldagar (05.1.1, D-07): sessionens uppdrag ger bara texter i tomläget; knappar styrs av serverns förmågor (A-01). */
const LASAR_ROLE: Record<string, LasarActorRole> = { huvudman: 'huvudman', rektor: 'rektor', administrator: 'skoladministrator' };
/** Egen tjänst (05.1-04B): läraren har bara Min tjänst. Servern nekar ändå allt annat; detta är vyvakten (D-03). */
const isSelf = (session: SessionResponse | null) => session?.context?.scopeKind === 'self';
/** Vyer som själva hanterar historik inom samma adress (tjvy, termin, personkort). */
const OWN_HISTORY: ProtectedView[] = ['tjanst', 'personal', 'min-tjanst'];
const isPlanningView = (value: ProtectedView): value is 'programplaner' | 'timplaner' => value === 'programplaner' || value === 'timplaner';
export function selectGymTimplanTarget(source: string | GymTimplanLocation,
  cached: { sourcePlanId: string; target: GymTimplanLocation } | null, currentUnitId: string | null | undefined): GymTimplanLocation {
  const requested: GymTimplanLocation = typeof source === 'string' ? { kind: 'source', id: source } : source;
  if (requested.kind === 'plan') return requested;
  const target = cached?.target;
  const unitId = requested.unitId ?? currentUnitId;
  return target?.kind === 'plan' && cached?.sourcePlanId === requested.id && typeof unitId === 'string'
    && target.unitId === unitId && (typeof currentUnitId !== 'string' || target.unitId === currentUnitId)
    && target.offeringId !== undefined && (requested.offeringId === undefined || target.offeringId === requested.offeringId)
    ? target : requested;
}
/** Läsåret börjar 1 juli (samma gräns som planeringsvalets aktuella läsår). */
function currentSchoolYear(today: string): number {
  const year = Number(today.slice(0, 4)), month = Number(today.slice(5, 7));
  return month >= 7 ? year : year - 1;
}
function sessionScope(value: SessionResponse | null | 'loading'): string {
  return value && value !== 'loading' && value.context?.valid && !value.context.blocked
    ? `${value.epoch}:${value.context.customerId}:${value.context.assignmentId}` : '';
}
function shellView(search: string, value: SessionResponse): ProtectedView {
  const role = value.context?.function ?? '', requested = new URLSearchParams(search).get('vy');
  if (isSelf(value)) return 'min-tjanst';
  if ((requested === 'tjanst' || requested === 'valplaner' || requested === 'undervisningsgrupper' || requested === 'schema') && TJANST_FUNCTIONS.includes(role) || (requested === 'personal' || requested === 'bemanning') && role === 'huvudman') return requested;
  if ((requested === 'start' || requested === 'lasar') && PLANNING_FUNCTIONS.includes(role)) return requested === 'lasar' ? 'lasar' : 'start';
  if (requested === 'skolor' && role === 'huvudman' || requested === 'kund' && role === 'kundadmin' || requested === 'logg' && role === 'granskare'
    || requested === 'mandat' && ['huvudman', 'rektor', 'elevhalsoansvarig'].includes(role)
    || requested === 'anslutning' && role === 'it') return requested as ProtectedView;
  const params = new URLSearchParams(search);
  if (requested === 'elevmottagande' && canOpenIntake(value.context)) return 'elevmottagande';
  if (PUPIL_FUNCTIONS.includes(role) && (requested === 'elever' || params.has('lasar') || params.has('skola'))) return 'elever';
  return startView(value);
}
function PlanningArea({ location, children }: { location: PlanLocation | null; children: (selection: PlanningSelection, setup: PlanningSetup) => ReactNode }) {
  const { setup, selection } = usePlanningContext();
  const blocked = useHasUnsaved('navigation-block:');
  const normalized = setup && location ? normalizePlanLocation(location, setup) : null;
  const canonical = !!location && !!normalized && planLocationQuery(location) === planLocationQuery(normalized.location);
  const [lastCanonical, setLastCanonical] = useState<PlanningSelection | null>(null);
  if (canonical && selection && JSON.stringify(lastCanonical) !== JSON.stringify(selection)) setLastCanonical(selection);
  // Raw URL targets and form may differ until the shell has accepted normalization.
  // Keep an existing writer on its last verified selection while its outcome is unknown.
  const writerSelection = canonical ? selection : blocked ? lastCanonical : null;
  const readable = setup && writerSelection && setup.units.some(unit => (writerSelection.unitId === null || unit.unitId === writerSelection.unitId)
    && (writerSelection.view === 'programplan' ? unit.canRead.programplan : unit.canRead[writerSelection.schoolform]));
  return <><PlanningContextBar/>{setup && writerSelection && readable ? children(writerSelection, setup) : null}</>;
}

function startView(session: SessionResponse): ProtectedView {
  if (isSelf(session)) return 'min-tjanst';
  if (PLANNING_FUNCTIONS.includes(session.context?.function ?? '')) return 'start';
  if (session.context?.function === 'granskare') return 'logg';
  if (session.context?.function === 'kundadmin') return 'kund';
  if (session.context?.function === 'it') return 'anslutning';
  if (session.context && ['huvudman', 'elevhalsoansvarig'].includes(session.context.function)) return 'mandat';
  if (session.context && PUPIL_FUNCTIONS.includes(session.context.function)) return 'elever';
  return 'stangt';
}

function ProtectedNavigation({
  session,
  view,
  setView,
  overview,
  onOverview,
  aplProcess,
  onApl,
}: {
  session: SessionResponse;
  view: ProtectedView;
  setView: (view: ProtectedView) => void;
  overview: boolean;
  onOverview: () => void;
  aplProcess: boolean;
  onApl: () => void;
}) {
  const { setOpenMobile } = useSidebar();
  const go = (next: ProtectedView) => {
    setView(next);
    setOpenMobile(false);
  };
  const fn = session.context?.function ?? '';
  const item = (target: ProtectedView, label: string, icon: ReactNode) => <SidebarMenuItem><SidebarMenuButton isActive={view === target} aria-current={view === target ? 'page' : undefined}
    onClick={() => go(target)} className="nav-button">{icon}<span>{label}</span></SidebarMenuButton></SidebarMenuItem>;
  if (isSelf(session)) return (
    <>
      <SidebarHeader className="brand-area">
        <div className="brand"><span className="brand-symbol"><GraduationCap size={23} /></span><span>skolplattform<span className="brand-dot">.</span></span></div>
        <div className="school protected-school"><span className="school-avatar">{session.context?.customerName.slice(0, 1) ?? 'S'}</span>
          <div><strong>{session.context?.customerName ?? 'Skyddad arbetsyta'}</strong><small>{session.context?.label ?? 'Egen tjänst'}</small></div></div>
      </SidebarHeader>
      <SidebarContent>
        <div className="nav-caption">ARBETSYTA</div>
        <SidebarMenu className="main-nav">{item('min-tjanst', 'Min tjänst', <BriefcaseBusiness size={19}/>)}</SidebarMenu>
      </SidebarContent>
      <SidebarFooter className="profile">
        <span className="avatar">{(session.identity.displayName ?? 'P').slice(0, 2).toUpperCase()}</span>
        <div><strong>{session.identity.displayName ?? 'Inloggad person'}</strong><small>{session.identity.email ?? session.identity.subject}</small></div>
      </SidebarFooter>
    </>
  );
  return (
    <>
      <SidebarHeader className="brand-area">
        <div className="brand">
          <span className="brand-symbol"><GraduationCap size={23} /></span>
          <span>skolplattform<span className="brand-dot">.</span></span>
        </div>
        <div className="school protected-school">
          <span className="school-avatar">{session.context?.customerName.slice(0, 1) ?? 'S'}</span>
          <div>
            <strong>{session.context?.customerName ?? 'Skyddad arbetsyta'}</strong>
            <small>{session.context?.label ?? 'Välj uppdrag'}</small>
          </div>
        </div>
      </SidebarHeader>
      <SidebarContent>
        <div className="nav-caption">ARBETSYTA</div>
        <SidebarMenu className="main-nav">
          {session.context && PLANNING_FUNCTIONS.includes(session.context.function) && <SidebarMenuItem>
            <SidebarMenuButton isActive={view === 'start'} aria-current={view === 'start' ? 'page' : undefined} onClick={() => go('start')} className="nav-button">
              <House size={19}/><span>Start</span>
            </SidebarMenuButton>
          </SidebarMenuItem>}
          {session.context?.function === 'huvudman' && <SidebarMenuItem><SidebarMenuButton isActive={view === 'skolor'} aria-current={view === 'skolor' ? 'page' : undefined} onClick={() => go('skolor')} className="nav-button"><House size={19}/><span>Skolor</span></SidebarMenuButton></SidebarMenuItem>}
          {fn === 'huvudman' && item('personal', 'Personal', <IdCard size={19}/>)}
          {session.context?.function === 'kundadmin' && (
            <SidebarMenuItem>
              <SidebarMenuButton isActive={view === 'kund'} aria-current={view === 'kund' ? 'page' : undefined} onClick={() => go('kund')} className="nav-button">
                <ShieldCheck size={19} /><span>Kundadministration</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          )}
          {session.context?.function === 'granskare' && (
            <SidebarMenuItem>
              <SidebarMenuButton isActive={view === 'logg'} aria-current={view === 'logg' ? 'page' : undefined} onClick={() => go('logg')} className="nav-button">
                <ScrollText size={19} /><span>Säkerhetslogg</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          )}
          {session.context && ['huvudman', 'rektor', 'elevhalsoansvarig', 'it'].includes(session.context.function) && (
            <SidebarMenuItem>
              <SidebarMenuButton isActive={view === 'mandat' || view === 'anslutning'} aria-current={view === 'mandat' || view === 'anslutning' ? 'page' : undefined} onClick={() => go(session.context?.function === 'it' ? 'anslutning' : 'mandat')} className="nav-button">
                <ShieldCheck size={19} /><span>{session.context.function === 'it' ? 'Lokal anslutning' : 'Mandat'}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          )}
          {session.context && PUPIL_FUNCTIONS.includes(session.context.function) && (
            <SidebarMenuItem>
              <SidebarMenuButton isActive={view === 'elever'} aria-current={view === 'elever' ? 'page' : undefined} onClick={() => go('elever')} className="nav-button">
                <Users size={19} /><span>Elever</span>
              </SidebarMenuButton>
              {canOpenIntake(session.context) && <SidebarMenuSub><SidebarMenuSubItem>
                <SidebarMenuSubButton href="?vy=elevmottagande" className="min-h-11" isActive={view === 'elevmottagande'} aria-current={view === 'elevmottagande' ? 'page' : undefined}
                  onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); go('elevmottagande'); } }}>Elevmottagande</SidebarMenuSubButton>
              </SidebarMenuSubItem></SidebarMenuSub>}
            </SidebarMenuItem>
          )}
        </SidebarMenu>
        {session.context && PLANNING_FUNCTIONS.includes(session.context.function) && <>
          <div className="nav-caption">PLANERING</div>
          <SidebarMenu className="main-nav" aria-label="Planering">
            <SidebarMenuItem><SidebarMenuButton data-testid="lasar-nav" isActive={!overview && view === 'lasar'} aria-current={!overview && view === 'lasar' ? 'page' : undefined}
              onClick={() => go('lasar')} className="nav-button"><CalendarCheck size={19}/><span>Läsår &amp; skoldagar</span></SidebarMenuButton></SidebarMenuItem>
            <SidebarMenuItem><SidebarMenuButton data-testid="planning-overview-nav" isActive={overview} aria-current={overview ? 'page' : undefined}
              onClick={() => { onOverview(); setOpenMobile(false); }} className="nav-button"><CalendarClock size={19}/><span>Läsårsöverblick</span></SidebarMenuButton></SidebarMenuItem>
            <SidebarMenuItem><SidebarMenuButton data-testid="programplan-list-nav" isActive={!overview && view === 'programplaner'} aria-current={!overview && view === 'programplaner' ? 'page' : undefined}
              onClick={() => go('programplaner')} className="nav-button"><ListChecks size={19}/><span>Programplaner</span></SidebarMenuButton></SidebarMenuItem>
            <SidebarMenuItem><SidebarMenuButton data-testid="timplan-list-nav" isActive={!overview && !aplProcess && view === 'timplaner'} aria-current={!overview && !aplProcess && view === 'timplaner' ? 'page' : undefined}
              onClick={() => go('timplaner')} className="nav-button"><CalendarClock size={19}/><span>Timplaner</span></SidebarMenuButton></SidebarMenuItem>
            <SidebarMenuItem><SidebarMenuButton data-testid="apl-planning-nav" isActive={aplProcess} aria-current={aplProcess ? 'page' : undefined} onClick={() => { onApl(); setOpenMobile(false); }} className="nav-button"><CalendarClock size={19}/><span>APL-planering</span></SidebarMenuButton></SidebarMenuItem>
            {TJANST_FUNCTIONS.includes(fn) && <SidebarMenuItem>
              <SidebarMenuButton isActive={view === 'valplaner'} aria-current={view === 'valplaner' ? 'page' : undefined} onClick={() => go('valplaner')} className="nav-button">
                <ListChecks size={19}/><span>Valbara block</span>
              </SidebarMenuButton>
              <SidebarMenuSub><SidebarMenuSubItem>
                <SidebarMenuSubButton href="?vy=undervisningsgrupper" className="min-h-11" isActive={view === 'undervisningsgrupper'} aria-current={view === 'undervisningsgrupper' ? 'page' : undefined}
                  onClick={event => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    go('undervisningsgrupper');
                  }}>Undervisningsgrupper</SidebarMenuSubButton>
              </SidebarMenuSubItem></SidebarMenuSub>
            </SidebarMenuItem>}
            {TJANST_FUNCTIONS.includes(fn) && item('tjanst', 'Tjänstefördelning', <BriefcaseBusiness size={19}/>)}
            {TJANST_FUNCTIONS.includes(fn) && item('schema', 'Schema', <CalendarDays size={19}/>)}
            {fn === 'huvudman' && item('bemanning', 'Bemanning', <ClipboardList size={19}/>)}
          </SidebarMenu>
        </>}
      </SidebarContent>
      <SidebarFooter className="profile">
        <span className="avatar">{(session.identity.displayName ?? 'P').slice(0, 2).toUpperCase()}</span>
        <div><strong>{session.identity.displayName ?? 'Inloggad person'}</strong><small>{session.identity.email ?? session.identity.subject}</small></div>
      </SidebarFooter>
    </>
  );
}

function LoginPanel({ error }: { error?: string | null }) {
  const params = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search);
  const returnToInvitation = params.get('till') === '/inbjudan';
  const denied = params.get('inloggning') === 'nekad';
  const code = params.get('kod') ?? 'okänd';
  const href = returnToInvitation ? '/api/auth/login?till=/inbjudan' : '/api/auth/login';
  return (
    <main id="workspace" className="blocked-start">
      <h1>Logga in för att arbeta i den skyddade provmiljön</h1>
      <p>Inloggningen sker hos den lokala testleverantören. Ingen kommunanslutning är godkänd i denna fas.</p>
      {error && <output role="alert">{error}</output>}
      {denied && <output role="alert">Inloggningen kunde inte slutföras. Kontakta pilotansvarig (kod: {code}).</output>}
      <a className="button" href={href}>Logga in</a>
    </main>
  );
}

function SessionLock({ reason, expired }: { reason: LockReason; expired?: boolean }) {
  const reload = useRef<HTMLButtonElement>(null);
  useEffect(() => reload.current?.focus(), []);
  return (
    <div className="session-lock">
      <Dialog open modal>
        <DialogContent role="alertdialog" aria-modal="true" showCloseButton={false} className="session-lock-card">
          <DialogTitle id="lock-title">
            {expired ? 'Uppdraget har upphört vid sin sluttid' : reason === 'context' ? 'Kontexten ändrades i en annan flik' : 'Du har loggats ut i en annan flik'}
          </DialogTitle>
          <DialogDescription>{expired ? 'Elevuppgifterna har tagits bort från vyn och kan inte läsas längre.' : 'Innehållet i den här fliken har rensats.'}</DialogDescription>
          <Button ref={reload} onClick={() => window.location.assign('/')}>Ladda om</Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ProtectedShell() {
  const requestDiscard = useRequestDiscard(), discardedPop = useRef(false);
  const [session, setSession] = useState<SessionResponse | null | 'loading'>(null);
  const identitySource = session && session !== 'loading' ? JSON.stringify([session.identity.issuer, session.identity.subject]) : null;
  const [valplanIntent,setValplanIntent]=useState<{key:string;unitId:string;schoolYear:number;valplanId:string|null;row:{timplanId:string;rowKey:string;year:number}|null}|null>(null);
  const [journalIdentity, setJournalIdentity] = useState<{ source: string; key: string; tjanst: string } | null>(null);
  useEffect(() => {
    let current = true;
    if (identitySource) {
      const [issuer, subject] = JSON.parse(identitySource) as [string, string];
      void Promise.all([aplJournalIdentityKey(issuer, subject), tjanstJournalIdentityKey(issuer, subject)])
        .then(([key, tjanst]) => { if (current) setJournalIdentity({ source: identitySource, key, tjanst }); }).catch(() => { if (current) setJournalIdentity(null); });
    }
    return () => { current = false; };
  }, [identitySource]);
  const aplIdentityKey = journalIdentity?.source === identitySource ? journalIdentity?.key ?? null : null;
  const tjanstIdentityKey = journalIdentity?.source === identitySource ? journalIdentity?.tjanst ?? null : null;
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [lock, setLock] = useState<LockReason | null>(null);
  const [view, setView] = useState<ProtectedView>('stangt');
  const [programplanTarget, setProgramplanTarget] = useState<ProgramplanLocation | null>(null);
  const [classStepIntent, setClassStepIntent] = useState<{ scope: string; target: ClassStepTarget } | null>(null);
  const [timplanTarget, setTimplanTarget] = useState<GymTimplanLocation | null>(null);
  const [otherTimplanTarget, setOtherTimplanTarget] = useState<OtherTimplanLocation | null>(null);
  const [timplanMode, setTimplanMode] = useState<'gym' | 'other'>('gym');
  const [planNavigation, setPlanNavigation] = useState(0);
  const locationRef = useRef('');
  const locationStateRef = useRef<unknown>(null);
  const viewRef = useRef<ProtectedView>('stangt');
  const [planningLocation, setPlanningLocation] = useState<PlanLocation | null>(null);
  const planningLocationRef = useRef<PlanLocation | null>(null);
  const registerSelectionRef = useRef<{ key: string; selection: Selection } | null>(null);
  const [navigationNotice, setNavigationNotice] = useState<string | null>(null);
  const lastGymPlan = useRef<{ sourcePlanId: string; target: GymTimplanLocation } | null>(null);
  const [registerSetup, setRegisterSetup] = useState<RegisterSetup | null>(null);
  const [schoolYear, setSchoolYear] = useState<number | null>(null);
  const [registerError, setRegisterError] = useState<string | null>(null);
  const [registerRetry, setRegisterRetry] = useState(0);
  const [help, setHelp] = useState(false);
  const [mfaRequired, setMfaRequired] = useState(false);
  // Återkomst från en step-up där kontot saknar registrerad engångskod.
  const [stepUpWithoutOtp, setStepUpWithoutOtp] = useState(false);
  const hasUnsaved = useHasUnsaved();
  const navigationBlocked = useHasUnsaved('navigation-block:');
  const contextKey = sessionScope(session);
  const epochRef = useRef<number | null>(null);

  const sessionLoad = useRef(0);
  const sessionRef = useRef<SessionResponse | null>(null);
  const clearSession = useCallback((preserveAuthentication = false) => {
    sessionLoad.current += 1; sessionRef.current = null; epochRef.current = null;
    locationRef.current = ''; locationStateRef.current = null; viewRef.current = 'stangt';
    planningLocationRef.current = null; registerSelectionRef.current = null;
    setPlanningLocation(null); setNavigationNotice(null); setView('stangt');
    // Avbryt även redan hämtade men ännu inte levererade elev-/CSV-svar.
    setKnownEpoch(null);
    clearRegisterLocation(preserveAuthentication); setRegisterSetup(null); setSchoolYear(null); setHelp(false); setSession(null);
    setProgramplanTarget(null); setTimplanTarget(null); setOtherTimplanTarget(null); setTimplanMode('gym'); lastGymPlan.current = null;
    setClassStepIntent(null);
  }, []);
  const lockChangedContext = useCallback(() => {
    const wasSupport = sessionRef.current?.context?.function === 'support';
    clearSession();
    setLock('context');
    if (!wasSupport) return;

    // En ändrad epok kan komma före den lokala sluttidstimern. Kontrollera
    // serverns orsak efter att innehållet rensats; ett annat kontextbyte får
    // aldrig visas som ett utgånget uppdrag. Läs inga elevuppgifter ur svaret.
    const lockedLoad = sessionLoad.current;
    void fetch('/api/elever/urval', {
      credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' },
    }).then(async response => {
      if (response.status !== 403) return;
      const body: unknown = await response.json().catch(() => null);
      if (lockedLoad === sessionLoad.current && body && typeof body === 'object' &&
          'code' in body && body.code === 'assignment_expired') setExpired(true);
    }).catch(() => { /* Den generiska låstexten kvarstår om servern inte kan nås. */ });
  }, [clearSession]);
  const loadSession = useCallback(async () => {
    const current = ++sessionLoad.current;
    if (!sessionRef.current) setSession('loading');
    // En annan begäran som får 401 eller ny epok avbryter pågående begäranden,
    // även denna sessionskontroll. Den senaste kontrollen görs då om i stället för
    // att vyn blir kvar i laddningsläget.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const loaded = await api.get<SessionResponse>('/api/session');
        if (current !== sessionLoad.current) return;
        epochRef.current = loaded.epoch;
        setKnownEpoch(loaded.epoch);
        const previous = sessionRef.current;
        const changed = previous !== null && (previous.epoch !== loaded.epoch || previous.context?.assignmentId !== loaded.context?.assignmentId || previous.context?.customerId !== loaded.context?.customerId);
        if (changed) {
          clearRegisterLocation(); setRegisterSetup(null); setSchoolYear(null); setHelp(false);
          registerSelectionRef.current = null; planningLocationRef.current = null; setPlanningLocation(null);
          locationRef.current = ''; locationStateRef.current = null; setNavigationNotice(null);
          lastGymPlan.current = null;
        }
        sessionRef.current = loaded;
        setSession(loaded);
        if (!previous || changed) {
          setClassStepIntent(null);
          const location = !changed && !isSelf(loaded) && ['huvudman','rektor','administrator'].includes(loaded.context?.function ?? '') ? readPlanLocation(window.location.search) : null;
          const nextView = location?.view ?? shellView(window.location.search, loaded);
          setView(nextView); viewRef.current = nextView;
          planningLocationRef.current = location; setPlanningLocation(location);
          setProgramplanTarget(location?.view === 'programplaner' ? location.programplan : null);
          setTimplanTarget(location?.view === 'timplaner' ? location.gym : null);
          setOtherTimplanTarget(location?.view === 'timplaner' ? location.other ?? null : null);
          setTimplanMode(location?.view === 'timplaner' && (location.other || location.planning?.schoolform && location.planning.schoolform !== 'gymnasium') ? 'other' : 'gym');
          locationRef.current = window.location.pathname + window.location.search; locationStateRef.current = window.history.state;
        }
        setMfaRequired(false);
        return;
      } catch (error) {
        if (current !== sessionLoad.current) return;
        if (error instanceof DOMException && error.name === 'AbortError') continue;
        if (error instanceof ApiError && error.status === 401) {
          epochRef.current = null;
          setKnownEpoch(null);
        }
        // Första oinloggade kontrollen måste behålla inbjudans returväg och IdP-felet.
        // Efter en faktiskt laddad session gäller alltid fullständig rensning.
        clearSession(sessionRef.current === null);
        return;
      }
    }
    if (current === sessionLoad.current) clearSession(sessionRef.current === null);
  }, [clearSession]);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get('verifiering') === 'saknar-engangskod') {
      queueMicrotask(() => setStepUpWithoutOtp(true));
      url.searchParams.delete('verifiering');
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => void loadSession());
    const stopMessages = onSessionMessage((message) => {
      const result = shouldLock({ knownEpoch: epochRef.current }, message);
      if (result.lock && result.reason) {
        if (result.reason === 'context') lockChangedContext();
        else { clearSession(); setLock(result.reason); }
      }
    });
    const stopEpoch = onEpochChange(() => {
      lockChangedContext();
    });
    const revalidate = () => {
      if (document.visibilityState === 'visible') void loadSession();
    };
    const pageShow = () => void loadSession();
    document.addEventListener('visibilitychange', revalidate);
    window.addEventListener('pageshow', pageShow);
    return () => {
      stopMessages();
      stopEpoch();
      document.removeEventListener('visibilitychange', revalidate);
      window.removeEventListener('pageshow', pageShow);
    };
  }, [loadSession, clearSession, lockChangedContext]);

  async function canNavigate() {
    if (navigationBlocked) { setNavigationNotice('Invänta sparandet eller läs sparstatus innan du lämnar vyn.'); return false; }
    if (hasUnsaved && !(await requestDiscard())) return false;
    setNavigationNotice(null); return true;
  }
  const currentRegisterSelection = useCallback((search = window.location.search): Selection | null => {
    if (!registerSetup || schoolYear === null || !contextKey) return null;
    const saved = registerSelectionRef.current?.key === contextKey ? registerSelectionRef.current.selection : null;
    const defaults: Selection = saved ?? { schoolYear, unitId: registerSetup.scope.schools[0]?.id ?? '', classId: null, educationId: null, grade: null, status: null, page: 1 };
    const requested = selectionFromQuery(search, defaults);
    const valid = (value: Selection | null): value is Selection => !!value && registerSetup.schoolYears.includes(value.schoolYear)
      && registerSetup.scope.schools.some(unit => unit.id === value.unitId);
    return valid(requested) ? requested : valid(saved) ? saved : valid(defaults) ? defaults : null;
  }, [contextKey, registerSetup, schoolYear]);
  const rememberRegister = useCallback((search = window.location.search) => {
    const selected = currentRegisterSelection(search);
    if (selected) registerSelectionRef.current = { key: contextKey, selection: selected };
  }, [contextKey, currentRegisterSelection]);
  function writePlanLocation(location: PlanLocation, replace = false) {
    // Old child callbacks cannot restore an address after a forced context/session clear.
    if (!contextKey || sessionScope(sessionRef.current) !== contextKey) return;
    const url = window.location.pathname + planLocationQuery(location);
    if (window.location.pathname + window.location.search !== url) window.history[replace ? 'replaceState' : 'pushState'](null, '', url);
    locationRef.current = url; locationStateRef.current = window.history.state;
    planningLocationRef.current = location; setPlanningLocation(location);
  }
  // These callbacks follow the workspace's actual scoped read. An explicit
  // former school follows the verified target; an all-school selection stays all.
  function planningAfterOpened(unitId: string | undefined) {
    const prior = planningLocationRef.current?.planning;
    const scopeChanged = !!unitId && typeof prior?.unitId === 'string' && prior.unitId !== unitId;
    return { scopeChanged, planning: scopeChanged ? { ...prior, unitId, page: 1, selectionRevision: null } : prior };
  }
  function programplanOpened(target: ProgramplanLocation | null, options?: { openClasses: boolean }) {
    if (sessionScope(sessionRef.current) !== contextKey) return;
    const prior = planningLocationRef.current;
    const firstOpenedTarget = !!target && prior?.view === 'programplaner' && !prior.programplan && !prior.overview;
    const next = planningAfterOpened(target?.unitId);
    // A changed school remounts the workspace. Pin the new verified target
    // before its selection changes, so a previous row cannot be reopened.
    if (next.scopeChanged) setProgramplanTarget(target);
    const transfer = next.scopeChanged && options?.openClasses === true && !!target?.unitId;
    if (transfer) setClassStepIntent({ scope: contextKey, target: { offeringId: target.offeringId, planId: target.planId, unitId: target.unitId! } });
    else setClassStepIntent(previous => previous?.scope === contextKey && previous.target.offeringId === target?.offeringId
      && previous.target.planId === target.planId && previous.target.unitId === target.unitId ? previous : null);
    // Preserve the annual list for Back without remounting this verified workspace.
    // Existing targets and explicit null (local return or absent candidate) replace.
    writePlanLocation({ view: 'programplaner', programplan: target, planning: next.planning,
      ...(target && prior?.view === 'programplaner' ? { relativeYear: prior.relativeYear, allYears: prior.allYears } : {}) }, !firstOpenedTarget);
    return transfer;
  }
  function classStepMounted(target: ClassStepTarget) {
    if (sessionScope(sessionRef.current) !== contextKey) return;
    setClassStepIntent(previous => previous?.scope === contextKey && previous.target.offeringId === target.offeringId
      && previous.target.planId === target.planId && previous.target.unitId === target.unitId ? null : previous);
  }
  function gymTimplanOpened(target: GymTimplanLocation | null, sourcePlanId?: string) {
    if (sessionScope(sessionRef.current) !== contextKey) return;
    const prior = planningLocationRef.current;
    const firstOpenedTarget = !!target && prior?.view === 'timplaner' && !prior.gym && !prior.other && !prior.overview;
    const next = planningAfterOpened(target?.unitId);
    if (next.scopeChanged) setTimplanTarget(target);
    if (target?.kind === 'plan' && sourcePlanId) lastGymPlan.current = { sourcePlanId, target };
    writePlanLocation({ view: 'timplaner', gym: target, planning: next.planning, ...(prior?.view === 'timplaner' && prior.process === 'apl' ? { process: 'apl' as const } : {}),
      ...(target && prior?.view === 'timplaner' ? { relativeYear: prior.relativeYear, allYears: prior.allYears } : {}) }, !firstOpenedTarget);
  }
  function otherTimplanOpened(target: OtherTimplanLocation | null) {
    if (sessionScope(sessionRef.current) !== contextKey) return;
    const prior = planningLocationRef.current;
    const firstOpenedTarget = !!target && prior?.view === 'timplaner' && !prior.gym && !prior.other && !prior.overview;
    const next = planningAfterOpened(target?.unitId);
    if (next.scopeChanged) setOtherTimplanTarget(target);
    // URL columns are written only after the workspace has read the actual
    // annual binding. Current draft matrices carry no historical column claim.
    writePlanLocation({ view: 'timplaner', gym: null, ...(target ? { other: target } : {}), planning: next.planning }, !firstOpenedTarget);
  }
  function planningFor(next: 'programplaner' | 'timplaner'): PlanLocation {
    const prior = planningLocationRef.current;
    return next === 'programplaner' ? { view: next, programplan: null, planning: prior?.planning }
      : { view: next, gym: null, planning: prior?.planning };
  }
  // Programplan and gymnasium timplan share Åk 1–3. Their cross-links keep the
  // chosen year; lists, overviews, GR/IM and APL do not carry it.
  function gymMatrixYear(): Pick<PlanLocation, 'relativeYear' | 'allYears'> {
    const prior = planningLocationRef.current;
    if (!prior || prior.overview || (prior.view === 'programplaner' ? !prior.programplan : !prior.gym || prior.other || prior.process === 'apl')) return {};
    return { ...(prior.relativeYear !== undefined ? { relativeYear: prior.relativeYear } : {}),
      ...(prior.allYears !== undefined ? { allYears: prior.allYears } : {}) };
  }
  function applyPlanningLocation(location: PlanLocation) {
    setClassStepIntent(null);
    setProgramplanTarget(location.view === 'programplaner' ? location.programplan : null);
    setTimplanTarget(location.view === 'timplaner' ? location.gym : null);
    setOtherTimplanTarget(location.view === 'timplaner' ? location.other ?? null : null);
    setTimplanMode(location.view === 'timplaner' && (location.other || location.planning?.schoolform && location.planning.schoolform !== 'gymnasium') ? 'other' : 'gym');
    planningLocationRef.current = location; setPlanningLocation(location); setView(location.view); viewRef.current = location.view;
  }
  function transitionPlanning(location: PlanLocation, mode: 'push' | 'replace') {
    if (!contextKey || sessionScope(sessionRef.current) !== contextKey) return;
    // User changes have already passed the provider's block/discard gate.
    setNavigationNotice(null);
    applyPlanningLocation(location); if (mode === 'push') setPlanNavigation(value => value + 1);
    writePlanLocation(location, mode === 'replace');
  }
  async function openDecision(item: PlanDecisionItem) {
    if (!(await canNavigate())) return;
    if (view === 'elever') rememberRegister();
    const planning = { schoolform: 'gymnasium' as const, unitId: item.unitId, query: '', status: 'all' as const,
      cohortRelation: 'all' as const, archive: 'all' as const, grade: null, page: 1, selectionRevision: null };
    const location: PlanLocation = item.kind === 'programplan'
      ? { view: 'programplaner', programplan: { offeringId: item.offeringId, planId: item.planId, version: item.version }, planning, allYears: true }
      : { view: 'timplaner', gym: { kind: 'plan', id: item.planId, offeringId: item.offeringId, unitId: item.unitId!, version: item.version }, planning, allYears: true };
    applyPlanningLocation(location); setPlanNavigation(value => value + 1); writePlanLocation(location);
  }
  async function goToProgramplan(target: ProgramplanLocation) {
    if (!(await canNavigate())) return;
    if (view === 'elever') rememberRegister();
    const prior = planningFor('programplaner');
    const location: PlanLocation = { ...prior, ...gymMatrixYear(), view: 'programplaner', programplan: target, planning: { ...prior.planning, ...(target.unitId ? { unitId: target.unitId } : {}) } };
    applyPlanningLocation(location); setPlanNavigation(value => value + 1); writePlanLocation(location);
  }
  async function goToTimplan(source: string | GymTimplanLocation) {
    if (!(await canNavigate())) return;
    if (view === 'elever') rememberRegister();
    const prior = planningFor('timplaner'), cached = lastGymPlan.current;
    const target = selectGymTimplanTarget(source, cached, prior.planning?.unitId);
    const location: PlanLocation = { ...prior, ...gymMatrixYear(), view: 'timplaner', gym: target, planning: { ...prior.planning, schoolform: 'gymnasium',
      ...(target.unitId ? { unitId: target.unitId } : {}) } };
    applyPlanningLocation(location); setPlanNavigation(value => value + 1); writePlanLocation(location);
  }
  async function goToApl(target: GymTimplanLocation | null = null) {
    if (!(await canNavigate())) return;
    if (view === 'elever') rememberRegister();
    const prior = planningFor('timplaner');
    const location: PlanLocation = { view: 'timplaner', process: 'apl', gym: target,
      planning: { ...prior.planning, schoolform: 'gymnasium', page: 1, selectionRevision: null,
        ...(target?.unitId ? { unitId: target.unitId } : {}) } };
    applyPlanningLocation(location); setPlanNavigation(value => value + 1); writePlanLocation(location);
  }
  async function navigateOverview() {
    if (!(await canNavigate())) return;
    if (view === 'elever') rememberRegister();
    const prior = planningLocationRef.current, next = prior?.view ?? 'timplaner';
    const location: PlanLocation = { ...planningFor(next), overview: true, planning: { ...prior?.planning, page: 1, selectionRevision: null } };
    applyPlanningLocation(location); setPlanNavigation(value => value + 1); writePlanLocation(location);
  }
  async function chooseOverviewCollection(next: PlanningSelection['view'], schoolform: PlanningSelection['schoolform'], setup: PlanningSetup) {
    if (!(await canNavigate())) return;
    const result = planningCollectionLocation(planningLocationRef.current ?? planningFor('timplaner'), next, schoolform, setup);
    applyPlanningLocation(result.location); setNavigationNotice(result.normalizationNotice); setPlanNavigation(value => value + 1); writePlanLocation(result.location);
  }
  async function navigate(next: ProtectedView) {
    if (next === view && !isPlanningView(next) || !(await canNavigate())) return;
    if (view === 'elever') rememberRegister();
    setClassStepIntent(null);
    setProgramplanTarget(null); setTimplanTarget(null); setOtherTimplanTarget(null); setPlanNavigation(value => value + 1);
    if (isPlanningView(next)) {
      const location = planningFor(next); applyPlanningLocation(location); writePlanLocation(location);
    } else {
      if (next === 'elever') {
        const selected = currentRegisterSelection('');
        if (selected) { registerSelectionRef.current = { key: contextKey, selection: selected }; setSchoolYear(selected.schoolYear); }
        const query = selected ? selectionToQuery(selected) : '?vy=elever';
        window.history.pushState(null, '', window.location.pathname + query);
      } else if (next === 'elevmottagande') {
        const selected = currentRegisterSelection();
        const selectedYear = view === 'elever' ? selected?.schoolYear ?? schoolYear : schoolYear;
        const params = new URLSearchParams({ vy: next, ...(selectedYear ? { lasar: String(selectedYear) } : {}),
          ...(view === 'elever' && selected?.unitId ? { skola: selected.unitId } : {}) });
        window.history.pushState(null, '', window.location.pathname + '?' + params);
      } else window.history.pushState(null, '', window.location.pathname + `?vy=${next}`);
      locationRef.current = window.location.pathname + window.location.search; locationStateRef.current = window.history.state;
      setView(next); viewRef.current = next;
    }
  }
  useEffect(() => {
    const pop = (event: PopStateEvent) => {
      const discarded = discardedPop.current; discardedPop.current = false;
      const activeSession = sessionRef.current;
      if (!sessionScope(activeSession) || !activeSession || !locationRef.current) return;
      const location = PLANNING_FUNCTIONS.includes(activeSession.context?.function ?? '') && !isSelf(activeSession) ? readPlanLocation(window.location.search) : null;
      const nextView = location?.view ?? shellView(window.location.search, activeSession);
      const priorView = viewRef.current;
      // Tjänstefördelningens flikar och termin samt personkortet hör till vyns egen lyssnare.
      if (priorView === nextView && !location && OWN_HISTORY.includes(nextView)) {
        locationRef.current = window.location.pathname + window.location.search; locationStateRef.current = window.history.state;
        return;
      }
      // Register list/card pops belong to its own existing listener. Never normalize them as planning.
      if (priorView === 'elever' && nextView === 'elever' && !location) {
        locationRef.current = window.location.pathname + window.location.search; locationStateRef.current = window.history.state;
        return;
      }
      event.stopImmediatePropagation();
      if (navigationBlocked || hasUnsaved && !discarded) {
        // Historiken har redan flyttats. Adressen återställs direkt så att den stämmer med vyn
        // medan frågan är öppen; målet ligger då alltid precis före den återställda posten.
        window.history.pushState(locationStateRef.current, '', locationRef.current);
        if (navigationBlocked) setNavigationNotice('Invänta sparandet eller läs sparstatus innan du lämnar vyn.');
        else void requestDiscard().then(leave => { if (leave) { discardedPop.current = true; window.history.back(); } });
        return;
      }
      if (priorView === 'elever') rememberRegister(new URL(locationRef.current, window.location.origin).search);
      setNavigationNotice(null); setPlanNavigation(value => value + 1);
      setClassStepIntent(null);
      if (location) applyPlanningLocation(location);
      else {
        setProgramplanTarget(null); setTimplanTarget(null); setOtherTimplanTarget(null);
        if (nextView === 'elever') {
          const selected = currentRegisterSelection();
          if (selected) { registerSelectionRef.current = { key: contextKey, selection: selected }; setSchoolYear(selected.schoolYear);
            if (!selectionFromQuery(window.location.search, selected)) window.history.replaceState(null, '', window.location.pathname + selectionToQuery(selected)); }
        }
        if (nextView === 'elevmottagande' && registerSetup) {
          const year = Number(new URLSearchParams(window.location.search).get('lasar'));
          if (registerSetup.schoolYears.includes(year)) setSchoolYear(year);
        }
        setView(nextView); viewRef.current = nextView;
      }
      locationRef.current = window.location.pathname + window.location.search; locationStateRef.current = window.history.state;
    };
    window.addEventListener('popstate', pop, true); return () => window.removeEventListener('popstate', pop, true);
  }, [navigationBlocked, hasUnsaved, contextKey, currentRegisterSelection, rememberRegister, registerSetup, requestDiscard]);

  const registerContextKey = session && session !== 'loading' && session.context?.valid ? `${session.epoch}-${session.context.customerId}-${session.context.assignmentId}` : null;
  useEffect(() => {
    const currentSession = sessionRef.current;
    // Egen tjänst monterar aldrig elevregistret och läser inte dess urval (D-03).
    if (!currentSession || !currentSession.context?.valid || !PUPIL_FUNCTIONS.includes(currentSession.context.function) || isSelf(currentSession)) return;
    const scope = sessionScope(currentSession);
    const abort = new AbortController();
    let timer: number | undefined;
    queueMicrotask(() => { if (!abort.signal.aborted) { setRegisterSetup(null); setRegisterError(null); } });
    void api.get<RegisterSetup>('/api/elever/urval', abort.signal).then(setup => {
      if (abort.signal.aborted || sessionScope(sessionRef.current) !== scope) return;
      const saved = registerSelectionRef.current?.key === scope ? registerSelectionRef.current.selection : null;
      const params = new URLSearchParams(window.location.search);
      const requested = !readPlanLocation(window.location.search) && params.has('lasar') ? Number(params.get('lasar')) : saved?.schoolYear ?? setup.currentSchoolYear;
      setSchoolYear(setup.schoolYears.includes(requested) ? requested : setup.currentSchoolYear);
      setRegisterSetup(setup);
      if (setup.endsAt) {
        const remaining = Date.parse(setup.endsAt) - Date.parse(setup.serverNow);
        timer = window.setTimeout(() => {
          clearSession(); setExpired(true); setLock('context');
        }, Math.max(0, Math.min(remaining, 2_147_000_000)));
      }
    }).catch(caught => {
      if (abort.signal.aborted || sessionScope(sessionRef.current) !== scope || caught instanceof DOMException && caught.name === 'AbortError') return;
      if (caught instanceof ApiError && caught.status === 401) { clearSession(); return; }
      setRegisterError(caught instanceof ApiError && caught.code === 'audit_unavailable' ? 'Åtgärden kunde inte slutföras eftersom säkerhetsloggen inte är tillgänglig.' : 'Elevregistrets urval kunde inte hämtas. Försök igen.');
    });
    return () => { abort.abort(); if (timer !== undefined) window.clearTimeout(timer); };
  }, [registerContextKey, registerRetry, clearSession]);

  // Tjänstefördelning och Bemanning delar planeringsvalets skola och läsår utan att skriva dem i adressen.
  function tjanstPlanning(): Partial<TjanstPlanningSelection> | null {
    if (view === 'tjanst' || view === 'undervisningsgrupper' || view === 'schema') {
      const query = new URLSearchParams(window.location.search);
      const unitId = query.get('planeringsskola'), schoolYear = query.get('planeringslasar');
      if (unitId && schoolYear && (view === 'tjanst' && query.get('tjpanel') === 'publicering'
        || query.get('vy') === view && query.get('fran') === (view === 'schema' ? 'studieplan' : 'schemakontroll'))) {
        // Planeringsvalet kontrollerar skolan mot behöriga skolor och läsåret mot tillåtna år.
        return { unitId, schoolYear: Number(schoolYear) };
      }
    }
    const planning = planningLocation?.planning;
    return planning ? { ...(planning.unitId !== undefined ? { unitId: planning.unitId } : {}), ...(planning.schoolYear !== undefined ? { schoolYear: planning.schoolYear } : {}) } : null;
  }
  function rememberTjanstPlanning(selection: TjanstPlanningSelection) {
    if (sessionScope(sessionRef.current) !== contextKey) return;
    const prior = planningLocationRef.current ?? planningFor('timplaner');
    const next: PlanLocation = { ...prior, planning: { ...prior.planning, schoolYear: selection.schoolYear,
      ...((viewRef.current === 'tjanst' || viewRef.current === 'valplaner' || viewRef.current === 'undervisningsgrupper' || viewRef.current === 'schema' || viewRef.current === 'lasar') ? { unitId: selection.unitId } : {}), page: 1, selectionRevision: null } };
    planningLocationRef.current = next; setPlanningLocation(next);
  }
  async function goToValplaner(target:{unitId:string;schoolYear:number;valplanId:string|null;row:{timplanId:string;rowKey:string;year:number}|null}) {
    if (!(await canNavigate())) return;
    const prior=planningLocationRef.current??planningFor('timplaner');
    const next:PlanLocation={...prior,planning:{...prior.planning,unitId:target.unitId,schoolYear:target.schoolYear,page:1,selectionRevision:null}};
    planningLocationRef.current=next;setPlanningLocation(next);setValplanIntent({key:contextKey,...target});setPlanNavigation(value=>value+1);void navigate('valplaner');
  }
  function overviewSecurityFailure(error: unknown): boolean {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403 && error.code !== 'mfa_required')) { clearSession(); return true; }
    return false;
  }
  function openIntakeGroups(unitId: string, year: number) {
    const prior = planningLocationRef.current ?? planningFor('timplaner');
    const next: PlanLocation = { ...prior, planning: { ...prior.planning, unitId, schoolYear: year, page: 1, selectionRevision: null } };
    planningLocationRef.current = next; setPlanningLocation(next);
    void navigate('undervisningsgrupper');
  }
  // Läsårsöverblickens Öppna kalendern (05.1.1-12, D-09): Läsår & skoldagar med skolan (eller ramen) och läsåret.
  async function goToLasar(target: LasarOpenTarget) {
    if (!(await canNavigate())) return;
    const unitId = target.frame ? null : target.unitId;
    const prior = planningLocationRef.current ?? planningFor('timplaner');
    const next: PlanLocation = { ...prior, planning: { ...prior.planning, unitId, schoolYear: target.schoolYear, page: 1, selectionRevision: null } };
    planningLocationRef.current = next; setPlanningLocation(next);
    rememberLasarPlanning(contextKey, { unitId, schoolYear: target.schoolYear, frame: target.frame });
    void navigate('lasar');
  }
  async function goToClassLinks(selection: TjanstPlanningSelection, schoolform: 'gymnasium' | 'grundskola') {
    if (!(await canNavigate())) return;
    const prior = planningFor('timplaner');
    const location: PlanLocation = { view: 'timplaner', gym: null, planning: { ...prior.planning, schoolform, unitId: selection.unitId, schoolYear: selection.schoolYear,
      page: 1, selectionRevision: null } };
    applyPlanningLocation(location); setPlanNavigation(value => value + 1); writePlanLocation(location);
  }

  async function logout() {
    if (!(await canNavigate())) return;
    clearSession();
    try {
      const result = await api.post<{ redirect: string }>('/api/auth/logout', undefined);
      try { window.sessionStorage.removeItem('sp_invite'); } catch { /* Storage kan vara avstängd. */ }
      announce({ type: 'logged-out' });
      window.location.assign(result.redirect);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        try { window.sessionStorage.removeItem('sp_invite'); } catch { /* Storage kan vara avstängd. */ }
        announce({ type: 'logged-out' });
        window.location.assign('/');
      } else setLogoutError('Utloggningen kunde inte slutföras. Ladda om sidan och försök igen. Elevinnehållet i den här fliken har rensats.');
    }
  }

  if (lock) return <SessionLock reason={lock} expired={expired} />;
  if (session === 'loading') return <main id="workspace" className="blocked-start" aria-busy="true"><h1>Öppnar arbetsytan</h1><output>Kontrollerar session och uppdrag…</output></main>;
  if (session === null) return <LoginPanel error={logoutError} />;

  const assignmentCount = session.assignments.length;
  const contextControl = assignmentCount === 1 ? (
    <span className="context-label">{contextLabel(session.assignments[0])}</span>
  ) : (
    <ContextSwitch context={session.context} assignments={session.assignmentGroups} onChanged={() => { clearSession(); return loadSession(); }} />
  );
  const validContext = session.context?.valid && !session.context.blocked;
  const overview = isPlanningView(view) && planningLocation?.overview === true;
  const aplProcess = !overview && planningLocation?.view === 'timplaner' && planningLocation.process === 'apl';
  const currentTitle = aplProcess ? 'APL-planering' : overview ? 'Läsårsöverblick' : view === 'start' ? 'Start' : view === 'skolor' ? 'Skolor' : view === 'kund' ? 'Kundadministration' : view === 'logg' ? 'Säkerhetslogg' : view === 'mandat' ? 'Mandat' : view === 'anslutning' ? 'Lokal anslutning' : view === 'elever' ? 'Elever' : view === 'timplaner' ? 'Timplaner' : view === 'programplaner' ? 'Programplaner'
    : view === 'elevmottagande' ? 'Elevmottagande'
    : view === 'lasar' ? 'Läsår & skoldagar'
    : view === 'valplaner' ? 'Valbara block' : view === 'undervisningsgrupper' ? 'Undervisningsgrupper' : view === 'schema' ? 'Schema' : view === 'tjanst' ? 'Tjänstefördelning' : view === 'min-tjanst' ? 'Min tjänst' : view === 'personal' ? 'Personal' : view === 'bemanning' ? 'Bemanning' : 'Kommande funktion';

  return (
    <PlanDecisionProvider key={contextKey} scopeKey={contextKey} active={!!validContext && PLANNING_FUNCTIONS.includes(session.context!.function)} onSessionLost={clearSession}>
    <PlanningContextProvider key={contextKey} contextKey={contextKey} active={!!validContext && isPlanningView(view) && PLANNING_FUNCTIONS.includes(session.context!.function)} location={planningLocation}
      onTransition={transitionPlanning} onSessionLost={clearSession}>
    <SidebarProvider style={{ '--sidebar-width': '15.5rem' } as React.CSSProperties}>
      <a className="skip" href="#workspace">Till innehållet</a>
      <Sidebar className="app-sidebar">
        <ProtectedNavigation session={session} view={view} setView={navigate} overview={overview} onOverview={navigateOverview} aplProcess={aplProcess} onApl={() => goToApl()}/>
      </Sidebar>
      <div className="application">
        <header className="topbar protected-topbar">
          <div className="breadcrumbs"><SidebarTrigger aria-label="Visa eller dölj navigation" /><span>Arbetsyta</span><strong>{currentTitle}</strong></div>
          <div className="top-actions">
            {validContext && PLANNING_FUNCTIONS.includes(session.context!.function) && <DecisionIndicator onOpen={() => navigate('start')}/>}
            <span className="demo-pill">Skyddad provmiljö</span>
            {(view === 'elever' || view === 'elevmottagande') && validContext && registerSetup && schoolYear !== null && <SchoolYearPicker setup={registerSetup} value={schoolYear} onChange={async year => {
              if (!(await canNavigate())) return;
              if (view === 'elever') {
                const selected = currentRegisterSelection();
                if (selected) registerSelectionRef.current = { key: contextKey, selection: { ...selected, schoolYear: year, page: 1 } };
              } else {
                const params = new URLSearchParams(window.location.search);
                params.set('lasar', String(year)); params.delete('kull'); params.delete('datum');
                window.history.replaceState(null, '', window.location.pathname + '?' + params);
              }
              setSchoolYear(year);
            }}/>}
            {contextControl}
            <Link className="text-sm" href="/val">Mina val</Link>
            <Button variant="ghost" onClick={() => void logout()}>Logga ut</Button>
            <Button variant="ghost" size="icon" aria-label="Om den skyddade provmiljön" onClick={() => setHelp(true)}><LifeBuoy size={19} /></Button>
          </div>
        </header>
        {!validContext ? (
          <main id="workspace" className="workspace"><section className="admin-empty"><h1>Välj uppdrag</h1>{session.assignmentGroups.valid.length === 0 ? <><p>Du har inga uppdrag som gäller idag.</p><p><Link href="/val">Öppna dina elevval eller VH-bekräftelser</Link></p><Button variant="outline" onClick={() => void logout()}>Logga ut</Button></> : <p>Välj ett giltigt uppdrag i sidhuvudet för att öppna arbetsytan.</p>}</section></main>
        ) : (
          <main id="workspace" className="workspace protected-workspace" key={contextKey}>
            <TaskContext.Provider value={{ context: session.context!, epoch: session.epoch, scopeKey: contextKey, today: session.today, setup: registerSetup, onSessionLost: clearSession }}>
            {view === 'start' && PLANNING_FUNCTIONS.includes(session.context!.function) && <WorkspaceStart initialYear={tjanstPlanning()?.schoolYear} identityKey={tjanstIdentityKey} context={session.context!} onNavigate={navigate} onOverview={navigateOverview} onDecision={openDecision}/>}
            {navigationNotice && <output data-testid="planning-navigation-notice" className="validation-warning">{navigationNotice}</output>}
            {stepUpWithoutOtp && <output role="alert" className="validation-warning">Verifieringen gav inget bevis med engångskod eftersom ditt konto saknar registrerad engångskod hos inloggningstjänsten. Du kan fortsätta arbeta, men åtgärder som kräver engångskod går inte att göra. Kontakta den som administrerar din inloggning.</output>}
            {mfaRequired && !stepUpWithoutOtp && <MfaStepUpNotice message="Åtgärden kräver verifiering med engångskod." />}
            {view === 'skolor' && session.context?.function === 'huvudman' && <ProtectedSchoolWorkspace key={`${session.epoch}-${session.context.assignmentId}`} context={session.context} epoch={session.epoch} onMfaRequired={() => setMfaRequired(true)} onSessionLost={clearSession}/>}
            {view === 'kund' && <KundWorkspace context={session.context!} identity={session.identity} epoch={session.epoch} onMfaRequired={() => setMfaRequired(true)} onSessionLost={clearSession} />}
            {view === 'logg' && <LoggWorkspace epoch={session.epoch} onSessionLost={clearSession} />}
            {(view === 'mandat' || view === 'anslutning') && <MandateWorkspace key={`${session.epoch}-${session.context!.assignmentId}`} context={session.context!} epoch={session.epoch} onMfaRequired={() => setMfaRequired(true)} onSessionLost={clearSession} />}
            {view === 'elever' && (registerSetup && schoolYear !== null ? registerSetup.scope.schools.length > 0 ? <PupilRegisterWorkspace key={`${session.epoch}-${session.context!.assignmentId}`} context={session.context!} epoch={session.epoch} setup={registerSetup} schoolYear={schoolYear} onSchoolYear={year => { if (sessionScope(sessionRef.current) !== contextKey) return; setSchoolYear(year); rememberRegister(); locationRef.current = window.location.pathname + window.location.search; locationStateRef.current = window.history.state; }}
              onOpenPupil={(_id, selection) => { if (sessionScope(sessionRef.current) === contextKey) registerSelectionRef.current = { key: contextKey, selection }; }} onSessionLost={clearSession} /> : <section className="admin-empty"><h1>Elever</h1><p>Ditt uppdrag omfattar inga elever just nu.</p></section> : <section><h1>Elever</h1>{registerError ? <><output role="alert">{registerError}</output><Button variant="outline" onClick={() => setRegisterRetry(n => n + 1)}>Försök igen</Button></> : <output>Hämtar elevregistrets urval…</output>}</section>)}
            {view === 'elevmottagande' && canOpenIntake(session.context) && (registerSetup && schoolYear !== null ?
              <PupilIntakeWorkspace key={`${contextKey}-${schoolYear}`} context={session.context!} epoch={session.epoch} schoolYear={schoolYear} setup={registerSetup}
                onRegister={() => void navigate('elever')} onGroups={openIntakeGroups} onSessionLost={clearSession}
                onLocationChanged={() => { locationRef.current = window.location.pathname + window.location.search; locationStateRef.current = window.history.state; }} />
              : <section><h1>Elevmottagande</h1>{registerError ? <><p role="alert">{registerError}</p><Button variant="outline" onClick={() => setRegisterRetry(value => value + 1)}>Försök igen</Button></> : <output>Hämtar skolans urval…</output>}</section>)}
            {isPlanningView(view) && PLANNING_FUNCTIONS.includes(session.context!.function) && <PlanningArea location={planningLocation}>{(selection, setup) => <>
              {overview && <LasarOverviewContext.Provider value={{ actorRole: LASAR_ROLE[session.context!.function] ?? null, onOpen: target => void goToLasar(target), onSecurityFailure: overviewSecurityFailure }}>
                <ProtectedPlanningOverview onSecurityFailure={overviewSecurityFailure} onChooseCollection={(collection, schoolform) => chooseOverviewCollection(collection, schoolform, setup)} onShowPlans={() => void navigate(view)} onOpen={async row=>{if(!(await canNavigate()))return;const target=planningRowLocation(row,selection);if(target){applyPlanningLocation(target);setPlanNavigation(value=>value+1);writePlanLocation(target);}}}/>
              </LasarOverviewContext.Provider>}
              {!overview && view === 'timplaner' && <>
                {!aplProcess && <nav className="gt-tabs planning-schoolforms" aria-label="Timplanens skolform"><Button variant={timplanMode === 'gym' ? 'secondary' : 'ghost'} aria-pressed={timplanMode === 'gym'} onClick={async () => {
                  if (!(await canNavigate())) return;
                  const location: PlanLocation = { view: 'timplaner', gym: null, planning: { ...planningLocationRef.current?.planning, schoolform: 'gymnasium', page: 1, selectionRevision: null } };
                  applyPlanningLocation(location); setPlanNavigation(value => value + 1); writePlanLocation(location);
                }}>Gymnasium</Button>
                  {session.context!.function !== 'administrator' && <Button variant={timplanMode === 'other' ? 'secondary' : 'ghost'} aria-pressed={timplanMode === 'other'} onClick={async () => {
                    if (!(await canNavigate())) return;
                    const location: PlanLocation = { view: 'timplaner', gym: null, planning: { ...planningLocationRef.current?.planning, schoolform: 'grundskola', page: 1, selectionRevision: null } };
                    applyPlanningLocation(location); setPlanNavigation(value => value + 1); writePlanLocation(location);
                  }}>Grundskola och introduktionsprogram</Button>}</nav>}
                {timplanMode === 'gym' ? <ProtectedGymTimplanWorkspace process={aplProcess ? 'apl' : 'timetable'} onValplaner={goToValplaner} onApl={goToApl} onTimplan={goToTimplan} identityKey={aplIdentityKey} key={`${contextKey}-${selection.schoolYear}-${selection.unitId}-${planNavigation}`} context={session.context!} epoch={session.epoch} initialTarget={timplanTarget} onSessionLost={clearSession}
                  onOpened={gymTimplanOpened} onProgramplan={goToProgramplan} onProgramplanList={() => void navigate('programplaner')}/>
                  : <ProtectedTimplanWorkspace key={`${contextKey}-${selection.schoolYear}-${selection.unitId}-${selection.schoolform}-${planNavigation}`} context={session.context!} epoch={session.epoch} initialTarget={otherTimplanTarget} onOpened={otherTimplanOpened} onSessionLost={clearSession}/>}
              </>}
              {!overview && view === 'programplaner' && <ProtectedProgramplanWorkspace key={`${contextKey}-${selection.schoolYear}-${selection.unitId}-${planNavigation}`} context={session.context!} epoch={session.epoch} initialPlan={programplanTarget} onSessionLost={clearSession} onTimplan={goToTimplan}
                initialClassStep={classStepIntent?.scope===contextKey?classStepIntent.target:null} onClassStepMounted={classStepMounted} onOpened={programplanOpened}/>}
            </>}</PlanningArea>}
            {view === 'min-tjanst' && isSelf(session) && <MinTjanst context={session.context!} epoch={session.epoch} identityKey={tjanstIdentityKey}
              currentSchoolYear={currentSchoolYear(session.today)} onSessionLost={clearSession}/>}
            {view === 'lasar' && !isSelf(session) && PLANNING_FUNCTIONS.includes(session.context!.function) && <LasarPlanningArea contextKey={contextKey} initial={tjanstPlanning()}
              frameChoice={session.context!.function === 'huvudman'} onChange={rememberTjanstPlanning} onSessionLost={clearSession}>{(selection, schoolName, lasarActions) => selection.frame
                // Huvudmannens ram (D-08): samma vy med målet ramen; skolans ID används inte för ramen.
                ? <ProtectedLasarWorkspace key={`${contextKey}:ram:${selection.schoolYear}`} unitId="ram" target={{ kind: 'frame' }} schoolName="Huvudmannens ram"
                  schoolYear={selection.schoolYear} schoolTypes={[]} actorRole={LASAR_ROLE[session.context!.function] ?? null} onSessionLost={clearSession}/>
                : selection.unitId && schoolName
                ? <ProtectedLasarWorkspace key={`${contextKey}:${selection.unitId}:${selection.schoolYear}`} unitId={selection.unitId} schoolName={schoolName} schoolYear={selection.schoolYear}
                  schoolTypes={[]} actorRole={LASAR_ROLE[session.context!.function] ?? null} onSessionLost={clearSession}/>
                // Alla behöriga skolor (avsnitt 13): arbetssättskortet för huvudmannen och listan med kalenderstatus per skola.
                : <ProtectedLasarWorkspace key={`${contextKey}:alla:${selection.schoolYear}`} unitId={null} schoolName="Alla behöriga skolor" schoolYear={selection.schoolYear}
                  schoolTypes={[]} actorRole={LASAR_ROLE[session.context!.function] ?? null} onSessionLost={clearSession} onModeChanged={lasarActions.reloadMode}
                  onOpenCalendar={target => lasarActions.choose(target.frame ? { unitId: null, frame: true, schoolYear: target.schoolYear } : { unitId: target.unitId, frame: false, schoolYear: target.schoolYear })}/>}</LasarPlanningArea>}
            {view === 'tjanst' && !isSelf(session) && TJANST_FUNCTIONS.includes(session.context!.function) && <TjanstPlanningArea contextKey={contextKey} initial={tjanstPlanning()} schoolChoice
              onChange={rememberTjanstPlanning} onSessionLost={clearSession}>{selection => <TjanstWorkspace context={session.context!} epoch={session.epoch} unitId={selection.unitId}
                schoolYear={selection.schoolYear} identityKey={tjanstIdentityKey} onOpenElectiveBlocks={()=>void goToValplaner({unitId:selection.unitId!,schoolYear:selection.schoolYear,valplanId:null,row:null})} onOpenGroups={()=>void navigate('undervisningsgrupper')} onOpenClassLinks={schoolform => goToClassLinks(selection, schoolform)} onSessionLost={clearSession}/>}</TjanstPlanningArea>}
            {view === 'valplaner' && !isSelf(session) && TJANST_FUNCTIONS.includes(session.context!.function) && <TjanstPlanningArea contextKey={contextKey} initial={tjanstPlanning()} schoolChoice
              onChange={rememberTjanstPlanning} onSessionLost={clearSession}>{selection => <ProtectedValplaner key={`${contextKey}:${planNavigation}`} unitId={selection.unitId} schoolYear={selection.schoolYear} scopeKey={contextKey}
                initialValplanId={valplanIntent?.key===contextKey&&valplanIntent.unitId===selection.unitId&&valplanIntent.schoolYear===selection.schoolYear?valplanIntent.valplanId:null}
                initialRow={valplanIntent?.key===contextKey&&valplanIntent.unitId===selection.unitId&&valplanIntent.schoolYear===selection.schoolYear?valplanIntent.row:null} onInitialUsed={()=>setValplanIntent(null)} onOpenGroups={()=>void navigate('undervisningsgrupper')} onSessionLost={clearSession}/>}</TjanstPlanningArea>}
            {view === 'undervisningsgrupper' && !isSelf(session) && TJANST_FUNCTIONS.includes(session.context!.function) && <TjanstPlanningArea contextKey={contextKey} initial={tjanstPlanning()} schoolChoice
              onChange={rememberTjanstPlanning} onSessionLost={clearSession}>{selection => <ProtectedStudyGroups unitId={selection.unitId} schoolYear={selection.schoolYear} scopeKey={contextKey} onSessionLost={clearSession}/>}</TjanstPlanningArea>}
            {view === 'schema' && !isSelf(session) && TJANST_FUNCTIONS.includes(session.context!.function) && <TjanstPlanningArea contextKey={contextKey} initial={tjanstPlanning()} schoolChoice
              onChange={rememberTjanstPlanning} onSessionLost={clearSession}>{(selection, schoolName) => <SchemaWorkspace personalLookup={session.context!.function === 'rektor'} unitId={selection.unitId} schoolName={schoolName} schoolYear={selection.schoolYear} scopeKey={contextKey} onSessionLost={clearSession}/>}</TjanstPlanningArea>}
            {view === 'personal' && session.context!.function === 'huvudman' && <PersonalWorkspace context={session.context!} epoch={session.epoch} identityKey={tjanstIdentityKey}
              today={session.today} onSessionLost={clearSession}/>}
            {view === 'bemanning' && session.context!.function === 'huvudman' && <TjanstPlanningArea contextKey={contextKey} initial={tjanstPlanning()} schoolChoice={false}
              onChange={rememberTjanstPlanning} onSessionLost={clearSession}>{selection => <BemanningWorkspace context={session.context!} epoch={session.epoch}
                schoolYear={selection.schoolYear} onSessionLost={clearSession}/>}</TjanstPlanningArea>}
            {view === 'stangt' && <section className="admin-empty"><h1>Stängt i denna fas</h1><p>Öppnas när mandat och elevregister är verifierade (fas 3–4).</p></section>}
            </TaskContext.Provider>
          </main>
        )}
      </div>
      <Dialog open={help} onOpenChange={setHelp}>
        <DialogContent>
          <DialogTitle>Om den skyddade provmiljön</DialogTitle>
          <DialogDescription>Elevregistrets läsår styr elevlistan. Planering har ett eget skol- och läsårsval som följer med mellan programplaner och timplaner. Det valda uppdraget styr vilken kund, huvudman, skolenhet och funktion du får arbeta med. Ett byte rensar innehållet i alla öppna flikar. Den lokala testleverantören är inte en godkänd anslutning till en kommuns identitetsleverantör.</DialogDescription>
          <DialogClose render={<Button variant="outline" />}>Stäng hjälpen</DialogClose>
        </DialogContent>
      </Dialog>
    </SidebarProvider>
    </PlanningContextProvider>
    </PlanDecisionProvider>
  );
}

export default function ProtectedHome() {
  return <UnsavedChangesProvider><ProtectedShell /></UnsavedChangesProvider>;
}
