import { pathToFileURL } from 'node:url';
import { closeDb, type DbOrTx, getDb } from '@/server/db/client';
import { commercialSettings } from '@/server/db/schema';
import { ensureCommercialSettings } from '@/server/modules/commercial/settings';
import { isValidCnpj } from '@/shared/rules/br-document';
import { TEST_CONTRACTOR_CNPJ } from '../helpers/commercial';

/**
 * CNPJ válido na contratada (Configurações › Comercial) do banco do e2e. As configurações nascem sem
 * a linha e sem CNPJ (a migration não cria a linha; decisão C-D16) e, sem um CNPJ válido, o envio do
 * orçamento e do contrato bloqueia antes de gravar qualquer coisa: cria a linha com os padrões do app
 * (`ensureCommercialSettings`, o mesmo do primeiro "Salvar") e grava o CNPJ fictício da ESPEC
 * (`TEST_CONTRACTOR_CNPJ`) quando o gravado não vale. Idempotente.
 *
 * Quem chama segura a trava compartilhada do CNPJ (tests/e2e/contractor-lock.ts) até o fim do teste:
 * o teste do CNPJ em branco não roda no meio. Usado pelo tests/e2e/seed-quote.ts antes do envio e,
 * rodado direto, pelo `ensureValidContractor` de commercial-helpers.ts (os specs que enviam pela
 * tela). Roda fora do Next, com o tsx e o hook do `server-only`, contra o banco do e2e.
 *
 * Uso: tsx --import ./scripts/server-only-hook.mjs tests/e2e/seed-contractor.ts
 */
export async function ensureValidContractorCnpj(db: DbOrTx = getDb()): Promise<void> {
  await ensureCommercialSettings(db);
  const [settings] = await db.select().from(commercialSettings).limit(1);
  if (settings === undefined || !isValidCnpj(settings.contractorDocument ?? '')) {
    await db.update(commercialSettings).set({ contractorDocument: TEST_CONTRACTOR_CNPJ });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  ensureValidContractorCnpj()
    .then(async () => {
      await closeDb();
      process.exit(0);
    })
    .catch(async (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : error}\n`);
      await closeDb().catch(() => undefined);
      process.exit(1);
    });
}
