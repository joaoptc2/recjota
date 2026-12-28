import 'server-only';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy } from '../policy';
import { existing, type PostChild } from './records';

/** ../app/Policies/MetricPostPolicy.php (AUTH-151): métrica é só leitura. */
export const metricPostPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.ReportsView),
  view: (ctx, metric: PostChild) => {
    const post = existing(metric.post);
    return post !== null && allows(ctx, Permission.ReportsView, post.clientId);
  },
  create: () => false,
  update: (_ctx, _metric: PostChild) => false,
  delete: (_ctx, _metric: PostChild) => false,
});
