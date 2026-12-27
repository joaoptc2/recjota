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
 * o papel global" da fila) —; a escolha de destinatários de e-mail continua pelo papel do vínculo
 * (trilha A1).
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
