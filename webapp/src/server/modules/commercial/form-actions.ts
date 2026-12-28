import 'server-only';
import { getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure, formFields, formText } from '@/server/lib/action-result';
import { COMMERCIAL_ROUTES } from '@/shared/commercial-view';
import { ServiceUnit } from '@/shared/enums';
import { withPanelNotice } from '@/shared/panel-notices';
import {
  CATALOG_FORM_FIELDS,
  CONDITION_FORM_FIELDS,
  CONVERT_LEAD_FIELDS,
  ERASE_LEAD_FIELDS,
  LEAD_FORM_FIELDS,
  LEAD_LOST_FIELDS,
  LICENSE_FORM_FIELDS,
  SETTINGS_FORM_FIELDS,
} from '@/shared/rules/commercial/form-fields';
import {
  archiveCatalogItem,
  createCatalogItem,
  seedSuggestedCatalog,
  updateCatalogItem,
} from './actions/catalog';
import { convertLeadToClient } from './actions/convert-lead';
import { eraseLead } from './actions/erase-lead';
import {
  createLead,
  markLeadLost,
  reopenLead,
  requestLeadConversion,
  updateLead,
} from './actions/leads';
import { saveCommercialSettings, saveDefaultConditions } from './actions/settings';

/**
 * Funções prontas para as Server Actions do Comercial no painel (`src/app/_actions/commercial.ts`;
 * ESPEC-FASES-2-4, G.5.2): leem o `FormData` (ou os argumentos ligados por `.bind`), chamam o caso
 * de uso com o contexto da requisição e devolvem `ActionResult` com a mensagem da tela (o erro de
 * domínio vira a mensagem dele; os campos digitados voltam no erro). Nenhuma regra de negócio aqui:
 * só tradução de formulário.
 */

function values(fields: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(fields)) {
    out[name] = value ?? '';
  }
  return out;
}

function success<T = undefined>(message: string, data?: T): ActionResult<T> {
  return data === undefined ? { ok: true, message } : { ok: true, message, data };
}

// ---------------------------------------------------------------------------
// Configurações → Comercial

/** "Salvar dados da contratada". */
export async function saveCommercialSettingsAction(formData: FormData): Promise<ActionResult> {
  const fields = formFields(formData, SETTINGS_FORM_FIELDS);
  try {
    const ctx = await getRequestContext();
    const result = await saveCommercialSettings(ctx, fields);
    return success(result.message);
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

function conditionsFrom(formData: FormData) {
  const keys = formData.getAll(CONDITION_FORM_FIELDS.key);
  const titles = formData.getAll(CONDITION_FORM_FIELDS.title);
  const bodies = formData.getAll(CONDITION_FORM_FIELDS.body);
  return keys.map((key, index) => ({
    key: typeof key === 'string' ? key : '',
    title: typeof titles[index] === 'string' ? titles[index] : '',
    body: typeof bodies[index] === 'string' ? bodies[index] : '',
  }));
}

/** "Salvar condições" (os blocos na ordem da tela). */
export async function saveDefaultConditionsAction(formData: FormData): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await saveDefaultConditions(ctx, {
      conditions: conditionsFrom(formData),
      lockVersion: formText(formData, CONDITION_FORM_FIELDS.lockVersion),
    });
    return success(result.message);
  } catch (error) {
    return actionFailure(error);
  }
}

// ---------------------------------------------------------------------------
// Catálogo

const L = LICENSE_FORM_FIELDS;

function checked(formData: FormData, name: string): boolean {
  const value = formText(formData, name);
  return value === 'on' || value === 'true' || value === '1';
}

function catalogInput(formData: FormData) {
  const fields = formFields(formData, CATALOG_FORM_FIELDS);
  const licenseDefaults =
    fields.unit === ServiceUnit.LicencaUso
      ? {
          kind: formText(formData, L.kind) ?? '',
          exclusive: checked(formData, L.exclusive),
          purposes: formData.getAll(L.purposes).filter((v) => typeof v === 'string'),
          media: formData.getAll(L.media).filter((v) => typeof v === 'string'),
          termMonths: formText(formData, L.termMonths) ?? '',
          territory: formText(formData, L.territory) ?? '',
          creditRequired: checked(formData, L.creditRequired),
          editsAllowed: checked(formData, L.editsAllowed),
          portfolioUse: checked(formData, L.portfolioUse),
        }
      : null;
  return { fields, input: { ...fields, licenseDefaults } };
}

/** O que foi digitado na licença, para os campos voltarem no erro (listas separadas por vírgula). */
function licenseValues(formData: FormData): Record<string, string> {
  const list = (name: string) =>
    formData
      .getAll(name)
      .filter((v) => typeof v === 'string')
      .join(',');
  return {
    [L.kind]: formText(formData, L.kind) ?? '',
    [L.exclusive]: checked(formData, L.exclusive) ? 'on' : '',
    [L.purposes]: list(L.purposes),
    [L.media]: list(L.media),
    [L.termMonths]: formText(formData, L.termMonths) ?? '',
    [L.territory]: formText(formData, L.territory) ?? '',
    [L.creditRequired]: checked(formData, L.creditRequired) ? 'on' : '',
    [L.editsAllowed]: checked(formData, L.editsAllowed) ? 'on' : '',
    [L.portfolioUse]: checked(formData, L.portfolioUse) ? 'on' : '',
  };
}

