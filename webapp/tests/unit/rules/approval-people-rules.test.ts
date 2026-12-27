import { describe, expect, it } from 'vitest';
import { ApprovalLinkAccess, ApprovalRole, RoleName } from '@/shared/enums';
import {
  APPROVAL_ROLE_MESSAGES,
  accessComments,
  accessDecides,
  joinNames,
  linkAccessFor,
  linkPostTitle,
  mergeApprovalPeople,
  narrowerAccess,
  roleFitsAccount,
} from '@/shared/rules/approval-roles';
import {
  approvalGuestSchema,
  memberApprovalRoleSchema,
  personLinkSchema,
  submitApprovalSchema,
} from '@/shared/schemas/approvals';

/**
 * Regras puras e formulários das pessoas da aprovação (ESPEC-FASE-5, trilha A1; A-D3, A-D6, A-D8,
 * FA.8 "Unit"): o acesso do link por papel, o menor acesso quando o papel cai, o teto do
 * visualizador, a conta que vence o cadastro sem conta e o Zod dos formulários (NUL, marcas de
 * direção, tamanhos).
 */

const ULID = '01JABCDEFGHJKMNPQRSTVWXYZ0';

describe('acesso do link por papel (A-D6)', () => {
  it('Decide decide, Revisa só comenta, Acompanha só vê', () => {
    expect(linkAccessFor(ApprovalRole.Decider)).toBe(ApprovalLinkAccess.Decide);
    expect(linkAccessFor(ApprovalRole.Reviewer)).toBe(ApprovalLinkAccess.Comment);
    expect(linkAccessFor(ApprovalRole.Follower)).toBe(ApprovalLinkAccess.View);
    expect(ApprovalLinkAccess.values.map((access) => ApprovalLinkAccess.label(access))).toEqual([
      'Decide',
      'Só comenta',
      'Só vê',
    ]);
  });

  it('o título do link (h1 e aba) diz o que ele deixa fazer', () => {
    expect(ApprovalLinkAccess.values.map(linkPostTitle)).toEqual([
      'Aprovar post',
      'Revisar post',
      'Acompanhar post',
    ]);
  });

  it('só o link "decidir" decide; "decidir" e "comentar" comentam; "só ver" não comenta', () => {
    expect(ApprovalLinkAccess.values.filter(accessDecides)).toEqual([ApprovalLinkAccess.Decide]);
    expect(ApprovalLinkAccess.values.filter(accessComments)).toEqual([
      ApprovalLinkAccess.Decide,
      ApprovalLinkAccess.Comment,
    ]);
  });

  it('o acesso que vale é o menor entre o gravado e o do papel atual; sem pessoa, só ver', () => {
    const { Decide, Comment, View } = ApprovalLinkAccess;
    expect(narrowerAccess(Decide, Decide)).toBe(Decide);
    expect(narrowerAccess(Decide, Comment)).toBe(Comment);
    expect(narrowerAccess(Decide, View)).toBe(View);
    // Subir de papel não amplia o link já emitido.
    expect(narrowerAccess(Comment, Decide)).toBe(Comment);
    expect(narrowerAccess(View, Decide)).toBe(View);
    expect(narrowerAccess(Decide, null)).toBe(View);
    expect(narrowerAccess(Comment, null)).toBe(View);
  });
});

describe('teto do papel e lista de pessoas (A-D3, A-D8)', () => {
  it('o visualizador do portal nunca é Decide; o aprovador e a pessoa sem conta podem tudo', () => {
    expect(roleFitsAccount(RoleName.ClientViewer, ApprovalRole.Decider)).toBe(false);
    expect(roleFitsAccount(RoleName.ClientViewer, ApprovalRole.Reviewer)).toBe(true);
    expect(roleFitsAccount(RoleName.ClientViewer, ApprovalRole.Follower)).toBe(true);
    for (const role of ApprovalRole.values) {
      expect(roleFitsAccount(RoleName.ClientAdmin, role)).toBe(true);
      expect(roleFitsAccount(null, role)).toBe(true);
    }
  });

  it('a conta vence o cadastro sem conta de mesmo e-mail (sem diferenciar maiúsculas); a ordem fica', () => {
    const members = [{ email: 'Joana@Clinica.test', name: 'Joana' }];
    const guests = [
      { email: 'helena@clinica.test', name: 'Helena' },
      { email: 'joana@clinica.TEST', name: 'Joana (antigo)' },
      { email: 'ana@clinica.test', name: 'Ana' },
    ];
    expect(mergeApprovalPeople(members, guests)).toEqual({
      members,
      guests: [guests[0], guests[2]],
      shadowed: [guests[1]],
    });
    expect(mergeApprovalPeople([], guests).shadowed).toEqual([]);
  });

  it('nomes em pt-BR ("Ana", "Ana e Bia", "Ana, Bia e Caio") e a faixa do revisor no portal', () => {
    expect(joinNames([])).toBe('');
    expect(joinNames(['Ana'])).toBe('Ana');
    expect(joinNames(['Ana', 'Bia'])).toBe('Ana e Bia');
    expect(joinNames(['Ana', 'Bia', 'Caio'])).toBe('Ana, Bia e Caio');
    expect(APPROVAL_ROLE_MESSAGES.portalReviewerBanner([])).toBe(
      'Você revisa este cliente: comente o que achar.',
    );
    expect(APPROVAL_ROLE_MESSAGES.portalReviewerBanner(['Ana', 'Bia'])).toBe(
      'Você revisa este cliente: comente o que achar. Quem decide: Ana e Bia.',
    );
    expect(APPROVAL_ROLE_MESSAGES.reviewerComments(2)).toBe('Comentários de revisores (2)');
    expect(APPROVAL_ROLE_MESSAGES.noModuleForLink('Joana')).toBe(
      'Joana não tem o módulo Aprovações. Libere o módulo em Editar acesso e gere o link de novo.',
    );
  });
});

