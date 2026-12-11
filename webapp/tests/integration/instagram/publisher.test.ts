import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSocialPublisher } from '@/server/integrations/instagram';
import { InstagramApiError } from '@/server/integrations/instagram/errors';
import type { PublisherAccount } from '@/server/integrations/instagram/publisher';
import { resetEnvCache } from '@/server/lib/env';
import { ContainerStatusCode } from '@/shared/enums';
import { ContainerData, isQuotaExhausted, quotaRemaining } from '@/shared/rules/publishing';
import { type FetchMock, mockFetch } from '../../helpers/http';

// tests/Feature/Integrations/InstagramPublisherTest.php (INSTAGRAM-261 a INSTAGRAM-271) e os
// endpoints de publicação (INSTAGRAM-210 a INSTAGRAM-216), com as fixtures reais.

const GRAPH = 'https://graph.instagram.com/v23.0';
const ACCOUNT: PublisherAccount = {
  externalId: '17841400000000001',
  accessToken: 'IGAAtokenDoPublisher000000000001',
  handle: '@loja',
};

let http: FetchMock;

beforeEach(() => {
  vi.stubEnv('IG_APP_SECRET', 'segredo-do-app');
  resetEnvCache();
  http = mockFetch();
});

afterEach(async () => {
  await http.restore();
});

const publisher = () => getSocialPublisher({ now: () => new Date('2026-12-10T12:00:00Z') });
const form = (body: unknown) => Object.fromEntries(new URLSearchParams(String(body ?? '')));

