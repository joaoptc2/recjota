import { ApprovalLinkAccess } from '../enums/approval-link-access';
import { ApprovalRole } from '../enums/approval-role';
import { RoleName } from '../enums/role-name';

/**
 * Papel efetivo na aprovação (ESPEC-FASE-5, A-D3 e A.6; regra pura da trilha P1, que passa à A1).
 *
 * - `client_admin`: vale `approval_role`; vazio = Decide.
 * - `client_viewer`: vale `approval_role`, mas Decide vira Revisa (o visualizador nunca decide);
 *   vazio = Revisa.
 * - Papel da agência ou sem papel: não se aplica (`null`).
 *
 * **Com as colunas nulas, tudo fica como hoje**: quem decide é o `client_admin`, o visualizador só
 * acompanha e comenta. O contexto da requisição (`RequestContext.approvalRoles`) usa o papel
 * **global** da conta como teto — o mesmo papel que decide hoje no portal (o teste "decidir segue
 * o papel global" da fila) —; a lista de pessoas da aprovação (e-mail, link e lembrete, trilha A1)
 * usa o papel do **vínculo** (`client_user.role`), como `approversOf` sempre fez (APROVACAO-294).
 */
export function effectiveApprovalRole(input: {
  accountRole: RoleName | null;
  approvalRole: ApprovalRole | null;
}): ApprovalRole | null {
  if (input.accountRole === RoleName.ClientAdmin) {
    return input.approvalRole ?? ApprovalRole.Decider;
  }
  if (input.accountRole === RoleName.ClientViewer) {
    if (input.approvalRole === null || input.approvalRole === ApprovalRole.Decider) {
      return ApprovalRole.Reviewer;
    }
    return input.approvalRole;
  }
  return null;
}

/**
 * Recebe os e-mails da aprovação (A-D3)? Vale `approval_emails`; vazio = só o `client_admin` (o
 * comportamento de hoje: o visualizador não recebe e-mail nem push).
 */
export function effectiveApprovalEmails(input: {
  accountRole: RoleName | null;
  approvalEmails: boolean | null;
}): boolean {
  return input.approvalEmails ?? input.accountRole === RoleName.ClientAdmin;
}

/** Comenta no pedido? Decide e Revisa comentam; quem só acompanha, não (A-D4). */
export function approvalRoleComments(role: ApprovalRole | null): boolean {
  return role === ApprovalRole.Decider || role === ApprovalRole.Reviewer;
}

/** Decide o pedido? Só Decide (A-D4, A-D5). */
export function approvalRoleDecides(role: ApprovalRole | null): boolean {
  return role === ApprovalRole.Decider;
}

/**
 * O papel cabe no teto da conta (A-D3)? O visualizador (`client_viewer`) nunca é Decide: a tela
 * recusa com "Esta pessoa só vê o portal…" em vez de gravar um papel que a leitura rebaixaria.
 * Pessoa sem conta não tem teto (`null` = qualquer papel).
 */
export function roleFitsAccount(accountRole: RoleName | null, role: ApprovalRole): boolean {
  return !(accountRole === RoleName.ClientViewer && role === ApprovalRole.Decider);
}

// ---------------------------------------------------------------------------
// Acesso do link mágico (A-D6)

/** O acesso do link que sai para cada papel: Decide decide, Revisa comenta, Acompanha só vê. */
export function linkAccessFor(role: ApprovalRole): ApprovalLinkAccess {
  switch (role) {
    case ApprovalRole.Decider:
      return ApprovalLinkAccess.Decide;
    case ApprovalRole.Reviewer:
      return ApprovalLinkAccess.Comment;
    case ApprovalRole.Follower:
      return ApprovalLinkAccess.View;
  }
}

const ACCESS_RANK: Readonly<Record<ApprovalLinkAccess, number>> = Object.freeze({
  view: 0,
  comment: 1,
  decide: 2,
});

/** O link decide? Só `decide` (o avulso de hoje e os importados ficam `decide`). */
export function accessDecides(access: ApprovalLinkAccess): boolean {
  return access === ApprovalLinkAccess.Decide;
}

/** O link comenta? `decide` e `comment`; `view` só lê (A-D4, A.10 item 5). */
export function accessComments(access: ApprovalLinkAccess): boolean {
  return ACCESS_RANK[access] >= ACCESS_RANK.comment;
}

/** Título do link de um post (o `<h1>` e a aba dizem a mesma coisa): o que o link deixa fazer. */
export function linkPostTitle(access: ApprovalLinkAccess): string {
  return access === ApprovalLinkAccess.Decide
    ? 'Aprovar post'
    : access === ApprovalLinkAccess.Comment
      ? 'Revisar post'
      : 'Acompanhar post';
}

