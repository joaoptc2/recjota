import { eq, sql } from 'drizzle-orm';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import NewGalleryPage from '@/app/painel/galerias/nova/page';
import DashboardPage from '@/app/painel/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { contractVersions, quotes, quoteVersions } from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import {
  activeCommercialTermsOfClient,
  activeCommercialTermsOfClients,
} from '@/server/modules/commercial/billing';
import { RoleName } from '@/shared/enums';
import { createQuoteAcceptance, createSentQuote } from '../../helpers/commercial';
import { contractWorld, sentContract, signAsAgency, signByLink } from '../../helpers/contract-flow';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  usePathname: () => '/painel',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ refresh: () => undefined, replace: () => undefined, push: () => undefined }),
}));
vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/cache')>()),
  refresh: () => undefined,
  revalidatePath: () => undefined,
}));

/**
 * Passo C12 (ESPEC-FASES-2-4, D.3 e A.18): o bloco "Comercial" do painel inicial (grupos com
 * contagem, sem estado vazio, por papel e por cliente) e, na "Nova galeria", o atalho "Usar o
 * combinado do contrato: …" lido do contrato assinado (`activeCommercialTermsOfClient`).
 */

setupTemporaryStorage('rj-c12-pages-');

type Element = Parameters<typeof renderToStaticMarkup>[0];

async function markup(element: Promise<unknown>): Promise<string> {
  return renderToStaticMarkup((await element) as Element)
    .replaceAll('<!-- -->', '')
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&')
    .replaceAll('\u00a0', ' ');
}

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

/** O trecho do bloco "Comercial" (ou `null` quando ele não aparece). */
function commercialBlock(html: string): string | null {
  const start = html.indexOf('data-testid="dashboard-commercial"');
  if (start < 0) {
    return null;
  }
  const end = html.indexOf('</section>', start);
  return html.slice(start, end);
}

beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

