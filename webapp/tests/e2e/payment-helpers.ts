import { createHash, randomBytes, randomInt } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type pg from 'pg';
import { ulid as newUlid } from 'ulid';
import { clientUser, type E2eClientUser } from './approval-helpers';
import { planningClient, suffix, withDatabase } from './planning-helpers';
import { E2E_STORAGE_PATH } from './run-env';

/**
 * Apoio dos e2e das telas de pagamento do cliente (passo F4-12): cada teste grava no banco do e2e um
 * cliente próprio, uma categoria de receita própria, o título a receber e (quando pedido) o link de
 * cobrança — com o token em claro só aqui, e o SHA-256 no banco, como `issuePublicToken` faz. A chave
 * Pix é a configuração global da agência (`finance.pix`), gravada com uma chave fictícia válida.
 */

export const E2E_PIX = Object.freeze({
  keyType: 'cnpj',
  key: '11222333000181',
  merchantName: 'RecJota Comunicação',
  merchantCity: 'Recife',
});

export type ChargeState = 'open' | 'paid' | 'canceled' | 'revoked';

export interface SeededCharge {
  tag: string;
  clientId: number;
  clientName: string;
  entryUlid: string;
  code: string;
  description: string;
  /** Token em claro do link (só quando `link` não é falso). */
  token: string;
  /** Com `boleto`: o PDF do boleto (visível ao cliente) e um comprovante só da agência. */
  boletoFileUlid: string | null;
  hiddenFileUlid: string | null;
  boletoLine: string | null;
  /** Com `invoice` (título pago): a NFS-e emitida e visível e o PDF dela. */
  invoiceNumber: string | null;
  invoicePdfUlid: string | null;
}

/** Um PDF mínimo de verdade (o envio confere o tipo pelos primeiros bytes). */
export function tinyPdf(label: string): Buffer {
  return Buffer.from(
    `%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% ${label}\ntrailer << /Root 1 0 R >>\n%%EOF\n`,
    'latin1',
  );
}

/**
 * Grava um arquivo do financeiro como o alvo de anexos grava (A.12): o arquivo em
 * `clients/<id>/financeiro/<ulid>.pdf`, dentro da pasta de arquivos do e2e, e a linha em
 * `finance_files` com o SHA-256.
 */
async function insertFinanceFile(
  db: pg.Client,
  file: {
    clientId: number;
    entryId?: number;
    invoiceId?: number;
    kind: 'boleto' | 'receipt' | 'invoice_pdf';
    name: string;
    visible: boolean;
  },
): Promise<string> {
  const ulid = newUlid();
  const relative = `clients/${file.clientId}/financeiro/${ulid}.pdf`;
  const bytes = tinyPdf(`${file.kind} ${ulid}`);
  const absolute = join(E2E_STORAGE_PATH, relative);
  await mkdir(dirname(absolute), { recursive: true });
  await writeFile(absolute, bytes);
  await db.query(
    `insert into finance_files (ulid, entry_id, invoice_id, client_id, kind, path, original_name,
       mime_type, size_bytes, sha256, visible_to_client)
     values ($1, $2, $3, $4, $5, $6, $7, 'application/pdf', $8, $9, $10)`,
    [
      ulid,
      file.entryId ?? null,
      file.invoiceId ?? null,
      file.clientId,
      file.kind,
      relative,
      file.name,
      bytes.length,
      createHash('sha256').update(bytes).digest('hex'),
      file.visible,
    ],
  );
  return ulid;
}

function alphanumericToken(length = 64): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = randomBytes(length);
  let token = '';
  for (let i = 0; i < length; i += 1) {
    token += alphabet[(bytes[i] as number) % alphabet.length];
  }
  return token;
}

