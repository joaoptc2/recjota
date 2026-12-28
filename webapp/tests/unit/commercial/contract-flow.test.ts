import { describe, expect, it } from 'vitest';
import {
  allSigned,
  CONTRACT_FLOW_MESSAGES,
  contractDocumentsFolder,
  contractFinalFilename,
  contractFinalPdfName,
  contractPartyBlockers,
  contractPdfFilename,
  contractVersionPdfName,
  contratanteSignerBlockers,
  earlierPendingCount,
  entitlementsFromTerms,
  nextSignerOf,
  type PublicContractStateInput,
  publicContractState,
  signatureConsentTexts,
  signerInitials,
  signingDeadline,
  verificationSituation,
} from '@/shared/rules/commercial/contract-flow';
import { QUOTE_BLOCKER_MESSAGES } from '@/shared/rules/commercial/quote-blockers';

/**
 * Regras puras do contrato depois do rascunho (ESPEC-FASES-2-4, G.2.4, G.2.6, G.2.8 e G.5.6;
 * passos C7a e C7b): estado da página do link na ordem de A.4, a vez de cada signatário (RecJota
 * primeiro), as pendências do contratante, o prazo em Recife, os nomes dos arquivos, as iniciais e a
 * situação da verificação pública, o escopo contado que a Fase 2 lê e os textos das caixas.
 */

const NOW = new Date('2026-05-10T15:00:00Z');

function stateInput(overrides: Partial<PublicContractStateInput> = {}): PublicContractStateInput {
  return {
    found: true,
    clientArchived: false,
    link: { revokedAt: null, revokedReason: null, expiresAt: new Date('2026-05-20T00:00:00Z') },
    contract: { status: 'awaiting_signatures' },
    version: { status: 'sent' },
    signer: { status: 'pending', signOrder: 2 },
    earlierPending: 0,
    now: NOW,
    ...overrides,
  };
}

describe('publicContractState (ordem de A.4)', () => {
  it('aberto quando a vez é do contratante e tudo vale', () => {
    expect(publicContractState(stateInput())).toBe('open');
  });

  it('inexistente vem antes de tudo; depois cliente arquivado; depois revogado/vencido', () => {
    expect(publicContractState(stateInput({ found: false, clientArchived: true }))).toBe(
      'not_found',
    );
    expect(publicContractState(stateInput({ signer: null }))).toBe('not_found');
    const revoked = { revokedAt: NOW, revokedReason: 'superseded' as const, expiresAt: NOW };
    expect(publicContractState(stateInput({ clientArchived: true, link: revoked }))).toBe(
      'client_archived',
    );
    expect(publicContractState(stateInput({ link: revoked }))).toBe('superseded');
    expect(
      publicContractState(stateInput({ link: { ...revoked, revokedReason: 'canceled' } })),
    ).toBe('canceled');
    expect(publicContractState(stateInput({ link: { ...revoked, revokedReason: 'manual' } }))).toBe(
      'revoked',
    );
    // Vencido no instante exato do prazo.
    expect(
      publicContractState(
        stateInput({ link: { revokedAt: null, revokedReason: null, expiresAt: NOW } }),
      ),
    ).toBe('link_expired');
  });

  it('contrato cancelado, assinado por todos, versão corrigida, recusa, já assinado e vez da RecJota', () => {
    expect(publicContractState(stateInput({ contract: { status: 'canceled' } }))).toBe('canceled');
    expect(
      publicContractState(
        stateInput({
          contract: { status: 'signed' },
          version: { status: 'signed' },
          signer: { status: 'signed', signOrder: 2 },
        }),
      ),
    ).toBe('signed');
    expect(publicContractState(stateInput({ version: { status: 'superseded' } }))).toBe(
      'superseded',
    );
    expect(publicContractState(stateInput({ signer: { status: 'voided', signOrder: 2 } }))).toBe(
      'superseded',
    );
    expect(publicContractState(stateInput({ signer: { status: 'declined', signOrder: 2 } }))).toBe(
      'declined',
    );
    expect(publicContractState(stateInput({ signer: { status: 'signed', signOrder: 2 } }))).toBe(
      'already_signed',
    );
    expect(publicContractState(stateInput({ earlierPending: 1 }))).toBe('waiting_agency');
    expect(publicContractState(stateInput({ contract: { status: 'draft' } }))).toBe('superseded');
  });
});

