/**
 * Relações polimórficas (morph) — `comments.commentable_*`,
 * `activity_log.subject_*`/`causer_*`, `notifications.notifiable_*`.
 *
 * O Laravel grava o nome da classe PHP (`App\Models\Post`); o webapp grava um
 * apelido estável em snake_case. O importador converte com `LARAVEL_MORPH_CLASSES`. Os
 * apelidos das entidades que só o webapp tem (galerias) ficam fora desse mapa.
 */
export const MorphType = Object.freeze({
  Brief: 'brief',
  Client: 'client',
  ClientSetting: 'client_setting',
  CloudConnection: 'cloud_connection',
  /** Só do webapp (ESPEC-FASES-2-4, G.3.4): fora de `LARAVEL_MORPH_CLASSES`. */
  CommercialLead: 'commercial_lead',
  /** Só do webapp (ESPEC-FASES-2-4, G.3.4): a linha única das Configurações → Comercial. */
  CommercialSettings: 'commercial_settings',
  /** Só do webapp (ESPEC-FASES-2-4, G.3.4). */
  Contract: 'contract',
  /** Só do webapp (ESPEC-FASES-2-4, F.3.3): fora de `LARAVEL_MORPH_CLASSES`. */
  Gallery: 'gallery',
  Post: 'post',
  /** Só do webapp (ESPEC-FASES-2-4, G.3.4). */
  Quote: 'quote',
  /** Só do webapp (ESPEC-FASES-2-4, G.3.4). */
  ServiceCatalogItem: 'service_catalog_item',
  SocialAccount: 'social_account',
  User: 'user',
  // Só do webapp (ESPEC-FASE-5, A.7; trilha F0): fora de `LARAVEL_MORPH_CLASSES`. Auditoria das
  // entidades novas e o comentário em tema da pauta (`content_idea`).
  ApprovalGuest: 'approval_guest',
  ClientComplianceProfile: 'client_compliance_profile',
  ContentIdea: 'content_idea',
  ImageConsent: 'image_consent',
  MaterialRequest: 'material_request',
  PostComplianceCheck: 'post_compliance_check',
} as const);
export type MorphType = (typeof MorphType)[keyof typeof MorphType];

/** O que recebia comentário no Laravel (Post e Brief têm `comments()`): o que o importador aceita. */
export const LARAVEL_COMMENTABLE_TYPES = Object.freeze([MorphType.Post, MorphType.Brief] as const);

/**
 * O que pode receber comentário: os do Laravel e, só no webapp, o tema da pauta (ESPEC-FASE-5,
 * A-D13; CHECK `comments_commentable_type_check` recriado na migration 0018).
 */
export const COMMENTABLE_TYPES = Object.freeze([
  ...LARAVEL_COMMENTABLE_TYPES,
  MorphType.ContentIdea,
] as const);
export type CommentableType = (typeof COMMENTABLE_TYPES)[number];

/** Classe PHP do Laravel → apelido do webapp (para o importador). */
export const LARAVEL_MORPH_CLASSES: Readonly<Record<string, MorphType>> = Object.freeze({
  'App\\Models\\Brief': MorphType.Brief,
  'App\\Models\\Client': MorphType.Client,
  'App\\Models\\ClientSetting': MorphType.ClientSetting,
  'App\\Models\\CloudConnection': MorphType.CloudConnection,
  'App\\Models\\Post': MorphType.Post,
  'App\\Models\\SocialAccount': MorphType.SocialAccount,
  'App\\Models\\User': MorphType.User,
});
