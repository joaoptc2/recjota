import { defineEnum } from './define';

/** Situação de uma conexão (Instagram, Drive, OneDrive) (`ConnectionStatus.php`). */
const base = defineEnum(
  'ConnectionStatus',
  {
    Connected: 'connected',
    Expired: 'expired',
    Revoked: 'revoked',
    Error: 'error',
  },
  {
    connected: 'Conectada',
    expired: 'Token expirado',
    revoked: 'Acesso revogado',
    error: 'Com erro',
  },
);
export type ConnectionStatus = (typeof base.values)[number];

export type TrafficLight = 'green' | 'amber' | 'red';

const LIGHTS: Readonly<Record<ConnectionStatus, TrafficLight>> = Object.freeze({
  connected: 'green',
  expired: 'amber',
  revoked: 'red',
  error: 'red',
});

export const ConnectionStatus = Object.freeze({
  ...base,

  isHealthy(status: ConnectionStatus): boolean {
    return status === base.Connected;
  },

  /** Semáforo da tela "Saúde das integrações" (Seção 6.12). */
  trafficLight(status: ConnectionStatus): TrafficLight {
    return LIGHTS[status];
  },
});
