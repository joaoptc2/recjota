import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getQueue, JobName, QueueName } from '@/server/jobs/queues';
import { getEnv, resetEnvCache, SMTP_TIMEOUT_LIMITS } from '@/server/lib/env';
import { sendMail } from '@/server/mail/send';
import {
  closeMailTransport,
  getMailTransport,
  SMTP_TIMEOUTS,
  SmtpDeadlineError,
  SmtpDeliveryError,
  smtpSendDeadlineMs,
  smtpTransportOptions,
} from '@/server/mail/transport';
import { DEFAULT_SHUTDOWN_TIMINGS, startWorker, type WorkerHandle } from '@/worker/main';
import { resetDb, resetRedis } from '../../helpers/db';
import { captureLogger } from '../../helpers/log-capture';

/**
 * Prazos do SMTP (B-15 e VS-01; ARQUITETURA §6 e §8.1): sem eles, um servidor que aceita a
 * conexão e fica mudo prendia o job `send-mail` por até 10 min (o padrão do nodemailer),
 * ocupando uma das 5 vagas da fila `mail` — a mesma dos avisos no aparelho. Os servidores
 * falsos daqui aceitam a conexão e ficam calados (antes da saudação, ou depois do DATA), ou
 * respondem cada passo devagar, sem nunca ficar calados até o prazo de silêncio (VS-01); o
 * `.env` encurta os prazos para o teste ser rápido, pelo mesmo caminho que a produção usa.
 */

const MESSAGE = {
  to: ['marcos@acme.test'],
  subject: 'Aprovação pendente',
  html: '<p>Olá</p>',
  text: 'Olá',
  template: 'approval-requested',
};

interface FakeSmtp {
  port: number;
  /** Quantas mensagens chegaram inteiras (o "." final do DATA). */
  dataSeen(): number;
  /** Quando (performance.now()) a última conexão do cliente terminou; `null` se ainda aberta. */
  lastClosedAt(): number | null;
  close(): Promise<void>;
}

/**
 * SMTP falso:
 * - `mute-greeting`: aceita a conexão e nunca manda a saudação;
 * - `mute-after-data`: conversa até o fim do DATA e então fica mudo (o servidor recebeu a
 *   mensagem, mas não responde o 250);
 * - `slow`: responde cada passo (saudação, EHLO, MAIL, RCPT, DATA, fim da mensagem) depois de
 *   `delayMs`, sem nunca ficar calado por mais tempo que isso;
 * - `reject-rcpt`: recusa todo destinatário com 550, repetindo o endereço na resposta (como os
 *   servidores reais fazem; revisão F4-15, F415-02).
 */
async function fakeSmtp(
  mode: 'mute-greeting' | 'mute-after-data' | 'slow' | 'reject-rcpt',
  delayMs = 0,
): Promise<FakeSmtp> {
  const sockets = new Set<Socket>();
  let seen = 0;
  let closedAt: number | null = null;
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    closedAt = null;
    socket.on('close', () => {
      sockets.delete(socket);
      closedAt = performance.now();
    });
    socket.on('error', () => undefined);
    if (mode === 'mute-greeting') {
      return;
    }
    const reply = (text: string) => {
      if (mode !== 'slow') {
        socket.write(text);
        return;
      }
      setTimeout(() => {
        if (!socket.destroyed && socket.writable) {
          socket.write(text);
        }
      }, delayMs);
    };
    let inData = false;
    let buffer = '';
    reply('220 smtp.falso.test ESMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (inData) {
        if (buffer.includes('\r\n.\r\n')) {
          inData = false;
          seen += 1;
          buffer = '';
          if (mode === 'slow') {
            reply('250 OK\r\n');
          }
          // mute-after-data: sem o "250 OK".
        }
        return;
      }
      let index = buffer.indexOf('\r\n');
      while (index !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const command = line.slice(0, 4).toUpperCase();
        if (command === 'EHLO' || command === 'HELO') {
          reply('250-smtp.falso.test\r\n250 8BITMIME\r\n');
        } else if (command === 'RCPT' && mode === 'reject-rcpt') {
          const address = /<([^>]*)>/.exec(line)?.[1] ?? '';
          reply(`550 5.1.1 <${address}>: Recipient address rejected: User unknown\r\n`);
        } else if (command === 'MAIL' || command === 'RCPT') {
          reply('250 OK\r\n');
        } else if (command === 'DATA') {
          inData = true;
          reply('354 Pode mandar\r\n');
          break;
        } else if (command === 'QUIT') {
          socket.end('221 Tchau\r\n');
        }
        index = buffer.indexOf('\r\n');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('servidor sem porta');
  }
  return {
    port: address.port,
    dataSeen: () => seen,
    lastClosedAt: () => closedAt,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) {
          socket.destroy();
        }
        server.close(() => resolve());
      }),
  };
}

