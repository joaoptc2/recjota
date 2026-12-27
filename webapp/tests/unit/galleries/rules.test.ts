import { describe, expect, it } from 'vitest';
import { canonicalJson, sha256Hex } from '@/shared/rules/evidence';
import {
  canAddToSelection,
  defaultWatermark,
  defaultWatermarkText,
  expiresAtFromDate,
  extrasOf,
  filenameStem,
  formatGalleryPin,
  GALLERY_LIMITS,
  GALLERY_MESSAGES,
  galleryDatesProblems,
  galleryHasReleased,
  galleryTimeState,
  isSelectionLocked,
  lightroomList,
  matchFinal,
  naturalCompare,
  nextExpiryNotice,
  nextReminderStage,
  parsePastedSelection,
  releaseCheck,
  safeZipEntryName,
  selectionCounterText,
  selectionSummaryText,
  shortCalendarDate,
  shortWeekdayDate,
  sortSubmissionEntries,
  splitExtension,
  submissionSnapshot,
  submissionSnapshotSha256,
  visitorAccessState,
  WATERMARK_RENDERER_VERSION,
  type WatermarkConfig,
  watermarkHash,
  watermarkHash8,
  watermarkTileOffset,
  whatsAppGalleryText,
  whatsAppGalleryUrl,
  zipEntryName,
  zipEntryNames,
} from '@/shared/rules/galleries';
import { BRL_SPACE } from '@/shared/rules/money';

/** Regras puras das galerias (ESPEC-FASES-2-4, F.5.4 e F.10). */

const plain = (text: string) => text.replaceAll(BRL_SPACE, ' ');

describe('extras, contador e resumo', () => {
  const pack = { included: 25, allowExtras: true, priceCents: 4000 };

  it('sem pacote não há extra; abaixo e no limite, nenhuma; acima, extras × preço', () => {
    expect(extrasOf({ ...pack, included: null, selected: 300 })).toEqual({
      extras: 0,
      totalCents: 0,
      blocked: false,
    });
    expect(extrasOf({ ...pack, selected: 12 })).toEqual({
      extras: 0,
      totalCents: 0,
      blocked: false,
    });
    expect(extrasOf({ ...pack, selected: 25 })).toEqual({
      extras: 0,
      totalCents: 0,
      blocked: false,
    });
    expect(extrasOf({ ...pack, selected: 27 })).toEqual({
      extras: 2,
      totalCents: 8000,
      blocked: false,
    });
  });

  it('sem extras: passar do pacote bloqueia e a próxima foto não entra', () => {
    const noExtras = { included: 25, allowExtras: false, priceCents: null };
    expect(extrasOf({ ...noExtras, selected: 26 })).toEqual({
      extras: 1,
      totalCents: 0,
      blocked: true,
    });
    expect(canAddToSelection({ ...noExtras, selected: 24 })).toBe(true);
    expect(canAddToSelection({ ...noExtras, selected: 25 })).toBe(false);
    expect(canAddToSelection({ ...pack, selected: 25 })).toBe(true);
    expect(canAddToSelection({ ...pack, included: null, selected: 999 })).toBe(true);
  });

  it('contador da barra em BRL', () => {
    expect(selectionCounterText({ ...pack, selected: 12 })).toBe('12 de 25 incluídas');
    expect(plain(selectionCounterText({ ...pack, selected: 27 }))).toBe(
      '27 de 25 incluídas · 2 extras = R$ 80,00',
    );
    expect(plain(selectionCounterText({ ...pack, selected: 26 }))).toBe(
      '26 de 25 incluídas · 1 extra = R$ 40,00',
    );
    expect(selectionCounterText({ ...pack, included: null, selected: 1 })).toBe(
      '1 foto na escolha',
    );
    expect(selectionCounterText({ ...pack, included: null, selected: 12 })).toBe(
      '12 fotos na escolha',
    );
    expect(
      selectionCounterText({ included: 25, allowExtras: false, priceCents: null, selected: 25 }),
    ).toBe('25 de 25 incluídas');
  });

  it('resumo da revisão', () => {
    expect(plain(selectionSummaryText({ ...pack, selected: 27 }))).toBe(
      '27 fotos: 25 incluídas + 2 extras × R$ 40,00 = R$ 80,00',
    );
    expect(selectionSummaryText({ ...pack, selected: 20 })).toBe('20 fotos');
    expect(selectionSummaryText({ ...pack, included: null, selected: 1 })).toBe('1 foto');
  });
});

