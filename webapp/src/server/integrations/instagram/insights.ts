import 'server-only';
import type { Logger } from '@/server/lib/logger';
import { maskPayloadSecrets } from '@/server/lib/secret-mask';
import { PostType } from '@/shared/enums/post-type';
import { startOfUtcDay } from '@/shared/rules/metrics';
import { InstagramApiError } from './errors';
import type { InstagramApi } from './types';

/**
 * Leitura de métricas atrás de interface (`SocialInsightsInterface` → `InstagramInsights`,
 * METRICAS-011 a METRICAS-022, METRICAS-172 a METRICAS-178, INSTAGRAM-023, INSTAGRAM-217),
 * separada da publicação. Os jobs de coleta (`src/server/modules/metrics/collection.ts`)
 * conversam só com `SocialInsights`; a implementação do Instagram fica por cima do `get` do
 * `InstagramApi` (cliente HTTP da Fase C: prazo de 8 s por chamada, sem seguir
 * redirecionamento, segredos mascarados nos erros e texto de terceiros limpo).
 *
 * A Meta muda o catálogo de métricas com frequência (impressions saiu, views entrou, plays
 * virou views): cada consulta pede o conjunto atual e, se a API recusa com o código **100**,
 * tenta o próximo conjunto, menor. Qualquer outro erro sobe para o job decidir (o 190 marca a
 * conta; o 10 — permissão de métricas, `instagram_business_manage_insights` — só vai para o log
 * com o aviso acionável, sem marcar a conta; o resto só vai para o log, ARQUITETURA §27). O que
 * não vier fica `null` — "indisponível".
 *
 * Token ausente (ou com a cifra ilegível) falha **antes** do HTTP com o código 190 e "A conta
 * {@handle} não tem token de acesso: reconecte-a." (METRICAS-088). O `raw` gravado com as
 * métricas passa pela máscara de segredos (por chave e pelo valor do token, crus ou
 * codificados) e pela limpeza de texto: as respostas de insights da Graph API trazem URLs de
 * paginação com o `access_token`, e o Postgres recusa o NUL em `jsonb` (no Laravel o `raw`
 * ia cru para o banco).
 */

/** O que a leitura precisa da conta (o token decifrado só existe na memória do worker). */
export interface InsightsAccount {
  /** `social_accounts.external_id` (o ig-user-id). */
  externalId: string;
  /** Token em claro, ou `null` sem token / cifra ilegível. */
  accessToken: string | null;
  /** "@usuário" (mensagem de conta sem token e logs). */
  handle: string;
}

/** O que a leitura precisa do post. */
export interface InsightsPost {
  /** `posts.external_post_id` (o id da mídia publicada). */
  externalPostId: string;
  /** `posts.type` local: escolhe os conjuntos e o destino de `views` (METRICAS-255). */
  type: PostType;
}

export interface AccountSnapshot {
  followers: number | null;
  follows: number | null;
  mediaCount: number | null;
  raw: Record<string, unknown>;
}

export interface AccountInsights {
  reach: number | null;
  impressions: number | null;
  profileViews: number | null;
  websiteClicks: number | null;
  raw: Record<string, unknown>;
}

export interface MediaInsights {
  reach: number | null;
  impressions: number | null;
  likes: number | null;
  comments: number | null;
  saves: number | null;
  shares: number | null;
  videoViews: number | null;
  raw: Record<string, unknown>;
}

