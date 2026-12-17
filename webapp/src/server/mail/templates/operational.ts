import 'server-only';
import { z } from 'zod';
import { formatDateTime } from '@/server/lib/dates';
import { define } from './define';

/**
 * Os e-mails operacionais do Laravel que o passo D3 deixou prontos para as
 * Fases C e D dispararem (`PostPublished`, `PostPublishFailed`,
 * `PostRescheduledByQuota`, `SocialAccountExpired`, `CloudConnectionExpired`,
 * `MonthlyReportReady`, `SystemAlert`; APROVACAO-162 a APROVACAO-182). Mesmos
 * assuntos, textos e botões do Laravel (`resources/views/mail/*.blade.php`),
 * com as decisões da seção 21 da ARQUITETURA: texto do sistema ou do usuário
 * entra literal, sem Markdown (APROVACAO-319), cada informação na própria
 * linha (APROVACAO-336). Os dados são fixados no enfileiramento (o worker não
 * relê o post nem o cliente: cliente arquivado no meio não derruba o envio,
 * APROVACAO-321). Nenhum leva token: nenhum é sensível.
 */

const httpUrl = z.url({ protocol: /^https?$/ });
const isoDate = z.iso.datetime({ offset: true });

/** "{data no fuso do cliente}" ou o texto da ausência. */
export function mailDateOr(value: string | null, timeZone: string, fallback: string): string {
  return value === null ? fallback : formatDateTime(value, timeZone);
}

export const postPublishedData = z.object({
  clientName: z.string().min(1),
  /** `handle()` da conta, ou "conta" sem conta (APROVACAO-163). */
  account: z.string().min(1),
  scheduledAt: isoDate.nullable(),
  timezone: z.string().min(1),
  permalink: httpUrl.nullable(),
  postUrl: httpUrl,
});

export const postPublishFailedData = z.object({
  clientName: z.string().min(1),
  account: z.string().min(1),
  scheduledAt: isoDate.nullable(),
  timezone: z.string().min(1),
  /** Rótulo da etapa ("Criação do container", APROVACAO-166). */
  stageLabel: z.string().min(1),
  /** Motivo acionável que o motor gravou. */
  reason: z.string().min(1),
  postUrl: httpUrl,
});

export const postRescheduledByQuotaData = z.object({
  clientName: z.string().min(1),
  account: z.string().min(1),
  previousAt: isoDate,
  /** Novo horário; sem data, "indisponível" (APROVACAO-169). */
  newAt: isoDate.nullable(),
  timezone: z.string().min(1),
  limit: z.number().int().positive(),
  postUrl: httpUrl,
});

export const socialAccountExpiredData = z.object({
  clientName: z.string().min(1),
  account: z.string().min(1),
  reason: z.string().min(1),
  clientUrl: httpUrl,
});

export const cloudConnectionExpiredData = z.object({
  providerLabel: z.string().min(1),
  /** Sem cliente (conexão sem cliente), "um cliente" (APROVACAO-175). */
  clientName: z.string().nullable(),
  connectionLabel: z.string().min(1),
  reason: z.string().min(1),
  /** Página do cliente; sem cliente, o painel. */
  url: httpUrl,
});

export const monthlyReportReadyData = z.object({
  /** "Setembro/2026" (`Report::periodLabel`). */
  periodLabel: z.string().min(1),
  clientName: z.string().min(1),
  /** `/portal/relatorios` para quem é do cliente; `/painel/relatorios?cliente=…` para a agência. */
  reportsUrl: httpUrl,
  /** PDF anexado se ainda existir na entrega (`relatorio-AAAA-MM-{cliente}.pdf`). */
  attachment: z.object({ storagePath: z.string().min(1), filename: z.string().min(1) }).nullable(),
});

export const systemAlertData = z.object({
  title: z.string().min(1),
  message: z.string().min(1),
  action: z.string().min(1),
  url: httpUrl,
  /**
   * Os clientes que o texto cita (o alerta de tokens vencendo; não aparece no e-mail): pelos
   * ULIDs no job, a exclusão definitiva de um deles tira o e-mail da fila (LGPD, ARQUITETURA §30).
   */
  clientUlids: z.array(z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/)).optional(),
});

export function clientNameOrSomeone(name: string | null): string {
  return name ?? 'um cliente';
}

