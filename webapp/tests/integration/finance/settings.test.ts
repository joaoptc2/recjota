import { and, eq, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { notifications, settings } from '@/server/db/schema';
import { ForbiddenError, RateLimitedError, ValidationError } from '@/server/lib/errors';
import {
  getFinanceSettings,
  readFinanceSettings,
  savePixKey,
  saveReminderSettings,
  saveTaxSettings,
} from '@/server/modules/finance/settings';
import { RoleName } from '@/shared/enums';
import { FINANCE_MESSAGES } from '@/shared/rules/finance';
import { FINANCE_CORE_MESSAGES } from '@/shared/rules/finance-core';
import { PIX_MESSAGES } from '@/shared/rules/pix-brcode';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser, FACTORY_PASSWORD } from '../../helpers/factories';
import { allFinanceEvents, expectRejects } from '../../helpers/finance-core';
import { mailsTo, useInlineMail } from '../../helpers/mail';

/**
 * Configurações do financeiro (ESPEC-FASES-2-4, H.2.1, H.5 e H.9; passo F4-3): a chave Pix só pelo
 * owner, com senha, com o evento só com a chave mascarada e o aviso a **todos** os owners ativos
 * (notificação e e-mail); o admin lê e não troca; imposto e régua só pelo owner, com o histórico.
 */

// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

beforeEach(async () => {
  await resetDb();
  await resetRedis();
});

/** CNPJ válido (dígito verificador certo) de teste. */
const CNPJ = '11.222.333/0001-81';

function pixInput(overrides: Record<string, unknown> = {}) {
  return {
    pixKey: CNPJ,
    merchantName: 'RecJota Comunicação Ltda',
    merchantCity: 'Recife',
    password: FACTORY_PASSWORD,
    ...overrides,
  };
}

describe('padrões', () => {
  it('sem nada salvo: sem chave Pix, alíquota indisponível, DAS no dia 20 e a régua −3/0/+3/+10 ligada', async () => {
    expect(await getFinanceSettings()).toEqual({
      pix: null,
      tax: { effectiveRateBps: null, dasDueDay: 20 },
      reminders: { enabled: true, offsets: [-3, 0, 3, 10] },
    });
  });

  it('valor ilegível no banco vira o padrão (sem quebrar a tela)', async () => {
    await getDb()
      .insert(settings)
      .values({ key: 'finance.tax', value: { effectiveRateBps: 'muito' }, clientId: null });
    expect((await getFinanceSettings()).tax).toEqual({ effectiveRateBps: null, dasDueDay: 20 });
  });
});

