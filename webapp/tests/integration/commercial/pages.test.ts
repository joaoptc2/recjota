import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import ClientPage from '@/app/painel/clientes/[ulid]/page';
import CatalogItemPage from '@/app/painel/comercial/catalogo/[ulid]/page';
import NewCatalogItemPage, {
  generateMetadata as newCatalogMetadata,
} from '@/app/painel/comercial/catalogo/novo/page';
import LeadPage, {
  generateMetadata as leadMetadata,
} from '@/app/painel/comercial/contatos/[ulid]/page';
import NewLeadPage from '@/app/painel/comercial/contatos/novo/page';
import CommercialHubRoute, { generateMetadata as hubMetadata } from '@/app/painel/comercial/page';
import CommercialSettingsPage from '@/app/painel/configuracoes/comercial/page';
import SettingsPage from '@/app/painel/configuracoes/page';
import { ERROR_CONTENT } from '@/components/errors/error-content';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { commercialSettings } from '@/server/db/schema';
import { ensureCommercialSettings } from '@/server/modules/commercial/settings';
import { COMMERCIAL_MESSAGES } from '@/shared/commercial-view';
import { LeadStatus, RoleName } from '@/shared/enums';
import { COMMERCIAL_SCREEN_MESSAGES } from '@/shared/rules/commercial/screens';
import {
  createCatalogItem,
  createLead,
  createQuote,
  createQuoteVersion,
} from '../../helpers/commercial';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import { expectRedirect, fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  usePathname: () => '/painel/comercial',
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
 * As telas do Comercial no painel (ESPEC-FASES-2-4, G.6; passo C10a) renderizadas no servidor com o
 * usuário do cookie: hub com as abas, catálogo, contatos (com a conversão), Configurações ›
 * Comercial, o card em Configurações e a seção "Comercial" na página do cliente. Autorização por
 * papel (criador e cliente fora; gestor sem configurar nem converter), isolamento (contato de
 * outra pessoa → 403, inexistente → 404) e o título da aba.
 */

type Element = Parameters<typeof renderToStaticMarkup>[0];

async function markup(element: Promise<unknown>): Promise<string> {
  return renderToStaticMarkup((await element) as Element)
    .replaceAll('<!-- -->', '')
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&');
}

async function signIn(userId: number) {
  resetFakeRequest();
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

function hub(query: Record<string, string> = {}) {
  return CommercialHubRoute({ searchParams: Promise.resolve(query) });
}

function lead(ulid: string) {
  return LeadPage({ params: Promise.resolve({ ulid }), searchParams: Promise.resolve({}) });
}

const MISSING_ULID = '01JZZZZZZZZZZZZZZZZZZZZZZZ';

beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

describe('telas do Comercial', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('hub vazio: abas, cartões de contagem e o próximo passo; criador → 403; cliente → portal', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);

    const quotes = await markup(hub());
    for (const label of ['Orçamentos', 'Contratos', 'Contatos', 'Catálogo']) {
      expect(quotes).toContain(`>${label}</a>`);
    }
    expect(quotes).toContain('Aguardando aceite');
    expect(quotes).toContain('Vencem em 3 dias');
    expect(quotes).toContain(COMMERCIAL_SCREEN_MESSAGES.hub.quotesEmpty);
    expect(quotes).toContain('/painel/comercial?aba=catalogo');

    const contracts = await markup(hub({ aba: 'contratos' }));
    expect(contracts).toContain('Aguardando assinatura');
    expect(contracts).toContain('Falta a sua assinatura');
    expect(contracts).toContain(COMMERCIAL_SCREEN_MESSAGES.hub.contractsEmpty);

    const leads = await markup(hub({ aba: 'contatos' }));
    expect(leads).toContain(COMMERCIAL_MESSAGES.leads.empty);
    expect(leads).toContain('/painel/comercial/contatos/novo');

    const catalog = await markup(hub({ aba: 'catalogo' }));
    expect(catalog).toContain(COMMERCIAL_MESSAGES.catalog.empty);
    expect(catalog).toContain('Cadastrar serviço');
    expect(catalog).toContain('Usar catálogo sugerido');

    expect((await hubMetadata({ searchParams: Promise.resolve({ aba: 'catalogo' }) })).title).toBe(
      'Comercial · Catálogo',
    );

    const criador = await createUser({ role: RoleName.Criador });
    await signIn(criador.id);
    expect(await httpError(hub())).toBe(403);

    const acme = await createClient();
    const clientAdmin = await createUser({ role: RoleName.ClientAdmin, clients: [acme] });
    await signIn(clientAdmin.id);
    await expectRedirect(hub(), '/portal');
  });

  it('hub com dados: orçamento do cliente e do contato, filtro, busca e catálogo; gestor lê o catálogo sem cadastrar', async () => {
    const acme = await createClient({ name: 'Clínica Sol' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const contact = await createLead({ ownerUserId: gestor.id, organizationName: 'Consultório X' });
    const fromClient = await createQuote({ clientId: acme.id, title: 'Conteúdo mensal' });
    await createQuoteVersion({ quote: fromClient });
    const fromLead = await createQuote({ leadId: contact.id, title: 'Ensaio da clínica' });
    await createQuoteVersion({ quote: fromLead });
    await createCatalogItem({ name: 'Diária de foto' });
    await signIn(gestor.id);

    const quotes = await markup(hub());
    expect(quotes).toContain('Conteúdo mensal');
    expect(quotes).toContain('Clínica Sol');
    expect(quotes).toContain('Consultório X (contato)');
    expect(quotes).toContain(`/painel/comercial/orcamentos/${fromLead.ulid}`);

    const drafts = await markup(hub({ status: 'aceito' }));
    expect(drafts).toContain('Nenhum orçamento com estes filtros');
    expect(drafts).toContain('Limpar filtros');

    const search = await markup(hub({ q: 'Ensaio' }));
    expect(search).toContain('Ensaio da clínica');
    expect(search).not.toContain('Conteúdo mensal');

    const leads = await markup(hub({ aba: 'contatos' }));
    expect(leads).toContain('Consultório X');
    expect(leads).toContain('Novo contato');

    const catalog = await markup(hub({ aba: 'catalogo' }));
    expect(catalog).toContain('Diária de foto');
    expect(catalog).toContain(COMMERCIAL_SCREEN_MESSAGES.hub.catalogReadOnly);
    expect(catalog).not.toContain('Cadastrar serviço');
    expect(await httpError(NewCatalogItemPage())).toBe(403);
    expect((await newCatalogMetadata()).title).toBe(ERROR_CONTENT[403].title);
  });

  it('catálogo: owner cadastra e edita; serviço arquivado fica só leitura; inexistente → 404', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const item = await createCatalogItem({ name: 'Reels editado' });
    const archived = await createCatalogItem({ name: 'Serviço antigo', archivedAt: new Date() });
    await signIn(owner.id);

    const creating = await markup(NewCatalogItemPage());
    expect(creating).toContain('data-testid="catalog-item-form"');
    expect(creating).toContain('Salvar serviço');
    expect(creating).toContain('Licença padrão');

    const editing = await markup(CatalogItemPage({ params: Promise.resolve({ ulid: item.ulid }) }));
    expect(editing).toContain('Reels editado');
    expect(editing).toContain('Arquivar');
    expect(editing).toContain('name="lockVersion"');

    const readOnly = await markup(
      CatalogItemPage({ params: Promise.resolve({ ulid: archived.ulid }) }),
    );
    expect(readOnly).toContain('data-testid="catalog-item-readonly"');
    expect(readOnly).not.toContain('data-testid="catalog-item-form"');

    expect(
      await httpError(CatalogItemPage({ params: Promise.resolve({ ulid: MISSING_ULID }) })),
    ).toBe(404);
  });

  it('contato: gestor edita o seu e pede o cadastro; o de outra pessoa → 403; owner converte e exclui', async () => {
    const gestor = await createUser({ role: RoleName.Gestor });
    const colleague = await createUser({ role: RoleName.Gestor });
    const mine = await createLead({ ownerUserId: gestor.id, contactName: 'Dra. Ana Souza' });
    const theirs = await createLead({ ownerUserId: colleague.id });
    await signIn(gestor.id);

    const page = await markup(lead(mine.ulid));
    expect(page).toContain('data-testid="lead-form"');
    expect(page).toContain('Marcar como perdido');
    expect(page).toContain('Pedir para cadastrar o cliente');
    expect(page).not.toContain('data-testid="lead-convert-form"');
    expect(page).not.toContain('Excluir contato');
    expect(page).toContain(COMMERCIAL_SCREEN_MESSAGES.leads.quotesEmpty);
    expect(await httpError(lead(theirs.ulid))).toBe(403);
    expect(await httpError(lead(MISSING_ULID))).toBe(404);
    expect(await markup(NewLeadPage())).toContain('Cadastrar contato');

    const owner = await createUser({ role: RoleName.Owner });
    await createClient({ name: 'Cliente existente' });
    await signIn(owner.id);
    const asOwner = await markup(lead(mine.ulid));
    expect(asOwner).toContain('data-testid="lead-convert-form"');
    expect(asOwner).toContain('Criar cliente');
    expect(asOwner).toContain('Cliente existente');
    expect(asOwner).toContain(COMMERCIAL_SCREEN_MESSAGES.leads.grantAccess(gestor.name));
    expect(asOwner).toContain('Excluir contato');
    expect((await leadMetadata({ params: Promise.resolve({ ulid: mine.ulid }) })).title).toBe(
      mine.organizationName,
    );
  });

  it('contato convertido mostra o cliente e fica só leitura; perdido mostra "Voltar para em negociação"', async () => {
    const acme = await createClient({ name: 'Clínica Sol' });
    const owner = await createUser({ role: RoleName.Owner });
    const converted = await createLead({
      status: LeadStatus.Converted,
      convertedClientId: acme.id,
      convertedAt: new Date(),
    });
    const lost = await createLead({ status: LeadStatus.Lost, lostReason: 'Achou caro' });
    await signIn(owner.id);

    const done = await markup(lead(converted.ulid));
    expect(done).toContain(COMMERCIAL_SCREEN_MESSAGES.leads.convertedBanner('Clínica Sol'));
    expect(done).toContain(`/painel/clientes/${acme.ulid}`);
    expect(done).not.toContain('data-testid="lead-convert-form"');
    expect(done).not.toContain('Salvar contato');

    const lostPage = await markup(lead(lost.ulid));
    expect(lostPage).toContain('Voltar para em negociação');
    expect(lostPage).toContain('Motivo: Achou caro');
  });

  it('Configurações › Comercial com o CNPJ inválido de uma linha antiga: aviso de número errado, não de falta', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await ensureCommercialSettings(getDb());
    await getDb().update(commercialSettings).set({ contractorDocument: '41882106000147' });
    await signIn(owner.id);
    const editable = await markup(CommercialSettingsPage());
    expect(editable).toContain('data-testid="settings-cnpj-invalid"');
    expect(editable).toContain(COMMERCIAL_SCREEN_MESSAGES.settings.cnpjInvalid);
    expect(editable).not.toContain('data-testid="settings-cnpj-missing"');

    const gestor = await createUser({ role: RoleName.Gestor });
    await signIn(gestor.id);
    const readOnly = await markup(CommercialSettingsPage());
    expect(readOnly).toContain(COMMERCIAL_SCREEN_MESSAGES.settings.cnpjInvalidReadOnly);
    expect(readOnly).not.toContain('data-testid="settings-cnpj-missing"');
  });

  it('Configurações › Comercial: owner edita com o próximo número; gestor lê sem botões; criador → 403; card em Configurações', async () => {
    const owner = await createUser({ role: RoleName.Owner, name: 'Marina Dona' });
    await signIn(owner.id);
    const editable = await markup(CommercialSettingsPage());
    expect(editable).toContain('Dados da contratada');
    expect(editable).toContain('Salvar dados da contratada');
    expect(editable).toContain('Salvar condições');
    expect(editable).toContain('Restaurar texto sugerido');
    expect(editable).toMatch(/Próximo número de orçamento em \d{4}/);
    expect(editable).toContain('Marina Dona (Proprietário)');
    // Nasce sem CNPJ: aviso com o que acontece e o que fazer, e a dica no campo.
    expect(editable).toContain('data-testid="settings-cnpj-missing"');
    expect(editable).toContain(
      'Falta o CNPJ da agência. Sem ele, nenhum orçamento ou contrato pode ser enviado. Preencha o campo CNPJ abaixo',
    );
    expect(editable).toContain('Pode ficar em branco por enquanto');
    expect(editable).not.toContain('41.882.106');

    const settings = await markup(SettingsPage());
    expect(settings).toContain('data-testid="settings-commercial"');
    expect(settings).toContain('/painel/configuracoes/comercial');

    const gestor = await createUser({ role: RoleName.Gestor });
    await signIn(gestor.id);
    const readOnly = await markup(CommercialSettingsPage());
    expect(readOnly).toContain(COMMERCIAL_SCREEN_MESSAGES.settings.readOnly);
    expect(readOnly).toContain(COMMERCIAL_SCREEN_MESSAGES.settings.cnpjMissingReadOnly);
    expect(readOnly).not.toContain('Salvar dados da contratada');
    expect(readOnly).not.toContain('Salvar condições');

    const criador = await createUser({ role: RoleName.Criador });
    await signIn(criador.id);
    expect(await httpError(CommercialSettingsPage())).toBe(403);
  });

  it('página do cliente: seção "Comercial" para quem vê o Comercial, sem ela para o criador', async () => {
    const acme = await createClient({ name: 'Clínica Sol' });
    const quote = await createQuote({ clientId: acme.id, title: 'Conteúdo mensal' });
    await createQuoteVersion({ quote });
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const page = await markup(
      ClientPage({
        params: Promise.resolve({ ulid: acme.ulid }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(page).toContain('data-testid="client-commercial"');
    expect(page).toContain(`/painel/comercial/orcamentos/${quote.ulid}`);

    const empty = await createClient({ name: 'Sem nada' });
    const emptyPage = await markup(
      ClientPage({
        params: Promise.resolve({ ulid: empty.ulid }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(emptyPage).toContain(COMMERCIAL_SCREEN_MESSAGES.clientSection.empty);

    const criador = await createUser({ role: RoleName.Criador, clients: [acme] });
    await signIn(criador.id);
    const asCriador = await markup(
      ClientPage({
        params: Promise.resolve({ ulid: acme.ulid }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(asCriador).not.toContain('data-testid="client-commercial"');
  });
});
