import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  InstagramApiError,
  InstagramClient,
  instagramConfigFromEnv,
} from '@/server/integrations/instagram';
import { type FetchMock, fixture, mockFetch } from '../../helpers/http';
import { captureLogger } from '../../helpers/log-capture';

// tests/Feature/Integrations/InstagramClientTest.php (INSTAGRAM-200 a INSTAGRAM-209,
// INSTAGRAM-238 a INSTAGRAM-244, INSTAGRAM-359, INSTAGRAM-361), com o fetch interceptado
// pelo MockAgent e as fixtures reais.
const GRAPH = 'https://graph.instagram.com';
const APP_SECRET = 'segredo-do-app-123';
const NOW = new Date('2026-09-21T03:00:00Z');

let http: FetchMock;
let log: ReturnType<typeof captureLogger>;

function client(overrides: Parameters<typeof instagramConfigFromEnv>[0] = {}): InstagramClient {
  return new InstagramClient(
    instagramConfigFromEnv({
      appId: 'app-id-1',
      appSecret: APP_SECRET,
      redirectUri: 'http://localhost:3000/api/oauth/instagram/callback',
      logger: log.logger,
      now: () => NOW,
      ...overrides,
    }),
  );
}

beforeEach(() => {
  http = mockFetch();
  log = captureLogger();
});

afterEach(async () => {
  await http.restore();
});

describe('cabeçalhos de uso da API', () => {
  it('registra os dois cabeçalhos quando presentes e não avisa abaixo de 80%', async () => {
    http.on('GET', `${GRAPH}/v23.0/me`).replyFixture('instagram/me.json', {
      headers: {
        'x-app-usage': '{"call_count":28,"total_time":25,"total_cputime":25}',
        'x-business-use-case-usage':
          '{"17841405793187218":[{"type":"instagram","call_count":12,"total_cputime":3,"total_time":4,"estimated_time_to_regain_access":0}]}',
      },
    });
    await client().me('IGAAtokenqualquer0001');
    const usage = log.withMessage('Instagram: uso da API');
    expect(usage.map((line) => line.cabecalho)).toEqual([
      'X-App-Usage',
      'X-Business-Use-Case-Usage',
    ]);
    expect(JSON.stringify(usage)).toContain('"call_count":28');
    expect(log.withMessage('Instagram: uso da API acima de 80%')).toHaveLength(0);
  });

  it('avisa uma vez por cabeçalho, só com os buckets acima de 80 (80 não avisa)', async () => {
    http.on('GET', `${GRAPH}/v23.0/me`).replyFixture('instagram/me.json', {
      headers: {
        'x-app-usage': '{"call_count":80,"total_time":91,"total_cputime":12}',
        'x-business-use-case-usage':
          '{"17841405793187218":[{"type":"instagram","call_count":85,"total_time":7}]}',
      },
    });
    await client().me('IGAAtokenqualquer0001');
    const warnings = log.withMessage('Instagram: uso da API acima de 80%');
    expect(warnings).toHaveLength(2);
    expect(warnings[0]?.buckets).toEqual({ total_time: 91 });
    expect(warnings[1]?.buckets).toEqual({ '17841405793187218.0.call_count': 85 });
  });

  it('cabeçalho que não é JSON vai ao log como {raw} e nunca avisa', async () => {
    http.on('GET', `${GRAPH}/v23.0/me`).replyFixture('instagram/me.json', {
      headers: { 'x-app-usage': 'call_count=99' },
    });
    await client().me('IGAAtokenqualquer0001');
    expect(log.withMessage('Instagram: uso da API')[0]?.uso).toEqual({ raw: 'call_count=99' });
    expect(log.withMessage('Instagram: uso da API acima de 80%')).toHaveLength(0);
  });
});

