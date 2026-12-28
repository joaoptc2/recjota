import { describe, expect, it } from 'vitest';
import { BillingKind, LeadStatus, QuoteStatus, ServiceUnit } from '@/shared/enums';
import {
  catalogDetailsLabel,
  catalogNameKey,
  catalogPriceLabel,
  catalogUnitLabel,
  missingSuggestedItems,
  suggestedCatalog,
} from '@/shared/rules/commercial/catalog';
import {
  hubStatusValue,
  likePattern,
  parseCatalogFilter,
  parseContractFilter,
  parseDocumentNumberSearch,
  parseHubSearch,
  parseLeadFilter,
  parseQuoteFilter,
} from '@/shared/rules/commercial/hub';
import {
  leadConversionDefaults,
  leadDisplayName,
  leadLabel,
} from '@/shared/rules/commercial/leads';
import { defaultLicenseTerms } from '@/shared/rules/commercial/license';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { nextNumberOf, nextNumberProblem } from '@/shared/rules/commercial/next-number';
import { COMMERCIAL_SCREEN_MESSAGES } from '@/shared/rules/commercial/screens';
import { formatBrl } from '@/shared/rules/money';

/**
 * Regras puras do passo C4/C10a (ESPEC-FASES-2-4, G.2.1 a G.2.3 e G.6): catálogo sugerido,
 * "próximo número" que só aumenta, dados pré-preenchidos da conversão do contato e filtros do hub.
 */

describe('catálogo sugerido e rótulos do serviço', () => {
  it('tem os sete serviços de G.2.1, com preço zero, e a licença recomendada só na "Licença de uso"', () => {
    const names = suggestedCatalog().map((item) => item.name);
    expect(names).toEqual([
      'Diária de foto',
      'Meia-diária',
      'Reels editado (até 1min30)',
      'Foto tratada',
      'Pacote mensal de social',
      'Deslocamento (km)',
      'Licença de uso de imagem',
    ]);
    for (const item of suggestedCatalog()) {
      expect(item.defaultPriceCents).toBe(0);
      expect(item.description?.length ?? 0).toBeGreaterThan(10);
      expect(item.licenseDefaults ?? null).toEqual(
        item.unit === ServiceUnit.LicencaUso ? defaultLicenseTerms() : null,
      );
    }
    expect(suggestedCatalog().find((item) => item.unit === ServiceUnit.PacoteMensal)?.billing).toBe(
      BillingKind.Monthly,
    );
  });

  it('o que falta compara o nome sem maiúsculas nem espaços extras', () => {
    expect(catalogNameKey('  Diária   de FOTO ')).toBe('diária de foto');
    const missing = missingSuggestedItems(['DIÁRIA DE FOTO', 'foto tratada']).map((i) => i.name);
    expect(missing).not.toContain('Diária de foto');
    expect(missing).not.toContain('Foto tratada');
    expect(missing).toHaveLength(5);
    expect(missingSuggestedItems(suggestedCatalog().map((item) => item.name))).toEqual([]);
  });

  it('unidade, preço e detalhes como a lista mostra', () => {
    expect(catalogUnitLabel(ServiceUnit.Diaria, 'ignorado')).toBe('Diária');
    expect(catalogUnitLabel(ServiceUnit.Outro, 'voo de drone')).toBe('voo de drone');
    expect(catalogUnitLabel(ServiceUnit.Outro, '   ')).toBe('Outro');
    expect(
      catalogPriceLabel({
        defaultPriceCents: 250_000,
        billing: BillingKind.Once,
        unit: ServiceUnit.Diaria,
        unitLabel: null,
      }),
    ).toBe(`${formatBrl(250_000)} por diária`);
    expect(
      catalogPriceLabel({
        defaultPriceCents: 290_000,
        billing: BillingKind.Monthly,
        unit: ServiceUnit.PacoteMensal,
        unitLabel: null,
      }),
    ).toBe(`${formatBrl(290_000)} por mês`);
    expect(
      catalogDetailsLabel({ includedRevisionRounds: 1, deliveryBusinessDays: null }),
    ).toContain('1 rodada de revisão');
    expect(
      catalogDetailsLabel({ includedRevisionRounds: null, deliveryBusinessDays: null }),
    ).toBeNull();
  });
});

describe('próximo número (só aumenta)', () => {
  it('é o seguinte ao maior entre o documento gravado e o contador', () => {
    expect(nextNumberOf({ highestUsed: null, lastValue: null })).toBe(1);
    expect(nextNumberOf({ highestUsed: 112, lastValue: 100 })).toBe(113);
    expect(nextNumberOf({ highestUsed: 112, lastValue: 119 })).toBe(120);
  });

  it('igual ou maior vale; menor volta com o texto da tela (documento ou contador)', () => {
    const state = { highestUsed: 112, lastValue: null };
    expect(nextNumberProblem({ scope: 'quote', year: 2026, requested: 113, state })).toBeNull();
    expect(nextNumberProblem({ scope: 'quote', year: 2026, requested: 500, state })).toBeNull();
    expect(nextNumberProblem({ scope: 'quote', year: 2026, requested: 100, state })).toBe(
      COMMERCIAL_MESSAGES.settings.numberCannotGoBack('2026/112', 113),
    );
    expect(
      nextNumberProblem({
        scope: 'contract',
        year: 2026,
        requested: 1,
        state: { highestUsed: 45, lastValue: 10 },
      }),
    ).toBe(COMMERCIAL_MESSAGES.settings.contractNumberCannotGoBack('2026/045', 46));
    const counter = nextNumberProblem({
      scope: 'quote',
      year: 2026,
      requested: 115,
      state: { highestUsed: 112, lastValue: 119 },
    });
    expect(counter).toContain('Use 120 ou mais');
    expect(counter).not.toContain('2026/119 já existe');
  });
});

