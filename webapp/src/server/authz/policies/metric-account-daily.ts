import 'server-only';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy } from '../policy';
import { existing, type SocialAccountChild } from './records';

/** ../app/Policies/MetricAccountDailyPolicy.php (AUTH-150): métrica é só leitura. */
export const metricAccountDailyPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.ReportsView),
  view: (ctx, metric: SocialAccountChild) => {
    const account = existing(metric.socialAccount);
    return account !== null && allows(ctx, Permission.ReportsView, account.clientId);
  },
  create: () => false,
  update: (_ctx, _metric: SocialAccountChild) => false,
  delete: (_ctx, _metric: SocialAccountChild) => false,
});