describe('chave Pix', () => {
  it('owner troca com a senha: salva, evento mascarado e aviso a todos os owners ativos', async () => {
    const owner = await createUser({ role: RoleName.Owner, name: 'Rafael Jota' });
    const otherOwner = await createUser({ role: RoleName.Owner, name: 'Bia Jota' });
    const inactiveOwner = await createUser({ role: RoleName.Owner, isActive: false });
    const admin = await createUser({ role: RoleName.Admin });

    const result = await savePixKey(await contextFor(owner), pixInput());
    expect(result.message).toBe(FINANCE_MESSAGES.pixSaved);
    expect(result.ownersNotified).toBe(2);

    const stored = await getFinanceSettings();
    expect(stored.pix).toMatchObject({
      keyType: 'cnpj',
      key: '11222333000181',
      merchantName: 'RECJOTA COMUNICACAO LTDA',
      merchantCity: 'RECIFE',
      updatedByUlid: owner.ulid,
    });

    const [event] = await allFinanceEvents();
    expect(event).toMatchObject({
      entity: 'settings',
      event: 'pix_key_changed',
      actorUserUlid: owner.ulid,
      before: null,
      after: { keyType: 'cnpj', keyMasked: '••••0181' },
    });
    expect(JSON.stringify(event)).not.toContain('11222333000181');

    const notified = await getDb()
      .select({ userId: notifications.notifiableId, type: notifications.type })
      .from(notifications);
    expect(notified.map((row) => row.userId).sort()).toEqual([owner.id, otherOwner.id].sort());
    expect(notified.every((row) => row.type === 'FinancePixKeyChanged')).toBe(true);

    for (const recipient of [owner, otherOwner]) {
      const [mail] = mailsTo(recipient.email);
      expect(mail?.subject).toContain('A chave Pix das cobranças foi trocada');
      expect(mail?.text).toContain('Rafael Jota trocou a chave Pix');
      expect(mail?.text).toContain('CNPJ ••••0181');
      expect(mail?.text).not.toContain('11222333000181');
      expect(mail?.html).not.toContain('11222333000181');
    }
    expect(mailsTo(inactiveOwner.email)).toEqual([]);
    expect(mailsTo(admin.email)).toEqual([]);

    // A segunda troca guarda a chave anterior mascarada.
    await savePixKey(await contextFor(otherOwner), pixInput({ pixKey: 'financeiro@recjota.test' }));
    const events = await allFinanceEvents();
    expect(events[1]?.before).toMatchObject({ keyType: 'cnpj', keyMasked: '••••0181' });
    expect(events[1]?.after).toMatchObject({ keyType: 'email', keyMasked: '••••test' });
  });

  it('senha errada: 422 no campo, nada salvo, nenhum aviso', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const error = await expectRejects(
      savePixKey(await contextFor(owner), pixInput({ password: 'outra-senha' })),
      ValidationError,
    );
    expect(error.fieldErrors.password).toEqual([FINANCE_MESSAGES.wrongPassword]);
    expect((await getFinanceSettings()).pix).toBeNull();
    expect(await allFinanceEvents()).toEqual([]);
    expect(mailsTo(owner.email)).toEqual([]);
  });

  it('chave inválida (CNPJ com dígito errado) é recusada no campo', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const error = await expectRejects(
      savePixKey(await contextFor(owner), pixInput({ pixKey: '11.222.333/0001-80' })),
      ValidationError,
    );
    expect(error.fieldErrors.pixKey).toEqual([PIX_MESSAGES.cnpjInvalid]);
  });

  it('admin vê a chave, mas não troca (403); gestor nem lê', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await savePixKey(await contextFor(owner), pixInput());
    const admin = await createUser({ role: RoleName.Admin });
    await expectRejects(savePixKey(await contextFor(admin), pixInput()), ForbiddenError);
    const view = await readFinanceSettings(await contextFor(admin));
    expect(view.canManage).toBe(false);
    expect(view.pix).toMatchObject({
      keyFormatted: '11.222.333/0001-81',
      keyMasked: '••••0181',
      keyTypeLabel: 'CNPJ',
    });
    expect((await readFinanceSettings(await contextFor(owner))).canManage).toBe(true);

    const gestor = await createUser({ role: RoleName.Gestor });
    await expectRejects(readFinanceSettings(await contextFor(gestor)), ForbiddenError);
  });

  it('mais de 5 tentativas em 15 minutos: 429 sem conferir a senha', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expectRejects(savePixKey(ctx, pixInput({ password: 'errada' })), ValidationError);
    }
    const error = await expectRejects(savePixKey(ctx, pixInput()), RateLimitedError);
    expect(error.message).toBe(FINANCE_CORE_MESSAGES.pixTooManyAttempts);
    expect((await getFinanceSettings()).pix).toBeNull();
  });
});

describe('imposto e régua', () => {
  it('owner salva a alíquota e o dia do DAS; salvar igual não repete o evento', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const result = await saveTaxSettings(ctx, { effectiveRate: '6,00', dasDueDay: '20' });
    expect(result.message).toBe(FINANCE_CORE_MESSAGES.taxSaved);
    expect((await getFinanceSettings()).tax).toEqual({ effectiveRateBps: 600, dasDueDay: 20 });
    await saveTaxSettings(ctx, { effectiveRate: '6', dasDueDay: '20' });
    const events = await allFinanceEvents();
    expect(events.map((event) => event.event)).toEqual(['tax_rate_changed']);
    expect(events[0]?.after).toEqual({ effectiveRateBps: 600, dasDueDay: 20 });

    const invalid = await expectRejects(
      saveTaxSettings(ctx, { effectiveRate: '6.5' }),
      ValidationError,
    );
    expect(invalid.fieldErrors.effectiveRate).toEqual([FINANCE_MESSAGES.taxRateInvalid]);
  });

  it('owner desliga os lembretes ou escolhe os dias; ligado sem dia nenhum não vale', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    await saveReminderSettings(ctx, { remindersEnabled: 'on', reminderOffsets: ['0', '10'] });
    expect((await getFinanceSettings()).reminders).toEqual({ enabled: true, offsets: [0, 10] });
    await saveReminderSettings(ctx, {});
    expect((await getFinanceSettings()).reminders).toEqual({ enabled: false, offsets: [] });
    const error = await expectRejects(
      saveReminderSettings(ctx, { remindersEnabled: 'on' }),
      ValidationError,
    );
    expect(error.fieldErrors.reminderOffsets).toEqual([FINANCE_MESSAGES.remindersNoneChosen]);
    const events = await allFinanceEvents();
    expect(events).toHaveLength(2);
    expect(events[1]?.after).toEqual({ remindersEnabled: false, reminderOffsets: '' });
  });

  it('admin não muda imposto nem régua (403)', async () => {
    const admin = await createUser({ role: RoleName.Admin });
    const ctx = await contextFor(admin);
    await expectRejects(saveTaxSettings(ctx, { effectiveRate: '6' }), ForbiddenError);
    await expectRejects(saveReminderSettings(ctx, {}), ForbiddenError);
    const rows = await getDb()
      .select()
      .from(settings)
      .where(and(eq(settings.key, 'finance.tax'), isNull(settings.clientId)));
    expect(rows).toEqual([]);
  });
});
