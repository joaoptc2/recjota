import { describe, expect, it } from 'vitest';
import {
  agencyDateTimeBr,
  COMMERCIAL_ROUTES,
  calendarDateBr,
  contractNumberLabel,
  contractPublicEyebrow,
  documentCode,
  formatVerificationCode,
  normalizeVerificationCode,
  parseCommercialTab,
  parsePortalCommercialTab,
  QUOTE_STATUS_BADGES,
  quoteDocumentHeader,
  quoteNumberLabel,
  quotePublicEyebrow,
  quoteReference,
  quoteStatusEyebrow,
  quoteTotalLines,
  VERIFICATION_CODE_ALPHABET,
} from '@/shared/commercial-view';
import { QuoteStatus } from '@/shared/enums';

/** Formas e endereços das telas do comercial (ESPEC-FASES-2-4, G.6). */

const plain = (text: string | null) => text?.replace(/\u00a0/g, ' ') ?? null;

describe('commercial-view', () => {
  it('abas: valor desconhecido cai na primeira', () => {
    expect(parseCommercialTab('contratos')).toBe('contratos');
    expect(parseCommercialTab('x')).toBe(parseCommercialTab(undefined));
    expect(parsePortalCommercialTab('contratos')).toBe('contratos');
    expect(parsePortalCommercialTab(['contratos'])).toBe('orcamentos');
  });

  it('rotas só com ULID e codificadas; token público só nas rotas públicas', () => {
    expect(COMMERCIAL_ROUTES.quote('01JZ')).toBe('/painel/comercial/orcamentos/01JZ');
    expect(COMMERCIAL_ROUTES.quoteNew({ clientUlid: '01AB' })).toBe(
      '/painel/comercial/orcamentos/novo?cliente=01AB',
    );
    expect(COMMERCIAL_ROUTES.quoteNew({ leadUlid: '01CD' })).toBe(
      '/painel/comercial/orcamentos/novo?contato=01CD',
    );
    expect(COMMERCIAL_ROUTES.publicQuote('a/b')).toBe('/orcamento/a%2Fb');
    expect(COMMERCIAL_ROUTES.verifyCode('7K2M-9PQR')).toBe('/verificar/7K2M-9PQR');
    expect(COMMERCIAL_ROUTES.contractPdf('01EF', 'assinado')).toBe(
      '/api/comercial/contratos/01EF/pdf?tipo=assinado',
    );
  });

  it('todo status tem selo e rótulo em caixa alta', () => {
    for (const status of QuoteStatus.values) {
      expect(QUOTE_STATUS_BADGES[status]).toMatch(/text-/);
      expect(quoteStatusEyebrow(status)).toBe(QuoteStatus.label(status).toLocaleUpperCase('pt-BR'));
    }
  });

  it('números: rascunho sem número; referência com versão', () => {
    expect(quoteNumberLabel(null, null)).toBe('Rascunho');
    expect(quoteNumberLabel(2026, 7)).toBe('2026/007');
    expect(quoteReference(2026, 113, 2)).toBe('2026/113 v2');
    expect(contractNumberLabel(2026, 45)).toBe('2026/045');
  });

  it('código do documento em grupos de 4 a partir do SHA-256', () => {
    const sha = '3f2a91c07b1e'.padEnd(64, '0');
    expect(documentCode(sha)).toBe('3F2A-91C0-7B1E');
    expect(documentCode(sha, 2)).toBe('3F2A-91C0');
  });

  it('código de verificação: alfabeto Crockford, formatação e normalização', () => {
    expect(VERIFICATION_CODE_ALPHABET).toHaveLength(32);
    expect(VERIFICATION_CODE_ALPHABET).not.toMatch(/[ILOU]/);
    expect(formatVerificationCode('7K2M9PQRX4TABC3D')).toBe('7K2M-9PQR-X4TA-BC3D');
    expect(normalizeVerificationCode(' 7k2m 9pqr-x4ta-bc3d ')).toBe('7K2M9PQRX4TABC3D');
    expect(normalizeVerificationCode('7K2M9PQRX4TABC3I')).toBe('7K2M9PQRX4TABC31');
    expect(normalizeVerificationCode('7K2M9PQRX4TABC3U')).toBeNull();
    expect(normalizeVerificationCode(null)).toBeNull();
  });

  it('cabeçalhos em mono e caixa alta', () => {
    expect(
      quoteDocumentHeader({
        numberYear: 2026,
        numberSeq: 112,
        issuedOn: '2026-09-14',
        validDays: 15,
      }),
    ).toBe('ORÇAMENTO 2026/112 · 14 SET 2026 · VÁLIDO 15 DIAS');
    expect(
      quoteDocumentHeader({
        numberYear: 2026,
        numberSeq: 112,
        issuedOn: '2026-09-14',
        validDays: 1,
      }),
    ).toBe('ORÇAMENTO 2026/112 · 14 SET 2026 · VÁLIDO 1 DIA');
    expect(
      quotePublicEyebrow({
        numberYear: 2026,
        numberSeq: 113,
        version: 2,
        issuedOn: '2026-12-24',
        validUntil: '2027-01-08',
      }),
    ).toBe('ORÇAMENTO 2026/113 · v2 · 24 DEZ 2026 · VÁLIDO ATÉ 08 JAN 2027');
    expect(
      contractPublicEyebrow({
        numberYear: 2026,
        numberSeq: 45,
        version: 1,
        quoteYear: 2026,
        quoteSeq: 113,
        quoteVersion: 2,
      }),
    ).toBe('CONTRATO 2026/045 · v1 · ORÇAMENTO 2026/113 (v2)');
  });

  it('totais e datas na tela', () => {
    const lines = quoteTotalLines({ totalOnceCents: 840_000, totalMonthlyCents: 290_000 });
    expect(plain(lines.total)).toBe('Total R$ 8.400,00');
    expect(plain(lines.monthly)).toBe('+ R$ 2.900,00/mês');
    expect(quoteTotalLines({ totalOnceCents: 100, totalMonthlyCents: 0 }).monthly).toBeNull();
    expect(calendarDateBr('2027-01-08')).toBe('08/01/2027');
    // 02:30 UTC de 24/12 é 23:30 de 23/12 em Recife (UTC−3).
    expect(agencyDateTimeBr(new Date('2026-12-24T02:30:00Z'))).toEqual({
      date: '23/12/2026',
      time: '23:30',
    });
  });
});
