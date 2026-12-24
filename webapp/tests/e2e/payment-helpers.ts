import { createHash, randomBytes, randomInt } from 'node:crypto';
import { ulid as newUlid } from 'ulid';
import { clientUser, type E2eClientUser } from './approval-helpers';
import { planningClient, suffix, withDatabase } from './planning-helpers';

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
 * e um link de cobrança válido (ou revogado, em `revoked`).
 */
export async function seedCharge(
  options: { state?: ChargeState; clientName?: string; clientId?: number } = {},
): Promise<SeededCharge> {
  const state = options.state ?? 'open';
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
         canceled_at, cancel_reason)
       values ($1, 'receivable', $2, $3, 2026, $4, $5, $6, date_trunc('month', current_date)::date,
         $7, $8, 150000, $9, $10, $11, $12)
       returning id`,
      [
        entryUlid,
        paid ? 'paid' : canceled ? 'canceled' : 'open',
        code,
        seq,
        client.id,
        Number(category.rows[0]?.id),
        isoDate(10),
        description,
        paid ? 150_000 : 0,
        paid ? isoDate(-1) : null,
        canceled ? new Date() : null,
        canceled ? 'Combinado cancelado (e2e)' : null,
      ],
    );
    await db.query(
      `insert into finance_charge_links (ulid, token_hash, client_id, entry_id, channel, expires_at,
         revoked_at, revoked_reason)
       values ($1, $2, $3, $4, 'whatsapp', now() + interval '60 days', $5, $6)`,
      [
        newUlid(),
        createHash('sha256').update(token).digest('hex'),
        client.id,
        Number(entry.rows[0]?.id),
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
  };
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
