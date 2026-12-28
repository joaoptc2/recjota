import 'server-only';
import type { DbOrTx } from '@/server/db/client';
import { revokeValidLinksOfEmail } from '@/server/modules/approvals/links';
import { revokeCommercialLinksOfEmail } from '@/server/modules/commercial/revoke';
import { revokeGalleryLinksOfEmail } from '@/server/modules/galleries/revoke';

/** Quantos links de cada área a revogação desativou. */
export interface RevokedPublicLinks {
  approvalLinks: number;
  galleryLinks: number;
  /** Links de aceite de orçamento e de assinatura de contrato (Fase 3, passo C9). */
  commercialLinks: number;
}

/**
 * Revogação ao perder acesso (G8, ESPEC A.4): na mesma transação e nesta ordem, os links de
 * aprovação (`revokeValidLinksOfEmail`), os de galeria (`revokeGalleryLinksOfEmail`) e os
 * comerciais (`revokeCommercialLinksOfEmail`, Fase 3). Os três casos de uso de usuários (desativar, mudar papel, remover acesso)
 * e a guarda de restauração chamam só este agregador. Os links de cobrança (Fase 4) não entram:
 * o destinatário é o contato de cobrança do cliente, não uma conta do sistema.
 */
export async function revokePublicLinksOfEmail(
  tx: DbOrTx,
  input: { email: string; clientIds: readonly number[] | 'all'; now: Date },
): Promise<RevokedPublicLinks> {
  const approvalLinks = await revokeValidLinksOfEmail(tx, input);
  const galleryLinks = await revokeGalleryLinksOfEmail(tx, input);
  const commercialLinks = await revokeCommercialLinksOfEmail(tx, input);
  return { approvalLinks, galleryLinks, commercialLinks };
}

/** Total de links desativados (para as mensagens que só contam). */
export function revokedPublicLinksTotal(revoked: RevokedPublicLinks): number {
  return revoked.approvalLinks + revoked.galleryLinks + revoked.commercialLinks;
}
