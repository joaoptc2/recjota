import { describe, expect, it } from 'vitest';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';
import {
  addItemsFromLibrarySchema,
  agencyWatermarkDefaultSchema,
  billLegacyExtrasSchema,
  commentOnItemSchema,
  deleteGallerySchema,
  enterGallerySchema,
  extendDeadlineSchema,
  externalFinalUrlSchema,
  galleryCreateSchema,
  gallerySettingsSchema,
  purgeGalleryMediaSchema,
  registerSelectionSchema,
  releaseDownloadsSchema,
  reopenSelectionSchema,
  saveExtrasBillingSchema,
  saveGalleryRetentionSchema,
  saveGalleryReviewerSchema,
  saveGalleryWatermarkSchema,
  setItemFinalSchema,
  submitSelectionSchema,
  watermarkConfigSchema,
} from '@/shared/schemas/galleries';

/** Entradas das galerias (ESPEC-FASES-2-4, F.5.1 e F.5.2): limpeza, limites e mensagens de F.2. */

const U1 = '01HZX3V4Q8G9W2K5M7N6P1R2S3';
const U2 = '01HZX3V4Q8G9W2K5M7N6P1R2S4';

function messages(result: { success: boolean; error?: { issues: Array<{ message: string }> } }) {
  return result.success ? [] : (result.error?.issues ?? []).map((issue) => issue.message);
}

const createForm = {
  clientUlid: U1,
  title: '  Sessão de março  ',
  mode: 'selection',
  sessionDate: '2026-03-10',
  includedCount: '25',
  allowExtras: 'on',
  extraPrice: '40,00',
  dueLocal: '2026-03-17T18:00',
  package: 'personalizado',
  expiresOn: '2026-06-08',
  containsPatients: 'on',
  message: 'Olá!\r\nEscolham as preferidas.',
};

