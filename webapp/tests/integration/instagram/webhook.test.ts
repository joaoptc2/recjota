import { createHmac } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/webhooks/instagram/route';
import { getDb } from '@/server/db/client';
import { activityLog } from '@/server/db/schema';
import { getQueue, QueueName } from '@/server/jobs/queues';
import { resetEnvCache } from '@/server/lib/env';
import { processInstagramWebhook } from '@/server/modules/instagram/webhook';
import { processors } from '@/worker/processors';
import { resetDb } from '../../helpers/db';
import { createClient, createSocialAccount } from '../../helpers/factories';
import { fixtureText } from '../../helpers/http';
import { captureLogger } from '../../helpers/log-capture';

// tests/Feature/Webhooks/InstagramWebhookTest.php (INSTAGRAM-126 a INSTAGRAM-130,
// INSTAGRAM-156, INSTAGRAM-236, INSTAGRAM-335 a INSTAGRAM-342, INSTAGRAM-357, INSTAGRAM-370).

const SECRET = 'segredo-do-app-webhook';
const URL_BASE = 'http://localhost:3000/api/webhooks/instagram';

beforeEach(async () => {
  await resetDb();
  vi.stubEnv('IG_APP_SECRET', SECRET);
  vi.stubEnv('IG_WEBHOOK_VERIFY_TOKEN', 'token-de-verificacao');
  resetEnvCache();
  await getQueue(QueueName.Default).obliterate({ force: true });
});

