import { defineEnum, frozenList } from './define';

/**
 * Trilha da galeria (`gallery_events`, ESPEC-FASES-2-4, F.3.1): atividade e acesso. Os corações
 * não viram evento; "abriu" entra no máximo um por pessoa a cada 30 min. Só do webapp.
 */
const base = defineEnum(
  'GalleryEventKind',
  {
    Opened: 'opened',
    PinFailed: 'pin_failed',
    LinkLocked: 'link_locked',
    LinkIssued: 'link_issued',
    LinkRevoked: 'link_revoked',
    Published: 'published',
    Submitted: 'submitted',
    Reopened: 'reopened',
    SelectionRegistered: 'selection_registered',
    Released: 'released',
    ExtrasPaid: 'extras_paid',
    DownloadedItem: 'downloaded_item',
    ZipRequested: 'zip_requested',
    ZipDownloaded: 'zip_downloaded',
    Closed: 'closed',
    Reactivated: 'reactivated',
    ReminderSent: 'reminder_sent',
    DeadlinePassed: 'deadline_passed',
    // Fase 5 (ESPEC-FASE-5, G.3; migration 0021): prazo prorrogado, extras lançadas no financeiro
    // e fotos apagadas do servidor.
    DeadlineExtended: 'deadline_extended',
    ExtrasBilled: 'extras_billed',
    MediaPurged: 'media_purged',
  },
  {
    opened: 'Abriu a galeria',
    pin_failed: 'Errou o PIN',
    link_locked: 'Link bloqueado',
    link_issued: 'Link gerado',
    link_revoked: 'Link desativado',
    published: 'Galeria publicada',
    submitted: 'Escolha enviada',
    reopened: 'Seleção reaberta',
    selection_registered: 'Escolha registrada pela agência',
    released: 'Download liberado',
    // Desde a Fase 5 quem marca pago é o recebimento no financeiro (G5-D19); o evento antigo, sem
    // `via`, mostra `legacyExtrasPaidLabel`.
    extras_paid: 'Extras pagas no financeiro',
    downloaded_item: 'Baixou uma foto',
    zip_requested: 'Pediu o .zip',
    zip_downloaded: 'Baixou o .zip',
    closed: 'Galeria encerrada',
    reactivated: 'Galeria reativada',
    reminder_sent: 'Lembrete enviado',
    deadline_passed: 'Prazo de escolha vencido',
    deadline_extended: 'Prazo prorrogado',
    extras_billed: 'Extras lançadas no financeiro',
    media_purged: 'Fotos apagadas',
  },
);
export type GalleryEventKind = (typeof base.values)[number];

const K = base;

/**
 * Eventos que guardam IP e navegador (F.3.2): os de acesso e de prova. Nos outros as colunas
 * ficam nulas.
 */
const WITH_REQUEST_META = frozenList<GalleryEventKind>(
  K.Opened,
  K.PinFailed,
  K.LinkLocked,
  K.Submitted,
  K.DownloadedItem,
  K.ZipDownloaded,
);

/** Eventos de segurança: retenção menor (90 dias; os outros, 365). */
const SECURITY = frozenList<GalleryEventKind>(K.PinFailed, K.LinkLocked);

export const GalleryEventKind = Object.freeze({
  ...base,

  /** O evento guarda IP e navegador? */
  keepsRequestMeta(kind: GalleryEventKind): boolean {
    return WITH_REQUEST_META.includes(kind);
  },

  /** Evento de segurança (PIN errado, link bloqueado)? */
  isSecurity(kind: GalleryEventKind): boolean {
    return SECURITY.includes(kind);
  },

  /**
   * Rótulo da linha da atividade. `extras_paid` gravado antes da Fase 5 (o botão "marcar como
   * pagas", sem `via` nos detalhes) continua com o texto antigo; o de agora vem do recebimento no
   * financeiro (`via: 'financeiro'`, LENTE-06 da revisão das ondas 1 a 4).
   */
  activityLabel(kind: GalleryEventKind, details: unknown): string {
    if (kind === K.ExtrasPaid && !isFinanceDetails(details)) {
      return LEGACY_EXTRAS_PAID_LABEL;
    }
    return base.label(kind);
  },
});

/** Texto do `extras_paid` antigo (marcado à mão, antes do financeiro). */
const LEGACY_EXTRAS_PAID_LABEL = 'Extras marcadas como pagas (antes do financeiro)';

function isFinanceDetails(details: unknown): boolean {
  return (
    typeof details === 'object' &&
    details !== null &&
    (details as { via?: unknown }).via === 'financeiro'
  );
}
