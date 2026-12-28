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

/**
 * Download nativo do .zip (Fase E, ARQUITETURA §30): com JavaScript, o botão primeiro pede a
 * **pré-checagem** (o mesmo POST com este cabeçalho e `Accept: application/json`), que confere
 * sessão, permissão, cliente, a vaga do processo e o limite por pessoa **sem consumir nada** e
 * responde 204 ou a recusa em JSON, mostrada junto do botão. Passou, o formulário é enviado de
 * verdade (POST nativo): o navegador baixa o .zip em stream, sem passar pela memória da página.
 */
export const EXPORT_PRECHECK_HEADER = 'x-recjota-export-check';

/**
 * Campo escondido do formulário com um valor aleatório da página (só letras, dígitos, `-` e `_`):
 * a resposta do .zip devolve um cookie curto e sem segredo **com esse valor no nome**
 * (`exportStartedCookieName`), e é por ele que a página sabe que o download começou (o envio
 * nativo não avisa a página). Um cookie por envio: com duas abas exportando juntas, cada uma lê e
 * apaga só o próprio (com um nome só, uma apagava ou sobrescrevia o da outra, que ficava em
 * "Gerando o .zip…" até desistir).
 */
export const EXPORT_NONCE_FIELD = 'aviso_download';
export const EXPORT_STARTED_COOKIE = 'rj_export_started';
export const EXPORT_NONCE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

/** Nome do cookie que avisa a página do envio `nonce` (letras, dígitos, `-` e `_`: nome válido). */
export function exportStartedCookieName(nonce: string): string {
  return `${EXPORT_STARTED_COOKIE}_${nonce}`;
}

/**
 * Teto do corpo do envio da exportação (o formulário só manda `EXPORT_NONCE_FIELD`): o servidor
 * lê o corpo só depois de autorizar e para no teto, com 413 (Fase E, ARQUITETURA §30).
 */
export const EXPORT_FORM_MAX_BYTES = 1024;

export const LGPD_MESSAGES = Object.freeze({
  /** CLIENTES-093 (texto do Laravel). */
  confirmMismatch:
    'Digite o nome do cliente exatamente como aparece para confirmar a exclusão definitiva.',
  /** CLIENTES-094: no Laravel saía a chave crua `validation.required`. */
  confirmRequired: 'Digite o nome do cliente no campo para confirmar a exclusão definitiva.',
  alreadyDeleted:
    'Este cliente já tinha sido excluído (por você, em outra aba, ou por outra pessoa). Nada mais a fazer.',
  /**
   * Exportação recusada por módulos (ESPEC-FASE-5, A.4 e X1, revisão adversarial): o .zip junta
   * dados de todas as áreas do cliente, então só exporta quem tem todos os módulos do seu papel.
   * O mesmo texto fica ao lado do botão desabilitado e volta no 403.
   */
  exportNeedsAllModules:
    'A exportação junta dados de todas as áreas do cliente. Peça a quem tem todos os módulos do seu papel, ou ao proprietário.',
  exportRateLimited: (wait: string) =>
    `Muitas exportações em pouco tempo. Aguarde ${wait} e exporte de novo.`,
  exportBusy:
    'Há outras exportações sendo geradas agora. Aguarde um ou dois minutos e exporte de novo.',
  /**
   * "O que fazer" da página de erro do limite (429) da exportação: o tempo de espera é o da
   * mensagem acima dele (`exportRateLimited`, `exportBusy`), não o "um minuto" do 429 genérico.
   */
  exportWaitTodo:
    'Volte à página do cliente e clique em "Exportar dados (.zip)" de novo depois do tempo de espera indicado acima. Nenhum dado foi exportado.',
  /** Corpo maior do que o formulário da exportação manda (413). */
  exportTooLarge:
    'O pedido de exportação chegou com mais dados do que a página do cliente envia, então foi recusado.',
  exportTooLargeTodo:
    'Volte à página do cliente e clique em "Exportar dados (.zip)" de novo. Nenhum dado foi exportado.',
  exportUnavailable:
    'Não foi possível começar a exportação agora (o banco ou a fila do servidor não respondeu). Aguarde alguns instantes e tente de novo; se continuar, avise o responsável pelo servidor.',
  /**
   * Título e "O que fazer" da página de erro dessa falha (503): texto próprio, não o da página
   * de manutenção (`ERROR_CONTENT[503]`, que fala em atualização do sistema e posts na fila;
   * CLIENTES-114).
   */
  exportUnavailableTitle: 'Não foi possível gerar a exportação agora',
  exportUnavailableTodo:
    'Volte à página do cliente e clique em "Exportar dados (.zip)" de novo em alguns instantes. Nenhum dado foi exportado.',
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