export const operationalTemplates = {
  'post-published': define({
    schema: postPublishedData,
    sensitive: false,
    aboutClient: () => true,
    subject: (data) => `Post publicado — ${data.clientName}`,
    text: (data, branding) =>
      [
        `Post publicado em ${data.account}`,
        '',
        `O post de ${data.clientName} agendado para ${mailDateOr(data.scheduledAt, data.timezone, 'sem data')} já está no ar.`,
        '',
        data.permalink === null
          ? 'O link público ainda não foi disponibilizado pelo Instagram; ele aparece no painel assim que existir.'
          : `Ver no Instagram: ${data.permalink}`,
        '',
        `Abrir no painel: ${data.postUrl}`,
        '',
        branding.name,
      ].join('\n'),
  }),
  'post-publish-failed': define({
    schema: postPublishFailedData,
    sensitive: false,
    aboutClient: () => true,
    subject: (data) => `Post não publicado — ${data.clientName}`,
    text: (data, branding) =>
      [
        `Um post de ${data.clientName} não foi publicado`,
        '',
        `O post agendado para ${mailDateOr(data.scheduledAt, data.timezone, 'sem data')} na conta ${data.account} falhou na etapa ${data.stageLabel} e o sistema não vai tentar de novo sozinho.`,
        '',
        data.reason,
        '',
        `Abrir o post: ${data.postUrl}`,
        '',
        'Depois de corrigir a causa, reagende o post no painel para que ele volte para a fila.',
        '',
        branding.name,
      ].join('\n'),
  }),
  'post-rescheduled-by-quota': define({
    schema: postRescheduledByQuotaData,
    sensitive: false,
    aboutClient: () => true,
    subject: (data) => `Post adiado por limite do Instagram — ${data.clientName}`,
    text: (data, branding) =>
      [
        `Post adiado: ${data.account} atingiu o limite do Instagram`,
        '',
        `O Instagram permite no máximo ${data.limit} publicações por conta a cada 24 horas, e a conta ${data.account} (${data.clientName}) já usou todas.`,
        '',
        `O post que sairia em ${formatDateTime(data.previousAt, data.timezone)} foi reagendado automaticamente para ${mailDateOr(data.newAt, data.timezone, 'indisponível')}, o primeiro horário em que há garantia de vaga.`,
        '',
        `Ver o post: ${data.postUrl}`,
        '',
        'Se esse horário não servir, abra o post e escolha outro — desde que respeite o limite da conta.',
        '',
        branding.name,
      ].join('\n'),
  }),
  'social-account-expired': define({
    schema: socialAccountExpiredData,
    sensitive: false,
    aboutClient: () => true,
    subject: (data) => `Reconecte o Instagram de ${data.clientName}`,
    text: (data, branding) =>
      [
        `O Instagram de ${data.clientName} precisa ser reconectado`,
        '',
        `A conta ${data.account} perdeu o acesso e os próximos posts agendados para ela não serão publicados até que alguém reconecte.`,
        '',
        data.reason,
        '',
        `Reconectar agora: ${data.clientUrl}`,
        '',
        'Abra a página do cliente, clique em Reconectar ao lado da conta e autorize com um perfil que administre essa conta no Instagram. Leva menos de um minuto.',
        '',
        branding.name,
      ].join('\n'),
  }),
  'cloud-connection-expired': define({
    schema: cloudConnectionExpiredData,
    sensitive: false,
    // Com o nome do cliente, o marcador é obrigatório (o do arquivado, "um cliente", vai também).
    aboutClient: (data) => data.clientName !== null,
    subject: (data) =>
      `Reconecte o ${data.providerLabel} de ${clientNameOrSomeone(data.clientName)}`,
    text: (data, branding) =>
      [
        `O ${data.providerLabel} de ${clientNameOrSomeone(data.clientName)} precisa ser reconectado`,
        '',
        `A conexão com a conta ${data.connectionLabel} perdeu o acesso. Posts que usam arquivos dessa nuvem não serão publicados até que alguém reconecte.`,
        '',
        data.reason,
        '',
        `Reconectar agora: ${data.url}`,
        '',
        'Abra a página do cliente, clique em Reconectar ao lado da conexão e autorize com a mesma conta. Os arquivos já importados continuam na biblioteca.',
        '',
        branding.name,
      ].join('\n'),
  }),
  'monthly-report-ready': define({
    schema: monthlyReportReadyData,
    sensitive: false,
    aboutClient: () => true,
    subject: (data) => `Relatório de ${data.periodLabel} — ${data.clientName}`,
    text: (data, branding) =>
      [
        `Relatório de ${data.periodLabel} — ${data.clientName}`,
        '',
        'O relatório mensal de resultados no Instagram está pronto. O PDF vai em anexo e também fica disponível para download a qualquer momento.',
        '',
        `Ver relatórios: ${data.reportsUrl}`,
        '',
        'Os números vêm direto da API do Instagram. Quando um dado não é informado pela plataforma, o relatório mostra "indisponível" em vez de estimar.',
        '',
        branding.name,
      ].join('\n'),
    attachments: (data) =>
      data.attachment === null
        ? []
        : [
            {
              storagePath: data.attachment.storagePath,
              filename: data.attachment.filename,
              contentType: 'application/pdf',
            },
          ],
  }),
  'system-alert': define({
    schema: systemAlertData,
    sensitive: false,
    subject: (data, branding) => `[${branding.name}] ${data.title}`,
    text: (data, branding) =>
      [
        data.title,
        '',
        data.message,
        '',
        data.action,
        '',
        `Abrir a saúde do sistema: ${data.url}`,
        '',
        'Este aviso é enviado no máximo uma vez a cada 12 horas por tipo de problema.',
        '',
        branding.name,
      ].join('\n'),
  }),
} as const;
