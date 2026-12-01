import 'server-only';
import type { AgencyBranding } from '../branding';
import type { MailTemplateData } from './definitions';
import { MailButton, MailFallbackLink, MailHeading, MailLayout, MailText } from './layout';

/** Redefinição de senha (no Laravel, o e-mail padrão em inglês do framework, AUTH-199). */
export function PasswordResetMail({
  data,
  branding,
}: {
  data: MailTemplateData<'password-reset'>;
  branding: AgencyBranding;
}) {
  return (
    <MailLayout branding={branding} preview="Crie uma nova senha para entrar.">
      <MailHeading>Redefinição de senha</MailHeading>
      <MailText>Olá, {data.name}.</MailText>
      <MailText>
        Recebemos um pedido para redefinir a senha da sua conta no {branding.name}. Clique no botão
        para criar uma nova senha.
      </MailText>
      <MailButton href={data.resetUrl} color={branding.primaryColor}>
        Redefinir senha
      </MailButton>
      <MailText muted>
        O link vale por {data.expiresInMinutes} minutos e só funciona uma vez. Se você não pediu a
        redefinição, ignore este e-mail: a sua senha continua a mesma.
      </MailText>
      <MailFallbackLink href={data.resetUrl} />
    </MailLayout>
  );
}
