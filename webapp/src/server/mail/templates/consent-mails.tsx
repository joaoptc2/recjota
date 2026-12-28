import 'server-only';
import type { AgencyBranding } from '../branding';
import {
  consentExpiredSentences,
  consentExpiringSentences,
  consentRevokedSentences,
} from './consent-definitions';
import type { MailTemplateData } from './definitions';
import { MailButton, MailFallbackLink, MailHeading, MailLayout, MailText } from './layout';

/**
 * Componentes JSX dos e-mails de `consent-definitions.ts` (grupo da trilha C1). `render.tsx` junta
 * `...consentMailComponents` e o tipo de lá exige um componente para cada template do grupo, com
 * os dados do schema dele. Nenhum nome de pessoa: só o cliente, contagens e o link do termo.
 */

function ConsentRevokedMail({
  data,
  branding,
}: {
  data: MailTemplateData<'consent-revoked'>;
  branding: AgencyBranding;
}) {
  const s = consentRevokedSentences(data);
  return (
    <MailLayout branding={branding} preview={`${s.subject} · ${branding.name}`}>
      <MailHeading>{s.subject}</MailHeading>
      {s.greeting !== null && <MailText>Olá, {s.greeting}.</MailText>}
      <MailText>{s.lead}</MailText>
      {s.takedown !== null && <MailText>{s.takedown}</MailText>}
      <MailButton href={data.consentUrl} color={branding.primaryColor}>
        {s.button}
      </MailButton>
      <MailText>{branding.name}</MailText>
      <MailFallbackLink href={data.consentUrl} />
    </MailLayout>
  );
}

function ConsentExpiringMail({
  data,
  branding,
}: {
  data: MailTemplateData<'consent-expiring'>;
  branding: AgencyBranding;
}) {
  const s = consentExpiringSentences(data);
  return (
    <MailLayout branding={branding} preview={`${s.subject} · ${branding.name}`}>
      <MailHeading>{s.subject}</MailHeading>
      {s.greeting !== null && <MailText>Olá, {s.greeting}.</MailText>}
      <MailText>{s.lead}</MailText>
      <MailText>{s.next}</MailText>
      <MailButton href={data.consentUrl} color={branding.primaryColor}>
        {s.button}
      </MailButton>
      <MailText>{branding.name}</MailText>
      <MailFallbackLink href={data.consentUrl} />
    </MailLayout>
  );
}

function ConsentExpiredMail({
  data,
  branding,
}: {
  data: MailTemplateData<'consent-expired'>;
  branding: AgencyBranding;
}) {
  const s = consentExpiredSentences(data);
  return (
    <MailLayout branding={branding} preview={`${s.subject} · ${branding.name}`}>
      <MailHeading>{s.subject}</MailHeading>
      {s.greeting !== null && <MailText>Olá, {s.greeting}.</MailText>}
      <MailText>{s.lead}</MailText>
      {s.takedown !== null && <MailText>{s.takedown}</MailText>}
      <MailText>{s.next}</MailText>
      <MailButton href={data.consentUrl} color={branding.primaryColor}>
        {s.button}
      </MailButton>
      <MailText>{branding.name}</MailText>
      <MailFallbackLink href={data.consentUrl} />
    </MailLayout>
  );
}

export const consentMailComponents = {
  'consent-revoked': ConsentRevokedMail,
  'consent-expiring': ConsentExpiringMail,
  'consent-expired': ConsentExpiredMail,
} as const;
