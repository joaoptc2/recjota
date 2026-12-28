import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PublicContractPage, {
  generateMetadata as publicContractMetadata,
} from '@/app/contrato/[token]/page';
import ContractEditPage from '@/app/painel/comercial/contratos/[ulid]/editar/page';
import ContractDetailPage from '@/app/painel/comercial/contratos/[ulid]/page';
import QuoteEditPage from '@/app/painel/comercial/orcamentos/[ulid]/editar/page';
import QuoteDetailPage from '@/app/painel/comercial/orcamentos/[ulid]/page';
import NewQuotePage from '@/app/painel/comercial/orcamentos/novo/page';
import PortalContractsPage from '@/app/portal/contratos/page';
import VerifyCodePage from '@/app/verificar/[codigo]/page';
import VerifyPage from '@/app/verificar/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { commercialSettings } from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import { RoleName } from '@/shared/enums';
import {
  CONTRACT_SCREEN_MESSAGES,
  QUOTE_EDITOR_MESSAGES,
} from '@/shared/rules/commercial/agency-screens';
import {
  CONTRACT_PUBLIC_MESSAGES,
  VERIFY_MESSAGES,
} from '@/shared/rules/commercial/contract-screens';
import { contratadaBlocker } from '@/shared/rules/commercial/quote-blockers';
import {
  contractWorld,
  draftContract,
  sentContract,
  signAsAgency,
} from '../../helpers/contract-flow';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';
import { TEST_CONTRACTOR_CNPJ } from '../../helpers/quote-document';
import { draftQuote } from '../../helpers/quote-flow';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  usePathname: () => '/painel/comercial',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ refresh: () => undefined, replace: () => undefined, push: () => undefined }),
}));
vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/cache')>()),
  refresh: () => undefined,
  revalidatePath: () => undefined,
}));

/**
 * As telas do C10b e do C11b renderizadas no servidor: novo orçamento, editor, página do orçamento,
 * editor e página do contrato ("Assinar pela RecJota"), o link público do contrato (título genérico,
 * 404 do token inexistente), a verificação pública (sem enumeração) e a aba Contratos do portal.
 */

setupTemporaryStorage('rj-c10b11b-telas-');

type Element = Parameters<typeof renderToStaticMarkup>[0];

async function markup(element: Promise<unknown> | unknown): Promise<string> {
  return renderToStaticMarkup((await element) as Element)
    .replaceAll('<!-- -->', '')
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&');
}

