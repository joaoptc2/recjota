/**
 * Schema do banco (Drizzle). Um arquivo por domínio nesta pasta, todos
 * re-exportados aqui.
 *
 * Regras (ver docs/ARQUITETURA.md, seção 3):
 * - nomes de tabela e coluna em snake_case iguais aos do Laravel;
 * - `timestamptz` sempre (UTC), `id` bigint identity, `ulid` quando exposto;
 * - nome da coluna sempre explícito, chave TS em camelCase:
 *   `clientId: bigint('client_id', { mode: 'number' })`;
 * - colunas de enum são `text` com check gerado de `src/shared/enums`
 *   (`enumCheck` em `_helpers.ts`);
 * - os arquivos de schema NÃO importam 'server-only' nem usam o alias '@/':
 *   o drizzle-kit os carrega fora do Next (use imports relativos).
 */
export * from './approvals';
export * from './audit';
export * from './briefs';
export * from './calendar';
export * from './campaigns';
export * from './clients';
export * from './comments';
export * from './commercial';
export * from './compliance';
export * from './consents';
export * from './content-plan';
export * from './document-sequences';
export * from './finance';
export * from './galleries';
export * from './material-requests';
export * from './media';
export * from './metrics';
export * from './morph';
export * from './notifications';
export * from './posts';
export * from './publishing';
export * from './relations';
export * from './reports';
export * from './settings';
export * from './social';
export * from './tasks';
export * from './users';
