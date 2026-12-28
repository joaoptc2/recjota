import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, withTransaction } from '@/server/db/client';
import { ConflictError } from '@/server/lib/errors';
import {
  appendCommercialEvent,
  listCommercialEvents,
  quoteDocumentKey,
  verifyCommercialTrail,
} from '@/server/modules/commercial/events';
import { createSentQuote } from '../../helpers/commercial';
import { resetDb } from '../../helpers/db';

/**
 * Trilha encadeada do comercial (ESPEC-FASES-2-4, A.6 e G.5; passo C2): cada evento guarda o hash
 * do anterior; a hora vem do banco; o autor (FK) fica fora do hash, o IP e o navegador entram.
 */

describe('trilha do comercial (commercial_events)', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('encadeia os eventos e a conferência passa, inclusive com a âncora do aceite', async () => {
    const { quote } = await createSentQuote();
    const documentKey = quoteDocumentKey(quote.ulid);
    const first = await withTransaction((tx) =>
      appendCommercialEvent(tx, {
        documentKey,
        type: 'quote.sent',
        actor: { kind: 'user', label: 'Marina (agência)' },
        data: { version: 1 },
        refs: { quoteId: quote.id },
      }),
    );
    const second = await withTransaction((tx) =>
      appendCommercialEvent(tx, {
        documentKey,
        type: 'quote.accepted',
        actor: { kind: 'signer', label: 'Ana Souza (link)' },
        ip: '203.0.113.7',
        userAgent: 'Mozilla/5.0 (teste)',
        data: { email: 'a•••@clinica.test' },
        refs: { quoteId: quote.id },
      }),
    );

    expect([first.seq, second.seq]).toEqual([1, 2]);
    expect(first.prevHash).toBeNull();
    expect(second.prevHash).toBe(first.hash);
    expect(
      await verifyCommercialTrail(getDb(), documentKey, [{ hash: second.hash, seq: 2 }]),
    ).toEqual({
      ok: true,
      length: 2,
      lastHash: second.hash,
    });
    expect((await listCommercialEvents(getDb(), documentKey)).map((row) => row.type)).toEqual([
      'quote.sent',
      'quote.accepted',
    ]);
  });

  it('a âncora de um evento que sumiu quebra a conferência', async () => {
    const { quote } = await createSentQuote();
    const documentKey = quoteDocumentKey(quote.ulid);
    await withTransaction((tx) =>
      appendCommercialEvent(tx, {
        documentKey,
        type: 'quote.sent',
        actor: { kind: 'system', label: 'Sistema' },
        refs: { quoteId: quote.id },
      }),
    );
    expect(
      await verifyCommercialTrail(getDb(), documentKey, [{ hash: 'f'.repeat(64) }]),
    ).toMatchObject({
      ok: false,
      reason: 'anchor',
    });
  });

  it('dois eventos no mesmo seq: o segundo recebe 409 com o texto da trilha', async () => {
    const { quote } = await createSentQuote();
    const documentKey = quoteDocumentKey(quote.ulid);
    const append = () =>
      withTransaction(async (tx) => {
        // Sem a trava do documento (o caso de uso sempre trava antes): as duas leem o mesmo último
        // seq. A primeira segura a transação aberta depois de gravar; a segunda, ao gravar o mesmo
        // seq, espera o índice único e recebe a violação quando a primeira confirma.
        const row = await appendCommercialEvent(tx, {
          documentKey,
          type: 'quote.link_opened',
          actor: { kind: 'system', label: 'Sistema' },
          refs: { quoteId: quote.id },
        });
        await tx.execute(sql`select pg_sleep(0.3)`);
        return row;
      });
    const results = await Promise.allSettled([append(), append()]);
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(results.some((result) => result.status === 'fulfilled')).toBe(true);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);
    expect((await listCommercialEvents(getDb(), documentKey)).map((row) => row.seq)).toEqual([1]);
  });
});
