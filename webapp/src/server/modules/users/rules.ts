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

/**
 * Que links a revogação ao perder acesso desativou (G8; comerciais no passo C9): o texto cita só
 * as áreas que tinham link. Sem galeria nem comercial, o texto é o de antes ("os links de
 * aprovação").
 */
export function revokedLinksNoun(revoked: {
  approvalLinks: number;
  galleryLinks: number;
  commercialLinks?: number;
}): string {
  const areas = [
    revoked.approvalLinks > 0 ? 'de aprovação' : null,
    revoked.galleryLinks > 0 ? 'de galeria' : null,
    (revoked.commercialLinks ?? 0) > 0 ? 'de orçamento ou contrato' : null,
  ].filter((area): area is string => area !== null);
  if (areas.length === 0) {
    return 'links de aprovação';
  }
  const last = areas.pop() as string;
  return areas.length === 0 ? `links ${last}` : `links ${areas.join(', ')} e ${last}`;
}

/**
 * Trava de transação que serializa as mudanças de ativação e de papel (regra
 * do último owner, AUTH-049): dois pedidos simultâneos não deixam a agência
 * sem proprietário ativo.
 */
export const OWNER_GUARD_LOCK = 7_401_001;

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
  inviteNotPossible:
    'Não foi possível convidar este e-mail. Peça a um administrador da agência para conferir.',
  inviteRateLimited: (wait: string) =>
    `Muitos convites em pouco tempo. Aguarde ${wait} e convide de novo.`,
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
    'Este é o único proprietário ativo. Promova outro usuário a proprietário antes de desativá-lo.',
  userReactivated: (name: string) => `${name} reativado(a).`,
  /** Pedido de página desatualizada que já está no estado pretendido (nada muda, revisão E4). */
  userAlreadyInactive: (name: string) => `${name} já estava desativado(a). Nada mudou.`,
  userAlreadyActive: (name: string) => `${name} já estava ativo(a). Nada mudou.`,
  userDeactivated: (name: string) =>
    `${name} desativado(a). Ele(a) não consegue mais entrar; nada foi apagado.`,
  userDeactivatedLinksRevoked: (name: string, links = 'links de aprovação') =>
    `${name} desativado(a). Ele(a) não consegue mais entrar e os ${links} enviados a ele(a) deixaram de valer; nada foi apagado.`,
  userNotFound:
    'Não encontramos este usuário na equipe da agência. Atualize a página para ver a lista atual.',
  invitationResent: (email: string) =>
    `Convite reenviado para ${email}. O link anterior deixou de funcionar e o novo vale por 7 dias.`,
  cannotChangeOwnRole: 'Você não pode mudar o próprio papel. Peça a outro administrador.',
  onlyOwnerManagesOwner: 'Só o proprietário da agência pode dar ou tirar o papel de proprietário.',
  lastActiveOwnerRole:
    'Este é o único proprietário ativo. Promova outro usuário a proprietário antes de mudar o papel dele.',
  roleOutsideUserType: (type: 'agency' | 'client') =>
    type === 'agency'
      ? 'Escolha um papel da equipe da agência (proprietário, administrador, gestor ou criador). Para dar acesso a alguém do cliente, envie um convite.'
      : 'Escolha um papel do cliente (aprovador ou visualizador). Para alguém da agência, envie um convite da equipe.',
  roleChanged: (name: string, roleLabel: string) => `${name} agora é ${roleLabel}.`,
  roleChangedLinksRevoked: (name: string, roleLabel: string, links = 'links de aprovação') =>
    `${name} agora é ${roleLabel}. Os ${links} enviados a essa pessoa deixaram de valer.`,
  roleUnchanged: (name: string, roleLabel: string) => `${name} já é ${roleLabel}. Nada mudou.`,
  memberNotLinkable:
    'Escolha alguém da equipe da agência com papel de gestor de contas ou criador de conteúdo (proprietário e administrador já enxergam todos os clientes).',
  memberAlreadyLinked: (name: string) => `${name} já tem acesso a este cliente.`,
  memberLinked: (name: string, client: string) => `${name} agora tem acesso a ${client}.`,
  memberNotLinked:
    'Esta pessoa já não tem acesso a este cliente. Atualize a página para ver a lista atual.',
  cannotUnlinkSelf: 'Você não pode remover o seu próprio acesso. Peça a outro administrador.',
  memberUnlinked: (name: string, client: string) => `${name} não tem mais acesso a ${client}.`,
  memberUnlinkedWithLinks: (name: string, client: string, links = 'links de aprovação') =>
    `${name} não tem mais acesso a ${client}. Os ${links} enviados a essa pessoa para este cliente deixaram de valer.`,
  /**
   * Confirmação de "Remover acesso" na página do cliente. Para quem é do cliente, diz que os links
   * de aprovação **e de galeria** enviados à pessoa para este cliente deixam de valer (a remoção
   * revoga os dois, G8; antes o diálogo citava só os de aprovação). Para a equipe da agência, só o
   * acesso (se houver link revogado, o retorno depois diz).
   */
  memberUnlinkConfirm: (name: string, client: string, isAgency: boolean) =>
    isAgency
      ? `Remover o acesso de ${name} a ${client}? A pessoa deixa de ver este cliente na próxima página que abrir.`
      : `Remover o acesso de ${name} a ${client}? A pessoa deixa de ver este cliente na próxima página que abrir, e os links de aprovação e de galeria enviados a ela para este cliente deixam de valer.`,
  firstOwnerUnavailable:
    'O primeiro acesso já foi feito: o proprietário da agência já existe. Entre pela tela de login.',
  firstAccessKeyInvalid:
    'Este link de primeiro acesso está incompleto ou não confere. Abra o link exibido no log do serviço que prepara o banco (docker compose logs migrate) ou crie o proprietário pela linha de comando (create-owner).',
  firstOwnerCreated: 'Instalação concluída. Entre com o e-mail e a senha que você acabou de criar.',

  // Módulos por usuário (ESPEC-FASE-5, P.5; trilha P2)
  modulesSaved: (name: string) =>
    `Módulos de ${name} salvos. A mudança vale na próxima página que a pessoa abrir.`,
  modulesSavedLinksRevoked: (name: string, links: string) =>
    `Módulos de ${name} salvos. A mudança vale na próxima página que a pessoa abrir. Os ${links} enviados a essa pessoa deixaram de valer.`,
  modulesUnchanged: (name: string) => `${name} já tinha esses módulos. Nada mudou.`,
  modulesEmpty: (audience: 'agency' | 'portal') =>
    audience === 'agency'
      ? 'Escolha pelo menos um módulo. Para tirar todo o acesso, use Desativar na lista da equipe.'
      : 'Escolha pelo menos um módulo. Para tirar todo o acesso, use Remover acesso na página do cliente.',
  modulesDependency: (module: string, requires: string) =>
    `${module} precisa de ${requires}. Marque os dois ou desmarque ${module}.`,
  modulesOutsideRole: (roleLabel: string, module: string) =>
    `O papel ${roleLabel} não abre ${module}. Mude o papel antes ou desmarque o módulo.`,
  modulesActorLacks: (module: string) =>
    `Você não tem o módulo ${module}: só quem tem pode dar ou tirar. Peça ao proprietário.`,
  modulesAllWithoutAll:
    'Você não tem todos os módulos que o papel permite. Escolha só os que você tem, ou peça ao proprietário.',
  modulesChangedMeanwhile: (name: string) =>
    `Os módulos de ${name} mudaram enquanto você editava. Atualize a página e confira antes de salvar.`,
  cannotChangeOwnModules: 'Você não pode mudar os próprios módulos. Peça a outro administrador.',
  ownerHasAllModules:
    'O proprietário sempre tem todos os módulos e não pode ser restringido. Para limitar o acesso, mude o papel da pessoa antes.',
  modulesNoRole:
    'Esta pessoa está sem papel e não abre nenhum módulo. Escolha um papel antes de escolher os módulos.',
  /** Troca de papel que cortou módulos de uma lista escolhida (P-D11). */
  roleChangedModulesLost: (name: string, roleLabel: string, count: number) =>
    `${name} agora é ${roleLabel}. Com este papel, a pessoa fica com ${count} ${count === 1 ? 'módulo' : 'módulos'}. Revise em Editar acesso.`,
  roleChangedNoModules: (name: string, roleLabel: string) =>
    `${name} agora é ${roleLabel}. Com este papel, a pessoa fica sem nenhum módulo e só vê o painel. Revise em Editar acesso.`,
  /** Troca de papel feita por quem não tem todos os módulos do papel novo (revisão adversarial). */
  roleChangedGrantable: (name: string, roleLabel: string, modules: string) =>
    `${name} agora é ${roleLabel}, com os módulos que você pode dar (${modules}). Para liberar outros, peça ao proprietário.`,
  roleChangeNoGrantableModules: (name: string, roleLabel: string) =>
    `Você não tem nenhum dos módulos que o papel ${roleLabel} abre: ${name} ficaria sem acesso a nada. Peça ao proprietário para fazer a troca.`,
  /** Frase dos links revogados, para juntar a outra mensagem de sucesso. */
  linksRevokedSentence: (links: string) => `Os ${links} enviados a essa pessoa deixaram de valer.`,
  /** Convite (P-D10). */
  inviteNoGrantableModules: (roleLabel: string) =>
    `Você não tem nenhum dos módulos que o papel ${roleLabel} abre, então não pode convidar alguém com esse papel. Peça ao proprietário.`,
});