describe('contato que vira cliente', () => {
  const lead = { contactName: 'Dr. Paulo Lima', organizationName: 'Clínica Sol', document: null };

  it('sem aceite: nome da clínica, sem razão social, fuso da agência', () => {
    expect(
      leadConversionDefaults({ lead, contratante: null, defaultTimezone: 'America/Recife' }),
    ).toEqual({
      name: 'Clínica Sol',
      legalName: '',
      document: '',
      timezone: 'America/Recife',
    });
  });

  it('com o contratante do aceite: nome fantasia, razão social e CNPJ formatado', () => {
    expect(
      leadConversionDefaults({
        lead,
        contratante: {
          kind: 'cnpj',
          name: 'Clínica Sol Ltda',
          tradeName: 'Sol',
          document: '11222333000181',
        },
        defaultTimezone: 'America/Recife',
      }),
    ).toEqual({
      name: 'Sol',
      legalName: 'Clínica Sol Ltda',
      document: '11.222.333/0001-81',
      timezone: 'America/Recife',
    });
  });

  it('o documento do contato vale sem aceite; CNPJ usa a clínica como razão social', () => {
    const result = leadConversionDefaults({
      lead: { ...lead, document: '11222333000181' },
      contratante: null,
      defaultTimezone: 'UTC',
    });
    expect(result.document).toBe('11.222.333/0001-81');
    expect(result.legalName).toBe('');
    expect(leadDisplayName({ contactName: 'Ana', organizationName: '  ' })).toBe('Ana');
    expect(leadLabel({ contactName: 'Ana', organizationName: 'Ana' })).toBe('Ana');
    expect(leadLabel(lead)).toBe('Dr. Paulo Lima · Clínica Sol');
  });
});

describe('filtros e busca do hub', () => {
  it('cada aba entende os seus valores; desconhecido vira "sem filtro"', () => {
    expect(parseQuoteFilter('aguardando-aceite')).toEqual({
      kind: 'status',
      status: QuoteStatus.Sent,
    });
    expect(parseQuoteFilter('vencem-em-3-dias')).toEqual({ kind: 'expiring-soon' });
    expect(parseQuoteFilter('qualquer')).toEqual({ kind: 'all' });
    expect(parseContractFilter('falta-a-sua-assinatura')).toEqual({ kind: 'mine-to-sign' });
    expect(parseLeadFilter(undefined)).toEqual({ kind: 'status', status: LeadStatus.Open });
    expect(parseLeadFilter('todos')).toEqual({ kind: 'all' });
    expect(parseCatalogFilter('ARQUIVADOS')).toEqual({ kind: 'archived' });
    expect(hubStatusValue('orcamentos', 'aceito')).toBe('aceito');
    expect(hubStatusValue('catalogo', 'aceito')).toBe('');
  });

  it('busca aparada, sem controles e limitada; número com ou sem ano; LIKE escapado', () => {
    expect(parseHubSearch('  clínica\u0000  sol\n')).toBe('clínica sol');
    expect(parseHubSearch('   ')).toBeNull();
    expect(parseHubSearch('x'.repeat(200))?.length).toBe(80);
    expect(parseDocumentNumberSearch('2026/113')).toEqual({ year: 2026, seq: 113 });
    expect(parseDocumentNumberSearch('0113')).toEqual({ year: null, seq: 113 });
    expect(parseDocumentNumberSearch('clínica')).toBeNull();
    expect(likePattern('100%_a\\b')).toBe('%100\\%\\_a\\\\b%');
  });
});

describe('textos das telas do comercial', () => {
  it('o pedido do gestor não promete aviso que o sistema não manda', () => {
    expect(COMMERCIAL_SCREEN_MESSAGES.leads.requestSent).not.toContain('você recebe um aviso');
  });

  it('vazios dizem o próximo passo', () => {
    expect(COMMERCIAL_SCREEN_MESSAGES.hub.quotesEmpty).toMatch(/catálogo|contatos/);
    expect(COMMERCIAL_SCREEN_MESSAGES.hub.contractsEmpty).toMatch(/orçamento aceito/);
    expect(COMMERCIAL_MESSAGES.catalog.empty).toMatch(/Cadastre/);
    expect(COMMERCIAL_MESSAGES.leads.empty).toMatch(/Cadastre/);
  });
});
