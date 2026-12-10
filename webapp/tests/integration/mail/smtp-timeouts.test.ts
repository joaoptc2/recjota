import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getEnv, resetEnvCache, SMTP_TIMEOUT_LIMITS } from '@/server/lib/env';
import {
  closeMailTransport,
  getMailTransport,
  SMTP_TIMEOUTS,
  smtpTransportOptions,
} from '@/server/mail/transport';
import { DEFAULT_SHUTDOWN_TIMINGS } from '@/worker/main';

/**
 * Prazos do SMTP (B-15; ARQUITETURA §6 e §8.1): sem eles, um servidor que aceita a conexão e
 * fica mudo prendia o job `send-mail` por até 10 min (o padrão do nodemailer), ocupando uma
 * das 5 vagas da fila `mail` — a mesma dos avisos no aparelho. Os servidores falsos daqui
 * aceitam a conexão e ficam calados (antes da saudação, ou depois do DATA); o `.env` encurta
 * os prazos para o teste ser rápido, pelo mesmo caminho que a produção usa.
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
  close(): Promise<void>;
}

/**
 * SMTP falso: `greet = false` aceita a conexão e nunca manda a saudação; `greet = true`
 * conversa até o fim do DATA e então fica mudo (o servidor recebeu a mensagem, mas não
 * responde o 250).
 */
async function fakeSmtp(greet: boolean): Promise<FakeSmtp> {
  const sockets = new Set<Socket>();
  let seen = 0;
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    if (!greet) {
      return;
    }
    let inData = false;
    let buffer = '';
    socket.write('220 smtp.falso.test ESMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (inData) {
        if (buffer.includes('\r\n.\r\n')) {
          inData = false;
          seen += 1;
          buffer = '';
          // Mudo: sem o "250 OK".
        }
        return;
      }
      let index = buffer.indexOf('\r\n');
      while (index !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const command = line.slice(0, 4).toUpperCase();
        if (command === 'EHLO' || command === 'HELO') {
          socket.write('250-smtp.falso.test\r\n250 8BITMIME\r\n');
        } else if (command === 'MAIL' || command === 'RCPT') {
          socket.write('250 OK\r\n');
        } else if (command === 'DATA') {
          inData = true;
          socket.write('354 Pode mandar\r\n');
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
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) {
          socket.destroy();
        }
        server.close(() => resolve());
      }),
  };
}

function useSmtp(port: number, timeouts: { connection: number; socket: number }): void {
  vi.stubEnv('MAIL_DRIVER', 'smtp');
  vi.stubEnv('SMTP_HOST', '127.0.0.1');
  vi.stubEnv('SMTP_PORT', String(port));
  vi.stubEnv('SMTP_SECURE', 'false');
  vi.stubEnv('SMTP_USER', '');
  vi.stubEnv('SMTP_CONNECTION_TIMEOUT_MS', String(timeouts.connection));
  vi.stubEnv('SMTP_SOCKET_TIMEOUT_MS', String(timeouts.socket));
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

  it('os padrões existem e somados ficam abaixo do prazo do encerramento do worker (48 s), como os tetos do .env', () => {
    vi.stubEnv('SMTP_CONNECTION_TIMEOUT_MS', '');
    vi.stubEnv('SMTP_SOCKET_TIMEOUT_MS', '');
    resetEnvCache();
    const options = smtpTransportOptions(getEnv());
    expect(options).toMatchObject({
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      dnsTimeout: 10_000,
      socketTimeout: 30_000,
    });
    expect(SMTP_TIMEOUTS.connectionTimeout + SMTP_TIMEOUTS.socketTimeout).toBeLessThan(
      DEFAULT_SHUTDOWN_TIMINGS.jobsTimeoutMs,
    );
    expect(SMTP_TIMEOUT_LIMITS.connectionMaxMs + SMTP_TIMEOUT_LIMITS.socketMaxMs).toBeLessThan(
      DEFAULT_SHUTDOWN_TIMINGS.jobsTimeoutMs,
    );
    // Acima do teto o .env é recusado na leitura, com a variável no erro.
    vi.stubEnv('SMTP_SOCKET_TIMEOUT_MS', '600000');
    resetEnvCache();
    expect(() => getEnv()).toThrow(/SMTP_SOCKET_TIMEOUT_MS/);
  });

  it('servidor mudo depois do DATA: o envio falha no prazo de silêncio, em vez de ficar pendente', async () => {
    server = await fakeSmtp(true);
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
    server = await fakeSmtp(false);
    useSmtp(server.port, { connection: 500, socket: 30_000 });
    const { outcome, elapsed } = await sendWithin(8_000);
    expect(outcome).not.toBe('pendente');
    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as { code?: string }).code).toBe('ETIMEDOUT');
    expect(elapsed).toBeLessThan(3_000);
  });
});
