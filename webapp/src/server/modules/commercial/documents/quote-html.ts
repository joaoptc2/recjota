import 'server-only';
import type { BillingKind } from '@/shared/enums/billing-kind';
import type { InstallmentDueKind } from '@/shared/enums/installment-due-kind';
import { PaymentMethodHint } from '@/shared/enums/payment-method-hint';
import type { QuoteDiscountKind } from '@/shared/enums/quote-discount-kind';
import { ServiceUnit } from '@/shared/enums/service-unit';
import type { QuoteCondition } from '@/shared/rules/commercial/conditions';
import type { ContratadaSnapshot, PartySnapshot } from '@/shared/rules/commercial/party';
import { documentHeaderDate } from '@/shared/rules/document-number';
import { formatBps, formatBrl, formatQuantityMilli } from '@/shared/rules/money';
import {
  contratadaHtml,
  contratanteHtml,
  DOC_BASE_CSS,
  dateBr,
  docMultiline,
  docText,
  installmentDueText,
} from './parts';

/**
 * O documento do orçamento (modelo `orcamento-v1`; ESPEC-FASES-2-4, G.1 E3 e G.6; passo C3).
 * `buildQuoteDocument(snapshot)` é **puro e determinístico**: o mesmo retrato dá os mesmos bytes, e
 * é esse HTML (`<article class="rj-doc">…</article>`) que o envio guarda em `document_html`, com o
 * SHA-256 dos bytes UTF-8 em `content_sha256`. A página do link, o portal, a prévia do "Revisar e
 * enviar" e o PDF (pelo `wrapBrandDocument`) mostram o mesmo fragmento.
 *
 * Sem script, sem URL, sem imagem externa; todo texto do usuário limpo (NUL e controles de direção
 * fora) e escapado. `<style>` com escopo em `.rj-doc`: cartões até 640 px e tabela acima.
 *
 * Layout (wireframe "PDF A4 (orçamento)"): cabeçalho "ORÇAMENTO 2026/112 · 14 SET 2026 · VÁLIDO 15
 * DIAS" (o símbolo e "RECJOTA" vêm do invólucro), título e subtítulo, Contratante e Contratada,
 * "Escopo e valores" (Item / Qtd. / Unitário / Total, com subtotal por grupo), totais (Desconto,
 * Total, Fee mensal, Tributos estimados só informativo), plano de pagamento, "Condições" em duas
 * colunas e as linhas de assinatura "Nome, cargo e data".
 */

export const QUOTE_TEMPLATE_VERSION = 'orcamento-v1' as const;

export interface QuoteDocumentItem {
  groupLabel: string | null;
  name: string;
  description: string;
  unit: ServiceUnit;
  /** Rótulo próprio da unidade ("diária de 8 h"); sem ele, o rótulo do enum. */
  unitLabel: string | null;
  quantityMilli: number;
  unitPriceCents: number;
  lineTotalCents: number;
  billing: BillingKind;
  /** Itens mensais: por quantos meses (informativo). */
  months: number | null;
}

export interface QuoteDocumentInstallment {
  label: string;
  amountCents: number;
  dueKind: InstallmentDueKind;
  dueDays: number | null;
  dueDate: string | null;
  milestoneLabel: string | null;
  methodHint: PaymentMethodHint;
}

/** O retrato congelado do orçamento (o `snapshot jsonb` da versão). */
export interface QuoteDocumentSnapshot {
  templateVersion: typeof QUOTE_TEMPLATE_VERSION;
  /** "2026/112" (`formatDocumentNumber`). */
  number: string;
  version: number;
  /** `AAAA-MM-DD` (data da agência no envio). */
  issuedOn: string;
  /** `AAAA-MM-DD`. */
  validUntil: string;
  validDays: number;
  title: string;
  subtitle: string | null;
  contratante: PartySnapshot;
  contratada: ContratadaSnapshot;
  items: QuoteDocumentItem[];
  discount: { kind: QuoteDiscountKind; bps: number; cents: number };
  totals: {
    subtotalCents: number;
    discountTotalCents: number;
    totalOnceCents: number;
    totalMonthlyCents: number;
  };
  /** Dia do vencimento do fee mensal (1–28). */
  monthlyDueDay: number | null;
  /** Tributos estimados em pontos-base (só informativo). */
  estimatedTaxesBps: number | null;
  installments: QuoteDocumentInstallment[];
  conditions: QuoteCondition[];
}

