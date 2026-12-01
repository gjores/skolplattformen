import { parseConflictDetails, type ConflictDetails } from './pupil-register-model.ts';
import { parseSchemaNyttProvHinder, type SchemaNyttProvHinder } from './schema-nytt-prov.ts';
import { parseSchemaDraftRefreshConflicts, type SchemaDraftRefreshConflict } from './schema-draft-contract.ts';
import { messageText, reduceEpochHeader } from './session-channel.ts';

export class ApiError extends Error {
  public code: string;
  public status: number;
  public correlationId: string | null;
  public details: ConflictDetails | null;
  public hasExplicitCode: boolean;
  /** Vitlistad felorsak från verksamhets-API:t (details.reason, till exempel tjanst_capacity_exceeded). */
  public reason: string | null;
  /** Validerade verksamhetsfel för undervisningens uppdelning. */
  public issues: string[];
  public schemaNyttProv: SchemaNyttProvHinder | null;
  public tjanstVersionNo: number | null;
  public schemaDraftRefreshConflicts: SchemaDraftRefreshConflict[] = [];
  constructor(
    code: string,
    status: number,
    correlationId: string | null,
    details: ConflictDetails | null = null,
    hasExplicitCode = false,
    reason: string | null = null,
    issues: string[] = [],
    schemaNyttProv: SchemaNyttProvHinder | null = null,
    tjanstVersionNo: number | null = null,
  ) {
    super(messageText(code));
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.correlationId = correlationId;
    this.details = details;
    this.hasExplicitCode = hasExplicitCode;
    this.reason = reason;
    this.issues = issues;
    this.schemaNyttProv = schemaNyttProv;
    this.tjanstVersionNo = tjanstVersionNo;
  }
}

let knownEpoch: number | null = null;
let generation = 0;
const epochListeners = new Set<(epoch: number) => void>();
const pending = new Set<AbortController>();

function invalidatePending(except?: AbortController): void {
  generation += 1;
  for (const controller of pending) {
    if (controller !== except) controller.abort();
  }
}

function notifyLock(epoch: number): void {
  invalidatePending();
  for (const listener of epochListeners) listener(epoch);
}

export function onEpochChange(listener: (epoch: number) => void): () => void {
  epochListeners.add(listener);
  return () => epochListeners.delete(listener);
}

export function setKnownEpoch(epoch: number | null): void {
  if (knownEpoch !== epoch) invalidatePending();
  knownEpoch = epoch;
}

type ErrorBody = { code?: unknown; correlationId?: unknown; details?: unknown };
type Download = { blob: Blob; filename: string | null };

