import 'server-only';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { getEnv } from '@/server/lib/env';
import type { AgencyBranding } from './branding';
import { ApprovalDeadlineMail } from './templates/approval-deadline';
import { ApprovalDecidedMail } from './templates/approval-decided';
import { ApprovalRequestedMail } from './templates/approval-requested';
import { approvalRoleMailComponents } from './templates/approval-role-mails';
import {
  QuoteAcceptedAgencyMail,
  QuoteAcceptedReceiptMail,
  QuoteCanceledMail,
  QuoteChangeRequestedMail,
  QuoteDeclinedAgencyMail,
  QuoteExpiringMail,
  QuoteRenewalRequestedMail,
  QuoteSentMail,
} from './templates/commercial-mails';
import { consentMailComponents } from './templates/consent-mails';
import { contentPlanMailComponents } from './templates/content-plan-mails';
import {
  ContractAgencyTurnMail,
  ContractSignatureReminderMail,
  ContractSignatureRequestMail,
  ContractSignedMail,
  ContractSignerDeclinedMail,
  ContractVoidedMail,
} from './templates/contract-mails';
import {
  type MailAttachmentRef,
  type MailTemplateData,
  type MailTemplateName,
  mailTemplates,
} from './templates/definitions';
import {
  FinanceChargeMail,
  FinanceChargeReminderMail,
  FinancePayerNotifiedMail,
} from './templates/finance-charge-mails';
import { FinancePixKeyChangedMail, FinanceReceiptMail } from './templates/finance-mails';
import { FinanceRecurrenceAlertMail } from './templates/finance-recurrence-mail';
import {
  GalleryDeadlineExtendedMail,
  GalleryExpiringMail,
  GalleryInviteMail,
  GalleryPurgeScheduledMail,
  GalleryReceiptMail,
  GalleryReleasedMail,
  GalleryReminderMail,
  GalleryReopenedMail,
  GallerySubmittedMail,
  GalleryZipReadyMail,
} from './templates/gallery-mails';
import { MailFrameContext } from './templates/layout';
import { materialMailComponents } from './templates/material-mails';
import {
  CloudConnectionExpiredMail,
  MonthlyReportReadyMail,
  PostPublishedMail,
  PostPublishFailedMail,
  PostRescheduledByQuotaMail,
  SocialAccountExpiredMail,
  SystemAlertMail,
} from './templates/operational-mails';
import { EmailOtpMail } from './templates/otp-mail';
import { PasswordResetMail } from './templates/password-reset';
import { UserInvitedMail } from './templates/user-invited';

/**
 * Monta assunto, HTML e texto de um e-mail. Usa `react-dom/server`, que não
 * roda na camada de Server Components do Next: este arquivo só é carregado
 * pelo worker (processador da fila `mail`) e pelos testes — nunca importe-o
 * de página, Server Action ou Route Handler (use `sendMail`).
 */

type Components = {
  [N in MailTemplateName]: (props: {
    data: MailTemplateData<N>;
    branding: AgencyBranding;
  }) => ReactElement;
};

