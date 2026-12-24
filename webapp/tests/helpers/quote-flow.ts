import { eq, sql } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { getDb } from '@/server/db/client';
import { commercialSettings, quoteVersions } from '@/server/db/schema';
import { type SentQuote, sendQuote } from '@/server/modules/commercial/actions/send-quote';
import { ensureCommercialSettings } from '@/server/modules/commercial/settings';
import { RoleName } from '@/shared/enums';
import type { PartySnapshot } from '@/shared/rules/commercial/party';
import { contextFor } from './auth';
import {
  createQuote,
  createQuoteVersion,
  TEST_CONTRACTOR_CNPJ,
  TEST_CPF,
  testContratante,
} from './commercial';
import { createClient, createUser, type UserRow } from './factories';
import { mailsTo } from './mail';

/**
 * O fluxo do orçamento nos testes do C5/C6: Configurações › Comercial com o CNPJ fictício válido
 * gravado explicitamente (as configurações nascem sem CNPJ, e sem ele o envio do orçamento e o do
 * contrato bloqueiam), rascunho pela fábrica e envio pelo caso de uso real (`sendQuote`), que
 * devolve o link pessoal com o token.
 */

export const ANA: Readonly<{ name: string; email: string }> = Object.freeze({
  name: 'Ana Souza',
  email: 'ana@clinica.test',
});
export const BETO: Readonly<{ name: string; email: string }> = Object.freeze({
  name: 'Beto Lima',
  email: 'beto@clinica.test',
});

export async function configureContratada(): Promise<void> {
  const db = getDb();
  await ensureCommercialSettings(db);
  await db.update(commercialSettings).set({
    contractorDocument: TEST_CONTRACTOR_CNPJ,
    contractorLegalName: 'RECJOTA COMUNICAÇÃO LTDA.',
  });
}

export interface QuoteWorld {
  owner: UserRow;
  ownerCtx: RequestContext;
  client: Awaited<ReturnType<typeof createClient>>;
  clientAdmin: UserRow;
}

export async function quoteWorld(): Promise<QuoteWorld> {
  await configureContratada();
  const owner = await createUser({ role: RoleName.Owner, name: 'Marina Dona' });
  const client = await createClient();
  const clientAdmin = await createUser({
    role: RoleName.ClientAdmin,
    name: 'Carla Cliente',
    email: `carla-${client.id}@clinica.test`,
    clients: [client],
  });
  return { owner, ownerCtx: await contextFor(owner), client, clientAdmin };
}

/** Rascunho v1 (itens, parcelas e condições sugeridas da fábrica) de um cliente. */
export async function draftQuote(
  clientId: number,
  contratante: PartySnapshot = testContratante(),
  options: { contractRequired?: boolean } = {},
) {
  const quote = await createQuote({ clientId });
  const { version } = await createQuoteVersion({
    quote,
    columns: { contratante, contractRequired: options.contractRequired ?? true },
  });
  return { quote, version };
}

export function pfContratante(document: string | null = TEST_CPF): PartySnapshot {
  return testContratante({
    kind: 'cpf',
    name: 'Ana Souza',
    tradeName: null,
    document,
    representativeName: null,
    representativeRole: null,
  });
}

/** Envia o rascunho para os destinatários (padrão: Ana) pelo caso de uso real. */
export async function sendDraft(
  ctx: RequestContext,
  draft: { quote: { ulid: string }; version: { ulid: string; lockVersion: number } },
  recipients: Array<{ name: string; email: string }> = [ANA],
): Promise<SentQuote> {
  return sendQuote(ctx, {
    quoteUlid: draft.quote.ulid,
    versionUlid: draft.version.ulid,
    lockVersion: draft.version.lockVersion,
    recipients,
  });
}

/** Rascunho + envio: o orçamento aberto com o token de cada destinatário. */
export async function sentQuote(
  world: QuoteWorld,
  options: {
    contratante?: PartySnapshot;
    recipients?: Array<{ name: string; email: string }>;
    contractRequired?: boolean;
  } = {},
) {
  const draft = await draftQuote(world.client.id, options.contratante, {
    contractRequired: options.contractRequired,
  });
  const sent = await sendDraft(world.ownerCtx, draft, options.recipients);
  return { ...draft, sent, tokens: sent.recipients.map((recipient) => tokenOf(recipient.url)) };
}

export function tokenOf(url: string): string {
  const token = new URL(url).pathname.split('/').pop();
  if (token === undefined || token === '') {
    throw new Error(`URL sem token: ${url}`);
  }
  return token;
}

/** O último código de 6 números mandado para o e-mail (template `email-otp`). */
export function lastCodeTo(email: string): string {
  const mail = mailsTo(email)
    .filter((sent) => sent.template === 'email-otp')
    .at(-1);
  const code = mail === undefined ? null : /\b(\d{6})\b/.exec(mail.text)?.[1];
  if (code === undefined || code === null) {
    throw new Error(`Nenhum código foi enviado para ${email}.`);
  }
  return code;
}

/** Um código diferente do certo (para as tentativas erradas). */
export function wrongCode(code: string): string {
  return code === '000000' ? '111111' : '000000';
}

/** Entrada do passo 1 para o contratante PJ de teste (Ana, sócia, com poderes). */
export function pjCodeInput(contentSha256: string, overrides: Record<string, unknown> = {}) {
  return {
    name: ANA.name,
    document: TEST_CPF,
    role: 'Sócia-administradora',
    email: ANA.email,
    readConfirmed: true,
    esignConfirmed: true,
    powersConfirmed: true,
    contentSha256,
    ...overrides,
  };
}

/**
 * Muda a validade de uma versão já congelada (o gatilho do banco não deixa: só o teste do vencimento
 * às 23:59:59 precisa disso, para não esperar o fim do dia).
 */
export async function forceVersionExpiresAt(versionId: number, expiresAt: Date): Promise<void> {
  const db = getDb();
  await db.execute(sql`alter table quote_versions disable trigger user`);
  try {
    await db.update(quoteVersions).set({ expiresAt }).where(eq(quoteVersions.id, versionId));
  } finally {
    await db.execute(sql`alter table quote_versions enable trigger user`);
  }
}