describe('formulários das pessoas da aprovação (Zod)', () => {
  it('pessoa sem conta: nome limpo (NUL e marcas de direção fora), e-mail em minúsculas, WhatsApp só dígitos, caixa marcada = recebe e-mail', () => {
    const parsed = approvalGuestSchema.parse({
      clientUlid: ULID,
      guestUlid: '  ',
      name: '  Dra.\u0000 Helena\u202E  ',
      email: '  Helena@Clinica.TEST ',
      phone: '+55 (81) 9 9999-0000',
      role: ApprovalRole.Reviewer,
      receivesEmail: 'on',
    });
    expect(parsed).toEqual({
      clientUlid: ULID,
      guestUlid: null,
      name: 'Dra. Helena',
      email: 'helena@clinica.test',
      phone: '5581999990000',
      role: ApprovalRole.Reviewer,
      receivesEmail: true,
    });
    expect(
      approvalGuestSchema.parse({
        clientUlid: ULID,
        name: 'Sem WhatsApp',
        email: 'a@b.test',
        role: ApprovalRole.Follower,
      }),
    ).toMatchObject({ phone: null, receivesEmail: false, guestUlid: null });
  });

  it('pessoa sem conta: nome vazio ou com mais de 80 caracteres, e-mail inválido, WhatsApp curto e papel desconhecido trazem a mensagem do campo', () => {
    const result = approvalGuestSchema.safeParse({
      clientUlid: ULID,
      name: 'x'.repeat(81),
      email: 'nao-e-email',
      phone: '81 9999',
      role: 'chefe',
    });
    expect(result.success).toBe(false);
    const messages = result.error?.issues.map((issue) => [issue.path.join('.'), issue.message]);
    expect(messages).toEqual(
      expect.arrayContaining([
        ['name', APPROVAL_ROLE_MESSAGES.guestNameTooLong],
        ['email', APPROVAL_ROLE_MESSAGES.guestEmailInvalid],
        ['phone', APPROVAL_ROLE_MESSAGES.guestPhoneInvalid],
        ['role', APPROVAL_ROLE_MESSAGES.invalidRole],
      ]),
    );
    const empty = approvalGuestSchema.safeParse({
      clientUlid: ULID,
      name: '\u0000 \u200F',
      email: '',
      role: ApprovalRole.Decider,
    });
    expect(empty.error?.issues.map((issue) => issue.message)).toEqual(
      expect.arrayContaining([
        APPROVAL_ROLE_MESSAGES.guestNameRequired,
        APPROVAL_ROLE_MESSAGES.guestEmailRequired,
      ]),
    );
  });

  it('papel de quem tem conta: "default" ou um dos papéis; "recebe e-mail" default/yes/no', () => {
    expect(
      memberApprovalRoleSchema.parse({
        clientUlid: ULID,
        userUlid: ULID,
        role: 'default',
        receivesEmail: 'no',
      }),
    ).toMatchObject({ role: 'default', receivesEmail: 'no' });
    const bad = memberApprovalRoleSchema.safeParse({
      clientUlid: ULID,
      userUlid: ULID,
      role: 'owner',
      receivesEmail: 'talvez',
    });
    expect(bad.error?.issues.map((issue) => issue.message)).toEqual([
      APPROVAL_ROLE_MESSAGES.invalidRole,
      APPROVAL_ROLE_MESSAGES.invalidReceives,
    ]);
  });

  it('"Gerar link para {pessoa}": versão da tela opcional (inválida = não confere); acesso do avulso só decide ou comenta', () => {
    expect(
      personLinkSchema.parse({ postUlid: ULID, personUlid: ULID, expectedVersion: 'x' }),
    ).toMatchObject({ expectedVersion: null });
    expect(
      personLinkSchema.parse({ postUlid: ULID, personUlid: ULID, expectedVersion: '3' }),
    ).toMatchObject({ expectedVersion: 3 });
    expect(
      submitApprovalSchema.parse({ postUlid: ULID, anonymousAccess: 'comment' }),
    ).toMatchObject({ anonymousAccess: ApprovalLinkAccess.Comment });
    // "Só ver" não é opção do avulso: valor desconhecido volta ao padrão (para decidir).
    expect(submitApprovalSchema.parse({ postUlid: ULID, anonymousAccess: 'view' })).toMatchObject({
      anonymousAccess: ApprovalLinkAccess.Decide,
    });
    expect(submitApprovalSchema.parse({ postUlid: ULID })).toMatchObject({
      anonymousAccess: ApprovalLinkAccess.Decide,
    });
  });
});
