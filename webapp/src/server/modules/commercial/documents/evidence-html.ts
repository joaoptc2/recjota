import 'server-only';
import type { AcceptanceChannel } from '@/shared/enums/acceptance-channel';
import { CommercialEventType } from '@/shared/enums/commercial-event-type';
import { ReportedAcceptanceChannel } from '@/shared/enums/reported-acceptance-channel';
import { SignerParty } from '@/shared/enums/signer-party';
import { AGENCY_TIMEZONE } from '@/shared/rules/agency-time';
import { brDocumentKindOf } from '@/shared/rules/br-document';
import { formatIn } from '@/shared/rules/datetime';
import { maskDocument, maskEmail } from '@/shared/rules/evidence';
import { DOC_BASE_CSS, docMultiline, docText } from './parts';

/**
 * Fragmentos de prova que se juntam ao documento guardado na hora de gerar o PDF (ESPEC-FASES-2-4,
 * G.6 e G.7; passo C3). Nenhum deles entra no `content_sha256` (o hash é do HTML aceito/assinado):
 *
 * - `buildAcceptanceReceipt` — o comprovante do aceite do orçamento (`quote_receipt`): as linhas de
 *   assinatura do documento viram "ACEITO ELETRONICAMENTE em … por …, CPF ***.456.789-**, e-mail
 *   confirmado a•••@…, IP …, versão 2, SHA-256 do conteúdo …" (o bloco esconde as linhas
 *   "Nome, cargo e data" do orçamento logo antes dele, por `:has()`);
 * - `buildEvidencePages` — a última página do contrato final, "EVIDÊNCIAS DA ASSINATURA ELETRÔNICA":
 *   hashes, código de verificação, signatários, linha do tempo com o hash de cada evento e a base
 *   legal (MP 2.200-2/2001, art. 10, §2º — assinatura eletrônica simples admitida pelas partes).
 *
 * Datas no horário de Recife (com o instante em UTC ao lado, na página de evidências). Documento e
 * e-mail sempre mascarados. Nada promete validade de cartório.
 */

/** "24/12/2026 às 10:44:05" no horário da agência. */
function agencyDateTime(date: Date): string {
  return formatIn(date, "dd/MM/yyyy 'às' HH:mm:ss", AGENCY_TIMEZONE);
}

/** "2026-12-24T13:44:05Z" (o instante exato, sem milissegundos). */
function utcInstant(date: Date): string {
  return `${date.toISOString().slice(0, 19)}Z`;
}

const LEGAL_BASIS =
  'Assinatura eletrônica simples, admitida pelas partes, nos termos do art. 10, §2º, da Medida ' +
  'Provisória 2.200-2/2001.';

export interface AcceptanceReceiptInput {
  quoteNumber: string;
  version: number;
  channel: AcceptanceChannel;
  acceptedAt: Date;
  signerName: string;
  signerDocument: string | null;
  signerRole: string | null;
  /** Empresa representada (PJ). */
  represents: string | null;
  signerEmail: string | null;
  /** E-mail confirmado por código (link e portal). */
  emailVerified: boolean;
  ip: string | null;
  contentSha256: string;
  /** Aceite informado pela agência (canal `agency_reported`). */
  reported: {
    channel: ReportedAcceptanceChannel;
    reportedByName: string;
    note: string | null;
    evidenceSha256: string | null;
  } | null;
}

const RECEIPT_CSS = [
  '.rj-doc:has(~ .rj-doc-acceptance) .rj-doc-signatures{display:none;}',
  '.rj-doc-acceptance{margin-top:28pt;padding:10pt 12pt;border:1.5px solid var(--rj-doc-ink,#0A0A0A);' +
    'break-inside:avoid;}',
  '.rj-doc-acceptance .rj-doc-acceptance-head{font-family:var(--rj-doc-font-mono,"JetBrains Mono",ui-monospace,monospace);' +
    'font-size:8.5pt;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;}',
  '.rj-doc-acceptance p{margin:4pt 0 0;}',
  '.rj-doc-acceptance .rj-doc-hash{font-family:var(--rj-doc-font-mono,"JetBrains Mono",ui-monospace,monospace);' +
    'font-size:7.5pt;overflow-wrap:anywhere;}',
].join('\n');

function signerIdentity(input: AcceptanceReceiptInput): string {
  const parts = [docText(input.signerName)];
  if (input.signerDocument !== null && input.signerDocument !== '') {
    const kind = brDocumentKindOf(input.signerDocument);
    const label = kind === 'cpf' ? 'CPF' : kind === 'cnpj' ? 'CNPJ' : 'documento';
    parts.push(`${label} ${docText(maskDocument(input.signerDocument))}`);
  }
  if (input.signerRole) {
    parts.push(docText(input.signerRole));
  }
  if (input.represents) {
    parts.push(`em nome de ${docText(input.represents)}`);
  }
  return parts.join(', ');
}

