import { isNull } from 'drizzle-orm';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { redefinirSenha } from '@/app/_actions/auth';
import InvitationPage, {
  generateMetadata as invitationMetadata,
} from '@/app/(publico)/convite/[token]/page';
import LoginPage, { metadata as loginMetadata } from '@/app/(publico)/entrar/page';
import ForgotPasswordPage, {
  metadata as forgotMetadata,
} from '@/app/(publico)/esqueci-a-senha/page';
import FirstAccessPage from '@/app/(publico)/primeiro-acesso/page';
import ResetPasswordPage, {
  metadata as resetMetadata,
} from '@/app/(publico)/redefinir-senha/[token]/page';
import { generateMetadata as rootMetadata } from '@/app/layout';
import HomePage from '@/app/page';
import { GuestShell } from '@/components/layout/guest-shell';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { issuePasswordResetToken } from '@/server/auth/tokens';
import { getDb } from '@/server/db/client';
import { invitations, settings, users } from '@/server/db/schema';
import { invalidateAgencySettingsCache } from '@/server/modules/settings/agency';
import { firstAccessKey } from '@/server/modules/users/first-access-key';
import { RoleName } from '@/shared/enums';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createInvitation, createUser } from '../../helpers/factories';
import { expectRedirect, fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
// `connection()` só existe dentro de uma requisição do Next.
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  connection: async () => undefined,
}));

/**
 * As telas públicas (layout `guest` do Laravel) chamadas como o Next as chama:
 * a página devolve a casca `GuestShell` (Server Component assíncrono), que é
 * resolvida aqui e renderizada no servidor com os formulários. Com sessão, a
 * raiz e as telas de visitante mandam cada um para a sua área.
 */

type Query = Record<string, string | undefined>;

async function signIn(userId: number): Promise<void> {
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

/** Resolve a `GuestShell` devolvida pela página e devolve o HTML. */
async function renderGuest(page: ReactElement): Promise<string> {
  expect(page.type).toBe(GuestShell);
  const shell = await GuestShell(page.props as Parameters<typeof GuestShell>[0]);
  return renderToStaticMarkup(shell).replaceAll('<!-- -->', '');
}

function login(query: Query = {}) {
  return LoginPage({ searchParams: Promise.resolve(query) });
}

function resetPage(token: string, query: Query = {}) {
  return ResetPasswordPage({
    params: Promise.resolve({ token }),
    searchParams: Promise.resolve(query),
  });
}

function invitationPage(token: string) {
  return InvitationPage({ params: Promise.resolve({ token }) });
}

/** A tag `<input>` do campo `name` (ou de `id`, para o e-mail do convite, que não tem nome). */
function inputTag(html: string, attribute: 'name' | 'id', value: string): string {
  const tag = new RegExp(`<input\\b[^>]*\\b${attribute}="${value}"[^>]*>`).exec(html)?.[0];
  if (tag === undefined) {
    throw new Error(`Campo ${attribute}="${value}" não encontrado`);
  }
  return tag;
}

async function saveBranding(values: { name?: string; supportEmail?: string }): Promise<void> {
  const rows = [
    ...(values.name === undefined ? [] : [{ key: 'agency.name', value: values.name }]),
    ...(values.supportEmail === undefined
      ? []
      : [{ key: 'agency.support_email', value: values.supportEmail }]),
  ];
  await getDb()
    .insert(settings)
    .values(rows.map((row) => ({ ...row, clientId: null })));
  // Gravação direta no banco: apaga o cache como o caso de uso faz ao salvar.
  await invalidateAgencySettingsCache();
}

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  resetFakeRequest();
});

