import 'server-only';
import type { AgencyBranding } from '../branding';
import { invitationExpiryText, type MailTemplateData } from './definitions';
import { MailButton, MailFallbackLink, MailHeading, MailLayout, MailText } from './layout';

/** Convite (../resources/views/mail/user-invited.blade.php, AUTH-197). */
export function UserInvitedMail({
  data,
  branding,
}: {
  data: MailTemplateData<'user-invited'>;
  branding: AgencyBranding;
}) {
  return (
    <MailLayout branding={branding} preview={`Você foi convidado para o ${branding.name}.`}>
      <MailHeading>Você foi convidado para o {branding.name}</MailHeading>
      <MailText>
        {data.inviterName ? (
          <>
            <strong>{data.inviterName}</strong> convidou você
          </>
        ) : (
          'Você foi convidado'
        )}{' '}
        para entrar como <strong>{data.roleLabel}</strong>
        {data.clientName ? (
          <>
            {' '}
            no cliente <strong>{data.clientName}</strong>
          </>
        ) : null}
        .
      </MailText>
      <MailButton href={data.acceptUrl} color={branding.primaryColor}>
        Aceitar o convite
      </MailButton>
      <MailText muted>
        O link é pessoal e vale até {invitationExpiryText(data)}. Se você não esperava este convite,
        ignore este e-mail: nada acontece sem o aceite.
      </MailText>
      <MailFallbackLink href={data.acceptUrl} />
    </MailLayout>
  );
}
