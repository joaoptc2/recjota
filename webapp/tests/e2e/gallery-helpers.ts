import { createHash, randomBytes, randomInt } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import sharp from 'sharp';
import { ulid as newUlid } from 'ulid';
import { encryptForApp } from './app-crypto';
import { expect, isMobile } from './fixtures';
import { expectNoHorizontalOverflow, withDatabase } from './planning-helpers';
import { E2E_STORAGE_PATH } from './run-env';

/**
 * Apoio dos e2e das galerias (G11; ESPEC-FASES-2-4, F.10): a galeria, as fotos (original em JPEG,
 * prova e grade em WebP, no disco do e2e) e as pessoas são gravadas direto no banco, como os casos
 * de uso gravariam, para cada spec começar do estado que interessa (aberta, liberada, encerrada,
 * link desativado) sem esperar o worker. O fluxo inteiro pela tela, com as provas feitas pelo
 * worker, fica no tests/e2e/galerias-agencia.spec.ts.
 */

export const GALLERY_PIN = '482913';

/** PNG de cor sorteada (conteúdo único a cada execução: o envio não cai na duplicata). */
export async function uniquePng(width = 640, height = 480): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: randomInt(0, 256), g: randomInt(0, 256), b: randomInt(0, 256) },
    },
  })
    .png()
    .toBuffer();
}

/** JPEG de cor sorteada (o original e a editada). */
export async function uniqueJpeg(width = 900, height = 600): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: randomInt(0, 256), g: randomInt(0, 256), b: randomInt(0, 256) },
    },
  })
    .jpeg({ quality: 80 })
    .toBuffer();
}

async function writeStored(relative: string, bytes: Buffer): Promise<void> {
  const file = join(E2E_STORAGE_PATH, relative);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, bytes);
}

async function webp(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: randomInt(0, 256), g: randomInt(0, 256), b: randomInt(0, 256) },
    },
  })
    .webp()
    .toBuffer();
}

export interface SeedReviewer {
  name: string;
  /** "Decide e envia" (padrão) ou "Sugere e comenta". */
  role?: 'decider' | 'reviewer';
  /** Pessoa do portal (sem link): o usuário do cliente. */
  userId?: number;
  email?: string;
  /** Link desativado pela agência. */
  revoked?: boolean;
}

export interface SeededGalleryItem {
  id: number;
  ulid: string;
  filename: string;
  /** Os bytes do original no disco (o que o download entrega antes de haver editada). */
  original: Buffer;
}

export interface SeededGallery {
  id: number;
  ulid: string;
  title: string;
  filenames: string[];
  items: SeededGalleryItem[];
  /** O token em claro de cada pessoa por link, na ordem pedida (`null` para quem é do portal). */
  tokens: Array<string | null>;
  /** O token da primeira pessoa (atalho). */
  token: string | null;
}

/**
 * Galeria "Seleção e entrega" (pacote de 2 fotos, extra a R$ 40,00 por padrão) com três fotos de
 * prova pronta e as pessoas pedidas. `status`: `open` (padrão), `draft` (rascunho, nunca
 * publicada), `delivered` (todas as fotos liberadas, como depois do "Liberar download") ou
 * `closed` (encerrada pela agência).
 */
