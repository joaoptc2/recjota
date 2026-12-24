import 'server-only';
import { APPROVAL_DEFAULTS } from '@/shared/rules/limits';
import { LOGO_MESSAGES } from '@/shared/schemas/clients';

/**
 * Textos e regras puras do módulo de clientes. Mensagens do Laravel quando
 * ele as define; as telas de cadastro e edição são novas (CLIENTES-186,
 * decisão em docs/ARQUITETURA.md, "Fase B — clientes e usuários").
 */
export const CLIENT_MESSAGES = Object.freeze({
  clientNotFound:
    'Não encontramos este cliente: o endereço está errado ou o cliente foi removido. Volte para a lista de clientes.',
  clientUpdated: 'Dados do cliente salvos.',
  settingsSaved:
    'Configuração de aprovação salva. Ela vale para os próximos posts e pedidos de aprovação.',
  logoRequired: LOGO_MESSAGES.required,
  logoTooLarge: LOGO_MESSAGES.tooLarge,
  logoWrongType: LOGO_MESSAGES.wrongType,
  logoUnreadable:
    'Não foi possível ler esta imagem. Confira se o arquivo abre no computador e envie de novo.',
  logoWriteFailed:
    'Não foi possível gravar a logo no servidor. Tente de novo; se continuar, avise o responsável pelo servidor (permissão de escrita em STORAGE_PATH).',
  logoSaved: LOGO_MESSAGES.saved,
  logoRemoved: 'Logo removida. O portal volta a mostrar a inicial do cliente.',
  logoMissing: 'Este cliente não tem logo.',
});

/** Linha de configurações (ou ausência dela) como a página do cliente mostra. */
export interface ApprovalSettingsView {
  configured: boolean;
  approvalRequired: boolean;
  internalReviewRequired: boolean;
  approvalDeadlineHours: number;
  minApprovals: number;
  autoPublishOnApproval: boolean;
  brandGuidelines: string | null;
}

/**
 * "Configuração de aprovação" (CLIENTES-139, CLIENTES-185): sem linha, os
 * Sim/Não aparecem como "Não" e prazo/aprovadores com o padrão (48 h, 1).
 * Atenção: a criação de post trata a ausência como aprovação obrigatória
 * (CLIENTES-016) — a tela mostra o que está gravado, como o Laravel.
 */
export function approvalSettingsView(
  row: {
    approvalRequired: boolean;
    internalReviewRequired: boolean;
    approvalDeadlineHours: number;
    minApprovals: number;
    autoPublishOnApproval: boolean;
    brandGuidelines: string | null;
  } | null,
): ApprovalSettingsView {
  if (row === null) {
    return {
      configured: false,
      approvalRequired: false,
      internalReviewRequired: false,
      approvalDeadlineHours: APPROVAL_DEFAULTS.deadlineHours,
      minApprovals: APPROVAL_DEFAULTS.minApprovals,
      autoPublishOnApproval: false,
      brandGuidelines: null,
    };
  }
  return { configured: true, ...row };
}

/**
 * Valores iniciais do formulário de configuração: sem linha, os padrões
 * da migration (aprovação obrigatória, 48 h), que são o que a criação de
 * post já assume (CLIENTES-016).
 */
export function approvalSettingsFormDefaults(
  row: {
    approvalRequired: boolean;
    internalReviewRequired: boolean;
    approvalDeadlineHours: number;
    autoPublishOnApproval: boolean;
    brandGuidelines: string | null;
  } | null,
) {
  return {
    approvalRequired: row?.approvalRequired ?? true,
    internalReviewRequired: row?.internalReviewRequired ?? false,
    approvalDeadlineHours: row?.approvalDeadlineHours ?? APPROVAL_DEFAULTS.deadlineHours,
    autoPublishOnApproval: row?.autoPublishOnApproval ?? false,
    brandGuidelines: row?.brandGuidelines ?? '',
  };
}

/** `brand_colors` com a cor primária trocada (ou removida), sem perder outras chaves. */
export function withPrimaryColor(
  current: Record<string, unknown> | null | undefined,
  primary: string | null,
): Record<string, unknown> | null {
  const next: Record<string, unknown> = { ...(current ?? {}) };
  if (primary === null) {
    delete next.primary;
  } else {
    next.primary = primary;
  }
  return Object.keys(next).length === 0 ? null : next;
}

/**
 * Cor primária gravada do cliente (`brand_colors.primary`) como texto do
 * formulário: nulo, vazio ou fora do formato contam como ausente
 * (CLIENTES-308).
 */
export function storedPrimaryColor(brandColors: unknown): string | null {
  if (brandColors === null || typeof brandColors !== 'object') {
    return null;
  }
  const value = (brandColors as Record<string, unknown>).primary;
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.trim())
    ? value.trim().toUpperCase()
    : null;
}

/** Endereço da logo (com o arquivo como versão, para o cache do navegador). */
export function clientLogoUrl(client: { ulid: string; logoPath: string | null }): string | null {
  if (client.logoPath === null || client.logoPath === '') {
    return null;
  }
  const version = client.logoPath.split('/').pop() ?? '';
  return `/api/clientes/${client.ulid}/logo?v=${encodeURIComponent(version)}`;
}