describe('galleryCreateSchema', () => {
  it('formulário completo: texto limpo, número, centavos e datas como texto', () => {
    const result = galleryCreateSchema.parse(createForm);
    expect(result).toEqual({
      clientUlid: U1,
      title: 'Sessão de março',
      mode: 'selection',
      sessionDate: '2026-03-10',
      includedCount: 25,
      allowExtras: true,
      extraPrice: 4000,
      dueLocal: '2026-03-17T18:00',
      package: { source: 'custom', ulid: null },
      expiresOn: '2026-06-08',
      containsPatients: true,
      message: 'Olá!\nEscolham as preferidas.',
    });
  });

  it('título obrigatório, até 120, sem NUL nem marca de direção', () => {
    expect(messages(galleryCreateSchema.safeParse({ ...createForm, title: '   ' }))).toContain(
      GALLERY_MESSAGES.titleRequired,
    );
    expect(
      messages(galleryCreateSchema.safeParse({ ...createForm, title: 'x'.repeat(121) })),
    ).toContain(GALLERY_MESSAGES.titleTooLong);
    expect(galleryCreateSchema.parse({ ...createForm, title: 'Sess\u0000ão\u202E' }).title).toBe(
      'Sessão',
    );
  });

  it('pacote de 1 a 1.000 ou vazio (sem limite); preço até R$ 10.000,00; com extras, preço obrigatório', () => {
    for (const includedCount of ['0', '1001', '2,5', 'abc']) {
      expect(messages(galleryCreateSchema.safeParse({ ...createForm, includedCount }))).toContain(
        GALLERY_MESSAGES.includedInvalid,
      );
    }
    const unlimited = galleryCreateSchema.parse({ ...createForm, includedCount: '' });
    expect(unlimited).toMatchObject({ includedCount: null, allowExtras: false, extraPrice: null });
    expect(
      messages(galleryCreateSchema.safeParse({ ...createForm, extraPrice: '10.000,01' })),
    ).toContain(GALLERY_MESSAGES.extraPriceTooHigh);
    expect(galleryCreateSchema.parse({ ...createForm, extraPrice: '10.000,00' }).extraPrice).toBe(
      1_000_000,
    );
    expect(messages(galleryCreateSchema.safeParse({ ...createForm, extraPrice: '12.5' }))).toEqual([
      'Não entendemos o valor "12.5". Use vírgula para os centavos, como em 12,50.',
    ]);
    const missing = galleryCreateSchema.safeParse({ ...createForm, extraPrice: '' });
    expect(missing.success).toBe(false);
    expect(missing.error?.issues[0]).toMatchObject({
      path: ['extraPrice'],
      message: GALLERY_MESSAGES.extraPriceRequired,
    });
    // Extras desmarcadas: o preço digitado é ignorado.
    expect(galleryCreateSchema.parse({ ...createForm, allowExtras: undefined })).toMatchObject({
      allowExtras: false,
      extraPrice: null,
    });
  });

  it('modo "Só entrega": sem pacote, extras nem prazo', () => {
    expect(
      galleryCreateSchema.parse({ ...createForm, mode: 'delivery', extraPrice: '' }),
    ).toMatchObject({
      mode: 'delivery',
      includedCount: null,
      allowExtras: false,
      extraPrice: null,
      dueLocal: null,
    });
  });

  it('datas: dia que não existe ou formato torto → "A data não é válida"; vazio = sem data', () => {
    for (const patch of [
      { sessionDate: '2026-02-30' },
      { expiresOn: '10/03/2026' },
      { dueLocal: '2026-03-17 18:00' },
      { dueLocal: '2026-02-30T10:00' },
    ]) {
      expect(
        messages(galleryCreateSchema.safeParse({ ...createForm, ...patch })),
        JSON.stringify(patch),
      ).toContain(GALLERY_MESSAGES.invalidDate);
    }
    expect(
      galleryCreateSchema.parse({ ...createForm, sessionDate: '', dueLocal: '', expiresOn: '' }),
    ).toMatchObject({ sessionDate: null, dueLocal: null, expiresOn: null });
  });

  it('modo fora da lista; recado até 1.000; o campo "Pacote" (G5-D4) vira a escolha e ausente = Personalizado', () => {
    expect(messages(galleryCreateSchema.safeParse({ ...createForm, mode: 'qualquer' }))).toContain(
      GALLERY_MESSAGES.invalidChoice,
    );
    expect(
      messages(galleryCreateSchema.safeParse({ ...createForm, message: 'x'.repeat(1001) })),
    ).toContain(GALLERY_MESSAGES.messageTooLong);
    expect(galleryCreateSchema.parse(createForm).package).toEqual({
      source: 'custom',
      ulid: null,
    });
    const ULID = '01JD0000000000000000000PK1';
    expect(
      galleryCreateSchema.parse({ ...createForm, package: `catalogo:${ULID}` }).package,
    ).toEqual({ source: 'catalog', ulid: ULID });
    expect(
      galleryCreateSchema.parse({ ...createForm, package: `contrato:${ULID}` }).package,
    ).toEqual({ source: 'contract', ulid: ULID });
    for (const bad of ['catalogo:', 'catalogo:abc', 'outro:01JD0000000000000000000PK1', 'x:y:z']) {
      expect(
        messages(galleryCreateSchema.safeParse({ ...createForm, package: bad })),
        bad,
      ).toContain(GALLERY_MESSAGES.invalidChoice);
    }
    // A regra antiga do prazo saiu (G5-D7): um campo `deadlineRule` velho é ignorado.
    expect(galleryCreateSchema.parse({ ...createForm, deadlineRule: 'lock' })).not.toHaveProperty(
      'deadlineRule',
    );
    // "Só entrega" não tem pacote.
    expect(
      galleryCreateSchema.parse({ ...createForm, mode: 'delivery', package: `catalogo:${ULID}` })
        .package,
    ).toEqual({ source: 'custom', ulid: null });
  });
});

