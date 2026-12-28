import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type FetchMock, fixture, mockFetch } from '../../helpers/http';

describe('mockFetch (interceptação de fetch com fixtures reais)', () => {
  let http: FetchMock;

  beforeEach(() => {
    http = mockFetch();
  });

  afterEach(async () => {
    await http.restore();
  });

  it('responde com a fixture e registra a chamada', async () => {
    http
      .on('GET', 'https://graph.instagram.com/v23.0/me', { query: { fields: 'user_id,username' } })
      .replyFixture('instagram/me.json');

    const response = await fetch(
      'https://graph.instagram.com/v23.0/me?fields=user_id,username&access_token=IGQV-teste',
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(await response.json()).toEqual(fixture('instagram/me.json'));
    expect(http.lastCall()?.searchParams).toMatchObject({ access_token: 'IGQV-teste' });
    http.assertDone();
  });

  it('responde com erro da API e status escolhido', async () => {
    http
      .on('POST', 'https://graph.instagram.com/v23.0/123/media')
      .replyFixture('instagram/error_190.json', { status: 400 });
    const response = await fetch('https://graph.instagram.com/v23.0/123/media', {
      method: 'POST',
      body: new URLSearchParams({ image_url: 'https://app.test/m/x' }),
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: number } };
    expect(body.error.code).toBe(190);
    expect(http.lastCall()?.body).toBe('image_url=https%3A%2F%2Fapp.test%2Fm%2Fx');
  });

  it('casa a query exigida e ignora as demais', async () => {
    http
      .on('GET', 'https://www.googleapis.com/drive/v3/files?fields=files')
      .replyJson({ files: [] }, { times: 2 });
    const first = await fetch('https://www.googleapis.com/drive/v3/files?fields=files&q=x');
    const second = await fetch('https://www.googleapis.com/drive/v3/files?q=y&fields=files');
    expect([first.status, second.status]).toEqual([200, 200]);
    await expect(fetch('https://www.googleapis.com/drive/v3/files?fields=outro')).rejects.toThrow();
  });

  it('acusa resposta registrada e não usada', () => {
    http.on('GET', 'https://graph.instagram.com/v23.0/me').replyFixture('instagram/me.json');
    expect(() => http.assertDone()).toThrow(/pending/i);
  });

  it('simula falha de rede', async () => {
    http.on('GET', 'https://graph.instagram.com/v23.0/me').replyWithError(new Error('ECONNRESET'));
    await expect(fetch('https://graph.instagram.com/v23.0/me')).rejects.toThrow();
  });
});

describe('guarda de rede', () => {
  it('nenhum teste sai para a internet sem interceptação', async () => {
    const error = (await fetch('https://example.com/').catch((failure: unknown) => failure)) as {
      cause?: { code?: string };
    };
    // Recusado pela guarda (MockAgent sem rede), não por falta de rede da máquina.
    expect(error.cause?.code).toBe('UND_MOCK_ERR_MOCK_NOT_MATCHED');
  });
});
