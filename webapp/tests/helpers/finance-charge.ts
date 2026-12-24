import type { RequestContext } from '@/server/authz/context';
import { getDb } from '@/server/db/client';
import { settings } from '@/server/db/schema';
import { type MailJob, setMailDispatcher } from '@/server/mail/send';
import { RoleName } from '@/shared/enums';
import { contextFor } from './auth';
import { type ClientWithSettings, createClient, createUser, type UserRow } from './factories';
import {
  createFinanceClientProfile,
  createFinanceEntry,
  type FinanceClientProfileRow,
  type FinanceEntryAttrs,
  type FinanceEntryRow,
} from './finance';

/**
 * Cenário da cobrança (passo F4-6): owner, cliente com contato de cobrança e um título a receber
 * (vence 10/01/2027, R$ 1.500,00). A chave Pix é gravada direto nas configurações (o `savePixKey`
 * pede senha e manda aviso; aqui só importa o QR).
 */

export const PIX = Object.freeze({
  keyType: 'cnpj' as const,
  key: '11222333000181',
  merchantName: 'RecJota Comunicação',
  merchantCity: 'Recife',
});

export async function configurePix(): Promise<void> {
  await getDb()
    .insert(settings)
    .values({ key: 'finance.pix', value: { ...PIX }, clientId: null })
    .onConflictDoUpdate({ target: [settings.key, settings.clientId], set: { value: { ...PIX } } });
}

export async function configureReminders(value: { enabled: boolean; offsets: number[] }) {
  await getDb()
    .insert(settings)
    .values({ key: 'finance.reminders', value, clientId: null })
    .onConflictDoUpdate({ target: [settings.key, settings.clientId], set: { value } });
}

export interface ChargeWorld {
  owner: UserRow;
  ownerCtx: RequestContext;
  client: ClientWithSettings;
  profile: FinanceClientProfileRow;
  entry: FinanceEntryRow;
}

export async function chargeWorld(
  options: { entry?: FinanceEntryAttrs; profile?: Record<string, unknown> } = {},
): Promise<ChargeWorld> {
  const owner = await createUser({ role: RoleName.Owner, name: 'Rafael Jota' });
  const client = await createClient({ name: 'Clínica Sorriso' });
  const profile = await createFinanceClientProfile({
    clientId: client.id,
    contactName: 'Ana Souza',
    contactEmail: `ana-${client.ulid.toLowerCase()}@clinica.test`,
    ...options.profile,
  });
  const entry = await createFinanceEntry({ clientId: client.id, ...options.entry });
  return { owner, ownerCtx: await contextFor(owner), client, profile, entry };
}

/**
 * Guarda os e-mails que iriam para a fila (sem entregar), para o teste chamar o `processSendMail`
 * depois — como o worker faria — e conferir o descarte. Quem chama usa `useInlineMail()` no arquivo
 * (o `afterEach` dele volta o despacho para a fila).
 */
export function captureMailJobs(): MailJob[] {
  const captured: MailJob[] = [];
  setMailDispatcher(async (job) => {
    captured.push(job);
  });
  return captured;
}

/** A fila recusa os e-mails (Redis fora, na prática). */
export function refuseMail(): void {
  setMailDispatcher(async () => {
    throw new Error('fila fora do ar (teste)');
  });
}