describe('extendDeadlineSchema', () => {
  it('novo prazo obrigatório no formato do datetime-local; aviso por e-mail é a caixa; versão inteira', () => {
    const base = {
      galleryUlid: '01JD0000000000000000000GA1',
      newDueLocal: '2027-01-22T18:00',
      notify: 'on',
      lockVersion: '3',
    };
    expect(extendDeadlineSchema.parse(base)).toEqual({
      galleryUlid: base.galleryUlid,
      newDueLocal: '2027-01-22T18:00',
      notify: true,
      lockVersion: 3,
    });
    expect(extendDeadlineSchema.parse({ ...base, notify: undefined }).notify).toBe(false);
    expect(messages(extendDeadlineSchema.safeParse({ ...base, newDueLocal: '' }))).toContain(
      GALLERY_MESSAGES.extendDueRequired,
    );
    expect(messages(extendDeadlineSchema.safeParse({ ...base, newDueLocal: '22/01' }))).toContain(
      GALLERY_MESSAGES.invalidDate,
    );
    expect(messages(extendDeadlineSchema.safeParse({ ...base, lockVersion: 'x' }))).toContain(
      GALLERY_MESSAGES.staleForm,
    );
  });
});

describe('gallerySettingsSchema', () => {
  it('pede a versão que a tela leu (trava otimista)', () => {
    const { clientUlid: _, ...fields } = createForm;
    expect(
      gallerySettingsSchema.parse({ ...fields, galleryUlid: U1, lockVersion: '3' }).lockVersion,
    ).toBe(3);
    expect(messages(gallerySettingsSchema.safeParse({ ...fields, galleryUlid: U1 }))).toContain(
      GALLERY_MESSAGES.staleForm,
    );
    expect(
      messages(gallerySettingsSchema.safeParse({ ...fields, galleryUlid: U1, lockVersion: '-1' })),
    ).toContain(GALLERY_MESSAGES.staleForm);
  });
});

describe("marca d'água", () => {
  it('texto de 1 a 40, opacidade de 10% a 60%, tamanho da lista', () => {
    expect(
      watermarkConfigSchema.parse({
        kind: 'text',
        text: ' RECJOTA · PROVA ',
        opacity: 0.25,
        size: 'md',
      }),
    ).toEqual({ kind: 'text', text: 'RECJOTA · PROVA', opacity: 0.25, size: 'md' });
    expect(
      messages(
        watermarkConfigSchema.safeParse({ kind: 'text', text: '', opacity: 0.25, size: 'md' }),
      ),
    ).toContain(GALLERY_MESSAGES.watermarkTextRequired);
    expect(
      messages(
        watermarkConfigSchema.safeParse({
          kind: 'text',
          text: 'x'.repeat(41),
          opacity: 0.25,
          size: 'md',
        }),
      ),
    ).toContain(GALLERY_MESSAGES.watermarkTextRequired);
    for (const opacity of [0.05, 0.61, 'muito']) {
      expect(
        messages(watermarkConfigSchema.safeParse({ kind: 'text', text: 'A', opacity, size: 'md' })),
      ).toContain(GALLERY_MESSAGES.watermarkOpacity);
    }
    expect(
      messages(
        watermarkConfigSchema.safeParse({ kind: 'text', text: 'A', opacity: 0.3, size: 'xl' }),
      ),
    ).toContain(GALLERY_MESSAGES.invalidChoice);
  });

  it('logo pelo SHA-256 do arquivo da agência', () => {
    const sha = 'a'.repeat(64);
    expect(
      watermarkConfigSchema.parse({ kind: 'logo', logoSha256: sha, opacity: '0.4', size: 'lg' }),
    ).toEqual({
      kind: 'logo',
      logoSha256: sha,
      opacity: 0.4,
      size: 'lg',
    });
    expect(
      messages(
        watermarkConfigSchema.safeParse({
          kind: 'logo',
          logoSha256: '../x',
          opacity: 0.4,
          size: 'lg',
        }),
      ),
    ).toContain(GALLERY_MESSAGES.watermarkLogoMissing);
  });

  it('formulário solto vira a marca; grade com marca é caixa; versão obrigatória', () => {
    const parsed = saveGalleryWatermarkSchema.parse({
      galleryUlid: U1,
      watermark: {
        kind: 'text',
        text: 'Estúdio · PROVA',
        logoSha256: '',
        opacity: '0.35',
        size: 'sm',
      },
      watermarkOnGrid: 'on',
      lockVersion: '0',
    });
    expect(parsed).toEqual({
      galleryUlid: U1,
      watermark: { kind: 'text', text: 'Estúdio · PROVA', opacity: 0.35, size: 'sm' },
      watermarkOnGrid: true,
      lockVersion: 0,
    });
    const bad = agencyWatermarkDefaultSchema.safeParse({
      watermark: { kind: 'logo', logoSha256: '', opacity: '0.35', size: 'sm' },
    });
    expect(messages(bad)).toEqual([GALLERY_MESSAGES.watermarkLogoMissing]);
  });
});

