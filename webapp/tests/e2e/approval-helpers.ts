import { createHash, randomBytes, randomInt } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import sharp from 'sharp';
import { ulid as newUlid } from 'ulid';
import { expect } from './fixtures';
import { withDatabase } from './planning-helpers';
import { E2E_STORAGE_PATH } from './run-env';

/**
 * Apoio dos e2e de aprovação (link mágico, passo D1; fila e portal, passo
 * D2): cada teste grava os próprios dados direto no banco do e2e — posts
 * prontos com uma imagem de verdade no disco, pedidos pendentes, links com
 * token conhecido (o e-mail não sai no e2e) e usuários do cliente próprios.
 */

/** Ano dos posts do e2e (futuro: nenhum teste depende da data do dia). */
export const FUTURE_YEAR = new Date().getUTCFullYear() + 3;
const TOKEN_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Token do link mágico no formato do servidor (64 letras e dígitos); o banco guarda o SHA-256. */
export function magicToken(): string {
  return Array.from({ length: 64 }, () => TOKEN_ALPHABET[randomInt(TOKEN_ALPHABET.length)]).join(
    '',
  );
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export interface Seeded {
  id: number;
  ulid: string;
}

export async function connectedAccount(clientId: number, username: string): Promise<number> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `insert into social_accounts (ulid, client_id, platform, external_id, username, display_name,
         account_type, connection_status)
       values ($1, $2, 'instagram', $3, $4, $4, 'business', 'connected') returning id`,
      [newUlid(), clientId, `1784${randomInt(1e9, 9e9)}`, username],
    );
    return Number(rows[0]?.id);
  });
}

/**
 * Post pronto para enviar (conta, legenda, data futura e uma imagem com
 * miniatura e preview de verdade no disco do e2e, que a tela do link entrega
 * por URL assinada).
 */
export async function readyPost(seed: {
  clientId: number;
  accountId: number;
  caption: string;
  status?: string;
  version?: number;
}): Promise<Seeded> {
  const ulid = newUlid();
  const mediaUlid = newUlid();
  const relative = `clients/${seed.clientId}/derivados/${mediaUlid}-preview.webp`;
  const file = join(E2E_STORAGE_PATH, relative);
  await mkdir(dirname(file), { recursive: true });
  const color = randomInt(0, 2 ** 24);
  await writeFile(
    file,
    await sharp({
      create: {
        width: 400,
        height: 500,
        channels: 3,
        background: { r: color & 0xff, g: (color >> 8) & 0xff, b: (color >> 16) & 0xff },
      },
    })
      .webp()
      .toBuffer(),
  );
  const id = await withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `insert into posts (ulid, client_id, type, caption, scheduled_at, status, approval_status,
         current_version, social_account_id)
       values ($1, $2, 'feed_image', $3, $4, $5, 'pending', $6, $7) returning id`,
      [
        ulid,
        seed.clientId,
        seed.caption,
        `${FUTURE_YEAR}-04-10T21:00:00Z`,
        seed.status ?? 'draft',
        seed.version ?? 1,
        seed.accountId,
      ],
    );
    const postId = Number(rows[0]?.id);
    const media = await db.query<{ id: string }>(
      `insert into media_assets (ulid, client_id, source, filename, mime_type, size_bytes, width,
         height, checksum, local_thumb_path, local_preview_path, processing_status)
       values ($1, $2, 'upload', $3, 'image/jpeg', 1000, 1080, 1350, $4, $5, $5, 'ready')
       returning id`,
      [
        mediaUlid,
        seed.clientId,
        `capa-${mediaUlid}.jpg`,
        randomBytes(32).toString('hex'),
        relative,
      ],
    );
    await db.query(
      'insert into post_media (post_id, media_asset_id, position) values ($1, $2, 0)',
      [postId, Number(media.rows[0]?.id)],
    );
    return postId;
  });
  return { id, ulid };
}

/** Pedido pendente da versão do post, prazo em 48 h (relógio do banco). */
export async function pendingApproval(
  clientId: number,
  postId: number,
  version = 1,
  requestedBy: number | null = null,
): Promise<void> {
  await withDatabase((db) =>
    db.query(
      `insert into approvals (client_id, post_id, post_version, requested_at, due_at, status,
         requested_by)
       values ($1, $2, $3, now(), now() + interval '48 hours', 'pending', $4)`,
      [clientId, postId, version, requestedBy],
    ),
  );
}

/** Link mágico com token conhecido (o e-mail não sai no e2e: MAIL_DRIVER=log). */
export async function magicLink(seed: {
  clientId: number;
  postId: number | null;
  boundVersion?: number | null;
  expired?: boolean;
  revoked?: boolean;
  recipientName?: string | null;
  recipientEmail?: string | null;
  ulid?: string;
}): Promise<string> {
  const token = magicToken();
  await withDatabase((db) =>
    db.query(
      `insert into approval_links (ulid, token, client_id, post_id, scope, expires_at, max_uses,
         recipient_name, bound_version, revoked_at, recipient_email)
       values ($1, $2, $3, $4, $5,
         case when $6 then now() - interval '1 hour' else now() + interval '72 hours' end,
         $7, $8, $9, case when $10 then now() else null end, $11)`,
      [
        seed.ulid ?? newUlid(),
        sha256(token),
        seed.clientId,
        seed.postId,
        seed.postId === null ? 'batch' : 'single_post',
        seed.expired === true,
        seed.postId === null ? 50 : 20,
        seed.recipientName ?? null,
        seed.postId === null ? null : (seed.boundVersion ?? 1),
        seed.revoked === true,
        seed.recipientEmail ?? null,
      ],
    ),
  );
  return token;
}