describe('C12: Comercial no painel e o combinado do contrato na Nova galeria', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest();
  });

  it('painel: sem nada pedindo ação o bloco não aparece; com orçamentos, os grupos com a contagem; gestor de outro cliente e criador não veem', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const bonsai = await createClient({ name: 'Bonsai Studio' });
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    expect(commercialBlock(await markup(DashboardPage()))).toBeNull();

    await createSentQuote({ clientId: acme.id, title: 'Cobertura do lançamento' });
    const soon = await createSentQuote({ clientId: acme.id, title: 'Ensaio de fim de ano' });
    await getDb()
      .update(quotes)
      .set({ expiresAt: new Date(Date.now() + 86_400_000) })
      .where(eq(quotes.id, soon.quote.id));
    const accepted = await createSentQuote({ clientId: acme.id, title: 'Gestão de redes 2027' });
    await getDb()
      .update(quoteVersions)
      .set({ contractRequired: true })
      .where(eq(quoteVersions.id, accepted.version.id));
    await createQuoteAcceptance({ quote: accepted.quote, version: accepted.version });

    await signIn(owner.id);
    const block = commercialBlock(await markup(DashboardPage()));
    expect(block).not.toBeNull();
    expect(block).toContain('Comercial');
    expect(block).toContain('Aguardando aceite · 1');
    expect(block).toContain('Cobertura do lançamento');
    expect(block).toContain('Vencem em 3 dias · 1');
    expect(block).toContain('Ensaio de fim de ano');
    expect(block).toContain('Aceitos sem contrato · 1');
    expect(block).toContain('Gestão de redes 2027');
    expect(block).toContain('Gere o contrato');
    expect(block).toContain(`/painel/comercial/orcamentos/${accepted.quote.ulid}`);
    // Grupos sem itens não aparecem.
    expect(block).not.toContain('Falta a sua assinatura');
    expect(block).not.toContain('Aguardando assinatura');

    const gestorOther = await createUser({ role: RoleName.Gestor, clients: [bonsai] });
    await signIn(gestorOther.id);
    expect(commercialBlock(await markup(DashboardPage()))).toBeNull();

    const criador = await createUser({ role: RoleName.Criador, clients: [acme] });
    await signIn(criador.id);
    expect(commercialBlock(await markup(DashboardPage()))).toBeNull();

    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    await signIn(gestor.id);
    expect(commercialBlock(await markup(DashboardPage()))).toContain('Aguardando aceite · 1');
  });

  it('painel: contrato esperando a RecJota aparece em "Falta a sua assinatura" para quem assina; depois, em "Aguardando assinatura"', async () => {
    const world = await contractWorld();
    const contract = await sentContract(world);
    await signIn(world.owner.id);
    const mine = commercialBlock(await markup(DashboardPage()));
    expect(mine).toContain('Falta a sua assinatura · 1');
    expect(mine).toContain('Assine pela RecJota');
    expect(mine).toContain(`/painel/comercial/contratos/${contract.contractUlid}`);
    expect(mine).not.toContain('Aguardando assinatura ·');

    await signAsAgency(world, contract.contractUlid);
    await signIn(world.owner.id);
    const waiting = commercialBlock(await markup(DashboardPage()));
    expect(waiting).toContain('Aguardando assinatura · 1');
    expect(waiting).toContain('Esperando a assinatura do cliente');
    expect(waiting).not.toContain('Falta a sua assinatura');
  });

  it('Nova galeria: com contrato assinado que traz fotos incluídas, o campo "Pacote" traz "Combinado do contrato" pré-escolhido e preenchido (G5-D4); "Personalizado" não preenche; sem contrato, nada', async () => {
    const world = await contractWorld();
    const contract = await signedContract(world);
    const other = await createClient({ name: 'Bonsai Studio' });

    // Sem pacote mensal no contrato: nada a oferecer.
    await signIn(world.owner.id);
    const before = await markup(
      NewGalleryPage({ searchParams: Promise.resolve({ cliente: world.client.ulid }) }),
    );
    expect(before).not.toContain('Combinado do contrato');

    const [version] = await getDb()
      .select()
      .from(contractVersions)
      .where(eq(contractVersions.id, contract.versionId));
    if (version === undefined) throw new Error('versão ausente');
    await forceTerms(version.id, {
      ...version.terms,
      monthly: {
        piecesPerMonth: null,
        revisionRoundsPerPiece: null,
        extraPieceCents: null,
        extraRoundCents: null,
        ...version.terms.monthly,
        photosIncluded: 25,
        extraPhotoCents: 4_000,
      },
    });

    const offered = await markup(
      NewGalleryPage({ searchParams: Promise.resolve({ cliente: world.client.ulid }) }),
    );
    expect(offered).toContain('Combinado do contrato: 25 fotos, R$ 40,00 a extra');
    expect(offered).toContain('data-testid="gallery-package"');
    // Pré-escolhido (G5-D4) e com os campos preenchidos; tudo segue editável.
    expect(offered).toMatch(/<option value="contrato:[0-9A-HJKMNP-TV-Z]{26}" selected="">/);
    expect(offered).toMatch(
      /name="includedCount"[^>]*value="25"|value="25"[^>]*name="includedCount"/,
    );
    expect(offered).toContain('value="40,00"');
    // Sem JavaScript, cada opção é um link que reabre a página preenchida.
    expect(offered).toContain(
      `/painel/galerias/nova?cliente=${world.client.ulid}&pacote=contrato%3A`,
    );

    const custom = await markup(
      NewGalleryPage({
        searchParams: Promise.resolve({ cliente: world.client.ulid, pacote: 'personalizado' }),
      }),
    );
    expect(custom).not.toMatch(/name="includedCount"[^>]*value="25"/);
    expect(custom).toMatch(/<option value="personalizado" selected="">/);

    // O atalho de antes (?pacote=contrato) continua preenchendo.
    const prefilled = await markup(
      NewGalleryPage({
        searchParams: Promise.resolve({ cliente: world.client.ulid, pacote: 'contrato' }),
      }),
    );
    expect(prefilled).toMatch(
      /name="includedCount"[^>]*value="25"|value="25"[^>]*name="includedCount"/,
    );
    expect(prefilled).toContain('value="40,00"');

    // Outro cliente, sem contrato: o pedido é ignorado.
    const otherPage = await markup(
      NewGalleryPage({
        searchParams: Promise.resolve({ cliente: other.ulid, pacote: 'contrato' }),
      }),
    );
    expect(otherPage).not.toContain('Combinado do contrato');
    expect(otherPage).not.toContain('value="40,00"');
  });

  it('activeCommercialTermsOfClients: o mesmo contrato que a leitura de um cliente, em lote', async () => {
    const world = await contractWorld();
    await signedContract(world);
    const none = await createClient({ name: 'Sem contrato' });
    const single = await activeCommercialTermsOfClient(getDb(), world.client.id);
    const batch = await activeCommercialTermsOfClients(getDb(), [world.client.id, none.id]);
    expect(single).not.toBeNull();
    expect(batch.get(world.client.id)).toEqual(single);
    expect(batch.has(none.id)).toBe(false);
    expect(await activeCommercialTermsOfClients(getDb(), [])).toEqual(new Map());
  });
});

/** Contrato inteiro assinado; devolve o id da versão assinada. */
async function signedContract(world: Awaited<ReturnType<typeof contractWorld>>) {
  const contract = await sentContract(world);
  const agency = await signAsAgency(world, contract.contractUlid);
  await signByLink(agency.token);
  const [version] = await getDb()
    .select({ id: contractVersions.id })
    .from(contractVersions)
    .where(eq(contractVersions.ulid, contract.versionUlid));
  if (version === undefined) throw new Error('versão ausente');
  return { ...contract, versionId: version.id };
}

/** Os termos da versão assinada (imutável pelo gatilho): só o teste reescreve, com o gatilho desligado. */
async function forceTerms(
  versionId: number,
  terms: (typeof contractVersions.$inferSelect)['terms'],
): Promise<void> {
  const db = getDb();
  await db.execute(sql`alter table contract_versions disable trigger user`);
  try {
    await db.update(contractVersions).set({ terms }).where(eq(contractVersions.id, versionId));
  } finally {
    await db.execute(sql`alter table contract_versions enable trigger user`);
  }
}
