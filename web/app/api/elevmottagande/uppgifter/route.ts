import { protectedRoute, requireSameOrigin } from '../../../../lib/server/authz.ts';
import { parseElevmottagandeRead, readElevmottagande } from '../../../../lib/server/elevmottagande.ts';
import { tjanstRequest } from '../../../../lib/server/tjanst.ts';

import { summarizeIntake } from '../../../../lib/school-actions.ts';
import { Deny } from '../../../../lib/server/db.ts';

export async function POST(request: Request): Promise<Response> {
  return protectedRoute(request, 'elevmottagande_read', {
    mutating: false, mfa: true, audit: 'required', functions: ['rektor', 'administrator'],
  }, async (ctx, tx) => {
    requireSameOrigin(request);
    const input = await tjanstRequest(request, parseElevmottagandeRead, 2_000);
    if (input.offeringId != null || input.on < `${input.schoolYear}-07-01` || input.on > `${input.schoolYear + 1}-06-30`) throw new Deny('bad_request', 400);
    const { body, event } = await readElevmottagande(tx, ctx, input);
    return { body: summarizeIntake(body), event };
  });
}
