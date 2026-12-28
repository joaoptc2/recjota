import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AppModule } from '@/shared/enums';
import { AGENCY_NAV, PORTAL_NAV } from '@/shared/navigation';

/**
 * Inventário das rotas de `src/app` (páginas e route handlers), no estilo do
 * `page-metadata-coverage.test.ts`: como no Laravel, não há registro público,
 * verificação de e-mail, autenticação em dois fatores nem tela de conta do
 * usuário logado. Uma rota nova com essa cara quebra o teste e obriga a
 * registrar a decisão (docs/paridade/auth-usuarios-permissoes.md).
 */

const ROOT = join(__dirname, '..', '..', '..');
const APP = join(ROOT, 'src/app');

/** Caminho da URL de cada `page.tsx`/`route.ts` (grupos `(x)` não entram na URL). */
function routes(): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name === 'page.tsx' || entry.name === 'route.ts') {
        const segments = relative(APP, dir)
          .split(/[\\/]/)
          .filter((segment) => segment !== '' && !/^\(.*\)$/.test(segment));
        found.push(`/${segments.join('/')}`);
      }
    }
  };
  walk(APP);
  return [...new Set(found)].sort();
}

/**
 * Pedaços de segmento que denunciariam registro, verificação de e-mail, 2FA ou tela de conta —
 * por substring, para que um nome composto ("minha-senha", "perfil-de-usuario", "meus-dados",
 * "user-settings") também seja pego.
 */
const FORBIDDEN_FRAGMENT =
  /regist|cadastr|sign-?up|sign-?in|verif|two-factor|2fa|dois-fatores|mfa|conta|perfil|profile|account|senha|password|passwd|user|usuari|e-?mail|meus-dados|minha|settings|preferencias/i;

/** Segmentos curtos que só valem inteiros ("eu", "me"): por substring pegariam qualquer palavra. */
const FORBIDDEN_SEGMENT = /^(?:eu|me|meu|minha|meus|minhas)$/i;

/**
 * As únicas rotas com um desses pedaços: a recuperação de senha (do Laravel) e os contatos em
 * negociação do Comercial (Fase 3, ESPEC-FASES-2-4 G.6: "contatos" contém "conta", mas é a lista
 * de quem pediu orçamento, não tela de conta do usuário).
 */
const ALLOWED_ROUTES = new Set([
  '/esqueci-a-senha',
  '/redefinir-senha/[token]',
  '/painel/comercial/contatos/novo',
  '/painel/comercial/contatos/[ulid]',
  // Verificação pública do documento assinado (G.2.8, passo C11b): confere o PDF pelo código,
  // não é verificação de e-mail nem tela de conta.
  '/verificar',
  '/verificar/[codigo]',
]);

function suspiciousRoutes(all: string[]): string[] {
  return all.filter(
    (route) =>
      !ALLOWED_ROUTES.has(route) &&
      route
        .split('/')
        .some((segment) => FORBIDDEN_FRAGMENT.test(segment) || FORBIDDEN_SEGMENT.test(segment)),
  );
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      return sourceFiles(full);
    }
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

describe('inventário de rotas', () => {
  it('sem registro público, verificação de e-mail, 2FA nem tela de conta; as telas de visitante são as do Laravel (AUTH-224, AUTH-233, AUTH-331)', () => {
    const all = routes();
    // O inventário enxerga as áreas (o teste não passa vazio).
    expect(all).toContain('/painel/configuracoes');
    expect(all).toContain('/portal/aprovacoes');
    expect(suspiciousRoutes(all)).toEqual([]);
    // Telas de visitante: login, recuperação de senha, convite e primeiro acesso — nada mais.
    const guest = all.filter((route) =>
      /^\/(?:entrar|esqueci-a-senha|redefinir-senha|convite|primeiro-acesso)\b/.test(route),
    );
    expect(guest).toEqual([
      '/convite/[token]',
      '/entrar',
      '/esqueci-a-senha',
      '/primeiro-acesso',
      '/redefinir-senha/[token]',
    ]);
  });

  it('nome composto também é pego: minha-senha, perfil-de-usuario, meus-dados, user-settings, criar-conta, verificar-email, /register; a recuperação de senha do Laravel passa', () => {
    expect(
      suspiciousRoutes([
        '/painel/minha-senha',
        '/painel/perfil-de-usuario',
        '/painel/meus-dados',
        '/portal/user-settings',
        '/criar-conta',
        '/verificar-email/[token]',
        '/register',
        '/painel/conta',
        '/portal/me',
        '/esqueci-a-senha',
        '/redefinir-senha/[token]',
        '/painel/configuracoes',
        '/painel/clientes/[ulid]/exportar-dados',
      ]),
    ).toEqual([
      '/painel/minha-senha',
      '/painel/perfil-de-usuario',
      '/painel/meus-dados',
      '/portal/user-settings',
      '/criar-conta',
      '/verificar-email/[token]',
      '/register',
      '/painel/conta',
      '/portal/me',
    ]);
  });

  it('conta só nasce do aceite de convite e do primeiro proprietário: nenhum outro código do servidor insere em users (AUTH-001)', () => {
    const inserting = sourceFiles(join(ROOT, 'src'))
      .filter((file) => /\.insert\(\s*users\s*\)/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(ROOT, file).replaceAll('\\', '/'))
      .sort();
    expect(inserting).toEqual([
      // Dados de demonstração (npm run db:seed): recusa NODE_ENV=production sem --force.
      'src/server/db/seed.ts',
      'src/server/modules/users/actions/accept-invitation.ts',
      'src/server/modules/users/actions/create-first-owner.ts',
    ]);
  });
});

