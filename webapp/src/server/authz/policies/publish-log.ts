import 'server-only';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy, isAgency } from '../policy';
import { existing, type PostChild } from './records';

/** ../app/Policies/PublishLogPolicy.php (AUTH-156): objeto técnico, só agência. */
export const publishLogPolicy = definePolicy({
  viewAny: (ctx) => isAgency(ctx) && allowsGlobally(ctx, Permission.IntegrationsManage),
  view: (ctx, log: PostChild) => {
    const post = existing(log.post);
    return (
      isAgency(ctx) && post !== null && allows(ctx, Permission.IntegrationsManage, post.clientId)
    );
  },
  create: () => false,
  update: (_ctx, _log: PostChild) => false,
  delete: (_ctx, _log: PostChild) => false,
});
