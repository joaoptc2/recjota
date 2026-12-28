import 'server-only';
import type { Transaction } from '@/server/db/client';
import { getDb } from '@/server/db/client';
import { NotificationType } from '@/server/db/schema';
import { receivesAgencyPush } from '@/server/modules/approvals/records';
import type { MailOutbox } from '@/server/modules/notifications/outbox';
import { insertNotification } from '@/server/modules/notifications/records';
import { CommercialLinkPurpose, CommercialLinkRevokedReason } from '@/shared/enums';
import { whatsAppContractText } from '@/shared/rules/commercial/whatsapp';
import { whatsAppUrl } from '@/shared/rules/whatsapp';
import {
  type AgencySigner,
  agencyTurnPush,
  contractNotificationData,
  contractPanelUrl,
} from './contract-data';
import { type IssuedCommercialLink, issueCommercialLink, revokeCommercialLinks } from './links';
import type { QuoteParty } from './quote-data';
import type { ContractRow, ContractSignerRow, ContractVersionRow, QuoteRow } from './records';

/**
 * Avisos e links do contrato (ESPEC-FASES-2-4, A.4, A.13, G.2.4 e G.7; passos C7a e C7b): o link
 * de assinatura do contratante (emitido só depois da assinatura da RecJota, C-D7; vale até o prazo
 * de assinatura da versão; um link novo revoga o anterior do mesmo signatário), o e-mail com o
 * link (sensível) e o aviso "Falta a sua assinatura" ao representante da RecJota (notificação no
 * banco na transação; e-mail e push pelo `MailOutbox` depois do commit, sempre com o cliente).
 */

/** Emite o link do signatário (revoga os válidos dele antes). Quem chama segura as travas. */
export async function issueSignerLink(
  tx: Transaction,
  input: {
    signer: Pick<ContractSignerRow, 'id' | 'name' | 'email'>;
    version: Pick<ContractVersionRow, 'signingDeadlineAt'>;
    createdBy: number | null;
    now: Date;
  },
): Promise<IssuedCommercialLink> {
  const deadline = input.version.signingDeadlineAt;
  if (deadline === null) {
    throw new Error('A versão enviada para assinatura precisa do prazo para emitir o link.');
  }
  await revokeCommercialLinks(
    tx,
    { contractSignerId: input.signer.id },
    CommercialLinkRevokedReason.Reissued,
    input.now,
  );
  return issueCommercialLink(
    tx,
    { purpose: CommercialLinkPurpose.ContractSignature, contractSignerId: input.signer.id },
    { name: input.signer.name, email: input.signer.email },
    deadline,
    input.createdBy,
  );
}

/** "Rafael J., Sócio-administrador" (quem assina ou assinou pela RecJota). */
export function agencySignerLabel(signer: Pick<ContractSignerRow, 'name' | 'roleTitle'>): string {
  return signer.roleTitle ? `${signer.name}, ${signer.roleTitle}` : signer.name;
}

/** Põe na caixa o e-mail do link de assinatura (pedido ou lembrete). */
export function queueSignatureRequestMail(
  outbox: MailOutbox,
  input: {
    kind: 'request' | 'reminder';
    party: QuoteParty;
    contract: Pick<ContractRow, 'ulid' | 'title'>;
    number: string;
    version: Pick<ContractVersionRow, 'signingDeadlineAt'>;
    signer: Pick<ContractSignerRow, 'name' | 'email'>;
    agencySigner: Pick<ContractSignerRow, 'name' | 'roleTitle'> | null;
    url: string;
  },
): void {
  const client = input.party.client;
  if (client === null || input.version.signingDeadlineAt === null) {
    return;
  }
  outbox.add(
    input.kind === 'request' ? 'contract-signature-request' : 'contract-signature-reminder',
    input.signer.email,
    {
      clientName: client.name,
      contractUlid: input.contract.ulid,
      number: input.number,
      recipientName: input.signer.name,
      title: input.contract.title,
      agencySignerLabel:
        input.agencySigner === null ? 'RecJota' : agencySignerLabel(input.agencySigner),
      deadlineAt: input.version.signingDeadlineAt.toISOString(),
      contractUrl: input.url,
    },
    { clientUlid: client.ulid },
  );
}

/** O WhatsApp pronto do link do contratante (o texto leva o link e nunca o código). */
export function signerWhatsAppUrl(input: {
  agencyName: string;
  number: string;
  signer: Pick<ContractSignerRow, 'name'>;
  phone: string | null;
  url: string;
}): string {
  return whatsAppUrl(
    input.phone,
    whatsAppContractText({
      recipientName: input.signer.name,
      agencyName: input.agencyName,
      number: input.number,
      url: input.url,
    }),
  );
}

/** A notificação "Falta a sua assinatura" ao representante, na transação de quem envia. */
export async function notifyAgencyTurn(
  tx: Transaction,
  input: {
    agencySigner: AgencySigner;
    contract: Pick<ContractRow, 'ulid'>;
    quote: Pick<QuoteRow, 'ulid'>;
    party: QuoteParty;
    number: string;
  },
): Promise<void> {
  await insertNotification(
    tx,
    NotificationType.ContractSignatureNeeded,
    input.agencySigner.userId,
    contractNotificationData(input.contract, input.quote, input.party, { number: input.number }),
  );
}

/** E-mail e push "Falta a sua assinatura" ao representante, depois do commit. */
export async function queueAgencyTurnNotices(
  outbox: MailOutbox,
  input: {
    agencySigner: AgencySigner;
    contract: Pick<ContractRow, 'ulid'>;
    party: QuoteParty;
    number: string;
  },
): Promise<void> {
  const client = input.party.client;
  if (client === null) {
    return;
  }
  outbox.add(
    'contract-agency-turn',
    input.agencySigner.email,
    {
      clientName: client.name,
      contractUlid: input.contract.ulid,
      number: input.number,
      recipientName: input.agencySigner.name,
      contractUrl: contractPanelUrl(input.contract.ulid),
    },
    { clientUlid: client.ulid },
  );
  if (await receivesAgencyPush(input.agencySigner.userId, getDb())) {
    outbox.push(
      input.agencySigner.userId,
      agencyTurnPush({
        number: input.number,
        clientName: client.name,
        contractUlid: input.contract.ulid,
      }),
      { clientUlid: client.ulid },
    );
  }
}
