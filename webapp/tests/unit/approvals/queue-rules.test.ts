import { describe, expect, it } from 'vitest';
import { queueCardId, queueHref } from '@/shared/approval-queue-view';
import { PostStatus } from '@/shared/enums';
import {
  approvalSendLabel,
  CLIENT_HIDDEN_STATUSES,
  canSendFromQueue,
  isPostVisibleToClient,
  parseQueueFilter,
  portalAwaitingTitle,
  portalDeadlineLine,
  portalMetaLine,
  portalMonthHint,
  QUEUE_FILTER_LABELS,
  QUEUE_FILTERS,
  QUEUE_MESSAGES,
  queueFilterStatuses,
  queueMetaLine,
  withRefreshHint,
} from '@/shared/rules/approval-queue';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';
import { approveAllSchema, portalDecisionSchema } from '@/shared/schemas/approvals';

/**
 * Regras puras da fila de aprovação e do portal (passo D2): filtros, o que o
 * cliente enxerga, o botão de envio, os textos e as entradas do portal.
 */
describe('fila de aprovação: filtros (APROVACAO-122, TELAS-424)', () => {
  it('quatro filtros, com os rótulos do Laravel', () => {
    expect(QUEUE_FILTERS.map((filter) => QUEUE_FILTER_LABELS[filter])).toEqual([
      'Pendentes',
      'Com ajustes',
      'Reprovados',
      'Aprovados',
    ]);
  });

  it('situações de cada filtro; "Pendentes" do portal sem a revisão interna', () => {
    expect(queueFilterStatuses('pendentes', 'agency')).toEqual([
      PostStatus.AwaitingClient,
      PostStatus.InReview,
    ]);
    expect(queueFilterStatuses('pendentes', 'portal')).toEqual([PostStatus.AwaitingClient]);
    expect(queueFilterStatuses('ajustes', 'portal')).toEqual([PostStatus.ChangesRequested]);
    expect(queueFilterStatuses('reprovados', 'agency')).toEqual([PostStatus.Rejected]);
    expect(queueFilterStatuses('prontos', 'agency')).toEqual([
      PostStatus.Approved,
      PostStatus.Scheduled,
    ]);
  });

  it('nenhum filtro lista rascunho, falha, publicando, publicado ou cancelado (APROVACAO-297)', () => {
    const listed = QUEUE_FILTERS.flatMap((filter) => queueFilterStatuses(filter, 'agency'));
    for (const status of [
      PostStatus.Draft,
      PostStatus.Failed,
      PostStatus.Publishing,
      PostStatus.Published,
      PostStatus.Canceled,
    ]) {
      expect(listed).not.toContain(status);
    }
  });

  it('valor desconhecido vale "Pendentes" (no Laravel tirava o filtro de status, APROVACAO-204)', () => {
    expect(parseQueueFilter(undefined)).toBe('pendentes');
    expect(parseQueueFilter('ajustes')).toBe('ajustes');
    expect(parseQueueFilter(' prontos ')).toBe('prontos');
    expect(parseQueueFilter(['reprovados', 'x'])).toBe('reprovados');
    expect(parseQueueFilter('tudo')).toBe('pendentes');
    expect(parseQueueFilter('aj\u0000ustes')).toBe('pendentes');
    expect(parseQueueFilter(42)).toBe('pendentes');
  });

  it('endereço da fila: o padrão não vai para a URL; o cliente só na agência; o post abre o cartão', () => {
    expect(queueHref('agency')).toBe('/painel/aprovacoes');
    expect(queueHref('agency', { filtro: 'pendentes' })).toBe('/painel/aprovacoes');
    expect(queueHref('agency', { cliente: '01J0000000000000000000000A', filtro: 'ajustes' })).toBe(
      '/painel/aprovacoes?cliente=01J0000000000000000000000A&filtro=ajustes',
    );
    expect(queueHref('portal', { cliente: '01J0000000000000000000000A', filtro: 'prontos' })).toBe(
      '/portal/aprovacoes?filtro=prontos',
    );
    expect(queueHref('portal', { post: '01J0000000000000000000000B' })).toBe(
      `/portal/aprovacoes?post=01J0000000000000000000000B#${queueCardId('01J0000000000000000000000B')}`,
    );
  });
});

