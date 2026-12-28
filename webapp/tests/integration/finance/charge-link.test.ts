import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { consumeRateLimit, RATE_LIMITS, rateLimitIp } from '@/server/auth/rate-limit';
import { getDb } from '@/server/db/client';
import {
  clients,
  commercialSettings,
  financeChargeLinks,
  financeCollectionEvents,
  financeEntries,
  financeEvents,
} from '@/server/db/schema';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  RateLimitedError,
  ServiceUnavailableError,
  ValidationError,
} from '@/server/lib/errors';
import { ensureCommercialSettings } from '@/server/modules/commercial/settings';
import {
  chargeWhatsApp,
  copyChargePix,
  issueChargeLink,
  pauseReminders,
  recordCollectionNote,
  resumeReminders,
  revokeChargeLinks,
  sendChargeEmail,
} from '@/server/modules/finance/charge';
import { CHARGE_OPEN_WINDOW_SECONDS } from '@/server/modules/finance/charge-links';
import { openChargeLink, resolveChargeLinkFile } from '@/server/modules/finance/charge-public';
import { FinanceFileKind, RoleName } from '@/shared/enums';
import { FINANCE_MESSAGES } from '@/shared/rules/finance';
import { CHARGE_MESSAGES } from '@/shared/rules/finance-charge';
import { formatBrl } from '@/shared/rules/money';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser, hashToken } from '../../helpers/factories';
import {
  createFinanceChargeLink,
  createFinanceEntry,
  createFinanceFile,
  createFinancePayment,
  reloadFinanceEntry,
} from '../../helpers/finance';
import { chargeWorld, configurePix, PIX, refuseMail } from '../../helpers/finance-charge';
import { expectRejects, recifeToday } from '../../helpers/finance-core';
import { linkIn, mailsTo, useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import { TEST_CONTRACTOR_CNPJ } from '../../helpers/quote-document';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Link de cobrança e folha **Cobrar** (ESPEC-FASES-2-4, H.2.3, H.2.5, H.7 e H.9; passo F4-6), contra o
 * banco real: os estados da página `/pagar/<token>` (em aberto com o Pix do saldo, pago, cancelado,
 * indisponível), a contagem de aberturas (uma a cada 10 minutos, nunca robô de prévia), os limites,
 * os arquivos visíveis, e os casos de uso da agência (link, WhatsApp, código Pix, e-mail, contato,
 * pausa e revogação) com o isolamento por cliente.
 */

setupTemporaryStorage('rj-fin-charge-');

// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

const BROWSER = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)';

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  resetFakeRequest({ headers: { 'x-forwarded-for': '203.0.113.10', 'user-agent': BROWSER } });
});

async function linkRow(token: string) {
  const [row] = await getDb()
    .select()
    .from(financeChargeLinks)
    .where(eq(financeChargeLinks.tokenHash, hashToken(token)));
  return row;
}

async function collectionEventsOf(entryId: number) {
  return getDb()
    .select()
    .from(financeCollectionEvents)
    .where(eq(financeCollectionEvents.entryId, entryId))
    .orderBy(financeCollectionEvents.id);
}

function tokenOf(url: string): string {
  return new URL(url).pathname.replace('/pagar/', '');
}

