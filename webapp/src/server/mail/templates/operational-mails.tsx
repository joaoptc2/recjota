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
import { clientNameOrSomeone, mailDateOr } from './operational';

/**
 * E-mails operacionais (`resources/views/mail/*.blade.php`, APROVACAO-163 a
 * APROVACAO-182) em JSX, com a moldura da agência (`MailLayout`). Texto do
 * sistema ou do usuário (motivo da falha, mensagem do alerta) entra literal,
 * com as quebras de linha (`MailUserText`, APROVACAO-319); o `**negrito**`
 * do Markdown virou `<strong>`. Os botões usam a cor da agência (decisão da
 * adaptação 10, APROVACAO-320); "Post não publicado" e "Alerta do sistema"
 * não mudam de cor, como o `->error()` do Laravel, que não mudava nada
 * visível.
 */

type OperationalTemplate =
  | 'post-published'
  | 'post-publish-failed'
  | 'post-rescheduled-by-quota'
  | 'social-account-expired'
  | 'cloud-connection-expired'
  | 'monthly-report-ready'
  | 'system-alert';

interface Props<N extends OperationalTemplate> {
  data: MailTemplateData<N>;
  branding: AgencyBranding;
}

function Signature({ branding }: { branding: AgencyBranding }) {
  return <MailText>{branding.name}</MailText>;
}

/** "Post publicado" (`PostPublished`, APROVACAO-163). */
export function PostPublishedMail({ data, branding }: Props<'post-published'>) {
  const title = `Post publicado em ${data.account}`;
  return (
    <MailLayout branding={branding} preview={`${title} — ${data.clientName}`}>
      <MailHeading>{title}</MailHeading>
      <MailText>
        O post de <strong>{data.clientName}</strong> agendado para{' '}
        {mailDateOr(data.scheduledAt, data.timezone, 'sem data')} já está no ar.
      </MailText>
      {data.permalink === null ? (
        <MailText>
          O link público ainda não foi disponibilizado pelo Instagram; ele aparece no painel assim
          que existir.
        </MailText>
      ) : (
        <MailButton href={data.permalink} color={branding.primaryColor}>
          Ver no Instagram
        </MailButton>
      )}
      <MailButton href={data.postUrl} color={branding.primaryColor}>
        Abrir no painel
      </MailButton>
      <Signature branding={branding} />
      <MailFallbackLink href={data.postUrl} />
    </MailLayout>
  );
}

/** "Post não publicado" (`PostPublishFailed`, APROVACAO-166). */
export function PostPublishFailedMail({ data, branding }: Props<'post-publish-failed'>) {
  const title = `Um post de ${data.clientName} não foi publicado`;
  return (
    <MailLayout branding={branding} preview={title}>
      <MailHeading>{title}</MailHeading>
      <MailText>
        O post agendado para{' '}
        <strong>{mailDateOr(data.scheduledAt, data.timezone, 'sem data')}</strong> na conta{' '}
        <strong>{data.account}</strong> falhou na etapa <em>{data.stageLabel}</em> e o sistema{' '}
        <strong>não vai tentar de novo sozinho</strong>.
      </MailText>
      <MailPanel>
        <MailUserText>{data.reason}</MailUserText>
      </MailPanel>
      <MailButton href={data.postUrl} color={branding.primaryColor}>
        Abrir o post
      </MailButton>
      <MailText>
        Depois de corrigir a causa, reagende o post no painel para que ele volte para a fila.
      </MailText>
      <Signature branding={branding} />
      <MailFallbackLink href={data.postUrl} />
    </MailLayout>
  );
}

/** "Post adiado por limite" (`PostRescheduledByQuota`, APROVACAO-169). */
export function PostRescheduledByQuotaMail({ data, branding }: Props<'post-rescheduled-by-quota'>) {
  const title = `Post adiado: ${data.account} atingiu o limite do Instagram`;
  return (
    <MailLayout branding={branding} preview={title}>
      <MailHeading>{title}</MailHeading>
      <MailText>
        O Instagram permite no máximo{' '}
        <strong>{data.limit} publicações por conta a cada 24 horas</strong>, e a conta{' '}
        <strong>{data.account}</strong> ({data.clientName}) já usou todas.
      </MailText>
      <MailText>
        O post que sairia em <strong>{formatDateTime(data.previousAt, data.timezone)}</strong> foi
        reagendado automaticamente para{' '}
        <strong>{mailDateOr(data.newAt, data.timezone, 'indisponível')}</strong>, o primeiro horário
        em que há garantia de vaga.
      </MailText>
      <MailButton href={data.postUrl} color={branding.primaryColor}>
        Ver o post
      </MailButton>
      <MailText>
        Se esse horário não servir, abra o post e escolha outro — desde que respeite o limite da
        conta.
      </MailText>
      <Signature branding={branding} />
      <MailFallbackLink href={data.postUrl} />
    </MailLayout>
  );
}

