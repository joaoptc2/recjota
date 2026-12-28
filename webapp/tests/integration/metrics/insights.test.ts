import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getSocialInsights, InstagramApiError } from '@/server/integrations/instagram';
import type { InsightsAccount } from '@/server/integrations/instagram/insights';
import { PostType } from '@/shared/enums';
import { type FetchMock, mockFetch } from '../../helpers/http';
import { captureLogger } from '../../helpers/log-capture';

// tests/Feature/Reports/MetricsCollectionTest.php (os três testes do InstagramInsights) com o
// fetch interceptado pelas fixtures reais (METRICAS-012 a METRICAS-022, METRICAS-172 a
// METRICAS-178, METRICAS-234 a METRICAS-236, INSTAGRAM-217).

const IG_USER_ID = '17841405793187218';
const MEDIA_ID = '17895695668004550';
const GRAPH = 'https://graph.instagram.com/v23.0';
const TOKEN = 'IGAAtokenDaContaParaMetricas000000000000000';

let http: FetchMock;
let log: ReturnType<typeof captureLogger>;

beforeEach(() => {
  http = mockFetch();
  log = captureLogger();
});

afterEach(async () => {
  await http.restore();
});

const account: InsightsAccount = { externalId: IG_USER_ID, accessToken: TOKEN, handle: '@padaria' };

function insights() {
  return getSocialInsights({ logger: log.logger });
}

