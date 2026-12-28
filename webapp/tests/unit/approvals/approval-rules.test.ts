import { describe, expect, it } from 'vitest';
import { ApprovalStatus, PostStatus } from '@/shared/enums';
import {
  APPROVAL_MESSAGES,
  approvalDueAt,
  approvalRoute,
  captionExcerpt,
  deadlineHoursOf,
  decisionSuccessMessage,
  decisionVerb,
  firstName,
  isApprovalOverdue,
  isDueWithin,
  MAGIC_LINK_REASONS,
  type MagicLinkState,
  magicLinkExpiresAt,
  magicLinkUnavailableReason,
  postStatusAfterDecision,
  rawUrlEncode,
  recipientStillApproves,
  whatsAppApprovalText,
  whatsAppApprovalUrl,
} from '@/shared/rules/approvals';
import { toLaravelIso8601 } from '@/shared/rules/datetime';
import {
  commentSchema,
  expectedStatusField,
  magicLinkDecisionSchema,
  portalDecisionSchema,
  submitApprovalSchema,
} from '@/shared/schemas/approvals';

/**
 * Regras puras da aprovação (APROVACAO-017, 028 a 031, 062, 065, 066, 071,
 * 306, 334) e dos schemas. Nada depende da data do dia: o "agora" é fixo.
 */

const NOW = new Date('2026-03-10T15:00:00.000Z');
const HOUR = 60 * 60 * 1000;

function link(overrides: Partial<MagicLinkState> = {}): MagicLinkState {
  return {
    revokedAt: null,
    expiresAt: new Date(NOW.getTime() + 10 * HOUR),
    usedCount: 0,
    maxUses: 20,
    boundVersion: 3,
    ...overrides,
  };
}

describe('prazo e validade do link', () => {
  it('usa o prazo do cliente ou 48 h sem configuração (APROVACAO-017, APROVACAO-208)', () => {
    expect(deadlineHoursOf(null)).toBe(48);
    expect(deadlineHoursOf({ approvalDeadlineHours: 24 })).toBe(24);
    expect(deadlineHoursOf({ approvalDeadlineHours: 0 })).toBe(48);
  });

  it('due_at = agora + prazo (APROVACAO-020)', () => {
    expect(approvalDueAt(NOW, 48).toISOString()).toBe('2026-03-12T15:00:00.000Z');
  });

  it('validade = min(3 × prazo, 168 h) (APROVACAO-028)', () => {
    const hours = (prazo: number) =>
      (magicLinkExpiresAt(NOW, prazo).getTime() - NOW.getTime()) / HOUR;
    expect(hours(48)).toBe(144);
    expect(hours(24)).toBe(72);
    expect(hours(56)).toBe(168);
    expect(hours(720)).toBe(168);
    expect(hours(1)).toBe(3);
  });

  it('atraso e janela do lembrete (APROVACAO-003, APROVACAO-062)', () => {
    const pending = { status: ApprovalStatus.Pending, dueAt: new Date(NOW.getTime() - 1) };
    expect(isApprovalOverdue(pending, NOW)).toBe(true);
    expect(isApprovalOverdue({ ...pending, status: ApprovalStatus.Approved }, NOW)).toBe(false);
    expect(isApprovalOverdue({ ...pending, dueAt: null }, NOW)).toBe(false);
    expect(isDueWithin(new Date(NOW.getTime() + 6 * HOUR), NOW, 24)).toBe(true);
    expect(isDueWithin(new Date(NOW.getTime() + 24 * HOUR), NOW, 24)).toBe(true);
    expect(isDueWithin(new Date(NOW.getTime() + 24 * HOUR + 1), NOW, 24)).toBe(false);
    // Prazo já vencido nunca recebe lembrete.
    expect(isDueWithin(new Date(NOW.getTime() - 1), NOW, 24)).toBe(false);
    expect(isDueWithin(null, NOW, 24)).toBe(false);
  });
});

