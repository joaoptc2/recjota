import 'server-only';
import type { AgencyBranding } from '../branding';
import type { MailTemplateData } from './definitions';
import {
  financeChargeReminderSentences,
  financeChargeSentences,
  financePayerNotifiedSentences,
} from './finance-charge-definitions';
import {
  MailButton,
  MailFallbackLink,
  MailHeading,
  MailLayout,
  MailPanel,
  MailText,
  MailUserText,
} from './layout';

/**
 * E-mails da cobrança (ESPEC-FASES-2-4, H.7 e H.8; passo F4-6) em JSX, com a moldura da agência:
 * a cobrança enviada pela agência, o lembrete da régua e o aviso "Já paguei" para a agência.
 */

/** "Cobrança {código}" (`finance-charge`, para o contato de cobrança). */
export function FinanceChargeMail({
  data,
  branding,
}: {
  data: MailTemplateData<'finance-charge'>;
  branding: AgencyBranding;
}) {
  const s = financeChargeSentences(data, branding);
  return (
    <MailLayout branding={branding} preview={`${s.lead} · ${branding.name}`}>
      <MailHeading>{s.heading}</MailHeading>
      {s.greeting !== null && <MailText>Olá, {s.greeting}.</MailText>}
      <MailText>{s.lead}</MailText>
      <MailText>
        <strong>{s.due}</strong>
      </MailText>
      <MailButton href={data.payUrl} color={branding.primaryColor}>
        {s.button}
      </MailButton>
      <MailText>{s.how}</MailText>
      <MailText>{s.after}</MailText>
      <MailText muted>{s.validity}</MailText>
      <MailText>{branding.name}</MailText>
      <MailFallbackLink href={data.payUrl} />
    </MailLayout>
  );
}

/** Lembrete da régua (`finance-charge-reminder`, −3, 0, +3 e +10 dias). */
export function FinanceChargeReminderMail({
  data,
  branding,
}: {
  data: MailTemplateData<'finance-charge-reminder'>;
  branding: AgencyBranding;
}) {
  const s = financeChargeReminderSentences(data, branding);
  return (
    <MailLayout branding={branding} preview={`${s.heading} · ${branding.name}`}>
      <MailHeading>{s.heading}</MailHeading>
      {s.greeting !== null && <MailText>Olá, {s.greeting}.</MailText>}
      <MailText>{s.lead}</MailText>
      <MailText>
        <strong>{s.due}</strong>
      </MailText>
      <MailButton href={data.payUrl} color={branding.primaryColor}>
        {s.button}
      </MailButton>
      <MailText>{s.after}</MailText>
      <MailText muted>{s.validity}</MailText>
      <MailText>{branding.name}</MailText>
      <MailFallbackLink href={data.payUrl} />
    </MailLayout>
  );
}

/** "{cliente} avisou que pagou a cobrança {código}" (`finance-payer-notified`, para a agência). */
export function FinancePayerNotifiedMail({
  data,
  branding,
}: {
  data: MailTemplateData<'finance-payer-notified'>;
  branding: AgencyBranding;
}) {
  const s = financePayerNotifiedSentences(data);
  return (
    <MailLayout branding={branding} preview={`${s.subject} · ${branding.name}`}>
      <MailHeading>{s.subject}</MailHeading>
      {s.greeting !== null && <MailText>Olá, {s.greeting}.</MailText>}
      <MailText>{s.lead}</MailText>
      {data.message !== null && (
        <MailPanel>
          <strong>{s.messageLabel}</strong>
          <MailUserText>{data.message}</MailUserText>
        </MailPanel>
      )}
      <MailText>{s.next}</MailText>
      <MailButton href={data.entryUrl} color={branding.primaryColor}>
        {s.button}
      </MailButton>
      <MailText>{branding.name}</MailText>
      <MailFallbackLink href={data.entryUrl} />
    </MailLayout>
  );
}
