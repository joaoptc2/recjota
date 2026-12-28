/**
 * O financeiro na LGPD do cliente (ESPEC-FASES-2-4, A.14 e H.9; passo F4-9): os textos da tela e do
 * LEIA-ME, onde as notas fiscais ficam guardadas depois da exclusão e o nome das entradas do .zip.
 * Código puro (servidor e navegador).
 *
 * **Retenção fiscal (decisão F-D1):** na exclusão definitiva, o título a receber que tem
 * recebimento (mesmo estornado: o recebimento nunca se apaga) ou nota fica, sem o nome do cliente
 * (`anonymized_at`, "Cliente excluído"); as notas ficam sem o cliente e os arquivos delas vão para a
 * pasta da agência; o resto do financeiro do cliente sai.
 */

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** O aviso da tela LGPD do cliente, quando há recebimento ou nota que fica guardado (H.9). */
export const FINANCE_LGPD_TEXT = Object.freeze({
  eraseNotice:
    'Os recebimentos e as notas fiscais deste cliente ficam guardados sem o nome por 5 anos, por obrigação fiscal. O resto do financeiro dele será apagado.',
  /** O motivo do evento `client_erased` no histórico do financeiro. */
  eventReason: 'Cliente excluído definitivamente (LGPD): retenção fiscal.',
  /**
   * O texto que fica no lugar de um motivo escrito à mão (cancelamento, estorno, nota não exigida,
   * nota cancelada, reabertura) no que a exclusão guarda (revisão F4-15, achado F415-01): o motivo
   * livre pode citar nome, CPF ou e-mail da pessoa. Onde o banco exige motivo (título cancelado,
   * recebimento estornado), a coluna continua preenchida, com este texto.
   */
  redactedReason: 'Motivo removido na exclusão definitiva do cliente (LGPD).',
  /** Quem agiu pelo portal (a pessoa do cliente), no histórico mantido depois da exclusão. */
  erasedPersonLabel: 'Pessoa do cliente excluído',
  /** As linhas do financeiro no LEIA-ME do .zip. */
  readme: [
    'Os arquivos financeiro_*.json trazem as cobranças, os recebimentos, as notas fiscais, os fees e o',
    'histórico de cobrança do cliente; a pasta financeiro/ traz os comprovantes, boletos e notas.',
    'As contas a pagar da agência não entram.',
  ] as readonly string[],
  /** A linha a mais do LEIA-ME quando quem exportou não vê as notas fiscais (o gestor). */
  readmeWithoutInvoices:
    'As notas fiscais não entram nesta exportação: só o proprietário ou um administrador da agência as exporta.',
});

/** A extensão do arquivo guardado (`.pdf`, `.xml`…), em minúsculas; sem extensão → `bin`. */
export function storedExtension(path: string): string {
  const match = /\.([a-z0-9]{1,5})$/i.exec(path);
  return match?.[1]?.toLowerCase() ?? 'bin';
}

/**
 * Para onde vai o arquivo da nota (PDF ou XML) do cliente excluído: a pasta da agência do ano da
 * emissão (`agencia/financeiro/<AAAA>/notas/<ulid>.<ext>`), que fica no servidor e no backup
 * (A.12). `null` se o ULID ou a data não servem (nada é copiado para um caminho inventado).
 */
export function erasedInvoiceFilePath(
  fileUlid: string,
  storedPath: string,
  issuedOn: string,
): string | null {
  if (!ULID.test(fileUlid) || !/^\d{4}-\d{2}-\d{2}$/.test(issuedOn)) {
    return null;
  }
  return `agencia/financeiro/${issuedOn.slice(0, 4)}/notas/${fileUlid}.${storedExtension(storedPath)}`;
}

/**
 * O nome do arquivo da nota que fica na pasta da agência depois da exclusão: o nome original pode
 * trazer nome ou CPF da pessoa (F415-01); fica só "nota-fiscal" com a extensão guardada.
 */
export function erasedInvoiceFileName(storedPath: string): string {
  return `nota-fiscal.${storedExtension(storedPath)}`;
}

/** A entrada do arquivo do financeiro no .zip: só o ULID conferido (nada do nome original). */
export function financeExportEntryName(fileUlid: string, storedPath: string): string | null {
  return ULID.test(fileUlid) ? `financeiro/${fileUlid}.${storedExtension(storedPath)}` : null;
}

/**
 * A descrição do título anonimizado: só o rótulo da categoria (H.9). A descrição escrita pela
 * agência pode citar pessoa, procedimento ou endereço do cliente. Desde a migration 0015 (achado
 * V11-02) quem grava é o banco, no DELETE do cliente (`finance_erase_client_entries`), com esta
 * mesma regra em SQL; o teste "VER-01" de `runtime-role.test.ts` compara as duas.
 */
export function anonymizedEntryDescription(categoryName: string | null): string {
  const name = (categoryName ?? '').trim();
  return name === '' ? 'Receita' : name.slice(0, 140);
}