export async function postState(ulid: string): Promise<{
  status: string;
  approvalStatus: string;
  approvedVersion: number | null;
  version: number;
}> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{
      status: string;
      approval_status: string;
      approved_version: number | null;
      current_version: number;
    }>(
      'select status, approval_status, approved_version, current_version from posts where ulid = $1',
      [ulid],
    );
    const row = rows[0];
    if (row === undefined) {
      throw new Error('post sumiu');
    }
    return {
      status: row.status,
      approvalStatus: row.approval_status,
      approvedVersion: row.approved_version,
      version: row.current_version,
    };
  });
}

export async function decisionOf(
  postId: number,
): Promise<{ status: string; via: string | null }[]> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ status: string; decided_via: string | null }>(
      'select status, decided_via from approvals where post_id = $1 order by id',
      [postId],
    );
    return rows.map((row) => ({ status: row.status, via: row.decided_via }));
  });
}

/** O foco está num elemento da página (nunca largado no <body>). */
export async function expectFocusInside(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const active = document.activeElement;
        return active !== null && active !== document.body && active !== document.documentElement;
      }),
    )
    .toBe(true);
}

export interface E2eClientUser {
  id: number;
  name: string;
  email: string;
}

/**
 * Usuário do cliente só do teste (aprovador ou visualizador), vinculado só ao
 * cliente do teste: o portal dele não mostra o que os outros testes gravam.
 * A senha é a do seed (o hash é copiado do aprovador do seed).
 */
export async function clientUser(seed: {
  clientId: number;
  role: 'client_admin' | 'client_viewer';
  name: string;
  tag: string;
}): Promise<E2eClientUser> {
  const email = `${seed.role}-${seed.tag}-${randomBytes(3).toString('hex')}@cliente-e2e.test`;
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `insert into users (ulid, name, email, email_verified_at, password, type, role, timezone,
         locale, is_active)
       select $1, $2, $3, now(), password, 'client', $4, 'America/Sao_Paulo', 'pt_BR', true
         from users where email = 'aprovador@acme.test'
       returning id`,
      [newUlid(), seed.name, email, seed.role],
    );
    const id = Number(rows[0]?.id);
    await db.query('insert into client_user (client_id, user_id, role) values ($1, $2, $3)', [
      seed.clientId,
      id,
      seed.role,
    ]);
    return { id, name: seed.name, email };
  });
}

/** Configuração de aprovação do cliente com revisão interna obrigatória. */
export async function requireInternalReview(clientId: number): Promise<void> {
  await withDatabase((db) =>
    db.query(
      `insert into client_settings (client_id, approval_required, internal_review_required,
         approval_deadline_hours, auto_publish_on_approval, min_approvals)
       values ($1, true, true, 48, false, 1)`,
      [clientId],
    ),
  );
}

/** Comentário no post (de um usuário pelo e-mail, ou de convidado pelo nome). */
export async function addComment(seed: {
  clientId: number;
  postId: number;
  body: string;
  internal?: boolean;
  userEmail?: string;
  guestName?: string;
}): Promise<void> {
  await withDatabase((db) =>
    db.query(
      `insert into comments (client_id, commentable_type, commentable_id, user_id, guest_name, body,
         is_internal, post_version)
       values ($1, 'post', $2, (select id from users where email = $3), $4, $5, $6, 1)`,
      [
        seed.clientId,
        seed.postId,
        seed.userEmail ?? null,
        seed.guestName ?? null,
        seed.body,
        seed.internal === true,
      ],
    ),
  );
}

/**
 * Marca do cliente (white-label): a cor primária e, opcionalmente, uma logo
 * WebP de verdade no disco do e2e (`clients/<id>/logo-<ulid>.webp`), servida
 * pela rota autenticada da logo.
 */
export async function brandClient(
  clientId: number,
  brand: { color: string; logo?: boolean },
): Promise<void> {
  let logoPath: string | null = null;
  if (brand.logo === true) {
    logoPath = `clients/${clientId}/logo-${newUlid()}.webp`;
    const file = join(E2E_STORAGE_PATH, logoPath);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(
      file,
      await sharp({
        create: { width: 64, height: 64, channels: 3, background: { r: 20, g: 120, b: 60 } },
      })
        .webp()
        .toBuffer(),
    );
  }
  await withDatabase((db) =>
    db.query(
      `update clients set brand_colors = jsonb_build_object('primary', $2::text), logo_path = $3
        where id = $1`,
      [clientId, brand.color, logoPath],
    ),
  );
}

/** Pedidos de aprovação do post (situação e canal), em ordem. */
export async function approvalsOfPost(
  postId: number,
): Promise<{ status: string; via: string | null; note: string | null }[]> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{
      status: string;
      decided_via: string | null;
      decision_note: string | null;
    }>('select status, decided_via, decision_note from approvals where post_id = $1 order by id', [
      postId,
    ]);
    return rows.map((row) => ({
      status: row.status,
      via: row.decided_via,
      note: row.decision_note,
    }));
  });
}
