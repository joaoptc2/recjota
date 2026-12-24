import { eq } from 'drizzle-orm';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { confirmarAceiteNoPortal, pedirCodigoNoPortal } from '@/app/_actions/portal-commercial';
import {
  confirmarAceiteDoOrcamento,
  pedirAjusteDoOrcamento,
  pedirCodigoDoOrcamento,
  pedirVersaoAtualizada,
  recusarOrcamento,
} from '@/app/_actions/quote-link';
import { GET as portalReceiptRoute } from '@/app/api/portal/contratos/orcamentos/[ulid]/comprovante/route';
import { GET as publicReceiptRoute } from '@/app/orcamento/[token]/comprovante/route';
import PublicQuotePage, {
  generateMetadata as publicQuoteMetadata,
} from '@/app/orcamento/[token]/page';
import { GET as publicPdfRoute } from '@/app/orcamento/[token]/pdf/route';
import QuoteNotFound, { metadata as quoteNotFoundMetadata } from '@/app/orcamento/not-found';
import PortalHomePage from '@/app/portal/(inicio)/page';
import PortalQuotePage, {
  generateMetadata as portalQuoteMetadata,
} from '@/app/portal/contratos/orcamentos/[ulid]/page';
import PortalContractsPage, {
  generateMetadata as portalContractsMetadata,
} from '@/app/portal/contratos/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { quoteVersions } from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import { getShellBranding } from '@/server/modules/shell/queries';
import { RoleName } from '@/shared/enums';
import { QUOTE_ACCEPT_FIELDS as F } from '@/shared/rules/commercial/quote-screens';
import { TEST_CPF } from '../../helpers/commercial';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';
import {
  ANA,
  draftQuote,
  forceVersionExpiresAt,
  lastCodeTo,
  quoteWorld,
  sentQuote,
  wrongCode,
} from '../../helpers/quote-flow';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  usePathname: () => '/portal/contratos',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({
    refresh: () => undefined,
    replace: () => undefined,
    push: () => undefined,
  }),
}));
vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/cache')>()),
  refresh: () => undefined,
  revalidatePath: () => undefined,
}));

/**
 * As telas do aceite do orçamento (ESPEC-FASES-2-4, D.3, G.2.5 e G.2.7; passo C11a) renderizadas no
 * servidor: `/orcamento/<token>` (aberto, vencido, aceito, inexistente; título genérico com
 * `noindex` e `no-referrer`), as Server Actions do link (código errado conta, certo registra;
 * recusa; ajuste; versão atualizada), os downloads pelo link (erro com página própria), e o portal
 * (`/portal/contratos`, a página do orçamento, o aceite com o código da conta e o cartão do "Seu
 * painel"), por papel e por cliente. Nada de token nem do código no HTML ou no retorno.
 */

setupTemporaryStorage('rj-aceite-telas-');

type Element = Parameters<typeof renderToStaticMarkup>[0];

async function markup(element: Promise<unknown> | unknown): Promise<string> {
  return renderToStaticMarkup((await element) as Element)
    .replaceAll('<!-- -->', '')
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&');
}

const REQUEST_HEADERS = {
  'x-forwarded-for': '198.51.100.20',
  'user-agent': 'Mozilla/5.0 (iPhone) Safari',
};

async function signIn(userId: number) {
  resetFakeRequest({ headers: REQUEST_HEADERS });
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

/** Código do erro HTTP do Next (`forbidden()` → 403, `notFound()` → 404). */
async function httpError(promise: Promise<unknown>): Promise<number | null> {
  try {
    await promise;
  } catch (error) {
    const digest = (error as { digest?: unknown }).digest;
    if (typeof digest === 'string' && digest.startsWith('NEXT_HTTP_ERROR_FALLBACK;')) {
      return Number(digest.split(';')[1]);
    }
    throw error;
  }
  return null;
}

function publicPage(token: string) {
  return PublicQuotePage({ params: Promise.resolve({ token }) });
}

function portalQuote(ulid: string) {
  return PortalQuotePage({ params: Promise.resolve({ ulid }) });
}

function contracts(query: Record<string, string> = {}) {
  return PortalContractsPage({ searchParams: Promise.resolve(query) });
}

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) {
    data.set(key, value);
  }
  return data;
}

