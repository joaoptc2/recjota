import 'server-only';
import { RATE_LIMITS, rateLimitIp, throttle } from '@/server/auth/rate-limit';
import { getRequestMeta } from '@/server/auth/request-meta';
import {
  clearSessionCookie,
  createSession,
  markFocusAfterLogin,
  readSessionToken,
  replaceSessionCookie,
} from '@/server/auth/session';
import { getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure, formFields, formText } from '@/server/lib/action-result';
import { NotFoundError } from '@/server/lib/errors';
import { RETURN_TO_PARAM, ROUTES } from '@/shared/routes';
import { acceptInvitation } from './actions/accept-invitation';
import { changeUserRole } from './actions/change-user-role';
import { linkUserToClient, unlinkUserFromClient } from './actions/client-membership';
import { createFirstOwner } from './actions/create-first-owner';
import { type InviteUserOptions, inviteUser } from './actions/invite-user';
import { login } from './actions/login';
import { logout } from './actions/logout';
import { requestPasswordReset } from './actions/request-password-reset';
import { resendInvitation } from './actions/resend-invitation';
import { resetPassword } from './actions/reset-password';
import { revokeInvitation } from './actions/revoke-invitation';
import { setUserModules } from './actions/set-user-modules';
import { toggleUserActive } from './actions/toggle-user-active';
import { isValidFirstAccessKey } from './first-access-key';
import { MESSAGES } from './rules';

/**
 * Funções prontas para as Server Actions da interface: recebem o FormData
 * (ou o ULID), aplicam o teto de requisições por IP da rota, chamam o caso
 * de uso, gravam/apagam o cookie da sessão e devolvem `ActionResult` com
 * mensagens em pt-BR. A Server Action ('use server') em src/app só repassa:
 *
 *   'use server';
 *   export async function entrar(_: unknown, formData: FormData) {
 *     const result = await loginAction(formData);
 *     if (result.ok && result.redirectTo) redirect(result.redirectTo);
 *     return result;
 *   }
 *
 * O Next confere o cabeçalho Origin de toda Server Action (CSRF).
 */

function emailValue(formData: FormData): Record<string, string> {
  const email = formText(formData, 'email');
  return email === undefined ? {} : { email: email.trim() };
}

/** Login (`/entrar`). Sucesso grava o cookie e devolve a URL de destino. */
export async function loginAction(formData: FormData): Promise<ActionResult> {
  try {
    const meta = await getRequestMeta();
    await throttle(RATE_LIMITS.loginRequests, rateLimitIp(meta.ip));
    const result = await login(
      {
        ...formFields(formData, ['email', 'password']),
        returnTo: formText(formData, 'returnTo') ?? formText(formData, RETURN_TO_PARAM),
      },
      meta,
    );
    await replaceSessionCookie(result.token, result.session.expiresAt);
    await markFocusAfterLogin(result.redirectTo);
    return { ok: true, redirectTo: result.redirectTo };
  } catch (error) {
    return actionFailure(error, { values: emailValue(formData) });
  }
}