describe('releaseCheck', () => {
  it('passar do pacote sem as extras pagas exige motivo; pagas ou sem pacote, não', () => {
    expect(
      releaseCheck({ included: 25, alreadyReleased: 0, toRelease: 25, extrasPaid: false }),
    ).toEqual({
      kind: 'ok',
    });
    expect(
      releaseCheck({ included: 25, alreadyReleased: 0, toRelease: 27, extrasPaid: false }),
    ).toEqual({
      kind: 'needs_reason',
      extraCount: 2,
    });
    expect(
      releaseCheck({ included: 25, alreadyReleased: 20, toRelease: 7, extrasPaid: false }),
    ).toEqual({
      kind: 'needs_reason',
      extraCount: 2,
    });
    expect(
      releaseCheck({ included: 25, alreadyReleased: 0, toRelease: 27, extrasPaid: true }),
    ).toEqual({
      kind: 'ok',
    });
    expect(
      releaseCheck({ included: null, alreadyReleased: 0, toRelease: 500, extrasPaid: false }),
    ).toEqual({
      kind: 'ok',
    });
  });
});

describe('prazo, validade e travas', () => {
  const now = new Date('2026-12-20T15:00:00Z');
  const base = {
    now,
    status: 'open' as const,
    selectionDueAt: new Date('2026-12-24T02:59:59Z'),
    expiresAt: new Date('2027-03-20T02:59:59Z'),
  };

  it('aberta e no prazo: nada vencido; prazo nos próximos 3 dias = "prazos" do painel', () => {
    expect(galleryTimeState(base)).toEqual({
      expired: false,
      deadlinePassed: false,
      linkExpired: false,
      dueSoon: false,
    });
    expect(
      galleryTimeState({ ...base, selectionDueAt: new Date('2026-12-22T15:00:00Z') }).dueSoon,
    ).toBe(true);
    expect(isSelectionLocked(base)).toBe(false);
  });

  it('prazo vencido (G5-D7): a escolha trava e o link expira; com fotos já liberadas (G5-D9) só a escolha trava', () => {
    const passed = { ...base, selectionDueAt: new Date('2026-12-20T14:59:59Z') };
    expect(galleryTimeState(passed)).toMatchObject({ deadlinePassed: true, linkExpired: true });
    expect(isSelectionLocked(passed)).toBe(true);
    const released = { ...passed, hasReleased: true };
    expect(galleryTimeState(released)).toMatchObject({ deadlinePassed: true, linkExpired: false });
    expect(isSelectionLocked(released)).toBe(true);
    // No segundo exato do prazo já venceu; sem prazo, nunca expira por prazo.
    expect(galleryTimeState({ ...base, selectionDueAt: now }).linkExpired).toBe(true);
    expect(galleryTimeState({ ...base, selectionDueAt: null }).linkExpired).toBe(false);
  });

  it('galleryHasReleased: só depois da primeira liberação (release_version > 0)', () => {
    expect(galleryHasReleased({ releaseVersion: 0 })).toBe(false);
    expect(galleryHasReleased({ releaseVersion: 1 })).toBe(true);
  });

  it('expirada trava; enviada, entregue, encerrada e rascunho também; prazo só conta na aberta', () => {
    expect(isSelectionLocked({ ...base, expiresAt: now })).toBe(true);
    for (const status of ['draft', 'submitted', 'delivered', 'closed'] as const) {
      expect(isSelectionLocked({ ...base, status }), status).toBe(true);
    }
    expect(
      galleryTimeState({
        ...base,
        status: 'submitted',
        selectionDueAt: new Date('2026-12-01T00:00:00Z'),
      }).deadlinePassed,
    ).toBe(false);
  });

  it('datas do formulário: prazo e validade no futuro, validade depois do prazo, paciente com até 90 dias', () => {
    const tz = 'America/Sao_Paulo';
    const input = {
      now,
      mode: 'selection' as const,
      selectionDueAt: base.selectionDueAt,
      expiresAt: base.expiresAt,
      containsPatients: false,
      timeZone: tz,
    };
    expect(galleryDatesProblems(input)).toEqual({});
    expect(galleryDatesProblems({ ...input, selectionDueAt: now })).toEqual({
      selectionDue: GALLERY_MESSAGES.dueMustBeFuture,
    });
    expect(galleryDatesProblems({ ...input, expiresAt: new Date('2026-12-20T14:00:00Z') })).toEqual(
      {
        expiresOn: GALLERY_MESSAGES.expiresMustBeFuture,
      },
    );
    expect(galleryDatesProblems({ ...input, expiresAt: new Date('2026-12-23T00:00:00Z') })).toEqual(
      {
        expiresOn: GALLERY_MESSAGES.expiresAfterDue,
      },
    );
    // Só entrega não tem prazo de escolha.
    expect(
      galleryDatesProblems({
        ...input,
        mode: 'delivery',
        expiresAt: new Date('2026-12-23T00:00:00Z'),
      }),
    ).toEqual({});
    // Paciente: sem validade ou além de 90 dias do calendário do cliente.
    expect(galleryDatesProblems({ ...input, containsPatients: true, expiresAt: null })).toEqual({
      expiresOn: GALLERY_MESSAGES.patientNeedsExpiry,
    });
    // Hoje (20/12 em São Paulo) + 90 dias = 20/03/2027: até o fim desse dia vale.
    expect(
      galleryDatesProblems({
        ...input,
        containsPatients: true,
        expiresAt: expiresAtFromDate('2027-03-20', tz),
      }),
    ).toEqual({});
    expect(
      galleryDatesProblems({
        ...input,
        containsPatients: true,
        expiresAt: expiresAtFromDate('2027-03-21', tz),
      }),
    ).toEqual({ expiresOn: GALLERY_MESSAGES.patientNeedsExpiry });
  });

  it('"Disponível até" vale até o último instante do dia no fuso do cliente', () => {
    expect(expiresAtFromDate('2027-03-20', 'America/Sao_Paulo').toISOString()).toBe(
      '2027-03-21T02:59:59.999Z',
    );
    expect(expiresAtFromDate('2027-03-20', 'America/Noronha').toISOString()).toBe(
      '2027-03-21T01:59:59.999Z',
    );
  });
});