/** O `content_sha256` congelado no envio (o campo escondido do passo 1 leva o mesmo valor). */
async function contentShaOf(versionId: number): Promise<string> {
  const [row] = await getDb()
    .select({ sha: quoteVersions.contentSha256 })
    .from(quoteVersions)
    .where(eq(quoteVersions.id, versionId));
  if (row?.sha === undefined || row.sha === null) {
    throw new Error('A versão enviada ficou sem content_sha256.');
  }
  return row.sha;
}

function step1(contentSha256: string, overrides: Record<string, string> = {}): FormData {
  return form({
    [F.name]: ANA.name,
    [F.document]: TEST_CPF,
    [F.role]: 'Sócia-administradora',
    [F.email]: ANA.email,
    [F.readConfirmed]: 'on',
    [F.esignConfirmed]: 'on',
    [F.powersConfirmed]: 'on',
    [F.contentSha256]: contentSha256,
    ...overrides,
  });
}

describe('orçamento pelo link (/orcamento/<token>)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
    resetFakeRequest({ headers: REQUEST_HEADERS });
  });

  it('aberto: cabeçalho, total, documento e as três ações; título genérico com noindex e no-referrer; nada do token', async () => {
    const world = await quoteWorld();
    const { tokens, sent } = await sentQuote(world);
    const token = tokens[0] as string;

    const metadata = await publicQuoteMetadata({ params: Promise.resolve({ token }) });
    expect(metadata).toMatchObject({
      title: { absolute: `Orçamento · ${(await getShellBranding()).name}` },
      robots: { index: false, follow: false },
      referrer: 'no-referrer',
    });

    const html = await markup(publicPage(token));
    expect(html).toContain(`ORÇAMENTO ${sent.number} · v1`);
    expect(html).toContain('data-testid="quote-total"');
    expect(html).toContain('data-testid="quote-document"');
    expect(html).toContain('Plano de pagamento');
    for (const label of ['Aceitar orçamento', 'Pedir ajuste', 'Não vou seguir']) {
      expect(html).toContain(label);
    }
    // O PDF sai pelo worker: antes dele, o aviso de que fica pronto em segundos (sem link morto).
    expect(html).toContain('data-testid="quote-pdf-preparing"');
    expect(html).not.toContain(token);
    expect(html).not.toMatch(/fila|BullMQ|stack|Redis/i);
  });

  it('token inexistente → 404 com o not-found próprio (título sem detalhe, noindex)', async () => {
    expect(await httpError(publicPage('nao-existe'))).toBe(404);
    expect(
      await httpError(publicQuoteMetadata({ params: Promise.resolve({ token: 'nao-existe' }) })),
    ).toBe(404);
    expect(quoteNotFoundMetadata).toMatchObject({
      title: { absolute: 'Orçamento não encontrado' },
      robots: { index: false, follow: false },
    });
    const html = await markup(QuoteNotFound());
    expect(html).toContain('data-testid="quote-not-found"');
    expect(html).toContain('Orçamento não encontrado');
  });

  it('código errado conta e diz quantas restam; o certo registra o aceite e a página passa a mostrar o comprovante', async () => {
    const world = await quoteWorld();
    const { tokens, version } = await sentQuote(world);
    const token = tokens[0] as string;
    const sha = await contentShaOf(version.id);

    const requested = await pedirCodigoDoOrcamento(token, null, step1(sha));
    expect(requested.ok).toBe(true);
    if (!requested.ok || requested.data === undefined) {
      throw new Error('O código não foi pedido.');
    }
    expect(requested.data.maskedEmail).not.toContain('ana@');
    const code = lastCodeTo(ANA.email);
    expect(JSON.stringify(requested)).not.toContain(code);
    expect(JSON.stringify(requested)).not.toContain(token);

    const wrong = await confirmarAceiteDoOrcamento(
      token,
      null,
      form({ [F.challengeUlid]: requested.data.challengeUlid, [F.code]: wrongCode(code) }),
    );
    expect(wrong.ok).toBe(false);
    if (wrong.ok) {
      throw new Error('O código errado foi aceito.');
    }
    expect(wrong.status).toBe(422);
    expect(wrong.errors[F.code]?.join(' ')).toContain('Restam 4 tentativas.');
    expect(JSON.stringify(wrong)).not.toContain(code);

    // Com espaço no meio (colado do e-mail): os números bastam.
    const right = await confirmarAceiteDoOrcamento(
      token,
      null,
      form({
        [F.challengeUlid]: requested.data.challengeUlid,
        [F.code]: `${code.slice(0, 3)} ${code.slice(3)}`,
      }),
    );
    expect(right.ok).toBe(true);
    if (!right.ok || right.data === undefined) {
      throw new Error('O aceite não foi registrado.');
    }
    expect(right.data.message).toContain('Pronto, Ana.');
    expect(right.data.acceptedDate).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
    expect(right.data.acceptedTime).toMatch(/^\d{2}:\d{2}$/);

    const after = await markup(publicPage(token));
    expect(after).toContain('data-testid="quote-state-accepted"');
    expect(after).toContain('Orçamento aceito');
    expect(after).not.toContain('data-testid="quote-actions"');
  });

  it('passo 1 sem as caixas: erro em cada campo, os dados digitados voltam', async () => {
    const world = await quoteWorld();
    const { tokens, version } = await sentQuote(world);
    const token = tokens[0] as string;
    const sha = await contentShaOf(version.id);

    const data = step1(sha);
    data.delete(F.readConfirmed);
    data.delete(F.esignConfirmed);
    const result = await pedirCodigoDoOrcamento(token, null, data);
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('O pedido sem as caixas passou.');
    }
    expect(result.status).toBe(422);
    expect(result.errors[F.readConfirmed]).toBeDefined();
    expect(result.errors[F.esignConfirmed]).toBeDefined();
    expect(result.values?.[F.name]).toBe(ANA.name);
    expect(result.values?.[F.email]).toBe(ANA.email);
  });

  it('"Não vou seguir" registra a recusa; "Pedir ajuste" não muda o status', async () => {
    const world = await quoteWorld();
    const first = await sentQuote(world);
    const firstToken = first.tokens[0] as string;

    const change = await pedirAjusteDoOrcamento(
      firstToken,
      null,
      form({ [F.message]: 'Dá para dividir em três vezes?' }),
    );
    expect(change.ok).toBe(true);
    expect(await markup(publicPage(firstToken))).toContain('data-testid="quote-actions"');

    const emptyChange = await pedirAjusteDoOrcamento(firstToken, null, form({ [F.message]: '' }));
    expect(emptyChange.ok).toBe(false);

    const declined = await recusarOrcamento(
      firstToken,
      null,
      form({ [F.reason]: 'preco', [F.note]: 'Ficou acima do previsto.' }),
    );
    expect(declined.ok).toBe(true);
    const html = await markup(publicPage(firstToken));
    expect(html).toContain('data-testid="quote-state-declined"');
    expect(html).not.toContain('data-testid="quote-actions"');
  });

  it('vencido: o estado com o que fazer e "Pedir versão atualizada", sem documento nem ações', async () => {
    const world = await quoteWorld();
    const { tokens, version } = await sentQuote(world);
    const token = tokens[0] as string;
    await forceVersionExpiresAt(version.id, new Date(Date.now() - 60_000));

    const html = await markup(publicPage(token));
    expect(html).toContain('data-testid="quote-state-expired"');
    expect(html).toContain('Este orçamento venceu');
    expect(html).toContain('Pedir versão atualizada');
    expect(html).not.toContain('data-testid="quote-document"');
    expect(html).not.toContain('data-testid="quote-actions"');

    const renewal = await pedirVersaoAtualizada(
      token,
      null,
      form({ [F.message]: 'Podemos manter o valor?' }),
    );
    expect(renewal.ok).toBe(true);
  });

  it('PDF e comprovante pelo link: recusa vira a página própria (409/404) com o que fazer, sem cache', async () => {
    const world = await quoteWorld();
    const { tokens } = await sentQuote(world);
    const token = tokens[0] as string;

    const pdf = await publicPdfRoute(new Request(`http://localhost/orcamento/${token}/pdf`), {
      params: Promise.resolve({ token }),
    });
    expect(pdf.status).toBe(409);
    expect(pdf.headers.get('content-type')).toContain('text/html');
    expect(pdf.headers.get('referrer-policy')).toBe('no-referrer');
    const body = await pdf.text();
    expect(body).toContain('O que fazer');
    expect(body).toContain(`/orcamento/${token}`);

    const receipt = await publicReceiptRoute(
      new Request(`http://localhost/orcamento/${token}/comprovante`),
      { params: Promise.resolve({ token }) },
    );
    expect(receipt.status).toBe(404);

    const missing = await publicPdfRoute(new Request('http://localhost/orcamento/x/pdf'), {
      params: Promise.resolve({ token: 'x' }),
    });
    expect(missing.status).toBe(404);
    expect(await missing.text()).not.toContain('/orcamento/x');
  });
});