const QUOTE_CSS = [
  DOC_BASE_CSS,
  '.rj-doc-quote .rj-doc-item-name{font-weight:600;}',
  '.rj-doc-quote .rj-doc-item-desc{margin-top:2pt;color:var(--rj-doc-muted,#555555);white-space:pre-line;}',
  '.rj-doc-quote .rj-doc-group th{padding-top:10pt;}',
  '.rj-doc-quote .rj-doc-subtotal td{font-weight:600;}',
  '.rj-doc-quote .rj-doc-totals{margin-top:10pt;margin-left:auto;width:60%;min-width:240px;break-inside:avoid;}',
  '.rj-doc-quote .rj-doc-totals td{border-bottom:0;padding:2pt 6pt;}',
  '.rj-doc-quote .rj-doc-totals td:first-child{white-space:nowrap;padding-right:12pt;}',
  '.rj-doc-quote .rj-doc-total td{font-family:var(--rj-doc-font-title,"Inter Tight",Inter,system-ui,sans-serif);' +
    'font-size:13pt;font-weight:700;border-top:1px solid var(--rj-doc-rule,#0A0A0A);padding-top:5pt;}',
  '.rj-doc-quote .rj-doc-valid{margin-top:6pt;text-align:right;}',
  '.rj-doc-quote .rj-doc-plan li{margin:2pt 0;}',
  '.rj-doc-quote .rj-doc-plan{margin:0;padding-left:14pt;}',
  '.rj-doc-quote .rj-doc-conditions{columns:2;column-gap:18pt;}',
  '.rj-doc-quote .rj-doc-condition{break-inside:avoid;margin-bottom:8pt;}',
  '.rj-doc-quote .rj-doc-condition h3{font-size:9.5pt;font-weight:700;margin-bottom:2pt;}',
  '@media (max-width:640px){' +
    '.rj-doc-quote .rj-doc-totals{width:100%;min-width:0;}' +
    '.rj-doc-quote .rj-doc-totals tr{display:flex;justify-content:space-between;gap:8pt;}' +
    '.rj-doc-quote .rj-doc-totals td,.rj-doc-quote .rj-doc-totals td:first-child{display:block;width:auto;white-space:normal;padding-right:0;}' +
    '.rj-doc-quote .rj-doc-conditions{columns:1;}' +
    '.rj-doc-quote .rj-doc-valid{text-align:left;}' +
    '}',
].join('\n');

/** "ORÇAMENTO 2026/112 · 14 SET 2026 · VÁLIDO 15 DIAS" (com "· v2" a partir da segunda versão). */
export function quoteDocumentEyebrow(
  snapshot: Pick<QuoteDocumentSnapshot, 'number' | 'version' | 'issuedOn' | 'validDays'>,
): string {
  const parts = [`ORÇAMENTO ${snapshot.number}`];
  if (snapshot.version > 1) {
    parts.push(`v${snapshot.version}`);
  }
  parts.push(documentHeaderDate(snapshot.issuedOn));
  parts.push(`VÁLIDO ${snapshot.validDays} ${snapshot.validDays === 1 ? 'DIA' : 'DIAS'}`);
  return parts.join(' · ');
}

function money(cents: number, billing: BillingKind): string {
  return billing === 'monthly' ? `${formatBrl(cents)}/mês` : formatBrl(cents);
}

function unitText(item: QuoteDocumentItem): string {
  const custom = item.unitLabel?.trim() ?? '';
  return custom !== '' ? custom : ServiceUnit.label(item.unit);
}