describe('erros e segredos', () => {
  it('o token nunca aparece inteiro na exceção nem no log (erro 190 que ecoa o token)', async () => {
    const token = 'IGAAtokenSecretoQueVaza12345';
    http.on('GET', `${GRAPH}/v23.0/me`).replyJson(
      {
        error: {
          message: `Invalid OAuth access token - ${token} (app ${APP_SECRET})`,
          type: 'OAuthException',
          code: 190,
          fbtrace_id: 'Atrace',
        },
      },
      { status: 400 },
    );
    const error = await client()
      .me(token)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InstagramApiError);
    const apiError = error as InstagramApiError;
    expect(apiError.isPermanent()).toBe(true);
    expect(apiError.isTokenInvalid()).toBe(true);
    expect(apiError.message).toContain('IGAA…2345');
    expect(apiError.message).not.toContain(token);
    expect(apiError.message).not.toContain(APP_SECRET);
    expect(log.withMessage('Instagram: erro da API')).toHaveLength(1);
    expect(log.text()).not.toContain(token);
    expect(log.text()).not.toContain(APP_SECRET);
  });

  it('falha de rede com a URL (token e client_secret) na causa é mascarada e não leva a causa', async () => {
    const token = 'IGAAcurtoQueNaoPodeVazar999';
    http
      .on('GET', `${GRAPH}/v23.0/access_token`)
      .replyWithError(
        new Error(
          `connect ECONNREFUSED ${GRAPH}/v23.0/access_token?client_secret=${APP_SECRET}&access_token=${token}`,
        ),
      );
    const error = (await client()
      .exchangeForLongLived(token)
      .catch((caught: unknown) => caught)) as InstagramApiError;
    expect(error).toBeInstanceOf(InstagramApiError);
    expect(error.network).toBe(true);
    expect(error.isPermanent()).toBe(false);
    expect(error.cause).toBeUndefined();
    expect(error.message).toContain('FalhaDeConexao');
    expect(error.message).not.toContain(token);
    expect(error.message).not.toContain(APP_SECRET);
    expect(error.actionableMessage()).toBe(
      'Não foi possível falar com o Instagram agora. Verifique a conexão e tente de novo em alguns minutos.',
    );
    expect(log.withMessage('Instagram: falha de rede')).toHaveLength(1);
    expect(log.text()).not.toContain(token);
    expect(log.text()).not.toContain(APP_SECRET);
  });

  it('resposta 200 que não é JSON vira erro de domínio (transitório)', async () => {
    http.on('GET', `${GRAPH}/v23.0/me`).reply('<html>manutenção</html>');
    const error = (await client()
      .me('IGAAtokenqualquer0001')
      .catch((caught: unknown) => caught)) as InstagramApiError;
    expect(error).toBeInstanceOf(InstagramApiError);
    expect(error.message).toBe(
      'Resposta inesperada do Instagram: corpo não é JSON (<html>manutenção</html>)',
    );
    expect(error.isPermanent()).toBe(false);
  });

  it('5xx com HTML é transitório e guarda o status', async () => {
    http.on('GET', `${GRAPH}/v23.0/me`).reply('<html>Bad gateway</html>', { status: 502 });
    const error = (await client()
      .me('IGAAtokenqualquer0001')
      .catch((caught: unknown) => caught)) as InstagramApiError;
    expect(error.httpStatus).toBe(502);
    expect(error.isPermanent()).toBe(false);
    expect(error.message).toBe('Instagram API: HTTP 502 sem corpo de erro reconhecível');
    expect(error.actionableMessage()).toBe(
      'O Instagram está instável no momento. Tente de novo em alguns minutos.',
    );
  });

  it('código 10 (permissão negada, HTTP 403) é permanente e o 4 é transitório (rate limit)', async () => {
    http
      .on('GET', `${GRAPH}/v23.0/me`)
      .replyFixture('instagram/error_10_permission.json', { status: 403 });
    http.on('GET', `${GRAPH}/v23.0/me`).replyFixture('instagram/error_4.json', { status: 400 });
    const denied = (await client()
      .me('IGAAtokenqualquer0001')
      .catch((caught: unknown) => caught)) as InstagramApiError;
    expect(denied.isPermissionDenied()).toBe(true);
    expect(denied.isPermanent()).toBe(true);
    const limited = (await client()
      .me('IGAAtokenqualquer0001')
      .catch((caught: unknown) => caught)) as InstagramApiError;
    expect(limited.isRateLimit()).toBe(true);
    expect(limited.isPermanent()).toBe(false);
  });

  it('chamada que passa do prazo vira falha de rede transitória', async () => {
    http.on('GET', `${GRAPH}/v23.0/me`).replyFixture('instagram/me.json', { delay: 400 });
    const error = (await client({ timeoutMs: 50 })
      .me('IGAAtokenqualquer0001')
      .catch((caught: unknown) => caught)) as InstagramApiError;
    expect(error).toBeInstanceOf(InstagramApiError);
    expect(error.network).toBe(true);
    expect(error.message).toContain('TempoLimiteEsgotado');
  });
});

