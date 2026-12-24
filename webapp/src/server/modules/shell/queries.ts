import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { cache } from 'react';
import { linkedClientIds } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { clients } from '@/server/db/schema';
import { logger } from '@/server/lib/logger';
import { clientLogoUrl } from '@/server/modules/clients/rules';
import {
  type AgencyBranding,
  defaultBranding,
  getAgencyBranding,
} from '@/server/modules/settings/agency';
import { DEFAULT_PRIMARY_COLOR } from '@/shared/rules/color';

/**
 * Leituras das cascas (layouts) do painel, do portal e das telas públicas.
 * Nada aqui é regra de negócio: é o que o Laravel lia em cada layout
 * (`config('agency.*')` com o branding salvo, `$user->clients()->first()`).
 */

/**
 * Nome, cor e e-mail de suporte da agência para títulos e rodapés
 * (TELAS-014/030). Uma consulta por requisição; banco fora do ar → `.env`
 * (o Laravel também ignorava a falha do banco ao aplicar o branding).
 * Quem chama fora de uma tela já dinâmica (o layout raiz) faz `connection()`
 * antes: o build nunca pré-renderiza com o .env de produção (sem APP_KEY).
 */
export const getShellBranding = cache(async (): Promise<AgencyBranding> => {
  try {
    return await getAgencyBranding();
  } catch (error) {
    logger.warn(
      { err: error },
      'Não foi possível ler o branding da agência no banco; usando o .env.',
    );
    return defaultBranding();
  }
});

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}){1,2}$/;

export interface PortalClient {
  ulid: string;
  name: string;
  /** Cor primária do cliente (`brand_colors.primary`) ou a da agência; sempre #RGB/#RRGGBB. */
  primaryColor: string;
  /** Inicial mostrada no quadrado do cabeçalho (TELAS-026). */
  initial: string;
  /** Logo do cliente (rota com a policy), ou `null` para mostrar a inicial. */
  logoUrl: string | null;
}

/**
 * Cor primária do cliente ou, sem cor válida, a da agência (`Client::primaryColor()`); sem
 * nenhuma das duas, a padrão (`DEFAULT_PRIMARY_COLOR`, a tinta da RecJota).
 */
export function resolvePrimaryColor(clientColor: unknown, agencyColor: string): string {
  if (typeof clientColor === 'string' && HEX_COLOR.test(clientColor.trim())) {
    return clientColor.trim();
  }
  return HEX_COLOR.test(agencyColor) ? agencyColor : DEFAULT_PRIMARY_COLOR;
}

/** Primeira letra do nome (como `mb_substr($nome, 0, 1)`), "?" sem nome. */
export function clientInitial(name: string | null | undefined): string {
  const first = name?.trim().match(/^\P{M}\p{M}*/u)?.[0];
  return first === undefined ? '?' : first.toLocaleUpperCase('pt-BR');
}

/**
 * Cliente do portal (white-label): o primeiro cliente (não arquivado)
 * vinculado ao usuário, como o layout do Laravel (TELAS-024/025). `null`
 * para usuário sem vínculo — o cabeçalho mostra "Seu perfil".
 */
export const getPortalClient = cache(async (userId: number): Promise<PortalClient | null> => {
  const [firstId] = await linkedClientIds(userId);
  if (firstId === undefined) {
    return null;
  }
  const [row] = await getDb()
    .select({
      ulid: clients.ulid,
      name: clients.name,
      brandColors: clients.brandColors,
      logoPath: clients.logoPath,
    })
    .from(clients)
    .where(and(eq(clients.id, firstId), isNull(clients.deletedAt)))
    .limit(1);
  if (row === undefined) {
    return null;
  }
  const branding = await getShellBranding();
  return {
    ulid: row.ulid,
    name: row.name,
    primaryColor: resolvePrimaryColor(row.brandColors?.primary, branding.primaryColor),
    initial: clientInitial(row.name),
    logoUrl: clientLogoUrl(row),
  };
});
