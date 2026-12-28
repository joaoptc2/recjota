import { describe, expect, it } from 'vitest';
import { ApprovalStatus } from '@/shared/enums';
import {
  agencyRoundsText,
  chooseRevisionLimit,
  clientExtraWarning,
  clientRoundsText,
  type DeliveryApprovalRow,
  deliveryLabels,
  deliveryOfVersion,
  deliveryOptionLabel,
  formatTimecode,
  hasPlayableVideo,
  NO_REVISION_LIMIT,
  parseTimecode,
  queueRoundBadge,
  type RevisionLimit,
  revisionRounds,
  teamRoundNote,
  timecodeFitsDuration,
  VIDEO_REVIEW_MESSAGES,
  versionSentAsLabel,
} from '@/shared/rules/video-review';

/** Regras puras da revisão de vídeo (ESPEC-FASE-5, V.3 e V.8; trilha V). */

describe('parseTimecode / formatTimecode (V-D2)', () => {
  it.each([
    ['12', 12_000],
    ['0:12', 12_000],
    ['1:05', 65_000],
    ['10:00', 600_000],
    ['1:02:03', 3_723_000],
    ['  0:45  ', 45_000],
    ['0', 0],
    ['3:00:00', 10_800_000],
  ])('aceita %j → %d ms', (text, ms) => {
    expect(parseTimecode(text)).toBe(ms);
  });

  it.each([
    '0:60',
    '1:5',
    '-1',
    '-0:12',
    '',
    '   ',
    'abc',
    '1:2:3',
    '0:12:60',
    '3:00:01',
    '0:1\u0000',
    '\u0661:\u0662\u0663',
    '1.5',
    '0:12s',
    null,
    undefined,
  ])('recusa %j', (text) => {
    expect(parseTimecode(text as string | null | undefined)).toBeNull();
  });

  it.each([
    [0, '0:00'],
    [999, '0:00'],
    [12_000, '0:12'],
    [65_400, '1:05'],
    [600_000, '10:00'],
    [3_723_000, '1:02:03'],
    [-5, '0:00'],
    [Number.NaN, '0:00'],
  ])('formata %d ms como %j', (ms, text) => {
    expect(formatTimecode(ms)).toBe(text);
  });

  it('ida e volta: o texto formatado volta ao mesmo segundo', () => {
    for (const ms of [0, 1000, 59_000, 61_000, 3_599_000, 3_600_000, 10_799_000]) {
      expect(parseTimecode(formatTimecode(ms))).toBe(ms);
    }
  });

  it('cabe na duração com 1 s de folga; sem duração, até 3 h', () => {
    expect(timecodeFitsDuration(45_000, 45_000)).toBe(true);
    expect(timecodeFitsDuration(46_000, 45_000)).toBe(true);
    expect(timecodeFitsDuration(46_001, 45_000)).toBe(false);
    expect(timecodeFitsDuration(10_800_000, null)).toBe(true);
    expect(timecodeFitsDuration(10_800_001, null)).toBe(false);
  });
});

function row(
  postVersion: number,
  status: ApprovalStatus,
  order: number,
  excluded = false,
): DeliveryApprovalRow {
  return {
    postVersion,
    status,
    order,
    roundExcludedAt: excluded ? new Date('2026-12-01T00:00:00Z') : null,
  };
}

describe('deliveryLabels (V-D3)', () => {
  it('post sem pedido não tem V', () => {
    expect(deliveryLabels([], 3)).toEqual([]);
  });

  it('uma V por versão enviada, em ordem: o número interno da versão não importa', () => {
    const deliveries = deliveryLabels(
      [
        row(7, ApprovalStatus.Pending, 3),
        row(2, ApprovalStatus.ChangesRequested, 1),
        row(5, ApprovalStatus.Rejected, 2),
      ],
      7,
    );
    expect(deliveries.map((d) => [d.label, d.postVersion, d.state])).toEqual([
      ['V1', 2, 'changes_requested'],
      ['V2', 5, 'rejected'],
      ['V3', 7, 'pending'],
    ]);
  });

  it('reenviar a mesma versão não cria V nova; a situação é a do pedido mais recente', () => {
    const deliveries = deliveryLabels(
      [
        row(2, ApprovalStatus.ChangesRequested, 1),
        row(2, ApprovalStatus.ChangesRequested, 2, true),
        row(2, ApprovalStatus.Pending, 3),
      ],
      2,
    );
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      label: 'V1',
      state: 'pending',
      returns: 2,
      excluded: 1,
    });
  });

  it('pedido pendente de versão antiga conta como V e aparece como substituído', () => {
    const deliveries = deliveryLabels(
      [row(1, ApprovalStatus.Pending, 1), row(4, ApprovalStatus.Pending, 2)],
      4,
    );
    expect(deliveries.map((d) => d.state)).toEqual(['superseded', 'pending']);
  });

  it('dados importados (versões altas e ids fora de ordem) funcionam igual', () => {
    const deliveries = deliveryLabels(
      [row(31, ApprovalStatus.Approved, 900), row(12, ApprovalStatus.ChangesRequested, 1200)],
      31,
    );
    expect(deliveries.map((d) => d.label)).toEqual(['V1', 'V2']);
    expect(deliveryOfVersion(deliveries, 12)?.label).toBe('V1');
    expect(deliveryOfVersion(deliveries, 13)).toBeNull();
    expect(deliveryOfVersion(deliveries, null)).toBeNull();
  });

  it('rótulos: "V2 (atual)", "enviada como V2"; versão não enviada sem rótulo', () => {
    const deliveries = deliveryLabels(
      [row(3, ApprovalStatus.ChangesRequested, 1), row(5, ApprovalStatus.Pending, 2)],
      5,
    );
    const [v1, v2] = deliveries;
    if (v1 === undefined || v2 === undefined) throw new Error('faltou entrega');
    expect(deliveryOptionLabel(v2, 5)).toBe('V2 (atual)');
    expect(deliveryOptionLabel(v1, 5)).toBe('V1');
    expect(versionSentAsLabel(deliveries, 5)).toBe('enviada como V2');
    expect(versionSentAsLabel(deliveries, 4)).toBeNull();
  });
});

