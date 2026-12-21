import { protectedRoute } from '../../../../lib/server/authz.ts';
import { studyGroupRequest } from '../../../../lib/server/study-groups.ts';
import { swedishPlacement } from '../../../../lib/server/study-group-swedish-placement.ts';
import { parseSwedishPlacementRequest } from '../../../../lib/study-group-swedish-placement.ts';

export async function POST(request: Request): Promise<Response> {
  return protectedRoute(request, 'study_group_swedish_placement', {
    mutating: true, mfa: true, audit: 'required', functions: ['rektor', 'administrator'],
  }, async (ctx, tx) => swedishPlacement(tx, ctx, await studyGroupRequest(request, parseSwedishPlacementRequest)));
}
