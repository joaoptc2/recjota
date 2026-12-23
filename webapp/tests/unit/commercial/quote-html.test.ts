import { describe, expect, it } from 'vitest';
import { wrapBrandDocument } from '@/server/documents/brand-document';
import {
  BRAND_FOOTER_PREFIX,
  brandFooterHtml,
  brandFooterText,
  shortDocumentCode,
} from '@/server/documents/brand-footer';
import { sha256Hex } from '@/server/lib/crypto';
import {
  buildContractDocument,
  contractDocumentEyebrow,
} from '@/server/modules/commercial/documents/contract-html';
import {
  buildAcceptanceReceipt,
  buildEvidencePages,
} from '@/server/modules/commercial/documents/evidence-html';
import {
  buildQuoteDocument,
  QUOTE_TEMPLATE_VERSION,
  type QuoteDocumentItem,
  type QuoteDocumentSnapshot,
  quoteDocumentEyebrow,
} from '@/server/modules/commercial/documents/quote-html';
import { CONTRACT_TEMPLATE_VERSION } from '@/shared/rules/commercial/contract-clauses';
import { quoteDocumentSnapshot } from '../../helpers/quote-document';

function itemAt(snapshot: QuoteDocumentSnapshot, index: number): QuoteDocumentItem {
  const item = snapshot.items[index];
  if (item === undefined) {
    throw new Error(`o retrato de teste não tem o item ${index}`);
  }
  return item;
}