describe('InstagramPublisher', () => {
  it('cria container de imagem com os parâmetros da Graph API (INSTAGRAM-261, INSTAGRAM-210)', async () => {
    http
      .on('POST', `${GRAPH}/${ACCOUNT.externalId}/media`)
      .replyFixture('instagram/media_container.json');
    const id = await publisher().createContainer(
      ACCOUNT,
      ContainerData.image('https://app.test/m/a.jpg', 'Legenda'),
    );
    expect(id).toBe('17889455560051444');
    const body = form(http.calls()[0]?.body);
    expect(body).toEqual({
      image_url: 'https://app.test/m/a.jpg',
      caption: 'Legenda',
      access_token: ACCOUNT.accessToken,
    });
  });

  it('reels, filho e pai de carrossel e story montam o payload certo (INSTAGRAM-262, INSTAGRAM-075 a INSTAGRAM-080)', async () => {
    http
      .on('POST', `${GRAPH}/${ACCOUNT.externalId}/media`)
      .replyFixture('instagram/media_container.json', { times: 4 });
    const api = publisher();
    await api.createContainer(
      ACCOUNT,
      ContainerData.reel('https://app.test/m/v.mp4', {
        caption: 'Reel',
        coverUrl: 'https://app.test/m/c.jpg',
        thumbOffsetMs: 1500,
        shareToFeed: true,
      }),
    );
    await api.createContainer(
      ACCOUNT,
      ContainerData.carouselItem({ imageUrl: 'https://app.test/m/1.jpg' }),
    );
    await api.createContainer(ACCOUNT, ContainerData.carousel(['111', '222'], 'Carrossel'));
    await api.createContainer(
      ACCOUNT,
      ContainerData.story({ videoUrl: 'https://app.test/m/s.mp4' }),
    );
    const [reel, child, parent, story] = http.calls().map((call) => form(call.body));
    expect(reel).toEqual({
      media_type: 'REELS',
      video_url: 'https://app.test/m/v.mp4',
      caption: 'Reel',
      cover_url: 'https://app.test/m/c.jpg',
      thumb_offset: '1500',
      share_to_feed: '1',
      access_token: ACCOUNT.accessToken,
    });
    expect(child).toEqual({
      image_url: 'https://app.test/m/1.jpg',
      is_carousel_item: '1',
      access_token: ACCOUNT.accessToken,
    });
    expect(parent).toEqual({
      media_type: 'CAROUSEL',
      children: '111,222',
      caption: 'Carrossel',
      access_token: ACCOUNT.accessToken,
    });
    expect(story).toEqual({
      media_type: 'STORIES',
      video_url: 'https://app.test/m/s.mp4',
      access_token: ACCOUNT.accessToken,
    });
  });

  it('consulta o status do container com fields=status_code,status (INSTAGRAM-263, INSTAGRAM-211)', async () => {
    for (const name of ['in_progress', 'finished', 'error']) {
      http
        .on('GET', `${GRAPH}/17889455560051444`, { query: { fields: 'status_code,status' } })
        .replyFixture(`instagram/container_status_${name}.json`);
    }
    const api = publisher();
    const inProgress = await api.containerStatus(ACCOUNT, '17889455560051444');
    expect(inProgress.code).toBe(ContainerStatusCode.InProgress);
    expect(ContainerStatusCode.isReady(inProgress.code)).toBe(false);
    const finished = await api.containerStatus(ACCOUNT, '17889455560051444');
    expect(ContainerStatusCode.isReady(finished.code)).toBe(true);
    const error = await api.containerStatus(ACCOUNT, '17889455560051444');
    expect(ContainerStatusCode.isFailed(error.code)).toBe(true);
    expect(error.message).toContain('too long');
    expect(new URL(http.calls()[0]?.fullUrl ?? '').searchParams.get('access_token')).toBe(
      ACCOUNT.accessToken,
    );
    // status_code desconhecido: resposta malformada, transitória (INSTAGRAM-219).
    http
      .on('GET', `${GRAPH}/17889455560051444`, { query: { fields: 'status_code,status' } })
      .replyJson({ status_code: 'QUALQUER' });
    const unknown = await api
      .containerStatus(ACCOUNT, '17889455560051444')
      .catch((e: unknown) => e);
    expect(unknown).toBeInstanceOf(InstagramApiError);
    expect((unknown as InstagramApiError).isPermanent()).toBe(false);
  });

  it('publica com creation_id, obtém o permalink, permalink ausente vira null e comenta (INSTAGRAM-264, INSTAGRAM-265, INSTAGRAM-266, INSTAGRAM-212 a INSTAGRAM-214)', async () => {
    http
      .on('POST', `${GRAPH}/${ACCOUNT.externalId}/media_publish`)
      .replyFixture('instagram/media_publish.json');
    http
      .on('GET', `${GRAPH}/17895695668004550`, { query: { fields: 'permalink' } })
      .replyFixture('instagram/permalink.json');
    http
      .on('GET', `${GRAPH}/17895695668004550`, { query: { fields: 'permalink' } })
      .replyJson({ id: '17895695668004550' });
    http.on('POST', `${GRAPH}/17895695668004550/comments`).replyFixture('instagram/comment.json');
    const api = publisher();
    const mediaId = await api.publish(ACCOUNT, '17889455560051444');
    expect(mediaId).toBe('17895695668004550');
    expect(form(http.calls()[0]?.body).creation_id).toBe('17889455560051444');
    expect(await api.permalink(ACCOUNT, mediaId)).toBe('https://www.instagram.com/p/CxYz123AbCd/');
    expect(await api.permalink(ACCOUNT, mediaId)).toBeNull();
    expect(await api.createComment(ACCOUNT, mediaId, '#cafe')).toBe('17870913679156914');
    expect(form(http.calls()[3]?.body).message).toBe('#cafe');
    http.assertDone();
  });

  it('consulta a cota de publicação com fields=quota_usage,config (INSTAGRAM-267, INSTAGRAM-215, INSTAGRAM-019)', async () => {
    http
      .on('GET', `${GRAPH}/${ACCOUNT.externalId}/content_publishing_limit`, {
        query: { fields: 'quota_usage,config' },
      })
      .replyFixture('instagram/content_publishing_limit.json');
    const limit = await publisher().publishingLimit(ACCOUNT);
    expect(limit).toEqual({ quotaUsage: 3, quotaTotal: 50, quotaDurationSeconds: 86_400 });
    expect(quotaRemaining(limit)).toBe(47);
    expect(isQuotaExhausted(limit)).toBe(false);
  });

  it('mídia rejeitada (100) é permanente com mensagem acionável; permissão negada (10) permanente; rate limit (4) transitório (INSTAGRAM-268, INSTAGRAM-269)', async () => {
    http
      .on('POST', `${GRAPH}/${ACCOUNT.externalId}/media`)
      .replyFixture('instagram/error_100_media.json', { status: 400 });
    http
      .on('POST', `${GRAPH}/${ACCOUNT.externalId}/media`)
      .replyFixture('instagram/error_10_permission.json', { status: 403 });
    http
      .on('POST', `${GRAPH}/${ACCOUNT.externalId}/media`)
      .replyFixture('instagram/error_4.json', { status: 400 });
    const api = publisher();
    const data = ContainerData.image('https://app.test/m/a.jpg');
    const rejected = (await api
      .createContainer(ACCOUNT, data)
      .catch((e: unknown) => e)) as InstagramApiError;
    expect(rejected.apiCode).toBe(100);
    expect(rejected.apiSubcode).toBe(2207009);
    expect(rejected.traceId).toBe('AbT7nQkH2xLp1VdW9sMoEr3');
    expect(rejected.userMessage).toContain('aspect ratio');
    expect(rejected.isPermanent()).toBe(true);
    expect(rejected.actionableMessage()).toContain('Revise a mídia');
    const denied = (await api
      .createContainer(ACCOUNT, data)
      .catch((e: unknown) => e)) as InstagramApiError;
    expect(denied.isPermanent()).toBe(true);
    expect(denied.isPermissionDenied()).toBe(true);
    const limited = (await api
      .createContainer(ACCOUNT, data)
      .catch((e: unknown) => e)) as InstagramApiError;
    expect(limited.isPermanent()).toBe(false);
    expect(limited.isRateLimit()).toBe(true);
  });

  it('5xx com HTML e falha de rede são transitórios (INSTAGRAM-270)', async () => {
    http
      .on('POST', `${GRAPH}/${ACCOUNT.externalId}/media_publish`)
      .reply('<html>Bad Gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } });
    http
      .on('POST', `${GRAPH}/${ACCOUNT.externalId}/media_publish`)
      .replyWithError(new Error('ECONNREFUSED'));
    const api = publisher();
    const bad = (await api.publish(ACCOUNT, '1').catch((e: unknown) => e)) as InstagramApiError;
    expect(bad.isPermanent()).toBe(false);
    expect(bad.httpStatus).toBe(502);
    const network = (await api.publish(ACCOUNT, '1').catch((e: unknown) => e)) as InstagramApiError;
    expect(network.isPermanent()).toBe(false);
    expect(network.network).toBe(true);
    expect(network.message).not.toContain(ACCOUNT.accessToken ?? '?');
  });

  it('conta sem token falha antes de chamar a API, com o erro de token inválido (INSTAGRAM-271, INSTAGRAM-146, INSTAGRAM-216)', async () => {
    const error = (await publisher()
      .publishingLimit({ ...ACCOUNT, accessToken: null })
      .catch((e: unknown) => e)) as InstagramApiError;
    expect(error).toBeInstanceOf(InstagramApiError);
    expect(error.isTokenInvalid()).toBe(true);
    expect(error.message).toBe('A conta @loja não tem token de acesso: reconecte-a.');
    expect(http.calls()).toHaveLength(0);
  });

  it('id fora do formato da Meta (caminho, NUL) é resposta malformada, nunca vira caminho da próxima chamada (INSTAGRAM-219, INSTAGRAM-359)', async () => {
    http.on('POST', `${GRAPH}/${ACCOUNT.externalId}/media`).replyJson({ id: '../me' });
    http
      .on('POST', `${GRAPH}/${ACCOUNT.externalId}/media_publish`)
      .replyJson({ id: 17895695668004550 });
    const api = publisher();
    const bad = (await api
      .createContainer(ACCOUNT, ContainerData.image('https://app.test/m/a.jpg'))
      .catch((e: unknown) => e)) as InstagramApiError;
    expect(bad).toBeInstanceOf(InstagramApiError);
    expect(bad.isPermanent()).toBe(false);
    // Inteiro acima de 2^53 chega como texto exato.
    expect(await api.publish(ACCOUNT, '1')).toBe('17895695668004550');
  });
});