export interface SocialInsights {
  /** `GET /{ig-user-id}?fields=followers_count,follows_count,media_count` (sem fallback). */
  accountSnapshot(account: InsightsAccount): Promise<AccountSnapshot>;
  /** Série (`reach,impressions`) e totais (`profile_views,website_clicks`) do dia UTC 'AAAA-MM-DD'. */
  accountDailyInsights(account: InsightsAccount, day: string): Promise<AccountInsights>;
  /** Campos da mídia (sem fallback) e insights pelos conjuntos do tipo do post. */
  mediaInsights(account: InsightsAccount, post: InsightsPost): Promise<MediaInsights>;
  /**
   * Confere, com **uma** chamada (`reach` do dia UTC 'AAAA-MM-DD', o menor conjunto da série),
   * se a conta ainda tem permissão de ler insights (METRICAS-300). Resolve quando a conta
   * responde — inclusive com o código 100, que é recusa da métrica, não da permissão —; lança o
   * `InstagramApiError` de qualquer outro erro (10, 190, limite, 5xx, rede).
   */
  confirmInsightsPermission(account: InsightsAccount, day: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// Normalização (lógica pura, METRICAS-013 a METRICAS-019, METRICAS-206, METRICAS-226,
// METRICAS-257)

/** `is_numeric` do PHP para texto: sinal, dígitos, parte decimal, expoente e espaços nas pontas. */
const PHP_NUMERIC = /^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?\s*$/;

/**
 * `is_numeric($v) ? (int) $v : null`: número ou texto numérico **completo** ("12" → 12, "1e3" →
 * 1000), truncado em direção a zero (12,7 → 12, sem arredondar); booleano, nulo, lista, objeto,
 * texto vazio ou com prefixo numérico ("12abc") viram nulo — "indisponível", nunca zero.
 * Divergências pequenas, para o valor caber no `bigint` sem sinal do Laravel: negativo,
 * infinito ou acima de 2^53 também viram nulo.
 */
export function metricIntOrNull(value: unknown): number | null {
  let numeric: number | null = null;
  if (typeof value === 'number') {
    numeric = value;
  } else if (typeof value === 'string' && PHP_NUMERIC.test(value)) {
    numeric = Number(value.trim());
  }
  if (numeric === null || !Number.isFinite(numeric)) {
    return null;
  }
  const truncated = Math.trunc(numeric);
  if (truncated < 0 || !Number.isSafeInteger(truncated)) {
    return null;
  }
  return truncated === 0 ? 0 : truncated;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Os itens de `data` que são objetos (`array_filter(..., 'is_array')`, METRICAS-020). */
export function insightItems(payload: Record<string, unknown>): Array<Record<string, unknown>> {
  const data = payload.data;
  const list = Array.isArray(data) ? data : isPlainObject(data) ? Object.values(data) : [];
  return list.filter(isPlainObject);
}

/**
 * Valor de uma métrica (METRICAS-019, METRICAS-206): o item de `data` com `name` igual; usa
 * `values[0].value` e, na falta, `total_value.value` (só o primeiro valor da série). Métrica
 * ausente ou valor não numérico → nulo.
 */
export function insightValue(
  items: ReadonlyArray<Record<string, unknown>>,
  metric: string,
): number | null {
  for (const item of items) {
    if (item.name !== metric) {
      continue;
    }
    const values = item.values;
    const first = Array.isArray(values) && isPlainObject(values[0]) ? values[0] : null;
    if (first !== null && first.value !== undefined && first.value !== null) {
      return metricIntOrNull(first.value);
    }
    const total = isPlainObject(item.total_value) ? item.total_value : null;
    if (total !== null && total.value !== undefined && total.value !== null) {
      return metricIntOrNull(total.value);
    }
  }
  return null;
}

const VIDEO_TYPES: readonly PostType[] = [PostType.Reel, PostType.FeedVideo];

/** Conjuntos de insights de mídia, do maior ao menor, pelo tipo local do post (METRICAS-177). */
export function mediaMetricSets(type: PostType): readonly string[] {
  if (VIDEO_TYPES.includes(type)) {
    return ['reach,saved,shares,views,plays', 'reach,saved,shares,views', 'reach,saved'];
  }
  if (type === PostType.Story) {
    return ['reach,views,impressions', 'reach'];
  }
  return ['reach,saved,shares,views,impressions', 'reach,saved,shares,views', 'reach,saved'];
}

/** Conjuntos da série do dia da conta (`reach,impressions` → `reach`, METRICAS-174). */
export const ACCOUNT_SERIES_SETS: readonly string[] = ['reach,impressions', 'reach'];
/** Conjuntos dos totais do dia da conta (`metric_type=total_value`, METRICAS-175). */
export const ACCOUNT_TOTAL_SETS: readonly string[] = [
  'profile_views,website_clicks',
  'profile_views',
];

/** Snapshot da conta a partir dos campos (METRICAS-013): `media_count` só fica no `raw`. */
export function accountSnapshotFrom(
  payload: Record<string, unknown>,
): Omit<AccountSnapshot, 'raw'> {
  return {
    followers: metricIntOrNull(payload.followers_count),
    follows: metricIntOrNull(payload.follows_count),
    mediaCount: metricIntOrNull(payload.media_count),
  };
}

/**
 * Métricas da mídia (METRICAS-015 a METRICAS-017, METRICAS-207): curtidas e comentários dos
 * campos; alcance, salvos e compartilhamentos dos insights; impressões = `impressions` ou, fora
 * de vídeo (imagem, carrossel, Story), `views`; visualizações de vídeo = `views` ?? `plays` só
 * para Reel e vídeo no feed.
 */
export function mediaInsightsFrom(
  type: PostType,
  fields: Record<string, unknown>,
  items: ReadonlyArray<Record<string, unknown>>,
): Omit<MediaInsights, 'raw'> {
  const views = insightValue(items, 'views');
  const video = VIDEO_TYPES.includes(type);
  return {
    reach: insightValue(items, 'reach'),
    impressions: insightValue(items, 'impressions') ?? (video ? null : views),
    likes: metricIntOrNull(fields.like_count),
    comments: metricIntOrNull(fields.comments_count),
    saves: insightValue(items, 'saved'),
    shares: insightValue(items, 'shares'),
    videoViews: video ? (views ?? insightValue(items, 'plays')) : null,
  };
}

/** `since`/`until` do dia UTC em segundos Unix (00:00:00 e 23:59:59, METRICAS-174). */
export function dayWindow(day: string): { since: number; until: number } {
  const since = Math.floor(startOfUtcDay(day).getTime() / 1000);
  return { since, until: since + 86_399 };
}

// ---------------------------------------------------------------------------
// Implementação

export class InstagramInsights implements SocialInsights {
  constructor(
    private readonly api: InstagramApi,
    private readonly logger: Logger,
  ) {}

  async accountSnapshot(account: InsightsAccount): Promise<AccountSnapshot> {
    const token = this.token(account);
    const payload = await this.api.get(`/${account.externalId}`, token, {
      fields: 'followers_count,follows_count,media_count',
    });
    return { ...accountSnapshotFrom(payload), raw: this.clean(payload, token) };
  }

  async accountDailyInsights(account: InsightsAccount, day: string): Promise<AccountInsights> {
    const token = this.token(account);
    const window = { period: 'day', ...dayWindow(day) };
    const raw: Record<string, unknown> = {};
    const path = `/${account.externalId}/insights`;
    const series = await this.tryMetrics(
      account,
      token,
      path,
      ACCOUNT_SERIES_SETS,
      window,
      raw,
      'serie',
    );
    const totals = await this.tryMetrics(
      account,
      token,
      path,
      ACCOUNT_TOTAL_SETS,
      { ...window, metric_type: 'total_value' },
      raw,
      'totais',
    );
    return {
      reach: insightValue(series, 'reach'),
      impressions: insightValue(series, 'impressions'),
      profileViews: insightValue(totals, 'profile_views'),
      websiteClicks: insightValue(totals, 'website_clicks'),
      raw,
    };
  }

  async confirmInsightsPermission(account: InsightsAccount, day: string): Promise<void> {
    const token = this.token(account);
    const metric = ACCOUNT_SERIES_SETS[ACCOUNT_SERIES_SETS.length - 1] ?? 'reach';
    try {
      await this.api.get(`/${account.externalId}/insights`, token, {
        metric,
        period: 'day',
        ...dayWindow(day),
      });
    } catch (error) {
      if (error instanceof InstagramApiError && error.apiCode === 100) {
        return;
      }
      throw error;
    }
  }

  async mediaInsights(account: InsightsAccount, post: InsightsPost): Promise<MediaInsights> {
    const token = this.token(account);
    const fields = await this.api.get(`/${post.externalPostId}`, token, {
      fields: 'like_count,comments_count,media_type,media_product_type',
    });
    const raw: Record<string, unknown> = { fields: this.clean(fields, token) };
    const items = await this.tryMetrics(
      account,
      token,
      `/${post.externalPostId}/insights`,
      mediaMetricSets(post.type),
      {},
      raw,
      'insights',
    );
    return { ...mediaInsightsFrom(post.type, fields, items), raw };
  }

  /**
   * Tenta cada conjunto até um ser aceito (METRICAS-020, METRICAS-021): código 100 passa ao
   * próximo; outro erro sobe. O corpo aceito vai para `raw[key]`; nenhum aceito → log
   * informativo, `raw[key] = {indisponivel: <mensagem>}` e lista vazia (tudo nulo).
   */
  private async tryMetrics(
    account: InsightsAccount,
    token: string,
    path: string,
    sets: readonly string[],
    query: Record<string, string | number>,
    raw: Record<string, unknown>,
    key: string,
  ): Promise<Array<Record<string, unknown>>> {
    let last: InstagramApiError | null = null;
    for (const metrics of sets) {
      try {
        const payload = await this.api.get(path, token, { metric: metrics, ...query });
        raw[key] = this.clean(payload, token);
        return insightItems(payload);
      } catch (error) {
        if (!(error instanceof InstagramApiError) || error.apiCode !== 100) {
          throw error;
        }
        last = error;
      }
    }
    this.logger.info(
      { conta: account.handle, path, erro: last?.message ?? null },
      'Instagram: nenhuma métrica aceita para a consulta',
    );
    raw[key] = { indisponivel: last?.message ?? null };
    return [];
  }

  private clean(payload: Record<string, unknown>, token: string): Record<string, unknown> {
    return maskPayloadSecrets(payload, [token]) as Record<string, unknown>;
  }

  private token(account: InsightsAccount): string {
    if (account.accessToken === null || account.accessToken === '') {
      throw new InstagramApiError(
        `A conta ${account.handle} não tem token de acesso: reconecte-a.`,
        { apiCode: 190 },
      );
    }
    return account.accessToken;
  }
}
