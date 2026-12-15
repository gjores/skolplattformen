'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DatePicker } from '@/components/ui/date-picker';
import { ArrowLeft, RefreshCw, Copy, Pencil } from 'lucide-react';
import PlanDecisionPanel from './plan-decision-panel';
import ProtectedProgramplanExamination from './protected-programplan-examination';
import { requiresProgramplanExamination, type ProgramplanExamination } from '@/lib/programplan-examination.ts';
import { decisionStageLabel } from './plan-decision-context';
import type { PlanDecisionStage } from '@/lib/plan-decision.ts';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/server-client.ts';
import { useRequestDiscard, useUnsavedChanges, useHasUnsaved } from '@/lib/unsaved-changes.tsx';
import { parseProgramplan, type Programplan } from '@/lib/programplan-contract.ts';
import { parseProgramplanWorkspace,
  parseProgramplanOfferingList, type ProgramplanWorkspace, type ProgramplanVersionSummary } from '@/lib/programplan-workspace-contract.ts';
import { programplanCommand, programplanCommandReply, programplanDiagnostic, programplanOptions, programplanReference,
  programplanStatus, resolveLegacyProgramplan, sameProgramplanLevels, sameProgramplanPin, programplanSelectedId, assertProgramplanSummary, programplanLevelName, type ProgramplanDraft, type ProgramplanCommandKind } from '@/lib/protected-programplan.ts';
import { defaultProgramplanChoiceBlocks, upgradeProgramplanBasis } from '@/lib/programplan-choice-blocks.ts';
import type { ActiveContext } from './context-switch';
import MfaStepUpNotice from './mfa-step-up';
import { AnalysisView, SaveDialog } from './protected-programplan-sheet';
import { programplanProfile } from '@/lib/programplan-profile.ts';
import { analyseProgramplan, type PlanIssue } from '@/lib/programplan-analysis.ts';
import ProtectedProgramplanFlow from './protected-programplan-flow';
import ProtectedClassCohorts from './protected-class-cohorts';
import { planLocationQuery } from '@/lib/protected-plan-location.ts';
import ProgramplanList from './protected-programplan-list';
import { LifecycleBadge, LifecycleDialog, nextDay, type LifecycleDialogKind } from './protected-programplan-lifecycle';
import { programplanLifecycleActions, programplanSchoolActions, programplanSchoolLabel, programplanLockReason, startsAfter, stockholmToday } from '@/lib/programplan-lifecycle.ts';
import { Archive, ArchiveRestore, Trash2 } from 'lucide-react';
import ProgramplanBoard, { LocalPlanBoard, localTermsValid } from './protected-programplan-board';
import { programplanLevelRanks, programplanTermRows, type ProgramplanTermDistribution } from '@/lib/programplan-terms.ts';
import { parseProgramplanTermReply, type ProgramplanTermReply } from '@/lib/programplan-terms-contract.ts';
import { newCopyCommand, parseProgramplanCopyCreated, copyStatusForCommand, type ProgramplanCopyRequest } from '@/lib/programplan-copy.ts';
import { parseProgramplanSelection } from '@/lib/programplan-education-contract.ts';
import './protected-programplan.css';
import { usePlanningContext, type PlanningMatrixYear } from './planning-context';
import { planningYearLabel, projectGymYear } from '@/lib/planning-year-model.ts';
import type { PlanningRow, PlanningSchoolTimplan } from '@/lib/planning-year-contract.ts';
import type { ProgramplanLocation, GymTimplanLocation } from '@/lib/protected-plan-location.ts';
import PlanSteps from './plan-steps';

export type ClassStepTarget = { offeringId: string; planId: string; unitId: string };
type Props = { initialEducation?: { offeringId: string; unitId: string }; context: ActiveContext; epoch: number; onSessionLost: () => void; initialPlan?: ProgramplanLocation | null;
  initialClassStep?: ClassStepTarget | null; onClassStepMounted?: (target: ClassStepTarget) => void;
  // true means the parent accepted the one-use opening intent across its remount.
  onOpened?: (target: ProgramplanLocation | null, options?: { openClasses: boolean }) => boolean | void; onTimplan?: (source: string | GymTimplanLocation) => void };
const aborted = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';
const titles = { create: 'Skapa programplan', bind: 'Gör utkastet redo för ändring', replace: 'Ändra fördjupning', clone: 'Skapa ny version' };
type ReadRecovery = { offeringId: string; versionPage: number; catalogId: string | null; planId: string | null; deleted: boolean; message: string; copied?: boolean; unitId?: string };
function newCopy(name: string, unitId: string) { return { unitId, name: `${name} – kopia`.slice(0, 120), cohort: '', localCode: '', startedOn: '', command: null, error: null, uncertain: false, stale: false }; }