describe('página do link: título em aberto', () => {
  it('mostra agência, cliente, código, descrição, saldo e o Pix com o saldo (QR em SVG)', async () => {
    await configurePix();
    const world = await chargeWorld({ entry: { notes: 'Observação interna: cliente atrasa' } });
    const { token } = await createFinanceChargeLink({ entry: world.entry });

    const opened = await openChargeLink(token);
    if (opened.state !== 'open') throw new Error(`estado ${opened.state}`);
    expect(opened.message).toBeNull();
    expect(opened.page).toMatchObject({
      state: 'open',
      code: world.entry.code,
      clientDisplayName: 'Clínica Sorriso',
      description: 'Gestão de redes — jan/2027',
      balanceCents: 150_000,
      paidOnLabel: null,
      boleto: null,
    });
    expect(opened.page.dueText).toMatch(/^Venc/);
    expect(opened.page.pix?.amountCents).toBe(150_000);
    expect(opened.page.pix?.brcode).toMatch(/^000201/);
    expect(opened.page.pix?.brcode).toContain(PIX.key);
    expect(opened.page.pix?.qrSvg).toMatch(/^<svg /);
    expect(opened.page.pix?.qrSvg).toContain(`QR Code do Pix de ${formatBrl(150_000)}`);
    expect(new URL(opened.page.whatsAppUrl ?? '').searchParams.get('text')).toBe(
      `Olá! Estou falando sobre a cobrança ${world.entry.code}.`,
    );
    // Nada do que é interno: observação, e-mail e telefone do contato.
    const serialized = JSON.stringify(opened);
    expect(serialized).not.toContain('Observação interna');
    expect(serialized).not.toContain(world.profile.contactEmail ?? '-');
    expect(serialized).not.toContain(world.profile.contactPhone ?? '-');
  });

  it('recebimento parcial: o Pix e o saldo mostram o que falta', async () => {
    await configurePix();
    const world = await chargeWorld();
    await createFinancePayment({ entry: world.entry, principalCents: 50_000 });
    const { token } = await createFinanceChargeLink({ entry: world.entry });
    const opened = await openChargeLink(token);
    if (opened.state !== 'open') throw new Error(`estado ${opened.state}`);
    expect(opened.page.balanceCents).toBe(100_000);
    expect(opened.page.pix?.amountCents).toBe(100_000);
  });

  it('recebedor do Pix: CNPJ de Configurações › Comercial só quando válido; em branco ou inválido, só o nome', async () => {
    await configurePix();
    const world = await chargeWorld();
    const { token } = await createFinanceChargeLink({ entry: world.entry });
    const receiverOf = async (): Promise<string | null | undefined> => {
      const opened = await openChargeLink(token);
      if (opened.state !== 'open') throw new Error(`estado ${opened.state}`);
      return opened.page.pix?.receiverDocument;
    };
    const saveDocument = (value: string) =>
      getDb().update(commercialSettings).set({ contractorDocument: value });

    // Instalação nova: nenhuma configuração comercial salva (decisão C-D16).
    expect(await receiverOf()).toBeNull();
    await ensureCommercialSettings(getDb());
    expect(await receiverOf()).toBeNull();
    // Linha antiga com o CNPJ inválido da marca: não vai para quem paga.
    await saveDocument('41882106000147');
    expect(await receiverOf()).toBeNull();
    await saveDocument(TEST_CONTRACTOR_CNPJ);
    expect(await receiverOf()).toBe('12.345.678/0001-95');
    expect(FINANCE_MESSAGES.receiverCheck(PIX.merchantName, null)).not.toContain('CNPJ');
  });

  it('sem chave Pix configurada: a página abre sem o bloco do Pix', async () => {
    const world = await chargeWorld();
    const { token } = await createFinanceChargeLink({ entry: world.entry });
    const opened = await openChargeLink(token);
    if (opened.state !== 'open') throw new Error(`estado ${opened.state}`);
    expect(opened.page.pix).toBeNull();
  });

  it('abertura conta uma vez a cada 10 minutos; robô de prévia não conta', async () => {
    const world = await chargeWorld();
    const { token } = await createFinanceChargeLink({ entry: world.entry });
    resetFakeRequest({ headers: { 'user-agent': 'WhatsApp/2.23.20.0 A' } });
    await openChargeLink(token);
    expect((await linkRow(token))?.openCount).toBe(0);

    resetFakeRequest({ headers: { 'user-agent': BROWSER } });
    await openChargeLink(token);
    await openChargeLink(token);
    const row = await linkRow(token);
    expect(row?.openCount).toBe(1);
    expect(row?.firstOpenedAt).not.toBeNull();
    expect(CHARGE_OPEN_WINDOW_SECONDS).toBe(600);
  });

  it('boleto e arquivos visíveis: link https, linha digitável, PDF do boleto; o oculto não aparece', async () => {
    const world = await chargeWorld({
      entry: { boletoUrl: 'https://www.bb.com.br/boleto/123', boletoLine: '1'.repeat(47) },
    });
    const boleto = await createFinanceFile({
      entry: world.entry,
      columns: { kind: FinanceFileKind.Boleto, visibleToClient: true },
    });
    const receipt = await createFinanceFile({
      entry: world.entry,
      columns: { kind: FinanceFileKind.Other, visibleToClient: true },
    });
    const hidden = await createFinanceFile({
      entry: world.entry,
      columns: { kind: FinanceFileKind.Other, visibleToClient: false },
    });
    const { token } = await createFinanceChargeLink({ entry: world.entry });
    const opened = await openChargeLink(token);
    if (opened.state !== 'open') throw new Error(`estado ${opened.state}`);
    expect(opened.page.boleto).toEqual({
      url: 'https://www.bb.com.br/boleto/123',
      host: 'bb.com.br',
      line: '1'.repeat(47),
      fileUrl: `/pagar/${token}/arquivo/${boleto.ulid}`,
    });
    expect(opened.page.files.map((file) => file.ulid)).toEqual([receipt.ulid]);
    expect(JSON.stringify(opened.page)).not.toContain(hidden.ulid);

    // Arquivo do link: o visível sem o arquivo no disco é 404 (sem dizer por quê); o oculto, o de
    // outro título e o ULID inventado também.
    await expectRejects(resolveChargeLinkFile(token, receipt.ulid), NotFoundError);
    await expectRejects(resolveChargeLinkFile(token, hidden.ulid), NotFoundError);
    const other = await createFinanceEntry();
    const foreign = await createFinanceFile({
      entry: other,
      columns: { kind: FinanceFileKind.Other, visibleToClient: true },
    });
    await expectRejects(resolveChargeLinkFile(token, foreign.ulid), NotFoundError);
    await expectRejects(resolveChargeLinkFile(token, '01JZZZZZZZZZZZZZZZZZZZZZZZ'), NotFoundError);
  });
});