/** Nenhuma URL, script ou recurso externo: o fragmento é autocontido (G.6). */
function expectSelfContained(html: string): void {
  expect(html).not.toMatch(/https?:\/\//i);
  expect(html).not.toMatch(/<script/i);
  expect(html).not.toMatch(/\ssrc\s*=/i);
  expect(html).not.toMatch(/<link\b/i);
  expect(html).not.toMatch(/@import/i);
  expect(html).not.toMatch(/url\(\s*['"]?(?!data:)/i);
  expect(html).not.toMatch(/\son[a-z]+\s*=/i);
}

describe('documento do orçamento (orcamento-v1)', () => {
  it('traz o cabeçalho, as seções e as linhas de assinatura do wireframe', () => {
    const html = buildQuoteDocument(quoteDocumentSnapshot());
    expect(html.startsWith('<article class="rj-doc rj-doc-quote"')).toBe(true);
    expect(html).toContain(`data-template="${QUOTE_TEMPLATE_VERSION}"`);
    expect(html).toContain('ORÇAMENTO 2026/112 · 14 SET 2026 · VÁLIDO 15 DIAS');
    for (const expected of [
      'Contratante',
      'Clínica Sol',
      'Contratada',
      'RecJota Comunicação Ltda.',
      'Escopo e valores',
      'Produção',
      'Subtotal · Produção',
      'Gestão de Instagram',
      'Total',
      'Fee mensal',
      'vencimento todo dia 10',
      'Tributos estimados (informativo)',
      'Valores válidos até 29/09/2026.',
      'Plano de pagamento',
      'na entrega das fotos',
      'Condições',
      'Cancelamento',
      'Nome, cargo e data',
    ]) {
      expect(html, expected).toContain(expected);
    }
    expect(html.match(/Nome, cargo e data/g)).toHaveLength(2);
  });

  it('ficha da contratada: CNPJ formatado; sem CNPJ, nenhuma linha "CNPJ " vazia (o retrato não quebra)', () => {
    const withCnpj = buildQuoteDocument(quoteDocumentSnapshot());
    expect(withCnpj).toContain('CNPJ 12.345.678/0001-95');
    const base = quoteDocumentSnapshot();
    const blank = buildQuoteDocument(
      quoteDocumentSnapshot({
        contratante: { ...base.contratante, document: null },
        contratada: { ...base.contratada, document: '' },
      }),
    );
    expect(blank).toContain('RecJota Comunicação Ltda.');
    expect(blank).not.toContain('CNPJ');
    expectSelfContained(blank);
  });

  it('a partir da segunda versão o cabeçalho diz a versão; um dia no singular', () => {
    expect(
      quoteDocumentEyebrow({
        number: '2026/112',
        version: 2,
        issuedOn: '2026-09-14',
        validDays: 1,
      }),
    ).toBe('ORÇAMENTO 2026/112 · v2 · 14 SET 2026 · VÁLIDO 1 DIA');
  });

  it('o mesmo retrato dá os mesmos bytes e o mesmo SHA-256', () => {
    const first = buildQuoteDocument(quoteDocumentSnapshot());
    const second = buildQuoteDocument(structuredClone(quoteDocumentSnapshot()));
    expect(second).toBe(first);
    expect(sha256Hex(Buffer.from(second, 'utf8'))).toBe(sha256Hex(Buffer.from(first, 'utf8')));
    expect(wrapBrandDocument(first)).toBe(wrapBrandDocument(second));
    // Um centavo a mais muda o hash.
    const changed = quoteDocumentSnapshot();
    changed.items[0] = { ...itemAt(changed, 0), lineTotalCents: 500_001 };
    expect(sha256Hex(Buffer.from(buildQuoteDocument(changed), 'utf8'))).not.toBe(
      sha256Hex(Buffer.from(first, 'utf8')),
    );
  });

  it('escapa <script>, aspas e tira NUL e controles de direção de todo texto do usuário', () => {
    const hostile = 'Promo <script>alert("x")</script> \'aspas\' fim\u0000\u202Egnp.exe\u2066';
    const snapshot = quoteDocumentSnapshot({
      title: hostile,
      subtitle: hostile,
      contratante: { ...quoteDocumentSnapshot().contratante, name: hostile, tradeName: null },
      conditions: [{ key: 'pagamento', title: hostile, body: `${hostile}\nlinha 2` }],
      installments: [
        {
          label: hostile,
          amountCents: 1000,
          dueKind: 'on_delivery',
          dueDays: null,
          dueDate: null,
          milestoneLabel: hostile,
          methodHint: 'pix',
        },
      ],
    });
    snapshot.items[0] = {
      ...itemAt(snapshot, 0),
      name: hostile,
      description: hostile,
      groupLabel: hostile,
      unitLabel: hostile,
    };
    const html = buildQuoteDocument(snapshot);
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('"x"');
    expect(html).not.toContain("'aspas'");
    expect(html).not.toContain('\u0000');
    expect(html).not.toMatch(/[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/);
    expect(html).toContain(
      'Promo &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &#39;aspas&#39; fim',
    );
    expectSelfContained(html);
    // Mesmo com texto hostil, continua determinístico.
    expect(buildQuoteDocument(structuredClone(snapshot))).toBe(html);
  });

  it('sem URL externa no fragmento nem no invólucro do PDF (fontes e marca embutidas)', () => {
    const fragment = buildQuoteDocument(quoteDocumentSnapshot());
    expectSelfContained(fragment);
    const page = wrapBrandDocument(fragment, { title: 'Orçamento 2026/112' });
    expectSelfContained(page);
    expect(page).toContain("default-src 'none'");
    expect(page).toContain("@font-face{font-family:'Inter Tight'");
    expect(page).toContain('src:url(data:font/woff2;base64,');
    expect(page).toContain('<title>Orçamento 2026/112</title>');
    expect(page).toContain(fragment);
  });

  it('sem desconto não mostra Subtotal/Desconto; só mensal destaca o fee', () => {
    const snapshot = quoteDocumentSnapshot({
      items: [{ ...itemAt(quoteDocumentSnapshot(), 2), groupLabel: null }],
      discount: { kind: 'none', bps: 0, cents: 0 },
      totals: {
        subtotalCents: 0,
        discountTotalCents: 0,
        totalOnceCents: 0,
        totalMonthlyCents: 180_000,
      },
      estimatedTaxesBps: null,
      installments: [],
    });
    const html = buildQuoteDocument(snapshot);
    expect(html).not.toContain('Desconto');
    expect(html).not.toContain('Plano de pagamento');
    expect(html).not.toContain('Tributos estimados');
    expect(html).not.toContain('Subtotal ·');
    expect(html).toMatch(/<tr class="rj-doc-total"><td>Fee mensal<\/td>/);
  });
});

describe('rodapé e código curto', () => {
  it('rodapé com razão social e site em caixa alta, referência, código e páginas', () => {
    expect(BRAND_FOOTER_PREFIX).toBe('RECJOTA COMUNICAÇÃO LTDA. · RECJOTA.COM.BR');
    expect(brandFooterText({ reference: 'Orçamento 2026/112 v1', code: '3F2A-91C0' })).toContain(
      'RECJOTA COMUNICAÇÃO LTDA. · RECJOTA.COM.BR',
    );
    const footer = brandFooterHtml({ reference: '<b>2026/112</b>', code: '3F2A-91C0' });
    expect(footer).toContain('&lt;b&gt;2026/112&lt;/b&gt;');
    expect(footer).toContain('class="pageNumber"');
    expect(footer).toContain('class="totalPages"');
    expectSelfContained(footer);
  });

  it('código curto em grupos de 4, maiúsculo, a partir do SHA-256', () => {
    const sha = sha256Hex(Buffer.from('x'));
    expect(shortDocumentCode(sha)).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(shortDocumentCode(sha)).toBe(`${sha.slice(0, 4)}-${sha.slice(4, 8)}`.toUpperCase());
    expect(shortDocumentCode(sha, 3)).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
  });
});

describe('contrato, comprovante e evidências', () => {
  it('contrato: cabeçalho, sumário, cláusulas escapadas, sem cartório nem Lei 14.063', () => {
    const snapshot = quoteDocumentSnapshot();
    const html = buildContractDocument({
      templateVersion: CONTRACT_TEMPLATE_VERSION,
      number: '2026/031',
      version: 1,
      issuedOn: '2026-09-20',
      quoteNumber: '2026/112',
      quoteVersion: 1,
      title: 'Contrato de prestação de serviços',
      contratante: snapshot.contratante,
      contratada: snapshot.contratada,
      clauses: [
        { n: 1, title: 'Objeto', text: 'Fotos <script>x</script>' },
        { n: 2, title: 'Preço', text: 'R$ 5.580,00' },
      ],
    });
    expect(
      contractDocumentEyebrow({
        number: '2026/031',
        version: 1,
        quoteNumber: '2026/112',
        quoteVersion: 1,
        issuedOn: '2026-09-20',
      }),
    ).toBe('CONTRATO 2026/031 · v1 · ORÇAMENTO 2026/112 (v1) · 20 SET 2026');
    expect(html).toContain('Cláusula 1');
    expect(html).toContain('href="#clausula-1"');
    expect(html).toContain('Fotos &lt;script&gt;x&lt;/script&gt;');
    expect(html).not.toMatch(/cart[óo]rio/i);
    expect(html).not.toContain('14.063');
    expectSelfContained(html);
  });

  it('comprovante do aceite e evidências mascaram documento e e-mail e citam a MP 2.200-2', () => {
    const receipt = buildAcceptanceReceipt({
      quoteNumber: '2026/112',
      version: 1,
      channel: 'link',
      acceptedAt: new Date('2026-09-15T13:05:00Z'),
      signerName: 'Ana Souza',
      signerDocument: '52998224725',
      signerRole: 'Sócia-administradora',
      represents: 'Clínica Sol Ltda.',
      signerEmail: 'ana@clinica.test',
      emailVerified: true,
      ip: '203.0.113.9',
      contentSha256: 'a'.repeat(64),
      reported: null,
    });
    expect(receipt).toContain('Aceito eletronicamente em');
    expect(receipt).not.toContain('52998224725');
    expect(receipt).not.toContain('ana@clinica.test');
    expect(receipt).toContain('2.200-2/2001');
    expect(receipt).not.toMatch(/cart[óo]rio/i);
    expectSelfContained(receipt);

    const evidence = buildEvidencePages({
      contractNumber: '2026/031',
      version: 1,
      quoteNumber: '2026/112',
      quoteVersion: 1,
      verificationCode: '3F2A-91C0-77AB-0D1E',
      contentSha256: 'b'.repeat(64),
      versionPdfSha256: null,
      signers: [
        {
          party: 'contratante',
          name: 'Ana <b>Souza</b>',
          document: '52998224725',
          roleTitle: 'Sócia-administradora',
          email: 'ana@clinica.test',
          signedAt: new Date('2026-09-21T12:00:00Z'),
          emailVerifiedAt: new Date('2026-09-21T11:58:00Z'),
          ip: '203.0.113.9',
          userAgent: 'Mozilla/5.0',
          eventHash: 'c'.repeat(64),
        },
      ],
      events: [
        {
          seq: 1,
          type: 'contract.signer_signed',
          actorLabel: 'Ana Souza',
          occurredAt: new Date('2026-09-21T12:00:00Z'),
          hash: 'c'.repeat(64),
        },
      ],
      chainIntact: true,
      verifyAddress: 'app.recjota.com.br/verificar',
    });
    expect(evidence).toContain('EVIDÊNCIAS DA ASSINATURA ELETRÔNICA');
    expect(evidence).toContain('Ana &lt;b&gt;Souza&lt;/b&gt;');
    expect(evidence).toContain('Contrato assinado por um signatário');
    expect(evidence).not.toContain('52998224725');
    expect(evidence).not.toContain('ana@clinica.test');
    expect(evidence).toContain('2.200-2/2001');
    expect(evidence).not.toMatch(/cart[óo]rio/i);
    expectSelfContained(evidence);
  });
});
