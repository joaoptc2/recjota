import 'server-only';
import { randomInt } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { withTransaction } from '@/server/db/client';
import { galleries, galleryReviewers } from '@/server/db/schema';
import { decryptSecret, encryptSecret } from '@/server/lib/crypto';
import { ConflictError, ValidationError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';
import { galleryRefSchema, setGalleryPinSchema } from '@/shared/schemas/galleries';
import { recordGalleryActivity } from '../activity';
import { assertClientActive, lockGallery } from '../records';
import { galleryForAction } from './shared';

/** PIN novo: 6 números gerados pelo sistema (`randomInt`, criptográfico), com zeros à esquerda. */
export function generateGalleryPin(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

/**
 * "Proteger com PIN" / "Gerar outro PIN" / desligar (ESPEC-FASES-2-4, F.8.2): `share`. O PIN vai
 * cifrado (`encryptSecret`); trocar ou desligar soma `pin_version` (quem entrou com o PIN anterior
 * sai na hora) e zera os PINs errados dos links. Galeria com fotos de paciente não fica sem PIN
 * (422). A auditoria `pin_changed` nunca leva o valor. O PIN volta só para a tela de quem gerou.
 */
export async function setGalleryPin(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ pin: string | null; message: string }> {
  const data = parseInput(setGalleryPinSchema, input);
  const found = await galleryForAction(ctx, data.galleryUlid, 'share');
  const pin = await withTransaction(async (tx) => {
    const gallery = await lockGallery(tx, found.id);
    if (!data.enabled && gallery.containsPatients) {
      throw ValidationError.field('enabled', GALLERY_MESSAGES.patientNeedsPin);
    }
    const value = data.enabled ? generateGalleryPin() : null;
    await tx
      .update(galleries)
      .set({
        pinEncrypted: value === null ? null : encryptSecret(value),
        pinVersion: sql`${galleries.pinVersion} + 1`,
        pinChangedAt: now,
        updatedAt: now,
      })
      .where(eq(galleries.id, gallery.id));
    await tx
      .update(galleryReviewers)
      .set({ pinFailures: 0, updatedAt: now })
      .where(eq(galleryReviewers.galleryId, gallery.id));
    await assertClientActive(tx, gallery.clientId);
    await recordGalleryActivity(tx, {
      ctx,
      gallery,
      description: 'pin_changed',
      properties: { enabled: value !== null },
    });
    return value;
  });
  return {
    pin,
    message: pin === null ? GALLERY_MESSAGES.pinDisabled : GALLERY_MESSAGES.pinShown(pin),
  };
}

/** "Ver PIN": decifra o PIN atual para quem tem `share`, com a auditoria `pin_revealed` (sem o valor). */
export async function revealGalleryPin(
  ctx: RequestContext,
  input: unknown,
): Promise<{ pin: string; message: string }> {
  const data = parseInput(galleryRefSchema, input);
  const found = await galleryForAction(ctx, data.galleryUlid, 'share');
  const pin = await withTransaction(async (tx) => {
    const gallery = await lockGallery(tx, found.id);
    await assertClientActive(tx, gallery.clientId);
    if (gallery.pinEncrypted === null) {
      throw new ConflictError(GALLERY_MESSAGES.pinRevealedNone);
    }
    await recordGalleryActivity(tx, { ctx, gallery, description: 'pin_revealed' });
    return decryptSecret(gallery.pinEncrypted);
  });
  return { pin, message: GALLERY_MESSAGES.pinShown(pin) };
}
