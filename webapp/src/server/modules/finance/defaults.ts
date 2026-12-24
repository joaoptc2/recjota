import 'server-only';
import { isNotNull } from 'drizzle-orm';
import type { DbOrTx } from '@/server/db/client';
import { financeCategories } from '@/server/db/schema';
import { FINANCE_DEFAULT_CATEGORIES } from '@/shared/rules/finance';

/**
 * Padrões do financeiro (ESPEC-FASES-2-4, H.3.2; passos F4-2 e F4-3): as categorias-modelo para
 * foto, vídeo e social (`FINANCE_DEFAULT_CATEGORIES`). Ficam em código, não na migration, porque o
 * `resetDb` dos testes faz `TRUNCATE` de tudo: a primeira abertura do financeiro e a fábrica de
 * teste chamam esta função (`categories.ts` a reexporta como parte do núcleo).
 *
 * Idempotente e segura em corrida: `INSERT … ON CONFLICT DO NOTHING` **sem alvo**, que pula a
 * linha que bater em qualquer índice único — o parcial do `system_key` (o modelo já existe, mesmo
 * renomeado) **e** o `(kind, lower(name))` (a agência já criou uma categoria própria com o nome do
 * modelo, por exemplo depois de arquivar o modelo e criar outra igual): nesse caso o modelo não é
 * recriado e a chamada não lança 23505 (pendência do F4-2). Devolve quantas foram criadas agora.
 */
export async function ensureFinanceDefaults(db: DbOrTx): Promise<number> {
  const created = await db
    .insert(financeCategories)
    .values(
      FINANCE_DEFAULT_CATEGORIES.map((category, index) => ({
        name: category.name,
        kind: category.kind,
        systemKey: category.systemKey,
        sortOrder: (index + 1) * 10,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: financeCategories.id });
  return created.length;
}

/**
 * As categorias-modelo na primeira tela de quem lança (passo F4-13): o Resumo, **Novo a receber**,
 * **Novo a pagar**, **Novo fee mensal** e Configurações do financeiro. Antes, só o Resumo sem conta
 * e sem título criava os modelos; quem entrava por Configurações › Financeiro (o cartão do painel,
 * A.18), cadastrava a conta e ia ao fee encontrava "Categoria" sem opção nenhuma, para sempre (o
 * Resumo deixava de ser "primeira abertura"). Uma leitura barata decide: só grava quando não há
 * nenhum modelo (`system_key`) — um modelo arquivado ou renomeado conta como existente.
 */
export async function ensureFinanceDefaultsIfMissing(db: DbOrTx): Promise<number> {
  const [model] = await db
    .select({ id: financeCategories.id })
    .from(financeCategories)
    .where(isNotNull(financeCategories.systemKey))
    .limit(1);
  return model ? 0 : ensureFinanceDefaults(db);
}
