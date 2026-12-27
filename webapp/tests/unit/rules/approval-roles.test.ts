import { describe, expect, it } from 'vitest';
import { ApprovalRole, RoleName } from '@/shared/enums';
import {
  approvalRoleComments,
  approvalRoleDecides,
  effectiveApprovalEmails,
  effectiveApprovalRole,
} from '@/shared/rules/approval-roles';

/** Papel efetivo na aprovação (ESPEC-FASE-5, A-D3 e A.6). */
describe('effectiveApprovalRole', () => {
  it('com as colunas nulas, tudo como hoje: client_admin decide, client_viewer revisa', () => {
    expect(effectiveApprovalRole({ accountRole: RoleName.ClientAdmin, approvalRole: null })).toBe(
      'decider',
    );
    expect(effectiveApprovalRole({ accountRole: RoleName.ClientViewer, approvalRole: null })).toBe(
      'reviewer',
    );
  });

  it('o visualizador nunca decide: "Decide" vira "Revisa"', () => {
    expect(
      effectiveApprovalRole({ accountRole: RoleName.ClientViewer, approvalRole: 'decider' }),
    ).toBe('reviewer');
    expect(
      effectiveApprovalRole({ accountRole: RoleName.ClientViewer, approvalRole: 'follower' }),
    ).toBe('follower');
  });

  it('o aprovador pode ser rebaixado a Revisa ou Acompanha', () => {
    for (const role of ApprovalRole.values) {
      expect(effectiveApprovalRole({ accountRole: RoleName.ClientAdmin, approvalRole: role })).toBe(
        role,
      );
    }
  });

  it('papel da agência ou sem papel: não se aplica', () => {
    for (const accountRole of [...RoleName.agencyRoles(), null]) {
      expect(effectiveApprovalRole({ accountRole, approvalRole: 'decider' })).toBeNull();
    }
  });

  it('rótulos', () => {
    expect(ApprovalRole.values.map((role) => ApprovalRole.label(role))).toEqual([
      'Decide',
      'Revisa',
      'Acompanha',
    ]);
  });
});

describe('e-mails e o que cada papel faz (A-D4)', () => {
  it('e-mail: vale a coluna; nula = só o client_admin', () => {
    expect(
      effectiveApprovalEmails({ accountRole: RoleName.ClientAdmin, approvalEmails: null }),
    ).toBe(true);
    expect(
      effectiveApprovalEmails({ accountRole: RoleName.ClientViewer, approvalEmails: null }),
    ).toBe(false);
    expect(
      effectiveApprovalEmails({ accountRole: RoleName.ClientViewer, approvalEmails: true }),
    ).toBe(true);
    expect(
      effectiveApprovalEmails({ accountRole: RoleName.ClientAdmin, approvalEmails: false }),
    ).toBe(false);
  });

  it('Decide decide e comenta; Revisa só comenta; Acompanha nem um nem outro', () => {
    expect([approvalRoleDecides('decider'), approvalRoleComments('decider')]).toEqual([true, true]);
    expect([approvalRoleDecides('reviewer'), approvalRoleComments('reviewer')]).toEqual([
      false,
      true,
    ]);
    expect([approvalRoleDecides('follower'), approvalRoleComments('follower')]).toEqual([
      false,
      false,
    ]);
    expect([approvalRoleDecides(null), approvalRoleComments(null)]).toEqual([false, false]);
  });
});
