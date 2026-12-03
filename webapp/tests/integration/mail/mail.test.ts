import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { settings } from '@/server/db/schema';
import { getQueue, QueueName } from '@/server/jobs/queues';
import { AGENCY_SETTING_KEYS, getAgencyBranding } from '@/server/mail/branding';
import { deliverMail } from '@/server/mail/processor';
import { sendMail } from '@/server/mail/send';
import { clearSentMail, sentMail } from '@/server/mail/transport';
import { invalidateAgencySettingsCache } from '@/server/modules/settings/agency';
import { startWorker, type WorkerHandle } from '@/worker/main';
import { processors } from '@/worker/processors';
import { resetDb, resetRedis } from '../../helpers/db';

const INVITE = {
  acceptUrl: 'http://localhost:3000/convite/abc123',
  inviterName: 'Dona Ana',
  roleLabel: 'Gestor de contas',
  clientName: null,
  expiresAt: '2026-12-08T15:30:00.000Z',
  timezone: 'America/Sao_Paulo',
};

let handle: WorkerHandle | undefined;

describe('e-mail (fila mail + worker)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    clearSentMail();
  });

  afterEach(async () => {
    await handle?.stop();
    handle = undefined;
  });

  it('sendMail enfileira; o processador registrado no worker monta e entrega pelo transporte', async () => {
    expect(processors['send-mail']).toBeTypeOf('function');
    await sendMail('user-invited', 'novo@agencia.test', INVITE);
    const queue = getQueue(QueueName.Mail);
    expect(await queue.getWaitingCount()).toBe(1);

    handle = await startWorker({ schedulers: [], queues: [QueueName.Mail] });
    const deadline = Date.now() + 10_000;
    while (sentMail().length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const [mail] = sentMail();
    expect(mail).toMatchObject({
      template: 'user-invited',
      to: ['novo@agencia.test'],
      subject: 'Convite para o Recjota',
      from: 'Recjota <nao-responda@localhost>',
    });
    // Vencimento no fuso do convite (UTC-3): 15:30Z → 12:30.
    expect(mail?.text).toContain('vale até 08/12/2026 12:30');
    expect(mail?.html.startsWith('<!DOCTYPE html>')).toBe(true);
    // Job com segredo é apagado do Redis assim que termina (AUTH-024).
    const settle = Date.now() + 5000;
    while ((await queue.getCompletedCount()) > 0 && Date.now() < settle) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(await queue.getJobCounts('completed', 'failed', 'waiting')).toEqual({
      completed: 0,
      failed: 0,
      waiting: 0,
    });
  });

  it('dados inválidos falham na hora de enfileirar (erro de programação)', async () => {
    await expect(
      sendMail('user-invited', 'x@agencia.test', { ...INVITE, acceptUrl: 'nao-e-url' }),
    ).rejects.toThrow();
    expect(await getQueue(QueueName.Mail).getWaitingCount()).toBe(0);
  });

  it('branding salvo em Configurações vence o .env; cor inválida cai no padrão', async () => {
    expect(await getAgencyBranding()).toEqual({
      name: 'Recjota',
      primaryColor: '#4F46E5',
      supportEmail: null,
    });
    await getDb()
      .insert(settings)
      .values([
        { key: AGENCY_SETTING_KEYS.name, value: 'Agência Sol', clientId: null },
        { key: AGENCY_SETTING_KEYS.primaryColor, value: '#FF6600', clientId: null },
        { key: AGENCY_SETTING_KEYS.supportEmail, value: 'ajuda@sol.test', clientId: null },
      ]);
    // Gravação direta no banco: apaga o cache como o caso de uso faz ao salvar.
    await invalidateAgencySettingsCache();
    await deliverMail({ template: 'user-invited', to: ['a@b.test'], data: INVITE });
    const [mail] = sentMail();
    expect(mail?.subject).toBe('Convite para o Agência Sol');
    expect(mail?.html).toContain('#FF6600');
    expect(mail?.html).toContain('mailto:ajuda@sol.test');

    await getDb().update(settings).set({ value: 'vermelho' });
    await invalidateAgencySettingsCache();
    expect((await getAgencyBranding()).primaryColor).toBe('#4F46E5');
  });

  it('template desconhecido falha sem nova tentativa', async () => {
    await expect(
      deliverMail({ template: 'nao-existe', to: ['a@b.test'], data: {} }),
    ).rejects.toThrow(/Template de e-mail desconhecido/);
  });
});