describe('fotos', () => {
  it('lista de ULIDs: sem repetir, maiúsculas, 1 a 500, formato conferido', () => {
    expect(
      addItemsFromLibrarySchema.parse({
        galleryUlid: U1,
        assetUlids: [U2, U2.toLowerCase(), ` ${U1} `],
      }),
    ).toEqual({
      galleryUlid: U1,
      assetUlids: [U2, U1],
    });
    expect(addItemsFromLibrarySchema.parse({ galleryUlid: U1, assetUlids: U2 }).assetUlids).toEqual(
      [U2],
    );
    expect(
      messages(addItemsFromLibrarySchema.safeParse({ galleryUlid: U1, assetUlids: [] })),
    ).toContain(GALLERY_MESSAGES.libraryItemsGone);
    expect(
      messages(addItemsFromLibrarySchema.safeParse({ galleryUlid: U1, assetUlids: ['1 OR 1=1'] })),
    ).toContain(GALLERY_MESSAGES.itemsGone);
    const many = Array.from({ length: 501 }, (_, i) => `01HZX3V4Q8${String(i).padStart(16, '0')}`);
    expect(
      messages(addItemsFromLibrarySchema.safeParse({ galleryUlid: U1, assetUlids: many })),
    ).toContain(GALLERY_MESSAGES.tooManyAtOnce);
  });

  it('editada: ULID ou vazio (tirar)', () => {
    expect(setItemFinalSchema.parse({ itemUlid: U1, assetUlid: '' }).assetUlid).toBeNull();
    expect(setItemFinalSchema.parse({ itemUlid: U1, assetUlid: U2 }).assetUlid).toBe(U2);
    expect(setItemFinalSchema.safeParse({ itemUlid: U1, assetUlid: 'x' }).success).toBe(false);
  });

  it('link do master: só https://, sem espaço, sem usuário e senha, até 2.000 caracteres', () => {
    expect(externalFinalUrlSchema.parse({ itemUlid: U1, url: ' https://vimeo.com/123 ' }).url).toBe(
      'https://vimeo.com/123',
    );
    for (const url of [
      'http://vimeo.com/1',
      'javascript:alert(1)',
      'https://user:senha@host.com/x',
      'https://exa mple.com',
      'https://',
      'ftp://x.com',
    ]) {
      expect(messages(externalFinalUrlSchema.safeParse({ itemUlid: U1, url })), url).toContain(
        GALLERY_MESSAGES.externalUrlHttps,
      );
    }
    expect(
      messages(
        externalFinalUrlSchema.safeParse({
          itemUlid: U1,
          url: `https://x.com/${'a'.repeat(2000)}`,
        }),
      ),
    ).toContain(GALLERY_MESSAGES.externalUrlTooLong);
  });
});