describe('lembretes do prazo e avisos de validade', () => {
  // Prazo: 15/01/2027 23:59:59 em São Paulo = 16/01 02:59:59Z (o dia em UTC já virou).
  const dueSp = new Date('2027-01-16T02:59:59.999Z');

  it('3 dias antes, no dia e 2 dias depois, às 09:00 de São Paulo', () => {
    const at = (iso: string, currentStage: number) =>
      nextReminderStage({
        now: new Date(iso),
        dueAt: dueSp,
        currentStage,
        timeZone: 'America/Sao_Paulo',
      });
    expect(at('2027-01-12T11:59:00Z', 0)).toBeNull();
    expect(at('2027-01-12T12:00:00Z', 0)).toBe(1);
    expect(at('2027-01-15T12:00:00Z', 1)).toBe(2);
    // Virada do dia em UTC (16/01 01:00Z ainda é 15/01 em São Paulo): o "no dia" já foi.
    expect(at('2027-01-16T01:00:00Z', 2)).toBeNull();
    expect(at('2027-01-17T12:00:00Z', 2)).toBe(3);
    // Fila parada: um aviso só, o mais recente.
    expect(at('2027-01-15T13:00:00Z', 0)).toBe(2);
    // Mais de 1 dia de atraso: não manda.
    expect(at('2027-01-18T12:00:01Z', 2)).toBeNull();
  });

  it('em Noronha (UTC−2) as 09:00 locais são as 11:00 UTC', () => {
    const dueNoronha = new Date('2027-01-16T01:59:59.999Z');
    const at = (iso: string, currentStage: number) =>
      nextReminderStage({
        now: new Date(iso),
        dueAt: dueNoronha,
        currentStage,
        timeZone: 'America/Noronha',
      });
    expect(at('2027-01-15T10:59:00Z', 1)).toBeNull();
    expect(at('2027-01-15T11:00:00Z', 1)).toBe(2);
    expect(at('2027-01-16T02:30:00Z', 2)).toBeNull();
  });

  it('avisos de validade: 7 dias e 1 dia antes de "Disponível até"', () => {
    const expiresAt = expiresAtFromDate('2027-03-20', 'America/Sao_Paulo');
    const at = (iso: string, currentStage: number) =>
      nextExpiryNotice({
        now: new Date(iso),
        expiresAt,
        currentStage,
        timeZone: 'America/Sao_Paulo',
      });
    expect(at('2027-03-13T11:59:00Z', 0)).toBeNull();
    expect(at('2027-03-13T12:00:00Z', 0)).toBe(1);
    expect(at('2027-03-19T12:00:00Z', 1)).toBe(2);
    expect(at('2027-03-21T03:00:00Z', 1)).toBeNull();
  });
});