const components: Components = {
  'password-reset': PasswordResetMail,
  'user-invited': UserInvitedMail,
  'approval-requested': ApprovalRequestedMail,
  'approval-deadline': ApprovalDeadlineMail,
  'approval-decided': ApprovalDecidedMail,
  'post-published': PostPublishedMail,
  'post-publish-failed': PostPublishFailedMail,
  'post-rescheduled-by-quota': PostRescheduledByQuotaMail,
  'social-account-expired': SocialAccountExpiredMail,
  'cloud-connection-expired': CloudConnectionExpiredMail,
  'monthly-report-ready': MonthlyReportReadyMail,
  'system-alert': SystemAlertMail,
  'gallery-invite': GalleryInviteMail,
  'gallery-submitted': GallerySubmittedMail,
  'gallery-receipt': GalleryReceiptMail,
  'gallery-reopened': GalleryReopenedMail,
  'gallery-released': GalleryReleasedMail,
  'gallery-zip-ready': GalleryZipReadyMail,
  'gallery-reminder': GalleryReminderMail,
  'gallery-expiring': GalleryExpiringMail,
  // Prazo prorrogado (ESPEC-FASE-5, G5-D8; trilha G1)
  'gallery-deadline-extended': GalleryDeadlineExtendedMail,
  // ESPEC-FASE-5, G.4 (trilha G2): tempo de guarda das galerias.
  'gallery-purge-scheduled': GalleryPurgeScheduledMail,
  // Código por e-mail (ESPEC-FASES-2-4, A.5; passo C2)
  'email-otp': EmailOtpMail,
  // Orçamento (ESPEC-FASES-2-4, G.7; passos C5 e C6)
  'quote-sent': QuoteSentMail,
  'quote-accepted-receipt': QuoteAcceptedReceiptMail,
  'quote-accepted-agency': QuoteAcceptedAgencyMail,
  'quote-declined-agency': QuoteDeclinedAgencyMail,
  'quote-change-requested': QuoteChangeRequestedMail,
  'quote-renewal-requested': QuoteRenewalRequestedMail,
  'quote-canceled': QuoteCanceledMail,
  // Lembrete do orçamento (ESPEC-FASES-2-4, G.7; passo C8)
  'quote-expiring': QuoteExpiringMail,
  // Financeiro (ESPEC-FASES-2-4, H.5; passo F4-3)
  'finance-pix-key-changed': FinancePixKeyChangedMail,
  'finance-receipt': FinanceReceiptMail,
  // Contrato (ESPEC-FASES-2-4, G.7; passos C7a e C7b)
  'contract-signature-request': ContractSignatureRequestMail,
  'contract-signature-reminder': ContractSignatureReminderMail,
  'contract-agency-turn': ContractAgencyTurnMail,
  'contract-signer-declined': ContractSignerDeclinedMail,
  'contract-signed': ContractSignedMail,
  'contract-voided': ContractVoidedMail,
  // Financeiro (ESPEC-FASES-2-4, H.8; passo F4-5)
  'finance-recurrence-alert': FinanceRecurrenceAlertMail,
  // Cobrança (ESPEC-FASES-2-4, H.7 a H.9; passo F4-6)
  'finance-charge': FinanceChargeMail,
  'finance-charge-reminder': FinanceChargeReminderMail,
  'finance-payer-notified': FinancePayerNotifiedMail,
  // Fase 5 (ESPEC-FASE-5, trilha F0): um grupo por trilha, cada um no próprio arquivo.
  ...approvalRoleMailComponents,
  ...consentMailComponents,
  ...materialMailComponents,
  ...contentPlanMailComponents,
};

export interface RenderedMail {
  subject: string;
  html: string;
  text: string;
  /** Anexos declarados pelo template (o worker confere se o arquivo ainda existe). */
  attachments: MailAttachmentRef[];
}

export interface RenderMailOptions {
  /** Instante da montagem (o ano do rodapé); injetável nos testes. */
  now?: Date;
}

export function renderMail<N extends MailTemplateName>(
  template: N,
  input: unknown,
  branding: AgencyBranding,
  options: RenderMailOptions = {},
): RenderedMail {
  const definition = mailTemplates[template];
  const data = definition.schema.parse(input) as MailTemplateData<N>;
  const Component = components[template] as (props: {
    data: MailTemplateData<N>;
    branding: AgencyBranding;
  }) => ReactElement;
  const frame = {
    appUrl: getEnv().APP_URL,
    year: (options.now ?? new Date()).getUTCFullYear(),
  };
  const html = `<!DOCTYPE html>${renderToStaticMarkup(
    <MailFrameContext.Provider value={frame}>
      <Component data={data} branding={branding} />
    </MailFrameContext.Provider>,
  )}`;
  const attachments =
    'attachments' in definition && typeof definition.attachments === 'function'
      ? (definition.attachments as (d: MailTemplateData<N>) => MailAttachmentRef[])(data)
      : [];
  return {
    attachments,
    subject: (definition.subject as (d: MailTemplateData<N>, b: AgencyBranding) => string)(
      data,
      branding,
    ),
    html,
    text: (definition.text as (d: MailTemplateData<N>, b: AgencyBranding) => string)(
      data,
      branding,
    ),
  };
}
