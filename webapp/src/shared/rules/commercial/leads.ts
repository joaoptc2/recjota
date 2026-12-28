import { BrDocumentKind } from '../../enums/br-document-kind';
import { brDocumentKindOf, formatBrDocument } from '../br-document';
import type { PartySnapshot } from './party';

/**
 * Contato em negociação que vira cliente (ESPEC-FASES-2-4, G.2.3 e G.5.2, `convertLeadToClient`):
 * os dados com que o formulário "Criar cliente com os dados do aceite" já chega preenchido.
 * Código puro.
 *
 * Fonte, nesta ordem: o contratante da versão aceita do orçamento (o que o cliente confirmou no
 * aceite: razão social, nome fantasia e CNPJ/CPF) e, sem aceite, o próprio contato (clínica ou
 * nome profissional, nome e documento). O fuso é o padrão da agência: o contato não tem fuso e a
 * pessoa confere antes de salvar.
 */

export interface LeadConversionSource {
  contactName: string;
  organizationName: string | null;
  document: string | null;
}

export interface LeadConversionDefaults {
  /** Nome do cliente nas listas (clínica ou nome profissional). */
  name: string;
  /** Razão social (PJ) ou nome completo (PF); vazio quando não se sabe. */
  legalName: string;
  /** CPF ou CNPJ formatado ("12.345.678/0001-95"), ou vazio. */
  document: string;
  timezone: string;
}

function clean(value: string | null | undefined): string {
  return value?.trim() ?? '';
}

export function leadConversionDefaults(input: {
  lead: LeadConversionSource;
  /** Contratante da versão aceita (ou da mais recente), se houver orçamento. */
  contratante: Pick<PartySnapshot, 'kind' | 'name' | 'tradeName' | 'document'> | null;
  defaultTimezone: string;
}): LeadConversionDefaults {
  const { lead, contratante } = input;
  const party = contratante !== null && clean(contratante.name) !== '' ? contratante : null;
  const document = clean(party?.document) || clean(lead.document);
  const legalName = clean(party?.name) || (isCnpj(document) ? clean(lead.organizationName) : '');
  const name =
    clean(party?.tradeName) ||
    clean(lead.organizationName) ||
    clean(party?.name) ||
    clean(lead.contactName);
  return {
    name,
    legalName: legalName === name ? '' : legalName,
    document: document === '' ? '' : formatBrDocument(document),
    timezone: input.defaultTimezone,
  };
}

function isCnpj(document: string): boolean {
  return document !== '' && brDocumentKindOf(document) === BrDocumentKind.Cnpj;
}

/** "Clínica Boa Vista" para o aviso de e-mail repetido: a clínica, ou o nome do contato. */
export function leadDisplayName(lead: {
  contactName: string;
  organizationName: string | null;
}): string {
  return clean(lead.organizationName) || lead.contactName;
}

/** "Dr. Paulo Lima · Clínica Sol" (a linha da lista de contatos). */
export function leadLabel(lead: { contactName: string; organizationName: string | null }): string {
  const organization = clean(lead.organizationName);
  return organization === '' || organization === lead.contactName
    ? lead.contactName
    : `${lead.contactName} · ${organization}`;
}
