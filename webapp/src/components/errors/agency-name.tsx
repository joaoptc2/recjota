'use client';

import { createContext, type ReactNode, useContext } from 'react';

/**
 * Nome da agência para as telas cliente que não recebem metadata do servidor: o `error.tsx`
 * (componente cliente) monta o título da aba "{erro} — {agência}" com ele, como as outras
 * páginas de erro (ARQUITETURA §15, TELAS-214). O layout raiz o lê com `getShellBranding`, que
 * cai no nome do `.env` com o banco fora do ar.
 */
const AgencyNameContext = createContext<string | null>(null);

export function AgencyNameProvider({ name, children }: { name: string; children: ReactNode }) {
  return <AgencyNameContext value={name}>{children}</AgencyNameContext>;
}

/** O nome da agência, ou `null` fora do layout raiz (o `global-error.tsx`). */
export function useAgencyName(): string | null {
  return useContext(AgencyNameContext);
}

/** "{título} — {agência}", ou só o título sem a agência. */
export function errorTabTitle(title: string, agency: string | null): string {
  return agency === null || agency.trim() === '' ? title : `${title} — ${agency}`;
}