function useSmtp(
  port: number,
  timeouts: { connection: number; socket: number; deadline?: number },
): void {
  vi.stubEnv('MAIL_DRIVER', 'smtp');
  vi.stubEnv('SMTP_HOST', '127.0.0.1');
  vi.stubEnv('SMTP_PORT', String(port));
  vi.stubEnv('SMTP_SECURE', 'false');
  vi.stubEnv('SMTP_USER', '');
  vi.stubEnv('SMTP_CONNECTION_TIMEOUT_MS', String(timeouts.connection));
  vi.stubEnv('SMTP_SOCKET_TIMEOUT_MS', String(timeouts.socket));
  vi.stubEnv(
    'SMTP_SEND_DEADLINE_MS',
    timeouts.deadline === undefined ? '' : String(timeouts.deadline),
  );
  resetEnvCache();
}

/** O envio termina (com erro) antes de `limitMs`? Sem prazo, ele ficaria pendente. */
async function sendWithin(limitMs: number): Promise<{ outcome: unknown; elapsed: number }> {
  const start = performance.now();
  let timer: NodeJS.Timeout | undefined;
  const outcome = await Promise.race([
    getMailTransport()
      .send(MESSAGE)
      .then(
        () => 'enviado',
        (error: unknown) => error,
      ),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve('pendente'), limitMs);
    }),
  ]);
  clearTimeout(timer);
  return { outcome, elapsed: performance.now() - start };
}