describe('o que o cliente enxerga no portal (APROVACAO-201, APROVACAO-328)', () => {
  it('rascunho e revisão interna ficam só com a equipe', () => {
    expect(CLIENT_HIDDEN_STATUSES).toEqual([PostStatus.Draft, PostStatus.InReview]);
    expect(isPostVisibleToClient(PostStatus.Draft)).toBe(false);
    expect(isPostVisibleToClient(PostStatus.InReview)).toBe(false);
    for (const status of [
      PostStatus.AwaitingClient,
      PostStatus.ChangesRequested,
      PostStatus.Rejected,
      PostStatus.Approved,
      PostStatus.Scheduled,
      PostStatus.Published,
      PostStatus.Failed,
    ]) {
      expect(isPostVisibleToClient(status)).toBe(true);
    }
  });
});

describe('botão de envio do cartão (APROVACAO-094, APROVACAO-308)', () => {
  it('só aguardando o cliente, em revisão interna e ajustes solicitados', () => {
    expect(canSendFromQueue(PostStatus.AwaitingClient)).toBe(true);
    expect(canSendFromQueue(PostStatus.InReview)).toBe(true);
    expect(canSendFromQueue(PostStatus.ChangesRequested)).toBe(true);
    expect(canSendFromQueue(PostStatus.Rejected)).toBe(false);
    expect(canSendFromQueue(PostStatus.Approved)).toBe(false);
    expect(canSendFromQueue(PostStatus.Draft)).toBe(false);
  });

  it('o texto segue o caminho (revisão interna, cliente, reenvio, link avulso)', () => {
    expect(approvalSendLabel(PostStatus.InReview, true, false, true)).toBe('Enviar ao cliente');
    expect(approvalSendLabel(PostStatus.ChangesRequested, true, false, true)).toBe(
      'Enviar para revisão interna',
    );
    expect(approvalSendLabel(PostStatus.ChangesRequested, false, false, true)).toBe(
      'Enviar para aprovação',
    );
    expect(approvalSendLabel(PostStatus.AwaitingClient, false, true, true)).toBe('Reenviar link');
    expect(approvalSendLabel(PostStatus.AwaitingClient, false, true, false)).toBe('Gerar link');
    // Aguardando sem pedido da versão atual (editado depois de aprovado, APROVACAO-285).
    expect(approvalSendLabel(PostStatus.AwaitingClient, false, false, true)).toBe(
      'Enviar para aprovação',
    );
    expect(approvalSendLabel(PostStatus.Approved, false, false, true)).toBeNull();
  });
});

describe('textos da fila e do portal', () => {
  it('linha do cartão (APROVACAO-127) e do portal (APROVACAO-314)', () => {
    expect(queueMetaLine('Reel', '10/04/2029 18:00')).toBe('Reel · 10/04/2029 18:00');
    expect(queueMetaLine('Reel', null)).toBe('Reel · sem data');
    expect(portalMetaLine('Carrossel', '10/04/2029 18:00')).toBe(
      'Carrossel · previsto para 10/04/2029 18:00',
    );
    // No Laravel, "previsto para —" (APROVACAO-314).
    expect(portalMetaLine('Carrossel', null)).toBe('Carrossel · data a combinar');
  });

  it('faixa do painel do portal conforme o papel e a quantidade (APROVACAO-132, APROVACAO-331)', () => {
    expect(portalAwaitingTitle(1, true)).toBe('1 post aguarda sua aprovação');
    expect(portalAwaitingTitle(3, true)).toBe('3 posts aguardam sua aprovação');
    expect(portalAwaitingTitle(1, false)).toBe('1 post aguarda aprovação');
    expect(portalAwaitingTitle(2, false)).toBe('2 posts aguardam aprovação');
  });

  it('dica de "Publicados no mês": só o mês; perto da virada, o mês que conta para cada cliente (TELAS-224)', () => {
    expect(portalMonthHint('janeiro de 2027', [])).toBe('janeiro de 2027');
    expect(
      portalMonthHint('janeiro de 2027', [
        { monthLabel: 'fevereiro de 2027', clientNames: ['Tóquio', 'Seul', 'Sydney'] },
      ]),
    ).toBe('janeiro de 2027; fevereiro de 2027 para Tóquio, Seul e Sydney, no fuso do cliente');
    // O cliente do portal adiantado (Tóquio, já em fevereiro): os outros ainda contam janeiro.
    expect(
      portalMonthHint('fevereiro de 2027', [
        { monthLabel: 'janeiro de 2027', clientNames: ['Honolulu', 'São Paulo'] },
      ]),
    ).toBe('fevereiro de 2027; janeiro de 2027 para Honolulu e São Paulo, no fuso do cliente');
  });

  it('prazo mais próximo; vencido diz que venceu (APROVACAO-195)', () => {
    expect(portalDeadlineLine('12/03/2026 15:00', false)).toBe(
      'O prazo mais próximo é 12/03/2026 15:00.',
    );
    expect(portalDeadlineLine('12/03/2026 15:00', true)).toBe(
      'Um prazo já venceu em 12/03/2026 15:00: decida assim que puder.',
    );
  });

  it('mensagens da fila do Laravel (APROVACAO-082 a APROVACAO-085, APROVACAO-126, APROVACAO-131)', () => {
    expect(QUEUE_MESSAGES.overdueTitle(2)).toBe('2 post(s) passaram do prazo de decisão');
    expect(QUEUE_MESSAGES.overdueHint).toBe(
      'Reenviar o link costuma resolver mais rápido do que esperar.',
    );
    expect(QUEUE_MESSAGES.emptyTitle).toBe('Nada nesta lista');
    expect(QUEUE_MESSAGES.emptyPending).toBe(
      'Quando um post for enviado para aprovação, ele aparece aqui com o prazo de decisão.',
    );
    expect(QUEUE_MESSAGES.emptyOther).toBe('Troque o filtro acima para ver outras situações.');
    expect(QUEUE_MESSAGES.approveAllConfirm).toBe('Aprovar todos os posts pendentes?');
    expect(APPROVAL_MESSAGES.linksSent(2)).toBe('Link enviado para 2 pessoa(s).');
    expect(APPROVAL_MESSAGES.decisionRecorded).toBe('Decisão registrada. A equipe foi avisada.');
    expect(APPROVAL_MESSAGES.approvedMany(3)).toBe('3 post(s) aprovado(s).');
    expect(APPROVAL_MESSAGES.nothingToApprove).toBe('Nada pendente para aprovar.');
  });

  it('recusa porque a situação mudou por fora ganha o próximo passo', () => {
    expect(withRefreshHint(APPROVAL_MESSAGES.notAwaiting)).toBe(
      'Este post não está aguardando decisão. A lista foi atualizada com a situação atual.',
    );
    expect(withRefreshHint(APPROVAL_MESSAGES.alreadyDecided)).toContain('A lista foi atualizada');
    expect(withRefreshHint(APPROVAL_MESSAGES.rejectNeedsReason)).toBe(
      APPROVAL_MESSAGES.rejectNeedsReason,
    );
  });
});

