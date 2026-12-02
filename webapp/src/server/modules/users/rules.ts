import 'server-only';
import { isProductionPasswordPolicy } from '@/server/auth/pwned-passwords';
import type { PasswordPolicyOptions } from '@/shared/schemas/auth';

/**
 * Regras e textos do módulo de usuários (mensagens iguais às do Laravel
 * quando ele as define; ver docs/paridade/auth-usuarios-permissoes.md).
 */

/** Política de senha vigente (produção: 10+ com letra e número; fora: 8+). */
export function currentPasswordPolicy(): PasswordPolicyOptions {
  return { production: isProductionPasswordPolicy() };
}

export const MESSAGES = Object.freeze({
  invalidCredentials: 'E-mail ou senha incorretos.',
  inactiveAccount: 'Sua conta está desativada. Fale com a agência para reativá-la.',
  tooManyLoginAttempts: (seconds: number) =>
    `Muitas tentativas. Tente novamente em ${seconds} segundo${seconds === 1 ? '' : 's'}.`,
  passwordResetRequested:
    'Se este e-mail estiver cadastrado, enviamos um link para redefinir a senha.',
  passwordResetFailed:
    'Não foi possível redefinir a senha. O link pode ter expirado — peça um novo.',
  passwordResetDone: 'Senha redefinida. Faça login com a nova senha.',
  invitationNotFound:
    'Este convite não existe, já foi usado, foi cancelado ou venceu. Peça um novo convite a quem convidou você.',
  invitationEmailTaken:
    'Já existe uma conta com este e-mail. Entre pela tela de login ou use "Esqueci a senha" se não lembrar a senha.',
  inviteUserExists:
    'Já existe um usuário com este e-mail. Se ele foi desativado, reative-o na lista de usuários.',
  inviteClientRequired: 'Convite para papel de cliente precisa indicar o cliente.',
  inviteClientNotFound:
    'Não encontramos este cliente. Atualize a página e escolha o cliente de novo.',
  invalidRole: 'Escolha um papel válido.',
  invitePendingByOther:
    'Este e-mail já tem um convite pendente que você não pode cancelar. Peça a um administrador da agência para cancelá-lo e convide de novo.',
  inviteSent: (email: string) => `Convite enviado para ${email}. O link vale por 7 dias.`,
  inviteMailFailed:
    'O convite foi criado, mas o e-mail não pôde ser enviado agora. Envie o convite de novo em alguns minutos (o link anterior deixa de valer).',
  invitationRevoked: (email: string) =>
    `Convite de ${email} cancelado. O link deixou de funcionar.`,
  invitationNotPending:
    'Este convite não está mais pendente: ele já foi aceito, cancelado ou venceu. Atualize a página para ver a lista atual.',
  cannotToggleSelf: 'Você não pode desativar a própria conta. Peça a outro administrador.',
  onlyOwnerDeactivatesOwner: 'Só o proprietário da agência pode desativar outro proprietário.',
  lastActiveOwner:
    'Este é o único proprietário ativo. Convide outro proprietário em Configurações e, depois que ele aceitar o convite, desative este.',
  userReactivated: (name: string) => `${name} reativado(a).`,
  userDeactivated: (name: string) =>
    `${name} desativado(a). Ele(a) não consegue mais entrar; nada foi apagado.`,
  userNotFound:
    'Não encontramos este usuário na equipe da agência. Atualize a página para ver a lista atual.',
  firstOwnerUnavailable:
    'O primeiro acesso já foi feito: o proprietário da agência já existe. Entre pela tela de login.',
  firstAccessKeyInvalid:
    'Este link de primeiro acesso está incompleto ou não confere. Abra o link exibido no log do servidor (docker compose logs web) ou crie o proprietário pela linha de comando (create-owner).',
  firstOwnerCreated: 'Instalação concluída. Entre com o e-mail e a senha que você acabou de criar.',
});
