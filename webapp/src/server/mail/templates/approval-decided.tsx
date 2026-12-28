import 'server-only';
import type { AgencyBranding } from '../branding';
import { deciderLabel, type MailTemplateData } from './definitions';
import { MailButton, MailHeading, MailLayout, MailPanel, MailText, MailUserText } from './layout';

/**
 * Aviso à equipe da decisão do cliente (../resources/views/mail/approval-decided.blade.php,
 * APROVACAO-159, APROVACAO-160). Cliente, post e versão em linhas próprias
 * (no Laravel o Markdown os juntava numa linha, APROVACAO-336); a nota sai
 * como texto literal com as quebras (APROVACAO-319).
 */
export function ApprovalDecidedMail({
  data,
  branding,
}: {
  data: MailTemplateData<'approval-decided'>;
  branding: AgencyBranding;
}) {
  const title = `${deciderLabel(data)} ${data.verb} um post`;
  return (
    <MailLayout branding={branding} preview={`${title} — ${data.clientName}`}>
      <MailHeading>{title}</MailHeading>
      <MailText>
        <strong>Cliente:</strong> {data.clientName}
        <br />
        <strong>Post:</strong> {data.postLabel}
        <br />
        <strong>Versão decidida:</strong> {data.postVersion}
        {data.roundNote != null && (
          <>
            <br />
            <strong>Rodadas:</strong> {data.roundNote}
          </>
        )}
      </MailText>
      {data.note !== null && (
        <MailPanel>
          <MailUserText>{data.note}</MailUserText>
        </MailPanel>
      )}
      <MailButton href={data.postUrl} color={branding.primaryColor}>
        Abrir no painel
      </MailButton>
      <MailText>{branding.name}</MailText>
    </MailLayout>
  );
}