/** "Salvar serviço" (novo): volta para a aba Catálogo com o aviso. */
export async function createCatalogItemAction(formData: FormData): Promise<ActionResult> {
  const { fields, input } = catalogInput(formData);
  try {
    const ctx = await getRequestContext();
    await createCatalogItem(ctx, input);
    return {
      ok: true,
      redirectTo: withPanelNotice(COMMERCIAL_ROUTES.hub({ aba: 'catalogo' }), 'servico-criado'),
    };
  } catch (error) {
    return actionFailure(error, { values: { ...values(fields), ...licenseValues(formData) } });
  }
}

/** "Salvar serviço" (editar), com a versão lida (trava otimista). */
export async function updateCatalogItemAction(
  itemUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const { fields, input } = catalogInput(formData);
  try {
    const ctx = await getRequestContext();
    const result = await updateCatalogItem(ctx, { ...input, itemUlid });
    return success(result.message);
  } catch (error) {
    return actionFailure(error, { values: { ...values(fields), ...licenseValues(formData) } });
  }
}

/** "Arquivar": volta para a aba Catálogo com o aviso. */
export async function archiveCatalogItemAction(
  itemUlid: string,
  lockVersion: number,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    await archiveCatalogItem(ctx, { itemUlid, lockVersion });
    return {
      ok: true,
      redirectTo: withPanelNotice(COMMERCIAL_ROUTES.hub({ aba: 'catalogo' }), 'servico-arquivado'),
    };
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Usar catálogo sugerido" (idempotente pelo nome). */
export async function seedSuggestedCatalogAction(): Promise<ActionResult<{ created: number }>> {
  try {
    const ctx = await getRequestContext();
    const result = await seedSuggestedCatalog(ctx);
    return success(result.message, { created: result.created });
  } catch (error) {
    return actionFailure(error);
  }
}

// ---------------------------------------------------------------------------
// Contatos

/** "Cadastrar contato": abre o contato novo com o aviso. */
export async function createLeadAction(formData: FormData): Promise<ActionResult> {
  const fields = formFields(formData, LEAD_FORM_FIELDS);
  try {
    const ctx = await getRequestContext();
    const { lead } = await createLead(ctx, fields);
    return {
      ok: true,
      redirectTo: withPanelNotice(COMMERCIAL_ROUTES.lead(lead.ulid), 'contato-criado'),
    };
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

/** "Salvar contato". */
export async function updateLeadAction(
  leadUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const fields = formFields(formData, LEAD_FORM_FIELDS);
  try {
    const ctx = await getRequestContext();
    const result = await updateLead(ctx, { ...fields, leadUlid });
    return success(result.message);
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

/** "Marcar como perdido" (motivo opcional). */
export async function markLeadLostAction(
  leadUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const fields = formFields(formData, LEAD_LOST_FIELDS);
  try {
    const ctx = await getRequestContext();
    const result = await markLeadLost(ctx, { ...fields, leadUlid });
    return success(result.message);
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

/** "Voltar para em negociação". */
export async function reopenLeadAction(
  leadUlid: string,
  lockVersion: number,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await reopenLead(ctx, { leadUlid, lockVersion });
    return success(result.message);
  } catch (error) {
    return actionFailure(error);
  }
}

/** Gestor: "Pedir para cadastrar o cliente" (avisa owners e admins). */
export async function requestLeadConversionAction(leadUlid: string): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await requestLeadConversion(ctx, leadUlid);
    return success(result.message);
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Criar cliente" / "Vincular ao cliente": devolve o cliente para o link da tela. */
export async function convertLeadAction(
  leadUlid: string,
  formData: FormData,
): Promise<ActionResult<{ clientUlid: string; clientName: string }>> {
  const fields = formFields(formData, CONVERT_LEAD_FIELDS);
  try {
    const ctx = await getRequestContext();
    const { client, message } = await convertLeadToClient(ctx, { ...fields, leadUlid });
    return success(message, { clientUlid: client.ulid, clientName: client.name });
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

/** "Excluir contato" (nome digitado para confirmar): volta para a aba Contatos com o aviso. */
export async function eraseLeadAction(leadUlid: string, formData: FormData): Promise<ActionResult> {
  const fields = formFields(formData, ERASE_LEAD_FIELDS);
  try {
    const ctx = await getRequestContext();
    await eraseLead(ctx, { ...fields, leadUlid });
    return {
      ok: true,
      redirectTo: withPanelNotice(COMMERCIAL_ROUTES.hub({ aba: 'contatos' }), 'contato-excluido'),
    };
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}