describe('pessoas', () => {
  const person = {
    galleryUlid: U1,
    name: ' Dra. Ana ',
    email: ' Ana@Clinica.TEST ',
    phone: '(81) 99999-0000',
    role: 'decider',
  };

  it('nome obrigatório até 80, e-mail em minúsculas, WhatsApp só com os dígitos', () => {
    expect(saveGalleryReviewerSchema.parse(person)).toEqual({
      galleryUlid: U1,
      reviewerUlid: null,
      name: 'Dra. Ana',
      email: 'ana@clinica.test',
      phone: '81999990000',
      role: 'decider',
    });
    expect(saveGalleryReviewerSchema.parse({ ...person, email: '', phone: '' })).toMatchObject({
      email: null,
      phone: null,
    });
    expect(messages(saveGalleryReviewerSchema.safeParse({ ...person, name: '' }))).toContain(
      GALLERY_MESSAGES.reviewerNameRequired,
    );
    expect(
      messages(saveGalleryReviewerSchema.safeParse({ ...person, name: 'x'.repeat(81) })),
    ).toContain(GALLERY_MESSAGES.reviewerNameTooLong);
    expect(messages(saveGalleryReviewerSchema.safeParse({ ...person, email: 'ana@' }))).toContain(
      GALLERY_MESSAGES.reviewerEmailInvalid,
    );
    expect(
      messages(saveGalleryReviewerSchema.safeParse({ ...person, phone: '9999-0000' })),
    ).toContain(GALLERY_MESSAGES.reviewerPhoneInvalid);
    expect(messages(saveGalleryReviewerSchema.safeParse({ ...person, role: 'owner' }))).toContain(
      GALLERY_MESSAGES.invalidChoice,
    );
  });
});

describe('escolha recebida e entrega', () => {
  it('reabrir: motivo de 5 a 500, novo prazo opcional', () => {
    expect(reopenSelectionSchema.parse({ galleryUlid: U1, reason: '  Trocar 2 fotos  ' })).toEqual({
      galleryUlid: U1,
      reason: 'Trocar 2 fotos',
      newDueLocal: null,
    });
    expect(messages(reopenSelectionSchema.safeParse({ galleryUlid: U1, reason: 'oi' }))).toContain(
      GALLERY_MESSAGES.reopenReasonRequired,
    );
  });

  it('registrar pela agência: fotos, motivo de 3 a 300 e a versão da escolha', () => {
    expect(
      registerSelectionSchema.parse({
        galleryUlid: U1,
        itemUlids: [U1, U2],
        reason: 'Por WhatsApp',
        expectedSelectionVersion: '7',
      }),
    ).toMatchObject({ itemUlids: [U1, U2], expectedSelectionVersion: 7 });
    const result = registerSelectionSchema.safeParse({
      galleryUlid: U1,
      itemUlids: [],
      reason: 'x',
    });
    expect(messages(result)).toEqual(
      expect.arrayContaining([
        GALLERY_MESSAGES.registerNeedsItems,
        GALLERY_MESSAGES.registerReasonRequired,
        GALLERY_MESSAGES.selectionChanged,
      ]),
    );
  });

  it('tempo de guarda e extras (G2): meses da lista ou "Até eu excluir"; vencimento de 0 a 60', () => {
    expect(saveGalleryRetentionSchema.parse({ rawMonths: '', deliveredMonths: '6' })).toMatchObject(
      {
        rawMonths: null,
        deliveredMonths: 6,
        confirmCount: null,
        acknowledge: false,
      },
    );
    expect(saveGalleryRetentionSchema.safeParse({ rawMonths: '5' }).success).toBe(false);
    expect(saveExtrasBillingSchema.parse({ dueDays: '0' }).dueDays).toBe(0);
    expect(saveExtrasBillingSchema.safeParse({ dueDays: '61' }).success).toBe(false);
    expect(
      purgeGalleryMediaSchema.safeParse({ galleryUlid: U1, scope: 'tudo', confirmTitle: 'x' })
        .success,
    ).toBe(false);
    expect(billLegacyExtrasSchema.parse({ submissionUlid: U1 }).submissionUlid).toBe(U1);
  });

  it('liberar: "items" exige fotos; motivo opcional de 3 a 300; versão obrigatória', () => {
    expect(
      releaseDownloadsSchema.parse({
        galleryUlid: U1,
        scope: 'all',
        itemUlids: [U2],
        expectedReleaseVersion: '2',
      }),
    ).toEqual({
      galleryUlid: U1,
      scope: 'all',
      itemUlids: [],
      unpaidReason: null,
      expectedReleaseVersion: 2,
    });
    expect(
      messages(
        releaseDownloadsSchema.safeParse({
          galleryUlid: U1,
          scope: 'items',
          expectedReleaseVersion: 0,
        }),
      ),
    ).toContain(GALLERY_MESSAGES.releaseNeedsItems);
    expect(
      messages(
        releaseDownloadsSchema.safeParse({
          galleryUlid: U1,
          scope: 'selection',
          unpaidReason: 'ok',
          expectedReleaseVersion: 0,
        }),
      ),
    ).toContain(GALLERY_MESSAGES.unpaidReasonRequired);
    expect(
      releaseDownloadsSchema.parse({
        galleryUlid: U1,
        scope: 'selection',
        unpaidReason: 'Cliente paga na entrega',
        expectedReleaseVersion: 0,
      }).unpaidReason,
    ).toBe('Cliente paga na entrega');
    expect(
      messages(releaseDownloadsSchema.safeParse({ galleryUlid: U1, scope: 'selection' })),
    ).toContain(GALLERY_MESSAGES.releaseStale);
    expect(
      messages(
        releaseDownloadsSchema.safeParse({
          galleryUlid: U1,
          scope: 'tudo',
          expectedReleaseVersion: 0,
        }),
      ),
    ).toContain(GALLERY_MESSAGES.invalidChoice);
  });

  it('excluir pede o título digitado', () => {
    expect(
      messages(deleteGallerySchema.safeParse({ galleryUlid: U1, confirmTitle: '  ' })),
    ).toContain(GALLERY_MESSAGES.deleteConfirmTitle);
    expect(
      deleteGallerySchema.parse({ galleryUlid: U1, confirmTitle: ' Sessão ' }).confirmTitle,
    ).toBe('Sessão');
  });
});

