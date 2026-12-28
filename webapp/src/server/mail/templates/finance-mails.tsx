import 'server-only';
import type { AgencyBranding } from '../branding';
import type { MailTemplateData } from './definitions';
import { financePixKeyChangedSentences, financeReceiptSentences } from './finance-definitions';
import {
  MailButton,
  MailFallbackLink,
  MailHeading,
  MailLayout,
  MailPanel,
  MailText,
} from './layout';

/**
 * E-mails do núcleo do financeiro (ESPEC-FASES-2-4, H.5; passo F4-3) em JSX, com a moldura da
 * agência: o aviso da troca da chave Pix e o recibo do recebimento.
 */

/** "A chave Pix das cobranças foi trocada" (`finance-pix-key-changed`, para os proprietários). */
export function FinancePixKeyChangedMail({
  data,
  branding,
}: {
  data: MailTemplateData<'finance-pix-key-changed'>;
  branding: AgencyBranding;
}) {
  const s = financePixKeyChangedSentences(data, branding);
  return (
    <MailLayout
      branding={branding}
      preview={`A chave Pix das cobranças foi trocada · ${branding.name}`}
    >
      <MailHeading>A chave Pix das cobranças foi trocada</MailHeading>
      {s.greeting !== null && <MailText>Olá, {s.greeting}.</MailText>}
      <MailText>{s.lead}</MailText>
      <MailPanel>
        {s.key}
        <br />
        {s.receiver}
      </MailPanel>
      <MailText>
        <strong>{s.warning}</strong>
      </MailText>
      <MailButton href={data.settingsUrl} color={branding.primaryColor}>
        Abrir as configurações do financeiro
      </MailButton>
      <MailText>{branding.name}</MailText>
      <MailFallbackLink href={data.settingsUrl} />
    </MailLayout>
  );
}

/** "Recebemos R$ … de {cliente} — obrigado" (`finance-receipt`, para o contato de cobrança). */
export function FinanceReceiptMail({
  data,
  branding,
}: {
  data: MailTemplateData<'finance-receipt'>;
  branding: AgencyBranding;
}) {
  const s = financeReceiptSentences(data);
  return (
    <MailLayout branding={branding} preview={`${s.lead} · ${branding.name}`}>
      <MailHeading>Recebemos o seu pagamento</MailHeading>
      {s.greeting !== null && <MailText>Olá, {s.greeting}.</MailText>}
      <MailText>{s.lead}</MailText>
      <MailText>{s.balance}</MailText>
      <MailText muted>{s.help}</MailText>
      <MailText>{branding.name}</MailText>
    </MailLayout>
  );
}