describe('raiz e telas de visitante com sessão', () => {
  it('a raiz leva o visitante ao login e cada tipo de usuário à sua área; conta desativada com sessão aberta vai ao login com o aviso (AUTH-009, AUTH-236)', async () => {
    await expectRedirect(HomePage(), '/entrar');

    const gestor = await createUser({ role: RoleName.Gestor });
    await signIn(gestor.id);
    await expectRedirect(HomePage(), '/painel');

    resetFakeRequest();
    const client = await createClient();
    const aprovador = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    await signIn(aprovador.id);
    await expectRedirect(HomePage(), '/portal');

    resetFakeRequest();
    const inativo = await createUser({ role: RoleName.Gestor });
    await signIn(inativo.id);
    await getDb().update(users).set({ isActive: false });
    await expectRedirect(HomePage(), '/entrar?conta=desativada');
    expect(fakeRequest.cookies.has(SESSION_COOKIE)).toBe(false);
  });

  it('telas de visitante mandam quem está logado para a sua área, inclusive com convite inválido; o convite aberto logado continua pendente (AUTH-010, AUTH-306)', async () => {
    const client = await createClient();
    const { token: inviteToken } = await createInvitation({
      email: 'novo@cliente.test',
      role: RoleName.ClientViewer,
      type: 'client',
      clientId: client.id,
    });
    const gestor = await createUser({ role: RoleName.Gestor });
    const aprovador = await createUser({ role: RoleName.ClientAdmin, clients: [client] });

    for (const [user, home] of [
      [gestor, '/painel'],
      [aprovador, '/portal'],
    ] as const) {
      resetFakeRequest();
      await signIn(user.id);
      await expectRedirect(login(), home);
      await expectRedirect(login({ voltar: '/painel/clientes' }), home);
      await expectRedirect(ForgotPasswordPage(), home);
      await expectRedirect(resetPage('x'.repeat(64), { email: 'a@agencia.test' }), home);
      await expectRedirect(invitationPage(inviteToken), home);
      await expectRedirect(invitationPage('y'.repeat(64)), home);
    }
    // O convite aberto por quem estava logado não foi aceito nem cancelado.
    const pending = await getDb().select().from(invitations).where(isNull(invitations.acceptedAt));
    expect(pending).toHaveLength(1);
    expect(pending[0]?.revokedAt).toBeNull();
    expect(pending[0]?.acceptedUserId).toBeNull();
  });

  it('metadata do convite com a sessão aberta: redireciona à área de quem está logado antes de ler o convite, também com convite inválido; sem sessão, o título ou o 404 (TELAS-002)', async () => {
    const client = await createClient();
    const { token: inviteToken } = await createInvitation({
      email: 'metadata@cliente.test',
      role: RoleName.ClientViewer,
      type: 'client',
      clientId: client.id,
    });
    const gestor = await createUser({ role: RoleName.Gestor });
    const aprovador = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    const metadataOf = (token: string) =>
      invitationMetadata({ params: Promise.resolve({ token }) });

    for (const [user, home] of [
      [gestor, '/painel'],
      [aprovador, '/portal'],
    ] as const) {
      resetFakeRequest();
      await signIn(user.id);
      await expectRedirect(metadataOf('y'.repeat(64)), home);
      await expectRedirect(metadataOf(inviteToken), home);
    }
    // Sem sessão: o convite válido dá o título e o inválido continua 404.
    resetFakeRequest();
    await expect(metadataOf(inviteToken)).resolves.toEqual({ title: 'Aceitar convite' });
    await expect(metadataOf('y'.repeat(64))).rejects.toThrow(/NEXT_HTTP_ERROR_FALLBACK;404/);
  });
});