function sign(body: string, secret = SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

function post(body: string, signature: string | null, ip = '198.51.100.7') {
  const headers = new Headers({ 'content-type': 'application/json', 'x-forwarded-for': ip });
  if (signature !== null) headers.set('x-hub-signature-256', signature);
  return POST(new Request(URL_BASE, { method: 'POST', body, headers }));
}

async function waitingJobs() {
  return getQueue(QueueName.Default).getJobs(['waiting', 'delayed', 'prioritized']);
}

describe('GET (verificação)', () => {
  it('responde o challenge em texto puro com o token certo (parâmetros com ponto)', async () => {
    const response = await GET(
      new Request(
        `${URL_BASE}?hub.mode=subscribe&hub.verify_token=token-de-verificacao&hub.challenge=1158201444`,
      ),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/plain; charset=UTF-8');
    expect(await response.text()).toBe('1158201444');
    const empty = await GET(
      new Request(`${URL_BASE}?hub.mode=subscribe&hub.verify_token=token-de-verificacao`),
    );
    expect(await empty.text()).toBe('');
  });

  it('token errado, modo errado ou token não configurado: 403 "Token de verificação inválido."', async () => {
    const wrong = await GET(
      new Request(`${URL_BASE}?hub.mode=subscribe&hub.verify_token=outro&hub.challenge=1`),
    );
    expect(wrong.status).toBe(403);
    expect(await wrong.text()).toBe('Token de verificação inválido.');
    const mode = await GET(
      new Request(`${URL_BASE}?hub.mode=unsubscribe&hub.verify_token=token-de-verificacao`),
    );
    expect(mode.status).toBe(403);
    vi.stubEnv('IG_WEBHOOK_VERIFY_TOKEN', '');
    resetEnvCache();
    const unset = await GET(
      new Request(`${URL_BASE}?hub.mode=subscribe&hub.verify_token=&hub.challenge=1`),
    );
    expect(unset.status).toBe(403);
  });
});

describe('POST (eventos)', () => {
  it('assinado: enfileira o job e responde na hora 200 "EVENT_RECEIVED" em texto puro', async () => {
    const body = fixtureText('instagram/webhook_comments.json');
    const response = await post(body, sign(body));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/plain; charset=UTF-8');
    expect(await response.text()).toBe('EVENT_RECEIVED');
    const jobs = await waitingJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.name).toBe('process-instagram-webhook');
    const payload = jobs[0]?.data.payload as {
      object: string;
      entry: Array<{ changes: Array<{ field: string }> }>;
    };
    expect(payload.object).toBe('instagram');
    expect(payload.entry[0]?.changes[0]?.field).toBe('comments');
    expect(jobs[0]?.opts.removeOnComplete).toBe(true);
    // Uma tentativa na fila, como todo job (INSTAGRAM-119).
    expect(jobs[0]?.opts.attempts).toBe(1);
  });

  it('assinatura inválida, ausente ou corpo alterado depois de assinado: 403 sem enfileirar', async () => {
    const body = fixtureText('instagram/webhook_comments.json');
    for (const response of [
      await post(body, sign(body, 'outro-segredo')),
      await post(body, null),
      await post(body, sign(body).replace('sha256=', 'sha1=')),
      await post(body.replace('Adorei', 'Odiei'), sign(body)),
    ]) {
      expect(response.status).toBe(403);
      expect(await response.text()).toBe('Assinatura inválida.');
    }
    expect(await waitingJobs()).toHaveLength(0);
  });

  it('sem IG_APP_SECRET nenhuma assinatura vale', async () => {
    vi.stubEnv('IG_APP_SECRET', '');
    resetEnvCache();
    const body = '{"entry":[]}';
    expect((await post(body, sign(body, ''))).status).toBe(403);
  });

  it('corpo assinado que não é objeto JSON: 400 "Corpo inválido."', async () => {
    for (const body of ['nao-e-json', '"texto"', 'null', '42']) {
      const response = await post(body, sign(body));
      expect(response.status).toBe(400);
      expect(await response.text()).toBe('Corpo inválido.');
    }
    expect(await waitingJobs()).toHaveLength(0);
  });

  it('lista JSON assinada também é recusada com 400 (o Laravel aceitava; a Meta só manda objeto)', async () => {
    // No PHP, `json_decode(..., true)` + `is_array` aceitava `[1,2]`: divergência registrada
    // (ARQUITETURA §24, "Webhook"). A Meta entrega sempre `{"object": …, "entry": […]}`.
    for (const body of ['[1,2]', '[]', '[{"entry":[]}]']) {
      const response = await post(body, sign(body));
      expect(response.status).toBe(400);
      expect(await response.text()).toBe('Corpo inválido.');
    }
    expect(await waitingJobs()).toHaveLength(0);
  });

  it('recusas repetidas do mesmo IP passam a 429 sem barrar a entrega assinada', async () => {
    const body = '{"entry":[]}';
    const ip = '198.51.100.99';
    for (let attempt = 0; attempt < 30; attempt += 1) {
      expect((await post(body, 'sha256=errada', ip)).status).toBe(403);
    }
    expect((await post(body, 'sha256=errada', ip)).status).toBe(429);
    expect((await post(body, sign(body), ip)).status).toBe(200);
  });
});

describe('processamento no worker', () => {
  it('registra o evento no log e na auditoria ligado à conta (CLIENTES-263)', async () => {
    const client = await createClient();
    const account = await createSocialAccount({
      clientId: client.id,
      externalId: '17841405822304914',
    });
    const log = captureLogger();
    const payload = JSON.parse(fixtureText('instagram/webhook_comments.json'));
    expect(await processInstagramWebhook(payload, log.logger)).toBe(1);
    const [line] = log.withMessage('Webhook do Instagram recebido');
    expect(line).toMatchObject({
      campo: 'comments',
      external_id: '17841405822304914',
      social_account_id: account.id,
    });
    const [audit] = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.logName, 'webhook'));
    expect(audit).toMatchObject({
      event: 'instagram.comments',
      subjectType: 'social_account',
      subjectId: account.id,
      causerId: null,
      description: 'Evento comments do Instagram recebido',
    });
    const properties = audit?.properties as { valor?: { text?: string } } | undefined;
    expect(properties?.valor?.text).toBe('Adorei o post!');
  });

  it('conta desconhecida: registra sem alvo; sem changes vira "desconhecido"; sem entry não registra nada', async () => {
    const log = captureLogger();
    expect(
      await processInstagramWebhook(
        {
          entry: [
            { id: '999', changes: [{ field: 'mentions', value: { x: 1 } }] },
            { id: '', time: 1 },
          ],
        },
        log.logger,
      ),
    ).toBe(2);
    const rows = await getDb().select().from(activityLog).where(eq(activityLog.logName, 'webhook'));
    expect(rows.map((row) => [row.event, row.subjectId])).toEqual([
      ['instagram.mentions', null],
      ['instagram.desconhecido', null],
    ]);
    expect(await processInstagramWebhook({ object: 'instagram' }, log.logger)).toBe(0);
  });

  it('conta desconectada (soft delete) não é alvo', async () => {
    const client = await createClient();
    await createSocialAccount({ clientId: client.id, externalId: '555', deletedAt: new Date() });
    await processInstagramWebhook({
      entry: [{ id: '555', changes: [{ field: 'comments', value: {} }] }],
    });
    const [row] = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.logName, 'webhook'));
    expect(row?.subjectId).toBeNull();
  });

  it('texto de terceiros com NUL e controles de direção é registrado limpo (o job não cai no Postgres)', async () => {
    // O Postgres recusa o NUL em `text` e o `\u0000` em `jsonb` (22021/22P05): sem a limpeza,
    // o job falhava e o evento se perdia. Assinatura confere o corpo bruto; a limpeza vem depois.
    const client = await createClient();
    const account = await createSocialAccount({
      clientId: client.id,
      externalId: '17841400000000001',
    });
    const body = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: '17841400000000001\u0000',
          changes: [
            {
              field: 'comments\u0000',
              value: { text: 'Ado\u0000rei‮ o post!\nLinha 2', 'from\u0000': { username: 'fã‏' } },
            },
          ],
        },
      ],
    });
    expect((await post(body, sign(body))).status).toBe(200);
    const [job] = await waitingJobs();
    const log = captureLogger();
    expect(await processInstagramWebhook(job?.data.payload, log.logger)).toBe(1);
    const [audit] = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.logName, 'webhook'));
    expect(audit).toMatchObject({
      event: 'instagram.comments',
      description: 'Evento comments do Instagram recebido',
      subjectId: account.id,
      properties: {
        external_id: '17841400000000001',
        valor: { text: 'Adorei o post!\nLinha 2', from: { username: 'fã' } },
      },
    });
    expect(log.withMessage('Webhook do Instagram recebido')[0]).toMatchObject({
      campo: 'comments',
      social_account_id: account.id,
    });
  });

  it('a mesma entrega duas vezes vira duas linhas, como no Laravel (o evento só é registrado: nada a travar)', async () => {
    const body = fixtureText('instagram/webhook_comments.json');
    expect((await post(body, sign(body))).status).toBe(200);
    expect((await post(body, sign(body))).status).toBe(200);
    const jobs = await waitingJobs();
    expect(jobs).toHaveLength(2);
    await Promise.all(jobs.map((job) => processInstagramWebhook(job.data.payload)));
    const rows = await getDb().select().from(activityLog).where(eq(activityLog.logName, 'webhook'));
    expect(rows.map((row) => row.event)).toEqual(['instagram.comments', 'instagram.comments']);
  });

  it('o processador do job está registrado no worker', () => {
    expect(processors['process-instagram-webhook']).toBeTypeOf('function');
  });
});