/** "Reconecte o Instagram" (`SocialAccountExpired`, APROVACAO-172). */
export function SocialAccountExpiredMail({ data, branding }: Props<'social-account-expired'>) {
  const title = `O Instagram de ${data.clientName} precisa ser reconectado`;
  return (
    <MailLayout branding={branding} preview={title}>
      <MailHeading>{title}</MailHeading>
      <MailText>
        A conta <strong>{data.account}</strong> perdeu o acesso e os próximos posts agendados para
        ela <strong>não serão publicados</strong> até que alguém reconecte.
      </MailText>
      <MailPanel>
        <MailUserText>{data.reason}</MailUserText>
      </MailPanel>
      <MailButton href={data.clientUrl} color={branding.primaryColor}>
        Reconectar agora
      </MailButton>
      <MailText>
        Abra a página do cliente, clique em <strong>Reconectar</strong> ao lado da conta e autorize
        com um perfil que administre essa conta no Instagram. Leva menos de um minuto.
      </MailText>
      <Signature branding={branding} />
      <MailFallbackLink href={data.clientUrl} />
    </MailLayout>
  );
}

/** "Reconecte a nuvem" (`CloudConnectionExpired`, APROVACAO-175). */
export function CloudConnectionExpiredMail({ data, branding }: Props<'cloud-connection-expired'>) {
  const title = `O ${data.providerLabel} de ${clientNameOrSomeone(data.clientName)} precisa ser reconectado`;
  return (
    <MailLayout branding={branding} preview={title}>
      <MailHeading>{title}</MailHeading>
      <MailText>
        A conexão com a conta <strong>{data.connectionLabel}</strong> perdeu o acesso. Posts que
        usam arquivos dessa nuvem <strong>não serão publicados</strong> até que alguém reconecte.
      </MailText>
      <MailPanel>
        <MailUserText>{data.reason}</MailUserText>
      </MailPanel>
      <MailButton href={data.url} color={branding.primaryColor}>
        Reconectar agora
      </MailButton>
      <MailText>
        Abra a página do cliente, clique em <strong>Reconectar</strong> ao lado da conexão e
        autorize com a mesma conta. Os arquivos já importados continuam na biblioteca.
      </MailText>
      <Signature branding={branding} />
      <MailFallbackLink href={data.url} />
    </MailLayout>
  );
}

/** "Relatório do mês" (`MonthlyReportReady`, APROVACAO-178). */
export function MonthlyReportReadyMail({ data, branding }: Props<'monthly-report-ready'>) {
  const title = `Relatório de ${data.periodLabel} — ${data.clientName}`;
  return (
    <MailLayout branding={branding} preview={title}>
      <MailHeading>{title}</MailHeading>
      <MailText>
        O relatório mensal de resultados no Instagram está pronto. O PDF vai em anexo e também fica
        disponível para download a qualquer momento.
      </MailText>
      <MailButton href={data.reportsUrl} color={branding.primaryColor}>
        Ver relatórios
      </MailButton>
      <MailText>
        Os números vêm direto da API do Instagram. Quando um dado não é informado pela plataforma, o
        relatório mostra "indisponível" em vez de estimar.
      </MailText>
      <Signature branding={branding} />
      <MailFallbackLink href={data.reportsUrl} />
    </MailLayout>
  );
}

/** "Alerta do sistema" (`SystemAlert`, APROVACAO-182). */
export function SystemAlertMail({ data, branding }: Props<'system-alert'>) {
  return (
    <MailLayout branding={branding} preview={data.title}>
      <MailHeading>{data.title}</MailHeading>
      <div style={{ margin: '0 0 16px' }}>
        <MailUserText>{data.message}</MailUserText>
      </div>
      <MailPanel>
        <MailUserText>{data.action}</MailUserText>
      </MailPanel>
      <MailButton href={data.url} color={branding.primaryColor}>
        Abrir a saúde do sistema
      </MailButton>
      <MailText>
        Este aviso é enviado no máximo uma vez a cada 12 horas por tipo de problema.
      </MailText>
      <Signature branding={branding} />
      <MailFallbackLink href={data.url} />
    </MailLayout>
  );
}
