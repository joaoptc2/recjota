import { eq } from 'drizzle-orm';
import pg from 'pg';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { quoteAcceptances } from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import {
  confirmSignature,
  openContractLink,
  requestSignatureCode,
} from '@/server/modules/commercial/public-contract';
import {
  confirmAcceptance,
  openQuoteLink,
  requestAcceptanceCode,
} from '@/server/modules/commercial/public-quote';
import { SignerParty, SignerStatus } from '@/shared/enums';
import { TEST_CPF } from '../../helpers/commercial';
import {
  contractRow,
  contractWorld,
  sentContract,
  signAsAgency,
  signersOf,
  versionRow,
} from '../../helpers/contract-flow';
import { resetDb, resetRedis } from '../../helpers/db';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { holdLock, lockWaiters, settle, sqlState, waitForLockWaiters } from '../../helpers/locks';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import { ANA, lastCodeTo, pjCodeInput, quoteWorld, sentQuote } from '../../helpers/quote-flow';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * A ordem global das travas começa pelo orçamento (C15-06, passo C16): o aceite e a assinatura
 * pegam `FOR NO KEY UPDATE` na linha de `quotes` antes da versão, do contrato e do link. A revisão
 * tirou essa trava de `lockQuote` e os testes de corrida (quase todos sequenciais) continuaram
 * passando. Aqui uma conexão de fora segura a linha do orçamento como faria um concorrente no meio
 * da transação (nova versão, cancelamento, rotina de vencimento, exclusão LGPD — todos travam o
 * orçamento primeiro): o aceite e a assinatura ficam parados na trava (`pg_stat_activity`,
 * `wait_event_type = 'Lock'`) até ela sair, e só então gravam — e, parados ali, ainda não travaram
 * a versão nem o contrato (uma terceira conexão consegue `FOR NO KEY UPDATE NOWAIT` neles). Sem a
 * trava do orçamento primeiro, eles travariam a versão e só depois esbarrariam no orçamento (o
 * gatilho da cabeça da trilha atualiza a linha do documento a cada evento): ordem invertida, o
 * caminho do deadlock com quem trava orçamento → versão.
 */

setupTemporaryStorage('rj-c16-travas-');

const HOLD_QUOTE = 'select id from quotes where id = $1 for no key update';

/** Uma terceira conexão consegue travar a linha agora, sem esperar? (`null` = conseguiu.) */
async function probeNoWait(
  table: 'quote_versions' | 'contracts',
  id: number,
): Promise<string | null> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query('begin');
    await client.query(`select id from ${table} where id = $1 for no key update nowait`, [id]);
    return null;
  } catch (error) {
    return sqlState(error) ?? 'erro';
  } finally {
    await client.query('rollback').catch(() => undefined);
    await client.end();
  }
}

describe('ordem das travas: o orçamento primeiro', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest({ headers: { 'x-forwarded-for': '203.0.113.51', 'user-agent': 'Vitest' } });
  });

  it('o aceite pelo link espera a trava do orçamento e só grava depois que ela sai', async () => {
    const world = await quoteWorld();
    const sent = await sentQuote(world);
    const token = sent.tokens[0] as string;
    const opened = await openQuoteLink(token);
    if (opened.state !== 'open') {
      throw new Error(`link não abriu: ${opened.state}`);
    }
    const code = await requestAcceptanceCode(token, pjCodeInput(opened.view.contentSha256));

    const held = await holdLock(HOLD_QUOTE, [sent.quote.id]);
    let pending: ReturnType<typeof settle<Awaited<ReturnType<typeof confirmAcceptance>>>>;
    try {
      pending = settle(
        confirmAcceptance(token, {
          challengeUlid: code.challengeUlid,
          code: lastCodeTo(ANA.email),
        }),
      );
      await waitForLockWaiters(1, 5_000);
      // Parado na trava do orçamento, o aceite ainda não travou a versão.
      expect(await probeNoWait('quote_versions', sent.version.id)).toBeNull();
      const meanwhile = await getDb()
        .select({ id: quoteAcceptances.id })
        .from(quoteAcceptances)
        .where(eq(quoteAcceptances.quoteId, sent.quote.id));
      expect(meanwhile).toHaveLength(0);
    } finally {
      await held.release();
    }
    const result = await pending;
    expect(result.ok, result.ok ? '' : String(result.error)).toBe(true);
    expect(await lockWaiters()).toBe(0);
    const accepted = await getDb()
      .select({ id: quoteAcceptances.id })
      .from(quoteAcceptances)
      .where(eq(quoteAcceptances.quoteId, sent.quote.id));
    expect(accepted).toHaveLength(1);
  });

  it('a assinatura do contratante pelo link espera a trava do orçamento e só grava depois que ela sai', async () => {
    const world = await contractWorld();
    const contract = await sentContract(world);
    const agency = await signAsAgency(world, contract.contractUlid);
    const opened = await openContractLink(agency.token);
    if (opened.state !== 'open') {
      throw new Error(`link não abriu: ${opened.state}`);
    }
    const sentCode = await requestSignatureCode(agency.token, {
      documentConfirm: TEST_CPF,
      readConfirmed: true,
      esignConfirmed: true,
      contentSha256: opened.view.contentSha256,
    });
    const { quoteId, id: contractId } = await contractRow(contract.contractUlid);

    const held = await holdLock(HOLD_QUOTE, [quoteId]);
    let pending: ReturnType<typeof settle<Awaited<ReturnType<typeof confirmSignature>>>>;
    try {
      pending = settle(
        confirmSignature(agency.token, {
          challengeUlid: sentCode.challengeUlid,
          code: lastCodeTo(ANA.email),
        }),
      );
      await waitForLockWaiters(1, 5_000);
      // Parada na trava do orçamento, a assinatura ainda não travou o contrato.
      expect(await probeNoWait('contracts', contractId)).toBeNull();
    } finally {
      await held.release();
    }
    const result = await pending;
    expect(result.ok, result.ok ? '' : String(result.error)).toBe(true);
    const version = await versionRow(contract.versionUlid);
    const contratante = (await signersOf(version.id)).find(
      (row) => row.party === SignerParty.Contratante,
    );
    expect(contratante?.status).toBe(SignerStatus.Signed);
  });
});