describe('acesso do visitante pelo link', () => {
  const now = new Date('2026-12-20T15:00:00Z');
  const ok = {
    now,
    found: true,
    galleryStatus: 'open' as const,
    clientActive: true,
    linkRevokedAt: null,
    lockedAt: null,
    expiresAt: new Date('2027-01-01T00:00:00Z'),
    selectionDueAt: null,
    mode: 'selection' as const,
    hasReleased: false,
    pinRequired: false,
    sessionValid: false,
  };

  it('prazo vencido (G5-D7): "deadline_expired" depois de encerrado e antes de travado/PIN; nunca na entrega nem com fotos liberadas', () => {
    const due = new Date(now.getTime() - 1000);
    const passed = { ...ok, selectionDueAt: due };
    expect(visitorAccessState(passed)).toBe('deadline_expired');
    expect(visitorAccessState({ ...passed, lockedAt: now, pinRequired: true })).toBe(
      'deadline_expired',
    );
    expect(visitorAccessState({ ...passed, linkRevokedAt: now })).toBe('revoked');
    expect(visitorAccessState({ ...passed, expiresAt: now })).toBe('expired');
    expect(visitorAccessState({ ...passed, galleryStatus: 'closed' })).toBe('closed');
    expect(visitorAccessState({ ...passed, found: false })).toBe('not_found');
    expect(visitorAccessState({ ...passed, hasReleased: true })).toBe('ok');
    expect(visitorAccessState({ ...passed, mode: 'delivery' })).toBe('ok');
    expect(visitorAccessState({ ...passed, galleryStatus: 'submitted' })).toBe('ok');
    expect(visitorAccessState({ ...ok, selectionDueAt: new Date(now.getTime() + 60_000) })).toBe(
      'ok',
    );
  });

  it('na ordem: inexistente → revogado → vencido → encerrado → travado → PIN', () => {
    expect(visitorAccessState(ok)).toBe('ok');
    expect(visitorAccessState({ ...ok, found: false })).toBe('not_found');
    expect(visitorAccessState({ ...ok, galleryStatus: 'draft' })).toBe('not_found');
    expect(visitorAccessState({ ...ok, galleryStatus: null })).toBe('not_found');
    expect(visitorAccessState({ ...ok, clientActive: false, linkRevokedAt: now })).toBe(
      'not_found',
    );
    expect(visitorAccessState({ ...ok, linkRevokedAt: now, expiresAt: now })).toBe('revoked');
    expect(visitorAccessState({ ...ok, expiresAt: now, galleryStatus: 'closed' })).toBe('expired');
    expect(visitorAccessState({ ...ok, galleryStatus: 'closed', lockedAt: now })).toBe('closed');
    expect(visitorAccessState({ ...ok, lockedAt: now, pinRequired: true })).toBe('locked');
    expect(visitorAccessState({ ...ok, pinRequired: true })).toBe('needs_pin');
    expect(visitorAccessState({ ...ok, pinRequired: true, sessionValid: true })).toBe('ok');
    expect(visitorAccessState({ ...ok, galleryStatus: 'delivered' })).toBe('ok');
  });
});