describe('vez de cada signatário (C-D7)', () => {
  const agency = { status: 'pending' as const, signOrder: 1 };
  const client = { status: 'pending' as const, signOrder: 2 };

  it('a RecJota assina primeiro; o contratante fecha', () => {
    expect(nextSignerOf([client, agency])).toBe(agency);
    expect(earlierPendingCount([agency, client], 2)).toBe(1);
    expect(earlierPendingCount([agency, client], 1)).toBe(0);
    const agencySigned = { ...agency, status: 'signed' as const };
    expect(nextSignerOf([client, agencySigned])).toBe(client);
    expect(earlierPendingCount([agencySigned, client], 2)).toBe(0);
    expect(allSigned([agencySigned, client])).toBe(false);
    expect(allSigned([agencySigned, { ...client, status: 'signed' as const }])).toBe(true);
    expect(nextSignerOf([agencySigned, { ...client, status: 'signed' as const }])).toBeNull();
  });

  it('recusa ou anulação não contam como assinatura; lista vazia não está assinada', () => {
    expect(allSigned([])).toBe(false);
    expect(
      allSigned([
        { status: 'signed', signOrder: 1 },
        { status: 'declined', signOrder: 2 },
      ]),
    ).toBe(false);
    expect(earlierPendingCount([{ status: 'declined', signOrder: 1 }], 2)).toBe(1);
  });
});

describe('contractPartyBlockers', () => {
  const ana = {
    name: 'Ana Souza',
    document: '529.982.247-25',
    documentKind: 'cpf',
    email: 'ana@example.com',
  };

  it('signatário do contratante e contratada juntos: a mesma lista no editor e no envio', () => {
    expect(
      contractPartyBlockers(ana, { legalName: 'RecJota', document: '12.345.678/0001-95' }),
    ).toEqual([]);
    // CNPJ em branco (C-D16) ou o da marca, que não fecha o dígito: mesma pendência do orçamento.
    for (const document of ['', '41.882.106/0001-47']) {
      expect(contractPartyBlockers(ana, { legalName: 'RecJota', document })).toEqual([
        { field: 'contratada', message: QUOTE_BLOCKER_MESSAGES.contratada('CNPJ') },
      ]);
    }
    expect(contractPartyBlockers(null, null).map((issue) => issue.field)).toEqual([
      'signers.contratante.name',
      'signers.contratante.document',
      'signers.contratante.email',
      'contratada',
    ]);
  });
});

describe('contratanteSignerBlockers', () => {
  it('nome, CPF válido e e-mail são exigidos para o envio', () => {
    expect(
      contratanteSignerBlockers({
        name: 'Ana Souza',
        document: '529.982.247-25',
        documentKind: 'cpf',
        email: 'ana@example.com',
      }),
    ).toEqual([]);
    expect(contratanteSignerBlockers(null).map((issue) => issue.message)).toEqual([
      CONTRACT_FLOW_MESSAGES.signerNameRequired,
      CONTRACT_FLOW_MESSAGES.signerCpfRequired,
      CONTRACT_FLOW_MESSAGES.signerEmailRequired,
    ]);
    const issues = contratanteSignerBlockers({
      name: 'An',
      document: '111.111.111-11',
      documentKind: 'cpf',
      email: 'ana@',
    });
    expect(issues.map((issue) => issue.field)).toEqual([
      'signers.contratante.name',
      'signers.contratante.document',
      'signers.contratante.email',
    ]);
    // CNPJ não serve para quem assina pelo contratante.
    expect(
      contratanteSignerBlockers({
        name: 'Ana Souza',
        document: '11.222.333/0001-81',
        documentKind: 'cnpj',
        email: 'ana@example.com',
      }).map((issue) => issue.field),
    ).toEqual(['signers.contratante.document']);
  });
});

describe('signingDeadline', () => {
  it('N dias corridos a partir da data de Recife, até 23:59:59 de Recife', () => {
    const { issuedOn, deadlineAt } = signingDeadline(NOW, 7);
    expect(issuedOn).toBe('2026-05-10');
    expect(deadlineAt.toISOString()).toBe('2026-05-18T02:59:59.999Z');
  });

  it('a data do documento é a de Recife mesmo depois da meia-noite UTC', () => {
    const { issuedOn } = signingDeadline(new Date('2026-05-11T01:30:00Z'), 1);
    expect(issuedOn).toBe('2026-05-10');
  });

  it('prazo menor que 1 dia é recusado', () => {
    expect(() => signingDeadline(NOW, 0)).toThrow(RangeError);
    expect(() => signingDeadline(NOW, 1.5)).toThrow(RangeError);
  });
});

describe('arquivos', () => {
  const sha = '3f2a91c0aa'.padEnd(64, '0');
  it('pasta do cliente, nome da versão e do final, nome do download', () => {
    expect(contractDocumentsFolder(7, '01J0000000000000000000000A')).toBe(
      'clients/7/comercial/contratos/01J0000000000000000000000A',
    );
    expect(contractVersionPdfName(2, sha)).toBe('v2-3f2a91c0.pdf');
    expect(contractFinalPdfName(sha)).toBe('final-3f2a91c0.pdf');
    expect(contractPdfFilename('2026/045', 1)).toBe('contrato-2026-045-v1.pdf');
    expect(contractFinalFilename('2026/045')).toBe('contrato-2026-045-assinado.pdf');
  });
});

