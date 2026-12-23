import { eq, sql } from 'drizzle-orm';
import { hashPassword } from '@/server/auth/password';
import { closeDb, getDb } from '@/server/db/client';
import { contracts, contractVersions, quotes } from '@/server/db/schema';
import { DEMO_PASSWORD } from '@/server/db/seed';
import { closeQueues } from '@/server/jobs/queues';
import { ContractStatus, ContractVersionStatus, RoleName } from '@/shared/enums';
import { createContract, createQuoteAcceptance, createSentQuote } from '../helpers/commercial';
import { createClient, createUser } from '../helpers/factories';

/**
 * Dados do e2e do passo C12 (tests/e2e/comercial-painel-galeria.spec.ts): um cliente só do teste,
 * um gestor vinculado só a ele (o bloco "Comercial" do painel mostra só o que é dele), um orçamento
 * enviado esperando o aceite e um contrato assinado com o pacote mensal (25 fotos, R$ 40,00 a
 * extra) — o que a "Nova galeria" oferece como "Usar o combinado do contrato". Roda fora do Next,
 * com o tsx e o hook do `server-only` (como o tests/e2e/seed-quote.ts), contra o banco do e2e.
 * Imprime em JSON o e-mail do gestor, o cliente e o orçamento (só para o spec).
 *
 * Uso: tsx --import ./scripts/server-only-hook.mjs tests/e2e/seed-c12.ts <tag>
 */

const NUMBER_YEAR = 2026;
const SEQ_FLOOR = 60_000;

async function main(): Promise<void> {
  const [tag] = process.argv.slice(2);
  if (tag === undefined || !/^[a-z0-9-]{4,40}$/.test(tag)) {
    throw new Error('Passe uma marca (letras minúsculas, números e hífen) para os dados.');
  }
  const db = getDb();
  const client = await createClient({ name: `Estúdio Lua ${tag}`, document: null });
  const gestorEmail = `gestor-${tag}@agencia.test`;
  await createUser({
    role: RoleName.Gestor,
    name: `Gestor ${tag}`,
    email: gestorEmail,
    password: await hashPassword(DEMO_PASSWORD),
    clients: [client],
  });

  // As fábricas numeram a partir do contador do processo (recomeça a cada execução): o número vem
  // do banco, depois do maior do ano e numa faixa alta (60000+), para não bater no único (ano,
  // número) de outra execução nem no que a numeração de verdade (`sendQuote`) entrega nos outros specs.
  const [{ last } = { last: 0 }] = await db
    .select({ last: sql<number>`coalesce(max(${quotes.numberSeq}), 0)::int` })
    .from(quotes)
    .where(eq(quotes.numberYear, NUMBER_YEAR));
  const quoteTitle = `Cobertura do lançamento ${tag}`;
  const sent = await createSentQuote({
    clientId: client.id,
    title: quoteTitle,
    numberYear: NUMBER_YEAR,
    numberSeq: Math.max(last, SEQ_FLOOR) + 1,
  });

  // Contrato assinado com o pacote mensal (as linhas assinadas só mudam com o gatilho desligado).
  const accepted = await createSentQuote({
    clientId: client.id,
    title: `Gestão mensal ${tag}`,
    numberYear: NUMBER_YEAR,
    numberSeq: Math.max(last, SEQ_FLOOR) + 2,
  });
  const acceptance = await createQuoteAcceptance({
    quote: accepted.quote,
    version: accepted.version,
  });
  const { contract, version } = await createContract({ quote: accepted.quote, acceptance });
  await db.execute(sql`alter table contract_versions disable trigger user`);
  await db.execute(sql`alter table contracts disable trigger user`);
  try {
    await db
      .update(contractVersions)
      .set({
        status: ContractVersionStatus.Signed,
        terms: {
          ...version.terms,
          monthly: {
            piecesPerMonth: null,
            revisionRoundsPerPiece: null,
            extraPieceCents: null,
            extraRoundCents: null,
            photosIncluded: 25,
            extraPhotoCents: 4_000,
          },
        },
      })
      .where(eq(contractVersions.id, version.id));
    await db
      .update(contracts)
      .set({ status: ContractStatus.Signed, signedAt: new Date() })
      .where(eq(contracts.id, contract.id));
  } finally {
    await db.execute(sql`alter table contracts enable trigger user`);
    await db.execute(sql`alter table contract_versions enable trigger user`);
  }

  process.stdout.write(
    `${JSON.stringify({
      gestorEmail,
      clientUlid: client.ulid,
      clientName: client.name,
      quoteUlid: sent.quote.ulid,
      quoteTitle,
    })}\n`,
  );
}

main()
  .then(async () => {
    await closeQueues();
    await closeDb();
    process.exit(0);
  })
  .catch(async (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : error}\n`);
    await closeDb().catch(() => undefined);
    process.exit(1);
  });