describe("marca d'água", () => {
  const config: WatermarkConfig = {
    kind: 'text',
    text: 'RECJOTA · PROVA',
    opacity: 0.25,
    size: 'md',
  };

  it('marca padrão: "{AGÊNCIA} · PROVA" em maiúsculas, 25%, médio, sem passar de 40 caracteres', () => {
    expect(defaultWatermark('RecJota')).toEqual(config);
    expect(defaultWatermarkText('  ')).toBe('AGÊNCIA · PROVA');
    const long = defaultWatermarkText('Estúdio de Fotografia Odontológica do Recife');
    expect([...long].length).toBeLessThanOrEqual(40);
    expect(long.endsWith(' · PROVA')).toBe(true);
    expect(long.startsWith('ESTÚDIO DE FOTOGRAFIA')).toBe(true);
  });

  it('hash estável, independente da ordem das chaves, e muda com a versão do desenho', () => {
    const shuffled = {
      size: 'md',
      opacity: 0.25,
      text: 'RECJOTA · PROVA',
      kind: 'text',
    } as WatermarkConfig;
    expect(watermarkHash(config)).toBe(watermarkHash(shuffled));
    expect(watermarkHash(config)).toMatch(/^[0-9a-f]{64}$/);
    expect(watermarkHash(config)).toBe(
      sha256Hex(`${canonicalJson(config)}${WATERMARK_RENDERER_VERSION}`),
    );
    expect(watermarkHash(config)).not.toBe(
      sha256Hex(`${canonicalJson(config)}${WATERMARK_RENDERER_VERSION + 1}`),
    );
    expect(watermarkHash({ ...config, opacity: 0.3 })).not.toBe(watermarkHash(config));
    expect(watermarkHash8(watermarkHash(config))).toBe(watermarkHash(config).slice(0, 8));
  });

  it('deslocamento do mosaico: estável por foto, dentro do bloco, diferente entre fotos', () => {
    const a = watermarkTileOffset('01JFOTO0000000000000000001', 240);
    expect(watermarkTileOffset('01JFOTO0000000000000000001', 240)).toEqual(a);
    expect(a.x).toBeGreaterThanOrEqual(0);
    expect(a.x).toBeLessThan(240);
    expect(a.y).toBeGreaterThanOrEqual(0);
    expect(a.y).toBeLessThan(240);
    const offsets = new Set(
      Array.from({ length: 20 }, (_, i) => JSON.stringify(watermarkTileOffset(`01JFOTO${i}`, 240))),
    );
    expect(offsets.size).toBeGreaterThan(15);
    expect(() => watermarkTileOffset('x', 0)).toThrow(RangeError);
    expect(() => watermarkTileOffset('x', 1.5)).toThrow(RangeError);
  });
});

