import 'server-only';
import type { AgencyBranding } from '../branding';
import { type QuoteMailName, quoteMailContent } from './commercial-definitions';
import {
  MailButton,
  MailFallbackLink,
  MailHeading,
  MailLayout,
  MailText,
  MailUserText,
} from './layout';

/**
 * Os e-mails do orçamento em JSX (ESPEC-FASES-2-4, G.7; passos C5 e C6), com a moldura da agência.
 * O conteúdo vem de `quoteMailContent` (o mesmo do texto puro); o texto do cliente (pedido de
 * ajuste, motivo da recusa) sai literal, sem HTML interpretado.
 */
function CommercialMail({
  name,
  data,
  branding,
}: {
  name: QuoteMailName;
  data: unknown;
  branding: AgencyBranding;
}) {
  const content = quoteMailContent(name, data, branding);
  return (
    <MailLayout branding={branding} preview={content.preview}>
      <MailHeading>{content.heading}</MailHeading>
      {content.greeting !== null && <MailText>Olá, {content.greeting}.</MailText>}
      {content.paragraphs.map((paragraph) => (
        <MailText key={paragraph}>{paragraph}</MailText>
      ))}
      {content.quote !== null && <MailUserText>{content.quote}</MailUserText>}
      {content.button !== null && (
        <>
          <MailButton href={content.button.href} color={branding.primaryColor}>
            {content.button.label}
          </MailButton>
          <MailFallbackLink href={content.button.href} />
        </>
      )}
      {content.notes.map((note) => (
        <MailText key={note} muted>
          {note}
        </MailText>
      ))}
      <MailText>{branding.name}</MailText>
    </MailLayout>
  );
}

type QuoteMailProps = { data: unknown; branding: AgencyBranding };

export function QuoteSentMail({ data, branding }: QuoteMailProps) {
  return <CommercialMail name="quote-sent" data={data} branding={branding} />;
}

export function QuoteExpiringMail({ data, branding }: QuoteMailProps) {
  return <CommercialMail name="quote-expiring" data={data} branding={branding} />;
}

export function QuoteAcceptedReceiptMail({ data, branding }: QuoteMailProps) {
  return <CommercialMail name="quote-accepted-receipt" data={data} branding={branding} />;
}

export function QuoteAcceptedAgencyMail({ data, branding }: QuoteMailProps) {
  return <CommercialMail name="quote-accepted-agency" data={data} branding={branding} />;
}

export function QuoteDeclinedAgencyMail({ data, branding }: QuoteMailProps) {
  return <CommercialMail name="quote-declined-agency" data={data} branding={branding} />;
}

export function QuoteChangeRequestedMail({ data, branding }: QuoteMailProps) {
  return <CommercialMail name="quote-change-requested" data={data} branding={branding} />;
}

export function QuoteRenewalRequestedMail({ data, branding }: QuoteMailProps) {
  return <CommercialMail name="quote-renewal-requested" data={data} branding={branding} />;
}

export function QuoteCanceledMail({ data, branding }: QuoteMailProps) {
  return <CommercialMail name="quote-canceled" data={data} branding={branding} />;
}