describe('telas públicas: textos e campos do Laravel', () => {
  it('casca: nome da agência salvo em Configurações, subtítulo padrão, cartão, rodapé com mailto do suporte; sem e-mail de suporte, a reserva; título {tela} — {agência} (AUTH-178)', async () => {
    // Sem nada salvo: nome do .env e, sem e-mail de suporte, o rodapé de reserva.
    let html = await renderGuest(await login());
    expect(html).toContain('>Recjota</p>');
    expect(html).toContain('Gestão de conteúdo e aprovações');
    expect(html).toContain('Precisa de ajuda? Fale com a agência que convidou você.');
    expect(html).not.toContain('mailto:');

    await saveBranding({ name: 'Agência Nova', supportEmail: 'ajuda@agencia.test' });
    html = await renderGuest(await login());
    expect(html).toContain('>Agência Nova</p>');
    expect(html).toContain('Gestão de conteúdo e aprovações');
    // O formulário fica num cartão (.card), com o rodapé de ajuda depois dele.
    expect(html).toMatch(/class="card[^"]*"[^>]*>.*<form/s);
    expect(html).toMatch(
      /Precisa de ajuda\? <a class="underline" href="mailto:ajuda@agencia\.test">ajuda@agencia\.test<\/a>/,
    );
    // Coluna estreita centralizada (mobile-first).
    expect(html).toContain('w-full max-w-sm');
    // Título da aba: "{tela} — {agência}" (template do layout raiz).
    expect((await rootMetadata()).title).toEqual({
      default: 'Agência Nova',
      template: '%s — Agência Nova',
    });
    expect(loginMetadata.title).toBe('Entrar');
    expect(forgotMetadata.title).toBe('Recuperar senha');
    expect(resetMetadata.title).toBe('Nova senha');
  });

  it('login: e-mail (type email, autocomplete username, foco inicial), senha (current-password), Esqueci a senha, Entrar e o rodapé do convite; sem Manter conectado (AUTH-179, AUTH-180)', async () => {
    const html = await renderGuest(await login());
    const email = inputTag(html, 'name', 'email');
    expect(email).toContain('type="email"');
    expect(email).toContain('autoComplete="username"');
    expect(email).toContain('inputMode="email"');
    expect(email).toContain('maxLength="255"');
    expect(email).toContain('autofocus=""');
    const password = inputTag(html, 'name', 'password');
    expect(password).toContain('type="password"');
    expect(password).toContain('autoComplete="current-password"');
    expect(password).not.toContain('autofocus');
    expect(html).toContain('>E-mail</label>');
    expect(html).toContain('>Senha</label>');
    expect(html).toMatch(/<a[^>]*href="\/esqueci-a-senha"[^>]*>Esqueci a senha<\/a>/);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>.*Entrar.*<\/button>/s);
    expect(html).toContain(
      'O acesso é somente por convite. Se você é cliente e recebeu um link de aprovação por e-mail, pode aprovar direto por ele, sem senha.',
    );
    // "Manter conectado" saiu (ARQUITETURA §4.1): nenhuma caixa de seleção nem campo `remember`.
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain('name="remember"');
    expect(html).not.toContain('Manter conectado');
  });

  it('avisos da tela de login: conta desativada (erro) e senha redefinida (sucesso), só por chave conhecida; a URL nunca leva o texto (AUTH-110, AUTH-115, AUTH-181)', async () => {
    const disabled = await renderGuest(await login({ conta: 'desativada' }));
    // Alerta de erro (rose), lido pelo leitor de tela (role="status").
    expect(disabled).toMatch(
      /<div role="status" class="[^"]*bg-rose-50[^"]*">.*?Sua conta foi desativada\. Fale com a agência para reativá-la\.<\/div>/s,
    );
    // O aviso fica acima do formulário, não como erro do campo do e-mail.
    expect(disabled.indexOf('Sua conta foi desativada')).toBeLessThan(disabled.indexOf('<form'));
    expect(inputTag(disabled, 'name', 'email')).not.toContain('aria-invalid="true"');

    const reset = await renderGuest(await login({ aviso: 'senha-redefinida' }));
    // Alerta de sucesso (emerald).
    expect(reset).toMatch(
      /<div role="status" class="[^"]*bg-emerald-50[^"]*">.*?Senha redefinida\. Faça login com a nova senha\.<\/div>/s,
    );
    expect(reset.indexOf('Senha redefinida')).toBeLessThan(reset.indexOf('<form'));

    // Chave desconhecida (ou o texto na URL) não mostra nada.
    for (const query of [
      { conta: 'bloqueada' },
      { aviso: 'senha-alterada' },
      { aviso: 'Sua senha venceu, ligue para 0800' },
      { conta: 'Sua conta foi desativada. Fale com a agência para reativá-la.' },
    ]) {
      const html = await renderGuest(await login(query));
      expect(html, JSON.stringify(query)).not.toContain('role="status"');
      expect(html, JSON.stringify(query)).not.toContain('Sua conta foi desativada');
      expect(html, JSON.stringify(query)).not.toContain('0800');
    }
  });

  it('redefinir pela Server Action leva ao login com o aviso só por chave, sem entrar; com erro, volta ao formulário (AUTH-115, AUTH-181)', async () => {
    await createUser({ role: RoleName.Gestor, email: 'ana@agencia.test' });
    const issued = await issuePasswordResetToken('ana@agencia.test');
    if (issued.status !== 'created') throw new Error('token não emitido');
    const fields = (token: string) => {
      const data = new FormData();
      data.set('token', token);
      data.set('email', 'ana@agencia.test');
      data.set('password', 'senha-nova-123');
      data.set('passwordConfirmation', 'senha-nova-123');
      return data;
    };
    // Token errado: o formulário volta com o erro no campo do e-mail, sem redirecionar.
    expect(await redefinirSenha(null, fields('z'.repeat(64)))).toMatchObject({
      ok: false,
      errors: {
        email: ['Não foi possível redefinir a senha. O link pode ter expirado — peça um novo.'],
      },
    });
    await expectRedirect(
      redefinirSenha(null, fields(issued.token)),
      '/entrar?aviso=senha-redefinida',
    );
    // Não entrou: nenhuma sessão nem cookie.
    expect(fakeRequest.cookies.has(SESSION_COOKIE)).toBe(false);
  });

  it('esqueci a senha: subtítulo próprio, e-mail com foco inicial, Enviar link e Voltar ao login para /entrar (AUTH-182)', async () => {
    const html = await renderGuest(await ForgotPasswordPage());
    expect(html).toContain('Enviaremos um link para você criar uma nova senha');
    expect(html).not.toContain('Gestão de conteúdo e aprovações');
    const email = inputTag(html, 'name', 'email');
    expect(email).toContain('type="email"');
    expect(email).toContain('autofocus=""');
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>.*Enviar link.*<\/button>/s);
    expect(html).toMatch(/<a[^>]*href="\/entrar"[^>]*>Voltar ao login<\/a>/);
  });

  it('nova senha: subtítulo padrão, token oculto, e-mail do ?email= editável, nova senha e confirmação com new-password, foco na nova senha e o botão Redefinir senha (AUTH-015, AUTH-183)', async () => {
    const token = 'k'.repeat(64);
    const html = await renderGuest(await resetPage(token, { email: 'ana@agencia.test' }));
    expect(html).toContain('Gestão de conteúdo e aprovações');
    expect(inputTag(html, 'name', 'token')).toMatch(/type="hidden"[^>]*value="k{64}"/);
    const email = inputTag(html, 'name', 'email');
    expect(email).toContain('value="ana@agencia.test"');
    expect(email).not.toContain('disabled');
    expect(email).not.toContain('readOnly');
    expect(html).toContain('>Nova senha</label>');
    expect(html).toContain('>Confirme a nova senha</label>');
    expect(inputTag(html, 'name', 'password')).toContain('autoComplete="new-password"');
    // O e-mail já vem do link: o foco inicial vai para "Nova senha" (no Blade, nenhum; §15).
    expect(inputTag(html, 'name', 'password')).toContain('autofocus=""');
    expect(email).not.toContain('autofocus');
    expect(inputTag(html, 'name', 'passwordConfirmation')).toContain('autoComplete="new-password"');
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>.*Redefinir senha.*<\/button>/s);
    // Sem ?email=, o campo vem vazio (o token só é conferido no envio, AUTH-309).
    const blank = await renderGuest(await resetPage('qualquer-coisa'));
    expect(inputTag(blank, 'name', 'email')).not.toMatch(/value="[^"]/);
  });

  it('aceite do convite: título, subtítulo com o cliente ou a agência, papel em negrito, e-mail só num campo desabilitado, nome pré-preenchido e com foco, botão Ativar meu acesso (AUTH-184, AUTH-226)', async () => {
    await saveBranding({ name: 'Agência Nova' });
    const client = await createClient({ name: 'Acme Café' });
    const { token: clientToken } = await createInvitation({
      email: 'bia@acme.test',
      name: 'Bia Souza',
      role: RoleName.ClientAdmin,
      type: 'client',
      clientId: client.id,
    });
    const params = Promise.resolve({ token: clientToken });
    expect((await invitationMetadata({ params })).title).toBe('Aceitar convite');

    const html = await renderGuest(await invitationPage(clientToken));
    expect(html).toContain('>Acme Café</p>');
    expect(html).toContain(
      'Você foi convidado como <strong>Aprovador do cliente</strong>. Escolha uma senha para ativar seu acesso.',
    );
    const email = inputTag(html, 'id', 'invitation-email');
    expect(email).toContain('value="bia@acme.test"');
    expect(email).toContain('disabled=""');
    // Sem `name`: o e-mail nunca vai no envio; o aceite usa o do convite.
    expect(email).not.toContain('name=');
    const name = inputTag(html, 'name', 'name');
    expect(name).toContain('value="Bia Souza"');
    expect(name).toContain('autofocus=""');
    expect(html).toContain('>Seu nome</label>');
    expect(html).toContain('>Senha</label>');
    expect(html).toContain('>Confirme a senha</label>');
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>.*Ativar meu acesso.*<\/button>/s);

    // Convite da agência: o subtítulo é o nome da agência; sem nome no convite, o campo vem vazio.
    const { token: agencyToken } = await createInvitation({
      email: 'gil@agencia.test',
      name: null,
      role: RoleName.Gestor,
    });
    const agency = await renderGuest(await invitationPage(agencyToken));
    expect(agency).toContain('>Agência Nova</p>');
    expect(agency).toContain('<strong>Gestor de contas</strong>');
    expect(inputTag(agency, 'name', 'name')).not.toMatch(/value="[^"]/);
  });

  it('primeiro acesso: Seu acesso, o texto do proprietário, os campos com a dica de 10 caracteres e o botão Concluir instalação (AUTH-195)', async () => {
    const page = await FirstAccessPage({
      searchParams: Promise.resolve({ chave: firstAccessKey() }),
    });
    const html = await renderGuest(page);
    expect(html).toContain('Seu acesso');
    expect(html).toContain(
      'Este será o usuário <strong>proprietário</strong>, o único que pode excluir clientes.',
    );
    expect(html).toContain('>Seu nome</label>');
    expect(html).toContain('>Seu e-mail</label>');
    expect(html).toContain('>Senha</label>');
    expect(html).toContain('No mínimo 10 caracteres.');
    expect(html).toContain('>Confirme a senha</label>');
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>.*Concluir instalação.*<\/button>/s);
    expect(inputTag(html, 'name', 'email')).toContain('type="email"');
    expect(inputTag(html, 'name', 'name')).toContain('autofocus=""');
    // Sem a nota do installed.lock nem do cron (Adaptação 1).
    expect(html).not.toContain('installed.lock');
    expect(html).not.toContain('cron');
  });
});
