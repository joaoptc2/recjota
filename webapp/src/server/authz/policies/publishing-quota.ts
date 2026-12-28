import 'server-only';
import { Permission } from '../permissions';
import { allowsGlobally, definePolicy, isAgency } from '../policy';
import { existing, type SocialAccountChild } from './records';
import { socialAccountPolicy } from './social-account';

/** ../app/Policies/PublishingQuotaPolicy.php (AUTH-157): segue a conta social. */
export const publishingQuotaPolicy = definePolicy({
  viewAny: (ctx) => isAgency(ctx) && allowsGlobally(ctx, Permission.IntegrationsManage),
  view: (ctx, quota: SocialAccountChild) => {
    const account = existing(quota.socialAccount);
    return account !== null && socialAccountPolicy.view(ctx, account);
  },
  create: () => false,
  update: (_ctx, _quota: SocialAccountChild) => false,
  delete: (_ctx, _quota: SocialAccountChild) => false,
});
