import { z } from 'zod';
import { FINANCE_MESSAGES } from '../rules/finance';

/**
 * Entradas dos arquivos do financeiro (ESPEC-FASES-2-4, A.12 e H.5; passo F4-4): remover um
 * arquivo e mudar se o cliente o vê. O envio em si é pela rota de anexos
 * (`POST /api/anexos/enviar?alvo=finance_entry|finance_invoice&id=<ulid>&tipo=<tipo>`), sem
 * formulário. O formato do ULID é conferido no carregamento (malformado → 404).
 */

const ref = z.string(FINANCE_MESSAGES.staleForm).trim().min(1, FINANCE_MESSAGES.staleForm);

/** Caixa de seleção: marcada chega como "on"/"true"/"1"; ausente = desmarcada. */
const checkbox = z
  .union([z.boolean(), z.string(), z.null()])
  .optional()
  .transform((value) => value === true || value === 'on' || value === 'true' || value === '1');

/** **Remover arquivo**. */
export const financeFileRemoveSchema = z.object({ fileUlid: ref });

/** "Mostrar ao cliente" de um arquivo (boleto e PDF da nota começam visíveis). */
export const financeFileVisibilitySchema = z.object({
  fileUlid: ref,
  visibleToClient: checkbox,
});
