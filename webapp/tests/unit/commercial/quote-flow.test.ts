import { describe, expect, it } from 'vitest';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import {
  acceptanceConsentTexts,
  documentCodeOf,
  type PublicQuoteStateInput,
  publicQuoteState,
  quoteDocumentsFolder,
  quotePdfFilename,
  quoteReceiptFilename,
  quoteVersionPdfName,
} from '@/shared/rules/commercial/quote-flow';

/**
 * Regras puras do fluxo do orçamento (ESPEC-FASES-2-4, A.4, A.5 e G.2.5; passos C5 e C6): a ordem
 * dos estados da página do link (com o fim do dia de Recife às 23:59:59.999), os textos exatos das
 * caixas do aceite e os nomes de arquivo.
 */

const SHA = '3f2a91c07b1e00000000000000000000000000000000000000000000000000aa';
const END_OF_DAY = new Date('2027-01-09T02:59:59.999Z'); // 08/01/2027 23:59:59.999 em Recife

function input(overrides: Partial<PublicQuoteStateInput> = {}): PublicQuoteStateInput {
  return {
    found: true,
    clientArchived: false,
    link: {
      revokedAt: null,
      revokedReason: null,
      expiresAt: new Date('2027-02-08T02:59:59.999Z'),
    },
    quote: { status: 'sent', acceptedVersion: null },
    version: { version: 2, status: 'sent', expiresAt: END_OF_DAY },
    now: new Date('2027-01-08T15:00:00Z'),
    ...overrides,
  };
}

describe('publicQuoteState', () => {
  it('aberto enquanto a versão enviada vale', () => {
    expect(publicQuoteState(input())).toBe('open');
  });

  it('23:59:59.999 de Recife ainda vale; um milissegundo depois venceu', () => {
    expect(publicQuoteState(input({ now: END_OF_DAY }))).toBe('open');
    expect(publicQuoteState(input({ now: new Date(END_OF_DAY.getTime() + 1) }))).toBe('expired');
  });

  it('inexistente e cliente arquivado vêm antes de tudo', () => {
    expect(publicQuoteState(input({ found: false }))).toBe('not_found');
    expect(
      publicQuoteState(
        input({
          clientArchived: true,
          link: { revokedAt: new Date(), revokedReason: 'manual', expiresAt: new Date(0) },
        }),
      ),
    ).toBe('client_archived');
  });

  it('o motivo da revogação decide a página: substituído, cancelado ou desativado', () => {
    const revoked = (reason: 'superseded' | 'canceled' | 'manual') =>
      publicQuoteState(
        input({
          link: { revokedAt: new Date(), revokedReason: reason, expiresAt: new Date('2030-01-01') },
        }),
      );
    expect(revoked('superseded')).toBe('superseded');
    expect(revoked('canceled')).toBe('canceled');
    expect(revoked('manual')).toBe('revoked');
  });

  it('link vencido (30 dias depois da validade) antes do status do orçamento', () => {
    expect(
      publicQuoteState(
        input({
          link: { revokedAt: null, revokedReason: null, expiresAt: new Date('2027-01-01') },
          quote: { status: 'accepted', acceptedVersion: 2 },
        }),
      ),
    ).toBe('link_expired');
  });

  it('aceito mostra o comprovante só no link da versão aceita', () => {
    expect(publicQuoteState(input({ quote: { status: 'accepted', acceptedVersion: 2 } }))).toBe(
      'accepted',
    );
    expect(publicQuoteState(input({ quote: { status: 'accepted', acceptedVersion: 3 } }))).toBe(
      'superseded',
    );
  });

  it('recusado, cancelado, vencido pela rotina e rascunho', () => {
    expect(publicQuoteState(input({ quote: { status: 'declined', acceptedVersion: null } }))).toBe(
      'declined',
    );
    expect(publicQuoteState(input({ quote: { status: 'canceled', acceptedVersion: null } }))).toBe(
      'canceled',
    );
    expect(publicQuoteState(input({ quote: { status: 'expired', acceptedVersion: null } }))).toBe(
      'expired',
    );
    expect(publicQuoteState(input({ quote: { status: 'draft', acceptedVersion: null } }))).toBe(
      'not_found',
    );
  });

  it('versão que deixou de ser a enviada é substituída', () => {
    expect(
      publicQuoteState(
        input({ version: { version: 2, status: 'superseded', expiresAt: END_OF_DAY } }),
      ),
    ).toBe('superseded');
  });
});

describe('textos e nomes', () => {
  it('código do documento em grupos de 4, maiúsculo; hash inválido é erro de programação', () => {
    expect(documentCodeOf(SHA)).toBe('3F2A-91C0-7B1E');
    expect(documentCodeOf(SHA, 2)).toBe('3F2A-91C0');
    expect(() => documentCodeOf('xyz')).toThrow(RangeError);
  });

  it('as caixas do aceite são os textos exatos da tela (PJ com poderes; PF sem)', () => {
    const pj = acceptanceConsentTexts({
      number: '2026/113',
      version: 2,
      contentSha256: SHA,
      contratante: { kind: 'cnpj', name: 'Clínica Sol Ltda.' },
    });
    expect(pj).toEqual({
      read: COMMERCIAL_MESSAGES.publicQuote.readConfirm('2026/113', 2, '3F2A-91C0-7B1E'),
      esign: COMMERCIAL_MESSAGES.publicQuote.esignConfirm,
      powers: COMMERCIAL_MESSAGES.publicQuote.powersConfirm('Clínica Sol Ltda.'),
    });
    const pf = acceptanceConsentTexts({
      number: '2026/113',
      version: 2,
      contentSha256: SHA,
      contratante: { kind: 'cpf', name: 'Ana Souza' },
    });
    expect(Object.keys(pf)).toEqual(['read', 'esign']);
    // Nunca promete cartório nem cita a Lei 14.063 como base.
    expect(JSON.stringify(pj)).not.toMatch(/cart[óo]rio|14\.063/i);
  });

  it('nomes de arquivo e pastas', () => {
    expect(quotePdfFilename('2026/113', 2)).toBe('orcamento-2026-113-v2.pdf');
    expect(quoteReceiptFilename('2026/113')).toBe('comprovante-orcamento-2026-113.pdf');
    expect(quoteVersionPdfName(2, SHA)).toBe('v2-3f2a91c0.pdf');
    expect(quoteDocumentsFolder({ clientId: 7, leadUlid: null, quoteUlid: 'Q' })).toBe(
      'clients/7/comercial/orcamentos/Q',
    );
    expect(quoteDocumentsFolder({ clientId: null, leadUlid: 'L', quoteUlid: 'Q' })).toBe(
      'agencia/contatos/L/orcamentos/Q',
    );
    expect(() => quoteDocumentsFolder({ clientId: null, leadUlid: null, quoteUlid: 'Q' })).toThrow(
      RangeError,
    );
  });
});