describe('link utilizável e motivo (APROVACAO-029 a APROVACAO-031)', () => {
  it('link novo serve', () => {
    expect(magicLinkUnavailableReason(link(), 3, NOW)).toBeNull();
  });

  it('cada motivo com o texto do Laravel', () => {
    expect(magicLinkUnavailableReason(link({ revokedAt: NOW }), 3, NOW)).toBe('revoked');
    expect(
      magicLinkUnavailableReason(link({ expiresAt: new Date(NOW.getTime() - 1) }), 3, NOW),
    ).toBe('expired');
    expect(magicLinkUnavailableReason(link({ usedCount: 20 }), 3, NOW)).toBe('exhausted');
    expect(magicLinkUnavailableReason(link(), 4, NOW)).toBe('stale_version');
    expect(MAGIC_LINK_REASONS).toEqual({
      stale_version: 'O post foi alterado depois que este link foi enviado.',
      revoked: 'Este link foi revogado pela agência.',
      expired: 'Este link expirou.',
      exhausted: 'Este link atingiu o limite de usos.',
    });
  });

  it('no segundo exato do vencimento o link já venceu, com motivo (APROVACAO-306)', () => {
    expect(magicLinkUnavailableReason(link({ expiresAt: NOW }), 3, NOW)).toBe('expired');
  });

  it('versão obsoleta vence o revogado: editar o aprovado não soa como ação contra o cliente (APROVACAO-334)', () => {
    expect(magicLinkUnavailableReason(link({ revokedAt: NOW }), 4, NOW)).toBe('stale_version');
    // Revogado, vencido e esgotado ao mesmo tempo: revogado vem antes.
    expect(
      magicLinkUnavailableReason(
        link({ revokedAt: NOW, expiresAt: new Date(0), usedCount: 99 }),
        3,
        NOW,
      ),
    ).toBe('revoked');
    expect(
      magicLinkUnavailableReason(link({ expiresAt: new Date(0), usedCount: 99 }), 3, NOW),
    ).toBe('expired');
  });

  it('link de lote (sem versão) e post inexistente não ficam obsoletos (APROVACAO-030)', () => {
    expect(magicLinkUnavailableReason(link({ boundVersion: null }), 9, NOW)).toBeNull();
    expect(magicLinkUnavailableReason(link(), null, NOW)).toBeNull();
  });
});

describe('reemitir: o destinatário ainda aprova? (VS-02)', () => {
  const approvers = new Set(['marcos@acme.test', 'rita@acme.test']);

  it('e-mail entre os aprovadores atuais, sem diferenciar maiúsculas', () => {
    expect(recipientStillApproves('marcos@acme.test', approvers)).toBe(true);
    expect(recipientStillApproves('MARCOS@Acme.TEST', approvers)).toBe(true);
  });

  it('e-mail de quem saiu (ou de outro cliente) não aprova mais', () => {
    expect(recipientStillApproves('ex-aprovador@acme.test', approvers)).toBe(false);
    expect(recipientStillApproves('marcos@acme.test', new Set())).toBe(false);
  });

  it('link sem e-mail (avulso ou só com nome) não depende de aprovador', () => {
    expect(recipientStillApproves(null, approvers)).toBe(true);
    expect(recipientStillApproves(null, new Set())).toBe(true);
  });
});

describe('para onde vai o envio', () => {
  const S = PostStatus;

  it('sem revisão interna: rascunho, ajustes e revisão vão ao cliente; reprovado passa por rascunho', () => {
    expect(approvalRoute(S.Draft, false)).toEqual({ kind: 'client', via: [S.AwaitingClient] });
    expect(approvalRoute(S.ChangesRequested, false)).toEqual({
      kind: 'client',
      via: [S.AwaitingClient],
    });
    expect(approvalRoute(S.InReview, false)).toEqual({ kind: 'client', via: [S.AwaitingClient] });
    expect(approvalRoute(S.Rejected, false)).toEqual({
      kind: 'client',
      via: [S.Draft, S.AwaitingClient],
    });
    expect(approvalRoute(S.AwaitingClient, false)).toEqual({ kind: 'client', via: [] });
  });

  it('com revisão interna: rascunho e ajustes param na revisão; da revisão sai para o cliente (APROVACAO-049, 051, 308, 323)', () => {
    expect(approvalRoute(S.Draft, true)).toEqual({ kind: 'internal_review', via: [S.InReview] });
    expect(approvalRoute(S.ChangesRequested, true)).toEqual({
      kind: 'internal_review',
      via: [S.InReview],
    });
    expect(approvalRoute(S.Rejected, true)).toEqual({
      kind: 'internal_review',
      via: [S.Draft, S.InReview],
    });
    expect(approvalRoute(S.InReview, true)).toEqual({ kind: 'client', via: [S.AwaitingClient] });
    expect(approvalRoute(S.AwaitingClient, true)).toEqual({ kind: 'client', via: [] });
  });

  it('toda transição do caminho é legal na máquina de estados', () => {
    for (const status of S.values) {
      for (const internal of [true, false]) {
        const route = approvalRoute(status, internal);
        if (route.kind === 'refused') {
          continue;
        }
        let current: PostStatus = status;
        for (const next of route.via) {
          expect(S.canTransitionTo(current, next), `${current} → ${next}`).toBe(true);
          current = next;
        }
      }
    }
  });

  it('aprovado, agendado, falhou e os finais são recusados com o que fazer (APROVACAO-303, POSTS-224)', () => {
    for (const status of [S.Approved, S.Scheduled]) {
      expect(approvalRoute(status, false)).toEqual({
        kind: 'refused',
        message: APPROVAL_MESSAGES.alreadyApproved,
      });
    }
    expect(approvalRoute(S.Failed, false)).toEqual({
      kind: 'refused',
      message: APPROVAL_MESSAGES.failedPost,
    });
    const published = approvalRoute(S.Published, false);
    expect(published.kind).toBe('refused');
    expect(published.kind === 'refused' && published.message).toContain('"Publicado"');
  });
});