describe('nomes de arquivo', () => {
  it('extensão e radical (sem caixa, sem pasta, sem controle)', () => {
    expect(splitExtension('IMG_0042.JPG')).toEqual(['IMG_0042', '.JPG']);
    expect(splitExtension('sem-extensao')).toEqual(['sem-extensao', '']);
    expect(splitExtension('.oculto')).toEqual(['.oculto', '']);
    expect(splitExtension('pasta/sub\\IMG_1.cr3')).toEqual(['IMG_1', '.cr3']);
    expect(splitExtension('foto.com espaço')).toEqual(['foto.com espaço', '']);
    expect(filenameStem('IMG_0042.JPG')).toBe('img_0042');
    expect(filenameStem('Foto\u202Egnp.exe')).toBe('fotognp');
    expect(filenameStem('Sessa\u0303o.jpg')).toBe('sessão');
  });

  it('matchFinal: igual primeiro, depois sem os sufixos de exportação; dois candidatos = ambíguo', () => {
    const candidates = [
      { ulid: 'A', stem: 'img_0042' },
      { ulid: 'B', stem: 'img_0043' },
      { ulid: 'C', stem: 'img_0050' },
      { ulid: 'D', stem: 'img_0050 (1)' },
    ];
    expect(matchFinal('IMG_0042.jpg', candidates)).toEqual({ kind: 'matched', ulid: 'A' });
    expect(matchFinal('IMG_0042-Editada.jpg', candidates)).toEqual({ kind: 'matched', ulid: 'A' });
    expect(matchFinal('img_0043_edit-final.tif', candidates)).toEqual({
      kind: 'matched',
      ulid: 'B',
    });
    expect(matchFinal('IMG_0043 (2).jpg', candidates)).toEqual({ kind: 'matched', ulid: 'B' });
    // Igual vence o sem sufixo: "img_0050 (1)" casa exato com D.
    expect(matchFinal('IMG_0050 (1).jpg', candidates)).toEqual({ kind: 'matched', ulid: 'D' });
    expect(matchFinal('IMG_0050-edit.jpg', candidates)).toEqual({
      kind: 'ambiguous',
      ulids: ['C', 'D'],
    });
    expect(matchFinal('DSC_9999.jpg', candidates)).toEqual({ kind: 'none' });
  });

  it('ordem natural: IMG_2 antes de IMG_10, sem diferenciar maiúsculas', () => {
    expect(['IMG_10.jpg', 'img_2.jpg', 'IMG_1.jpg'].sort(naturalCompare)).toEqual([
      'IMG_1.jpg',
      'img_2.jpg',
      'IMG_10.jpg',
    ]);
    expect(naturalCompare('a', 'a')).toBe(0);
    expect(Math.sign(naturalCompare('A.jpg', 'a.jpg'))).not.toBe(0);
  });

  it('lista do Lightroom: sem extensão, sem repetir, separada por ", "', () => {
    expect(lightroomList(['IMG_0001.CR3', 'IMG_0001.jpg', 'img_0002.jpg', 'DSC 3.tif'])).toBe(
      'IMG_0001, img_0002, DSC 3',
    );
    expect(lightroomList([])).toBe('');
  });

  it('colar lista: números, "#12", nomes com ou sem extensão, "e" e quebras', () => {
    const candidates = [
      { ulid: 'U12', number: 12, stem: 'img_1203' },
      { ulid: 'U15', number: 15, stem: 'img_1207' },
      { ulid: 'U33', number: 33, stem: 'dsc_0033' },
      { ulid: 'U40', number: 40, stem: 'img_2203' },
    ];
    expect(parsePastedSelection('12, 15 e 33', candidates)).toEqual({
      ulids: ['U12', 'U15', 'U33'],
      unmatched: [],
    });
    expect(parsePastedSelection('#12\nIMG_1207.jpg;  dsc_0033', candidates)).toEqual({
      ulids: ['U12', 'U15', 'U33'],
      unmatched: [],
    });
    // Número que não é de foto tenta o fim do nome (1207 → IMG_1207); repetido não duplica.
    expect(parsePastedSelection('1207 15 IMG_1207', candidates)).toEqual({
      ulids: ['U15'],
      unmatched: [],
    });
    // 203 casa com IMG_1203 e IMG_2203: ambíguo vai para "não achamos".
    expect(parsePastedSelection('203 99 IMG_9999', candidates)).toEqual({
      ulids: [],
      unmatched: ['203', '99', 'IMG_9999'],
    });
  });

  it('.zip: sem pasta, sem "..", sem controle; repetido vira "(2)" sem diferenciar maiúsculas', () => {
    expect(safeZipEntryName('../../etc/passwd')).toBe('_._etc_passwd');
    expect(safeZipEntryName('..\\segredo.JPG')).toBe('_segredo.jpg');
    expect(safeZipEntryName('.oculto')).toBe('oculto');
    expect(safeZipEntryName('a\u0000b<c>.jpg')).toBe('ab_c_.jpg');
    expect(safeZipEntryName('')).toBe('foto');
    expect([...safeZipEntryName(`${'x'.repeat(400)}.jpg`)].length).toBeLessThanOrEqual(180);
    const taken = new Set<string>();
    expect(zipEntryName('IMG_0001.jpg', taken)).toBe('IMG_0001.jpg');
    expect(zipEntryName('img_0001.JPG', taken)).toBe('img_0001 (2).jpg');
    expect(zipEntryName('IMG_0001.jpg', taken)).toBe('IMG_0001 (3).jpg');
    expect(zipEntryNames(['a.jpg', 'A.jpg', 'b.jpg'])).toEqual(['a.jpg', 'A (2).jpg', 'b.jpg']);
    for (const name of zipEntryNames(['../x.jpg', '/abs/y.jpg', 'c:\\z.jpg'])) {
      expect(name).not.toMatch(/[/\\]|^\.\.|:/);
    }
  });
});