function itemRow(item: QuoteDocumentItem): string {
  const notes: string[] = [];
  if (item.billing === 'monthly') {
    notes.push(
      item.months !== null && item.months > 0
        ? `Mensal, por ${item.months} ${item.months === 1 ? 'mês' : 'meses'}`
        : 'Mensal',
    );
  }
  const description = docMultiline(item.description);
  const noteText = notes.length === 0 ? '' : docText(notes.join(' · '));
  const desc = [description, noteText].filter((part) => part !== '').join('\n');
  return [
    '<tr>',
    `<td data-label="Item"><p class="rj-doc-item-name">${docText(item.name)}</p>` +
      (desc === '' ? '' : `<p class="rj-doc-item-desc">${desc}</p>`) +
      '</td>',
    `<td class="rj-doc-num" data-label="Qtd.">${docText(formatQuantityMilli(item.quantityMilli))} ` +
      `<span class="rj-doc-muted">${docText(unitText(item))}</span></td>`,
    `<td class="rj-doc-num" data-label="Unitário">${docText(money(item.unitPriceCents, item.billing))}</td>`,
    `<td class="rj-doc-num" data-label="Total">${docText(money(item.lineTotalCents, item.billing))}</td>`,
    '</tr>',
  ].join('');
}

interface ItemGroup {
  label: string | null;
  items: QuoteDocumentItem[];
}

/** Grupos na ordem em que aparecem (itens sem grupo formam o grupo `null`). */
function groupItems(items: readonly QuoteDocumentItem[]): ItemGroup[] {
  const groups: ItemGroup[] = [];
  const byLabel = new Map<string, ItemGroup>();
  for (const item of items) {
    const label = item.groupLabel === null ? '' : item.groupLabel.trim();
    let group = byLabel.get(label);
    if (group === undefined) {
      group = { label: label === '' ? null : label, items: [] };
      byLabel.set(label, group);
      groups.push(group);
    }
    group.items.push(item);
  }
  return groups;
}

function sumOf(items: readonly QuoteDocumentItem[], billing: BillingKind): number {
  return items
    .filter((item) => item.billing === billing)
    .reduce((sum, item) => sum + item.lineTotalCents, 0);
}

function groupSubtotal(group: ItemGroup): string {
  const once = sumOf(group.items, 'once');
  const monthly = sumOf(group.items, 'monthly');
  const values = [
    once > 0 || monthly === 0 ? formatBrl(once) : null,
    monthly > 0 ? `${formatBrl(monthly)}/mês` : null,
  ].filter((value): value is string => value !== null);
  return (
    '<tr class="rj-doc-subtotal">' +
    `<td colspan="3">Subtotal · ${docText(group.label ?? 'Outros itens')}</td>` +
    `<td class="rj-doc-num" data-label="Subtotal">${docText(values.join(' + '))}</td>` +
    '</tr>'
  );
}

function itemsTable(items: readonly QuoteDocumentItem[]): string {
  const groups = groupItems(items);
  const grouped = groups.some((group) => group.label !== null);
  const body: string[] = [];
  for (const group of groups) {
    if (grouped) {
      body.push(
        `<tr class="rj-doc-group"><th colspan="4" scope="colgroup" class="rj-doc-label">${docText(group.label ?? 'Outros itens')}</th></tr>`,
      );
    }
    for (const item of group.items) {
      body.push(itemRow(item));
    }
    if (grouped) {
      body.push(groupSubtotal(group));
    }
  }
  return [
    '<table class="rj-doc-table rj-doc-items">',
    '<thead><tr><th scope="col">Item</th><th scope="col" class="rj-doc-num">Qtd.</th>' +
      '<th scope="col" class="rj-doc-num">Unitário</th><th scope="col" class="rj-doc-num">Total</th></tr></thead>',
    `<tbody>\n${body.join('\n')}\n</tbody>`,
    '</table>',
  ].join('\n');
}

