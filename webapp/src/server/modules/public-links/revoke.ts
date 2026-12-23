import 'server-only';
import type { DbOrTx } from '@/server/db/client';
import { revokeValidLinksOfEmail } from '@/server/modules/approvals/links';
import { revokeGalleryLinksOfEmail } from '@/server/modules/galleries/revoke';

/** Quantos links de cada área a revogação desativou. */
export interface RevokedPublicLinks {
  approvalLinks: number;
  galleryLinks: number;
}

/**
 * Revogação ao perder acesso (G8, ESPEC A.4): na mesma transação e nesta ordem, os links de
 * aprovação (`revokeValidLinksOfEmail`) e os de galeria (`revokeGalleryLinksOfEmail`); na Fase 3
 * entram os comerciais. Os três casos de uso de usuários (desativar, mudar papel, remover acesso)
 * e a guarda de restauração chamam só este agregador. Os links de cobrança (Fase 4) não entram:
 * o destinatário é o contato de cobrança do cliente, não uma conta do sistema.
 */
export async function revokePublicLinksOfEmail(
  tx: DbOrTx,
  input: { email: string; clientIds: readonly number[] | 'all'; now: Date },
): Promise<RevokedPublicLinks> {
  const approvalLinks = await revokeValidLinksOfEmail(tx, input);
  const galleryLinks = await revokeGalleryLinksOfEmail(tx, input);
  return { approvalLinks, galleryLinks };
}

/** Total de links desativados (para as mensagens que só contam). */
export function revokedPublicLinksTotal(revoked: RevokedPublicLinks): number {
  return revoked.approvalLinks + revoked.galleryLinks;
}