/**
 * Inventário rota → módulo (ESPEC-FASE-5, P-D6 e P.8): toda página (e route handler) do painel e do portal diz de que
 * módulo é ("painel" = o Painel e o "Seu painel", que todo mundo vê; "erro" = o 404 do portal).
 * Uma página nova sem classificação quebra o teste: quem a cria decide o módulo e confere que a
 * página passa por ele (a policy da área ou `assertCanOpenAgencyArea`); o
 * `tests/integration/authz/module-enforcement.test.ts` prova o 403 nas áreas.
 */
const C = AppModule;
const ROUTE_MODULE: Record<string, AppModule | 'painel' | 'erro'> = {
  '/painel': 'painel',
  '/painel/aprovacoes': C.Aprovacoes,
  '/painel/biblioteca': C.Biblioteca,
  '/painel/briefings': C.Briefings,
  '/painel/briefings/novo': C.Briefings,
  '/painel/calendario': C.Conteudo,
  '/painel/calendario/eventos/[ulid]': C.Conteudo,
  '/painel/calendario/eventos/novo': C.Conteudo,
  '/painel/campanhas': C.Campanhas,
  '/painel/campanhas/[ulid]/editar': C.Campanhas,
  '/painel/campanhas/nova': C.Campanhas,
  '/painel/clientes': C.Clientes,
  '/painel/clientes/[ulid]': C.Clientes,
  '/painel/clientes/[ulid]/editar': C.Clientes,
  '/painel/clientes/novo': C.Clientes,
  '/painel/comercial': C.Comercial,
  '/painel/comercial/catalogo/[ulid]': C.Comercial,
  '/painel/comercial/catalogo/novo': C.Comercial,
  '/painel/comercial/contatos/[ulid]': C.Comercial,
  '/painel/comercial/contatos/novo': C.Comercial,
  '/painel/comercial/contratos/[ulid]': C.Comercial,
  '/painel/comercial/contratos/[ulid]/editar': C.Comercial,
  '/painel/comercial/orcamentos/[ulid]': C.Comercial,
  '/painel/comercial/orcamentos/[ulid]/editar': C.Comercial,
  '/painel/comercial/orcamentos/novo': C.Comercial,
  '/painel/configuracoes': C.Configuracoes,
  // Configurações › Comercial: `commercial.configure` (módulo Comercial).
  '/painel/configuracoes/comercial': C.Comercial,
  '/painel/financeiro': C.Financeiro,
  '/painel/financeiro/configuracoes': C.Financeiro,
  '/painel/financeiro/exportar': C.Financeiro,
  '/painel/financeiro/fees': C.Financeiro,
  '/painel/financeiro/fees/[ulid]': C.Financeiro,
  '/painel/financeiro/fees/novo': C.Financeiro,
  '/painel/financeiro/fluxo': C.Financeiro,
  '/painel/financeiro/margem': C.Financeiro,
  '/painel/financeiro/notas': C.Financeiro,
  '/painel/financeiro/novo': C.Financeiro,
  '/painel/financeiro/pagar': C.Financeiro,
  '/painel/financeiro/receber': C.Financeiro,
  '/painel/financeiro/titulos/[ulid]': C.Financeiro,
  '/painel/galerias': C.Galerias,
  '/painel/galerias/[ulid]': C.Galerias,
  '/painel/galerias/[ulid]/comprovante/[rodada]': C.Galerias,
  '/painel/galerias/nova': C.Galerias,
  '/painel/integracoes': C.Integracoes,
  // Pedidos de material (Fase 5, trilha A2): módulo `briefings` ("Briefings e pedidos").
  '/painel/pedidos': C.Briefings,
  '/painel/pedidos/[ulid]': C.Briefings,
  '/painel/pedidos/novo': C.Briefings,
  // O post (página, edição, novo) é de Calendário e posts, sem item próprio no menu.
  '/painel/posts/[ulid]': C.Conteudo,
  '/painel/posts/[ulid]/editar': C.Conteudo,
  '/painel/posts/novo': C.Conteudo,
  '/painel/relatorios': C.Relatorios,
  '/painel/relatorios/[ulid]/exportar.csv': C.Relatorios,
  '/painel/relatorios/[ulid]/pdfs': C.Relatorios,
  '/painel/integracoes/nuvem/[provedor]/conectar/[ulid]': C.Integracoes,
  '/painel/integracoes/instagram/conectar/[ulid]': C.Integracoes,
  '/painel/configuracoes/backups/[arquivo]': C.Configuracoes,
  // Exportação LGPD: módulo Clientes e, além dele, todos os do teto do papel (`hasFullCeiling`,
  // revisão adversarial; trilha X1).
  '/painel/clientes/[ulid]/exportar-dados': C.Clientes,
  // Autorizações de imagem (Fase 5, trilha C1): `consents.view` vive no módulo Calendário e posts
  // (`authz/modules.ts`), embora a página fique sob o cliente.
  '/painel/clientes/[ulid]/autorizacoes': C.Conteudo,
  '/painel/clientes/[ulid]/autorizacoes/[consentUlid]': C.Conteudo,
  '/painel/clientes/[ulid]/autorizacoes/nova': C.Conteudo,
  '/painel/tarefas': C.Tarefas,
  '/portal': 'painel',
  '/portal/[...resto]': 'erro',
  '/portal/aprovacoes': C.Aprovacoes,
  '/portal/calendario': C.Conteudo,
  '/portal/contratos': C.Comercial,
  '/portal/contratos/[ulid]': C.Comercial,
  '/portal/contratos/orcamentos/[ulid]': C.Comercial,
  '/portal/galerias': C.Galerias,
  '/portal/galerias/[ulid]': C.Galerias,
  '/portal/pagamentos': C.Financeiro,
  '/portal/pagamentos/[ulid]': C.Financeiro,
  '/portal/pagamentos/[ulid]/arquivo/[fileUlid]': C.Financeiro,
  '/portal/pedidos': C.Briefings,
  '/portal/pedidos/[ulid]': C.Briefings,
  '/portal/posts/[ulid]': C.Conteudo,
  '/portal/relatorios': C.Relatorios,
  // "Acesso de {nome}" (ESPEC-FASE-5, P.5; trilha P2): Configurações + `canEditModulesOf`.
  '/painel/configuracoes/equipe/[ulid]': C.Configuracoes,
};