async function signIn(userId: number) {
  resetFakeRequest({ headers: { 'x-forwarded-for': '198.51.100.30', 'user-agent': 'Vitest' } });
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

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

const params = <T>(value: T) => ({ params: Promise.resolve(value) });
const query = (value: Record<string, string> = {}) => ({ searchParams: Promise.resolve(value) });

describe('telas da agência do orçamento e do contrato (C10b)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
  });

  it('novo orçamento, editor com totais e página do orçamento; outra pessoa sem acesso → 403', async () => {
    const world = await contractWorld();
    const { quote } = await draftQuote(world.client.id);
    await signIn(world.owner.id);

    const fresh = await markup(NewQuotePage(query({ cliente: world.client.ulid })));
    expect(fresh).toContain('data-testid="new-quote-form"');
    expect(fresh).toContain(QUOTE_EDITOR_MESSAGES.newSubmit);

    const editor = await markup(QuoteEditPage({ ...params({ ulid: quote.ulid }), ...query() }));
    expect(editor).toContain('data-testid="quote-editor"');
    expect(editor).toContain(QUOTE_EDITOR_MESSAGES.save);
    expect(editor).toContain(QUOTE_EDITOR_MESSAGES.review);
    expect(editor).toContain('data-testid="quote-live-total"');

    const detail = await markup(QuoteDetailPage({ ...params({ ulid: quote.ulid }), ...query() }));
    expect(detail).toContain('data-testid="quote-actions"');
    expect(detail).toContain('Continuar editando');

    const outsider = await createUser({ role: RoleName.Gestor });
    await signIn(outsider.id);
    // 403 pela policy (o `forbidden()` do Next; nos testes sem `authInterrupts`, a mesma recusa).
    await expect(QuoteDetailPage({ ...params({ ulid: quote.ulid }), ...query() })).rejects.toThrow(
      /forbidden|NEXT_HTTP_ERROR_FALLBACK;403/,
    );
  });

  it('editor do contrato com a nota da minuta e página do contrato com "Assinar pela RecJota"', async () => {
    const world = await contractWorld();
    const draft = await draftContract(world);
    await signIn(world.owner.id);
    const editor = await markup(
      ContractEditPage({ ...params({ ulid: draft.contractUlid }), ...query() }),
    );
    expect(editor).toContain('data-testid="contract-editor"');
    expect(editor).toContain(CONTRACT_SCREEN_MESSAGES.legalNote);
    expect(editor).not.toMatch(/14\.063|cart[óo]rio/i);

    const sent = await sentContract(world);
    const detail = await markup(
      ContractDetailPage({ ...params({ ulid: sent.contractUlid }), ...query() }),
    );
    expect(detail).toContain('data-testid="agency-sign"');
    expect(detail).toContain(CONTRACT_SCREEN_MESSAGES.signAsAgency);
  });

  it('editor do contrato sem CNPJ da contratada: a pendência aparece ao abrir, antes de salvar (C-D16)', async () => {
    const world = await contractWorld();
    const draft = await draftContract(world);
    await signIn(world.owner.id);
    const missing = contratadaBlocker({ legalName: 'RecJota', document: '' })?.message ?? '-';
    const open = () =>
      markup(ContractEditPage({ ...params({ ulid: draft.contractUlid }), ...query() }));

    await getDb().update(commercialSettings).set({ contractorDocument: '' });
    const blank = await open();
    expect(blank).toContain('data-testid="contract-blockers"');
    expect(blank).toContain(missing);

    await getDb().update(commercialSettings).set({ contractorDocument: TEST_CONTRACTOR_CNPJ });
    expect(await open()).not.toContain(missing);
  });
});

describe('contrato pelo link, verificação e portal (C11b)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest({ headers: { 'x-forwarded-for': '198.51.100.31', 'user-agent': 'Vitest' } });
  });

  it('link do contratante: título genérico, documento e "Assinar contrato"; token inexistente → 404', async () => {
    const world = await contractWorld();
    const sent = await sentContract(world);
    const { token } = await signAsAgency(world, sent.contractUlid);
    resetFakeRequest({ headers: { 'x-forwarded-for': '198.51.100.32', 'user-agent': 'Vitest' } });

    const metadata = await publicContractMetadata(params({ token }));
    expect(JSON.stringify(metadata.title)).toContain('Contrato · ');
    const html = await markup(PublicContractPage(params({ token })));
    expect(html).toContain(CONTRACT_PUBLIC_MESSAGES.sign);
    expect(html).toContain(CONTRACT_PUBLIC_MESSAGES.decline);
    expect(html).not.toContain(token);

    expect(await httpError(PublicContractPage(params({ token: 'x'.repeat(43) })))).toBe(404);

    await signIn(world.clientAdmin.id);
    const tab = await markup(PortalContractsPage(query({ aba: 'contratos' })));
    expect(tab).toContain('data-testid="portal-contract-row"');
  });

  it('verificação: código malformado ou vazio fica no formulário; inexistente responde igual a "não encontrado"', async () => {
    const invalid = await markup(VerifyPage(query({ codigo: '12' })));
    expect(invalid).toContain(VERIFY_MESSAGES.invalid);
    // O formulário tem noValidate (TELAS-427): enviado vazio, quem avisa é o servidor, no campo.
    const empty = await markup(VerifyPage(query({ codigo: '  ' })));
    expect(empty).toContain(VERIFY_MESSAGES.invalid);
    expect(empty).toMatch(/novalidate=""/i);
    const firstVisit = await markup(VerifyPage(query({})));
    expect(firstVisit).not.toContain(VERIFY_MESSAGES.invalid);
    const missing = await markup(VerifyCodePage(params({ codigo: 'AAAA-BBBB-CCCC-DDDD' })));
    expect(missing).toContain('data-testid="verify-not-found"');
    const garbage = await markup(VerifyCodePage(params({ codigo: 'nada' })));
    expect(garbage).toContain('data-testid="verify-not-found"');
  });
});