describe('link e portal', () => {
  it('PIN: 6 números, aceita "482 913"; ausente = sem PIN', () => {
    expect(enterGallerySchema.parse({ pin: '482 913' }).pin).toBe('482913');
    expect(enterGallerySchema.parse({}).pin).toBeNull();
    for (const pin of ['12345', '1234567', 'abcdef', '48291३']) {
      expect(messages(enterGallerySchema.safeParse({ pin })), pin).toContain(
        GALLERY_MESSAGES.pinFormat,
      );
    }
  });

  it('pedido de ajuste: atalho, texto ou os dois; nenhum → "Escolha um atalho ou escreva o pedido."', () => {
    expect(commentOnItemSchema.parse({ itemUlid: U1, shortcut: 'lighten', body: '' })).toEqual({
      itemUlid: U1,
      shortcut: 'lighten',
      body: null,
    });
    expect(commentOnItemSchema.parse({ itemUlid: U1, body: ' Tirar o reflexo ' }).body).toBe(
      'Tirar o reflexo',
    );
    expect(
      messages(commentOnItemSchema.safeParse({ itemUlid: U1, shortcut: '', body: '   ' })),
    ).toEqual([GALLERY_MESSAGES.commentNeedsContent]);
    expect(
      messages(commentOnItemSchema.safeParse({ itemUlid: U1, body: 'x'.repeat(501) })),
    ).toContain(GALLERY_MESSAGES.commentTooLong);
    expect(commentOnItemSchema.safeParse({ itemUlid: U1, shortcut: 'apagar' }).success).toBe(false);
  });

  it('enviar: versão da escolha e o aceite das extras', () => {
    expect(
      submitSelectionSchema.parse({ expectedSelectionVersion: '4', acknowledgeExtras: 'on' }),
    ).toEqual({
      expectedSelectionVersion: 4,
      acknowledgeExtras: true,
    });
    expect(submitSelectionSchema.parse({ expectedSelectionVersion: 0 }).acknowledgeExtras).toBe(
      false,
    );
    expect(messages(submitSelectionSchema.safeParse({}))).toContain(
      GALLERY_MESSAGES.selectionChanged,
    );
  });
});
