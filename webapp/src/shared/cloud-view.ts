/**
 * O que as telas da nuvem recebem do servidor (sem token, sem id inteiro; ARQUITETURA, seção
 * 26): o bloco "Arquivos na nuvem" da página do cliente e o seletor da biblioteca.
 */
import type { CloudProvider } from './enums/cloud-provider';

/** Linha de conexão na página do cliente (MIDIA-206, MIDIA-207). */
export interface CloudConnectionView {
  ulid: string;
  provider: CloudProvider;
  providerLabel: string;
  label: string;
  /** "{n} arquivo(s) importado(s)" (só os não excluídos, MIDIA-359). */
  assetCount: number;
  /** "autorizado em dd/mm/aaaa" no fuso do cliente, ou `null` sem consentimento. */
  authorizedOn: string | null;
  statusLabel: string;
  healthy: boolean;
  /** Último erro, só quando precisa reconectar. */
  lastError: string | null;
  reconnectHref: string | null;
  canDisconnect: boolean;
}

/** Bloco "Arquivos na nuvem" (MIDIA-205 a MIDIA-208, MIDIA-366). */
export interface ClientCloudSection {
  canConnect: boolean;
  connectLinks: Array<{ provider: CloudProvider; label: string; href: string }>;
  connections: CloudConnectionView[];
}

/** Conexão no seletor da biblioteca (MIDIA-090, MIDIA-197). */
export interface CloudPickerConnection {
  ulid: string;
  label: string;
  needsReconnection: boolean;
  lastError: string | null;
}

/** Botão por provedor no seletor (MIDIA-090, MIDIA-196). */
export interface CloudPickerProvider {
  provider: CloudProvider;
  label: string;
  connections: CloudPickerConnection[];
  /** "Conectar {provedor}" / "Reconectar {provedor}" para quem pode criar conexão. */
  connectHref: string | null;
}

export interface CloudPickerData {
  clientUlid: string;
  folderUlid: string | null;
  providers: CloudPickerProvider[];
}

/** Item listado no seletor (MIDIA-204, MIDIA-368). */
export interface CloudItemView {
  id: string;
  name: string;
  kind: 'folder' | 'image' | 'video' | 'other';
  isMedia: boolean;
  sizeLabel: string | null;
}

export type CloudListing =
  | { kind: 'items'; items: CloudItemView[] }
  | { kind: 'broken'; message: string }
  | { kind: 'error'; message: string };

/** Situação de um arquivo em importação (resultado por arquivo, MIDIA-350). */
export type CloudImportStatus =
  | { id: string; state: 'pending'; name: string | null }
  | { id: string; state: 'imported' | 'already'; name: string; message: string; assetUlid: string }
  | { id: string; state: 'failed'; name: string | null; message: string };