describe('entradas do portal (APROVACAO-327, Aprovar todos)', () => {
  it('a decisão leva a versão da tela; valor inválido = não confere', () => {
    const ulid = '01J0000000000000000000000B';
    expect(
      portalDecisionSchema.parse({ postUlid: ulid, decision: 'approved', expectedVersion: '3' })
        .expectedVersion,
    ).toBe(3);
    expect(
      portalDecisionSchema.parse({ postUlid: ulid, decision: 'approved', expectedVersion: 'x' })
        .expectedVersion,
    ).toBeNull();
    // A nota do portal: mesmo aparo e mesmo limite do link (no Laravel a fila não validava).
    const parsed = portalDecisionSchema.safeParse({
      postUlid: ulid,
      decision: 'rejected',
      note: 'a'.repeat(2001),
    });
    expect(parsed.success).toBe(false);
    expect(
      portalDecisionSchema.parse({ postUlid: ulid, decision: 'approved', note: '  \u0000  ' }).note,
    ).toBeNull();
  });

  it('"Aprovar todos" recebe `ulid:versão` e ignora o que não tem esse formato', () => {
    const ulid = '01J0000000000000000000000B';
    expect(
      approveAllSchema.parse({
        items: [`${ulid}:2`, 'lixo', `${ulid.toLowerCase()}:2`, `${ulid}:0`, `${ulid}:\u0000`],
      }).items,
    ).toEqual([{ postUlid: ulid, version: 2 }]);
    expect(approveAllSchema.parse({ items: 'não é lista' }).items).toEqual([]);
    expect(approveAllSchema.parse({ items: Array.from({ length: 501 }, () => '') }).items).toEqual(
      [],
    );
  });

  it('"Aprovar todos" com mais de 500 itens fica com os 500 primeiros (não descarta a lista); repetido conta uma vez', () => {
    // ULIDs válidos e distintos: 26 caracteres do alfabeto Crockford.
    const ulids = Array.from({ length: 501 }, (_, i) => `01J${String(i).padStart(23, '0')}`);
    const parsed = approveAllSchema.parse({
      items: [`${ulids[0]}:1`, `${ulids[0]}:3`, ...ulids.slice(1).map((u) => `${u}:1`), 7],
    }).items;
    expect(parsed).toHaveLength(500);
    expect(parsed[0]).toEqual({ postUlid: ulids[0], version: 1 });
    expect(parsed[499]).toEqual({ postUlid: ulids[499], version: 1 });
    expect(parsed.some((item) => item.postUlid === ulids[500])).toBe(false);
  });
});