describe('decisão', () => {
  it('situação do post, verbo do e-mail e mensagem de sucesso (APROVACAO-040, 080, 159)', () => {
    expect(postStatusAfterDecision(ApprovalStatus.Approved)).toBe(PostStatus.Approved);
    expect(postStatusAfterDecision(ApprovalStatus.Rejected)).toBe(PostStatus.Rejected);
    expect(postStatusAfterDecision(ApprovalStatus.ChangesRequested)).toBe(
      PostStatus.ChangesRequested,
    );
    expect(decisionVerb(ApprovalStatus.Approved)).toBe('aprovou');
    expect(decisionVerb(ApprovalStatus.Rejected)).toBe('reprovou');
    expect(decisionVerb(ApprovalStatus.ChangesRequested)).toBe('pediu ajustes em');
    expect(decisionSuccessMessage(ApprovalStatus.Approved)).toBe(
      'Aprovado. A equipe já foi avisada.',
    );
    expect(decisionSuccessMessage(ApprovalStatus.Rejected)).toBe(
      'Reprovado. A equipe recebeu o seu motivo.',
    );
    expect(decisionSuccessMessage(ApprovalStatus.ChangesRequested)).toBe(
      'Ajuste solicitado. A equipe recebeu o seu recado.',
    );
  });

  it('primeiro nome e resumo da legenda (APROVACAO-153)', () => {
    expect(firstName('Marcos da Acme')).toBe('Marcos');
    expect(firstName('  Ana ')).toBe('Ana');
    expect(firstName('')).toBeNull();
    expect(firstName(null)).toBeNull();
    expect(captionExcerpt(null, 180)).toBe('Sem legenda.');
    expect(captionExcerpt('   ', 180)).toBe('Sem legenda.');
    expect(captionExcerpt('a'.repeat(200), 180)).toBe(`${'a'.repeat(180)}...`);
  });
});

describe('WhatsApp (APROVACAO-065, APROVACAO-066)', () => {
  const url = 'https://app.exemplo.test/aprovar/abc';

  it('texto exato com a data no fuso do cliente', () => {
    expect(
      whatsAppApprovalText({
        clientName: 'Acme Café',
        // 21:00 UTC = 18:00 em São Paulo (sem horário de verão em 2026).
        scheduledAt: new Date('2026-03-15T21:00:00.000Z'),
        timeZone: 'America/Sao_Paulo',
        url,
      }),
    ).toBe(
      `Oi! Separei um post de Acme Café para você aprovar.\n\nPrevisto para 15/03/2026 18:00.\n\nÉ só abrir e tocar em Aprovar — não precisa de senha:\n${url}`,
    );
  });

  it('sem data: "A data a gente combina depois."', () => {
    expect(
      whatsAppApprovalText({ clientName: 'Acme', scheduledAt: null, timeZone: 'UTC', url }),
    ).toContain('\n\nA data a gente combina depois.\n\n');
  });

  it('URL wa.me com o texto em rawurlencode e o telefone só com dígitos', () => {
    const plain = whatsAppApprovalUrl({
      clientName: 'Acme',
      scheduledAt: null,
      timeZone: 'UTC',
      url,
    });
    expect(plain.startsWith('https://wa.me/?text=Oi%21%20Separei')).toBe(true);
    expect(decodeURIComponent(plain.slice('https://wa.me/?text='.length))).toBe(
      whatsAppApprovalText({ clientName: 'Acme', scheduledAt: null, timeZone: 'UTC', url }),
    );
    const withPhone = whatsAppApprovalUrl({
      clientName: 'Acme',
      scheduledAt: null,
      timeZone: 'UTC',
      url,
      phone: '+55 (11) 98888-7777',
    });
    expect(withPhone.startsWith('https://wa.me/5511988887777?text=')).toBe(true);
    // Como o rawurlencode do PHP: !'()* codificados, espaço como %20.
    expect(rawUrlEncode("a b!'()*")).toBe('a%20b%21%27%28%29%2A');
  });
});