describe('toda chamada', () => {
  it('leva Accept JSON e User-Agent Recjota/1.0 (+APP_URL), na Graph API com a versão', async () => {
    http
      .on('GET', `${GRAPH}/v23.0/me`, {
        headers: {
          accept: 'application/json',
          'user-agent': 'Recjota/1.0 (+https://painel.agencia.test)',
        },
      })
      .replyFixture('instagram/me.json');
    await client({ appUrl: 'https://painel.agencia.test' }).me('IGAAtokenqualquer0001');
    http.assertDone();
  });

  it('não segue redirecionamento (o token iria para outro host): vira falha de rede transitória', async () => {
    http
      .on('GET', `${GRAPH}/v23.0/me`)
      .replyJson({}, { status: 302, headers: { location: 'https://outro-host.example/roubar' } });
    const error = (await client()
      .me('IGAAtokenRedirecionado01')
      .catch((caught: unknown) => caught)) as InstagramApiError;
    expect(error).toBeInstanceOf(InstagramApiError);
    expect(error.network).toBe(true);
    expect(error.isPermanent()).toBe(false);
    expect(error.message).not.toContain('IGAAtokenRedirecionado01');
    expect(http.calls()).toHaveLength(1);
  });
});

describe('orçamento de tempo', () => {
  it('reparte o prazo e falha como rede quando acaba; o cliente original continua sem orçamento', async () => {
    http.on('GET', `${GRAPH}/v23.0/me`).replyFixture('instagram/me.json', { times: 2 });
    const original = client();
    await expect(original.withTimeBudget(2_000).me('IGAAtokenqualquer0001')).resolves.toMatchObject(
      {
        username: 'recjota.demo',
      },
    );
    const exhausted = (await original
      .withTimeBudget(0)
      .me('IGAAtokenqualquer0001')
      .catch((caught: unknown) => caught)) as InstagramApiError;
    expect(exhausted.network).toBe(true);
    expect(exhausted.isPermanent()).toBe(false);
    expect(exhausted.message).toBe(
      'Falha de rede ao falar com o Instagram (OrcamentoDeTempoEsgotado): O Instagram demorou demais para responder às chamadas anteriores.',
    );
    expect(exhausted.actionableMessage()).toContain('Não foi possível falar com o Instagram');
    expect(log.withMessage('Instagram: orçamento de tempo esgotado antes da chamada')).toHaveLength(
      1,
    );
    await expect(original.me('IGAAtokenqualquer0001')).resolves.toMatchObject({
      igUserId: '17841405793187218',
    });
  });
});

