import type { BrDocumentKind } from '../../enums/br-document-kind';
import { formatBrDocument } from '../br-document';

/**
 * As partes do documento comercial (ESPEC-FASES-2-4, G.3.2): o contratante (`contratante jsonb`
 * da versão do orçamento e do contrato) e a contratada (`contratada jsonb`, copiada das
 * Configurações → Comercial no congelamento: os documentos já enviados guardam os dados da época).
 * Código puro.
 */

/** Contratante: pessoa física (CPF) ou jurídica (CNPJ, com representante). */
export interface PartySnapshot {
  kind: BrDocumentKind;
  /** Nome completo (PF) ou razão social (PJ). */
  name: string;
  /** Clínica ou nome profissional (nome fantasia). */
  tradeName: string | null;
  /** CPF ou CNPJ normalizado (11 ou 14 caracteres); formatado na apresentação. */
  document: string | null;
  cityUf: string | null;
  address: string | null;
  email: string | null;
  phone: string | null;
  /** PJ: quem assina pela empresa. */
  representativeName: string | null;
  representativeRole: string | null;
}

/** Contratada (a agência), como sai no documento. */
export interface ContratadaSnapshot {
  legalName: string;
  tradeName: string | null;
  /** CNPJ normalizado. */
  document: string;
  address: string | null;
  cityUf: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  /** Representante que assina pela agência (nome e cargo da época). */
  signerName: string | null;
  signerTitle: string | null;
}

/** Contratante vazio de um tipo (o editor começa daqui quando não há cliente nem contato). */
export function emptyParty(kind: BrDocumentKind = 'cnpj'): PartySnapshot {
  return {
    kind,
    name: '',
    tradeName: null,
    document: null,
    cityUf: null,
    address: null,
    email: null,
    phone: null,
    representativeName: null,
    representativeRole: null,
  };
}

/** "CPF 123.456.789-09" / "CNPJ 12.345.678/0001-95"; sem documento (`null` ou `''`), `null`. */
export function partyDocumentLabel(party: Pick<PartySnapshot, 'kind' | 'document'>): string | null {
  if (party.document === null || party.document === '') {
    return null;
  }
  return `${party.kind === 'cpf' ? 'CPF' : 'CNPJ'} ${formatBrDocument(party.document)}`;
}

/** Nome que aparece no documento: a razão social, com o nome fantasia entre parênteses quando há. */
export function partyDisplayName(party: Pick<PartySnapshot, 'name' | 'tradeName'>): string {
  const tradeName = party.tradeName?.trim() ?? '';
  return tradeName !== '' && tradeName !== party.name ? `${party.name} (${tradeName})` : party.name;
}
