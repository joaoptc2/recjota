import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { publishLogs } from '@/server/db/schema';
import { InstagramApiError } from '@/server/integrations/instagram';
import { resetEnvCache } from '@/server/lib/env';
import {
  recordPublishFailure,
  recordPublishSuccess,
} from '@/server/modules/publishing/publish-logger';
import { resetDb } from '../../helpers/db';
import { createPost, createSocialAccount } from '../../helpers/factories';

// PublishLogger.php (INSTAGRAM-120 a INSTAGRAM-122): pronto para o motor do passo C2.

const ACCESS = 'IGAAtokenDaContaDoPost000123';
const REFRESH = 'refreshDaContaQueNaoAparece99';
const APP_SECRET = 'segredo-do-app-logger';

beforeEach(async () => {
  await resetDb();
  vi.stubEnv('IG_APP_SECRET', APP_SECRET);
  resetEnvCache();
});

async function setup(publishAttempts = 0) {
  const account = await createSocialAccount({ accessToken: ACCESS, refreshToken: REFRESH });
  const post = await createPost({
    clientId: account.clientId,
    socialAccountId: account.id,
    publishAttempts,
  });
  return { id: post.id, publishAttempts: post.publishAttempts, socialAccountId: account.id };
}

async function logsOf(postId: number) {
  return getDb().select().from(publishLogs).where(eq(publishLogs.postId, postId));
}

describe('PublishLogger', () => {
  it('mascara por chave (qualquer profundidade, sem diferenciar maiúsculas) e por valor; tentativa = contador + 1', async () => {
    const post = await setup(2);
    await recordPublishSuccess(
      getDb(),
      post,
      'container',
      {
        image_url: 'https://app.test/m/abc.jpg',
        Access_Token: ACCESS,
        nested: {
          client_secret: APP_SECRET,
          list: [{ token: 'curto' }],
          note: `url?access_token=${ACCESS}`,
        },
        refresh: `refresh=${encodeURIComponent(REFRESH)}`,
        count: 3,
      },
      { id: '17889455560051444', echo: `segredo ${APP_SECRET}` },
    );
    const [row] = await logsOf(post.id);
    expect(row?.attempt).toBe(3);
    expect(row?.stage).toBe('container');
    expect(row?.succeeded).toBe(true);
    expect(row?.request).toEqual({
      image_url: 'https://app.test/m/abc.jpg',
      Access_Token: 'IGAA…0123',
      nested: {
        client_secret: 'segr…gger',
        list: [{ token: '*****' }],
        note: 'url?access_token=IGAA…0123',
      },
      refresh: 'refresh=refr…ce99',
      count: 3,
    });
    expect(row?.response).toEqual({ id: '17889455560051444', echo: 'segredo segr…gger' });
    const text = JSON.stringify(row);
    expect(text).not.toContain(ACCESS);
    expect(text).not.toContain(REFRESH);
    expect(text).not.toContain(APP_SECRET);
  });

  it('falha da API sem resposta grava {error: {...}} sem nulos (network só quando verdadeiro) e o erro sem segredo', async () => {
    const post = await setup();
    const apiError = InstagramApiError.fromResponse(
      400,
      {
        error: {
          message: `bad token ${ACCESS}`,
          code: 100,
          error_subcode: 2207009,
          fbtrace_id: 'Atrace',
          error_user_msg: 'aspect',
        },
      },
      [ACCESS],
    );
    await recordPublishFailure(getDb(), post, 'container', { access_token: ACCESS }, apiError);
    const network = InstagramApiError.network('FalhaDeConexao', 'ECONNRESET');
    await recordPublishFailure(getDb(), post, 'status', {}, network);
    await recordPublishFailure(getDb(), post, 'publish', {}, `texto com ${ACCESS}`, {
      raw: ACCESS,
    });
    const rows = (await logsOf(post.id)).sort((a, b) => a.id - b.id);
    expect(rows[0]).toMatchObject({
      succeeded: false,
      attempt: 1,
      error: 'Instagram API: bad token IGAA…0123',
      response: {
        error: {
          code: 100,
          error_subcode: 2207009,
          http_status: 400,
          fbtrace_id: 'Atrace',
          error_user_msg: 'aspect',
        },
      },
      request: { access_token: 'IGAA…0123' },
    });
    expect(rows[1]?.response).toEqual({ error: { network: true } });
    expect(rows[2]).toMatchObject({ error: 'texto com IGAA…0123', response: { raw: 'IGAA…0123' } });
  });

  it('texto da Meta com NUL e controles de direção (mensagem, error_user_msg, chaves e valores) é gravado limpo', async () => {
    const post = await setup();
    const apiError = InstagramApiError.fromResponse(400, {
      error: {
        message: 'Bad\u0000param\u202e',
        code: 100,
        type: 'OAuth\u0000Exception',
        fbtrace_id: 'Atr\u0000ace',
        error_user_msg: 'Leg\u0000enda\u2066',
      },
    });
    await recordPublishFailure(getDb(), post, 'container', { caption: 'ok' }, apiError);
    await recordPublishSuccess(
      getDb(),
      post,
      'status',
      {},
      { 'status\u0000_code': 'FINISHED', status: 'Finished\u0000\u202e: ok', list: ['a\u0000b'] },
    );
    const rows = (await logsOf(post.id)).sort((a, b) => a.id - b.id);
    expect(rows[0]).toMatchObject({
      error: 'Instagram API: Badparam',
      response: {
        error: {
          code: 100,
          type: 'OAuthException',
          fbtrace_id: 'Atrace',
          error_user_msg: 'Legenda',
          http_status: 400,
        },
      },
    });
    expect(rows[1]?.response).toEqual({
      status_code: 'FINISHED',
      status: 'Finished: ok',
      list: ['ab'],
    });
  });

  it('post sem conta: só o segredo do app é mascarado por valor', async () => {
    const created = await createPost({});
    await recordPublishFailure(
      getDb(),
      { id: created.id, publishAttempts: 0, socialAccountId: null },
      'container',
      { note: APP_SECRET },
      'O post não tem conta do Instagram vinculada.',
    );
    const [row] = await logsOf(created.id);
    expect(row?.request).toEqual({ note: 'segr…gger' });
  });
});