describe('prazos do SMTP (B-15)', () => {
  let server: FakeSmtp | null = null;

  afterEach(async () => {
    closeMailTransport();
    await server?.close();
    server = null;
    vi.unstubAllEnvs();
    resetEnvCache();
  });

  it('os padrões existem; o prazo total do envio (padrão e teto do .env) fica abaixo do prazo do encerramento do worker (48 s)', () => {
    vi.stubEnv('SMTP_CONNECTION_TIMEOUT_MS', '');
    vi.stubEnv('SMTP_SOCKET_TIMEOUT_MS', '');
    vi.stubEnv('SMTP_SEND_DEADLINE_MS', '');
    resetEnvCache();
    const options = smtpTransportOptions(getEnv());
    expect(options).toMatchObject({
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      dnsTimeout: 10_000,
      socketTimeout: 30_000,
    });
    // O prazo de silêncio vale para cada pausa do servidor, não para a conversa inteira: quem
    // garante o teto é o prazo total (VS-01), e ele fica abaixo dos 48 s, mesmo no teto do .env.
    expect(smtpSendDeadlineMs(getEnv())).toBe(40_000);
    expect(SMTP_TIMEOUTS.sendDeadline).toBeLessThan(DEFAULT_SHUTDOWN_TIMINGS.jobsTimeoutMs);
    expect(SMTP_TIMEOUT_LIMITS.sendDeadlineMaxMs).toBeLessThan(
      DEFAULT_SHUTDOWN_TIMINGS.jobsTimeoutMs,
    );
    // Acima do teto o .env é recusado na leitura, com a variável no erro.
    vi.stubEnv('SMTP_SOCKET_TIMEOUT_MS', '600000');
    resetEnvCache();
    expect(() => getEnv()).toThrow(/SMTP_SOCKET_TIMEOUT_MS/);
    vi.stubEnv('SMTP_SOCKET_TIMEOUT_MS', '');
    vi.stubEnv('SMTP_SEND_DEADLINE_MS', '50000');
    resetEnvCache();
    expect(() => getEnv()).toThrow(/SMTP_SEND_DEADLINE_MS/);
  });

  it('servidor mudo depois do DATA: o envio falha no prazo de silêncio, em vez de ficar pendente', async () => {
    server = await fakeSmtp('mute-after-data');
    useSmtp(server.port, { connection: 2_000, socket: 400 });
    const { outcome, elapsed } = await sendWithin(8_000);
    expect(outcome).not.toBe('pendente');
    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as { code?: string }).code).toBe('ETIMEDOUT');
    expect(elapsed).toBeLessThan(3_000);
    // A mensagem chegou ao servidor: o erro é a falta da resposta, não da conexão.
    expect(server.dataSeen()).toBe(1);
  });

  it('servidor que aceita a conexão e não manda a saudação: falha no prazo de conexão', async () => {
    server = await fakeSmtp('mute-greeting');
    useSmtp(server.port, { connection: 500, socket: 30_000 });
    const { outcome, elapsed } = await sendWithin(8_000);
    expect(outcome).not.toBe('pendente');
    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as { code?: string }).code).toBe('ETIMEDOUT');
    expect(elapsed).toBeLessThan(3_000);
  });
  it('servidor lento que responde cada passo antes do prazo de silêncio: o prazo total encerra a conexão e o envio falha nele (VS-01)', async () => {
    // Cada resposta leva 300 ms, abaixo dos 400 ms de silêncio: sem o prazo total, a conversa
    // (saudação, EHLO, MAIL, RCPT, DATA, fim da mensagem) terminaria "enviada" em ~1,8 s,
    // muito além de conectar + silêncio (800 ms).
    server = await fakeSmtp('slow', 300);
    useSmtp(server.port, { connection: 400, socket: 400, deadline: 700 });
    const start = performance.now();
    const { outcome, elapsed } = await sendWithin(8_000);
    expect(outcome).toBeInstanceOf(SmtpDeadlineError);
    expect(outcome).toMatchObject({ code: 'ETIMEDOUT', deadlineMs: 700 });
    expect((outcome as Error).message).toContain('prazo total de 700 ms');
    expect(elapsed).toBeGreaterThanOrEqual(650);
    expect(elapsed).toBeLessThan(1_300);
    // A conexão foi encerrada no corte, não ficou aberta até o servidor terminar.
    const deadlineFor = Date.now() + 2_000;
    while (server.lastClosedAt() === null && Date.now() < deadlineFor) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const closedAt = server.lastClosedAt();
    expect(closedAt).not.toBeNull();
    expect((closedAt ?? Number.POSITIVE_INFINITY) - start).toBeLessThan(1_500);
    expect(server.dataSeen()).toBe(0);
  });

  it('servidor lento com folga no prazo total: o envio sai normalmente (o prazo não corta conversa que cabe nele)', async () => {
    server = await fakeSmtp('slow', 50);
    useSmtp(server.port, { connection: 2_000, socket: 2_000, deadline: 5_000 });
    const { outcome } = await sendWithin(8_000);
    expect(outcome).toBe('enviado');
    expect(server.dataSeen()).toBe(1);
  });

  it('destinatário recusado (550 no RCPT): o erro que sai do transporte não traz o endereço em campo nenhum, e diz o que houve e o que fazer (F415-02)', async () => {
    server = await fakeSmtp('reject-rcpt');
    useSmtp(server.port, { connection: 2_000, socket: 2_000 });
    const outcome = await getMailTransport()
      .send({ ...MESSAGE, to: ['ana.souza@clinica.test'] })
      .then(
        () => 'enviado',
        (error: unknown) => error,
      );
    expect(outcome).toBeInstanceOf(SmtpDeliveryError);
    const error = outcome as SmtpDeliveryError;
    expect(error).toMatchObject({
      code: 'EENVELOPE',
      responseCode: 550,
      command: 'RCPT TO',
      permanent: true,
    });
    const everything = JSON.stringify({
      ...error,
      message: error.message,
      stack: error.stack,
      cause: String(error.cause),
    });
    expect(everything).not.toContain('ana.souza');
    expect(error.message).toContain('a***@clinica.test');
    expect(error.message).toContain('Confira o e-mail do destinatário');
  });

  describe('no worker (fila mail)', () => {
    let handle: WorkerHandle | undefined;

    afterEach(async () => {
      await handle?.stop();
      handle = undefined;
    });

    it('o job send-mail com SMTP lento falha no prazo total, bem antes do prazo do encerramento, sem nova tentativa (VS-01)', async () => {
      await resetDb();
      await resetRedis();
      server = await fakeSmtp('slow', 300);
      useSmtp(server.port, { connection: 400, socket: 400, deadline: 700 });
      handle = await startWorker({ schedulers: [], queues: [QueueName.Mail] });
      const [worker] = handle.workers;
      const failed = new Promise<{ attemptsMade: number; error: Error; at: number }>((resolve) => {
        worker?.on('failed', (job, error) => {
          resolve({ attemptsMade: job?.attemptsMade ?? -1, error, at: performance.now() });
        });
      });
      const completed = new Promise<'completed'>((resolve) => {
        worker?.on('completed', () => resolve('completed'));
      });
      const start = performance.now();
      await sendMail('user-invited', 'novo@agencia.test', {
        acceptUrl: 'http://localhost:3000/convite/abc123',
        inviterName: 'Dona Ana',
        roleLabel: 'Gestor de contas',
        clientName: null,
        expiresAt: '2026-12-08T15:30:00.000Z',
        timezone: 'America/Sao_Paulo',
      });
      let timer: NodeJS.Timeout | undefined;
      const result = await Promise.race([
        failed,
        completed,
        new Promise<'pendente'>((resolve) => {
          timer = setTimeout(() => resolve('pendente'), 8_000);
        }),
      ]);
      clearTimeout(timer);
      expect(result).not.toBe('pendente');
      expect(result).not.toBe('completed');
      const { attemptsMade, error, at } = result as Exclude<typeof result, string>;
      expect(error).toBeInstanceOf(SmtpDeadlineError);
      expect(error.message).toContain('prazo total de 700 ms');
      // Uma tentativa só (padrão das filas): a falha não volta para a fila sozinha.
      expect(attemptsMade).toBe(1);
      expect(at - start).toBeLessThan(2_500);
      expect(server.dataSeen()).toBe(0);
    });

    it('job send-mail recusado pelo SMTP: nem o registro "Job falhou" nem o Redis (failedReason e stack) trazem o endereço (F415-02)', async () => {
      await resetDb();
      await resetRedis();
      server = await fakeSmtp('reject-rcpt');
      useSmtp(server.port, { connection: 2_000, socket: 2_000 });
      handle = await startWorker({ schedulers: [], queues: [QueueName.Mail] });
      const [worker] = handle.workers;
      const failed = new Promise<{ jobId: string | undefined; error: Error }>((resolve) => {
        worker?.on('failed', (job, error) => resolve({ jobId: job?.id, error }));
      });
      const queue = getQueue(QueueName.Mail);
      // Template sem link secreto: o job falho fica no Redis (os sensíveis saem com removeOnFail).
      const added = await queue.add(JobName.SendMail, {
        template: 'approval-decided',
        to: ['ana.souza@clinica.test'],
        data: {
          deciderName: null,
          verb: 'aprovou',
          clientName: 'Clínica Sol',
          postLabel: 'Post de Natal',
          postVersion: 1,
          note: null,
          postUrl: 'http://localhost:3000/painel/posts/01JPOSTDETESTE0000000000000',
        },
      });
      let timer: NodeJS.Timeout | undefined;
      const result = await Promise.race([
        failed,
        new Promise<'pendente'>((resolve) => {
          timer = setTimeout(() => resolve('pendente'), 8_000);
        }),
      ]);
      clearTimeout(timer);
      expect(result).not.toBe('pendente');
      const { jobId, error } = result as { jobId: string | undefined; error: Error };
      expect(jobId).toBe(added.id);
      expect(error).toBeInstanceOf(SmtpDeliveryError);
      // O mesmo registro do worker (src/worker/main.ts), pelo logger real com o mascaramento.
      const captured = captureLogger();
      captured.logger.error(
        { queue: QueueName.Mail, job: JobName.SendMail, jobId, err: error },
        'Job falhou',
      );
      expect(captured.withMessage('Job falhou')).toHaveLength(1);
      expect(captured.text()).not.toContain('ana.souza');
      expect(captured.text()).toContain('EENVELOPE');
      const stored = await queue.getJob(String(added.id));
      expect(stored?.failedReason).toContain('EENVELOPE');
      expect(stored?.failedReason).not.toContain('ana.souza');
      expect((stored?.stacktrace ?? []).join('\n')).not.toContain('ana.souza');
    });
  });
});
