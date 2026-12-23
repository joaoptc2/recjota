import { BillingKind } from '../../enums/billing-kind';
import { ServiceUnit } from '../../enums/service-unit';
import { formatBrl } from '../money';
import { defaultLicenseTerms, type LicenseTerms } from './license';

/**
 * Catálogo de serviços da agência (ESPEC-FASES-2-4, G.1 E1 e G.2.1, item 3): o "Usar catálogo
 * sugerido" e os rótulos das listas. Código puro.
 *
 * O catálogo sugerido entra com preço R$ 0,00 de propósito: a ESPEC não dá preços e inventar um
 * valor de mercado faria o orçamento sair com um preço que a agência não escolheu. A tela avisa
 * para conferir os preços (`COMMERCIAL_SCREEN_MESSAGES.catalog.seeded`). As descrições dizem o que
 * o serviço inclui sem prometer quantidade nem prazo: o bloqueio do envio só exige que exista
 * descrição, e a agência ajusta a sua.
 */

export interface SuggestedCatalogItem {
  name: string;
  description: string;
  unit: ServiceUnit;
  unitLabel: string | null;
  defaultPriceCents: number;
  billing: BillingKind;
  includedRevisionRounds: number | null;
  deliveryBusinessDays: number | null;
  licenseDefaults: LicenseTerms | null;
}

function item(
  name: string,
  unit: ServiceUnit,
  description: string,
  extra: Partial<SuggestedCatalogItem> = {},
): SuggestedCatalogItem {
  return {
    name,
    description,
    unit,
    unitLabel: null,
    defaultPriceCents: 0,
    billing: BillingKind.Once,
    includedRevisionRounds: null,
    deliveryBusinessDays: null,
    licenseDefaults: null,
    ...extra,
  };
}

/** Os sete serviços do "Usar catálogo sugerido" (G.2.1), nesta ordem. */
export function suggestedCatalog(): SuggestedCatalogItem[] {
  return [
    item(
      'Diária de foto',
      ServiceUnit.Diaria,
      'Até 8 horas de captação de fotos no mesmo dia, no local combinado.',
    ),
    item(
      'Meia-diária',
      ServiceUnit.MeiaDiaria,
      'Até 4 horas de captação de fotos no mesmo período, no local combinado.',
    ),
    item(
      'Reels editado (até 1min30)',
      ServiceUnit.VideoEditado,
      'Edição de um vídeo vertical de até 1min30 para Reels, com legendas e trilha.',
    ),
    item(
      'Foto tratada',
      ServiceUnit.FotoTratada,
      'Tratamento de cor e luz de uma foto escolhida, entregue em alta resolução.',
    ),
    item(
      'Pacote mensal de social',
      ServiceUnit.PacoteMensal,
      'Planejamento, criação e publicação dos posts do mês nas redes do cliente.',
      { billing: BillingKind.Monthly },
    ),
    item(
      'Deslocamento (km)',
      ServiceUnit.Km,
      'Quilômetro rodado até o local da captação, contando ida e volta.',
    ),
    item(
      'Licença de uso de imagem',
      ServiceUnit.LicencaUso,
      'Licença de uso das fotos e dos vídeos entregues, nas condições descritas neste item.',
      { licenseDefaults: defaultLicenseTerms() },
    ),
  ];
}

/** Nome comparado sem diferença de maiúsculas e espaços (o índice único usa `lower(name)`). */
export function catalogNameKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
}

/**
 * Os serviços sugeridos que ainda faltam no catálogo ativo (pelo nome): o "Usar catálogo
 * sugerido" é idempotente e não cria duplicata de quem já cadastrou "Diária de foto".
 */
export function missingSuggestedItems(existingNames: readonly string[]): SuggestedCatalogItem[] {
  const taken = new Set(existingNames.map(catalogNameKey));
  return suggestedCatalog().filter((candidate) => !taken.has(catalogNameKey(candidate.name)));
}

/** Unidade como a lista mostra: "Diária", ou o rótulo livre quando a unidade é "Outro". */
export function catalogUnitLabel(unit: ServiceUnit, unitLabel: string | null): string {
  const custom = unitLabel?.trim() ?? '';
  return unit === ServiceUnit.Outro && custom !== '' ? custom : ServiceUnit.label(unit);
}

/** "R$ 2.500,00 por diária" / "R$ 2.900,00 por mês" (o preço padrão do serviço na lista). */
export function catalogPriceLabel(item: {
  defaultPriceCents: number;
  billing: BillingKind;
  unit: ServiceUnit;
  unitLabel: string | null;
}): string {
  const price = formatBrl(item.defaultPriceCents);
  if (item.billing === BillingKind.Monthly) {
    return `${price} por mês`;
  }
  return `${price} por ${catalogUnitLabel(item.unit, item.unitLabel).toLocaleLowerCase('pt-BR')}`;
}

/** Detalhes curtos do serviço: rodadas e prazo, quando informados. */
export function catalogDetailsLabel(item: {
  includedRevisionRounds: number | null;
  deliveryBusinessDays: number | null;
}): string | null {
  const parts: string[] = [];
  if (item.includedRevisionRounds !== null) {
    parts.push(
      item.includedRevisionRounds === 1
        ? '1 rodada de revisão'
        : `${item.includedRevisionRounds} rodadas de revisão`,
    );
  }
  if (item.deliveryBusinessDays !== null) {
    parts.push(
      item.deliveryBusinessDays === 1
        ? 'entrega em 1 dia útil'
        : `entrega em ${item.deliveryBusinessDays} dias úteis`,
    );
  }
  return parts.length === 0 ? null : parts.join(' · ');
}