/** Sair (`/sair`): apaga a sessão e o cookie (e a inscrição de avisos deste aparelho, se veio). */
export async function logoutAction(formData?: FormData): Promise<ActionResult> {
  try {
    const result = await logout(await readSessionToken(), {
      pushEndpoint: formData === undefined ? undefined : formText(formData, 'pushEndpoint'),
    });
    await clearSessionCookie();
    return { ok: true, redirectTo: result.redirectTo };
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Esqueci a senha": sempre a mesma mensagem de sucesso. */
export async function requestPasswordResetAction(formData: FormData): Promise<ActionResult> {
  try {
    const meta = await getRequestMeta();
    await throttle(RATE_LIMITS.forgotPassword, rateLimitIp(meta.ip));
    const result = await requestPasswordReset(formFields(formData, ['email']));
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error, { values: emailValue(formData) });
  }
}

/** Redefinição de senha: sucesso leva ao login com a mensagem de status. */
export async function resetPasswordAction(formData: FormData): Promise<ActionResult> {
  try {
    const meta = await getRequestMeta();
    await throttle(RATE_LIMITS.resetPassword, rateLimitIp(meta.ip));
    const result = await resetPassword(
      formFields(formData, ['token', 'email', 'password', 'passwordConfirmation']),
    );
    return { ok: true, message: result.message, redirectTo: result.redirectTo };
  } catch (error) {
    return actionFailure(error, { values: emailValue(formData) });
  }
}

/** Aceite de convite: cria a conta, já entra e devolve a área do usuário. */
export async function acceptInvitationAction(
  token: string,
  formData: FormData,
): Promise<ActionResult> {
  const name = formText(formData, 'name');
  try {
    const meta = await getRequestMeta();
    await throttle(RATE_LIMITS.acceptInvitation, rateLimitIp(meta.ip));
    const result = await acceptInvitation(
      token,
      formFields(formData, ['name', 'password', 'passwordConfirmation']),
      meta,
    );
    await replaceSessionCookie(result.token, result.session.expiresAt);
    await markFocusAfterLogin(result.redirectTo);
    return { ok: true, redirectTo: result.redirectTo };
  } catch (error) {
    return actionFailure(error, { values: name === undefined ? {} : { name: name.trim() } });
  }
}

/**
 * Primeiro proprietário (`/primeiro-acesso`): exige a chave de instalação
 * (`chave`, derivada da APP_KEY e impressa no log do start) e cria o owner
 * já entrando (sessão + cookie), indo para o painel. Chave ausente ou errada
 * → 404, igual a "indisponível", sem criar nada. O `npm run create-owner`
 * (operador com acesso ao servidor) não pede chave nem loga.
 */
export async function createFirstOwnerAction(formData: FormData): Promise<ActionResult> {
  const fields = formFields(formData, ['name', 'email', 'password', 'passwordConfirmation']);
  try {
    const meta = await getRequestMeta();
    await throttle(RATE_LIMITS.firstAccess, rateLimitIp(meta.ip));
    if (!isValidFirstAccessKey(formText(formData, 'chave'))) {
      throw new NotFoundError(MESSAGES.firstAccessKeyInvalid);
    }
    const result = await createFirstOwner(fields);
    const { token, session } = await createSession(result.user.id, meta);
    await replaceSessionCookie(token, session.expiresAt);
    await markFocusAfterLogin(ROUTES.agencyHome);
    return { ok: true, redirectTo: ROUTES.agencyHome };
  } catch (error) {
    return actionFailure(error, {
      values: { name: fields.name?.trim() ?? '', email: fields.email?.trim() ?? '' },
    });
  }
}

/**
 * Convite: nome, e-mail, papel e, para papel de cliente, o cliente. Em
 * Configurações vai com `scope: 'agency'` (só papéis da equipe, AUTH-117);
 * na página do cliente, sem escopo (o cliente vem no formulário).
 */
export async function inviteUserAction(
  formData: FormData,
  options: InviteUserOptions = {},
): Promise<ActionResult<{ role: string }>> {
  const fields = formFields(formData, ['name', 'email', 'role', 'clientUlid', 'modulesMode']);
  // As caixas de "Escolher módulos" (ESPEC-FASE-5, P-D10): um valor por caixa marcada.
  const modules = formTexts(formData, 'modules');
  try {
    const ctx = await getRequestContext();
    const result = await inviteUser(ctx, { ...fields, modules }, options);
    // O papel escolhido continua selecionado para o próximo convite (AUTH-041).
    return { ok: true, message: result.message, data: { role: result.invitation.role } };
  } catch (error) {
    return actionFailure(error, {
      values: {
        name: fields.name?.trim() ?? '',
        email: fields.email?.trim() ?? '',
        role: fields.role ?? '',
        // Na recusa, o bloco "Acesso" volta como estava (as caixas, separadas por vírgula), quando
        // veio no envio.
        ...(fields.modulesMode !== undefined ? { modulesMode: fields.modulesMode } : {}),
        ...(modules.length > 0 ? { modules: modules.join(',') } : {}),
      },
    });
  }
}

/** Cancelar convite pendente (pelo ULID do convite). */
export async function revokeInvitationAction(invitationUlid: string): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await revokeInvitation(ctx, invitationUlid);
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error);
  }
}

/**
 * Desativar/reativar usuário da agência (pelo ULID do usuário e o estado pretendido: `false` em
 * "Desativar", `true` em "Ativar"; o caso de uso valida).
 */
export async function toggleUserActiveAction(
  userUlid: string,
  active: unknown,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await toggleUserActive(ctx, userUlid, { active });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error);
  }
}

/** Reenviar convite pendente (novo link, mais 7 dias; o anterior deixa de valer). */
export async function resendInvitationAction(invitationUlid: string): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await resendInvitation(ctx, invitationUlid);
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error);
  }
}

/**
 * Mudar o papel de um usuário (campo `role`). Quando a troca tira módulos da lista escolhida, o
 * retorno leva o endereço do "Editar acesso" da pessoa (`reviewHref`), mostrado como "Revisar
 * módulos" junto do aviso (LENTE-07).
 */
export async function changeUserRoleAction(
  userUlid: string,
  formData: FormData,
): Promise<ActionResult<{ reviewHref: string | null }>> {
  try {
    const ctx = await getRequestContext();
    const result = await changeUserRole(ctx, userUlid, formFields(formData, ['role']));
    return { ok: true, message: result.message, data: { reviewHref: result.reviewHref } };
  } catch (error) {
    return actionFailure(error);
  }
}

/**
 * "Salvar módulos" (ESPEC-FASE-5, P.4): `mode` (`all`/`custom`), uma entrada `modules` por caixa
 * marcada e a assinatura mostrada (`expected`).
 */
export async function setUserModulesAction(
  userUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const fields = formFields(formData, ['mode', 'expected']);
  const modules = formTexts(formData, 'modules');
  try {
    const ctx = await getRequestContext();
    const result = await setUserModules(ctx, userUlid, { ...fields, modules });
    return { ok: true, message: result.message };
  } catch (error) {
    // Na recusa, as caixas voltam como a pessoa deixou (separadas por vírgula).
    return actionFailure(error, {
      values: { mode: fields.mode ?? '', modules: modules.join(',') },
    });
  }
}

/** Todos os valores de texto de um campo repetido (caixas marcadas). */
function formTexts(formData: FormData, name: string): string[] {
  return formData.getAll(name).filter((value): value is string => typeof value === 'string');
}

/** Dar acesso a um cliente para alguém da equipe (campo `userUlid`). */
export async function linkUserToClientAction(
  clientUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await linkUserToClient(ctx, clientUlid, formFields(formData, ['userUlid']));
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error);
  }
}

/** Remover o acesso de alguém a um cliente. */
export async function unlinkUserFromClientAction(
  clientUlid: string,
  userUlid: string,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await unlinkUserFromClient(ctx, clientUlid, userUlid);
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error);
  }
}