/** O bloco do comprovante do aceite (vai logo depois do `<article>` do orçamento). */
export function buildAcceptanceReceipt(input: AcceptanceReceiptInput): string {
  const when = docText(agencyDateTime(input.acceptedAt));
  const hash = `<span class="rj-doc-hash">${docText(input.contentSha256)}</span>`;
  const lines: string[] = [];
  if (input.channel === 'agency_reported' && input.reported !== null) {
    const reported = input.reported;
    lines.push(
      `<p class="rj-doc-acceptance-head">Aceite informado pela RecJota</p>`,
      `<p>${signerIdentity(input)} aceitou o orçamento ${docText(input.quoteNumber)}, versão ${input.version}, ` +
        `em ${when} (horário de Recife), por ${docText(ReportedAcceptanceChannel.label(reported.channel))}. ` +
        `Registrado por ${docText(reported.reportedByName)}.</p>`,
    );
    const note = docMultiline(reported.note);
    if (note !== '') {
      lines.push(`<p class="rj-doc-pre">${note}</p>`);
    }
    if (reported.evidenceSha256 !== null) {
      lines.push(
        `<p>Comprovante anexado (SHA-256): <span class="rj-doc-hash">${docText(reported.evidenceSha256)}</span></p>`,
      );
    }
    lines.push(
      '<p class="rj-doc-muted">Este aceite foi informado pela agência; não houve confirmação por código.</p>',
      `<p>SHA-256 do conteúdo: ${hash}</p>`,
    );
  } else {
    const via = input.channel === 'portal' ? 'pelo portal' : 'pelo link';
    const email =
      input.signerEmail === null
        ? ''
        : `, e-mail ${input.emailVerified ? 'confirmado' : 'informado'} ${docText(maskEmail(input.signerEmail))}`;
    const ip = input.ip === null ? '' : `, IP ${docText(input.ip)}`;
    lines.push(
      `<p class="rj-doc-acceptance-head">Aceito eletronicamente em ${when} (horário de Recife)</p>`,
      `<p>Por ${signerIdentity(input)}${email}${ip}, ${via}. Orçamento ${docText(input.quoteNumber)}, versão ${input.version}.</p>`,
      `<p>SHA-256 do conteúdo: ${hash}</p>`,
      `<p class="rj-doc-muted">${docText(LEGAL_BASIS)}</p>`,
    );
  }
  return [
    '<section class="rj-doc rj-doc-acceptance" aria-label="Comprovante do aceite">',
    `<style>\n${RECEIPT_CSS}\n</style>`,
    ...lines,
    '</section>',
  ].join('\n');
}

export interface EvidenceSignerInput {
  party: SignerParty;
  name: string;
  document: string;
  roleTitle: string | null;
  email: string;
  signedAt: Date;
  emailVerifiedAt: Date | null;
  ip: string | null;
  userAgent: string | null;
  eventHash: string | null;
}

export interface EvidenceEventInput {
  seq: number;
  type: string;
  actorLabel: string;
  occurredAt: Date;
  hash: string;
}

export interface EvidencePagesInput {
  contractNumber: string;
  version: number;
  quoteNumber: string;
  quoteVersion: number;
  /** `XXXX-XXXX-XXXX-XXXX`. */
  verificationCode: string;
  contentSha256: string;
  /** SHA-256 do PDF da versão enviada para assinatura (quando já existe). */
  versionPdfSha256: string | null;
  signers: EvidenceSignerInput[];
  events: EvidenceEventInput[];
  /** Resultado de `verifyCommercialTrail` na hora de gerar. */
  chainIntact: boolean;
  /** Onde conferir pelo código ("app.recjota.com.br/verificar"), como texto. */
  verifyAddress: string | null;
}

const EVIDENCE_CSS = [
  DOC_BASE_CSS,
  '.rj-doc-evidence{break-before:page;}',
  '.rj-doc-evidence .rj-doc-hash{font-family:var(--rj-doc-font-mono,"JetBrains Mono",ui-monospace,monospace);' +
    'font-size:7pt;overflow-wrap:anywhere;}',
  '.rj-doc-evidence .rj-doc-facts p{margin-top:3pt;}',
  '.rj-doc-evidence .rj-doc-table td{font-size:8.5pt;}',
].join('\n');

function eventLabel(type: string): string {
  return (CommercialEventType.values as readonly string[]).includes(type)
    ? CommercialEventType.label(type as CommercialEventType)
    : type;
}