/** Módulo de cada item do menu (o mesmo mapa do `shell-navigation.test.ts`). */
const NAV_MODULE: Record<string, AppModule> = {
  '/painel/clientes': C.Clientes,
  '/painel/calendario': C.Conteudo,
  '/painel/aprovacoes': C.Aprovacoes,
  '/painel/biblioteca': C.Biblioteca,
  '/painel/pedidos': C.Briefings,
  '/painel/galerias': C.Galerias,
  '/painel/tarefas': C.Tarefas,
  '/painel/campanhas': C.Campanhas,
  '/painel/briefings': C.Briefings,
  '/painel/comercial': C.Comercial,
  '/painel/financeiro': C.Financeiro,
  '/painel/relatorios': C.Relatorios,
  '/painel/integracoes': C.Integracoes,
  '/painel/configuracoes': C.Configuracoes,
  '/portal/calendario': C.Conteudo,
  '/portal/aprovacoes': C.Aprovacoes,
  '/portal/galerias': C.Galerias,
  '/portal/pagamentos': C.Financeiro,
  '/portal/contratos': C.Comercial,
  '/portal/relatorios': C.Relatorios,
  '/portal/pedidos': C.Briefings,
};

describe('inventário rota → módulo (ESPEC-FASE-5, P-D6)', () => {
  it('toda página e route handler do painel e do portal está classificado (e nada sobra no mapa)', () => {
    const pages = routes().filter((route) => /^\/(?:painel|portal)(?:\/|$)/.test(route));
    expect(pages.length).toBeGreaterThan(50);
    expect(pages).toEqual(Object.keys(ROUTE_MODULE).sort());
  });

  it('a página sob um item do menu é do módulo do item (exceto as exceções anotadas)', () => {
    const navHrefs = [...AGENCY_NAV, ...PORTAL_NAV]
      .map((item): string | null => item.href)
      .filter((href): href is string => href !== null && href !== '/painel' && href !== '/portal');
    for (const href of navHrefs) {
      expect(NAV_MODULE[href], href).toBeDefined();
    }
    const exceptions = new Set([
      '/painel/configuracoes/comercial',
      // Autorizações de imagem do cliente: módulo Calendário e posts (trilha C1).
      '/painel/clientes/[ulid]/autorizacoes',
      '/painel/clientes/[ulid]/autorizacoes/[consentUlid]',
      '/painel/clientes/[ulid]/autorizacoes/nova',
    ]);
    for (const [route, module] of Object.entries(ROUTE_MODULE)) {
      const owner = navHrefs
        .filter((href) => route === href || route.startsWith(`${href}/`))
        .sort((a, b) => b.length - a.length)[0];
      if (owner !== undefined && !exceptions.has(route)) {
        expect(module, route).toBe(NAV_MODULE[owner]);
      }
    }
  });
});