describe('página do link: outros estados', () => {
  it('pago: "Pago em …", sem Pix e sem boleto', async () => {
    await configurePix();
    const world = await chargeWorld({ entry: { boletoLine: '2'.repeat(47) } });
    await createFinancePayment({ entry: world.entry });
    const { token } = await createFinanceChargeLink({ entry: world.entry });
    const opened = await openChargeLink(token);
    if (opened.state !== 'paid') throw new Error(`estado ${opened.state}`);
    expect(opened.message).toBe('Pago em 08/01/2027. Obrigado!');
    expect(opened.page.paidOnLabel).toBe('08/01/2027');
    expect(opened.page.pix).toBeNull();
    expect(opened.page.boleto).toBeNull();
  });

  it('cancelado: o aviso de cancelamento e nenhum arquivo', async () => {
    const world = await chargeWorld({
      entry: { status: 'canceled', canceledAt: new Date(), cancelReason: 'Cliente desistiu' },
    });
    await createFinanceFile({
      entry: world.entry,
      columns: { kind: FinanceFileKind.Other, visibleToClient: true },
    });
    const { token } = await createFinanceChargeLink({ entry: world.entry });
    const opened = await openChargeLink(token);
    if (opened.state !== 'canceled') throw new Error(`estado ${opened.state}`);
    expect(opened.message).toBe(FINANCE_MESSAGES.linkCanceled);
    expect(opened.page.files).toEqual([]);
    expect(JSON.stringify(opened)).not.toContain('Cliente desistiu');
  });

  it('revogado, vencido ou de cliente arquivado: indisponível (nem conta abertura)', async () => {
    const world = await chargeWorld();
    const revoked = await createFinanceChargeLink({
      entry: world.entry,
      columns: { revokedAt: new Date(), revokedReason: 'manual' },
    });
    const expired = await createFinanceChargeLink({
      entry: world.entry,
      columns: { expiresAt: new Date(Date.now() - 60_000) },
    });
    for (const { token } of [revoked, expired]) {
      const opened = await openChargeLink(token);
      expect(opened).toMatchObject({
        state: 'unavailable',
        message: FINANCE_MESSAGES.linkUnavailable,
      });
      expect((await linkRow(token))?.openCount).toBe(0);
    }
    const valid = await createFinanceChargeLink({ entry: world.entry });
    await getDb()
      .update(clients)
      .set({ deletedAt: new Date() })
      .where(eq(clients.id, world.client.id));
    expect((await openChargeLink(valid.token)).state).toBe('unavailable');
  });

  it('token inexistente ou malformado: não encontrado', async () => {
    expect(await openChargeLink('a'.repeat(64))).toEqual({ state: 'not_found' });
    expect(await openChargeLink('curto')).toEqual({ state: 'not_found' });
    expect(await openChargeLink(undefined)).toEqual({ state: 'not_found' });
  });

  it('limites: 60 por hora por IP e 120 por hora por link → página de limite', async () => {
    const world = await chargeWorld();
    const { token } = await createFinanceChargeLink({ entry: world.entry });
    for (let i = 0; i < RATE_LIMITS.chargePagePerLink.max; i += 1) {
      await consumeRateLimit(RATE_LIMITS.chargePagePerLink, hashToken(token));
    }
    expect(await openChargeLink(token)).toEqual({
      state: 'rate_limited',
      message: FINANCE_MESSAGES.rateLimited,
    });

    resetFakeRequest({ headers: { 'x-forwarded-for': '198.51.100.7', 'user-agent': BROWSER } });
    const other = await createFinanceChargeLink({ entry: world.entry });
    for (let i = 0; i < RATE_LIMITS.chargePageIp.max; i += 1) {
      await consumeRateLimit(RATE_LIMITS.chargePageIp, rateLimitIp('198.51.100.7'));
    }
    expect((await openChargeLink(other.token)).state).toBe('rate_limited');
  });
});

