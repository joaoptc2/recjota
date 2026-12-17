import { defineEnum } from './define';

/** Resultado de uma tentativa de renovação de token (Seção 7.1.3, `TokenRefreshOutcome.php`). */
export const TokenRefreshOutcome = defineEnum(
  'TokenRefreshOutcome',
  {
    Refreshed: 'refreshed',
    /** Erro permanente: conta marcada como expirada e gestores avisados. */
    Expired: 'expired',
    /** Erro transitório: fica para a próxima execução. */
    Deferred: 'deferred',
  },
  {
    refreshed: 'renovado',
    expired: 'expirado',
    deferred: 'adiado',
  },
);
export type TokenRefreshOutcome = (typeof TokenRefreshOutcome.values)[number];
