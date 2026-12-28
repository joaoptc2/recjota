import 'server-only';
import { escapeHtml } from '@/server/modules/reports/html';
import type { InstallmentDueKind } from '@/shared/enums/installment-due-kind';
import type { ContratadaSnapshot, PartySnapshot } from '@/shared/rules/commercial/party';
import { partyDisplayName, partyDocumentLabel } from '@/shared/rules/commercial/party';
import { cleanMultilineText, cleanSingleLineText } from '@/shared/rules/text';

/**
 * Peças comuns dos documentos comerciais (orçamento, contrato, evidências; ESPEC-FASES-2-4, A.7 e
 * G.6; passo C3). Código puro e determinístico: nenhum relógio, nenhum sorteio, nenhuma URL. Todo
 * texto vindo do usuário passa por `cleanSingleLineText`/`cleanMultilineText` (sem NUL, sem
 * controles de direção do Unicode) e depois por `escapeHtml`.
 */

/** Texto de uma linha, limpo e escapado. */
export function docText(value: string | null | undefined): string {
  return escapeHtml(cleanSingleLineText(value ?? '').trim());
}

/** Texto de várias linhas, limpo e escapado (as quebras ficam; o CSS usa `white-space: pre-line`). */
export function docMultiline(value: string | null | undefined): string {
  return escapeHtml(cleanMultilineText(value ?? '').trim());
}

/** "14/09/2026" a partir de `AAAA-MM-DD`. */
export function dateBr(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (match === null) {
    throw new RangeError(`"${date}" não é uma data AAAA-MM-DD.`);
  }
  return `${match[3]}/${match[2]}/${match[1]}`;
}

/** Vencimento de uma parcela em texto: "no aceite", "15 dias após o aceite", "em 10/10/2026", "na entrega final". */
export function installmentDueText(installment: {
  dueKind: InstallmentDueKind;
  dueDays: number | null;
  dueDate: string | null;
  milestoneLabel: string | null;
}): string {
  switch (installment.dueKind) {
    case 'on_acceptance':
      return 'no aceite';
    case 'days_after_acceptance': {
      const days = installment.dueDays ?? 0;
      return `${days} ${days === 1 ? 'dia' : 'dias'} após o aceite`;
    }
    case 'fixed_date':
      return installment.dueDate === null
        ? 'em data a combinar'
        : `em ${dateBr(installment.dueDate)}`;
    case 'on_delivery': {
      const milestone = cleanSingleLineText(installment.milestoneLabel ?? '').trim();
      return `na ${milestone === '' ? 'entrega' : milestone}`;
    }
  }
}

/** Uma linha "rótulo: valor" da ficha da parte (só quando há valor). */
function partyLine(label: string, value: string | null | undefined): string {
  const text = docText(value);
  if (text === '') {
    return '';
  }
  const prefix = label === '' ? '' : `<span class="rj-doc-label">${escapeHtml(label)}</span> `;
  return `<p class="rj-doc-party-line">${prefix}${text}</p>`;
}

/** Ficha do contratante (PF ou PJ, com representante na PJ). */
export function contratanteHtml(party: PartySnapshot): string {
  const representative =
    party.kind === 'cnpj' && party.representativeName
      ? [party.representativeName, party.representativeRole].filter(Boolean).join(', ')
      : null;
  return [
    '<section class="rj-doc-party" aria-label="Contratante">',
    '<h2 class="rj-doc-label">Contratante</h2>',
    `<p class="rj-doc-party-name">${docText(partyDisplayName(party))}</p>`,
    partyLine('', partyDocumentLabel(party)),
    partyLine('', [party.address, party.cityUf].filter(Boolean).join(', ')),
    partyLine('Representante:', representative),
    partyLine('', party.email),
    partyLine('', party.phone),
    '</section>',
  ]
    .filter((line) => line !== '')
    .join('\n');
}

/** Ficha da contratada (a agência, com os dados congelados no envio). */
export function contratadaHtml(party: ContratadaSnapshot): string {
  const tradeName = party.tradeName?.trim() ?? '';
  const name =
    tradeName !== '' && tradeName !== party.legalName
      ? `${party.legalName} (${tradeName})`
      : party.legalName;
  return [
    '<section class="rj-doc-party" aria-label="Contratada">',
    '<h2 class="rj-doc-label">Contratada</h2>',
    `<p class="rj-doc-party-name">${docText(name)}</p>`,
    // Sem CNPJ (o envio bloqueia antes, mas o retrato nunca imprime "CNPJ " vazio).
    partyLine('', partyDocumentLabel({ kind: 'cnpj', document: party.document })),
    partyLine('', [party.address, party.cityUf].filter(Boolean).join(', ')),
    partyLine('', party.email),
    partyLine('', party.phone),
    partyLine('', party.website),
    '</section>',
  ]
    .filter((line) => line !== '')
    .join('\n');
}