describe('portal (/portal/contratos)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
    resetFakeRequest({ headers: REQUEST_HEADERS });
  });

  it('client_admin: lista com a situação, a página do orçamento e o aceite com o código da conta', async () => {
    const world = await quoteWorld();
    const { quote, sent } = await sentQuote(world);
    await draftQuote(world.client.id);
    await signIn(world.clientAdmin.id);

    expect(await portalContractsMetadata()).toMatchObject({ title: 'Contratos' });
    const list = await markup(contracts());
    expect(list).toContain('data-testid="portal-quote-row"');
    expect(list).toContain(`ORÇAMENTO ${sent.number}`);
    expect(list).toContain('Aguardando sua resposta');
    expect(list.match(/data-testid="portal-quote-row"/g)).toHaveLength(1);

    const empty = await markup(contracts({ aba: 'contratos' }));
    expect(empty).toContain('data-testid="portal-contracts-empty"');

    expect(await portalQuoteMetadata({ params: Promise.resolve({ ulid: quote.ulid }) })).toEqual({
      title: `Orçamento ${sent.number}`,
    });
    const detail = await markup(portalQuote(quote.ulid));
    expect(detail).toContain('data-testid="quote-document"');
    expect(detail).toContain('Aceitar orçamento');
    expect(detail).not.toMatch(/token|sha256|hash/i);

    // O hash certo vem da página do portal: o passo 1 no portal recusa o hash errado.
    const wrongSha = await pedirCodigoNoPortal(quote.ulid, null, step1('b'.repeat(64)));
    expect(wrongSha.ok).toBe(false);
  });

  it('aceite no portal: o código vai para o e-mail da conta e o "Seu painel" deixa de mostrar o cartão', async () => {
    const world = await quoteWorld();
    const { quote, sent } = await sentQuote(world);
    await signIn(world.clientAdmin.id);

    const home = await markup(PortalHomePage());
    expect(home).toContain('data-testid="portal-commercial-pending"');
    expect(home).toContain('Orçamento ou contrato aguardando você');
    expect(home).toContain('Um orçamento espera a sua resposta.');
    expect(home).toContain(`Orçamento ${sent.number}`);
    expect(home).not.toContain('data-testid="portal-contracts-link"');

    const detailHtml = await markup(portalQuote(quote.ulid));
    expect(detailHtml).toContain('data-testid="quote-accept"');
    const { portalQuoteDetail } = await import('@/server/modules/commercial/portal-quote');
    const { getRequestContext } = await import('@/server/authz/context');
    const detail = await portalQuoteDetail(await getRequestContext(), quote.ulid);
    if (detail.contentSha256 === null) {
      throw new Error('O orçamento do portal veio sem hash.');
    }

    const data = step1(detail.contentSha256);
    data.delete(F.email);
    const requested = await pedirCodigoNoPortal(quote.ulid, null, data);
    expect(requested.ok).toBe(true);
    if (!requested.ok || requested.data === undefined) {
      throw new Error('O código do portal não foi pedido.');
    }
    const code = lastCodeTo(world.clientAdmin.email);
    const done = await confirmarAceiteNoPortal(
      quote.ulid,
      null,
      form({ [F.challengeUlid]: requested.data.challengeUlid, [F.code]: code }),
    );
    expect(done.ok).toBe(true);

    const after = await markup(PortalHomePage());
    expect(after).not.toContain('data-testid="portal-commercial-pending"');
    expect(after).toContain('data-testid="portal-contracts-link"');
    const accepted = await markup(portalQuote(quote.ulid));
    expect(accepted).toContain('data-testid="portal-quote-accepted"');
    expect(accepted).toContain('Pelo portal.');
    expect(accepted).not.toContain('data-testid="quote-accept"');
    expect(accepted).not.toMatch(/198\.51\.100|sha256/i);

    const receipt = await portalReceiptRoute(
      new Request(`http://localhost/api/portal/contratos/orcamentos/${quote.ulid}/comprovante`),
      { params: Promise.resolve({ ulid: quote.ulid }) },
    );
    // O comprovante sai pelo worker: antes dele, 409 com a página própria.
    expect([200, 409]).toContain(receipt.status);
  });

  it('client_viewer → 403; orçamento de outro cliente ou rascunho → 403; inexistente → 404; sem permissão, nem cartão nem link', async () => {
    const world = await quoteWorld();
    const { quote } = await sentQuote(world);
    const draft = await draftQuote(world.client.id);

    const viewer = await createUser({
      role: RoleName.ClientViewer,
      email: `viewer-${world.client.id}@clinica.test`,
      clients: [world.client],
    });
    await signIn(viewer.id);
    expect(await httpError(contracts())).toBe(403);
    expect(await httpError(portalQuote(quote.ulid))).toBe(403);
    const viewerHome = await markup(PortalHomePage());
    expect(viewerHome).not.toContain('data-testid="portal-commercial-pending"');
    expect(viewerHome).not.toContain('data-testid="portal-contracts-link"');
    const viewerReceipt = await portalReceiptRoute(
      new Request(`http://localhost/api/portal/contratos/orcamentos/${quote.ulid}/comprovante`),
      { params: Promise.resolve({ ulid: quote.ulid }) },
    );
    expect(viewerReceipt.status).toBe(403);

    const otherClient = await createClient({ name: 'Outra Clínica' });
    const otherAdmin = await createUser({
      role: RoleName.ClientAdmin,
      email: 'admin@outra.test',
      clients: [otherClient],
    });
    await signIn(otherAdmin.id);
    expect(await httpError(portalQuote(quote.ulid))).toBe(403);
    const otherList = await markup(contracts());
    expect(otherList).toContain('data-testid="portal-quotes-empty"');
    expect(otherList).not.toContain(quote.ulid);
    const otherAccept = await pedirCodigoNoPortal(quote.ulid, null, step1('c'.repeat(64)));
    expect(otherAccept.ok).toBe(false);
    if (!otherAccept.ok) {
      expect(otherAccept.status).toBe(403);
    }

    await signIn(world.clientAdmin.id);
    // Rascunho: a policy nega ao cliente (403, como o acesso direto por ULID); inexistente → 404.
    expect(await httpError(portalQuote(draft.quote.ulid))).toBe(403);
    expect(await httpError(portalQuote('01JZZZZZZZZZZZZZZZZZZZZZZZ'))).toBe(404);
  });
});
