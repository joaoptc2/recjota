import { and, asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import {
  clients,
  commercialEvents,
  commercialOtpChallenges,
  NotificationType,
  notifications,
  quoteAcceptances,
  quotes,
} from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import {
  ConflictError,
  ForbiddenError,
  RateLimitedError,
  ValidationError,
} from '@/server/lib/errors';
import { createQuote, reviseQuote } from '@/server/modules/commercial/actions/quotes';
import { quoteDocumentKey, verifyCommercialTrail } from '@/server/modules/commercial/events';
import {
  acceptQuoteInPortal,
  portalQuoteDetail,
  requestPortalAcceptanceCode,
} from '@/server/modules/commercial/portal-quote';
import {
  confirmAcceptance,
  declineQuote,
  openQuoteLink,
  requestAcceptanceCode,
  requestQuoteChange,
  requestUpdatedQuote,
} from '@/server/modules/commercial/public-quote';
import { AcceptanceChannel, CommercialEventType, QuoteStatus, RoleName } from '@/shared/enums';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { QUOTE_FLOW_MESSAGES } from '@/shared/rules/commercial/quote-flow';
import { contextFor } from '../../helpers/auth';
import { TEST_CNPJ, TEST_CPF } from '../../helpers/commercial';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import {
  ANA,
  draftQuote,
  lastCodeTo,
  pfContratante,
  pjCodeInput,
  quoteWorld,
  sendDraft,
  sentQuote,
  wrongCode,
} from '../../helpers/quote-flow';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Aceite do orçamento (ESPEC-FASES-2-4, A.4, A.5, G.2.5, G.5.4; passo C6): abrir o link (documento
 * conferido por hash, abertura contada), pedir o código (PF com o CPF do orçamento; PJ com CPF,
 * cargo e poderes), confirmar (evidências: IP, navegador, hora do banco, textos das caixas, hash
 * encadeado), código errado que conta, recusa, ajuste, versão atualizada e o aceite no portal.
 */

setupTemporaryStorage('rj-aceite-');

async function openView(token: string) {
  const opened = await openQuoteLink(token);
  if (opened.state !== 'open') {
    throw new Error(`Link não está aberto: ${opened.state}`);
  }
  return opened.view;
}

async function acceptWithLink(token: string, overrides: Record<string, unknown> = {}) {
  const view = await openView(token);
  const sent = await requestAcceptanceCode(token, pjCodeInput(view.contentSha256, overrides));
  const code = lastCodeTo(String(overrides.email ?? ANA.email));
  return {
    view,
    sent,
    done: await confirmAcceptance(token, { challengeUlid: sent.challengeUlid, code }),
  };
}

describe('aceite pelo link', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest({
      headers: { 'x-forwarded-for': '198.51.100.7', 'user-agent': 'Mozilla/5.0 (iPhone) Safari' },
    });
  });

  it('abre o documento conferido por hash e conta a abertura uma vez a cada 10 minutos', async () => {
    const world = await quoteWorld();
    const { tokens, quote } = await sentQuote(world);

    const view = await openView(tokens[0] as string);
    expect(view.number).toMatch(/^\d{4}\/\d+$/);
    expect(view.documentCode).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(view.consentTexts.read).toContain(view.documentCode);
    expect(view.consentTexts.powers).toContain('Clínica Sol Ltda.');
    expect(JSON.stringify(view)).not.toContain(tokens[0] as string);

    await openView(tokens[0] as string);
    const opened = await getDb()
      .select()
      .from(commercialEvents)
      .where(
        and(
          eq(commercialEvents.quoteId, quote.id),
          eq(commercialEvents.type, CommercialEventType.QuoteLinkOpened),
        ),
      );
    expect(opened).toHaveLength(1);
    expect(opened[0]?.ip).toBe('198.51.100.7');
  });

  it('token malformado ou inexistente mostra "não encontramos" sem dizer o porquê', async () => {
    const malformed = await openQuoteLink('nao-e-um-token');
    expect(malformed).toEqual({
      state: 'not_found',
      message: COMMERCIAL_MESSAGES.publicQuote.notFound,
    });
  });

  it('PJ aceita com CPF, cargo e poderes: grava as evidências, encadeia o hash e avisa a equipe', async () => {
    const world = await quoteWorld();
    const { tokens, quote } = await sentQuote(world);
    const token = tokens[0] as string;

    const { sent, done } = await acceptWithLink(token);
    expect(sent.maskedEmail).not.toContain('ana@');
    expect(done.message).toContain('Pronto, Ana.');
    expect(done.maskedEmail).toBe(sent.maskedEmail);

    const [acceptance] = await getDb()
      .select()
      .from(quoteAcceptances)
      .where(eq(quoteAcceptances.quoteId, quote.id));
    expect(acceptance?.channel).toBe(AcceptanceChannel.Link);
    expect(acceptance?.signerDocument).toBe(TEST_CPF);
    expect(acceptance?.signerRole).toBe('Sócia-administradora');
    expect(acceptance?.represents).toBe('Clínica Sol Ltda.');
    expect(acceptance?.ip).toBe('198.51.100.7');
    expect(acceptance?.userAgent).toContain('iPhone');
    expect(acceptance?.emailVerifiedAt).not.toBeNull();
    expect(Object.keys(acceptance?.consentTexts ?? {}).sort()).toEqual(['esign', 'powers', 'read']);

    const [after] = await getDb().select().from(quotes).where(eq(quotes.id, quote.id));
    expect(after?.status).toBe(QuoteStatus.Accepted);
    expect(after?.acceptedVersion).toBe(1);
    // Com contrato obrigatório, o financeiro só libera depois da assinatura (C7b/F4-8).
    expect(after?.billingReleasedAt).toBeNull();

    const events = await getDb()
      .select()
      .from(commercialEvents)
      .where(eq(commercialEvents.quoteId, quote.id))
      .orderBy(asc(commercialEvents.seq));
    const types = events.map((event) => event.type);
    expect(types).toContain(CommercialEventType.OtpSent);
    expect(types).toContain(CommercialEventType.OtpVerified);
    expect(types.at(-1)).toBe(CommercialEventType.QuoteAccepted);
    const acceptedEvent = events.find((event) => event.type === CommercialEventType.QuoteAccepted);
    expect(acceptance?.eventHash).toBe(acceptedEvent?.hash);
    expect(JSON.stringify(events.map((event) => event.data))).not.toContain(ANA.email);
    expect((await verifyCommercialTrail(getDb(), quoteDocumentKey(quote.ulid))).ok).toBe(true);

    const team = await getDb()
      .select()
      .from(notifications)
      .where(eq(notifications.type, NotificationType.QuoteAccepted));
    expect(team.length).toBeGreaterThan(0);
    expect(mailsTo(ANA.email).some((mail) => mail.template === 'email-otp')).toBe(true);

    const reopened = await openQuoteLink(token);
    expect(reopened.state).toBe('accepted');
  });

  it('o duplo toque devolve o mesmo comprovante (desafio já consumido por este aceite)', async () => {
    const world = await quoteWorld();
    const { tokens } = await sentQuote(world);
    const token = tokens[0] as string;
    const { sent, done } = await acceptWithLink(token);

    const again = await confirmAcceptance(token, {
      challengeUlid: sent.challengeUlid,
      code: lastCodeTo(ANA.email),
    });
    expect(again.acceptanceUlid).toBe(done.acceptanceUlid);
  });

  it('PJ sem cargo, sem poderes ou com CNPJ no lugar do CPF responde 422 por campo', async () => {
    const world = await quoteWorld();
    const { tokens } = await sentQuote(world);
    const token = tokens[0] as string;
    const view = await openView(token);

    const error = await requestAcceptanceCode(
      token,
      pjCodeInput(view.contentSha256, {
        role: '',
        powersConfirmed: undefined,
        document: TEST_CNPJ,
      }),
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ValidationError);
    const fields = (error as ValidationError).fieldErrors;
    expect(fields.role).toEqual([QUOTE_FLOW_MESSAGES.powersRoleRequired]);
    expect(fields.powersConfirmed).toEqual([QUOTE_FLOW_MESSAGES.powersRequired]);
    expect(fields.document).toEqual([QUOTE_FLOW_MESSAGES.pjSignerCpf]);
  });

  it('PF com CPF diferente do orçamento responde 422 "o CPF não confere"', async () => {
    const world = await quoteWorld();
    const { tokens } = await sentQuote(world, { contratante: pfContratante() });
    const token = tokens[0] as string;
    const view = await openView(token);
    expect(view.consentTexts.powers).toBeUndefined();

    const error = await requestAcceptanceCode(token, {
      ...pjCodeInput(view.contentSha256, { document: '11144477735', powersConfirmed: undefined }),
      role: '',
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).fieldErrors.document).toEqual([
      COMMERCIAL_MESSAGES.publicQuote.documentMismatch,
    ]);
  });

  it('PF com CPF gravado formatado no cadastro: o orçamento leva o normalizado e o CPF confere (ESPEC-FASE-5, D-D4)', async () => {
    const world = await quoteWorld();
    // Cadastro antigo: o CPF ficou gravado com pontuação.
    await getDb()
      .update(clients)
      .set({ document: '529.982.247-25' })
      .where(eq(clients.id, world.client.id));
    const created = await createQuote(world.ownerCtx, {
      clientUlid: world.client.ulid,
      title: 'Ensaio da Dra. Ana',
    });
    expect(created.version.contratante).toMatchObject({ kind: 'cpf', document: TEST_CPF });
    // O mesmo retrato vai para o envio; quem aceita digita o CPF (o Zod normaliza) e confere.
    const { tokens } = await sentQuote(world, {
      contratante: pfContratante(created.version.contratante.document),
    });
    const token = tokens[0] as string;
    const view = await openView(token);
    const sent = await requestAcceptanceCode(token, {
      ...pjCodeInput(view.contentSha256, {
        document: '529.982.247-25',
        powersConfirmed: undefined,
      }),
      role: '',
    });
    expect(sent.challengeUlid).toBeTruthy();
  });

  it('hash mostrado diferente do guardado responde 409 (o documento mudou)', async () => {
    const world = await quoteWorld();
    const { tokens } = await sentQuote(world);
    await expect(
      requestAcceptanceCode(tokens[0] as string, pjCodeInput('a'.repeat(64))),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('código errado conta (a transação confirma): 422 com as restantes, na 5ª trava e grava otp.locked', async () => {
    const world = await quoteWorld();
    const { tokens, quote } = await sentQuote(world);
    const token = tokens[0] as string;
    const view = await openView(token);
    const sent = await requestAcceptanceCode(token, pjCodeInput(view.contentSha256));
    const wrong = wrongCode(lastCodeTo(ANA.email));

    const first = await confirmAcceptance(token, {
      challengeUlid: sent.challengeUlid,
      code: wrong,
    }).catch((caught: unknown) => caught);
    expect(first).toBeInstanceOf(ValidationError);
    expect((first as ValidationError).fieldErrors.code).toEqual([COMMERCIAL_MESSAGES.otp.wrong(4)]);
    for (let attempt = 2; attempt <= 5; attempt += 1) {
      await confirmAcceptance(token, { challengeUlid: sent.challengeUlid, code: wrong }).catch(
        () => undefined,
      );
    }
    const [challenge] = await getDb()
      .select()
      .from(commercialOtpChallenges)
      .where(eq(commercialOtpChallenges.ulid, sent.challengeUlid));
    expect(challenge?.attempts).toBe(5);
    expect(challenge?.lockedAt).not.toBeNull();
    const types = (
      await getDb().select().from(commercialEvents).where(eq(commercialEvents.quoteId, quote.id))
    ).map((event) => event.type);
    expect(types.filter((type) => type === CommercialEventType.OtpFailed)).toHaveLength(5);
    expect(types).toContain(CommercialEventType.OtpLocked);
    const [still] = await getDb().select().from(quotes).where(eq(quotes.id, quote.id));
    expect(still?.status).toBe(QuoteStatus.Sent);
  });

  it('"Não vou seguir": quote recusado com o motivo, equipe avisada; aceitar depois responde 409', async () => {
    const world = await quoteWorld();
    const { tokens, quote } = await sentQuote(world);
    const token = tokens[0] as string;
    const view = await openView(token);
    const sent = await requestAcceptanceCode(token, pjCodeInput(view.contentSha256));

    const declined = await declineQuote(token, {
      reason: 'preco',
      note: 'Ficou acima do orçamento.',
    });
    expect(declined.message).toBe(COMMERCIAL_MESSAGES.publicQuote.declined);
    const [after] = await getDb().select().from(quotes).where(eq(quotes.id, quote.id));
    expect(after?.status).toBe(QuoteStatus.Declined);
    expect(after?.declineReason).toBe('preco');
    const [notice] = await getDb()
      .select()
      .from(notifications)
      .where(eq(notifications.type, NotificationType.QuoteDeclined));
    expect(notice).toBeDefined();

    await expect(
      confirmAcceptance(token, { challengeUlid: sent.challengeUlid, code: lastCodeTo(ANA.email) }),
    ).rejects.toBeInstanceOf(ConflictError);
    expect((await openQuoteLink(token)).state).toBe('declined');
  });

  it('"Pedir ajuste": status não muda, o evento guarda só o hash da mensagem', async () => {
    const world = await quoteWorld();
    const { tokens, quote } = await sentQuote(world);
    const message = 'Trocar a diária por meia diária, por favor.';

    const result = await requestQuoteChange(tokens[0] as string, { message });
    expect(result.message).toBe(COMMERCIAL_MESSAGES.publicQuote.changeRequested);
    const [event] = await getDb()
      .select()
      .from(commercialEvents)
      .where(
        and(
          eq(commercialEvents.quoteId, quote.id),
          eq(commercialEvents.type, CommercialEventType.QuoteChangeRequested),
        ),
      );
    expect(JSON.stringify(event?.data)).not.toContain('meia diária');
    const [notice] = await getDb()
      .select()
      .from(notifications)
      .where(eq(notifications.type, NotificationType.QuoteChangeRequested));
    expect(JSON.stringify(notice?.data)).toContain('meia diária');
    const [after] = await getDb().select().from(quotes).where(eq(quotes.id, quote.id));
    expect(after?.status).toBe(QuoteStatus.Sent);
  });

  it('"Pedir versão atualizada": só substituído ou vencido, uma vez por dia por link (429)', async () => {
    const world = await quoteWorld();
    const { tokens, quote } = await sentQuote(world);
    const token = tokens[0] as string;
    await expect(requestUpdatedQuote(token, {})).rejects.toBeInstanceOf(ConflictError);

    const draft = await reviseQuote(world.ownerCtx, { quoteUlid: quote.ulid });
    await sendDraft(world.ownerCtx, { quote, version: draft.version });
    expect((await openQuoteLink(token)).state).toBe('superseded');

    const first = await requestUpdatedQuote(token, { message: 'Ainda tenho interesse.' });
    expect(first.message).toBe(COMMERCIAL_MESSAGES.publicQuote.renewalRequested);
    const second = await requestUpdatedQuote(token, {}).catch((caught: unknown) => caught);
    expect(second).toBeInstanceOf(RateLimitedError);
    expect((second as RateLimitedError).message).toBe(
      COMMERCIAL_MESSAGES.publicQuote.renewalAlreadyToday,
    );
  });
});

describe('aceite no portal', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest();
  });

  it('client_admin aceita com o código no e-mail da conta: canal portal, sem link', async () => {
    const world = await quoteWorld();
    const { quote } = await sentQuote(world);
    const ctx = await contextFor(world.clientAdmin);

    const detail = await portalQuoteDetail(ctx, quote.ulid);
    expect(detail.canAccept).toBe(true);
    expect(JSON.stringify(detail)).not.toMatch(/token|"ip"/i);

    const sent = await requestPortalAcceptanceCode(ctx, {
      ...pjCodeInput(detail.contentSha256 as string),
      email: undefined,
      quoteUlid: quote.ulid,
    });
    const done = await acceptQuoteInPortal(ctx, {
      quoteUlid: quote.ulid,
      challengeUlid: sent.challengeUlid,
      code: lastCodeTo(world.clientAdmin.email),
    });
    const [acceptance] = await getDb()
      .select()
      .from(quoteAcceptances)
      .where(eq(quoteAcceptances.ulid, done.acceptanceUlid));
    expect(acceptance?.channel).toBe(AcceptanceChannel.Portal);
    expect(acceptance?.linkId).toBeNull();
    expect(acceptance?.portalUserId).toBe(world.clientAdmin.id);
    expect(acceptance?.signerEmail).toBe(world.clientAdmin.email.toLowerCase());
  });

  it('client_viewer do mesmo cliente não vê nem aceita (403)', async () => {
    const world = await quoteWorld();
    const { quote } = await sentQuote(world);
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [world.client] });
    const ctx = await contextFor(viewer);
    await expect(portalQuoteDetail(ctx, quote.ulid)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      requestPortalAcceptanceCode(ctx, { ...pjCodeInput('a'.repeat(64)), quoteUlid: quote.ulid }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('a agência não usa o caminho do portal', async () => {
    const world = await quoteWorld();
    const { quote } = await draftQuote(world.client.id).then(async (draft) => {
      await sendDraft(world.ownerCtx, draft);
      return draft;
    });
    await expect(portalQuoteDetail(world.ownerCtx, quote.ulid)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });
});