describe('comprovante da escolha', () => {
  const input = {
    galleryUlid: '01JGALERIA000000000000000A',
    round: 1,
    items: [
      { u: '01JITEM0000000000000000002', f: 'IMG_0002.jpg', p: 2 },
      { u: '01JITEM0000000000000000001', f: 'IMG_0001.jpg', p: 1 },
    ],
    includedCount: 1,
    extraCount: 1,
    extraUnitPriceCents: 4000,
    submittedAt: new Date('2026-12-20T15:00:00Z'),
    submittedBy: { name: 'Dra. Ana', email: 'ana@clinica.test' },
  };

  it('retrato ordenado por posição, com as chaves do desenho', () => {
    expect(sortSubmissionEntries(input.items).map((entry) => entry.p)).toEqual([1, 2]);
    expect(submissionSnapshot(input)).toEqual({
      galeria: input.galleryUlid,
      rodada: 1,
      itens: [input.items[1], input.items[0]],
      incluidas: 1,
      extras: 1,
      preco: 4000,
      enviado_em: '2026-12-20T15:00:00.000Z',
      quem: { nome: 'Dra. Ana', email: 'ana@clinica.test' },
    });
  });

  it('o SHA-256 não depende da ordem dos itens e muda com qualquer campo', () => {
    const hash = submissionSnapshotSha256(input);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(submissionSnapshotSha256({ ...input, items: [...input.items].reverse() })).toBe(hash);
    expect(submissionSnapshotSha256({ ...input, extraUnitPriceCents: 4500 })).not.toBe(hash);
    expect(submissionSnapshotSha256({ ...input, round: 2 })).not.toBe(hash);
  });
});