const CONTRACT_LIMIT: RevisionLimit = {
  rounds: 2,
  source: 'contract',
  contractNumber: '2026/015',
  extraRoundCents: 15_000,
};

describe('limite combinado (V-D6)', () => {
  it('contrato assinado vence a configuração do cliente', () => {
    expect(
      chooseRevisionLimit({
        contract: { number: '2026/015', revisionRoundsPerPiece: 2, extraRoundCents: 15_000 },
        clientRounds: 5,
      }),
    ).toEqual(CONTRACT_LIMIT);
  });

  it('contrato sem rodadas por peça (projeto) cai na configuração do cliente, sem valor', () => {
    expect(
      chooseRevisionLimit({
        contract: { number: '2026/020', revisionRoundsPerPiece: null, extraRoundCents: 9_000 },
        clientRounds: 3,
      }),
    ).toEqual({ rounds: 3, source: 'client', contractNumber: null, extraRoundCents: null });
  });

  it('sem nenhum: sem limite', () => {
    expect(chooseRevisionLimit({ contract: null, clientRounds: null })).toEqual(NO_REVISION_LIMIT);
  });
});

describe('revisionRounds (V-D5, V-D7, V-D8)', () => {
  const rounds = (statuses: Array<[ApprovalStatus, boolean?]>) =>
    statuses.map(([status, excluded]) => ({
      status,
      roundExcludedAt: excluded ? new Date() : null,
    }));

  it('ajuste e reprovação contam; aprovação e pendente não; rodada tirada não conta', () => {
    const summary = revisionRounds(
      rounds([
        [ApprovalStatus.ChangesRequested],
        [ApprovalStatus.Rejected],
        [ApprovalStatus.ChangesRequested, true],
        [ApprovalStatus.Approved],
        [ApprovalStatus.Pending],
      ]),
      CONTRACT_LIMIT,
    );
    expect(summary).toMatchObject({ used: 2, limit: 2, isExtra: false, nextIsExtra: true });
  });

  it('acima do limite é rodada extra; sem limite nunca é extra', () => {
    const three = rounds([
      [ApprovalStatus.ChangesRequested],
      [ApprovalStatus.ChangesRequested],
      [ApprovalStatus.Rejected],
    ]);
    expect(revisionRounds(three, CONTRACT_LIMIT)).toMatchObject({ used: 3, isExtra: true });
    expect(revisionRounds(three, NO_REVISION_LIMIT)).toMatchObject({
      used: 3,
      limit: null,
      isExtra: false,
      nextIsExtra: false,
    });
  });

  it('textos da agência: usadas, extra com e sem valor, sem limite', () => {
    const one = revisionRounds(rounds([[ApprovalStatus.ChangesRequested]]), CONTRACT_LIMIT);
    expect(agencyRoundsText(one, { showValue: true, clientName: 'Acme' })).toBe(
      '1 de 2 usadas · pelo contrato 2026/015',
    );
    const extra = revisionRounds(
      rounds([
        [ApprovalStatus.ChangesRequested],
        [ApprovalStatus.ChangesRequested],
        [ApprovalStatus.ChangesRequested],
      ]),
      CONTRACT_LIMIT,
    );
    expect(agencyRoundsText(extra, { showValue: true, clientName: 'Acme' })).toBe(
      '3 de 2 — rodada extra (R$\u00a0150,00 cada, pelo contrato 2026/015)',
    );
    expect(agencyRoundsText(extra, { showValue: false, clientName: 'Acme' })).toBe(
      '3 de 2 — rodada extra · pelo contrato 2026/015',
    );
    const client = revisionRounds([], {
      rounds: 2,
      source: 'client',
      contractNumber: null,
      extraRoundCents: null,
    });
    expect(agencyRoundsText(client, { showValue: true, clientName: 'Acme' })).toBe(
      '0 de 2 usadas · pelas configurações do cliente',
    );
    expect(
      agencyRoundsText(revisionRounds([], NO_REVISION_LIMIT), {
        showValue: true,
        clientName: 'Acme',
      }),
    ).toBe(
      'Sem limite combinado. Defina as rodadas no contrato ou em Clientes › Acme › Aprovação.',
    );
  });

  it('textos do cliente no singular e no plural; aviso de extra com e sem valor', () => {
    const single: RevisionLimit = { ...CONTRACT_LIMIT, rounds: 1, extraRoundCents: null };
    expect(clientRoundsText(revisionRounds([], single))).toBe(
      'Este post inclui 1 rodada de ajuste.',
    );
    expect(clientRoundsText(revisionRounds([], CONTRACT_LIMIT))).toBe(
      'Este post inclui 2 rodadas de ajuste.',
    );
    const used1 = revisionRounds(rounds([[ApprovalStatus.ChangesRequested]]), CONTRACT_LIMIT);
    expect(clientRoundsText(used1)).toBe('Ajustes usados neste post: 1 de 2.');
    expect(clientExtraWarning(used1)).toBeNull();
    const used2 = revisionRounds(
      rounds([[ApprovalStatus.ChangesRequested], [ApprovalStatus.Rejected]]),
      CONTRACT_LIMIT,
    );
    expect(clientExtraWarning(used2)).toBe(
      'Os ajustes incluídos neste post já foram usados (2 de 2). Um novo pedido pode ser cobrado à parte (R$\u00a0150,00 por rodada), conforme o combinado com a agência.',
    );
    expect(clientExtraWarning({ ...used2, extraRoundCents: null })).toBe(
      'Os ajustes incluídos neste post já foram usados (2 de 2). Um novo pedido pode ser cobrado à parte, conforme o combinado com a agência.',
    );
    expect(clientRoundsText(revisionRounds([], NO_REVISION_LIMIT))).toBeNull();
  });

  it('nenhum texto do cliente cita versão interna, contrato ou configuração', () => {
    const summary = revisionRounds(
      rounds([[ApprovalStatus.ChangesRequested], [ApprovalStatus.ChangesRequested]]),
      CONTRACT_LIMIT,
    );
    for (const text of [clientRoundsText(summary), clientExtraWarning(summary)]) {
      expect(text).not.toMatch(/versão|contrato|configura/i);
    }
  });

  it('selo da fila: rodada da decisão de agora quando aguarda; extra acima do limite', () => {
    const none = revisionRounds([], CONTRACT_LIMIT);
    expect(queueRoundBadge(none, true)).toBe('Rodada 1 de 2');
    expect(queueRoundBadge(none, false)).toBeNull();
    const one = revisionRounds(rounds([[ApprovalStatus.ChangesRequested]]), CONTRACT_LIMIT);
    expect(queueRoundBadge(one, true)).toBe('Rodada 2 de 2');
    const two = revisionRounds(
      rounds([[ApprovalStatus.ChangesRequested], [ApprovalStatus.ChangesRequested]]),
      CONTRACT_LIMIT,
    );
    expect(queueRoundBadge(two, true)).toBe('Rodada extra');
    expect(queueRoundBadge(two, false)).toBe('Rodada 2 de 2');
    expect(queueRoundBadge(revisionRounds([], NO_REVISION_LIMIT), true)).toBeNull();
  });

  it('aviso à equipe só acima do limite: "3ª rodada; o combinado é 2."', () => {
    const three = revisionRounds(
      rounds([
        [ApprovalStatus.ChangesRequested],
        [ApprovalStatus.ChangesRequested],
        [ApprovalStatus.Rejected],
      ]),
      CONTRACT_LIMIT,
    );
    expect(teamRoundNote(three)).toBe('3ª rodada; o combinado é 2.');
    expect(teamRoundNote({ ...three, used: 2, isExtra: false })).toBeNull();
    expect(
      teamRoundNote(revisionRounds(rounds([[ApprovalStatus.Rejected]]), NO_REVISION_LIMIT)),
    ).toBeNull();
  });

  it('mensagens de erro dizem o que fazer', () => {
    expect(VIDEO_REVIEW_MESSAGES.timecodeTooLong('0:45')).toBe(
      'O vídeo tem 0:45. Escolha um momento até 0:45.',
    );
    expect(VIDEO_REVIEW_MESSAGES.videoNotInLink('V1')).toBe(
      'Este comentário é da V1. O vídeo da V1 não está neste link.',
    );
  });
});

describe('hasPlayableVideo (player só com vídeo que toca)', () => {
  it('troca a grade pelo player só quando algum vídeo tem URL do original', () => {
    expect(hasPlayableVideo([])).toBe(false);
    // Foto (sem URL de vídeo) e vídeo sem original (processando, falho, importado sem arquivo).
    expect(hasPlayableVideo([{ videoUrl: null }, { videoUrl: null }])).toBe(false);
    expect(hasPlayableVideo([{ videoUrl: null }, { videoUrl: '/api/midia/x/original' }])).toBe(
      true,
    );
  });
});
