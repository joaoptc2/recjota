import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import { settingPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { logger } from '@/server/lib/logger';
import { parseInput } from '@/server/lib/validation';
import { type AgencyBrandingData, agencyBrandingSchema } from '@/shared/schemas/settings';
import {
  AGENCY_SETTING_KEYS,
  beginAgencySettingsWrite,
  finishAgencySettingsWrite,
  writeAgencySetting,
} from '../agency';
import { SETTINGS_MESSAGES } from '../rules';

/**
 * Salva nome, e-mail de suporte e cor da agência (SaveAgencyBranding do
 * Laravel, CLIENTES-045, CLIENTES-089 a CLIENTES-092):
 * - autoriza `create` em Setting (owner/admin da agência);
 * - valida (nada é gravado com erro) e normaliza: nome aparado, e-mail em
 *   minúsculas, cor em maiúsculas;
 * - grava as três chaves numa transação (no Laravel eram três gravações
 *   soltas, CLIENTES-204); antes do commit marca a gravação e apaga o cache
 *   (Redis fora → desfaz e responde 503) e depois do commit desmarca e apaga
 *   de novo. Um leitor que leu o banco no meio do caminho não consegue
 *   guardar o valor antigo no cache (versão + marca, ver `agency.ts`), mesmo
 *   que a etapa depois do commit falhe.
 * `Setting` não é auditado, como no Laravel (CLIENTES-279).
 */
export async function saveAgencyBranding(
  ctx: RequestContext,
  input: unknown,
): Promise<{ data: AgencyBrandingData; message: string }> {
  assertCan(ctx, settingPolicy, 'create');
  const data = parseInput(agencyBrandingSchema, input);

  let begun = false;
  try {
    await withTransaction(async (tx) => {
      await writeAgencySetting(tx, AGENCY_SETTING_KEYS.name, data.agencyName);
      await writeAgencySetting(tx, AGENCY_SETTING_KEYS.supportEmail, data.supportEmail);
      await writeAgencySetting(tx, AGENCY_SETTING_KEYS.primaryColor, data.primaryColor);
      await beginAgencySettingsWrite();
      begun = true;
    });
  } finally {
    if (begun) {
      try {
        await finishAgencySettingsWrite();
      } catch (error) {
        logger.error(
          { err: error },
          'Não foi possível concluir a limpeza do cache das configurações da agência depois de salvar; o cache fica sem preenchimento até a marca de gravação vencer (1 min).',
        );
      }
    }
  }

  return { data, message: SETTINGS_MESSAGES.brandingSaved };
}
