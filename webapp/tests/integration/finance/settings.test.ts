import { and, eq, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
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
import { FinanceEventType, RoleName } from '@/shared/enums';
import { FINANCE_MESSAGES } from '@/shared/rules/finance';
import { FINANCE_CORE_MESSAGES } from '@/shared/rules/finance-core';
import { PIX_MESSAGES } from '@/shared/rules/pix-brcode';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser, FACTORY_PASSWORD } from '../../helpers/factories';
import { allFinanceEvents, expectRejects } from '../../helpers/finance-core';
import { holdLock, settle, waitForLockWaiters } from '../../helpers/locks';
import { mailsTo, useInlineMail } from '../../helpers/mail';

/** Avisos do log das configurações do financeiro (`component: 'finance-settings'`). */
const settingsLog = vi.hoisted(() => ({ warn: undefined as MockInstance | undefined }));

vi.mock('@/server/lib/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/lib/logger')>();
  return {
    ...actual,
    createLogger(bindings: Record<string, unknown>) {
      const child = actual.createLogger(bindings);
      if (bindings.component === 'finance-settings') {
        settingsLog.warn = vi.spyOn(child, 'warn');
      }
      return child;
    },
  };
});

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
      tax: { regime: 'simples_nacional', effectiveRateBps: null, dasDueDay: 20 },
      reminders: { enabled: true, offsets: [-3, 0, 3, 10] },
    });
  });

  it('valor ilegível no banco vira o padrão (sem quebrar a tela)', async () => {
    await getDb()
      .insert(settings)
      .values({ key: 'finance.tax', value: { effectiveRateBps: 'muito' }, clientId: null });
    expect((await getFinanceSettings()).tax).toEqual({
      regime: 'simples_nacional',
      effectiveRateBps: null,
      dasDueDay: 20,
    });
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
    expect((await getFinanceSettings()).tax).toEqual({
      regime: 'simples_nacional',
      effectiveRateBps: 600,
      dasDueDay: 20,
    });
    await saveTaxSettings(ctx, { effectiveRate: '6', dasDueDay: '20' });
    const events = await allFinanceEvents();
    expect(events.map((event) => event.event)).toEqual(['tax_rate_changed']);
    expect(events[0]?.before).toEqual({ regime: null, effectiveRateBps: null, dasDueDay: 20 });
    expect(events[0]?.after).toEqual({
      regime: 'simples_nacional',
      effectiveRateBps: 600,
      dasDueDay: 20,
    });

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

/**
 * Regime tributário e alíquota opcional (ESPEC-FASE-5, D-D6 a D-D9; decisão 8 do dono, "Regime
 * simples nacional"): Simples Nacional por padrão, o regime no mesmo JSON (`finance.tax.regime`,
 * sem migration), a alíquota em branco gravada como `null` (nunca zero nem número inventado), o
 * histórico (`tax_rate_changed` quando alíquota ou dia mudam; `updated` quando só o regime muda; o
 * regime no antes e no depois) e a leitura tolerante do JSON antigo.
 */
describe('regime e alíquota opcional (Fase 5)', () => {
  async function storedTaxJson(): Promise<unknown> {
    const [row] = await getDb()
      .select({ value: settings.value })
      .from(settings)
      .where(and(eq(settings.key, 'finance.tax'), isNull(settings.clientId)));
    return row?.value ?? null;
  }

  it('owner salva Simples com a alíquota em branco: JSON com regime e alíquota null, evento updated', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const result = await saveTaxSettings(await contextFor(owner), {
      regime: 'simples_nacional',
      effectiveRate: '',
      dasDueDay: '20',
    });
    expect(result.message).toBe(FINANCE_CORE_MESSAGES.taxSavedWithoutRate('DAS'));
    expect(result.tax).toEqual({
      regime: 'simples_nacional',
      effectiveRateBps: null,
      dasDueDay: 20,
    });
    expect(await storedTaxJson()).toEqual({
      regime: 'simples_nacional',
      effectiveRateBps: null,
      dasDueDay: 20,
    });
    const events = await allFinanceEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      entity: 'settings',
      event: FinanceEventType.Updated,
      actorUserUlid: owner.ulid,
      before: { regime: null, effectiveRateBps: null, dasDueDay: 20 },
      after: { regime: 'simples_nacional', effectiveRateBps: null, dasDueDay: 20 },
    });

    // Salvar igual não repete o evento.
    await saveTaxSettings(await contextFor(owner), {
      regime: 'simples_nacional',
      effectiveRate: '',
      dasDueDay: '20',
    });
    expect(await allFinanceEvents()).toHaveLength(1);
  });

  it('mudar a alíquota → tax_rate_changed; mudar só o regime → updated; o regime vai no antes e no depois', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    await saveTaxSettings(ctx, { regime: 'simples_nacional', effectiveRate: '', dasDueDay: '20' });
    await saveTaxSettings(ctx, {
      regime: 'simples_nacional',
      effectiveRate: '12,34',
      dasDueDay: '20',
    });
    const second = await saveTaxSettings(ctx, {
      regime: 'outro',
      effectiveRate: '12,34',
      dasDueDay: '20',
    });
    expect(second.message).toBe(FINANCE_CORE_MESSAGES.taxSaved);
    const blank = await saveTaxSettings(ctx, {
      regime: 'outro',
      effectiveRate: '',
      dasDueDay: '25',
    });
    expect(blank.message).toBe(FINANCE_CORE_MESSAGES.taxSavedWithoutRate('imposto'));

    const events = await allFinanceEvents();
    expect(events.map((event) => [event.event, event.before, event.after])).toEqual([
      [
        'updated',
        { regime: null, effectiveRateBps: null, dasDueDay: 20 },
        { regime: 'simples_nacional', effectiveRateBps: null, dasDueDay: 20 },
      ],
      [
        'tax_rate_changed',
        { regime: 'simples_nacional', effectiveRateBps: null, dasDueDay: 20 },
        { regime: 'simples_nacional', effectiveRateBps: 1234, dasDueDay: 20 },
      ],
      [
        'updated',
        { regime: 'simples_nacional', effectiveRateBps: 1234, dasDueDay: 20 },
        { regime: 'outro', effectiveRateBps: 1234, dasDueDay: 20 },
      ],
      [
        'tax_rate_changed',
        { regime: 'outro', effectiveRateBps: 1234, dasDueDay: 20 },
        { regime: 'outro', effectiveRateBps: null, dasDueDay: 25 },
      ],
    ]);
  });

  it('alíquota 0 é valor informado (não vira "não informada")', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const result = await saveTaxSettings(await contextFor(owner), {
      regime: 'simples_nacional',
      effectiveRate: '0',
    });
    expect(result.message).toBe(FINANCE_CORE_MESSAGES.taxSaved);
    expect((await getFinanceSettings()).tax.effectiveRateBps).toBe(0);
  });

  it('formulário sem regime (de antes da Fase 5) mantém o regime salvo', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    await saveTaxSettings(ctx, { regime: 'outro', effectiveRate: '8' });
    await saveTaxSettings(ctx, { effectiveRate: '9', dasDueDay: '20' });
    expect((await getFinanceSettings()).tax).toEqual({
      regime: 'outro',
      effectiveRateBps: 900,
      dasDueDay: 20,
    });
  });

  it('regime forjado → 422 no campo, nada salvo, nenhum evento; NUL na alíquota → 422', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const forged = await expectRejects(
      saveTaxSettings(ctx, { regime: 'lucro_presumido', effectiveRate: '6' }),
      ValidationError,
    );
    expect(forged.status).toBe(422);
    expect(forged.fieldErrors.regime).toEqual([FINANCE_MESSAGES.invalidChoice]);
    const nul = await expectRejects(
      saveTaxSettings(ctx, { regime: 'simples_nacional', effectiveRate: '6\u0000' }),
      ValidationError,
    );
    expect(nul.fieldErrors.effectiveRate).toEqual([FINANCE_MESSAGES.taxRateInvalid]);
    expect(await storedTaxJson()).toBeNull();
    expect(await allFinanceEvents()).toEqual([]);
  });

  it('admin e gestor não salvam o imposto (403); o admin lê regime, nome do imposto e "não informada"', async () => {
    const admin = await createUser({ role: RoleName.Admin });
    const gestor = await createUser({ role: RoleName.Gestor });
    for (const user of [admin, gestor]) {
      await expectRejects(
        saveTaxSettings(await contextFor(user), { regime: 'outro', effectiveRate: '' }),
        ForbiddenError,
      );
    }
    expect(await storedTaxJson()).toBeNull();
    const view = await readFinanceSettings(await contextFor(admin));
    expect(view.canManage).toBe(false);
    expect(view.tax).toEqual({
      regime: 'simples_nacional',
      regimeLabel: 'Simples Nacional',
      taxName: 'DAS',
      effectiveRateBps: null,
      dasDueDay: 20,
    });
    await expectRejects(readFinanceSettings(await contextFor(gestor)), ForbiddenError);
  });

  it('JSON antigo, sem regime: lê Simples Nacional e a alíquota salva continua valendo', async () => {
    await getDb()
      .insert(settings)
      .values({
        key: 'finance.tax',
        value: { effectiveRateBps: 600, dasDueDay: 20 },
        clientId: null,
      });
    expect((await getFinanceSettings()).tax).toEqual({
      regime: 'simples_nacional',
      effectiveRateBps: 600,
      dasDueDay: 20,
    });
    const owner = await createUser({ role: RoleName.Owner });
    const view = await readFinanceSettings(await contextFor(owner));
    expect(view.tax.taxName).toBe('DAS');
  });

  it('JSON quebrado: o padrão (Simples, sem alíquota, dia 20) e um aviso no log, sem o valor', async () => {
    settingsLog.warn?.mockClear();
    await getDb()
      .insert(settings)
      .values({
        key: 'finance.tax',
        value: { effectiveRateBps: 600, dasDueDay: 20, regime: 'mei' },
        clientId: null,
      });
    expect((await getFinanceSettings()).tax).toEqual({
      regime: 'simples_nacional',
      effectiveRateBps: null,
      dasDueDay: 20,
    });
    expect(settingsLog.warn).toBeDefined();
    const calls = (settingsLog.warn?.mock.calls ?? []) as unknown[][];
    expect(calls).toContainEqual([
      { key: 'finance.tax' },
      'Configuração do financeiro ilegível: usando o padrão',
    ]);
    expect(JSON.stringify(calls)).not.toContain('mei');
  });

  it('dois owners salvando ao mesmo tempo: a linha travada (FOR UPDATE) enfileira o segundo', async () => {
    const first = await createUser({ role: RoleName.Owner });
    const second = await createUser({ role: RoleName.Owner });
    await saveTaxSettings(await contextFor(first), {
      regime: 'simples_nacional',
      effectiveRate: '',
    });
    // Outra transação segura a linha: o salvamento espera por ela e lê o que ela gravou.
    const held = await holdLock([
      [`select id from settings where key = 'finance.tax' and client_id is null for update`, []],
      [
        `update settings set value = '{"effectiveRateBps":500,"dasDueDay":10,"regime":"outro"}'::jsonb
          where key = 'finance.tax' and client_id is null`,
        [],
      ],
    ]);
    const pending = settle(
      saveTaxSettings(await contextFor(second), { regime: 'outro', effectiveRate: '7' }),
    );
    await waitForLockWaiters(1);
    await held.release();
    const outcome = await pending;
    expect(outcome.ok).toBe(true);
    const events = await allFinanceEvents();
    expect(events.at(-1)).toMatchObject({
      event: 'tax_rate_changed',
      actorUserUlid: second.ulid,
      before: { regime: 'outro', effectiveRateBps: 500, dasDueDay: 10 },
      after: { regime: 'outro', effectiveRateBps: 700, dasDueDay: 20 },
    });
  });

  it('primeira vez com dois owners (sem linha ainda): os dois salvam e o histórico fica em ordem', async () => {
    const first = await createUser({ role: RoleName.Owner });
    const second = await createUser({ role: RoleName.Owner });
    const [a, b] = await Promise.all([
      settle(saveTaxSettings(await contextFor(first), { regime: 'outro', effectiveRate: '5' })),
      settle(
        saveTaxSettings(await contextFor(second), {
          regime: 'simples_nacional',
          effectiveRate: '6',
        }),
      ),
    ]);
    expect(a.ok && b.ok).toBe(true);
    const events = await allFinanceEvents();
    expect(events).toHaveLength(2);
    // O segundo a gravar viu o que o primeiro gravou (nada se perdeu no "antes").
    expect(events[1]?.before).toEqual(events[0]?.after);
  });
});
