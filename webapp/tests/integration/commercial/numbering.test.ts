import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, type Transaction, withTransaction } from '@/server/db/client';
import * as schema from '@/server/db/schema';
import { quotes } from '@/server/db/schema';
import {
  nextDocumentNumber,
  peekNextDocumentNumber,
  readSequences,
  setSequenceFloor,
} from '@/server/lib/document-sequences';
import { getEnv } from '@/server/lib/env';
import {
  allocateDocumentNumber,
  documentNumberOf,
  previewDocumentNumber,
} from '@/server/modules/commercial/numbering';
import { agencyYear } from '@/shared/rules/agency-time';
import { createQuote } from '../../helpers/commercial';
import { resetDb } from '../../helpers/db';

/**
 * Numeração anual sem buraco (ESPEC-FASES-2-4, A.8; passo C2): `document_sequences` com
 * `INSERT … ON CONFLICT … RETURNING`, o ano da agência (Recife) no relógio do banco.
 */

/**
 * Um pool só deste teste, com conexões para 20 transações de uma vez (o do app tem 10). Fechado no
 * fim do próprio teste: o banco do processo é apagado no fim do arquivo, e uma conexão ainda aberta
 * viraria erro sem ouvinte.
 */
async function withConcurrentDb<T>(
  run: (db: ReturnType<typeof drizzle<typeof schema>>) => Promise<T>,
): Promise<T> {
  const pool = new pg.Pool({ connectionString: getEnv().DATABASE_URL, max: 22 });
  pool.on('error', () => {});
  try {
    return await run(drizzle({ client: pool, schema }));
  } finally {
    await pool.end();
  }
}

describe('numeração anual dos documentos (document_sequences)', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('20 envios simultâneos recebem 1..20, sem buraco e sem repetir', async () => {
    const results = await withConcurrentDb((db) =>
      Promise.all(
        Array.from({ length: 20 }, () =>
          db.transaction(async (tx) => {
            const allocated = await allocateDocumentNumber(tx as unknown as Transaction, 'quote');
            // Segura a trava da linha um pouco: as outras 19 esperam na fila, como no envio real.
            await tx.execute(sql`select pg_sleep(0.01)`);
            return allocated;
          }),
        ),
      ),
    );

    const year = agencyYear(new Date());
    expect(results.every((result) => result.year === year)).toBe(true);
    expect(results.map((result) => result.seq).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 20 }, (_, index) => index + 1),
    );
    expect(new Set(results.map((result) => result.number)).size).toBe(20);
    expect(results.map((r) => r.number)).toContain(`${year}/001`);
    expect(await readSequences(getDb())).toEqual([{ scope: 'quote', year, last: 20 }]);
  });

  it('rollback não gasta o número: a transação seguinte recebe o mesmo', async () => {
    const first = await withTransaction((tx) => allocateDocumentNumber(tx, 'quote'));
    expect(first.seq).toBe(1);

    await expect(
      withTransaction(async (tx) => {
        const lost = await allocateDocumentNumber(tx, 'quote');
        expect(lost.seq).toBe(2);
        throw new Error('o envio falhou depois do número');
      }),
    ).rejects.toThrow('o envio falhou depois do número');

    const next = await withTransaction((tx) => allocateDocumentNumber(tx, 'quote'));
    expect(next.seq).toBe(2);
  });

  it('escopos contam separados: orçamento e contrato começam em 1', async () => {
    const quote = await withTransaction((tx) => allocateDocumentNumber(tx, 'quote'));
    const contract = await withTransaction((tx) => allocateDocumentNumber(tx, 'contract'));
    const receivable = await withTransaction((tx) => nextDocumentNumber(tx, 'receivable'));
    expect([quote.seq, contract.seq, receivable.seq]).toEqual([1, 1, 1]);
    await expect(
      withTransaction((tx) => allocateDocumentNumber(tx, 'receivable' as 'quote')),
    ).rejects.toThrow(RangeError);
  });

  it('piso configurável: o próximo passa a ser o informado e nunca desce', async () => {
    const year = agencyYear(new Date());
    expect(await setSequenceFloor(getDb(), 'quote', year, 112)).toBe(111);
    expect((await previewDocumentNumber(getDb(), 'quote')).number).toBe(`${year}/112`);

    const allocated = await withTransaction((tx) => allocateDocumentNumber(tx, 'quote'));
    expect(allocated.number).toBe(`${year}/112`);

    // Piso menor que o já entregue não volta o contador.
    expect(await setSequenceFloor(getDb(), 'quote', year, 50)).toBe(112);
    expect((await peekNextDocumentNumber(getDb(), 'quote')).seq).toBe(113);

    await expect(setSequenceFloor(getDb(), 'quote', year, 0)).rejects.toThrow(RangeError);
    await expect(setSequenceFloor(getDb(), 'quote', 1999, 5)).rejects.toThrow(RangeError);
  });

  it('a prévia não gasta: duas prévias seguidas dão o mesmo número', async () => {
    const a = await previewDocumentNumber(getDb(), 'contract');
    const b = await previewDocumentNumber(getDb(), 'contract');
    expect(a).toEqual(b);
    expect(a.seq).toBe(1);
    expect(await readSequences(getDb())).toEqual([]);
  });

  it('virada do ano no horário de Recife, não em UTC', async () => {
    // 31/12/2026 23:59:59 em Recife (UTC-3) = 01/01/2027 02:59:59 UTC: ainda é 2026.
    const lastSecond = new Date('2027-01-01T02:59:59Z');
    const midnight = new Date('2027-01-01T03:00:00Z');

    const a = await withTransaction((tx) =>
      allocateDocumentNumber(tx, 'quote', { at: lastSecond }),
    );
    const b = await withTransaction((tx) =>
      allocateDocumentNumber(tx, 'quote', { at: lastSecond }),
    );
    const c = await withTransaction((tx) => allocateDocumentNumber(tx, 'quote', { at: midnight }));

    expect([a.number, b.number]).toEqual(['2026/001', '2026/002']);
    expect(c.number).toBe('2027/001');
    expect(await readSequences(getDb())).toEqual([
      { scope: 'quote', year: 2026, last: 2 },
      { scope: 'quote', year: 2027, last: 1 },
    ]);
  });

  it('o índice único do orçamento é a rede de segurança contra número repetido', async () => {
    await createQuote({ numberYear: 2026, numberSeq: 7 });
    const duplicate = await createQuote().then((quote) =>
      getDb()
        .update(quotes)
        .set({ numberYear: 2026, numberSeq: 7 })
        .where(sql`${quotes.id} = ${quote.id}`)
        .then(
          () => null,
          (error: unknown) => error,
        ),
    );
    expect(
      String((duplicate as { cause?: { code?: string } })?.cause?.code ?? duplicate),
    ).toContain('23505');
    expect(documentNumberOf('quote', { numberYear: 2026, numberSeq: 7 })).toBe('2026/007');
    expect(documentNumberOf('quote', { numberYear: null, numberSeq: null })).toBeNull();
  });
});