function totalsTable(snapshot: QuoteDocumentSnapshot): string {
  const { totals } = snapshot;
  const rows: string[] = [];
  const row = (label: string, value: string, className = ''): string =>
    `<tr${className === '' ? '' : ` class="${className}"`}><td>${docText(label)}</td>` +
    `<td class="rj-doc-num">${docText(value)}</td></tr>`;
  if (totals.discountTotalCents > 0) {
    rows.push(row('Subtotal', formatBrl(totals.subtotalCents)));
    const discountLabel =
      snapshot.discount.kind === 'percent' && snapshot.discount.bps > 0
        ? `Desconto (${formatBps(snapshot.discount.bps)})`
        : 'Desconto';
    rows.push(row(discountLabel, `-${formatBrl(totals.discountTotalCents)}`));
  }
  if (totals.subtotalCents > 0 || totals.totalMonthlyCents === 0) {
    rows.push(row('Total', formatBrl(totals.totalOnceCents), 'rj-doc-total'));
  }
  if (totals.totalMonthlyCents > 0) {
    const due =
      snapshot.monthlyDueDay === null ? '' : ` · vencimento todo dia ${snapshot.monthlyDueDay}`;
    rows.push(
      row(
        'Fee mensal',
        `${formatBrl(totals.totalMonthlyCents)}/mês${due}`,
        totals.subtotalCents > 0 ? '' : 'rj-doc-total',
      ),
    );
  }
  if (snapshot.estimatedTaxesBps !== null && snapshot.estimatedTaxesBps > 0) {
    rows.push(row('Tributos estimados (informativo)', formatBps(snapshot.estimatedTaxesBps)));
  }
  return [
    '<table class="rj-doc-table rj-doc-totals">',
    `<tbody>\n${rows.join('\n')}\n</tbody>`,
    '</table>',
    `<p class="rj-doc-valid rj-doc-muted">Valores válidos até ${docText(dateBr(snapshot.validUntil))}.</p>`,
  ].join('\n');
}

function paymentPlan(installments: readonly QuoteDocumentInstallment[]): string {
  if (installments.length === 0) {
    return '';
  }
  const items = installments.map((installment) => {
    const method = PaymentMethodHint.label(installment.methodHint);
    return (
      `<li><strong>${docText(installment.label)}</strong>: ${docText(formatBrl(installment.amountCents))}, ` +
      `${docText(installmentDueText(installment))} <span class="rj-doc-muted">(${docText(method)})</span></li>`
    );
  });
  return [
    '<section class="rj-doc-section" aria-label="Plano de pagamento">',
    '<h2>Plano de pagamento</h2>',
    `<ul class="rj-doc-plan">\n${items.join('\n')}\n</ul>`,
    '</section>',
  ].join('\n');
}

function conditionsSection(conditions: readonly QuoteCondition[]): string {
  const blocks = conditions
    .filter((condition) => docText(condition.title) !== '' || docMultiline(condition.body) !== '')
    .map(
      (condition) =>
        '<div class="rj-doc-condition">' +
        `<h3>${docText(condition.title)}</h3>` +
        `<p class="rj-doc-pre">${docMultiline(condition.body)}</p>` +
        '</div>',
    );
  return [
    '<section class="rj-doc-section" aria-label="Condições">',
    '<h2>Condições</h2>',
    `<div class="rj-doc-conditions">\n${blocks.join('\n')}\n</div>`,
    '</section>',
  ].join('\n');
}

function signatures(): string {
  const block = (party: string): string =>
    '<div class="rj-doc-signature">' +
    `<p class="rj-doc-signature-line">${party}</p>` +
    '<p class="rj-doc-muted">Nome, cargo e data</p>' +
    '</div>';
  return `<section class="rj-doc-signatures" aria-label="Assinaturas">${block('Contratante')}${block('RecJota')}</section>`;
}

/** O fragmento do orçamento (o que o envio guarda e o hash cobre). */
export function buildQuoteDocument(snapshot: QuoteDocumentSnapshot): string {
  const subtitle = docText(snapshot.subtitle);
  return [
    `<article class="rj-doc rj-doc-quote" data-template="${QUOTE_TEMPLATE_VERSION}">`,
    `<style>\n${QUOTE_CSS}\n</style>`,
    `<p class="rj-doc-eyebrow">${docText(quoteDocumentEyebrow(snapshot))}</p>`,
    `<h1 class="rj-doc-title">${docText(snapshot.title)}</h1>`,
    subtitle === '' ? '' : `<p class="rj-doc-subtitle">${subtitle}</p>`,
    '<div class="rj-doc-parties">',
    contratanteHtml(snapshot.contratante),
    contratadaHtml(snapshot.contratada),
    '</div>',
    '<section class="rj-doc-section" aria-label="Escopo e valores">',
    '<h2>Escopo e valores</h2>',
    itemsTable(snapshot.items),
    totalsTable(snapshot),
    '</section>',
    paymentPlan(snapshot.installments),
    conditionsSection(snapshot.conditions),
    signatures(),
    '</article>',
  ]
    .filter((line) => line !== '')
    .join('\n');
}
