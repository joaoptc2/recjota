import 'server-only';
import type { AgencyBranding } from '../branding';
import type { MailTemplateData } from './definitions';
import { MailHeading, MailLayout, MailText } from './layout';
import { emailOtpSentences } from './otp-definitions';

/**
 * O e-mail do código (ESPEC-FASES-2-4, A.5; passo C2) em JSX, com a moldura da agência. O código
 * aparece grande, em fonte mono e com espaço entre os dígitos só na apresentação (o texto copiado
 * continua sendo os 6 números juntos, por `letter-spacing`). A prévia da caixa de entrada não leva o
 * código.
 */
export function EmailOtpMail({
  data,
  branding,
}: {
  data: MailTemplateData<'email-otp'>;
  branding: AgencyBranding;
}) {
  const s = emailOtpSentences(data, branding);
  return (
    <MailLayout branding={branding} preview={`Seu código de confirmação · ${branding.name}`}>
      <MailHeading>Seu código de confirmação</MailHeading>
      {s.greeting !== null && <MailText>Olá, {s.greeting}.</MailText>}
      <MailText>{s.lead}</MailText>
      <p
        style={{
          margin: '0 0 16px',
          padding: '12px 16px',
          backgroundColor: '#f4f4f5',
          borderRadius: 8,
          color: '#0a0a0a',
          fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
          fontSize: 28,
          fontWeight: 700,
          letterSpacing: '0.3em',
          textAlign: 'center',
        }}
      >
        {data.otpCode}
      </p>
      <MailText>{s.validity}</MailText>
      <MailText>{s.warning}</MailText>
      <MailText muted>{s.notYou}</MailText>
      <MailText>{branding.name}</MailText>
    </MailLayout>
  );
}