/**
 * Estilo comum, com escopo em `.rj-doc` (não vaza para a página que mostra o documento). Cores e
 * fontes pelas variáveis `--rj-doc-*` (o invólucro do PDF e a página pública definem); sem elas,
 * o fallback da marca. Até 640 px, tabelas viram cartões (`td[data-label]`), sem rolagem lateral.
 */
export const DOC_BASE_CSS = [
  '.rj-doc{color:var(--rj-doc-ink,#0A0A0A);font-family:var(--rj-doc-font-text,Inter,system-ui,sans-serif);' +
    'font-size:10pt;line-height:1.45;overflow-wrap:anywhere;}',
  '.rj-doc *{box-sizing:border-box;}',
  '.rj-doc p,.rj-doc h1,.rj-doc h2,.rj-doc h3,.rj-doc table{margin:0;}',
  '.rj-doc-eyebrow,.rj-doc-label{font-family:var(--rj-doc-font-mono,"JetBrains Mono",ui-monospace,monospace);' +
    'font-size:7.5pt;font-weight:600;letter-spacing:0.12em;text-transform:uppercase;}',
  '.rj-doc-eyebrow{text-align:right;}',
  '.rj-doc-title{clear:both;margin-top:14pt;font-family:var(--rj-doc-font-title,"Inter Tight",Inter,system-ui,sans-serif);' +
    'font-size:20pt;font-weight:600;line-height:1.15;letter-spacing:-0.01em;}',
  '.rj-doc-subtitle{margin-top:4pt;color:var(--rj-doc-muted,#555555);}',
  '.rj-doc-section{margin-top:16pt;break-inside:auto;}',
  '.rj-doc-section > h2{font-family:var(--rj-doc-font-title,"Inter Tight",Inter,system-ui,sans-serif);' +
    'font-size:12pt;font-weight:600;padding-bottom:4pt;border-bottom:1px solid var(--rj-doc-rule,#0A0A0A);margin-bottom:6pt;}',
  '.rj-doc h2,.rj-doc h3{break-after:avoid;}',
  '.rj-doc-parties{display:grid;grid-template-columns:1fr 1fr;gap:16pt;margin-top:16pt;}',
  '.rj-doc-party{break-inside:avoid;}',
  '.rj-doc-party .rj-doc-label{margin-bottom:4pt;color:var(--rj-doc-muted,#555555);}',
  '.rj-doc-party-name{font-weight:600;}',
  '.rj-doc-party-line .rj-doc-label{font-size:7pt;}',
  '.rj-doc-muted{color:var(--rj-doc-muted,#555555);}',
  '.rj-doc-pre{white-space:pre-line;}',
  '.rj-doc-table{width:100%;border-collapse:collapse;}',
  '.rj-doc-table th{font-family:var(--rj-doc-font-mono,"JetBrains Mono",ui-monospace,monospace);font-size:7pt;' +
    'font-weight:600;letter-spacing:0.12em;text-transform:uppercase;text-align:left;padding:4pt 6pt;' +
    'border-bottom:1px solid var(--rj-doc-rule,#0A0A0A);}',
  '.rj-doc-table td{padding:6pt;vertical-align:top;border-bottom:1px solid rgba(10,10,10,0.18);}',
  '.rj-doc-table tr{break-inside:avoid;}',
  '.rj-doc-num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;}',
  '.rj-doc-table th.rj-doc-num{text-align:right;}',
  '.rj-doc-signatures{display:grid;grid-template-columns:1fr 1fr;gap:28pt;margin-top:36pt;break-inside:avoid;}',
  '.rj-doc-signature-line{border-top:1px solid var(--rj-doc-rule,#0A0A0A);padding-top:4pt;}',
  '@media (max-width:640px){' +
    '.rj-doc-eyebrow{text-align:left;}' +
    '.rj-doc-parties,.rj-doc-signatures{grid-template-columns:1fr;}' +
    '.rj-doc-table thead{display:none;}' +
    '.rj-doc-table,.rj-doc-table tbody,.rj-doc-table tr,.rj-doc-table td{display:block;width:100%;}' +
    '.rj-doc-table tr{padding:6pt 0;border-bottom:1px solid rgba(10,10,10,0.18);}' +
    '.rj-doc-table td{border:0;padding:2pt 0;text-align:left;}' +
    '.rj-doc-table td[data-label]::before{content:attr(data-label) ": ";' +
    'font-family:var(--rj-doc-font-mono,"JetBrains Mono",ui-monospace,monospace);font-size:7pt;' +
    'letter-spacing:0.12em;text-transform:uppercase;color:var(--rj-doc-muted,#555555);}' +
    '}',
].join('\n');
