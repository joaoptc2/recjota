import { bigint, date, jsonb, numeric, pgTable, unique } from 'drizzle-orm/pg-core';
import { bigintRef, primaryId, timestamps, timestamptz } from './_helpers';
import { posts } from './posts';
import { socialAccounts } from './social';

/**
 * Métricas. Colunas nulas de propósito: métrica que a API não devolveu é
 * "indisponível", nunca zero (Seção 6.8 / 14).
 * Fonte: 2026_09_14_190800_create_metrics_tables.php.
 */
const metricCount = <N extends string>(name: N) => bigint(name, { mode: 'number' });

export const metricsAccountDaily = pgTable(
  'metrics_account_daily',
  {
    id: primaryId(),
    socialAccountId: bigintRef('social_account_id')
      .notNull()
      .references(() => socialAccounts.id, { onDelete: 'cascade' }),
    /** Dia (sem hora), 'AAAA-MM-DD'. */
    date: date('date', { mode: 'string' }).notNull(),
    followers: metricCount('followers'),
    follows: metricCount('follows'),
    reach: metricCount('reach'),
    impressions: metricCount('impressions'),
    profileViews: metricCount('profile_views'),
    websiteClicks: metricCount('website_clicks'),
    raw: jsonb('raw').$type<Record<string, unknown>>(),
    ...timestamps(),
  },
  (t) => [
    unique('metrics_account_daily_social_account_id_date_unique').on(t.socialAccountId, t.date),
  ],
);

export const metricsPost = pgTable(
  'metrics_post',
  {
    id: primaryId(),
    postId: bigintRef('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    collectedAt: timestamptz('collected_at').notNull(),
    reach: metricCount('reach'),
    impressions: metricCount('impressions'),
    likes: metricCount('likes'),
    comments: metricCount('comments'),
    saves: metricCount('saves'),
    shares: metricCount('shares'),
    videoViews: metricCount('video_views'),
    /** Percentual com 4 casas (decimal(8,4) no Laravel). */
    engagementRate: numeric('engagement_rate', { precision: 8, scale: 4, mode: 'number' }),
    raw: jsonb('raw').$type<Record<string, unknown>>(),
    ...timestamps(),
  },
  (t) => [unique('metrics_post_post_id_collected_at_unique').on(t.postId, t.collectedAt)],
);