export default function ProtectedProgramplanWorkspace({ initialEducation, context, epoch, onSessionLost, initialPlan, initialClassStep, onClassStepMounted, onOpened, onTimplan }: Props) {
  const requestDiscard = useRequestDiscard();
  const page = 1;
  const { setup: planningSetup, selection: planningSelection, matrixYear, requestMatrixYear } = usePlanningContext();
  const planningUnit = planningSelection?.unitId ?? null;
  const classPending = useHasUnsaved('class-cohort:');
  const initialOpened = useRef(false);
  const [classStepTarget, setClassStepTarget] = useState<ClassStepTarget | null>(initialClassStep ?? null);
  const classStepRef = useRef(classStepTarget);
  const [selectedUnitId, setSelectedUnitId] = useState<string | null>(initialPlan?.unitId ?? planningUnit);
  const selectedUnit = useRef<string | null>(selectedUnitId);
  const hasUnsaved = useHasUnsaved();
  const boardDirty = useHasUnsaved('programplan-board-');
  const examinationPending = useHasUnsaved('navigation-block:programplan-examination:');
  const decisionPending = useHasUnsaved('navigation-block:plan-decision:');
  const [decision, setDecision] = useState<{ planId: string; stage: PlanDecisionStage | null } | null>(null);
  const hasNavigationBlock = useHasUnsaved('navigation-block:');
  const [boardBlocked, setBoardBlocked] = useState(false), boardBlockedRef = useRef(false);
  const [recovery, setRecovery] = useState<ReadRecovery | null>(null), recoveryRef = useRef<ReadRecovery | null>(null);
  const rememberRecovery = useCallback((target: ReadRecovery) => { recoveryRef.current = target; setRecovery(target); }, []);
  const clearRecovery = useCallback(() => { recoveryRef.current = null; setRecovery(null); boardBlockedRef.current = false; setBoardBlocked(false); }, []);
  const onBoardBlocked = useCallback((blocked: boolean) => {
    if (!blocked && recoveryRef.current) return;
    boardBlockedRef.current = blocked; setBoardBlocked(blocked);
  }, []);
  const [flowRevision,setFlowRevision] = useState(0);
  const [workspace, setWorkspace] = useState<ProgramplanWorkspace | null>(null), [plan, setPlan] = useState<Programplan | null>(null);
  const [planSummary, setPlanSummary] = useState<ProgramplanVersionSummary | null>(null);
  const [preparation, setPreparation] = useState<{kind: ProgramplanCommandKind; catalogId: string | null} | null>(null);
  const [draft, setDraft] = useState<ProgramplanDraft | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [view, setView] = useState<'plan' | 'analysis'>('plan');
  const [focusIssue, setFocusIssue] = useState<PlanIssue | null>(null);
  const termsActive = boardBlocked;
  const [termSnapshot, setTermSnapshot] = useState<{ planId: string | null; distribution: ProgramplanTermDistribution | null; revision: number | null }>({ planId: null, distribution: null, revision: null });
  const [reloadedTerms, setReloadedTerms] = useState<ProgramplanTermReply | null>(null);
  const termValues = termSnapshot.planId === plan?.id ? termSnapshot.distribution : null;
  const onReadTerms = useCallback((distribution: ProgramplanTermDistribution | null, revision: number | null) => { setTermSnapshot({ planId: plan?.id ?? null, distribution, revision }); }, [plan?.id]);
  const [draftTerms, setDraftTerms] = useState<ProgramplanTermDistribution>([]);
  const [showFlow, setShowFlow] = useState(false);
  // Permission belongs to this stable workspace, including direct links and list-to-plan reads.
  const creationKey = planningSetup && planningSelection?.view === 'programplan' && planningSetup.customerId === context.customerId
    ? JSON.stringify([epoch, context.customerId, context.assignmentId, planningSelection.schoolYear, planningUnit, planningSetup.units]) : '';
  const [creationPermission, setCreationPermission] = useState({ key: '', canCreate: false, loading: true, error: null as string | null });
  const [creationRetry, setCreationRetry] = useState(0);
  const creationController = useRef<AbortController | null>(null), latestCreationKey = useRef(creationKey);
  useLayoutEffect(() => { latestCreationKey.current = creationKey; }, [creationKey]);
  const permission = creationPermission.key === creationKey ? creationPermission : null;
  const canCreate = permission?.canCreate === true;
  const [copy, setCopy] = useState<{ unitId: string; name: string; cohort: string; localCode: string; startedOn: string; command: ProgramplanCopyRequest | null; error: string | null; uncertain: boolean; stale: boolean } | null>(null);
  const [lifecycleDialog, setLifecycleDialog] = useState<LifecycleDialogKind | null>(null);
  const reviewRef = useRef<HTMLElement | null>(null);
  const draftRef = useRef<HTMLElement | null>(null);
  const editing = draft !== null;
  useEffect(()=>{if(!editing)return;const frame=requestAnimationFrame(()=>draftRef.current?.focus());return()=>cancelAnimationFrame(frame);},[editing]);
  useEffect(()=>{if(!reviewing)return;const frame=requestAnimationFrame(()=>reviewRef.current?.focus());return()=>cancelAnimationFrame(frame);},[reviewing]);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null);
  const generation = useRef(0), mounted = useRef(true), controller = useRef<AbortController | null>(null), saving = useRef(false);
  const verifiedPlan = useRef<{ token: number; planId: string } | null>(null);
  const opened = useRef(onOpened); useLayoutEffect(() => { opened.current = onOpened; }, [onOpened]);
  const publishReadSelection = useCallback((fresh: ProgramplanWorkspace, selected: Programplan | null) => {
    // Called only after the complete scoped read and its current-generation check.
    verifiedPlan.current = selected ? { token: generation.current, planId: selected.id } : null;
    const unitId = selectedUnit.current;
    const target = selected ? { offeringId: fresh.education.id, planId: selected.id, version: selected.version, ...(unitId ? { unitId } : {}) } : null;
    const intent = classStepRef.current;
    const openClasses = !!intent && intent.offeringId === target?.offeringId && intent.planId === target.planId && intent.unitId === target.unitId;
    const transferred = opened.current?.(target, { openClasses });
    // The old workspace must not consume an intent handed to its replacement.
    if (intent && (!openClasses || transferred === true)) { classStepRef.current = null; setClassStepTarget(null); }
  }, []);
  const dirty = !!preparation?.catalogId || !!draft && draft.mode !== 'applied' && (draft.kind !== 'replace' || draft.startedOn !== draft.originalStart
    || !sameProgramplanLevels(draft.refs, draft.originalRefs) || draft.mode !== 'edit');
  const copyDirty = !!copy && !!(copy.cohort || copy.startedOn || copy.localCode || copy.command);
  const ownNavigationBlock = boardBlocked || recovery !== null || !!copy?.uncertain
    || draft?.mode === 'refresh-failed' && draft.uncertain || busy && (draft !== null || !!copy?.command);
  const navigationRef = useRef(false);
  useEffect(() => { navigationRef.current = hasNavigationBlock || ownNavigationBlock; }, [hasNavigationBlock, ownNavigationBlock]);
  useUnsavedChanges(`programplan-${epoch}-${context.assignmentId}`, dirty || copyDirty || busy && (draft !== null || !!copy?.command));
  useUnsavedChanges(`navigation-block:programplan-${epoch}-${context.assignmentId}`, ownNavigationBlock);
  const canNavigate = useCallback(() => {
    if (!saving.current && !boardBlockedRef.current && !recoveryRef.current && !navigationRef.current) return true;
    setNotice('Invänta sparandet eller läs aktuell sparstatus innan du lämnar programplanen.'); return false;
  }, []);
  const invalidate = useCallback(() => { generation.current++; controller.current?.abort(); controller.current = null; }, []);
  const begin = useCallback(() => { invalidate(); const c = new AbortController(); controller.current = c; return { token: generation.current, signal: c.signal }; }, [invalidate]);
  const current = useCallback((token: number) => mounted.current && generation.current === token, []);
  const securityFailure = useCallback((e: unknown) => {
    if (!(e instanceof ApiError) || !(e.status === 401 || e.status === 403 && e.code !== 'mfa_required')) return false;
    creationController.current?.abort(); setCreationPermission({ key: '', canCreate: false, loading: false, error: null });
    invalidate(); clearRecovery(); setWorkspace(null); setPlan(null); setPlanSummary(null); setPreparation(null); setDraft(null); setCopy(null); setLifecycleDialog(null); setError(null); setNotice(null); setBusy(false); onSessionLost(); return true;
  }, [clearRecovery, invalidate, onSessionLost]);
  useEffect(() => {
    if (!creationKey) return;
    const c = new AbortController(); creationController.current = c; let cancelled = false;
    const currentPermission = () => !cancelled && !c.signal.aborted && latestCreationKey.current === creationKey;
    const input = { unitId: planningUnit, catalogId: null, programRef: null };
    queueMicrotask(() => { if (currentPermission()) setCreationPermission({ key: creationKey, canCreate: false, loading: true, error: null }); });
    void api.post('/api/programplaner/val', input, c.signal).then(raw => {
      const actual = parseProgramplanSelection(raw, input);
      if (currentPermission()) setCreationPermission({ key: creationKey, canCreate: actual.canCreateEducation, loading: false, error: null });
    }).catch(caught => {
      if (!currentPermission() || aborted(caught) || securityFailure(caught)) return;
      setCreationPermission({ key: creationKey, canCreate: false, loading: false,
        error: caught instanceof ApiError ? caught.message : 'Rätten att skapa och kopiera programplan kunde inte läsas.' });
    });
    return () => { cancelled = true; c.abort(); };
  }, [creationKey, planningUnit, creationRetry, securityFailure]);
  function retryCreationPermission() {
    if (!creationKey) return;
    setCreationPermission({ key: creationKey, canCreate: false, loading: true, error: null });
    setCreationRetry(value => value + 1);
  }
  // Detta är en lokal återgång, aldrig ett bevis för ett okänt skrivutfall.
  const resetList = useCallback(() => {
    classStepRef.current = null; setClassStepTarget(null);
    selectedUnit.current = planningUnit; setSelectedUnitId(planningUnit);
    invalidate(); setWorkspace(null); setPlan(null); setPlanSummary(null); setPreparation(null); setDraft(null); setFocusIssue(null); setNotice(null); setError(null); setBusy(false); setShowFlow(false); setCopy(null); setFlowRevision(value=>value+1);
    opened.current?.(null);
  }, [invalidate, planningUnit]);
  const loadList = useCallback(async (_next: number) => { if (canNavigate()) resetList(); }, [canNavigate, resetList]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; invalidate(); }; }, [invalidate]);
  const readWorkspace = useCallback(async (offeringId: string, versionPage: number, catalogId: string | null, signal: AbortSignal) => {
    const input = { offeringId, versionPage, catalogId };
    return parseProgramplanWorkspace(await api.post('/api/programplaner/underlag', input, signal), input);
  }, []);
  const readPlan = useCallback(async (id: string, offeringId: string, signal: AbortSignal) => {
    const value = parseProgramplan(await api.post('/api/programplaner/lasa', { planId: id }, signal));
    if (value.id !== id || value.offeringId !== offeringId) throw new Error('Planens identitet avviker.');
    return value;
  }, []);
  const readSelection = useCallback(async (offeringId: string, versionPage: number, catalogId: string | null, explicitId: string | null,
    signal: AbortSignal, automatic = true, initial?: ProgramplanWorkspace, expected?: { version?: number; unitId?: string }) => {
    let fresh = initial ?? await readWorkspace(offeringId, versionPage, catalogId, signal);
    const scopeUnit = expected?.unitId ?? selectedUnit.current ?? planningSelection?.unitId;
    if (fresh.education.id !== offeringId || !planningSetup || planningSetup.customerId !== context.customerId
      || scopeUnit != null && !planningSetup.units.some(unit => unit.unitId === scopeUnit && unit.canRead.programplan)
      || !fresh.lifecycle.units.some(u => u.inMandate && (scopeUnit == null || u.id === scopeUnit))) throw new Error('Utbildningen hör inte längre till vald skola och aktuellt uppdrag.');
    const initialEducation = fresh.education, count = fresh.versionCount;
    const matchingWorkspace = (next: ProgramplanWorkspace) => {
      if (JSON.stringify(next.education) !== JSON.stringify(initialEducation) || next.versionCount !== count) {
        throw new Error('Utbildningens planer ändrades under läsningen.');
      }
    };
    const summaries = [...fresh.versions], pages = new Set([fresh.versionPage]);
    async function findSummary(matches: (v: ProgramplanVersionSummary) => boolean): Promise<ProgramplanVersionSummary | null> {
      for (let next = 1; next <= Math.ceil(count / 50); next++) {
        const found = summaries.filter(matches);
        if (found.length > 1) throw new Error('Planens identitet är tvetydig.');
        if (found.length === 1) return found[0];
        if (pages.has(next)) continue;
        const extra = await readWorkspace(offeringId, next, fresh.catalog.catalogId, signal);
        matchingWorkspace(extra); pages.add(next); summaries.push(...extra.versions);
      }
      const found = summaries.filter(matches);
      if (found.length > 1) throw new Error('Planens identitet är tvetydig.');
      return found[0] ?? null;
    }
    if (!explicitId && automatic && !fresh.education.draftId && fresh.education.latestVersion > 0) {
      await findSummary(v => v.version === fresh.education.latestVersion);
    }
    const id = automatic ? programplanSelectedId(fresh, explicitId, summaries) : explicitId;
    if (!id) return { fresh, selected: null, summary: null };
    const selected = await readPlan(id, offeringId, signal);
    if (explicitId && selected.id !== explicitId || expected?.version !== undefined && selected.version !== expected.version) throw new Error('Årsradens exakta planversion ändrades. Läs om listan.');
    if (selected.basisReference && fresh.catalog.catalogId !== selected.catalogId) {
      const pinned = await readWorkspace(offeringId, versionPage, selected.catalogId, signal);
      matchingWorkspace(pinned); fresh = pinned; summaries.splice(0, summaries.length, ...pinned.versions); pages.clear(); pages.add(pinned.versionPage);
    }
    const summary = await findSummary(v => v.id === selected.id);
    assertProgramplanSummary(summary, selected);
    if (selected.unitId !== fresh.education.unitId || selected.version > fresh.education.latestVersion
      || selected.education.programCode !== fresh.education.programCode || selected.education.orientationCode !== fresh.education.orientationCode) {
      throw new Error('Utbildningens aktuella uppgifter avviker från planen.');
    }
    if (fresh.education.draftId === selected.id && selected.status !== 'utkast') throw new Error('Utkastets status ändrades.');
    return { fresh, selected, summary };
  }, [context.customerId, planningSelection?.unitId, planningSetup, readPlan, readWorkspace]);
  const openEducation = useCallback(async (offeringId: string, versionPage = 1, catalogId: string | null = null,
    planId: string | null = null, keepPreparation: ProgramplanCommandKind | null = null, propagateError = false, force = false, expected?: { version?: number; unitId?: string; missing?: boolean; copy?: boolean }) => {
    if (!force && (!canNavigate() || busy || !keepPreparation && hasUnsaved && !(await requestDiscard()))) return;
    const priorRecovery = recoveryRef.current;
    const copyRecovery = force && priorRecovery?.copied === true && priorRecovery.offeringId === offeringId && priorRecovery.planId === planId;
    if (force) rememberRecovery({ offeringId, versionPage, catalogId, planId, deleted: false, copied: copyRecovery, unitId: expected?.unitId ?? priorRecovery?.unitId ?? selectedUnit.current ?? undefined,
      message: copyRecovery ? priorRecovery.message : 'Aktuell programplan och sparstatus har lästs.' });
    initialOpened.current = true;
    if (expected?.unitId) { selectedUnit.current = expected.unitId; setSelectedUnitId(expected.unitId); }
    const r = begin();
    if (!keepPreparation && !force) { setWorkspace(null); setPlan(null); setPlanSummary(null); setDraft(null); setFocusIssue(null); }
    setNotice(null); setError(null);
    setPreparation(keepPreparation ? {kind: keepPreparation, catalogId} : null); setBusy(true);
    try {
      const {fresh, selected, summary} = await readSelection(offeringId, versionPage, catalogId, planId, r.signal, !expected?.missing, undefined, expected);
      let terms: ProgramplanTermReply | null = null;
      if (force && selected?.basisReference) {
        terms = parseProgramplanTermReply(await api.post('/api/programplaner/terminer/lasa', { planId: selected.id }, r.signal));
        if (terms.planId !== selected.id || terms.revision !== selected.revision) throw new Error('Planens sparstatus ändrades under återläsningen. Läs om igen.');
      }
      if (current(r.token)) { setReloadedTerms(terms); setWorkspace(fresh); setPlan(selected); setPlanSummary(summary); if (force) { clearRecovery(); if (copyRecovery) { setCopy(null); setNotice(priorRecovery!.message); } }
        publishReadSelection(fresh, selected);
        if (expected?.copy) { if (selected?.id === planId && selected.basisReference) setCopy(newCopy(fresh.education.name, context.function === 'huvudman' ? fresh.education.unitId : expected.unitId ?? selectedUnit.current!)); else setNotice('Utbildningen har ingen kopplad programplan att kopiera. Öppna planen och koppla den till ett underlag först.'); } }
    } catch (e) { if (current(r.token) && !aborted(e) && !securityFailure(e)) setError(e instanceof ApiError ? e.message : 'Aktuellt programplansunderlag kunde inte läsas. Välj utbildningen igen.'); if (propagateError) throw e; }
    finally { if (current(r.token)) setBusy(false); }
  }, [begin, busy, canNavigate, clearRecovery, context.function, current, hasUnsaved, publishReadSelection, readSelection, rememberRecovery, requestDiscard, securityFailure]);
  useEffect(() => {
    // A verified school change can remount before the former Flow's registry cleanup commits.
    // Wait for that cleanup; the normal read must still pass every navigation guard.
    const initial = initialPlan ?? initialEducation;
    if (!initial || initialOpened.current || hasUnsaved || hasNavigationBlock) return;
    initialOpened.current = true;
    queueMicrotask(() => { if (mounted.current) void openEducation(initial.offeringId, 1, null, initialPlan?.planId ?? null, null, false, false, initial); });
  }, [initialPlan, initialEducation, openEducation, hasUnsaved, hasNavigationBlock]);
  async function openAnnualRow(row: PlanningRow, copying = false) {
    if (!canNavigate() || busy || hasUnsaved && !(await requestDiscard())) return;
    if (!planningSetup || row.customerId !== context.customerId || row.schoolform !== 'gymnasium'
      || !planningSetup.units.some(u => u.unitId === row.unitId && u.canRead.programplan)
      || planningSelection?.unitId !== null && planningSelection?.unitId !== row.unitId) { setError('Årsraden hör inte till det aktuella planeringsurvalet. Läs om listan.'); return; }
    if (copying && !row.plan) return;
    void openEducation(row.offeringId, 1, null, row.plan?.id ?? null, null, false, false,
      { unitId: row.unitId, version: row.plan?.version, missing: row.plan === null, copy: copying });
  }
  async function openRowTimplan(row: PlanningRow, target?: PlanningSchoolTimplan) {
    if (!onTimplan || !canNavigate() || busy || hasUnsaved && !(await requestDiscard())) return;
    if (!planningSetup || row.customerId !== context.customerId || row.schoolform !== 'gymnasium'
      || !planningSetup.units.some(u => u.unitId === row.unitId && u.canRead.programplan)
      || planningSelection?.unitId !== null && planningSelection?.unitId !== row.unitId) return;
    if (target) {
      const allowed = row.schoolTimplans ?? (row.schoolTimplan ? [row.schoolTimplan] : []);
      if (!allowed.some(value=>JSON.stringify(value)===JSON.stringify(target))) return;
      onTimplan({kind:'plan',id:target.id,offeringId:row.offeringId,unitId:row.unitId,version:target.version}); return;
    }
    const time = row.schoolTimplans ? row.schoolTimplans.length === 1 ? row.schoolTimplans[0] : null : row.schoolTimplan;
    if (row.schoolTimplans && row.schoolTimplans.length > 1 && row.plan) { onTimplan({kind:'source',id:row.plan.id,offeringId:row.offeringId,unitId:row.unitId,version:row.plan.version}); return; }
    if (time) onTimplan({ kind: 'plan', id: time.id, offeringId: row.offeringId, unitId: row.unitId, version: time.version });
    else if (time === null && row.plan && !row.archived && ['rektor', 'administrator'].includes(context.function))
      onTimplan({ kind: 'source', id: row.plan.id, offeringId: row.offeringId, unitId: row.unitId, version: row.plan.version });
  }
  function copySavedMessage() { return context.function === 'rektor'
    ? 'Kopian sparades som ett nytt utkast för vald skola. Ram och terminsfördelning följde med. Huvudmannen godkänner planen efter att du skickat in den. Elever, klasser, timplaner, paketval och tidigare beslut kopierades inte.'
    : 'Kopian sparades som en ny utbildning med ett första utkast. Ram, terminsfördelning och skolval följde med. Elever, klasser, skolans paketval, timplaner och tidigare beslut kopierades inte.'; }
  async function openCreatedCopy(command: ProgramplanCopyRequest, value: unknown) {
    const created = parseProgramplanCopyCreated(value, command);
    const openedUnitId = context.function === 'rektor' ? command.unitId : selectedUnit.current ?? command.unitId;
    // The receipt is immutable. Read the exact new plan for its current terms,
    // revision and schools; no follow-up write belongs to this browser flow.
    rememberRecovery({ offeringId: created.education.id, versionPage: 1, catalogId: created.plan.catalogId, planId: created.plan.id, deleted: false, copied: true, unitId: openedUnitId,
      message: copySavedMessage() });
    await openEducation(created.education.id, 1, created.plan.catalogId, created.plan.id, null, true, true, { unitId: openedUnitId });
    if (!mounted.current || recoveryRef.current) return;
    setCopy(null);
    setNotice(copySavedMessage());
  }
  async function saveCopy() {
    if (!copy || !workspace || !plan?.basisReference || !['huvudman', 'rektor'].includes(context.function) || !canCreate || !workspace.lifecycle.units.some(unit => unit.id === copy.unitId && unit.inMandate) || copy.stale || recoveryRef.current || busy || saving.current) return;
    let own = copy.command;
    try {
      own ??= newCopyCommand({ unitId: copy.unitId, name: copy.name.trim(), cohort: copy.cohort.trim(), localCode: copy.localCode.trim() || null,
        sourcePlanId: plan.id, expectedSourceRevision: plan.revision, expectedEducationRevision: workspace.lifecycle.revision,
        basisReference: (() => { const { examination: _previousExamination, ...basis } = upgradeProgramplanBasis(workspace.catalog.program!, plan.basisReference).basisReference; return { ...basis, startedOn: copy.startedOn }; })() }, crypto.randomUUID());
    } catch { setCopy({ ...copy, error: 'Ange namn, elevkull och verkligt startdatum för den nya utbildningen.' }); return; }
    saving.current = true; const r = begin(); setBusy(true); setCopy({ ...copy, command: own, error: null });
    try {
      if (copy.uncertain) {
        const status = copyStatusForCommand(await api.post('/api/programplaner/utbildning/kopiera/status', own, r.signal), own);
        if (!current(r.token)) return;
        if (status.status === 'created') {
          await openCreatedCopy(own, { commandId: status.commandId, education: status.education, plan: status.plan, replayed: true });
          return;
        }
        setCopy(c => c && { ...c, uncertain: false });
      }
      const reply = await api.post('/api/programplaner/utbildning/kopiera', own, r.signal);
      if (current(r.token)) await openCreatedCopy(own, reply);
    }
    catch (e) {
      if (!current(r.token) || aborted(e) || securityFailure(e)) return;
      if (e instanceof ApiError && e.hasExplicitCode && ['mfa_required', 'bad_request', 'audit_unavailable', 'programplan_start_passed', 'conflict', 'programplan_locked'].includes(e.code)) {
        const stale = e.code === 'conflict' || e.code === 'programplan_locked';
        setCopy(c => c && { ...c, stale, command: ['bad_request', 'programplan_start_passed', 'conflict'].includes(e.code) ? null : own,
          error: stale ? 'Källplanen eller skolvalet har ändrats. Stäng kopieringen och läs om originalet innan du gör en ny kopia.' : `Kunde inte spara kopian. ${e.message}` });
      } else {
        try {
          const status = copyStatusForCommand(await api.post('/api/programplaner/utbildning/kopiera/status', own, r.signal), own);
          if (!current(r.token)) return;
          if (status.status === 'created') await openCreatedCopy(own, { commandId: status.commandId, education: status.education, plan: status.plan, replayed: true });
          else setCopy(c => c && { ...c, error: 'Ingen kopia är sparad. Du kan försöka igen med samma uppgifter.' });
        } catch (inner) { if (current(r.token) && !aborted(inner) && !securityFailure(inner)) setCopy(c => c && { ...c, uncertain: true, error: 'Sparandet kan inte avgöras ännu. Uppgifterna finns kvar. Försök igen för att läsa sparstatus.' }); }
      }
    } finally { saving.current = false; if (current(r.token)) setBusy(false); }
  }
  const copyAfter = plan?.basisReference && plan.basisReference.startedOn > stockholmToday() ? plan.basisReference.startedOn : stockholmToday();
  function openVersion(version: ProgramplanVersionSummary) {
    if (workspace) void openEducation(workspace.education.id, workspace.versionPage, version.catalogId, version.id);
  }
  const legacy = planSummary?.legacySpecialization ?? null;
  const options = workspace ? programplanOptions(workspace) : [];
  const legacyResolution = legacy ? resolveLegacyProgramplan(legacy, options) : null;
  const sourceReady = workspace?.catalog.status === 'selected' && !!workspace.catalog.program;
  const boundSourceMatches = !!plan?.basisReference && !!workspace?.catalog.program && workspace.catalog.catalogId === plan.catalogId
    && workspace.catalog.program.version === plan.basisReference.programRef.version;
  function edit(kind: ProgramplanCommandKind) {
    if (!canNavigate() || busy || preparation && error || !workspace || !sourceReady || !workspace.catalog.program || !workspace.catalog.catalogId) return;
    const source = kind === 'create' ? null : plan?.basisReference;
    if ((kind === 'replace' || kind === 'clone' && source) && !boundSourceMatches) return;
    if (kind !== 'create' && !plan || (kind === 'bind' || kind === 'clone' && !source) && (!legacyResolution || legacyResolution.problems.length)) return;
    const refs = source?.specializationRefs ?? (kind === 'create' ? [] : legacyResolution!.refs);
    const startedOn = source?.startedOn ?? '';
    setDraft({ kind, offeringId: workspace.education.id, educationName: workspace.education.name, schoolName: workspace.education.schoolName, planId: kind === 'create' ? null : plan!.id, expectedRevision: plan?.revision ?? 0,
      expectedLatestVersion: workspace.education.latestVersion, pin: { catalogId: workspace.catalog.catalogId,
        programRef: { code: workspace.catalog.program.code, version: workspace.catalog.program.version }, orientationCode: workspace.education.orientationCode, startedOn,
        ...((kind === 'create' || kind === 'bind' || !source || kind === 'clone' && source.choiceBlocks === undefined) ? {choiceBlocks: defaultProgramplanChoiceBlocks(workspace.catalog.program, workspace.education.orientationCode)} : source.choiceBlocks !== undefined ? {choiceBlocks: source.choiceBlocks} : {}) },
      startedOn, originalStart: startedOn, refs: refs.map(programplanReference), originalRefs: refs.map(programplanReference), sourceBound: !!source,
      legacyConfirmed: false, options, mode: 'edit', error: null, mfa: false, uncertain: false });
    setDraftTerms([]); setReviewing(false); setNotice(null); setPreparation(null);
  }
  async function closeDraft() { if (!canNavigate() || busy || dirty && !(await requestDiscard())) return; setDraft(null); }
  async function refreshDraft(own: ProgramplanDraft, token: number, signal: AbortSignal) {
    setWorkspace(null); setPlan(null); setPlanSummary(null); setDraft({ ...own, mode: 'refreshing', mfa: false });
    try {
      const fresh = await readWorkspace(own.offeringId, 1, own.pin.catalogId, signal);
      const candidateId = own.kind === 'bind' || own.kind === 'replace' ? own.planId : fresh.education.draftId;
      const snapshot = await readSelection(own.offeringId, 1, own.pin.catalogId, candidateId, signal, false, fresh);
      const candidate = snapshot.selected;
      if (!current(token)) return;
      const alreadyPresent = own.uncertain && candidate?.status === 'utkast' && sameProgramplanPin(candidate.basisReference,
        { ...own.pin, startedOn: own.startedOn, specializationRefs: own.refs }) && sameProgramplanLevels(candidate.basisReference!.specializationRefs, own.refs);
      setWorkspace(snapshot.fresh); setPlan(candidate); setPlanSummary(snapshot.summary);
      publishReadSelection(snapshot.fresh, candidate);
      setDraft({ ...own, mode: alreadyPresent ? 'applied' : 'compare', error: null, mfa: false });
    } catch (e) {
      if (current(token) && !aborted(e) && !securityFailure(e)) setDraft({ ...own, mode: 'refresh-failed', mfa: false,
        error: 'Aktuellt underlag kunde inte läsas. Dina uppgifter finns kvar. Läs om innan du väljer nästa åtgärd.' });
    }
  }
  async function reloadDraft() { if (!draft || busy) return; const r = begin(); setBusy(true); try { await refreshDraft(draft, r.token, r.signal); } finally { if (current(r.token)) setBusy(false); } }
  function retryCompatible(own: ProgramplanDraft) {
    if (!workspace || !plan || !['bind','replace'].includes(own.kind) || plan.id !== own.planId || plan.status !== 'utkast') return false;
    return own.kind === 'bind' ? !plan.basisReference : sameProgramplanPin(plan.basisReference, { ...own.pin, startedOn: own.startedOn, specializationRefs: own.refs });
  }
  async function saveDraft() {
    if (!draft || busy || saving.current || !['edit','compare'].includes(draft.mode)) return;
    if (draft.mode === 'edit' && !reviewing) return;
    let own = draft;
    if (own.mode === 'compare') {
      if (!retryCompatible(own)) return;
      own = { ...own, expectedRevision: plan!.revision, mode: 'edit' };
    }
    if (own.kind === 'create' && workspace?.catalog.program && !localTermsValid(workspace.catalog.program, own.pin.orientationCode, own.refs, draftTerms)) { setReviewing(false); setDraft({ ...own, error: 'Rätta rader med fler poäng än nivån har innan du sparar.', mfa: false }); return; }
    let command: ReturnType<typeof programplanCommand>;
    try { command = programplanCommand(own); }
    catch { setReviewing(false); setDraft({ ...own, error: 'Ange ett verkligt utbildningsstartdatum och bekräfta eventuella äldre val. Kontrollera underlaget.', mfa: false }); return; }
    saving.current = true;
    const r = begin(); setBusy(true); setDraft({ ...own, error: null, mfa: false }); setNotice(null);
    let accepted: Programplan | null = null;
    try {
      if (own.kind === 'replace') {
        const terms = parseProgramplanTermReply(await api.post('/api/programplaner/terminer/lasa', { planId: own.planId }, r.signal));
        if (terms.planId !== own.planId) throw new Error('Terminsunderlaget avviker.');
        const keys = new Set(own.refs.map(ref=>`specialization:${ref.subjectCode}:${ref.subjectVersion}:${ref.itemCode}`));
        const removed = terms.distribution.filter(row=>row.rowKey.startsWith('specialization:') && !keys.has(row.rowKey));
        if (terms.revision === own.expectedRevision && removed.length) {
          const names = removed.map(row=>{const ref=own.originalRefs.find(ref=>row.rowKey===`specialization:${ref.subjectCode}:${ref.subjectVersion}:${ref.itemCode}`);return `${ref?programplanLevelName(ref,own.options):row.rowKey} (${row.points.reduce((sum,n)=>sum+n,0)} fördelade poäng)`;}).join(', ');
          if (current(r.token)) { setReviewing(false); setDraft({ ...own, error: `Nivåer som du tar bort har sparad terminsfördelning: ${names}. Avbryt ändringen och rensa först nivåns fördelning under Årskurser och terminer. Dina sparade uppgifter har inte ändrats.`, mfa: false }); }
          return;
        }
      }
      accepted = programplanCommandReply(await api.post(command.route, command.body, r.signal), own);
      let termsNote = '';
      if (own.kind === 'create' && draftTerms.length) {
        try { const reply = parseProgramplanTermReply(await api.post('/api/programplaner/terminer', { planId: accepted.id, expectedRevision: accepted.revision, distribution: draftTerms }, r.signal)); if (reply.planId !== accepted.id) throw new Error('Fel plan.'); accepted = { ...accepted, revision: reply.revision }; }
        catch (e) { if (aborted(e) || securityFailure(e)) return; termsNote = ' Terminsfördelningen kunde inte sparas och behöver göras om i planen.'; }
      }
      const fresh = await readWorkspace(own.offeringId, 1, accepted.catalogId, r.signal);
      const snapshot = await readSelection(own.offeringId, 1, accepted.catalogId, accepted.id, r.signal, false, fresh);
      const read = snapshot.selected!;
      if (!current(r.token)) return;
      setWorkspace(snapshot.fresh); setPlan(read); setPlanSummary(snapshot.summary); setDraft(null); setNotice(`Utkastet sparades.${termsNote} Planen är fortfarande ett utkast.`);
      publishReadSelection(snapshot.fresh, read);
    } catch (e) {
      if (!current(r.token) || aborted(e) || securityFailure(e)) return;
      if (accepted) await refreshDraft({ ...own, uncertain: true }, r.token, r.signal);
      else if (e instanceof ApiError && e.status === 409 && e.code === 'conflict') await refreshDraft({ ...own, uncertain: false }, r.token, r.signal);
      else if (e instanceof ApiError && e.hasExplicitCode && (e.status === 403 && e.code === 'mfa_required' || e.status === 400 && e.code === 'bad_request' || e.status === 500 && e.code === 'audit_unavailable')) {
        if(e.code==='bad_request')setReviewing(false);
        setDraft({ ...own, mode: 'edit', error: `Kunde inte spara. ${e.message}`, mfa: e.code === 'mfa_required' });
      }
      else await refreshDraft({ ...own, uncertain: true }, r.token, r.signal);
    } finally { saving.current = false; if (current(r.token)) setBusy(false); }
  }
  const editableRefs = draft?.kind === 'replace' || draft?.kind === 'create';
  const formLocked = busy || draft?.mode !== 'edit';
  const nextKind: ProgramplanCommandKind = !plan ? 'create' : plan.status === 'utkast' ? plan.basisReference ? 'replace' : 'bind' : 'clone';
  const anotherDraft = !!workspace?.education.draftId && workspace.education.draftId !== plan?.id;
  const preparationBlocked = !preparation ? null : preparation.kind === 'create' && workspace?.education.draftId
    ? 'Utbildningen har nu ett utkast. Avbryt förberedelsen och öppna utkastet.'
    : preparation.kind === 'bind' && (plan?.status !== 'utkast' || !!plan.basisReference)
      ? 'Utkastets grund eller status har ändrats. Avbryt förberedelsen och granska den aktuella planen.'
      : preparation.kind === 'clone' && workspace?.education.draftId
        ? 'Utbildningen har nu ett utkast. Avbryt förberedelsen och öppna utkastet innan du skapar en ny version.' : null;
  function nextAction() {
    if(hasUnsaved)return;
    if (anotherDraft && workspace) { void openEducation(workspace.education.id, 1, null, workspace.education.draftId); return; }
    if (nextKind === 'replace' || nextKind === 'clone' && plan?.basisReference) edit(nextKind);
    else setPreparation({kind: nextKind, catalogId: null});
  }
  function changeGuideCatalog(catalogId: string) {
    if (workspace && preparation) void openEducation(workspace.education.id, workspace.versionPage, catalogId || null, plan?.id ?? null, preparation.kind);
  }
  async function cancelPreparation() { if (!canNavigate() || dirty && !(await requestDiscard())) return; setPreparation(null); }
  const namedChoices = (refs: ProgramplanDraft['refs'], choices = options) => refs.length ? refs.map(r => `${programplanLevelName(r,choices)} (${r.points} poäng)`).join(', ') : 'Inga val';
  const program = workspace?.catalog.status === 'selected' ? workspace.catalog.program : null;
  const orientationName = program?.orientations.find(o => o.code === workspace?.education.orientationCode)?.name ?? null;
  const shownRefs = draft ? draft.refs : plan?.basisReference?.specializationRefs ?? [];
  const shownStart = draft ? draft.startedOn || null : plan?.basisReference?.startedOn ?? null;
  const shownOptions = draft ? draft.options : options;
  const serverNotes = draft ? [] : [...(plan?.resolution.diagnostics ?? []).filter(d => d.code !== 'unknown_education_start').map(d => `${programplanDiagnostic(d.code)} ${d.subjectCode ?? ''} ${d.itemCode ?? ''}`.trim()),
    ...(plan?.resolution.unresolvedChoices ?? []).filter(c => c.kind === 'program_rules_unverified').map(c => programplanDiagnostic(c.kind))];
  const boardActive = !draft && !preparation && !copy && !!plan?.basisReference && !!program && boundSourceMatches;
  const draftTermInput = draft && program && (draft.kind === 'create') ? (() => { try { return { rows: programplanTermRows(program, { ...draft.pin, startedOn: draft.startedOn, specializationRefs: draft.refs }), distribution: draftTerms, ranks: programplanLevelRanks(program) }; } catch { return undefined; } })() : undefined;
  const termInput = draftTermInput ?? (boardActive && termValues ? (() => { try { return { rows: programplanTermRows(program!, plan!.basisReference!), distribution: termValues, ranks: programplanLevelRanks(program!) }; } catch { return undefined; } })() : undefined);
  // Only the opened, actually verified version supplies its calendar provenance.
  const yearProjection = useMemo(() => {
    if (!planningSelection || !plan) return null;
    // Invalid local inputs keep their existing validation; calendar labels must not crash the draft.
    const validTerms = termValues?.every(row => row.points.length === 6 && row.points.every(value => Number.isFinite(value) && value >= 0));
    return projectGymYear(planningSelection.schoolYear,
      { provenance: plan.basisReference ? 'program-version' : 'legacy', startedOn: plan.basisReference?.startedOn ?? null, academicYear: null },
      validTerms ? termValues!.reduce<number[]>((totals, row) => totals.map((value, index) => value + row.points[index]), [0, 0, 0, 0, 0, 0]) : undefined);
  }, [planningSelection, plan, termValues]);
  const shownYear: PlanningMatrixYear = yearProjection?.terms.length === 6
    ? matrixYear ?? (yearProjection.relativeYear === null ? 'all' : (yearProjection.relativeYear - 1) as 0 | 1 | 2) : 'all';
  const verifiedYearCurrent = () => !!plan && verifiedPlan.current?.planId === plan.id && current(verifiedPlan.current.token);
  const changeMatrixYear = (year: PlanningMatrixYear) => {
    if (!verifiedYearCurrent() || busy || !canNavigate()) return;
    if (year !== 'all' && yearProjection?.terms.length !== 6) { setNotice('Årsdelen saknar verifierat startdatum. Hela planen visas.'); return; }
    requestMatrixYear(year);
  };
  useEffect(() => {
    if (!plan || !yearProjection || busy || ownNavigationBlock || hasNavigationBlock
      || verifiedPlan.current?.planId !== plan.id || !current(verifiedPlan.current.token)) return;
    if (matrixYear === null || yearProjection.terms.length !== 6 && matrixYear !== 'all') requestMatrixYear(shownYear);
  }, [plan, yearProjection, busy, ownNavigationBlock, hasNavigationBlock, current, matrixYear, shownYear, requestMatrixYear]);
  const analysis = program && workspace ? analyseProgramplan({ program, orientationCode: workspace.education.orientationCode, refs: shownRefs, startedOn: shownStart,
    sourceFetched: workspace.catalog.source?.fetched ?? null, serverNotes, terms: termInput, basisReference: draft ? { ...draft.pin, startedOn: draft.startedOn, specializationRefs: draft.refs } : plan?.basisReference }) : null;
  const problems = analysis ? analysis.counts.fel + analysis.counts.risk : 0;
  // En primär handling: åtgärda fel först, annars vidare till timplanen.
  const hasErrors = !!analysis && analysis.counts.fel > 0;
  const problemLabel = analysis ? [analysis.counts.fel ? `${analysis.counts.fel} fel` : '', analysis.counts.risk ? `${analysis.counts.risk} ${analysis.counts.risk === 1 ? 'risk' : 'risker'}` : ''].filter(Boolean).join(' · ') : '';
  // Behåll navigeringsmålet bara så länge samma rad fortfarande behöver åtgärdas.
  const activeFocusIssue = focusIssue && analysis?.issues.some(issue => issue.id === focusIssue.id &&
    (issue.target?.kind !== 'row' || focusIssue.target?.kind === 'row' && issue.target.rowKey === focusIssue.target.rowKey)) ? focusIssue : null;
  const canEditInline = !!draft && editableRefs && draft.mode === 'edit';
  const incomplete = !!plan?.basisReference && plan.basisReference.choiceBlocks === undefined;
  const decisionStage = decision?.planId === plan?.id ? decision?.stage : null;
  const statusText = plan ? `${decisionStage ? decisionStageLabel[decisionStage] : incomplete ? 'Ofullständig' : programplanStatus[plan.status]} · Version ${plan.version}` : draft ? 'Nytt utkast' : 'Ingen programplan ännu';
  const selectedSchool = workspace?.lifecycle.units.find(unit => unit.id === selectedUnitId && unit.inMandate
    && planningSetup?.units.some(readable => readable.unitId === unit.id && readable.canRead.programplan));
  const lifecycleActions = workspace && context.function !== 'administrator' ? programplanLifecycleActions(workspace.lifecycle, context.function === 'huvudman' ? 'huvudman' : 'rektor') : null;
  const lifecycleTarget = workspace ? { offeringId: workspace.education.id, name: workspace.education.name, cohort: workspace.education.cohort, localCode: workspace.education.localCode,
    versions: workspace.versionCount, lifecycle: workspace.lifecycle,
    startEditable: workspace.versionCount === 1 && workspace.versions[0]?.status === 'utkast' && !!workspace.versions[0]?.basisReference } : null;
  // D-01: planen ändras bara när servern säger att den är framtida och inte arkiverad.
  const changePlan = (!plan || decisionStage !== null && decisionStage !== 'submitted') && !decisionPending && context.function !== 'administrator' && (lifecycleActions?.changePlan ?? true), lockReason = context.function === 'administrator' ? 'Du kan läsa planen men inte ändra den.' : workspace ? programplanLockReason(workspace.lifecycle) : null;
  async function recoverTarget(target: ReadRecovery) {
    rememberRecovery(target);
    if (!target.deleted) {
      await openEducation(target.offeringId, target.versionPage, target.catalogId, target.planId, null, true, true, target.unitId ? { unitId: target.unitId } : undefined);
      if (mounted.current && !recoveryRef.current) setNotice(target.message);
      return;
    }
    const request = begin(); setBusy(true); setError(null);
    try {
      // Bara en komplett auditerad lista kan bekräfta att utbildningen är borta.
      const first = parseProgramplanOfferingList(await api.post('/api/programplaner/lista', { page: 1 }, request.signal), 1);
      const ids = first.offerings.map(o => o.id);
      for (let next = 2; next <= Math.ceil(first.count / 50); next++) {
        const extra = parseProgramplanOfferingList(await api.post('/api/programplaner/lista', { page: next }, request.signal), next);
        if (extra.count !== first.count) throw new Error('Utbildningarna ändrades under återläsningen. Läs om igen.');
        ids.push(...extra.offerings.map(o => o.id));
      }
      if (!current(request.token)) return;
      if (ids.length !== first.count || new Set(ids).size !== ids.length) throw new Error('Hela utbildningslistan kunde inte kontrolleras. Läs om igen.');
      if (ids.includes(target.offeringId)) {
        await openEducation(target.offeringId, target.versionPage, target.catalogId, target.planId, null, true, true, target.unitId ? { unitId: target.unitId } : undefined);
        if (mounted.current && !recoveryRef.current) setNotice('Utbildningen finns kvar. Aktuellt underlag har lästs.');
      } else {
        clearRecovery(); resetList(); setNotice(target.message);
      }
    } catch (e) {
      if (current(request.token) && !aborted(e) && !securityFailure(e)) setError('Sparstatus kunde inte kontrolleras. Läs om innan du lämnar planen.');
      throw e;
    } finally { if (current(request.token)) setBusy(false); }
  }
  function recoverPending() {
    const target = recoveryRef.current;
    return target ? recoverTarget(target) : Promise.resolve();
  }
  async function lifecycleStale(message: string) {
    if (!workspace) return;
    const target = { offeringId: workspace.education.id, versionPage: workspace.versionPage,
      catalogId: workspace.catalog.catalogId, planId: plan?.id ?? null, deleted: lifecycleDialog === 'delete', message };
    rememberRecovery(target); setLifecycleDialog(null); await recoverTarget(target);
  }
  async function lifecycleChanged(message: string, deleted: boolean) {
    if (!workspace) return;
    const target = { offeringId: workspace.education.id, versionPage: workspace.versionPage,
      catalogId: workspace.catalog.catalogId, planId: plan?.id ?? null, deleted, message };
    rememberRecovery(target); setLifecycleDialog(null); await recoverTarget(target);
  }
  function actionUnavailable(issue: PlanIssue): string | null {
    if (!issue.action) return null;
    if (!changePlan) return lockReason ?? 'Planen kan bara läsas.';
    if (!issue.target) return 'Åtgärden behöver kontrolleras manuellt.';
    if (issue.target.kind === 'orientation') return 'Inriktningen väljs när utbildningen skapas och kan inte ändras här.';
    if (busy || copy || draft && draft.mode !== 'edit') return 'Avsluta den pågående ändringen först.';
    if (boardActive) return plan?.status === 'utkast' ? null : 'Öppna utkastet eller skapa en ny version för att ändra.';
    if (issue.target.kind === 'start') return null;
    if (draft?.kind === 'create') return null;
    return 'Spara eller koppla utkastet till underlaget först. Åtgärda sedan i planen.';
  }
  function fixIssue(issue: PlanIssue) {
    if (actionUnavailable(issue)) return;
    setFocusIssue({...issue}); setView('plan'); setReviewing(false);
    // Den sparade tabellen behåller fördelning och sparstatus. Öppna inte replace-formuläret.
    if (!boardActive && !draft && !preparation) nextAction();
  }
  useEffect(() => {
    if (view !== 'plan' || focusIssue?.target?.kind !== 'start') return;
    const frame = requestAnimationFrame(() => {
      const input = document.getElementById('pp-start') ?? document.getElementById('pp-guide-catalog');
      input?.scrollIntoView({block:'center'}); input?.focus({preventScroll:true});
    });
    return () => cancelAnimationFrame(frame);
  }, [view, focusIssue, draft?.kind, preparation?.kind]);
  async function saveExamination(examination: ProgramplanExamination) {
    if (!plan || !workspace || !changePlan || plan.status !== 'utkast' || saving.current) throw new Error('Planen kan inte ändras.');
    const expectedRevision = Math.max(plan.revision, termSnapshot.planId === plan.id ? termSnapshot.revision ?? plan.revision : plan.revision);
    const r = begin(); saving.current = true; setBusy(true);
    try {
      const saved = parseProgramplan(await api.post('/api/programplaner/examensform', {planId:plan.id,expectedRevision,examination,confirmed:true},r.signal));
      if(saved.id!==plan.id || saved.revision!==expectedRevision+1 || JSON.stringify(saved.basisReference?.examination)!==JSON.stringify(examination)) throw new Error('Sparsvaret avviker.');
      if(current(r.token)) { await openEducation(workspace.education.id,workspace.versionPage,workspace.catalog.catalogId,plan.id,null,true,true); if(mounted.current)setNotice('Examensformen är sparad för denna version.'); }
    } finally { saving.current=false; if(mounted.current)setBusy(false); }
  }
  const planBody = boardActive && plan && program ? <>
    <ProgramplanBoard yearView={yearProjection ? { projection: yearProjection, year: shownYear, onYear: changeMatrixYear,
      canChangeYear: () => verifiedYearCurrent() && !busy && canNavigate() } : undefined} key={`${epoch}-${context.assignmentId}-${plan.id}`} plan={plan} initialTerms={reloadedTerms} locked={!changePlan} lockReason={decisionStage === 'submitted' ? 'Planen är inskickad för beslut. Ta tillbaka den före ändring.' : lockReason} program={program} options={options} scope={`${epoch}-${context.assignmentId}`} disabled={busy || recovery !== null || classPending || examinationPending}
      focusIssue={view==='plan'?activeFocusIssue:null} onSecurityFailure={securityFailure} onNavigationBlocked={onBoardBlocked} onTerms={onReadTerms} onReload={()=>openEducation(workspace!.education.id,workspace!.versionPage,workspace!.catalog.catalogId,plan.id,null,true,true)}/>
  </> : <>
    {plan && !plan.basisReference && planningSelection && <output className="pp-notice">Årsdelen för {planningYearLabel(planningSelection.schoolYear)} saknar verifierat startdatum. Hela planen visas.</output>}
    {draft&&draft.kind==='clone'&&draft.sourceBound&&<p className="ppb-note">Den nya versionen får samma programfördjupning och terminsfördelning som källversionen. Ändra dem i utkastet efter att det skapats.</p>}
    {program&&workspace&&<LocalPlanBoard program={program} orientationCode={workspace.education.orientationCode} choiceBlocks={draft ? draft.pin.choiceBlocks : plan?.basisReference?.choiceBlocks} options={shownOptions} refs={shownRefs}
      focusIssue={view==='plan'?activeFocusIssue:null} terms={draft?.kind==='create'?draftTerms:[]} refsEditable={canEditInline} disabled={!draft||draft.kind!=='create'||formLocked}
      onChange={(refs,terms)=>{if(draft){setDraft({...draft,refs,error:null});setDraftTerms(terms);}}}/>}
  </>;
  return <section className="protected-programplan" data-testid="protected-programplan-workspace" aria-busy={busy}>

    {error && <div className="pp-alert" role="alert"><p>{error}</p><Button disabled={busy} variant="outline" onClick={async()=>{if(recoveryRef.current)void recoverPending().catch(()=>undefined);else if(canNavigate()&&(!hasUnsaved||await requestDiscard()))void loadList(page);}}>{recovery ? 'Läs aktuell sparstatus' : 'Hämta utbildningarna igen'}</Button></div>}
    {notice && <output className="pp-notice">{notice}</output>}
    {permission?.error && <div className="pp-alert" role="alert"><p>{permission.error}</p><Button variant="outline" onClick={retryCreationPermission}>Kontrollera behörighet igen</Button></div>}
    {!workspace&&!draft&&!showFlow&&<ProgramplanList key={flowRevision} disabled={busy} canEditPlans={context.function !== 'administrator'} onSecurityFailure={securityFailure} canCreateEducation={canCreate} creationLoading={!permission || permission.loading}
      canCreateTimplan={!!onTimplan && ['rektor', 'administrator'].includes(context.function)} onTimplan={openRowTimplan}
      onOpen={row=>openAnnualRow(row)} onCopy={row=>openAnnualRow(row,true)} onNew={()=>setShowFlow(true)}/>}
    {!workspace&&!draft&&showFlow&&<div className="pps-page"><div className="pps-head-text"><button type="button" className="pps-back" disabled={busy} onClick={async()=>{if(canNavigate()&&(!hasUnsaved||await requestDiscard()))void loadList(page);}}><ArrowLeft size={14} aria-hidden="true"/>Alla programplaner</button><h1 className="ppl-title">Ny programplan</h1><p className="ppl-sub">Välj program och inriktning. Skapa en ny utbildning eller lägg en plan på en befintlig utbildning som saknar plan.</p></div>
      <ProtectedProgramplanFlow key={flowRevision} initialUnitId={planningUnit} initialMode={canCreate?'new':'existing'} scope={`${epoch}-${context.assignmentId}`} disabled={busy || recovery !== null} onSecurityFailure={securityFailure} onOpen={async(id,catalogId,planId,unitId,created)=>{if(created&&planId&&unitId){const intent={offeringId:id,planId,unitId};classStepRef.current=intent;setClassStepTarget(intent);}await openEducation(id,1,catalogId,planId??null,null,!!planId,!!planId,unitId?{unitId}:undefined);}}/></div>}
    {(workspace||draft)&&<div className="pps-page">
      {workspace&&<div className="pps-head">
        <div className="pps-head-text">
          <button type="button" className="pps-back" disabled={busy||termsActive} onClick={async()=>{if(view==='analysis'){setView('plan');return;}if(canNavigate()&&(!hasUnsaved||await requestDiscard()))void loadList(page);}}><ArrowLeft size={14} aria-hidden="true"/>{view==='analysis'?'Tillbaka till planen':'Alla programplaner'}</button>
          <h2>{view==='analysis'?'Kontrollera programplanen':workspace.education.name}</h2>
          {selectedSchool && <p>Vald skola: {selectedSchool.name}{workspace.lifecycle.units.length > 1 ? ' · Gemensam programram' : ''}</p>}
          <p>{[program?.name??workspace.education.programCode, orientationName ?? (workspace.education.orientationCode ? workspace.education.orientationCode : null), programplanSchoolLabel(workspace.lifecycle), workspace.education.cohort??'Elevkull saknas'].filter(Boolean).join(' · ')}</p>
          <div className="pps-status-line"><LifecycleBadge lifecycle={workspace.lifecycle}/><span className="pps-state pp-status">{statusText}</span></div>
        </div>
        <div className="pps-actions">
          {analysis&&view==='plan'&&<Button variant={hasErrors?'default':'outline'} className={hasErrors?'pps-check-primary':undefined} disabled={termsActive} onClick={async()=>{if(canNavigate()&&(!hasUnsaved||await requestDiscard()))setView('analysis');}}>Kontrollera planen{problems>0&&<span className="pps-badge" data-fel={analysis.counts.fel>0}>{problemLabel}</span>}</Button>}
          {!draft&&!preparation&&!copy&&plan&&onTimplan&&view==='plan'&&<Button variant={hasErrors?'outline':'default'} disabled={busy||hasUnsaved} onClick={()=>{if(canNavigate())onTimplan({ kind: 'source', id: plan.id, offeringId: plan.offeringId, version: plan.version, ...(selectedUnit.current ? { unitId: selectedUnit.current } : {}) });}}>Gå till timplan</Button>}
          {!draft&&!preparation&&changePlan&&!(boardActive&&plan?.status==='utkast'&&!anotherDraft)&&<Button variant={plan&&onTimplan?'outline':'default'} disabled={busy||termsActive||hasUnsaved||!anotherDraft&&(nextKind==='replace'||nextKind==='clone'&&!!plan?.basisReference)&&!boundSourceMatches} onClick={nextAction}>{anotherDraft?'Öppna utkastet':<><Pencil size={16} aria-hidden="true"/>{titles[nextKind]}</>}</Button>}
          {draft&&draft.mode==='edit'&&!reviewing&&<Button disabled={busy} onClick={()=>{setView('plan');setReviewing(true);}}>Spara utkast</Button>}
          {!draft&&!preparation&&<details className="pps-more-actions">
            <summary>Fler alternativ</summary>
            <div className="pps-more-actions-content" aria-label="Fler alternativ för programplanen">
          {!draft&&!preparation&&!copy&&canCreate&&(context.function==='huvudman'||!!selectedSchool)&&!!plan?.basisReference&&view==='plan'&&<Button variant="outline" disabled={busy||termsActive||hasUnsaved} onClick={()=>{if(canNavigate())setCopy(newCopy(workspace.education.name, context.function === 'huvudman' ? workspace.education.unitId : selectedSchool!.id));}}><Copy size={16} aria-hidden="true"/>Kopiera till nästa kull</Button>}
          {!draft&&!preparation&&<Button variant="outline" disabled={busy||termsActive} onClick={()=>{if(canNavigate())void openEducation(workspace.education.id,workspace.versionPage,workspace.catalog.catalogId,plan?.id??null,null,false,false,{missing:plan===null});}}><RefreshCw size={16} aria-hidden="true"/>Uppdatera sidan</Button>}
          {!draft&&!preparation&&!copy&&view==='plan'&&lifecycleActions?.editDetails&&<Button variant="outline" disabled={busy||hasUnsaved} onClick={()=>{if(canNavigate())setLifecycleDialog('update');}}><Pencil size={16} aria-hidden="true"/>Ändra uppgifter</Button>}
          {!draft&&!preparation&&!copy&&view==='plan'&&context.function !== 'administrator' && programplanSchoolActions(workspace.lifecycle, context.function === 'huvudman' ? 'huvudman' : 'rektor').add&&<Button variant="outline" disabled={busy||hasUnsaved} onClick={()=>{if(canNavigate())setLifecycleDialog('units');}}>Skolor</Button>}
          {!draft&&!preparation&&!copy&&view==='plan'&&lifecycleActions?.archive&&<Button variant="outline" disabled={busy||hasUnsaved} onClick={()=>{if(canNavigate())setLifecycleDialog('archive');}}><Archive size={16} aria-hidden="true"/>Arkivera</Button>}
          {!draft&&!preparation&&!copy&&view==='plan'&&lifecycleActions?.restore&&<Button variant="outline" disabled={busy||hasUnsaved} onClick={()=>{if(canNavigate())setLifecycleDialog('restore');}}><ArchiveRestore size={16} aria-hidden="true"/>Ta fram ur arkivet</Button>}
          {!draft&&!preparation&&!copy&&view==='plan'&&lifecycleActions?.delete&&<Button variant="outline" disabled={busy||hasUnsaved} onClick={()=>{if(canNavigate())setLifecycleDialog('delete');}}><Trash2 size={16} aria-hidden="true"/>Ta bort</Button>}
            </div>
          </details>}
        </div>
      </div>}
      {workspace&&plan&&view==='plan'&&<PlanSteps current="programplan" apl={!!program&&!!programplanProfile(program)?.vocational}/>}
      {workspace&&!draft&&(nextKind==='replace'||nextKind==='clone'&&!!plan?.basisReference)&&!boundSourceMatches&&<p className="pp-alert" role="alert">Den här versionens sparade underlag kunde inte återfinnas. Läs om innan du ändrar eller skapar en ny version.</p>}
      {lifecycleDialog&&lifecycleTarget&&<LifecycleDialog key={lifecycleDialog} kind={lifecycleDialog} target={lifecycleTarget} onClose={()=>setLifecycleDialog(null)} onSecurityFailure={securityFailure}
        onChanged={(message,reply)=>lifecycleChanged(message,reply.command==='delete')} onStale={lifecycleStale}/>}
      {workspace&&!draft&&!preparation&&lockReason&&view==='plan'&&<output className="pp-notice ppl-lock">{lockReason}</output>}
      {view==='analysis'&&analysis&&<AnalysisView analysis={analysis} onBack={()=>setView('plan')} onFix={fixIssue} actionUnavailable={actionUnavailable}/>}
      {view==='plan'&&<>
        {workspace&&copy&&plan?.basisReference&&<section className="pps-card ppl-copy" aria-label="Kopiera till nästa kull">
          <h3>Kopiera till nästa kull</h3>
          <p>Den nya utbildningen får samma program, inriktning, underlag och {plan.basisReference.specializationRefs.length===1?'1 fördjupningsnivå':`${plan.basisReference.specializationRefs.length} fördjupningsnivåer`} som {workspace.education.name}. Terminsfördelningen följer med. Den sparas som ett nytt utkast; originalet ändras inte.</p>
          <p>{context.function === 'rektor' ? `Kopian gäller endast ${workspace.lifecycle.units.find(unit => unit.id === copy.unitId)?.name ?? 'vald skola'}. Huvudmannen godkänner planen när du har skickat in den.` : 'Kopian behåller originalets skolval. Huvudmannen fastställer det nya utkastet separat.'}</p>
          {copy.error&&<output role="alert" className="pp-alert">{copy.error}</output>}
          <div className="pp-new-fields">
            <div className="pp-field"><label htmlFor="ppl-copy-name">Utbildningens namn</label><input id="ppl-copy-name" value={copy.name} maxLength={120} disabled={busy||!!copy.command} onChange={e=>setCopy({...copy,name:e.target.value,error:null})}/></div>
            <div className="pp-field"><label htmlFor="ppl-copy-cohort">Elevkull</label><input id="ppl-copy-cohort" value={copy.cohort} maxLength={120} placeholder="Till exempel 2027–2030" disabled={busy||!!copy.command} onChange={e=>setCopy({...copy,cohort:e.target.value,error:null})}/></div>
            <div className="pp-field"><label htmlFor="ppl-copy-code">Lokal kod (valfri)</label><input id="ppl-copy-code" value={copy.localCode} maxLength={80} disabled={busy||!!copy.command} onChange={e=>setCopy({...copy,localCode:e.target.value,error:null})}/></div>
            <div className="pp-field"><label htmlFor="ppl-copy-start">Utbildningens exakta startdatum</label><DatePicker id="ppl-copy-start" min={nextDay(copyAfter)} aria-invalid={!!copy.startedOn&&!startsAfter(copy.startedOn, copyAfter)} value={copy.startedOn} disabled={busy||!!copy.command} onValueChange={value =>setCopy({...copy,startedOn:value,error:null})}/></div>
          </div>
          <div className="pp-dialog-actions"><Button variant="outline" disabled={busy} onClick={async()=>{if(canNavigate()&&(!copyDirty||await requestDiscard()))setCopy(null);}}>Avbryt</Button>{copy.startedOn&&!startsAfter(copy.startedOn, copyAfter)&&<p role="alert" className="pp-alert">Startdatumet måste ligga efter i dag och efter originalets start. Välj en senare elevkull.</p>}
          <Button disabled={busy||recovery!==null||copy.stale||!copy.name.trim()||!copy.cohort.trim()||!copy.startedOn||!startsAfter(copy.startedOn, copyAfter)} onClick={()=>void saveCopy()}>{busy?'Sparar…':copy.command?'Försök igen':'Spara kopia'}</Button></div>
        </section>}
        {workspace&&preparation&&<section className="pp-next pps-card" aria-label="Programfördjupning"><h3>Välj underlag för {workspace.education.name}</h3>
          <p>Välj Skolverkets underlag som utkastet ska kopplas till och kontrollera hämtdatumet. Inget sparas förrän du sparar utkastet.</p>
          <div className="pp-field"><label htmlFor="pp-guide-catalog">Välj underlag</label><select id="pp-guide-catalog" value={preparation.catalogId??''} disabled={busy} onChange={e=>changeGuideCatalog(e.target.value)}><option value="">Välj underlag</option>{workspace.catalogs.map(c=><option key={c.catalogId} value={c.catalogId}>Skolverket · hämtat {c.source.fetched}</option>)}</select></div>
          {!busy&&!error&&preparation.catalogId===workspace.catalog.catalogId&&workspace.catalog.status==='selected'&&workspace.catalog.program&&workspace.catalog.source&&<p>Valt underlag: {workspace.catalog.program.name} · Skolverket · hämtat {workspace.catalog.source.fetched}.</p>}
          {workspace.catalog.status==='blocked'&&<p role="alert">{programplanDiagnostic(workspace.catalog.diagnostic??'catalog_unavailable')}</p>}
          {preparationBlocked&&<p role="alert">{preparationBlocked}</p>}
          {error&&preparation.catalogId&&<Button variant="outline" disabled={busy} onClick={()=>changeGuideCatalog(preparation.catalogId!)}>Läs underlaget igen</Button>}
          {preparation.catalogId&&legacyResolution?.problems.length ? <p role="alert">Vissa äldre val kan inte återfinnas entydigt: {legacyResolution.problems.join(', ')}. De har bevarats. Du kan inte gå vidare med detta underlag.</p>:null}
          <div className="pp-actions"><Button variant="outline" disabled={busy} onClick={cancelPreparation}>Avbryt förberedelse</Button><Button disabled={busy||!!error||!!preparationBlocked||!preparation.catalogId||preparation.catalogId!==workspace.catalog.catalogId||!sourceReady||(preparation.kind==='bind'||preparation.kind==='clone')&&(!legacyResolution||legacyResolution.problems.length>0)} onClick={()=>edit(preparation.kind)}>Fortsätt till startdatum och val</Button></div>
        </section>}
        {draft&&<section ref={draftRef} tabIndex={-1} className="pp-draft-sheet pps-draft" aria-label={titles[draft.kind]}>
          <h3 className="pp-sr">{titles[draft.kind]}</h3>
          {draft.error&&!draft.mfa&&<output role="alert" className="pp-alert">{draft.error}</output>}
          {draft.mfa&&<MfaStepUpNotice message={draft.error??'Verifiering med engångskod krävs.'} detail="Dina uppgifter finns kvar här. Om du väljer verifiering lämnar du sidan; det osparade formuläret följer inte med."/>}
          {(draft.kind==='create'||draft.kind==='bind'||draft.kind==='clone'&&!draft.sourceBound)&&<div className="pp-field pps-start"><label htmlFor="pp-start">Utbildningens exakta startdatum</label><DatePicker id="pp-start" value={draft.startedOn} disabled={formLocked} aria-describedby="pp-start-help" onValueChange={value =>setDraft({...draft,startedOn:value,error:null,mfa:false})}/><p id="pp-start-help">Den dag utbildningen började eller börjar enligt utbildningens uppgifter, inte dagens datum.</p></div>}
          {!editableRefs&&<><p>Alla tidigare val följer med i samma ordning. Ändra själva valen efteråt.</p>{(draft.kind==='bind'||draft.kind==='clone'&&!draft.sourceBound)&&<label className="pp-check"><input type="checkbox" disabled={formLocked} checked={draft.legacyConfirmed} onChange={e=>setDraft({...draft,legacyConfirmed:e.target.checked,error:null})}/><span>Jag har kontrollerat att alla äldre val bevaras i samma ordning och att startdatum samt underlag gäller för utbildningen.</span></label>}</>}
          <div hidden={draft.mode==='edit'&&reviewing}>{planBody}</div>
          {!analysis&&draft.refs.length>0&&<ol className="pp-edit-levels" aria-label="Dina fördjupningsval">{draft.refs.map((r,i)=><li key={`${i}-${r.itemCode}`}><strong>{programplanLevelName(r,draft.options)}</strong><span>{r.itemCode} · {r.points} poäng</span></li>)}</ol>}
          {draft.mode==='edit'&&reviewing&&analysis&&<SaveDialog analysis={analysis} busy={busy} onCancel={()=>setReviewing(false)} onAnalysis={()=>{setReviewing(false);setView('analysis');}} onConfirm={()=>void saveDraft()}>
            <p className="pps-note">{draft.educationName} · start {draft.startedOn||'saknas'} · {draft.refs.length===1?'1 vald nivå':`${draft.refs.length} valda nivåer`}. Planen förblir ett utkast och fastställs inte.</p></SaveDialog>}
          {draft.mode==='edit'&&reviewing&&!analysis&&<section className="pps-dialog" aria-label="Kontrollera före sparning"><p>Underlaget kunde inte analyseras. {draft.refs.length===1?'1 vald nivå':`${draft.refs.length} valda nivåer`} sparas som utkast.</p><div className="pps-dialog-actions"><Button variant="outline" disabled={busy} onClick={()=>setReviewing(false)}>Tillbaka till uppgifterna</Button><Button disabled={busy} onClick={()=>void saveDraft()}>{busy?'Sparar…':'Spara utkast'}</Button></div></section>}
          {draft.mode==='refreshing'&&<output>Hämtar aktuellt underlag. Dina uppgifter behålls…</output>}
          {draft.mode==='compare'&&<div className="pp-comparison" aria-live="polite"><p>{draft.uncertain?'Sparandet kunde inte bekräftas. Aktuellt underlag har lästs om.':'Planen eller utbildningen ändrades av någon annan. Aktuellt underlag har lästs om.'}</p><p>Aktuella fördjupningsval: {namedChoices(plan?.basisReference?.specializationRefs??[])}</p><p>Dina fördjupningsval: {namedChoices(draft.refs,draft.options)}</p><details><summary>Jämför referenser och revisioner</summary><p>Aktuell revision: {plan?.revision??'Ingen plan'} · ditt tidigare underlag: revision {draft.expectedRevision}.</p><p>Aktuella referenser: {plan?.basisReference?.specializationRefs.map(r=>r.itemCode).join(', ')||'Inga bundna val'}</p><p>Dina referenser: {draft.refs.map(r=>r.itemCode).join(', ')||'Inga val'}</p></details>{!retryCompatible(draft)&&<p>Ändringarna kan inte sparas igen automatiskt. Stäng formuläret och kontrollera den aktuella planen innan du fortsätter.</p>}</div>}
          {draft.mode==='applied'&&<output className="pp-notice">Ett aktuellt utkast innehåller redan samma bundna underlag och val. Inget nytt sparande behövs.</output>}
          {<div className="pp-dialog-actions"><Button type="button" variant="outline" disabled={busy} onClick={closeDraft}>{draft.mode==='applied'?'Stäng':'Avbryt'}</Button>{draft.mode==='refresh-failed'&&<Button disabled={busy} onClick={()=>void reloadDraft()}>Läs om underlaget</Button>}{draft.mode==='compare'&&<Button disabled={busy||!retryCompatible(draft)} onClick={()=>void saveDraft()}>{busy?'Sparar…':'Använd mina val'}</Button>}</div>}
        </section>}

        {workspace&&!plan&&!draft&&<output className="pp-notice">Årsraden saknar programplan. Välj en uttrycklig version i Underlag och tidigare versioner eller använd Skapa programplan för denna utbildning.</output>}
        {workspace&&!program&&!preparation&&<output className="pp-alert">Skolverkets underlag för planen är inte valt eller inte tillgängligt. Välj underlag via {titles[nextKind]} för att se tabellen.</output>}
        {!draft&&plan&&!plan.basisReference&&<section className="pp-saved pps-card" aria-label="Dina sparade fördjupningsval"><h3>Äldre sparade val</h3><p>Valen visas precis som de lagrats. De behöver kopplas till ett underlag innan de kan ändras.</p><ol className="pp-levels">{(legacy??[]).map((code,i)=><li key={`${i}-${code}`}><strong>{code||'(Tomt äldre värde)'}</strong></li>)}</ol>{legacy?.length===0&&<p>Inga äldre fördjupningsval sparade.</p>}</section>}
      </>}
      {workspace&&plan?.basisReference&&!draft&&!preparation&&!copy&&requiresProgramplanExamination(plan.education.programCode,plan.basisReference.startedOn)&&<ProtectedProgramplanExamination
        key={`${epoch}-${context.assignmentId}-${plan.id}-${plan.revision}`} planId={plan.id} startedOn={plan.basisReference.startedOn} examination={plan.basisReference.examination}
        canEdit={changePlan&&plan.status==='utkast'&&!anotherDraft} disabled={busy||boardDirty||boardBlocked||recovery!==null||classPending||decisionPending}
        onSave={saveExamination} onRead={()=>openEducation(workspace.education.id,workspace.versionPage,workspace.catalog.catalogId,plan.id,null,true,true)} onSecurityFailure={securityFailure}/>}
      {!draft&&<div hidden={view==='analysis'}>{planBody}</div>}
      {workspace&&plan&&!draft&&!preparation&&!copy&&<PlanDecisionPanel key={plan.id} kind="programplan" planId={plan.id} revision={Math.max(plan.revision, termSnapshot.planId === plan.id ? termSnapshot.revision ?? plan.revision : plan.revision)} disabled={busy||boardDirty||ownNavigationBlock||classPending||examinationPending} onSecurityFailure={securityFailure} onStage={stage=>setDecision({planId:plan.id,stage})} onChanged={()=>openEducation(workspace.education.id,workspace.versionPage,workspace.catalog.catalogId,plan.id,null,true,true)}/>}
      {workspace&&selectedSchool&&!draft&&!preparation&&!copy&&view==='plan'&&<ProtectedClassCohorts context={context} epoch={epoch} offeringId={workspace.education.id} unitId={selectedSchool.id}
        disabled={busy||boardDirty||ownNavigationBlock||examinationPending} initiallyOpen={classStepTarget?.offeringId===workspace.education.id&&classStepTarget.planId===plan?.id&&classStepTarget.unitId===selectedSchool.id}
        onInitialOpen={()=>{const target=classStepRef.current;if(target&&target.offeringId===workspace.education.id&&target.planId===plan?.id&&target.unitId===selectedSchool.id){classStepRef.current=null;setClassStepTarget(null);onClassStepMounted?.(target);}}}
        sourceKey={JSON.stringify([workspace.lifecycle.revision,workspace.versions.map(version=>[version.id,version.revision,version.status])])}
        returnTo={'/'+planLocationQuery({view:'programplaner',programplan:plan?{offeringId:workspace.education.id,planId:plan.id,version:plan.version,unitId:selectedSchool.id}:null,
          planning:{schoolYear:planningSelection?.schoolYear,unitId:selectedSchool.id,schoolform:'gymnasium'},allYears:true})} onSecurityFailure={securityFailure}/>}
      {workspace&&<details className="pp-underlying pps-details"><summary>Underlag och tidigare versioner</summary>
        <section className="pp-source" aria-label="Versionsbundet katalogunderlag"><h3>Underlag</h3><p>Beslutsstatus och nästa steg visas ovan. Gymnasiepoäng omvandlas inte till undervisningstimmar.</p>
          {plan&&<p>Version {plan.version} · Revision {plan.revision}{plan.decidedOn&&` · Beslut ${plan.decidedOn}`}</p>}
          {plan?.basisReference&&<p>Utbildningsstart: {plan.basisReference.startedOn}. Katalog, programgrund och start hör till denna version.</p>}
          {workspace.catalog.status==='unselected'&&<p>Inget underlag är valt.</p>}
          {workspace.catalog.status==='blocked'&&<p role="alert">{programplanDiagnostic(workspace.catalog.diagnostic??'catalog_unavailable')}</p>}
          {workspace.catalog.status==='selected'&&workspace.catalog.program&&<><p>{workspace.catalog.program.name} ({workspace.catalog.program.code}), programversion {workspace.catalog.program.version}</p><p>Gäller från {workspace.catalog.program.startDate??'Datum saknas'}{workspace.catalog.program.endDate&&` till ${workspace.catalog.program.endDate}`}{workspace.catalog.program.canceledDate&&` · Upphävt ${workspace.catalog.program.canceledDate}`}</p><p>Källa: <a href={workspace.catalog.source!.url} target="_blank" rel="noreferrer">Skolverkets källunderlag</a> · hämtat {workspace.catalog.source!.fetched}, API {workspace.catalog.source!.apiVersion}</p><p className="pp-code">Exakt katalogreferens: {workspace.catalog.catalogId}</p></>}
        </section>
        <section aria-label="Tidigare versioner"><h3>Versioner</h3><div className="pp-versions">{workspace.versions.map(v=><button type="button" className={`pp-version ${v.id===plan?.id?'pp-selected':''}`} key={v.id} disabled={busy||termsActive} onClick={()=>openVersion(v)} aria-label={`Version ${v.version} · ${programplanStatus[v.status]}`}><strong>Version {v.version} · {programplanStatus[v.status]}</strong><span>Revision {v.revision}{v.decidedOn&&` · Beslut ${v.decidedOn}`}</span><span>{v.catalogId?'Versionsbundet underlag':'Äldre, obundet underlag'}</span></button>)}</div>
          {workspace.versionCount>50&&<nav className="pp-pagination" aria-label="Versionernas sidor"><Button variant="outline" disabled={workspace.versionPage===1||busy} onClick={()=>void openEducation(workspace.education.id,workspace.versionPage-1,workspace.catalog.catalogId,plan?.id??null,null,false,false,{missing:plan===null})}>Föregående versioner</Button><span>Sida {workspace.versionPage} av {Math.ceil(workspace.versionCount/50)}</span><Button variant="outline" disabled={workspace.versionPage*50>=workspace.versionCount||busy} onClick={()=>void openEducation(workspace.education.id,workspace.versionPage+1,workspace.catalog.catalogId,plan?.id??null,null,false,false,{missing:plan===null})}>Nästa versioner</Button></nav>}
        </section>
      </details>}
    </div>}
  </section>;
}
