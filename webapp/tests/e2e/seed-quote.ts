import { eq, sql } from 'drizzle-orm';
import { hashPassword } from '@/server/auth/password';
import { closeDb, getDb } from '@/server/db/client';
import { commercialSettings, quoteVersions, users } from '@/server/db/schema';
import { DEMO_PASSWORD } from '@/server/db/seed';
import { closeQueues } from '@/server/jobs/queues';
import { sendQuote } from '@/server/modules/commercial/actions/send-quote';
import { ensureCommercialSettings } from '@/server/modules/commercial/settings';
import { RoleName } from '@/shared/enums';
import { isValidCnpj } from '@/shared/rules/br-document';
import { contextFor } from '../helpers/auth';
import { createQuote, createQuoteVersion, TEST_CNPJ, testContratante } from '../helpers/commercial';
import { createClient, createUser } from '../helpers/factories';

/**
 * Orçamento enviado para os e2e do aceite (tests/e2e/comercial-aceite.spec.ts; passo C11a). Roda
 * fora do Next, com o tsx e o hook do `server-only` (como o scripts/e2e-db.ts), contra o banco e o
 * Redis do e2e (o `env` vem do spec): o rascunho sai das fábricas dos testes e o envio passa pelo
 * caso de uso de verdade (`sendQuote`), que congela o documento, numera, grava o link pessoal e
 * enfileira o PDF e o e-mail (o worker do e2e processa). Imprime em JSON o token do link, o ULID do
 * orçamento e os e-mails de quem responde — só para o spec, nunca para log da aplicação.
 *
 * Uso: tsx --import ./scripts/server-only-hook.mjs tests/e2e/seed-quote.ts <tag> [expired]
 */

const DAY = 24 * 60 * 60 * 1000;

async function main(): Promise<void> {
  const [tag, mode] = process.argv.slice(2);
  if (tag === undefined || !/^[a-z0-9-]{4,40}$/.test(tag)) {
    throw new Error('Passe uma marca (letras minúsculas, números e hífen) para o orçamento.');
  }
  const db = getDb();

  // O CNPJ da contratada precisa passar no dígito verificador, senão o envio bloqueia.
  await ensureCommercialSettings(db);
  const [settings] = await db.select().from(commercialSettings).limit(1);
  if (settings === undefined || !isValidCnpj(settings.contractorDocument ?? '')) {
    await db.update(commercialSettings).set({ contractorDocument: TEST_CNPJ });
  }

  const [owner] = await db.select().from(users).where(eq(users.email, 'owner@agencia.test'));
  if (owner === undefined) {
    throw new Error('O owner do seed de demonstração não está no banco do e2e.');
  }
  const client = await createClient({
    name: `Clínica Sol ${tag}`,
    legalName: `Clínica Sol ${tag} Ltda.`,
    document: null,
  });
  const clientAdminEmail = `carla-${tag}@clinica.test`;
  await createUser({
    role: RoleName.ClientAdmin,
    name: 'Carla Cliente',
    email: clientAdminEmail,
    password: await hashPassword(DEMO_PASSWORD),
    clients: [client],
  });

  const recipientEmail = `ana-${tag}@clinica.test`;
  const quote = await createQuote({ clientId: client.id, title: `Cobertura do evento ${tag}` });
  const { version } = await createQuoteVersion({
    quote,
    columns: {
      contratante: testContratante({ email: recipientEmail }),
      contractRequired: true,
    },
  });
  const sent = await sendQuote(await contextFor(owner), {
    quoteUlid: quote.ulid,
    versionUlid: version.ulid,
    lockVersion: version.lockVersion,
    recipients: [{ name: 'Ana Souza', email: recipientEmail }],
  });
  const url = sent.recipients[0]?.url;
  const token = url === undefined ? undefined : new URL(url).pathname.split('/').pop();
  if (token === undefined || token === '') {
    throw new Error('O envio não devolveu o link do destinatário.');
  }

  if (mode === 'expired') {
    // A validade congelada só muda com o gatilho desligado (como o forceVersionExpiresAt dos testes).
    await db.execute(sql`alter table quote_versions disable trigger user`);
    try {
      await db
        .update(quoteVersions)
        .set({ expiresAt: new Date(Date.now() - DAY) })
        .where(eq(quoteVersions.id, version.id));
    } finally {
      await db.execute(sql`alter table quote_versions enable trigger user`);
    }
  }

  process.stdout.write(
    `${JSON.stringify({
      token,
      quoteUlid: quote.ulid,
      number: sent.number,
      recipientEmail,
      clientAdminEmail,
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
