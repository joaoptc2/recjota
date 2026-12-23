import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import {
  approvals,
  clients,
  financeEntries,
  financePayments,
  galleries,
  gallerySubmissions,
  posts,
  quotes,
} from '@/server/db/schema';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import {
  confirmAcceptance,
  openQuoteLink,
  requestAcceptanceCode,
} from '@/server/modules/commercial/public-quote';
import { registerPayment } from '@/server/modules/finance/payments';
import { enterGallery } from '@/server/modules/galleries/access';
import { setSelected, submitSelection } from '@/server/modules/galleries/actions/selection';
import { eraseClient } from '@/server/modules/lgpd/erase';
import { RoleName } from '@/shared/enums';
import { approvalScenario, readyPost } from '../../helpers/approvals';
import { contextFor, TEST_META } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createClient,
  createGallery,
  createGalleryItem,
  createGalleryReviewer,
  createUser,
} from '../../helpers/factories';
import { createFinanceAccount, createFinanceEntry } from '../../helpers/finance';
import { paymentInput } from '../../helpers/finance-core';
import { holdLock, settle, sqlState, waitForLockWaiters } from '../../helpers/locks';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import { ANA, lastCodeTo, pjCodeInput, quoteWorld, sentQuote } from '../../helpers/quote-flow';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Ordem das travas da exclusão definitiva (ARQUITETURA §30 e §21): as linhas do cliente que os
 * casos de uso travam (o post primeiro) antes da linha do cliente. Cada teste enfileira as
 * transações numa ordem exata — uma conexão à parte segura uma trava e `waitForLockWaiters` espera
 * os casos de uso pararem nela — e confere que nenhum cai em impasse (`40P01`).
 */

setupTemporaryStorage('rj-erase-locks-');