describe('schemas', () => {
  it('decisão fora das três saídas: "Decisão inválida." (APROVACAO-071)', () => {
    const result = magicLinkDecisionSchema.safeParse({ postUlid: 'x', decision: 'pending' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe('Decisão inválida.');
  });

  it('nota e nome com limite e mensagem pt-BR; NUL e marcas de direção somem', () => {
    const tooLong = magicLinkDecisionSchema.safeParse({
      postUlid: 'x',
      decision: 'rejected',
      note: 'a'.repeat(2001),
    });
    expect(tooLong.error?.issues[0]?.message).toBe(APPROVAL_MESSAGES.noteTooLong);
    const nameLong = magicLinkDecisionSchema.safeParse({
      postUlid: 'x',
      decision: 'approved',
      name: 'n'.repeat(121),
    });
    expect(nameLong.error?.issues[0]?.message).toBe(APPROVAL_MESSAGES.nameTooLong);
    const clean = magicLinkDecisionSchema.parse({
      postUlid: ' 01ABC ',
      decision: 'changes_requested',
      note: '  Troque\u0000 a foto\r\nda capa‮ ',
      name: ' Mar\u0000cos\n ',
    });
    expect(clean).toEqual({
      postUlid: '01ABC',
      decision: 'changes_requested',
      note: 'Troque a foto\nda capa',
      name: 'Marcos',
    });
    // Só espaços (ou só controles) = sem nota.
    expect(
      magicLinkDecisionSchema.parse({ postUlid: 'x', decision: 'approved', note: ' \u0000 ' }).note,
    ).toBeNull();
    // 2000 emojis cabem (contagem por ponto de código, como o mb_strlen).
    expect(
      magicLinkDecisionSchema.safeParse({
        postUlid: 'x',
        decision: 'rejected',
        note: '😀'.repeat(2000),
      }).success,
    ).toBe(true);
  });

  it('o portal usa o mesmo limite da nota (APROVACAO-327)', () => {
    expect(
      portalDecisionSchema.safeParse({
        postUlid: 'x',
        decision: 'approved',
        note: 'a'.repeat(2001),
      }).success,
    ).toBe(false);
  });

  it('comentário obrigatório, até 2000, e a marca "Interno"', () => {
    expect(commentSchema.safeParse({ postUlid: 'x', body: '   ' }).error?.issues[0]?.message).toBe(
      APPROVAL_MESSAGES.commentRequired,
    );
    expect(
      commentSchema.safeParse({ postUlid: 'x', body: 'a'.repeat(2001) }).error?.issues[0]?.message,
    ).toBe(APPROVAL_MESSAGES.commentTooLong);
    expect(commentSchema.parse({ postUlid: 'x', body: ' oi ', internal: 'on' })).toEqual({
      postUlid: 'x',
      body: 'oi',
      internal: true,
      // Fase 5 (V): sem mídia nem momento do vídeo, os dois campos vêm nulos.
      mediaUlid: null,
      timecode: null,
    });
    expect(commentSchema.parse({ postUlid: 'x', body: 'oi' }).internal).toBe(false);
  });

  it('envio: versão e situação da tela, lixo vira "não informado"', () => {
    // Fase 5 (A1): sem a escolha do link avulso, ele decide (`anonymousAccess`, A-D6).
    expect(
      submitApprovalSchema.parse({ postUlid: 'x', expectedVersion: '3', expectedStatus: 'draft' }),
    ).toEqual({
      postUlid: 'x',
      expectedVersion: 3,
      expectedStatus: 'draft',
      anonymousAccess: 'decide',
    });
    expect(
      submitApprovalSchema.parse({ postUlid: 'x', expectedVersion: 'abc', expectedStatus: '' }),
    ).toEqual({
      postUlid: 'x',
      expectedVersion: null,
      expectedStatus: null,
      anonymousAccess: 'decide',
    });
    // Só um valor de PostStatus, aparado; o resto (até com NUL) vale como ausente.
    expect(expectedStatusField.parse(' awaiting_client ')).toBe('awaiting_client');
    expect(expectedStatusField.parse('dr\u0000aft')).toBeNull();
    expect(expectedStatusField.parse('qualquer')).toBeNull();
    expect(expectedStatusField.parse(42)).toBeNull();
    expect(expectedStatusField.parse(undefined)).toBeUndefined();
  });
});

describe('datas em notifications.data (APROVACAO-155, APROVACAO-158)', () => {
  it('saem no formato do toIso8601String() do Laravel: sem milissegundos, +00:00', () => {
    expect(toLaravelIso8601(new Date('2026-03-12T15:00:00.000Z'))).toBe(
      '2026-03-12T15:00:00+00:00',
    );
    expect(toLaravelIso8601(new Date('2026-03-12T15:00:59.987Z'))).toBe(
      '2026-03-12T15:00:59+00:00',
    );
  });
});
