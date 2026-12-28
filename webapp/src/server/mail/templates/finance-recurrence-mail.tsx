import 'server-only';
import type { AgencyBranding } from '../branding';
import type { MailTemplateData } from './definitions';
import { financeRecurrenceAlertSentences } from './finance-recurrence-definitions';
import { MailButton, MailFallbackLink, MailHeading, MailLayout, MailText } from './layout';

/**
 * Aviso do fee mensal em JSX (ESPEC-FASES-2-4, H.8; passo F4-5): reajuste ou fim em 30 dias, para
 * quem cuida do financeiro da agência.
 */
export function FinanceRecurrenceAlertMail({
  data,
  branding,
}: {
  data: MailTemplateData<'finance-recurrence-alert'>;
  branding: AgencyBranding;
}) {
  const s = financeRecurrenceAlertSentences(data);
  return (
    <MailLayout branding={branding} preview={`${s.subject} · ${branding.name}`}>
      <MailHeading>{s.subject}</MailHeading>
      {s.greeting !== null && <MailText>Olá, {s.greeting}.</MailText>}
      <MailText>{s.lead}</MailText>
      <MailButton href={data.feeUrl} color={branding.primaryColor}>
        {s.button}
      </MailButton>
      <MailText>{branding.name}</MailText>
      <MailFallbackLink href={data.feeUrl} />
    </MailLayout>
  );
}
