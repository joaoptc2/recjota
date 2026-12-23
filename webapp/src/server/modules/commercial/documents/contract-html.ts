import 'server-only';
import {
  CONTRACT_TEMPLATE_VERSION,
  type ContractClause,
} from '@/shared/rules/commercial/contract-clauses';
import type { ContratadaSnapshot, PartySnapshot } from '@/shared/rules/commercial/party';
import { partyDisplayName } from '@/shared/rules/commercial/party';
import { documentHeaderDate } from '@/shared/rules/document-number';
import { contratadaHtml, contratanteHtml, DOC_BASE_CSS, docMultiline, docText } from './parts';

/**
 * O documento do contrato (modelo `contrato-v1`, minuta a revisar com advogado; ESPEC-FASES-2-4,
 * G.1 E10 e G.6; passo C3). `buildContractDocument(snapshot)` é puro e determinístico, como o do
 * orçamento: o HTML vai para `contract_versions.document_html` e o SHA-256 dele para
 * `content_sha256`. As cláusulas vêm prontas de `buildContractClauses` (texto fixo do modelo com os
 * campos do contrato); aqui elas só ganham título, número, âncora e escape.
 *
 * A assinatura é eletrônica simples (código por e-mail, IP, hora do banco, trilha encadeada): o
 * documento não tem linha de assinatura em papel; a via final ganha a página de evidências
 * (`evidence-html.ts`). Nada aqui promete validade de cartório.
 */

export interface ContractDocumentSnapshot {
  templateVersion: typeof CONTRACT_TEMPLATE_VERSION;
  /** "2026/045". */
  number: string;
  version: number;
  /** `AAAA-MM-DD` (data da agência no congelamento). */
  issuedOn: string;
  /** Orçamento aceito ("2026/113") e a versão. */
  quoteNumber: string;
  quoteVersion: number;
  title: string;
  contratante: PartySnapshot;
  contratada: ContratadaSnapshot;
  clauses: ContractClause[];
}

const CONTRACT_CSS = [
  DOC_BASE_CSS,
  '.rj-doc-contract .rj-doc-toc{margin:0;padding-left:0;list-style:none;columns:2;column-gap:18pt;}',
  '.rj-doc-contract .rj-doc-toc li{margin:1pt 0;break-inside:avoid;}',
  '.rj-doc-contract .rj-doc-toc a{color:inherit;text-decoration:none;}',
  '.rj-doc-contract .rj-doc-clause{margin-top:10pt;}',
  '.rj-doc-contract .rj-doc-clause h3{font-family:var(--rj-doc-font-title,"Inter Tight",Inter,system-ui,sans-serif);' +
    'font-size:10.5pt;font-weight:700;margin-bottom:3pt;break-after:avoid;}',
  '.rj-doc-contract .rj-doc-signers p{margin-top:4pt;}',
  '@media (max-width:640px){.rj-doc-contract .rj-doc-toc{columns:1;}}',
].join('\n');

/** "CONTRATO 2026/045 · v1 · ORÇAMENTO 2026/113 (v2) · 16 JAN 2027". */
export function contractDocumentEyebrow(
  snapshot: Pick<
    ContractDocumentSnapshot,
    'number' | 'version' | 'quoteNumber' | 'quoteVersion' | 'issuedOn'
  >,
): string {
  return [
    `CONTRATO ${snapshot.number}`,
    `v${snapshot.version}`,
    `ORÇAMENTO ${snapshot.quoteNumber} (v${snapshot.quoteVersion})`,
    documentHeaderDate(snapshot.issuedOn),
  ].join(' · ');
}

function clauseAnchor(clause: ContractClause): string {
  return `clausula-${clause.n}`;
}

function signersSection(snapshot: ContractDocumentSnapshot): string {
  const contratada = snapshot.contratada;
  const contratadaSigner =
    contratada.signerName === null
      ? docText(contratada.legalName)
      : `${docText(contratada.signerName)}${contratada.signerTitle ? `, ${docText(contratada.signerTitle)}` : ''}`;
  const contratante = snapshot.contratante;
  const contratanteSigner =
    contratante.kind === 'cnpj' && contratante.representativeName
      ? `${docText(contratante.representativeName)}${contratante.representativeRole ? `, ${docText(contratante.representativeRole)}` : ''}, por ${docText(partyDisplayName(contratante))}`
      : docText(partyDisplayName(contratante));
  return [
    '<section class="rj-doc-section rj-doc-signers" aria-label="Assinaturas">',
    '<h2>Assinaturas</h2>',
    `<p><span class="rj-doc-label">Pela contratada</span> ${contratadaSigner}</p>`,
    `<p><span class="rj-doc-label">Pela contratante</span> ${contratanteSigner}</p>`,
    '<p class="rj-doc-muted">Assinatura eletrônica com código enviado ao e-mail de cada signatário ' +
      '(cláusula de assinatura eletrônica). Os registros de cada assinatura ficam na página de ' +
      'evidências da via final.</p>',
    '</section>',
  ].join('\n');
}

/** O fragmento do contrato (o que o congelamento guarda e o hash cobre). */
export function buildContractDocument(snapshot: ContractDocumentSnapshot): string {
  const toc = snapshot.clauses
    .map(
      (clause) =>
        `<li><a href="#${clauseAnchor(clause)}">${clause.n}. ${docText(clause.title)}</a></li>`,
    )
    .join('\n');
  const clauses = snapshot.clauses
    .map(
      (clause) =>
        `<section class="rj-doc-clause" id="${clauseAnchor(clause)}">` +
        `<h3>Cláusula ${clause.n} · ${docText(clause.title)}</h3>` +
        `<p class="rj-doc-pre">${docMultiline(clause.text)}</p>` +
        '</section>',
    )
    .join('\n');
  return [
    `<article class="rj-doc rj-doc-contract" data-template="${CONTRACT_TEMPLATE_VERSION}">`,
    `<style>\n${CONTRACT_CSS}\n</style>`,
    `<p class="rj-doc-eyebrow">${docText(contractDocumentEyebrow(snapshot))}</p>`,
    `<h1 class="rj-doc-title">${docText(snapshot.title)}</h1>`,
    '<div class="rj-doc-parties">',
    contratadaHtml(snapshot.contratada),
    contratanteHtml(snapshot.contratante),
    '</div>',
    '<nav class="rj-doc-section" aria-label="Sumário">',
    '<h2>Sumário</h2>',
    `<ol class="rj-doc-toc">\n${toc}\n</ol>`,
    '</nav>',
    '<section class="rj-doc-section" aria-label="Cláusulas">',
    '<h2>Cláusulas</h2>',
    clauses,
    '</section>',
    signersSection(snapshot),
    '</article>',
  ].join('\n');
}
