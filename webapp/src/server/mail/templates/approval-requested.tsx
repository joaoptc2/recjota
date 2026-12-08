import 'server-only';
import { formatDateTime } from '@/server/lib/dates';
import { firstName } from '@/shared/rules/approvals';
import type { AgencyBranding } from '../branding';
import { approvalDueText, type MailTemplateData } from './definitions';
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
 * "Aprovação pendente" (../resources/views/mail/post-awaiting-approval.blade.php,
 * APROVACAO-152 a APROVACAO-154). Diferenças (ARQUITETURA, seção 21): a
 * legenda sai como texto literal, com as quebras de linha (no Laravel o
 * Markdown interpretava `**`, `#` e listas, APROVACAO-319); tipo e legenda,
 * saudação e assinatura em linhas próprias (APROVACAO-336); o rodapé diz até
 * quando o link vale de verdade, não o prazo de decisão (APROVACAO-196).
 */
export function ApprovalRequestedMail({
  data,
  branding,
}: {
  data: MailTemplateData<'approval-requested'>;
  branding: AgencyBranding;
}) {
  const greeting = firstName(data.recipientName);
  const due = approvalDueText(data);
  return (
    <MailLayout branding={branding} preview={`Um post de ${data.clientName} espera o seu aval.`}>
      <MailHeading>Um post espera por você</MailHeading>
      {greeting !== null && <MailText>Olá, {greeting}.</MailText>}
      <MailText>
        A equipe preparou um conteúdo para <strong>{data.clientName}</strong> e precisa do seu aval.
      </MailText>
      <MailPanel>
        <p style={{ margin: '0 0 8px', fontWeight: 700 }}>{data.postTypeLabel}</p>
        <MailUserText>{data.captionExcerpt}</MailUserText>
        {data.scheduledAt !== null && (
          <p style={{ margin: '8px 0 0' }}>
            Previsto para {formatDateTime(data.scheduledAt, data.timezone)}.
          </p>
        )}
      </MailPanel>
      <MailButton href={data.approvalUrl} color={branding.primaryColor}>
        Ver e aprovar
      </MailButton>
      <MailText>Não precisa de senha: o botão abre direto a tela de aprovação.</MailText>
      {due !== null && (
        <MailText>
          Se puder responder até <strong>{due}</strong>, mantemos o calendário no lugar.
        </MailText>
      )}
      <MailText>
        Se preferir ajustes, dá para pedir por essa mesma tela — a equipe recebe o seu recado com
        suas palavras.
      </MailText>
      <MailText>
        Obrigado,
        <br />
        {branding.name}
      </MailText>
      <MailText muted>
        Este link é pessoal e vale até {formatDateTime(data.linkExpiresAt, data.timezone)}. Se o
        post mudar, ele deixa de valer e a equipe envia um novo.
      </MailText>
      <MailFallbackLink href={data.approvalUrl} />
    </MailLayout>
  );
}