function isoDate(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

/** A chave Pix da agência (o QR e o copia e cola saem com ela). */
export async function configureE2ePix(): Promise<void> {
  await withDatabase((db) =>
    db.query(
      `insert into settings (key, value, client_id) values ('finance.pix', $1::jsonb, null)
       on conflict (key, client_id) do update set value = excluded.value`,
      [JSON.stringify(E2E_PIX)],
    ),
  );
}

/**
 * Cliente próprio do teste com um título a receber (R$ 1.500,00, vence em 10 dias) no estado pedido
 * e um link de cobrança válido (ou revogado, em `revoked`). Opções do passo F4-13: `dueInDays`
 * (negativo = vencido), `boleto` (link `https:` do banco, linha digitável, o PDF do boleto visível e
 * um comprovante só da agência) e `invoice` (título pago com a NFS-e emitida, visível, e o PDF).
 */
export async function seedCharge(
  options: {
    state?: ChargeState;
    clientName?: string;
    clientId?: number;
    dueInDays?: number;
    boleto?: boolean;
    invoice?: boolean;
  } = {},
): Promise<SeededCharge> {
  const state = options.state ?? 'open';
  const boletoLine = options.boleto ? '2379'.padEnd(47, '0').replace(/0$/, '7') : null;
  let boletoFileUlid: string | null = null;
  let hiddenFileUlid: string | null = null;
  let invoiceNumber: string | null = null;
  let invoicePdfUlid: string | null = null;
  const tag = suffix();
  const client =
    options.clientId !== undefined
      ? { id: options.clientId, name: options.clientName ?? '' }
      : await planningClient(options.clientName ?? `Padaria Pix ${tag}`, []);
  const seq = randomInt(10_000, 999_999);
  const code = `2026/${seq}`;
  const description = `Gestão de redes ${tag}`;
  const token = alphanumericToken();
  const entryUlid = newUlid();
  await withDatabase(async (db) => {
    const category = await db.query<{ id: string }>(
      `insert into finance_categories (ulid, name, kind) values ($1, $2, 'income') returning id`,
      [newUlid(), `Receita e2e ${tag}`],
    );
    const paid = state === 'paid';
    const canceled = state === 'canceled';
    const entry = await db.query<{ id: string }>(
      `insert into finance_entries (ulid, direction, status, code, code_year, code_seq, client_id,
         category_id, competence, due_on, description, amount_cents, paid_cents, paid_on,
         canceled_at, cancel_reason, boleto_url, boleto_line)
       values ($1, 'receivable', $2, $3, 2026, $4, $5, $6, date_trunc('month', current_date)::date,
         $7, $8, 150000, $9, $10, $11, $12, $13, $14)
       returning id`,
      [
        entryUlid,
        paid ? 'paid' : canceled ? 'canceled' : 'open',
        code,
        seq,
        client.id,
        Number(category.rows[0]?.id),
        isoDate(options.dueInDays ?? 10),
        description,
        paid ? 150_000 : 0,
        paid ? isoDate(-1) : null,
        canceled ? new Date() : null,
        canceled ? 'Combinado cancelado (e2e)' : null,
        options.boleto ? `https://www.bb.com.br/boleto/e2e-${tag}` : null,
        boletoLine,
      ],
    );
    const entryId = Number(entry.rows[0]?.id);
    if (options.boleto) {
      boletoFileUlid = await insertFinanceFile(db, {
        clientId: client.id,
        entryId,
        kind: 'boleto',
        name: `boleto-${tag}.pdf`,
        visible: true,
      });
      hiddenFileUlid = await insertFinanceFile(db, {
        clientId: client.id,
        entryId,
        kind: 'receipt',
        name: `comprovante-interno-${tag}.pdf`,
        visible: false,
      });
    }
    if (options.invoice) {
      invoiceNumber = String(randomInt(100_000_000, 999_999_999));
      const invoice = await db.query<{ id: string }>(
        `insert into finance_invoices (ulid, client_id, number, issued_on, amount_cents,
           visible_to_client)
         values ($1, $2, $3, current_date, 150000, true) returning id`,
        [newUlid(), client.id, invoiceNumber],
      );
      const invoiceId = Number(invoice.rows[0]?.id);
      await db.query('update finance_entries set invoice_id = $1 where id = $2', [
        invoiceId,
        entryId,
      ]);
      invoicePdfUlid = await insertFinanceFile(db, {
        clientId: client.id,
        invoiceId,
        kind: 'invoice_pdf',
        name: `nfse-${invoiceNumber}.pdf`,
        visible: true,
      });
    }
    await db.query(
      `insert into finance_charge_links (ulid, token_hash, client_id, entry_id, channel, expires_at,
         revoked_at, revoked_reason)
       values ($1, $2, $3, $4, 'whatsapp', now() + interval '60 days', $5, $6)`,
      [
        newUlid(),
        createHash('sha256').update(token).digest('hex'),
        client.id,
        entryId,
        state === 'revoked' ? new Date() : null,
        state === 'revoked' ? 'manual' : null,
      ],
    );
  });
  return {
    tag,
    clientId: client.id,
    clientName: client.name,
    entryUlid,
    code,
    description,
    token,
    boletoFileUlid,
    hiddenFileUlid,
    boletoLine,
    invoiceNumber,
    invoicePdfUlid,
  };
}

/** Conta bancária própria do teste (o recebimento pede a conta em que o dinheiro entrou). */
export async function seedFinanceAccount(name: string): Promise<void> {
  await withDatabase((db) =>
    db.query(
      `insert into finance_accounts (ulid, name, kind, is_business, opening_balance_cents,
         opening_balance_on)
       values ($1, $2, 'bank', true, 0, current_date - 30)`,
      [newUlid(), name],
    ),
  );
}

/** O "Já paguei" de quem paga ficou no histórico de cobrança do título (e adiou a régua). */
export async function payerNoticeOf(
  entryUlid: string,
): Promise<{ notices: number; snoozedUntil: string | null }> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ notices: string; snoozed: string | null }>(
      `select (select count(*) from finance_collection_events c
                where c.entry_id = e.id and c.kind = 'payer_notice') as notices,
              e.reminders_snoozed_until::text as snoozed
         from finance_entries e where e.ulid = $1`,
      [entryUlid],
    );
    return { notices: Number(rows[0]?.notices ?? 0), snoozedUntil: rows[0]?.snoozed ?? null };
  });
}

/** Cliente com um título em aberto e as duas pessoas do portal (client_admin e client_viewer). */
export async function seedPortalPayments(): Promise<{
  charge: SeededCharge;
  admin: E2eClientUser;
  viewer: E2eClientUser;
}> {
  const charge = await seedCharge();
  const admin = await clientUser({
    clientId: charge.clientId,
    role: 'client_admin',
    name: `Carla Pagadora ${charge.tag}`,
    tag: charge.tag,
  });
  const viewer = await clientUser({
    clientId: charge.clientId,
    role: 'client_viewer',
    name: `Vitor Leitor ${charge.tag}`,
    tag: charge.tag,
  });
  return { charge, admin, viewer };
}