/**
 * O acesso que vale agora para um link com destinatário: o menor entre o gravado na emissão e o do
 * papel atual da pessoa (rebaixar revoga os links, A-D9; isto cobre a tela aberta entre um e
 * outro). Sem pessoa (removida, sem o módulo Aprovações): só ver.
 */
export function narrowerAccess(
  linkAccess: ApprovalLinkAccess,
  current: ApprovalLinkAccess | null,
): ApprovalLinkAccess {
  if (current === null) {
    return ApprovalLinkAccess.View;
  }
  return ACCESS_RANK[current] < ACCESS_RANK[linkAccess] ? current : linkAccess;
}

// ---------------------------------------------------------------------------
// Lista de pessoas: a conta vence a pessoa sem conta de mesmo e-mail (A-D8)

export interface MergedApprovalPeople<M, G> {
  members: M[];
  /** Pessoas sem conta ativas cujo e-mail não é de nenhuma conta do cliente. */
  guests: G[];
  /** Pessoas sem conta com o e-mail de uma conta: a leitura as ignora e a tela pede a remoção. */
  shadowed: G[];
}

/**
 * Junta as pessoas com conta e as sem conta de um cliente. E-mail comparado sem diferenciar
 * maiúsculas (como a revogação por e-mail). A ordem de cada lista fica a de entrada.
 */
export function mergeApprovalPeople<M extends { email: string }, G extends { email: string }>(
  members: readonly M[],
  guests: readonly G[],
): MergedApprovalPeople<M, G> {
  const memberEmails = new Set(members.map((member) => member.email.toLowerCase()));
  const kept: G[] = [];
  const shadowed: G[] = [];
  for (const guest of guests) {
    if (memberEmails.has(guest.email.toLowerCase())) {
      shadowed.push(guest);
    } else {
      kept.push(guest);
    }
  }
  return { members: [...members], guests: kept, shadowed };
}

/** Junta nomes em pt-BR ("Ana", "Ana e Bia", "Ana, Bia e Caio"). */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) {
    return names[0] ?? '';
  }
  return `${names.slice(0, -1).join(', ')} e ${names.at(-1)}`;
}

// ---------------------------------------------------------------------------
// Textos (FA.5 e A.6, com a revisão adversarial)

