/**
 * Schema do banco (Drizzle). Um arquivo por domínio nesta pasta, todos
 * re-exportados aqui: `export * from './clients';` etc.
 *
 * Regras (ver docs/ARQUITETURA.md, seção 3):
 * - nomes de tabela e coluna em snake_case iguais aos do Laravel;
 * - `timestamptz` sempre (UTC), `id` bigint identity, `ulid` quando exposto;
 * - nome da coluna sempre explícito, chave TS em camelCase:
 *   `clientId: bigint('client_id', { mode: 'number' })`;
 * - os arquivos de schema NÃO importam 'server-only' nem usam o alias '@/':
 *   o drizzle-kit os carrega fora do Next (use imports relativos).
 */
export {};