function signerBlock(signer: EvidenceSignerInput): string {
  const verified =
    signer.emailVerifiedAt === null
      ? 'e-mail não confirmado'
      : `e-mail confirmado por código em ${agencyDateTime(signer.emailVerifiedAt)}`;
  const rows = [
    `<p><strong>${docText(SignerParty.label(signer.party))}:</strong> ${docText(signer.name)}` +
      `${signer.roleTitle ? `, ${docText(signer.roleTitle)}` : ''}, ${docText(maskDocument(signer.document))}</p>`,
    `<p>Assinou em ${docText(agencyDateTime(signer.signedAt))} (horário de Recife; ${docText(utcInstant(signer.signedAt))})` +
      `, ${docText(maskEmail(signer.email))}, ${docText(verified)}.</p>`,
  ];
  if (signer.ip !== null || signer.userAgent !== null) {
    rows.push(
      `<p class="rj-doc-muted">IP ${docText(signer.ip ?? 'não registrado')} · navegador ${docText(signer.userAgent ?? 'não registrado')}</p>`,
    );
  }
  if (signer.eventHash !== null) {
    rows.push(
      `<p>Hash do evento: <span class="rj-doc-hash">${docText(signer.eventHash)}</span></p>`,
    );
  }
  return `<div class="rj-doc-facts">${rows.join('')}</div>`;
}

/** A página de evidências do contrato final (começa em página nova). */
export function buildEvidencePages(input: EvidencePagesInput): string {
  const events = input.events
    .map(
      (event) =>
        '<tr>' +
        `<td data-label="#">${event.seq}</td>` +
        `<td data-label="Quando">${docText(agencyDateTime(event.occurredAt))}<br><span class="rj-doc-muted">${docText(utcInstant(event.occurredAt))}</span></td>` +
        `<td data-label="Evento">${docText(eventLabel(event.type))}<br><span class="rj-doc-muted">${docText(event.actorLabel)}</span></td>` +
        `<td data-label="Hash"><span class="rj-doc-hash">${docText(event.hash)}</span></td>` +
        '</tr>',
    )
    .join('\n');
  const verify =
    input.verifyAddress === null
      ? ''
      : `<p>Confira em ${docText(input.verifyAddress)} com o código acima.</p>`;
  return [
    '<section class="rj-doc rj-doc-evidence" aria-label="Evidências da assinatura eletrônica">',
    `<style>\n${EVIDENCE_CSS}\n</style>`,
    '<p class="rj-doc-eyebrow">EVIDÊNCIAS DA ASSINATURA ELETRÔNICA</p>',
    `<h1 class="rj-doc-title">Contrato ${docText(input.contractNumber)}, versão ${input.version}</h1>`,
    '<section class="rj-doc-section rj-doc-facts" aria-label="Documento">',
    '<h2>Documento</h2>',
    `<p>Orçamento de origem: ${docText(input.quoteNumber)}, versão ${input.quoteVersion}.</p>`,
    `<p>Código de verificação: <strong>${docText(input.verificationCode)}</strong></p>`,
    `<p>SHA-256 do conteúdo assinado: <span class="rj-doc-hash">${docText(input.contentSha256)}</span></p>`,
    input.versionPdfSha256 === null
      ? ''
      : `<p>SHA-256 do PDF enviado para assinatura: <span class="rj-doc-hash">${docText(input.versionPdfSha256)}</span></p>`,
    verify,
    '</section>',
    '<section class="rj-doc-section" aria-label="Signatários">',
    '<h2>Signatários</h2>',
    input.signers.map(signerBlock).join('\n'),
    '</section>',
    '<section class="rj-doc-section" aria-label="Linha do tempo">',
    '<h2>Linha do tempo</h2>',
    `<p class="rj-doc-muted">${
      input.chainIntact
        ? 'Trilha íntegra: cada evento guarda o hash do anterior (SHA-256), e a conferência passou na geração deste PDF.'
        : 'A conferência da trilha não passou na geração deste PDF. Fale com a RecJota antes de usar este documento.'
    }</p>`,
    '<table class="rj-doc-table">',
    '<thead><tr><th scope="col">#</th><th scope="col">Quando (Recife / UTC)</th><th scope="col">Evento</th><th scope="col">Hash</th></tr></thead>',
    `<tbody>\n${events}\n</tbody>`,
    '</table>',
    '</section>',
    '<section class="rj-doc-section" aria-label="Base legal">',
    '<h2>Base legal</h2>',
    `<p>${docText(LEGAL_BASIS)} As partes admitem esta forma de assinatura na cláusula de assinatura eletrônica do contrato.</p>`,
    '</section>',
    '</section>',
  ]
    .filter((line) => line !== '')
    .join('\n');
}