export const APPROVAL_ROLE_MESSAGES = Object.freeze({
  sectionTitle: 'Pessoas da aprovação',
  anyDeciderApproves: 'Qualquer decisor aprova. A primeira decisão vale para todos.',
  empty:
    'Ninguém decide pelos posts deste cliente ainda. Convide alguém do cliente para o portal ou adicione uma pessoa sem conta.',
  noDecider: 'Sem decisor: os pedidos saem com link avulso, para você mandar pelo WhatsApp.',
  /** Pessoa com conta sem o módulo Aprovações (A.6 item 5, revisão adversarial). */
  noApprovalsModule:
    'Sem o módulo Aprovações: não recebe pedidos nem decide. Para ele decidir, libere Aprovações em Editar acesso.',
  /** A conta apareceu depois do cadastro sem conta (A-D8): a tela pede para remover a linha. */
  shadowedGuest:
    'Este e-mail agora tem conta no portal deste cliente: vale o papel da conta. Remova este cadastro sem conta.',
  withAccount: 'Com conta',
  withoutAccount: 'Sem conta',
  receivesEmail: (yes: boolean) => `Recebe e-mail: ${yes ? 'Sim' : 'Não'}`,
  viewerCannotDecide:
    'Esta pessoa só vê o portal, então não pode decidir. Mude o acesso dela para Aprovador e depois volte aqui.',
  guestEmailTaken:
    'Já existe uma pessoa com este e-mail neste cliente. Mude o papel dela na lista em vez de cadastrar de novo.',
  guestEmailIsMember:
    'Este e-mail já tem acesso ao portal deste cliente. Mude o papel da pessoa na lista.',
  guestNameRequired: 'Escreva o nome da pessoa.',
  guestNameTooLong: 'O nome pode ter no máximo 80 caracteres. Encurte e salve de novo.',
  guestEmailRequired: 'Escreva o e-mail da pessoa: os pedidos de aprovação chegam por ele.',
  guestEmailInvalid: 'Este e-mail não parece válido. Confira o endereço e salve de novo.',
  guestPhoneInvalid:
    'O WhatsApp precisa ter de 10 a 13 dígitos, com DDD (ex.: 81 99999-0000). Confira ou deixe em branco.',
  invalidRole: 'Escolha Decide, Revisa ou Acompanha.',
  invalidReceives: 'Escolha se a pessoa recebe os e-mails da aprovação.',
  personNotFound:
    'Esta pessoa não está mais entre as pessoas da aprovação deste cliente. Atualize a página para ver a lista atual.',
  roleSaved: (name: string, roleLabel: string, receives: boolean) =>
    `${name}: ${roleLabel}, ${receives ? 'recebe' : 'não recebe'} e-mail.`,
  linksRevoked: (name: string) => `Os links que ${name} tinha deixaram de valer.`,
  nothingChanged: (name: string) => `Nada mudou para ${name}.`,
  guestAdded: (name: string) => `${name} entrou nas pessoas da aprovação.`,
  guestSaved: (name: string) => `Dados de ${name} salvos.`,
  guestRemoved: (name: string) =>
    `${name} saiu das pessoas da aprovação. Os links que ela tinha deixaram de valer.`,
  guestRemoveConfirm: (name: string) =>
    `Remover ${name} das pessoas da aprovação? Os links que ela tem deixam de valer na hora.`,
  /** "Gerar link para {pessoa}" e a reemissão recusam quem não tem o módulo (A.6 item 5, 409). */
  noModuleForLink: (name: string) =>
    `${name} não tem o módulo Aprovações. Libere o módulo em Editar acesso e gere o link de novo.`,
  personLinkIssued: (name: string, accessLabel: string, emailed: boolean) =>
    `Link de ${name} emitido (${accessLabel.toLowerCase()})${emailed ? ' e enviado por e-mail' : ''}; os links anteriores desta pessoa para este post deixaram de valer. Copie o link abaixo ou mande por WhatsApp.`,
  personLinkEmailFailed: (name: string) =>
    `Link de ${name} emitido, mas o e-mail não saiu agora: um serviço interno está fora do ar. Copie o link abaixo ou mande por WhatsApp.`,
  personLinkNeedsPending:
    'Este post não está aguardando decisão. Envie o post para aprovação antes de gerar links.',
  generatePersonLink: (name: string) => `Gerar link para ${name}`,
  personLinksTitle: 'Link para cada pessoa',
  personLinksHint:
    'Para quem não recebe e-mail ou perdeu o link: gere o link da pessoa, com o acesso do papel dela, e mande pelo WhatsApp.',
  personLinkConnectionLost:
    'Sem conexão com o servidor: não deu para confirmar se o link foi gerado. Confira a conexão e atualize a página antes de tentar de novo.',
  /** "Gerar link" (link avulso) pergunta o acesso (A-D6). */
  anonymousAccessLegend: 'O link avulso serve para',
  anonymousAccessDecide: 'Para decidir',
  anonymousAccessComment: 'Só para comentar',
  // Link mágico
  linkReviewBanner: 'Você foi convidado a revisar. Comente o que achar; quem decide é a clínica.',
  linkViewBanner: 'Para acompanhar. Você não precisa fazer nada.',
  linkCommentCannotDecide:
    'Este link é para revisar: você pode comentar, mas a decisão é de quem aprova pela clínica.',
  linkViewCannotDecide:
    'Este link é só para acompanhar. Se precisa opinar, peça à agência um link de revisão.',
  /** Link com destinatário cujo papel atual não é mais Decide (ou que perdeu o módulo). */
  linkRecipientNoLongerDecides:
    'Quem recebeu este link não decide mais pelos posts deste cliente, então a decisão não foi registrada. Se precisa opinar, peça um link novo à agência.',
  // Portal
  portalReviewerBanner: (deciders: readonly string[]) =>
    deciders.length === 0
      ? 'Você revisa este cliente: comente o que achar.'
      : `Você revisa este cliente: comente o que achar. Quem decide: ${joinNames(deciders)}.`,
  portalFollowerBanner: 'Você acompanha este cliente. Não precisa fazer nada.',
  followerCannotComment:
    'Você acompanha este cliente e não comenta. Se precisa opinar, peça à agência para mudar seu papel para Revisa.',
  /** O papel ou o módulo mudou enquanto a tela estava aberta (portal, "Aprovar todos"). */
  portalNoLongerDecides:
    'O seu papel na aprovação deste cliente mudou e você não decide mais por aqui. Atualize a página para ver o que você pode fazer.',
  reviewerComments: (count: number) => `Comentários de revisores (${count})`,
  // Página do post: o acesso de cada link (A-D6)
  linkAccessNote: (label: string) => `Acesso: ${label}`,
});