describe('WhatsApp e PIN', () => {
  const base = {
    name: 'Dra. Ana',
    url: 'https://app.recjota.test/galeria/ABC',
    mode: 'selection' as const,
    sessionDate: '2026-12-12',
    includedCount: 25,
    allowExtras: true,
    extraPriceCents: 4000,
    selectionDueAt: new Date('2027-01-16T02:59:59Z'),
    timeZone: 'America/Sao_Paulo',
    hasPin: true,
    agencyName: 'RecJota',
  };

  it('PIN em dois grupos; data curta', () => {
    expect(formatGalleryPin('482913')).toBe('482 913');
    expect(formatGalleryPin('12')).toBe('12');
    expect(shortCalendarDate('2026-12-12')).toBe('12/12');
    // 15/01/2027 é sexta; 16/01, sábado; 17/01, domingo (no fuso do cliente, não no UTC).
    expect(shortWeekdayDate(new Date('2027-01-16T02:59:59Z'), 'America/Sao_Paulo')).toBe(
      'sex., 15/01',
    );
    expect(shortWeekdayDate(new Date('2027-01-16T15:00:00Z'), 'America/Sao_Paulo')).toBe(
      'sáb., 16/01',
    );
    expect(shortWeekdayDate(new Date('2027-01-17T15:00:00Z'), 'America/Sao_Paulo')).toBe(
      'dom., 17/01',
    );
  });

  it('mensagem pronta: link, pacote, preço, prazo e aviso do PIN (nunca o PIN)', () => {
    const text = plain(whatsAppGalleryText(base));
    expect(text).toBe(
      'Olá, Dra. Ana! As fotos da sessão de 12/12 estão prontas para você escolher: https://app.recjota.test/galeria/ABC. Seu pacote inclui 25 fotos; cada extra custa R$ 40,00. Escolha até sex., 15/01. O PIN vai numa mensagem separada. Qualquer dúvida, responda aqui. — RecJota',
    );
    expect(text).not.toMatch(/\d{6}|\d{3} \d{3}/);
  });

  it('variações: sem nome, sem sessão, sem pacote, sem extras, só entrega, sem PIN', () => {
    expect(
      whatsAppGalleryText({
        ...base,
        name: null,
        sessionDate: null,
        includedCount: null,
        selectionDueAt: null,
        hasPin: false,
      }),
    ).toBe(
      'Olá! As suas fotos estão prontas para você escolher: https://app.recjota.test/galeria/ABC. Qualquer dúvida, responda aqui. — RecJota',
    );
    expect(
      whatsAppGalleryText({ ...base, allowExtras: false, selectionDueAt: null, hasPin: false }),
    ).toContain('Seu pacote inclui 25 fotos.');
    expect(whatsAppGalleryText({ ...base, mode: 'delivery', hasPin: false })).toBe(
      'Olá, Dra. Ana! As fotos da sessão de 12/12 estão liberadas para baixar: https://app.recjota.test/galeria/ABC. Qualquer dúvida, responda aqui. — RecJota',
    );
  });

  it('link do WhatsApp com a mensagem codificada', () => {
    const url = whatsAppGalleryUrl('(81) 99999-0000', { ...base, hasPin: false });
    expect(url.startsWith('https://wa.me/5581999990000?text=Ol%C3%A1%2C%20Dra.%20Ana%21')).toBe(
      true,
    );
  });
});

describe('textos e limites', () => {
  it('mensagens dizem o que aconteceu e o que fazer', () => {
    expect(GALLERY_MESSAGES.reviewerCannotSubmit('Dra. Ana')).toBe(
      'Quem envia a escolha é Dra. Ana. Você pode sugerir fotos e pedir ajustes.',
    );
    expect(plain(GALLERY_MESSAGES.acknowledgeExtras(2, 8000))).toBe(
      'Confirme que está de acordo com as 2 fotos extras (R$ 80,00) antes de enviar.',
    );
    expect(GALLERY_MESSAGES.releaseNeedsReason(2)).toBe(
      '2 fotos extras ainda não foram marcadas como pagas. Marque como pagas ou informe o motivo para liberar mesmo assim.',
    );
    expect(plain(GALLERY_MESSAGES.packageLocked(25, 4000))).toBe(
      'A escolha já foi enviada com o pacote de 25 fotos e R$ 40,00 por extra. Reabra a seleção para mudar o pacote ou o preço.',
    );
    expect(GALLERY_MESSAGES.pinWrong('RecJota', 1)).toContain('Resta 1 tentativa');
    expect(GALLERY_MESSAGES.pinShown('482913')).toBe(
      'PIN da galeria: 482 913. Mande numa mensagem separada do link.',
    );
    expect(GALLERY_MESSAGES.pasteUnmatched(['99', 'IMG_9'])).toBe(
      'Não achamos estas fotos na galeria: 99, IMG_9. Confira os números ou nomes e cole de novo.',
    );
  });

  it('limites fixos do desenho', () => {
    expect(GALLERY_LIMITS.extraPriceMaxCents).toBe(1_000_000);
    expect(GALLERY_LIMITS.pinMaxFailures).toBe(10);
    expect(GALLERY_LIMITS.patientMaxAvailabilityDays).toBe(90);
    expect(GALLERY_LIMITS.zipTtlDays).toBe(7);
  });
});
