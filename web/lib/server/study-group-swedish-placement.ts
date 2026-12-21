import { parseSwedishPlacementPreview, parseSwedishPlacementReceipt, type SwedishPlacementRequest } from '../study-group-swedish-placement.ts';
import { AuditUnavailable } from './authz.ts';
import { Deny, type SessionContext, type Tx } from './db.ts';
import { mandateOperation } from './mandate-route.ts';

type Authority = Pick<SessionContext, 'identityId' | 'assignmentId' | 'accessFunction' | 'scopeKind'>;

export async function swedishPlacement(tx: Tx, ctx: Authority, input: SwedishPlacementRequest) {
  if (!ctx.identityId || !ctx.assignmentId || ctx.scopeKind !== 'school' || ctx.accessFunction !== 'rektor' && ctx.accessFunction !== 'administrator') {
    throw new Deny('forbidden', 403);
  }
  try {
    const rows = await mandateOperation(() => tx<{ result: {
      contractVersion: string; actor: { identityId: string; assignmentId: string }; result: unknown;
    } }[]>`select public.study_group_swedish_placement(${tx.json(input)}) as result`);
    const envelope = rows[0]?.result;
    if (rows.length !== 1 || envelope?.contractVersion !== 'study_group_sql_v1'
      || envelope.actor.identityId !== ctx.identityId || envelope.actor.assignmentId !== ctx.assignmentId) throw new AuditUnavailable();
    const details = { unitId: input.unitId };
    if (input.action === 'preview') {
      const body = parseSwedishPlacementPreview(envelope.result);
      if (body.rows.some(row => !input.classIds.includes(row.classId) || row.startsOn < input.on
        || row.endsOn > (input.schoolYear + 1) + '-06-30')) throw new AuditUnavailable();
      return { body, event: { action: 'study_group_swedish_preview', objectType: 'school', objectId: input.unitId, details } };
    }
    const body = parseSwedishPlacementReceipt(envelope.result);
    if (body.commandId !== input.commandId || body.pupilIds.length !== input.pupilIds.length
      || body.pupilIds.some(id => !input.pupilIds.includes(id))) throw new AuditUnavailable();
    return { body, event: { action: 'study_group_swedish_save', objectType: 'study_group_command', objectId: input.commandId, details } };
  } catch (error) {
    if (error instanceof Deny) throw error;
    const code = (error as { code?: string } | null)?.code;
    if (code && ['08001', '08003', '08006', '57P01', '57P02', '57P03', 'ECONNREFUSED', 'CONNECTION_CLOSED', 'CONNECT_TIMEOUT'].includes(code)) {
      throw new Deny('db_unreachable', 503);
    }
    throw new AuditUnavailable();
  }
}
