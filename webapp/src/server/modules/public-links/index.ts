import 'server-only';

/**
 * Link público por token (ESPEC-FASES-2-4, A.4): o que as páginas abertas sem conta das três áreas
 * (galerias, comercial e cobrança) usam do servidor. Cada área guarda o token na sua tabela
 * (`token_hash` único) e só chama estas funções.
 */
export { publicOpenKey, type RecordPublicOpenOptions, recordPublicOpen } from './opens';
export {
  issuePublicToken,
  type PublicTokenPrefix,
  parsePublicToken,
  publicLinkUrl,
} from './tokens';