async function request<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  path: string,
  body?: unknown,
  download = false,
  signal?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) controller.abort();
  let acceptedGeneration = generation;
  const requestEpoch = knownEpoch;
  let acceptedEpoch = requestEpoch;
  const assertCurrent = () => {
    if (controller.signal.aborted || acceptedGeneration !== generation || acceptedEpoch !== knownEpoch) {
      throw new DOMException('Begäran tillhör en tidigare kontext.', 'AbortError');
    }
  };
  pending.add(controller);
  try {
    assertCurrent();
    const headers = new Headers({ Accept: download ? 'text/csv' : 'application/json' });
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (requestEpoch !== null) headers.set('X-Context-Epoch', String(requestEpoch));
    const response = await fetch(path, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
    });

    // Kontrollera före headers: även en transport som ignorerar abort får inte
    // återställa epoch eller avisera om en gammal begäran.
    assertCurrent();
    const next = reduceEpochHeader(knownEpoch, response.headers.get('X-Context-Epoch'));
    const deliberateContextSwitch = method === 'POST' && path === '/api/context' && response.ok;
    const unexpectedEpoch = next.changed && !deliberateContextSwitch;
    if (next.epoch !== knownEpoch) {
      knownEpoch = next.epoch;
      invalidatePending(controller);
      acceptedGeneration = generation;
      acceptedEpoch = next.epoch;
    }
    if (unexpectedEpoch && next.epoch !== null) {
      for (const listener of epochListeners) listener(next.epoch);
    }

    const parsed: unknown = download && response.ok
      ? await response.blob()
      : await response.json().catch(() => ({}));
    // Kroppsläsning är också asynkron. Detta gäller såväl JSON/fel som Blob,
    // inklusive ett kontextbyte som avbryts av ännu ett byte eller utloggning.
    assertCurrent();
    if (!response.ok) {
      const error = parsed && typeof parsed === 'object' ? parsed as ErrorBody : {};
      const hasExplicitCode = !Array.isArray(parsed) && Object.hasOwn(error, 'code') && typeof error.code === 'string';
      const code = hasExplicitCode ? error.code as string : 'bad_request';
      const correlationId = typeof error.correlationId === 'string'
        ? error.correlationId : response.headers.get('X-Correlation-Id');
      if (response.status === 401) invalidatePending(controller);
      if (code === 'membership_blocked' || code === 'assignment_ended' ||
          code === 'assignment_expired' || code === 'context_changed') {
        if (!unexpectedEpoch) notifyLock(knownEpoch ?? requestEpoch ?? 0);
      }
      // Tekniska fel och svar från ändrad serverkontext bär aldrig elevfält.
      const details = !unexpectedEpoch && code === 'conflict' && response.status === 409
        ? parseConflictDetails(error.details) : null;
      const reason = !unexpectedEpoch && error.details && typeof error.details === 'object' && !Array.isArray(error.details)
        && typeof (error.details as { reason?: unknown }).reason === 'string' && /^(?:tjanst|valplan|study_group|study_plan|lasar|schema|nationella_prov)_[a-z_]{1,60}$/u.test((error.details as { reason: string }).reason)
        ? (error.details as { reason: string }).reason : null;
      const rawIssues = !unexpectedEpoch && code === 'schema_fordelning_invalid' && response.status === 400
        && error.details && typeof error.details === 'object' && !Array.isArray(error.details)
        ? (error.details as { issues?: unknown }).issues : null;
      const issues = Array.isArray(rawIssues) && rawIssues.length > 0 && rawIssues.length <= 20
        && rawIssues.every(x => typeof x === 'string' && x.length > 0 && x.length <= 4000 && !Array.from(x).some(c => c.charCodeAt(0) < 32 && !['\t', '\n', '\r'].includes(c))) ? rawIssues as string[] : [];
      const provhinder = reason === 'schema_nytt_prov_unresolved' && response.status === 409 ? parseSchemaNyttProvHinder(error.details) : null;
      const versionNo = reason === 'schema_publication_tjanst_not_published' && code === 'conflict' && response.status === 409
        ? (error.details as { tjanstVersionNo?: unknown }).tjanstVersionNo : null;
      const tjanstVersionNo = typeof versionNo === 'number' && Number.isSafeInteger(versionNo) && versionNo > 0 ? versionNo : null;
      const failure = new ApiError(code, response.status, correlationId, details, hasExplicitCode, reason, issues, provhinder, tjanstVersionNo);
      if (reason === 'schema_draft_refresh_conflicts' && code === 'conflict' && response.status === 409) {
        const conflicts = (error.details as { conflicts?: unknown }).conflicts;
        try { failure.schemaDraftRefreshConflicts = parseSchemaDraftRefreshConflicts(conflicts); }
        catch { /* Använd det allmänna beskedet om konfliktraderna saknas. */ }
      }
      throw failure;
    }
    if (unexpectedEpoch) {
      throw new DOMException('Begäran tillhör en tidigare kontext.', 'AbortError');
    }
    if (download) {
      const disposition = response.headers.get('Content-Disposition');
      const filename = disposition?.match(/filename="([^"]+)"/u)?.[1] ?? null;
      return { blob: parsed as Blob, filename } as T;
    }
    return parsed as T;
  } finally {
    pending.delete(controller);
    signal?.removeEventListener('abort', abort);
  }
}

export const api = {
  get<T>(path: string, signal?: AbortSignal): Promise<T> {
    return request<T>('GET', path, undefined, false, signal);
  },
  post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    return request<T>('POST', path, body, false, signal);
  },
  put<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    return request<T>('PUT', path, body, false, signal);
  },
  patch<T>(path: string, body: unknown): Promise<T> {
    return request<T>('PATCH', path, body);
  },
  download(path: string): Promise<Download> {
    return request<Download>('GET', path, undefined, true);
  },
  downloadPost(path: string, body: unknown): Promise<Download> {
    return request<Download>('POST', path, body, true);
  },
};