export async function seedGallery(seed: {
  clientId: number;
  tag: string;
  title?: string;
  pin?: string;
  reviewers: SeedReviewer[];
  status?: 'draft' | 'open' | 'delivered' | 'closed';
  containsPatients?: boolean;
  includedCount?: number | null;
  allowExtras?: boolean;
  extraPriceCents?: number | null;
}): Promise<SeededGallery> {
  const galleryUlid = newUlid();
  const title = seed.title ?? `Ensaio de verão ${seed.tag}`;
  const filenames = ['IMG_0001.jpg', 'IMG_0002.jpg', 'IMG_0003.jpg'];
  const watermark = { kind: 'text', text: 'RECJOTA · PROVA', opacity: 0.25, size: 'md' };
  const watermarkHash = createHash('sha256').update(JSON.stringify(watermark)).digest('hex');
  const status = seed.status ?? 'open';
  const released = status === 'delivered';
  const tokens = seed.reviewers.map((reviewer) =>
    reviewer.userId === undefined ? randomBytes(48).toString('hex').slice(0, 64) : null,
  );
  const items: SeededGalleryItem[] = [];
  const id = await withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `insert into galleries (ulid, client_id, title, mode, status, status_before_close,
         published_at, delivered_at, closed_at, closed_reason, included_count, allow_extras,
         extra_price_cents, selection_due_at, expires_at, watermark, watermark_hash, pin_encrypted,
         pin_version, contains_patients, release_version)
       values ($1, $2, $3, 'selection', $4, $5, $18, $6, $7, $8, $9, $10, $11,
         now() + interval '7 days', now() + interval '90 days', $12, $13, $14, $15, $16, $17)
       returning id`,
      [
        galleryUlid,
        seed.clientId,
        title,
        status,
        status === 'closed' ? 'open' : null,
        released ? new Date() : null,
        status === 'closed' ? new Date() : null,
        status === 'closed' ? 'agency' : null,
        seed.includedCount === undefined ? 2 : seed.includedCount,
        seed.allowExtras ?? true,
        seed.extraPriceCents === undefined ? 4000 : seed.extraPriceCents,
        JSON.stringify(watermark),
        watermarkHash,
        seed.pin === undefined ? null : encryptForApp(seed.pin),
        seed.pin === undefined ? 0 : 1,
        seed.containsPatients ?? false,
        released ? 1 : 0,
        status === 'draft' ? null : new Date(Date.now() - 86_400_000),
      ],
    );
    const galleryId = Number(rows[0]?.id);
    for (const [index, filename] of filenames.entries()) {
      const itemUlid = newUlid();
      const assetUlid = newUlid();
      const base = `galerias/${galleryUlid}/${itemUlid}`;
      const original = await uniqueJpeg();
      const originalPath = `clients/${seed.clientId}/e2e-galerias/${assetUlid}.jpg`;
      await writeStored(originalPath, original);
      await writeStored(`${base}-prova.webp`, await webp(1200, 800));
      await writeStored(`${base}-grade.webp`, await webp(480, 480));
      const media = await db.query<{ id: string }>(
        `insert into media_assets (ulid, client_id, source, filename, mime_type, size_bytes, width,
           height, checksum, local_path, processing_status)
         values ($1, $2, 'upload', $3, 'image/jpeg', $4, 900, 600, $5, $6, 'ready')
         returning id`,
        [
          assetUlid,
          seed.clientId,
          filename,
          original.length,
          createHash('sha256').update(original).digest('hex'),
          originalPath,
        ],
      );
      const item = await db.query<{ id: string }>(
        `insert into gallery_items (ulid, client_id, gallery_id, media_asset_id, original_filename,
           filename_stem, position, proof_status, proof_path, grid_path, proof_watermark_hash,
           released_at)
         values ($1, $2, $3, $4, $5, $6, $7, 'ready', $8, $9, $10, $11)
         returning id`,
        [
          itemUlid,
          seed.clientId,
          galleryId,
          Number(media.rows[0]?.id),
          filename,
          // Como o caso de uso grava (filenameStem): sem extensão e em minúsculas.
          filename.replace(/\.[^.]+$/, '').toLowerCase(),
          index + 1,
          `${base}-prova.webp`,
          `${base}-grade.webp`,
          watermarkHash,
          released ? new Date() : null,
        ],
      );
      items.push({ id: Number(item.rows[0]?.id), ulid: itemUlid, filename, original });
    }
    for (const [index, reviewer] of seed.reviewers.entries()) {
      const token = tokens[index] ?? null;
      await db.query(
        `insert into gallery_reviewers (ulid, client_id, gallery_id, name, email, role, user_id,
           token_hash, token_encrypted, token_issued_at, link_revoked_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          newUlid(),
          seed.clientId,
          galleryId,
          reviewer.name,
          reviewer.email ?? null,
          reviewer.role ?? 'decider',
          reviewer.userId ?? null,
          token === null ? null : createHash('sha256').update(token).digest('hex'),
          token === null ? null : encryptForApp(token),
          token === null ? null : new Date(),
          reviewer.revoked === true ? new Date() : null,
        ],
      );
    }
    return galleryId;
  });
  return { id, ulid: galleryUlid, title, filenames, items, tokens, token: tokens[0] ?? null };
}

/** Quando a pessoa (pelo nome) abriu a galeria pela última vez (`null`: nunca). */
export async function reviewerLastOpenedAt(galleryId: number, name: string): Promise<Date | null> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ last_opened_at: Date | null }>(
      'select last_opened_at from gallery_reviewers where gallery_id = $1 and name = $2',
      [galleryId, name],
    );
    return rows[0]?.last_opened_at ?? null;
  });
}

/**
 * O que o "Liberar download" da agência grava (o caso de uso releaseDownloads): as fotos pedidas
 * liberadas, a versão da liberação a mais e a galeria entregue.
 */
export async function releaseGalleryItems(galleryId: number, itemIds: number[]): Promise<void> {
  await withDatabase(async (db) => {
    await db.query(
      'update gallery_items set released_at = now() where id = any($1::bigint[]) and released_at is null',
      [itemIds],
    );
    await db.query(
      `update galleries set status = 'delivered', delivered_at = now(),
         release_version = release_version + 1, updated_at = now()
       where id = $1`,
      [galleryId],
    );
  });
}

/** Sem rolagem lateral a 390 px e, no celular, também a 320 px (volta a 390 no fim). */
export async function expectFitsPhone(page: Page): Promise<void> {
  await expectNoHorizontalOverflow(page);
  if (isMobile(page)) {
    await page.setViewportSize({ width: 320, height: 720 });
    await expectNoHorizontalOverflow(page);
    await page.setViewportSize({ width: 390, height: 844 });
  }
}

/** Todas as imagens do seletor carregaram de verdade (largura natural maior que zero). */
export async function expectImagesLoaded(page: Page, selector: string): Promise<void> {
  for (const image of await page.locator(selector).all()) {
    await expect
      .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth), {
        timeout: 15_000,
      })
      .toBeGreaterThan(0);
  }
}
