import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetEnvCache } from '@/server/lib/env';
import { getMailTransport } from '@/server/mail/transport';

/**
 * Driver `log` do e-mail (revisão F4-15, F415-07): ele não envia, só registra. O registro não pode
 * levar o destinatário inteiro nem o assunto — o do recibo da Fase 4 é "Recebemos R$ X de
 * <Cliente>" — e ambientes de homologação sobem com esse driver. O logger da aplicação é trocado
 * por um que guarda as linhas (com o mesmo mascaramento), para ler o que o driver gravou.
 */

const captured = vi.hoisted(() => ({ lines: [] as Array<Record<string, unknown>> }));

vi.mock('@/server/lib/logger', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/lib/logger')>();
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      for (const line of String(chunk).split('\n').filter(Boolean)) {
        captured.lines.push(JSON.parse(line) as Record<string, unknown>);
      }
      callback();
    },
  });
  const logger = original.buildLogger({ level: 'info' }, stream);
  return {
    ...original,
    createLogger: (bindings: Record<string, unknown>) => logger.child(bindings),
  };
});

afterEach(() => {
  captured.lines.length = 0;
  vi.unstubAllEnvs();
  resetEnvCache();
});

describe('MAIL_DRIVER=log (F415-07)', () => {
  it('registra o template, o destinatário mascarado e quantos anexos; nunca o assunto (valor e nome do cliente) nem o corpo', async () => {
    vi.stubEnv('MAIL_DRIVER', 'log');
    resetEnvCache();
    const transport = getMailTransport();
    expect(transport.driver).toBe('log');

    await transport.send({
      to: ['marcos.lima@acme.test', 'financeiro@clinica-sol.test'],
      subject: 'Recebemos R$ 1.500,00 de Clínica Sol',
      html: '<p>Recibo com link http://localhost:3000/pagar/TOKEN-SECRETO</p>',
      text: 'Recibo com link http://localhost:3000/pagar/TOKEN-SECRETO',
      template: 'finance-receipt',
      attachments: [
        {
          filename: 'recibo-Clinica-Sol.pdf',
          path: '/tmp/recibo.pdf',
          contentType: 'application/pdf',
        },
      ],
    });

    const lines = captured.lines.filter(
      (line) => line.msg === 'E-mail não enviado (MAIL_DRIVER=log): só registrado',
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      component: 'mail',
      template: 'finance-receipt',
      to: ['m***@acme.test', 'f***@clinica-sol.test'],
      attachments: 1,
    });
    const output = JSON.stringify(captured.lines);
    for (const secret of [
      'marcos.lima',
      'financeiro@',
      'R$ 1.500',
      'Clínica Sol',
      'Clinica-Sol',
      'TOKEN-SECRETO',
    ]) {
      expect(output, secret).not.toContain(secret);
    }
    expect(lines[0]).not.toHaveProperty('subject');
  });
});
