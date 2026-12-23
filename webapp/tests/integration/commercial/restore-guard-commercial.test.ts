import { and, eq, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { systemContext } from '@/server/authz/context';
import { getDb } from '@/server/db/client';
import { commercialEvents, commercialLinks, documentSequences, quotes } from '@/server/db/schema';
import { ForbiddenError } from '@/server/lib/errors';
import { type CliIo, EXIT, runCli } from '@/server/modules/cli/commands';
import { applyCommercialRestore, clearRestoreAttention } from '@/server/modules/commercial/restore';
import { currentDatabaseIsEmpty } from '@/server/modules/publishing/restore-guard';
import { readRestoreList } from '@/server/modules/publishing/restore-list';
import {
  CommercialEventType,
  CommercialLinkRevokedReason,
  DocumentSequenceScope,
} from '@/shared/enums';
import { COMMERCIAL_RESTORE_TEXT } from '@/shared/rules/commercial/restore';
import { formatDocumentNumber } from '@/shared/rules/document-number';
import { parseRestorePoint } from '@/shared/rules/restore-guard';
import { contextFor } from '../../helpers/auth';
import { createLead } from '../../helpers/commercial';
import { acceptedQuote, contractWorld } from '../../helpers/contract-flow';
import { resetDb, resetRedis } from '../../helpers/db';
import { captureLogger } from '../../helpers/log-capture';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * O comercial na guarda de restauração (ESPEC-FASES-2-4, A.15 e G.9; passo C9): o
 * `posts:before-restore` guarda a numeração e os orçamentos aceitos/contratos assinados depois do
 * ponto; o `posts:after-restore` sobe a numeração (com a auditoria dos números pulados), revoga
 * todos os links comerciais válidos, marca os documentos para conferência e imprime "Reenvie ou
 * confira"; "Conferi o comprovante" tira a marca (owner/admin); o `posts:laravel-rollback` avisa
 * que o comercial não existe no Laravel; `currentDatabaseIsEmpty` olha também os contatos.
 */

setupTemporaryStorage('rj-comercial-guarda-');

function cli(now: Date) {
  const out: string[] = [];
  const err: string[] = [];
  const log = captureLogger();
  return {
    out,
    err,
    run: (...argv: string[]) =>
      runCli(
        argv,
        { out: (t) => out.push(t), err: (t) => err.push(t), ask: null } satisfies CliIo,
        { now: () => now, logger: log.logger },
      ),
  };
}

/** O `--desde` "AAAA-MM-DD HH:MM" (UTC) de algumas horas atrás. */
function desdeHoursAgo(now: Date, hours: number): string {
  const iso = new Date(now.getTime() - hours * 60 * 60 * 1000).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

describe('guarda de restauração: comercial', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it('before-restore guarda numeração e aceite; after-restore sobe a numeração com auditoria, revoga os links, marca o orçamento e imprime "Reenvie ou confira"; a lista repetida não duplica', async () => {
    const world = await contractWorld();
    const quote = await acceptedQuote(world);
    const now = new Date();
    const desde = desdeHoursAgo(now, 2);
    const [row] = await getDb().select().from(quotes).where(eq(quotes.id, quote.id));
    const year = Number(row?.numberYear);
    const seq = Number(row?.numberSeq);
    const number = formatDocumentNumber(DocumentSequenceScope.Quote, year, seq);

    const before = cli(now);
    expect(
      await before.run('posts:before-restore', `--desde=${desde}`),
      before.err.join('\n'),
    ).toBe(EXIT.ok);
    const printed = before.out.join('\n');
    expect(printed).toContain(
      `${COMMERCIAL_RESTORE_TEXT.beforeHeading} ${COMMERCIAL_RESTORE_TEXT.acceptedQuotes(1)}`,
    );
    expect(printed).toContain(quote.ulid);
    expect(printed).toContain(COMMERCIAL_RESTORE_TEXT.sequences(1));
    // A mesma lista de novo (o banco ainda não voltou): soma sem duplicar.
    expect(await cli(now).run('posts:before-restore', `--desde=${desde}`)).toBe(EXIT.ok);
    const point = parseRestorePoint(desde, now);
    if (point === null) throw new Error('ponto inválido');
    const stored = await readRestoreList(point, now);
    if (stored.kind !== 'ok') throw new Error(`lista: ${stored.kind}`);
    expect(stored.list.commercial?.acceptedQuotes).toEqual([quote.ulid]);
    expect(stored.list.sequences).toEqual([
      { scope: DocumentSequenceScope.Quote, year, last: seq },
    ]);

    // "Restaura": a numeração volta para trás do número já usado.
    await getDb()
      .update(documentSequences)
      .set({ lastValue: 0 })
      .where(eq(documentSequences.scope, DocumentSequenceScope.Quote));
    const validBefore = await getDb()
      .select({ id: commercialLinks.id })
      .from(commercialLinks)
      .where(isNull(commercialLinks.revokedAt));

    const after = cli(now);
    expect(await after.run('posts:after-restore', `--desde=${desde}`), after.err.join('\n')).toBe(
      EXIT.ok,
    );
    const applied = after.out.join('\n');
    expect(applied).toContain(`Números ${number} de orçamento pulados pela restauração`);
    expect(applied).toContain(`Reenvie ou confira: ${number}`);
    expect(applied).toContain(COMMERCIAL_RESTORE_TEXT.marked(1));

    const [sequence] = await getDb()
      .select()
      .from(documentSequences)
      .where(
        and(
          eq(documentSequences.scope, DocumentSequenceScope.Quote),
          eq(documentSequences.year, year),
        ),
      );
    expect(sequence?.lastValue).toBe(seq);
    const links = await getDb().select().from(commercialLinks);
    expect(links.filter((link) => link.revokedAt === null)).toEqual([]);
    const revokedByRestore = links.filter(
      (link) => link.revokedReason === CommercialLinkRevokedReason.Restore,
    );
    expect(revokedByRestore).toHaveLength(validBefore.length);
    const [marked] = await getDb().select().from(quotes).where(eq(quotes.id, quote.id));
    expect(marked?.restoreAttentionAt).not.toBeNull();
    const attention = await getDb()
      .select()
      .from(commercialEvents)
      .where(eq(commercialEvents.type, CommercialEventType.RestoreAttention));
    expect(attention).toHaveLength(1);

    // "Conferi o comprovante": só owner/admin; a segunda vez não muda nada.
    await expect(
      clearRestoreAttention(await contextFor(world.clientAdmin), {
        kind: 'quote',
        ulid: quote.ulid,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(
      await clearRestoreAttention(world.ownerCtx, { kind: 'quote', ulid: quote.ulid }),
    ).toEqual({ message: COMMERCIAL_RESTORE_TEXT.cleared, cleared: true });
    expect(
      await clearRestoreAttention(world.ownerCtx, { kind: 'quote', ulid: quote.ulid }),
    ).toEqual({ message: COMMERCIAL_RESTORE_TEXT.notMarked, cleared: false });
    const cleared = await getDb()
      .select()
      .from(commercialEvents)
      .where(eq(commercialEvents.type, CommercialEventType.RestoreCleared));
    expect(cleared).toHaveLength(1);
  });

  it('a lista sem as seções do comercial (anterior à Fase 3) não faz nada; o documento que não existe no banco restaurado sai como "não existe"', async () => {
    const empty = await applyCommercialRestore({}, '2026-01-01 08:00 UTC', new Date());
    expect(empty).toEqual({ sequencesRaised: [], linksRevoked: 0, marked: [], missing: [] });
    const ghost = '01JZZZZZZZZZZZZZZZZZZZZZZZ';
    const missing = await applyCommercialRestore(
      { commercial: { acceptedQuotes: [ghost], signedContracts: [] } },
      '2026-01-01 08:00 UTC',
      new Date(),
    );
    expect(missing.missing).toEqual([ghost]);
  });

  it('laravel-rollback avisa que orçamentos e contratos não existem no Laravel', async () => {
    const world = await contractWorld();
    await acceptedQuote(world);
    const rollback = cli(new Date());
    await rollback.run('posts:laravel-rollback');
    expect(rollback.out.join('\n')).toContain(COMMERCIAL_RESTORE_TEXT.laravelRollback(1, 0));
  });

  it('currentDatabaseIsEmpty: um contato do comercial basta para o banco não ser "vazio"', async () => {
    expect(await currentDatabaseIsEmpty(systemContext())).toBe(true);
    await createLead();
    expect(await currentDatabaseIsEmpty(systemContext())).toBe(false);
  });
});
