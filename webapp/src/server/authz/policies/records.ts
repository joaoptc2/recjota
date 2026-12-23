import 'server-only';
import type { GalleryStatus, PostStatus, RoleName, UserType } from '@/shared/enums';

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

/** Pai carregado e não excluído? (A relação do Laravel escondia excluídos, AUTH-317.) */
export function existing<T extends { deletedAt?: Date | null }>(record: T | null): T | null {
  if (record === null || (record.deletedAt !== undefined && record.deletedAt !== null)) {
    return null;
  }
  return record;
}