describe('exclusão definitiva: ordem das travas', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it('exclusão × "Enviar para aprovação" do mesmo cliente ao mesmo tempo: sem impasse; o cliente sai e o envio que chegou depois recebe "não existe" (o post antes do cliente, a ordem dos casos de uso)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id, { caption: 'Post da corrida' });
    if (s.approver === undefined) {
      throw new Error('cenário sem aprovador');
    }
    // Segura o aprovador (usuário do portal só deste cliente): a exclusão para nele, já com o
    // que travou antes; o envio chega e trava o post, depois grava o pedido (que aponta para o
    // cliente).
    const hold = await holdLock('select id from users where id = $1 for update', [s.approver.id]);
    const erase = settle(eraseClient(s.client.id, { causerId: null }));
    await waitForLockWaiters(1);
    const submit = settle(
      submitPostForApproval(
        s.ctx.gestor,
        { postUlid: post.ulid },
        new Date('2026-03-10T15:00:00Z'),
      ),
    );
    await waitForLockWaiters(2);
    await hold.release();
    const [erased, submitted] = await Promise.all([erase, submit]);

    for (const result of [erased, submitted]) {
      if (!result.ok) {
        expect(sqlState(result.error), String(result.error)).not.toBe('40P01');
      }
    }
    expect(erased.ok, String(!erased.ok && erased.error)).toBe(true);
    expect(submitted).toMatchObject({ ok: false, error: { status: 404 } });
    const db = getDb();
    expect(await db.select().from(clients).where(eq(clients.id, s.client.id))).toEqual([]);
    expect(await db.select().from(posts).where(eq(posts.id, post.id))).toEqual([]);
    expect(await db.select().from(approvals)).toEqual([]);
  });

  it('exclusão × "Enviar escolha" da galeria do mesmo cliente ao mesmo tempo: sem impasse; o cliente sai e o envio que chegou depois recebe "não existe" (a galeria antes do cliente, a ordem dos casos de uso das galerias — ESPEC A.14)', async () => {
    const s = await approvalScenario();
    if (s.approver === undefined) {
      throw new Error('cenário sem aprovador');
    }
    const gallery = await createGallery({
      clientId: s.client.id,
      state: 'published',
      includedCount: null,
    });
    const item = await createGalleryItem({ gallery });
    const { token } = await createGalleryReviewer({ gallery });
    const entered = await enterGallery(token as string, {}, { meta: TEST_META });
    if (entered.kind !== 'entered') throw new Error('deveria entrar');
    const access = {
      kind: 'link' as const,
      token: token as string,
      sessionValue: entered.cookie.value,
    };
    const selected = await setSelected(access, { itemUlid: item.ulid, selected: 'on' });

    // A exclusão para no aprovador (usuário só deste cliente) já com as linhas do cliente e o
    // cliente travados; o envio chega e trava a galeria, depois grava o comprovante (que aponta
    // para o cliente). Sem a galeria na ordem da exclusão, o envio segurava a galeria esperando o
    // cliente e a exclusão esperava a galeria para apagá-la: 40P01.
    const hold = await holdLock('select id from users where id = $1 for update', [s.approver.id]);
    const erase = settle(eraseClient(s.client.id, { causerId: null }));
    await waitForLockWaiters(1);
    const submit = settle(
      submitSelection(
        access,
        {
          expectedSelectionVersion: String(selected.summary.selectionVersion),
          acknowledgeExtras: '',
        },
        { meta: TEST_META },
      ),
    );
    await waitForLockWaiters(2);
    await hold.release();
    const [erased, submitted] = await Promise.all([erase, submit]);

    for (const result of [erased, submitted]) {
      if (!result.ok) {
        expect(sqlState(result.error), String(result.error)).not.toBe('40P01');
      }
    }
    expect(erased.ok, String(!erased.ok && erased.error)).toBe(true);
    expect(submitted).toMatchObject({ ok: false, error: { status: 404 } });
    const db = getDb();
    expect(await db.select().from(clients).where(eq(clients.id, s.client.id))).toEqual([]);
    expect(await db.select().from(galleries).where(eq(galleries.id, gallery.id))).toEqual([]);
    expect(await db.select().from(gallerySubmissions)).toEqual([]);
  });
  it('exclusão × aceite do orçamento do mesmo cliente ao mesmo tempo: sem impasse; o cliente sai e o aceite que chegou depois não grava (os orçamentos e contratos antes do cliente — ESPEC A.14, passo C9)', async () => {
    const world = await quoteWorld();
    const sent = await sentQuote(world);
    const token = sent.tokens[0] as string;
    const opened = await openQuoteLink(token);
    if (opened.state !== 'open') throw new Error('link deveria abrir');
    const code = await requestAcceptanceCode(token, pjCodeInput(opened.view.contentSha256));

    // A exclusão para na pessoa do portal (só deste cliente) já com os orçamentos e o cliente
    // travados; o aceite chega e para no orçamento. Sem os orçamentos na ordem da exclusão, o
    // aceite travava o orçamento e esperava o cliente (o aceite aponta para ele), e a exclusão
    // esperava o orçamento para apagá-lo: 40P01.
    const hold = await holdLock('select id from users where id = $1 for update', [
      world.clientAdmin.id,
    ]);
    const erase = settle(eraseClient(world.client.id, { causerId: null }));
    await waitForLockWaiters(1);
    const accept = settle(
      confirmAcceptance(token, { challengeUlid: code.challengeUlid, code: lastCodeTo(ANA.email) }),
    );
    await waitForLockWaiters(2);
    await hold.release();
    const [erased, accepted] = await Promise.all([erase, accept]);

    for (const result of [erased, accepted]) {
      if (!result.ok) {
        expect(sqlState(result.error), String(result.error)).not.toBe('40P01');
      }
    }
    expect(erased.ok, String(!erased.ok && erased.error)).toBe(true);
    expect(accepted.ok).toBe(false);
    const db = getDb();
    expect(await db.select().from(clients).where(eq(clients.id, world.client.id))).toEqual([]);
    expect(await db.select().from(quotes).where(eq(quotes.id, sent.quote.id))).toEqual([]);
  });

  // F4-8: o aceite sem contrato grava os títulos a receber na mesma transação (o orçamento travado,
  // depois a numeração e o título, que aponta para o cliente). A exclusão que chega no meio espera
  // no orçamento e, quando segue, leva os títulos junto (as linhas do financeiro antes do cliente).
  it('aceite que vira cobrança × exclusão do mesmo cliente ao mesmo tempo: sem impasse; o aceite grava os títulos e a exclusão leva tudo (F4-8)', async () => {
    const world = await quoteWorld();
    const sent = await sentQuote(world, { contractRequired: false });
    const token = sent.tokens[0] as string;
    const opened = await openQuoteLink(token);
    if (opened.state !== 'open') throw new Error('link deveria abrir');
    const code = await requestAcceptanceCode(token, pjCodeInput(opened.view.contentSha256));

    // A numeração dos títulos travada: o aceite para nela já com o orçamento travado.
    const hold = await holdLock('lock table document_sequences in exclusive mode');
    const accept = settle(
      confirmAcceptance(token, { challengeUlid: code.challengeUlid, code: lastCodeTo(ANA.email) }),
    );
    await waitForLockWaiters(1);
    // A exclusão chega e para no orçamento (antes de travar o cliente).
    const erase = settle(eraseClient(world.client.id, { causerId: null }));
    await waitForLockWaiters(2);
    await hold.release();
    const [accepted, erased] = await Promise.all([accept, erase]);

    for (const result of [accepted, erased]) {
      if (!result.ok) {
        expect(sqlState(result.error), String(result.error)).not.toBe('40P01');
      }
    }
    expect(accepted.ok, String(!accepted.ok && accepted.error)).toBe(true);
    expect(erased.ok, String(!erased.ok && erased.error)).toBe(true);
    const db = getDb();
    expect(await db.select().from(clients).where(eq(clients.id, world.client.id))).toEqual([]);
    expect(await db.select().from(quotes).where(eq(quotes.id, sent.quote.id))).toEqual([]);
    expect(
      await db.select().from(financeEntries).where(eq(financeEntries.clientId, world.client.id)),
    ).toEqual([]);
  });

  it('exclusão × "Registrar recebimento" do mesmo cliente ao mesmo tempo: sem impasse; o cliente sai e o recebimento que chegou depois recebe "não existe" (os títulos antes do cliente — ESPEC A.14 e H.9, passo F4-9)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const client = await createClient({ name: 'Clínica Corrida' });
    const portal = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    const entry = await createFinanceEntry({ clientId: client.id });
    const account = await createFinanceAccount();

    // A exclusão para na pessoa do portal (só deste cliente) já com os títulos e o cliente
    // travados; o recebimento chega e para no título. Sem os títulos na ordem da exclusão, o
    // recebimento travava o título e a exclusão esperava por ele para apagá-lo depois de travar o
    // cliente: a ordem inversa da dos casos de uso do financeiro.
    const hold = await holdLock('select id from users where id = $1 for update', [portal.id]);
    const erase = settle(eraseClient(client.id, { causerId: null }));
    await waitForLockWaiters(1);
    const pay = settle(registerPayment(ctx, paymentInput(entry, account)));
    await waitForLockWaiters(2);
    await hold.release();
    const [erased, paid] = await Promise.all([erase, pay]);

    for (const result of [erased, paid]) {
      if (!result.ok) {
        expect(sqlState(result.error), String(result.error)).not.toBe('40P01');
      }
    }
    expect(erased.ok, String(!erased.ok && erased.error)).toBe(true);
    expect(paid).toMatchObject({ ok: false, error: { status: 404 } });
    const db = getDb();
    expect(await db.select().from(clients).where(eq(clients.id, client.id))).toEqual([]);
    // O título em aberto, sem recebimento nem nota, saiu com o cliente; nenhum recebimento ficou.
    expect(await db.select().from(financeEntries).where(eq(financeEntries.id, entry.id))).toEqual(
      [],
    );
    expect(await db.select().from(financePayments)).toEqual([]);
  });
});
