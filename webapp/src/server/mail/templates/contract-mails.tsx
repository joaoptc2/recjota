import 'server-only';
import type { AgencyBranding } from '../branding';
import { type ContractMailName, contractMailContent } from './contract-definitions';
import {
  MailButton,
  MailFallbackLink,
  MailHeading,
  MailLayout,
  MailText,
  MailUserText,
} from './layout';

/**
 * Os e-mails do contrato em JSX (ESPEC-FASES-2-4, G.7; passos C7a e C7b), com a moldura da
 * agência. O conteúdo vem de `contractMailContent` (o mesmo do texto puro); o motivo escrito pelo
 * signatário ou pela agência sai literal, sem HTML interpretado.
 */
function ContractMail({
  name,
  data,
  branding,
}: {
  name: ContractMailName;
  data: unknown;
  branding: AgencyBranding;
}) {
  const content = contractMailContent(name, data, branding);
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

type ContractMailProps = { data: unknown; branding: AgencyBranding };

export function ContractSignatureRequestMail({ data, branding }: ContractMailProps) {
  return <ContractMail name="contract-signature-request" data={data} branding={branding} />;
}

export function ContractSignatureReminderMail({ data, branding }: ContractMailProps) {
  return <ContractMail name="contract-signature-reminder" data={data} branding={branding} />;
}

export function ContractAgencyTurnMail({ data, branding }: ContractMailProps) {
  return <ContractMail name="contract-agency-turn" data={data} branding={branding} />;
}

export function ContractSignerDeclinedMail({ data, branding }: ContractMailProps) {
  return <ContractMail name="contract-signer-declined" data={data} branding={branding} />;
}

export function ContractSignedMail({ data, branding }: ContractMailProps) {
  return <ContractMail name="contract-signed" data={data} branding={branding} />;
}

export function ContractVoidedMail({ data, branding }: ContractMailProps) {
  return <ContractMail name="contract-voided" data={data} branding={branding} />;
}