describe('insights da conta', () => {
  it('usam série e total_value, com period=day e a janela do dia UTC, e toleram a métrica recusada (código 100 → conjunto menor; impressões indisponíveis, não zero)', async () => {
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}`, {
        query: { fields: 'followers_count,follows_count,media_count', access_token: TOKEN },
      })
      .replyFixture('instagram/account_fields.json');
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}/insights`, {
        query: { metric: 'reach,impressions', period: 'day' },
      })
      .replyFixture('instagram/error_100_metric.json', { status: 400 });
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}/insights`, {
        query: { metric: 'reach', period: 'day', since: '1789948800', until: '1790035199' },
      })
      .replyFixture('instagram/account_insights_series.json');
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}/insights`, {
        query: {
          metric: 'profile_views,website_clicks',
          period: 'day',
          metric_type: 'total_value',
        },
      })
      .replyFixture('instagram/account_insights_total_value.json');

    const snapshot = await insights().accountSnapshot(account);
    const day = await insights().accountDailyInsights(account, '2026-09-21');

    expect(snapshot).toMatchObject({ followers: 4321, follows: 210, mediaCount: 187 });
    expect(day).toMatchObject({
      reach: 1530,
      impressions: null,
      profileViews: 87,
      websiteClicks: 12,
    });
    expect(Object.keys(day.raw).sort()).toEqual(['serie', 'totais']);
    http.assertDone();
  });

  it('nenhum conjunto aceito: log informativo, raw com "indisponivel" e tudo nulo (METRICAS-021)', async () => {
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}/insights`)
      .replyFixture('instagram/error_100_metric.json', { status: 400, times: 4 });
    const day = await insights().accountDailyInsights(account, '2026-09-21');
    expect(day).toMatchObject({
      reach: null,
      impressions: null,
      profileViews: null,
      websiteClicks: null,
    });
    expect(day.raw.serie).toEqual({ indisponivel: expect.stringContaining('(#100)') });
    const info = log.withMessage('Instagram: nenhuma métrica aceita para a consulta');
    expect(info).toHaveLength(2);
    expect(info[0]).toMatchObject({ conta: '@padaria', path: `/${IG_USER_ID}/insights` });
    http.assertDone();
  });

  it('outro erro da API sobe para o job decidir (190, rate limit); sem token falha antes do HTTP com o 190', async () => {
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}`)
      .replyFixture('instagram/error_190.json', { status: 400 });
    await expect(insights().accountSnapshot(account)).rejects.toMatchObject({ apiCode: 190 });
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}/insights`)
      .replyFixture('instagram/error_4.json', { status: 400 });
    await expect(insights().accountDailyInsights(account, '2026-09-21')).rejects.toMatchObject({
      apiCode: 4,
    });
    const noToken = insights().accountSnapshot({ ...account, accessToken: null });
    await expect(noToken).rejects.toBeInstanceOf(InstagramApiError);
    await expect(noToken).rejects.toMatchObject({
      apiCode: 190,
      message: 'A conta @padaria não tem token de acesso: reconecte-a.',
    });
    expect(http.calls()).toHaveLength(2);
  });

  it('o raw guardado não leva o token (URLs de paginação) nem NUL do texto de terceiros', async () => {
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}/insights`, { query: { metric: 'reach,impressions' } })
      .replyJson({
        data: [
          {
            name: 'reach',
            values: [{ value: 10 }],
            title: 'Alcance\u0000 da conta',
          },
        ],
        paging: {
          previous: `${GRAPH}/${IG_USER_ID}/insights?access_token=${TOKEN}&since=1`,
          next: `${GRAPH}/${IG_USER_ID}/insights?access_token=${encodeURIComponent(TOKEN)}&until=2`,
        },
      });
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}/insights`, {
        query: { metric: 'profile_views,website_clicks' },
      })
      .replyFixture('instagram/account_insights_total_value.json');
    const day = await insights().accountDailyInsights(account, '2026-09-21');
    expect(day.reach).toBe(10);
    const raw = JSON.stringify(day.raw);
    expect(raw).not.toContain(TOKEN);
    expect(raw).not.toContain('\\u0000');
    expect(raw).toContain('IGAA…0000');
    expect(log.text()).not.toContain(TOKEN);
  });
});

describe('insights da mídia', () => {
  it('mapeiam views conforme o tipo e calculam com os campos: imagem (views → impressões) e Reel (views → vídeo)', async () => {
    http
      .on('GET', `${GRAPH}/${MEDIA_ID}`, {
        query: { fields: 'like_count,comments_count,media_type,media_product_type' },
      })
      .replyFixture('instagram/media_fields.json', { times: 2 });
    http
      .on('GET', `${GRAPH}/${MEDIA_ID}/insights`, {
        query: { metric: 'reach,saved,shares,views,impressions' },
      })
      .replyFixture('instagram/error_100_metric.json', { status: 400 });
    http
      .on('GET', `${GRAPH}/${MEDIA_ID}/insights`, { query: { metric: 'reach,saved,shares,views' } })
      .replyFixture('instagram/media_insights_feed.json');
    http
      .on('GET', `${GRAPH}/${MEDIA_ID}/insights`, {
        query: { metric: 'reach,saved,shares,views,plays' },
      })
      .replyFixture('instagram/media_insights_reels.json');

    const feed = await insights().mediaInsights(account, {
      externalPostId: MEDIA_ID,
      type: PostType.FeedImage,
    });
    expect(feed).toMatchObject({
      reach: 3200,
      likes: 240,
      comments: 18,
      saves: 45,
      shares: 9,
      impressions: 4100,
      videoViews: null,
    });
    const reel = await insights().mediaInsights(account, {
      externalPostId: MEDIA_ID,
      type: PostType.Reel,
    });
    expect(reel).toMatchObject({ reach: 9800, videoViews: 15400, impressions: null });
    // Sem `period` nos insights da mídia.
    expect(
      http
        .calls()
        .filter((call) => call.path.includes('/insights'))
        .every((call) => !call.fullUrl.includes('period=')),
    ).toBe(true);
    http.assertDone();
  });

  it('sem alcance (todos os conjuntos recusados), o engajamento é indisponível e o raw diz "indisponivel"; curtidas seguem dos campos', async () => {
    http.on('GET', `${GRAPH}/${MEDIA_ID}`).replyFixture('instagram/media_fields.json');
    http
      .on('GET', `${GRAPH}/${MEDIA_ID}/insights`)
      .replyFixture('instagram/error_100_metric.json', { status: 400, times: 3 });
    const media = await insights().mediaInsights(account, {
      externalPostId: MEDIA_ID,
      type: PostType.Carousel,
    });
    expect(media).toMatchObject({ reach: null, likes: 240, saves: null, shares: null });
    expect(media.raw.insights).toHaveProperty('indisponivel');
    expect(media.raw.fields).toMatchObject({ like_count: 240 });
    http.assertDone();
  });

  it('erro nos campos da mídia (mídia apagada: 100) interrompe sem fallback (METRICAS-256)', async () => {
    http
      .on('GET', `${GRAPH}/${MEDIA_ID}`)
      .replyFixture('instagram/error_100_media.json', { status: 400 });
    await expect(
      insights().mediaInsights(account, { externalPostId: MEDIA_ID, type: PostType.FeedImage }),
    ).rejects.toMatchObject({ apiCode: 100 });
    expect(http.calls()).toHaveLength(1);
  });
});