describe('OAuth', () => {
  it('URL de autorização do Instagram com os escopos de negócio, na ordem do http_build_query', () => {
    const url = client().authorizationUrl('estado-40-caracteres');
    expect(url).toBe(
      'https://www.instagram.com/oauth/authorize?client_id=app-id-1&redirect_uri=http%3A%2F%2Flocalhost%3A3000%2Fapi%2Foauth%2Finstagram%2Fcallback&scope=instagram_business_basic%2Cinstagram_business_content_publish%2Cinstagram_business_manage_comments%2Cinstagram_business_manage_insights&response_type=code&state=estado-40-caracteres',
    );
  });

  it('troca do code: POST form com os parâmetros exatos; aceita {"data":[...]}; user_id grande como texto', async () => {
    let body = '';
    http
      .on('POST', 'https://api.instagram.com/oauth/access_token', {
        body: (sent) => {
          body = sent;
          return true;
        },
      })
      .replyFixture('instagram/oauth_access_token.json');
    const tokens = await client().exchangeCode('codigo-do-instagram#_');
    expect(Object.fromEntries(new URLSearchParams(body))).toEqual({
      client_id: 'app-id-1',
      client_secret: APP_SECRET,
      grant_type: 'authorization_code',
      redirect_uri: 'http://localhost:3000/api/oauth/instagram/callback',
      code: 'codigo-do-instagram#_',
    });
    expect(tokens.accessToken).toBe(
      (fixture('instagram/oauth_access_token.json') as { data: Array<{ access_token: string }> })
        .data[0]?.access_token,
    );
    // 9010384112255891 passa de Number.MAX_SAFE_INTEGER: o JSON.parse comum daria ...892.
    expect(tokens.userId).toBe('9010384112255891');
    expect(tokens.permissions).toEqual([
      'instagram_business_basic',
      'instagram_business_content_publish',
      'instagram_business_manage_comments',
    ]);
    expect(tokens.expiresAt.toISOString()).toBe('2026-09-21T04:00:00.000Z');
  });

  it('token longo (ig_exchange_token) usa expires_in; renovação sem expires_in vale 60 dias', async () => {
    http
      .on('GET', `${GRAPH}/v23.0/access_token`, {
        query: {
          grant_type: 'ig_exchange_token',
          client_secret: APP_SECRET,
          access_token: 'curto',
        },
      })
      .replyFixture('instagram/long_lived_token.json');
    const long = await client().exchangeForLongLived('curto');
    expect(long.expiresAt.getTime()).toBe(NOW.getTime() + 5_183_944_000);

    http
      .on('GET', `${GRAPH}/v23.0/refresh_access_token`, {
        query: { grant_type: 'ig_refresh_token', access_token: 'longo' },
      })
      .replyJson({ access_token: 'IGAAnovo', token_type: 'bearer' });
    const refreshed = await client().refreshLongLived('longo');
    expect(refreshed.accessToken).toBe('IGAAnovo');
    expect(refreshed.expiresAt.getTime()).toBe(NOW.getTime() + 60 * 86_400_000);
    http.assertDone();
  });

  it('resposta sem access_token é malformada', async () => {
    http.on('GET', `${GRAPH}/v23.0/refresh_access_token`).replyJson({ token_type: 'bearer' });
    await expect(client().refreshLongLived('longo')).rejects.toThrow(
      'Resposta inesperada do Instagram: campo access_token ausente',
    );
  });

  it('/me com os campos do perfil: user_id é o external_id; sem id é malformado', async () => {
    http
      .on('GET', `${GRAPH}/v23.0/me`, {
        query: { fields: 'id,user_id,username,name,account_type,profile_picture_url' },
      })
      .replyFixture('instagram/me.json');
    const profile = await client().me('IGAAtokenqualquer0001');
    expect(profile).toMatchObject({
      id: '9010384112255891',
      igUserId: '17841405793187218',
      username: 'recjota.demo',
      name: 'Recjota Demo',
      accountType: 'business',
    });
    http.on('GET', `${GRAPH}/v23.0/me`).replyJson({ username: 'x', account_type: 'MEDIA_CREATOR' });
    await expect(client().me('IGAAtokenqualquer0001')).rejects.toThrow(
      'Resposta inesperada do Instagram: /me sem id',
    );
  });

  it('POST genérico é form-urlencoded com access_token no corpo e booleanos como "1"', async () => {
    let body = '';
    http
      .on('POST', `${GRAPH}/v23.0/17841405793187218/media`, {
        body: (sent) => {
          body = sent;
          return true;
        },
      })
      .replyFixture('instagram/media_container.json');
    const result = await client().post('/17841405793187218/media', 'IGAAtoken', {
      image_url: 'https://app/m/x.jpg',
      is_carousel_item: true,
      caption: null,
    });
    expect(result.id).toBe('17889455560051444');
    expect(Object.fromEntries(new URLSearchParams(body))).toEqual({
      image_url: 'https://app/m/x.jpg',
      is_carousel_item: '1',
      access_token: 'IGAAtoken',
    });
    const call = http.lastCall();
    expect(call?.headers).toMatchObject({
      Accept: 'application/json',
      'User-Agent': 'Recjota/1.0 (+http://localhost:3000)',
    });
  });
});
