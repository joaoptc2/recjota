import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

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
