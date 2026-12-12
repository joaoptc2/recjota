/**
 * Textos e regras puras da LGPD do cliente (exportação em .zip e exclusão definitiva;
 * ARQUITETURA §30). Código puro: usado pela página do cliente (componentes cliente) e pelo
 * servidor. Os textos da tela são os do Blade (`resources/views/agency/clients/show.blade.php`,
 * seção "Dados do cliente (LGPD)"); as mensagens novas dizem o que aconteceu e o que fazer.
 */

export const LGPD_TEXTS = Object.freeze({
  sectionTitle: 'Dados do cliente (LGPD)',
  sectionSubtitle: 'Exportar tudo que o sistema guarda sobre este cliente, ou apagar de vez.',
  exportDescription:
    'Um .zip com posts, aprovações, comentários, mídias (miniaturas), contas conectadas (sem tokens), pessoas e auditoria, em JSON.',
  /** Decisão (CLIENTES-288): o zip leva as notas internas; quem baixa fica sabendo. */
  exportInternalNotice:
    'O arquivo inclui os comentários internos da equipe e o registro técnico das publicações: revise antes de entregar ao cliente.',
  exportButton: 'Exportar dados (.zip)',
  exportPending: 'Gerando o .zip…',
  exportStarted: 'O download do .zip começou. Confira a pasta de downloads do aparelho.',
  deleteWarning:
    'Exclusão definitiva: posts, mídias, relatórios, contas e os usuários do portal que só pertencem a este cliente. Não pode ser desfeita.',
  confirmLabel: 'Digite o nome do cliente para confirmar',
  deleteButton: 'Excluir definitivamente',
  deletePending: 'Excluindo…',
  dialogCancel: 'Cancelar',
});

/** A confirmação do navegador do Blade (CLIENTES-096), agora num diálogo acessível. */
export function deleteConfirmQuestion(clientName: string): string {
  return `Excluir ${clientName} e TODOS os seus dados? Não há como desfazer.`;
}

export const LGPD_MESSAGES = Object.freeze({
  /** CLIENTES-093 (texto do Laravel). */
  confirmMismatch:
    'Digite o nome do cliente exatamente como aparece para confirmar a exclusão definitiva.',
  /** CLIENTES-094: no Laravel saía a chave crua `validation.required`. */
  confirmRequired: 'Digite o nome do cliente no campo para confirmar a exclusão definitiva.',
  alreadyDeleted:
    'Este cliente já tinha sido excluído (por você, em outra aba, ou por outra pessoa). Nada mais a fazer.',
  exportRateLimited: (wait: string) =>
    `Muitas exportações em pouco tempo. Aguarde ${wait} e exporte de novo.`,
  exportBusy:
    'Há outras exportações sendo geradas agora. Aguarde um ou dois minutos e exporte de novo.',
  exportUnavailable:
    'Não foi possível começar a exportação agora (o banco ou a fila do servidor não respondeu). Aguarde alguns instantes e tente de novo; se continuar, avise o responsável pelo servidor.',
  /** O download começou, mas parou no meio (rede ou servidor). */
  exportInterrupted:
    'A exportação parou no meio e o .zip ficou incompleto. Confira a conexão e exporte de novo; se acontecer sempre, avise o responsável pelo servidor.',
  exportOffline:
    'Sem conexão com o servidor: a exportação não começou. Confira a conexão e clique em "Exportar dados (.zip)" de novo.',
  /** Sessão vencida no meio (o `fetch` não segue para o login como a página). */
  exportSignedOut: 'Sua sessão terminou. Atualize a página, entre de novo e exporte outra vez.',
  /**
   * Exclusão sem resposta (ARQUITETURA §15): não dá para saber se chegou; tentar de novo é seguro
   * (se a primeira chegou, volta para a lista com "já tinha sido excluído").
   */
  deleteConnectionLost: {
    offline:
      'Sem conexão com o servidor: não deu para confirmar se o cliente foi excluído. Confira a conexão e clique em "Excluir definitivamente" de novo; se ele já tiver saído, você volta para a lista de clientes.',
    badResponse:
      'O servidor não respondeu direito (ele pode estar sendo atualizado) e não deu para confirmar se o cliente foi excluído. Aguarde alguns instantes e clique em "Excluir definitivamente" de novo; se ele já tiver saído, você volta para a lista de clientes.',
  },
});

/** Mensagem de sucesso da exclusão (CLIENTES-095, texto do Laravel). */
export function clientErasedMessage(name: string, files: number, people: number): string {
  return `Cliente "${name}" excluído definitivamente: ${files} arquivo(s) e ${people} usuário(s) do portal removidos. Isto não pode ser desfeito.`;
}

/** O nome do cliente tem no máximo 255 caracteres (`CLIENT_TEXT_MAX`): o campo também. */
export const CONFIRMATION_MAX = 255;

/**
 * A confirmação digitada confere com o nome do cliente? (`trim($confirmacao) === $client->name`,
 * CLIENTES-034/CLIENTES-196): maiúsculas e acentos contam. A entrada já chega limpa de controles
 * (o NUL não dá 500) e aparada.
 */
export function confirmationMatches(typed: string, clientName: string): boolean {
  return typed !== '' && typed === clientName;
}