describe('folha Cobrar (agência)', () => {
  it('Copiar link: link novo (canal copy), registro no histórico, validade de vencimento + 60 dias', async () => {
    const world = await chargeWorld();
    const result = await issueChargeLink(world.ownerCtx, { entryUlid: world.entry.ulid });
    expect(result.message).toBe(CHARGE_MESSAGES.linkCopied);
    expect(result.expiresOn).toBe('2027-03-11');
    const row = await linkRow(tokenOf(result.url));
    expect(row?.channel).toBe('copy');
    expect(row?.ulid).toBe(result.linkUlid);
    const events = await collectionEventsOf(world.entry.id);
    expect(events.map((event) => [event.kind, event.outcome, event.chargeLinkId])).toEqual([
      ['link_copied', 'recorded', row?.id],
    ]);
    // O token não fica em lugar nenhum além do retorno.
    const stored = JSON.stringify({ events, history: await getDb().select().from(financeEvents) });
    expect(stored).not.toContain(tokenOf(result.url));
  });

  it('Cobrar no WhatsApp: texto com saudação, saldo e o link novo; nunca o código Pix', async () => {
    await configurePix();
    const world = await chargeWorld();
    const result = await chargeWhatsApp(world.ownerCtx, { entryUlid: world.entry.ulid });
    const url = new URL(result.whatsAppUrl);
    expect(url.pathname).toBe(`/${world.profile.contactPhone}`);
    const text = url.searchParams.get('text') ?? '';
    expect(text).toContain('Ana');
    expect(text).toContain(formatBrl(150_000));
    expect(text).toContain(result.url);
    expect(text).not.toMatch(/000201/);
    expect(result.hasPhone).toBe(true);
    expect((await linkRow(tokenOf(result.url)))?.channel).toBe('whatsapp');
    expect((await collectionEventsOf(world.entry.id)).map((event) => event.kind)).toEqual([
      'whatsapp',
    ]);
  });

  it('Copiar código Pix: o código com o saldo de agora, sem gravar nada; sem chave → 422 com o caminho', async () => {
    const world = await chargeWorld();
    const error = await expectRejects(
      copyChargePix(world.ownerCtx, { entryUlid: world.entry.ulid }),
      ValidationError,
    );
    expect(error.message).toBe(CHARGE_MESSAGES.noPixKey);
    await configurePix();
    await createFinancePayment({ entry: world.entry, principalCents: 30_000 });
    const copied = await copyChargePix(world.ownerCtx, { entryUlid: world.entry.ulid });
    expect(copied.amountCents).toBe(120_000);
    expect(copied.brcode).toContain('1200.00');
    expect(copied.message).toBe(CHARGE_MESSAGES.pixCopiedForWhatsApp);
    expect(await collectionEventsOf(world.entry.id)).toEqual([]);
  });

  it('Enviar por e-mail: e-mail com o link novo para o contato de cobrança, registro "na fila"', async () => {
    const world = await chargeWorld();
    const email = world.profile.contactEmail ?? '';
    const result = await sendChargeEmail(world.ownerCtx, { entryUlid: world.entry.ulid });
    expect(result.message).toBe(FINANCE_MESSAGES.chargeSent(email));
    const [mail] = mailsTo(email);
    expect(mail?.subject.startsWith(`Cobrança ${world.entry.code} — `)).toBe(true);
    const token = linkIn(mail as NonNullable<typeof mail>, '/pagar/').pathname.replace(
      '/pagar/',
      '',
    );
    const row = await linkRow(token);
    expect(row?.channel).toBe('email');
    expect(row?.ulid).toBe(result.linkUlid);
    expect(
      (await collectionEventsOf(world.entry.id)).map((event) => [event.kind, event.outcome]),
    ).toEqual([['manual_email', 'queued']]);
    expect(mail?.text).not.toMatch(/000201/);
  });

  it('Enviar por e-mail sem e-mail no contato: 422 dizendo onde cadastrar; nada gravado', async () => {
    const world = await chargeWorld({ profile: { contactEmail: null } });
    const error = await expectRejects(
      sendChargeEmail(world.ownerCtx, { entryUlid: world.entry.ulid }),
      ValidationError,
    );
    expect(error.message).toBe(CHARGE_MESSAGES.noEmail);
    expect(await collectionEventsOf(world.entry.id)).toEqual([]);
    expect(await getDb().select().from(financeChargeLinks)).toEqual([]);
  });

  it('fila recusou o e-mail: 503 "nada foi enviado", link revogado e registro "não enviado"', async () => {
    const world = await chargeWorld();
    refuseMail();
    const error = await expectRejects(
      sendChargeEmail(world.ownerCtx, { entryUlid: world.entry.ulid }),
      ServiceUnavailableError,
    );
    expect(error.message).toBe(CHARGE_MESSAGES.mailNotQueued);
    const [link] = await getDb().select().from(financeChargeLinks);
    expect(link?.revokedAt).not.toBeNull();
    expect((await collectionEventsOf(world.entry.id)).map((event) => event.outcome)).toEqual([
      'not_queued',
    ]);
  });

  it('Enviar por e-mail: no máximo 10 por hora por título', async () => {
    const world = await chargeWorld();
    for (let i = 0; i < RATE_LIMITS.chargeEmail.max; i += 1) {
      await consumeRateLimit(RATE_LIMITS.chargeEmail, `entry:${world.entry.ulid}`);
    }
    await expectRejects(
      sendChargeEmail(world.ownerCtx, { entryUlid: world.entry.ulid }),
      RateLimitedError,
    );
  });

  it('título pago ou cancelado: 409 "não está mais em aberto"; registrar contato vale em qualquer situação', async () => {
    const world = await chargeWorld();
    await createFinancePayment({ entry: world.entry });
    for (const action of [issueChargeLink, chargeWhatsApp, sendChargeEmail, copyChargePix]) {
      const error = await expectRejects(
        action(world.ownerCtx, { entryUlid: world.entry.ulid }),
        ConflictError,
      );
      expect(error.message).toBe(CHARGE_MESSAGES.notOpen);
    }
    const noted = await recordCollectionNote(world.ownerCtx, {
      entryUlid: world.entry.ulid,
      message: 'Ligou dizendo que pagou no dia 8.',
    });
    expect(noted.message).toBe(CHARGE_MESSAGES.noteRecorded);
    const [event] = await collectionEventsOf(world.entry.id);
    expect(event).toMatchObject({
      kind: 'note',
      outcome: 'recorded',
      message: 'Ligou dizendo que pagou no dia 8.',
    });
  });

  it('cliente arquivado: 409 em vez de um link que abriria "indisponível"', async () => {
    const world = await chargeWorld();
    await getDb()
      .update(clients)
      .set({ deletedAt: new Date() })
      .where(eq(clients.id, world.client.id));
    const error = await expectRejects(
      issueChargeLink(world.ownerCtx, { entryUlid: world.entry.ulid }),
      ConflictError,
    );
    expect(error.message).toBe(CHARGE_MESSAGES.clientArchived);
  });

  it('Pausar lembretes: sem prazo, até uma data (passado recusado) e retomar', async () => {
    const world = await chargeWorld();
    const today = recifeToday();
    const paused = await pauseReminders(world.ownerCtx, { entryUlid: world.entry.ulid });
    expect(paused.message).toBe(CHARGE_MESSAGES.remindersPaused(null));
    expect((await reloadFinanceEntry(world.entry.id)).remindersPaused).toBe(true);

    const yesterday = new Date(`${today}T12:00:00Z`);
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    const past = yesterday.toISOString().slice(0, 10);
    const error = await expectRejects(
      pauseReminders(world.ownerCtx, { entryUlid: world.entry.ulid, until: past }),
      ValidationError,
    );
    expect(error.fieldErrors.until).toEqual([CHARGE_MESSAGES.pauseInPast]);

    await pauseReminders(world.ownerCtx, { entryUlid: world.entry.ulid, until: '2027-02-01' });
    const until = await reloadFinanceEntry(world.entry.id);
    expect(until.remindersSnoozedUntil).toBe('2027-02-01');

    const resumed = await resumeReminders(world.ownerCtx, { entryUlid: world.entry.ulid });
    expect(resumed.message).toBe(CHARGE_MESSAGES.remindersResumed);
    const after = await reloadFinanceEntry(world.entry.id);
    expect([after.remindersPaused, after.remindersSnoozedUntil]).toEqual([false, null]);
    // A pausa não mexe no lock_version (quem está editando o título não leva 409 por causa dela).
    expect(after.lockVersion).toBe(world.entry.lockVersion);
  });

  it('Revogar links: desativa os válidos (o já vencido fica como está) e a página diz que não vale mais', async () => {
    const world = await chargeWorld();
    const first = await issueChargeLink(world.ownerCtx, { entryUlid: world.entry.ulid });
    const second = await chargeWhatsApp(world.ownerCtx, { entryUlid: world.entry.ulid });
    await createFinanceChargeLink({
      entry: world.entry,
      columns: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const result = await revokeChargeLinks(world.ownerCtx, { entryUlid: world.entry.ulid });
    expect(result.revoked).toBe(2);
    expect(result.message).toBe(CHARGE_MESSAGES.linksRevoked(2));
    for (const url of [first.url, second.url]) {
      expect((await openChargeLink(tokenOf(url))).state).toBe('unavailable');
    }
    expect((await revokeChargeLinks(world.ownerCtx, { entryUlid: world.entry.ulid })).message).toBe(
      CHARGE_MESSAGES.linksRevoked(0),
    );
  });
});

describe('isolamento da cobrança', () => {
  it('gestor sem vínculo, criador e cliente: 403 em todas as ações; gestor vinculado cobra', async () => {
    const world = await chargeWorld();
    const otherClient = await createClient();
    const strangers = [
      await createUser({ role: RoleName.Gestor, clients: [otherClient] }),
      await createUser({ role: RoleName.Criador, clients: [world.client] }),
      await createUser({ role: RoleName.ClientAdmin, clients: [world.client] }),
    ];
    for (const user of strangers) {
      const ctx = await contextFor(user);
      for (const action of [
        issueChargeLink,
        chargeWhatsApp,
        sendChargeEmail,
        copyChargePix,
        pauseReminders,
        resumeReminders,
        revokeChargeLinks,
      ]) {
        await expectRejects(action(ctx, { entryUlid: world.entry.ulid }), ForbiddenError);
      }
      await expectRejects(
        recordCollectionNote(ctx, { entryUlid: world.entry.ulid, message: 'x' }),
        ForbiddenError,
      );
    }
    expect(await getDb().select().from(financeChargeLinks)).toEqual([]);

    const gestor = await createUser({ role: RoleName.Gestor, clients: [world.client] });
    const issued = await issueChargeLink(await contextFor(gestor), { entryUlid: world.entry.ulid });
    expect((await linkRow(tokenOf(issued.url)))?.createdBy).toBe(gestor.id);
  });

  it('título a pagar da agência: 403 (não há o que cobrar)', async () => {
    const world = await chargeWorld();
    const bill = await createFinanceEntry({ direction: 'payable' });
    await expectRejects(issueChargeLink(world.ownerCtx, { entryUlid: bill.ulid }), ForbiddenError);
    const [entry] = await getDb()
      .select()
      .from(financeEntries)
      .where(eq(financeEntries.id, bill.id));
    expect(entry?.status).toBe('open');
  });
});
