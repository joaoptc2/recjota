import 'server-only';
import type {
  ContentIdeaStatus,
  ContractStatus,
  ContractVersionStatus,
  FinanceDirection,
  FinanceEntryStatus,
  FinanceInvoiceStatus,
  FinanceRecurrenceStatus,
  GalleryStatus,
  LeadStatus,
  MaterialItemStatus,
  MaterialRequestStatus,
  PostStatus,
  QuoteStatus,
  QuoteVersionStatus,
  RoleName,
  SignerParty,
  UserType,
} from '@/shared/enums';

/**
 * Formas mínimas dos registros que as policies recebem. Quem chama carrega o
 * registro (por ULID, sem escopo de tenant) e passa a linha do Drizzle —
 * qualquer objeto com estes campos serve.
 */

/** Registro que pertence a um cliente (`client_id`). */
export interface ClientOwned {
  clientId: number;
}

/** Registro com `client_id` anulável (convite e configuração: nulo = da agência). */
export interface MaybeClientOwned {
  clientId: number | null;
}

/** Convite: o papel decide quem o alcança (papel de agência só owner/admin). */
export interface InvitationRecord extends MaybeClientOwned {
  role: RoleName;
}

export interface ClientRecord {
  id: number;
}

export interface PostRecord extends ClientOwned {
  status: PostStatus;
  /** Post excluído (soft delete) conta como inexistente nas policies dos filhos. */
  deletedAt?: Date | null;
}

export interface CommentRecord extends ClientOwned {
  isInternal: boolean;
  userId: number | null;
}

export interface SocialAccountRecord extends ClientOwned {
  deletedAt?: Date | null;
}

/** Registro filho de post (mídia, versão, métrica, log): `post` nulo = pai inexistente. */
export interface PostChild {
  post: PostRecord | null;
}

/** Registro filho de conta social (métrica diária, cota). */
export interface SocialAccountChild {
  socialAccount: SocialAccountRecord | null;
}

/**
 * Usuário alvo da UserPolicy. `clientIds` = clientes vinculados ao alvo
 * (não arquivados), para a regra "compartilham ao menos um cliente".
 */
export interface UserTarget {
  id: number;
  type: UserType;
  clientIds: readonly number[];
}

/**
 * Galeria (ESPEC-FASES-2-4, F.4): a policy decide pelo cliente, pela situação (o cliente nunca vê
 * rascunho) e pela marca de paciente (só quem decide no portal vê).
 */
export interface GalleryRecord extends ClientOwned {
  status: GalleryStatus;
  containsPatients: boolean;
}

/** Registro filho de galeria (item, pessoa, comentário, comprovante, .zip): `gallery` nulo = pai inexistente (nega). */
export interface GalleryChild {
  gallery: GalleryRecord | null;
}

/**
 * Orçamento (ESPEC-FASES-2-4, G.4): do cliente **ou** do contato que ainda não é cliente. Com
 * cliente, a policy decide pelo alcance do cliente; com contato, pelo responsável pelo orçamento
 * (`ownerUserId`) ou pelo contato (`leadOwnerUserId`), ou por quem vê todos os clientes.
 */
export interface QuoteRecord {
  clientId: number | null;
  leadId: number | null;
  ownerUserId: number | null;
  leadOwnerUserId: number | null;
  status: QuoteStatus;
  /** Sequencial do número (nulo até o 1º envio): só o rascunho sem número se apaga. */
  numberSeq?: number | null;
}

/** Contrato (G.4): sempre de um cliente. */
export interface ContractRecord extends ClientOwned {
  status: ContractStatus;
}

/** Contato em negociação (G.4): responsável, quem cadastrou e se já virou cliente. */
export interface CommercialLeadRecord {
  ownerUserId: number | null;
  createdBy: number | null;
  status: LeadStatus;
}

/** Versão do orçamento: `quote` nulo = pai inexistente (nega). */
export interface QuoteVersionRecord {
  quote: QuoteRecord | null;
  status: QuoteVersionStatus;
}

/** Versão do contrato: `contract` nulo = pai inexistente (nega). */
export interface ContractVersionRecord {
  contract: ContractRecord | null;
  status: ContractVersionStatus;
}

/** Signatário: o contrato pai e o e-mail definido pela agência (quem assina no portal). */
export interface ContractSignerRecord {
  contract: ContractRecord | null;
  party: SignerParty;
  email: string;
}

/** Link público do comercial: o documento pai (orçamento ou contrato). */
export interface CommercialLinkRecord {
  quote: QuoteRecord | null;
  contract: ContractRecord | null;
}

/** Pai carregado e não excluído? (A relação do Laravel escondia excluídos, AUTH-317.) */
export function existing<T extends { deletedAt?: Date | null }>(record: T | null): T | null {
  if (record === null || (record.deletedAt !== undefined && record.deletedAt !== null)) {
    return null;
  }
  return record;
}

// ---------------------------------------------------------------------------
// Financeiro (ESPEC-FASES-2-4, H.4; passo F4-2)

/**
 * Título a receber ou a pagar. O a receber é do cliente (`client_id`, nulo só depois da
 * anonimização da LGPD); o a pagar é da agência (o `client_id` dele só liga o custo à margem).
 */
export interface FinanceEntryRecord {
  direction: FinanceDirection;
  clientId: number | null;
  status: FinanceEntryStatus;
  /** "Mostrar ao cliente no portal" (o portal só vê o a receber com isto ligado). */
  clientVisible: boolean;
  /** Anonimizado pela exclusão LGPD: fica para a retenção fiscal e não muda mais. */
  anonymizedAt?: Date | null;
}

/** Categoria: a de sistema (`system_key`) só renomeia, nunca arquiva. */
export interface FinanceCategoryRecord {
  systemKey: string | null;
}

/** Fee mensal: sempre de um cliente. */
export interface FinanceRecurrenceRecord extends ClientOwned {
  status: FinanceRecurrenceStatus;
}

/** Recebimento ou pagamento: o título pai (`entry` nulo = pai inexistente, nega). */
export interface FinancePaymentRecord {
  entry: FinanceEntryRecord | null;
  voidedAt: Date | null;
}

/** Nota fiscal registrada: `client_id` nulo depois da exclusão LGPD. */
export interface FinanceInvoiceRecord {
  clientId: number | null;
  status: FinanceInvoiceStatus;
  visibleToClient: boolean;
}

/** Arquivo: exatamente um dono (título ou nota) e se o cliente vê. */
export interface FinanceFileRecord {
  entry: FinanceEntryRecord | null;
  invoice: FinanceInvoiceRecord | null;
  visibleToClient: boolean;
}

// ---------------------------------------------------------------------------
// Fase 5 (ESPEC-FASE-5, FA.4; trilha F0)

/** Tema da pauta: o cliente nunca vê rascunho; só se apaga rascunho ou cancelado. */
export interface ContentIdeaRecord extends ClientOwned {
  status: ContentIdeaStatus;
}

/** Pedido de material: o cliente nunca vê rascunho e só marca item de pedido aberto. */
export interface MaterialRequestRecord extends ClientOwned {
  status: MaterialRequestStatus;
}

/** Item do pedido: segue o pedido pai (`request` nulo = pai inexistente, nega). */
export interface MaterialRequestItemRecord {
  request: MaterialRequestRecord | null;
  status: MaterialItemStatus;
}

/** Arquivo enviado para o item: quem enviou (A-D22; nulo = conta apagada, só a agência remove). */
export interface MaterialFileRecord {
  uploadedBy: number | null;
}
