import 'server-only';
import { formatDateTime } from '@/server/lib/dates';
import type { AgencyBranding } from '../branding';
import type { MailTemplateData } from './definitions';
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
 * "Faltam poucas horas" (../resources/views/mail/approval-deadline.blade.php,
 * APROVACAO-156, APROVACAO-157). Diferença: o Laravel pedia "responda este
 * e-mail", mas o remetente é "não-responda" e não há reply-to
 * (APROVACAO-197); aqui o texto manda falar com a equipe (o rodapé traz o
 * e-mail de suporte da agência, quando configurado).
 */
export function ApprovalDeadlineMail({
  data,
  branding,
}: {
  data: MailTemplateData<'approval-deadline'>;
  branding: AgencyBranding;
}) {
  return (
    <MailLayout
      branding={branding}
      preview={`O prazo de um post de ${data.clientName} está acabando.`}
    >
      <MailHeading>Faltam poucas horas</MailHeading>
      <MailText>
        O prazo para decidir sobre este post de <strong>{data.clientName}</strong> termina em{' '}
        <strong>{formatDateTime(data.dueAt, data.timezone)}</strong>.
      </MailText>
      <MailPanel>
        <MailUserText>{data.postLabel}</MailUserText>
      </MailPanel>
      <MailButton href={data.approvalUrl} color={branding.primaryColor}>
        Decidir agora
      </MailButton>
      <MailText>
        Um toque resolve. Se precisar de mais tempo, fale com a equipe da agência para reagendar.
      </MailText>
      <MailText>{branding.name}</MailText>
      <MailFallbackLink href={data.approvalUrl} />
    </MailLayout>
  );
}