describe('verificação pública', () => {
  it('iniciais da primeira e da última palavra, sem mostrar o nome', () => {
    expect(signerInitials('Ana Souza')).toBe('A. S.');
    expect(signerInitials('  ana maria de souza  ')).toBe('A. S.');
    expect(signerInitials('Élio')).toBe('É.');
    expect(signerInitials('— 123')).toBe('');
  });

  it('situação: assinado com data e hora de Recife, corrigido, cancelado, aguardando', () => {
    expect(
      verificationSituation({
        contractStatus: 'signed',
        versionStatus: 'signed',
        completedAt: new Date('2026-05-11T01:30:00Z'),
      }),
    ).toBe(CONTRACT_FLOW_MESSAGES.verifySituationSigned('10/05/2026', '22:30'));
    expect(
      verificationSituation({
        contractStatus: 'awaiting_signatures',
        versionStatus: 'superseded',
        completedAt: null,
      }),
    ).toBe(CONTRACT_FLOW_MESSAGES.verifySituationSuperseded);
    expect(
      verificationSituation({
        contractStatus: 'canceled',
        versionStatus: 'sent',
        completedAt: null,
      }),
    ).toBe(CONTRACT_FLOW_MESSAGES.verifySituationCanceled);
    expect(
      verificationSituation({
        contractStatus: 'awaiting_signatures',
        versionStatus: 'sent',
        completedAt: null,
      }),
    ).toBe(CONTRACT_FLOW_MESSAGES.verifySituationAwaiting);
  });
});

describe('o que a Fase 2 lê do contrato assinado', () => {
  it('escopo contado do pacote mensal; nulos sem pacote', () => {
    expect(
      entitlementsFromTerms({
        monthly: {
          piecesPerMonth: 12,
          revisionRoundsPerPiece: 2,
          extraPieceCents: 15_000,
          extraRoundCents: 5_000,
          photosIncluded: 30,
          extraPhotoCents: 2_500,
        },
      }),
    ).toEqual({
      photosIncluded: 30,
      extraPhotoCents: 2_500,
      photoPackageName: null,
      piecesPerMonth: 12,
      revisionRoundsPerPiece: 2,
      extraPieceCents: 15_000,
      extraRoundCents: 5_000,
    });
    expect(entitlementsFromTerms({ monthly: null })).toEqual({
      photosIncluded: null,
      extraPhotoCents: null,
      photoPackageName: null,
      piecesPerMonth: null,
      revisionRoundsPerPiece: null,
      extraPieceCents: null,
      extraRoundCents: null,
    });
  });

  it('pacote de fotos do contrato (G5-D6): `photoPackage` primeiro; contratos de antes leem `monthly`', () => {
    const monthly = {
      piecesPerMonth: null,
      revisionRoundsPerPiece: null,
      extraPieceCents: null,
      extraRoundCents: null,
      photosIncluded: 30,
      extraPhotoCents: 2_500,
    };
    expect(
      entitlementsFromTerms({
        monthly,
        photoPackage: { name: 'Pacote Essencial', photosIncluded: 25, extraPhotoCents: 6_000 },
      }),
    ).toMatchObject({
      photosIncluded: 25,
      extraPhotoCents: 6_000,
      photoPackageName: 'Pacote Essencial',
    });
    // Sem extra no pacote: a extra fica nula (não cai para a do mensal).
    expect(
      entitlementsFromTerms({
        monthly,
        photoPackage: { name: 'Pacote Essencial', photosIncluded: 25, extraPhotoCents: null },
      }),
    ).toMatchObject({ photosIncluded: 25, extraPhotoCents: null });
    // O JSON congelado de antes não tem o campo: lê o mensal.
    expect(entitlementsFromTerms({ monthly })).toMatchObject({
      photosIncluded: 30,
      extraPhotoCents: 2_500,
      photoPackageName: null,
    });
    expect(entitlementsFromTerms({ monthly, photoPackage: null })).toMatchObject({
      photosIncluded: 30,
    });
  });
});

describe('textos das caixas da assinatura', () => {
  it('citam número, versão e código do documento; não prometem cartório nem citam a Lei 14.063', () => {
    const texts = signatureConsentTexts({
      number: '2026/045',
      version: 2,
      contentSha256: 'ab'.repeat(32),
    });
    expect(Object.keys(texts).sort()).toEqual(['esign', 'read']);
    expect(texts.read).toContain('2026/045');
    expect(texts.esign).toContain('código');
    for (const text of Object.values(texts)) {
      expect(text).not.toMatch(/cart[óo]rio|14\.063/i);
    }
  });
});
