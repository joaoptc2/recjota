/**
 * Regras puras e textos da nuvem (Google Drive e OneDrive; ARQUITETURA, seção 26). Usadas
 * pelo servidor (casos de uso, clientes HTTP, job) e pelas telas — sem banco, sem segredo.
 * Os textos são os do Laravel (`ImportCloudFile`, `CloudPicker`, `CloudOAuthController`,
 * `CloudApiException`, `CloudTokenManager`, `DisconnectCloudAccount`, `resources/js/app.js`),
 * com as adaptações registradas na seção 26.
 */
import { CloudProvider } from '../enums/cloud-provider';
import { ConnectionStatus } from '../enums/connection-status';
import { formatNumberPtBr, humanSize, MEDIA_MAX_UPLOAD_BYTES } from './media';
import { cleanSingleLineText, limitText } from './text';

/** Renova o access token quando faltam menos de 5 min (`CloudTokenManager::REFRESH_MARGIN_SECONDS`). */
export const CLOUD_TOKEN_REFRESH_MARGIN_SECONDS = 300;
/** Teto do arquivo importado (`cloud_temp.max_bytes`, 100 MB — o limite de vídeo da Meta). */
export const CLOUD_IMPORT_MAX_BYTES = MEDIA_MAX_UPLOAD_BYTES;
/** Motivo do cancelamento na URL do callback: `Str::limit(…, 160)` (MIDIA-062). */
export const CLOUD_REASON_MAX = 160;
/** Prazo de cada chamada às APIs (`services.*.timeout`, 8 s) e do download (40 s). */
export const CLOUD_TIMEOUT_MS = 8_000;
export const CLOUD_DOWNLOAD_TIMEOUT_MS = 40_000;
/** Até quanto tempo o download para publicar é reaproveitado (o TTL de 2 h do Laravel). */
export const CLOUD_PUBLISH_REUSE_MS = 2 * 60 * 60 * 1000;
/** Quantos arquivos uma importação em lote aceita (o Picker permite escolher vários). */
export const CLOUD_IMPORT_BATCH_MAX = 20;
/** Tamanho máximo de um id de arquivo/pasta do provedor (Drive ~33, OneDrive ~34-40). */
export const CLOUD_ITEM_ID_MAX = 200;
/** Nome de pasta da trilha guardado no navegador. */
export const CLOUD_FOLDER_NAME_MAX = 255;

/** Escopos pedidos na autorização (`config/services.php`), nesta ordem. */
export const GOOGLE_DRIVE_SCOPES = Object.freeze([
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/userinfo.email',
] as const);
export const ONEDRIVE_SCOPES = Object.freeze([
  'openid',
  'email',
  'offline_access',
  'User.Read',
  'Files.Read',
  'Sites.Read.All',
] as const);

/**
 * Escopo sem o qual a conexão não serve para nada (decisão de MIDIA-356): no consentimento
 * granular da Google dá para desmarcar o Drive, e a conexão ficava "Conectada" e falhava ao
 * listar e baixar. Só é conferido quando a resposta do token informa os escopos.
 */
export const ESSENTIAL_CLOUD_SCOPE: Readonly<Record<CloudProvider, string>> = Object.freeze({
  google_drive: 'https://www.googleapis.com/auth/drive.file',
  onedrive: 'Files.Read',
});

/** MIME de pasta do Google Drive. */
export const GOOGLE_FOLDER_MIME = 'application/vnd.google-apps.folder';

export const CLOUD_ROUTES = Object.freeze({
  /** "Conectar {provedor}" / "Reconectar" (MIDIA-057). */
  connect: (provider: CloudProvider, clientUlid: string) =>
    `/painel/integracoes/nuvem/${CloudProvider.slug(provider)}/conectar/${clientUlid}`,
  callback: (provider: CloudProvider) => `/api/oauth/${CloudProvider.slug(provider)}/callback`,
  /** Token do Google Picker (MIDIA-077): o único ponto em que um token sai do servidor. */
  pickerToken: (connectionUlid: string) => `/api/nuvem/${connectionUlid}/token`,
});

/** `CloudConnection::label()`: e-mail da conta, senão o nome, senão o rótulo do provedor. */
export function cloudConnectionLabel(connection: {
  provider: CloudProvider;
  accountEmail: string | null;
  accountName: string | null;
}): string {
  return (
    connection.accountEmail ?? connection.accountName ?? CloudProvider.label(connection.provider)
  );
}

/** `needsReconnection()`: qualquer situação diferente de "Conectada" (MIDIA-011). */
export function cloudNeedsReconnection(status: string | null | undefined): boolean {
  return status !== ConnectionStatus.Connected;
}

/** `isTokenExpiring(margem)`: sem validade, ou vencendo até agora + margem (MIDIA-011, MIDIA-069). */
export function isCloudTokenExpiring(
  expiresAt: Date | null,
  now: Date,
  marginSeconds = CLOUD_TOKEN_REFRESH_MARGIN_SECONDS,
): boolean {
  return expiresAt === null || expiresAt.getTime() <= now.getTime() + marginSeconds * 1000;
}

/** Número do projeto do Google (prefixo do client_id antes do 1º "-"), para o Picker (MIDIA-080). */
export function googleAppId(clientId: string): string {
  const index = clientId.indexOf('-');
  return index < 0 ? clientId : clientId.slice(0, index);
}

/** Imagem ou vídeo pelo MIME informado pelo provedor (`CloudFile::isMedia`, MIDIA-016). */
export function isCloudMediaMime(mime: string | null | undefined): boolean {
  return typeof mime === 'string' && (mime.startsWith('image/') || mime.startsWith('video/'));
}

/**
 * Escopos da resposta do token: texto separado por espaços; vazio → lista vazia (MIDIA-073).
 * Limpos como o resto do texto do provedor (ARQUITETURA, seção 26): vão para
 * `cloud_connections.scopes` e para os `escopos` da auditoria, e um NUL faria o insert do
 * callback falhar (500); um controle de direção grudado no escopo essencial o esconderia da
 * conferência (`missingEssentialScope`).
 */
export function scopesFromText(value: unknown): string[] {
  if (typeof value !== 'string') {
    return [];
  }
  return cleanSingleLineText(value)
    .split(/\s+/)
    .filter((scope) => scope !== '');
}

/** Escopo essencial ausente (só quando a resposta informa os escopos). */
export function missingEssentialScope(provider: CloudProvider, scopes: readonly string[]): boolean {
  return scopes.length > 0 && !scopes.includes(ESSENTIAL_CLOUD_SCOPE[provider]);
}

/** Item da nuvem como o seletor e a importação o veem (`CloudFile`, MIDIA-016). */
export interface CloudFileInfo {
  id: string;
  name: string;
  mimeType: string | null;
  sizeBytes: number | null;
  isFolder: boolean;
}

/**
 * Recusa antes de baixar (`ImportCloudFile::assertImportable`, MIDIA-083): pasta, MIME
 * informado que não é imagem nem vídeo, tamanho informado acima de 100 MB (desconhecido não é
 * conferido aqui; o download confere o tamanho real, MIDIA-257). `null` = pode baixar.
 */
export function cloudImportProblem(file: CloudFileInfo, provider: CloudProvider): string | null {
  if (file.isFolder) {
    return CLOUD_MESSAGES.isFolder(file.name);
  }
  if (!isCloudMediaMime(file.mimeType)) {
    return CLOUD_MESSAGES.notMedia(file.name, file.mimeType);
  }
  if (file.sizeBytes !== null && file.sizeBytes > CLOUD_IMPORT_MAX_BYTES) {
    return CLOUD_MESSAGES.tooLarge(file.name, file.sizeBytes, provider);
  }
  return null;
}

/**
 * O arquivo pode ter mudado no provedor depois de entrar na biblioteca (MIDIA-400, MIDIA-085)?
 * Sim quando o tamanho informado difere do gravado ou quando a última alteração informada é
 * posterior ao import (`created_at` da mídia). Sem esses dados, não: o "já vinculado" devolve o
 * existente sem baixar, como no Laravel. Quando diz que sim, o job baixa e confere o SHA-256.
 */
export function cloudFileMayHaveChanged(
  file: { sizeBytes: number | null; modifiedAt: Date | null },
  asset: { sizeBytes: number | null; createdAt: Date },
): boolean {
  if (file.sizeBytes !== null && asset.sizeBytes !== null && file.sizeBytes !== asset.sizeBytes) {
    return true;
  }
  return file.modifiedAt !== null && file.modifiedAt.getTime() > asset.createdAt.getTime();
}

/** Tamanho na linha do seletor: o `humanSize()` da biblioteca (MIDIA-204). */
export function cloudSizeLabel(bytes: number | null): string | null {
  return bytes === null ? null : humanSize(bytes);
}

function sizeInMb(bytes: number): string {
  // `number_format($bytes / 1048576, 1, ',', '.')` do PHP.
  return `${formatNumberPtBr(bytes / 1_048_576, 1)} MB`;
}

const providerLabel = (provider: CloudProvider) => CloudProvider.label(provider);

/**
 * Depois do texto do Laravel no "Desconectar" da nuvem (CLIENTES-143): o post com um desses
 * arquivos que vence com a conexão desfeita falha de vez (a ponte recusa, MIDIA-174) e não volta
 * sozinho com a reconexão (revisão E3; mesma regra do Instagram, seção 24).
 */
const CLOUD_SCHEDULED_POSTS_NOTE =
  'Posts agendados com esses arquivos que vencerem antes disso falham; depois de reconectar, use "Publicar de novo" em cada um.';

export const CLOUD_MESSAGES = Object.freeze({
  // Importação e seletor (campo `cloud`, MIDIA-143 a MIDIA-150)
  connectionBroken: (provider: CloudProvider) =>
    `A conexão com o ${providerLabel(provider)} precisa ser refeita antes de importar arquivos. Clique em "Reconectar" na página do cliente.`,
  isFolder: (name: string) =>
    `"${name}" é uma pasta. Abra-a e escolha um arquivo de imagem ou vídeo.`,
  notMedia: (name: string, mime: string | null) =>
    `"${name}" não é imagem nem vídeo (${mime ?? 'tipo desconhecido'}). Só JPEG, PNG, WebP, GIF, MP4 e MOV entram na biblioteca.`,
  tooLarge: (name: string, bytes: number, provider: CloudProvider) =>
    `"${name}" tem ${sizeInMb(bytes)}; o limite para publicar no Instagram é ${CLOUD_IMPORT_MAX_BYTES / 1_048_576} MB. Reduza o arquivo no ${providerLabel(provider)} e tente de novo.`,
  /**
   * MIDIA-257: o download passou de 100 MB (o provedor não informou o tamanho ou informou
   * menos). O corte acontece logo depois do teto, então o texto diz "mais de", não o parcial.
   */
  tooLargeDownloaded: (name: string, provider: CloudProvider) =>
    `"${name}" tem mais de ${CLOUD_IMPORT_MAX_BYTES / 1_048_576} MB; o limite para publicar no Instagram é ${CLOUD_IMPORT_MAX_BYTES / 1_048_576} MB. Reduza o arquivo no ${providerLabel(provider)} e tente de novo.`,
  wrongRealType: (name: string, mime: string | null) =>
    `O arquivo "${name}" não é um tipo aceito (${mime ?? 'desconhecido'}). Escolha JPEG, PNG, WebP, GIF, MP4 ou MOV.`,
  noConnection: 'Escolha uma conexão antes de importar.',
  unexpected:
    'Não foi possível importar o arquivo agora. Tente de novo; se persistir, fale com o suporte.',
  imported: (filename: string) => `"${filename}" entrou na biblioteca.`,
  /** MIDIA-349: o existente devolvido não "entrou" — diz que já estava. */
  alreadyInLibrary: (filename: string) =>
    `"${filename}" já estava na biblioteca; nada foi importado de novo.`,
  /** MIDIA-400: escolher de novo um arquivo que mudou no provedor cria outra mídia. */
  importedNewVersion: (filename: string, provider: CloudProvider) =>
    `"${filename}" mudou no ${providerLabel(provider)} desde a última importação e entrou na biblioteca como uma mídia nova. Troque a mídia nos posts que usam a versão anterior e peça a aprovação outra vez.`,
  importing: (name: string) => `Importando "${name}"…`,
  importLost:
    'A importação deste arquivo não terminou (o servidor pode ter reiniciado). Importe o arquivo de novo.',
  /** A tela parou de consultar (cerca de 4 min sem resposta do worker, MIDIA-350). */
  importSlow: (name: string) =>
    `A importação de "${name}" está demorando mais que o normal. Atualize a página em alguns minutos para ver se o arquivo entrou na biblioteca; se não entrou, importe de novo.`,
  /** MIDIA-352: mensagem própria da pasta temporária (no Laravel citava MEDIA_BRIDGE_PATH). */
  tempWriteFailed:
    'Não foi possível gravar o arquivo baixado em STORAGE_PATH/tmp. Verifique se a pasta existe e aceita gravação, e tente de novo.',
  imageTooBig:
    'A imagem tem pixels demais para o sistema processar (acima de 120 megapixels). Reduza a resolução no provedor e importe de novo.',
  unreadable: (name: string) =>
    `O arquivo "${name}" parece corrompido e não pôde ser lido. Exporte o arquivo de novo no provedor e importe outra vez.`,
  nameTooLong:
    'O nome do arquivo tem mais de 255 caracteres. Renomeie o arquivo no provedor e importe de novo.',
  nothingChosen: 'Escolha ao menos um arquivo para importar.',
  /** Id do provedor vazio, longo demais ou com controle (o Zod daria o texto em inglês, M21). */
  fileIdInvalid:
    'Não foi possível identificar o arquivo escolhido. Abra o seletor e escolha o arquivo de novo.',
  tooManyAtOnce: `Escolha no máximo ${CLOUD_IMPORT_BATCH_MAX} arquivos por vez.`,

  // OAuth, desconexão e token do Picker (MIDIA-159 a MIDIA-169)
  notConfigured: (provider: CloudProvider) =>
    provider === CloudProvider.GoogleDrive
      ? 'A integração com o Google Drive ainda não foi configurada. Preencha GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET (e GOOGLE_API_KEY, para o seletor do Google) no .env e tente de novo.'
      : 'A integração com o OneDrive ainda não foi configurada. Preencha MS_CLIENT_ID e MS_CLIENT_SECRET no .env e tente de novo.',
  invalidState: (provider: CloudProvider) =>
    `A autorização do ${providerLabel(provider)} não corresponde a um pedido iniciado aqui ou expirou. Volte à página do cliente e clique em "Conectar" novamente.`,
  cancelled: (provider: CloudProvider, reason: string) =>
    `A autorização não foi concluída no ${providerLabel(provider)} (${limitText(reason, CLOUD_REASON_MAX)}). Clique em "Conectar" e aceite todas as permissões.`,
  noCode: (provider: CloudProvider) =>
    `O ${providerLabel(provider)} não devolveu o código de autorização. Tente conectar novamente.`,
  missingScope: (provider: CloudProvider) =>
    provider === CloudProvider.GoogleDrive
      ? 'O Google Drive foi autorizado sem a permissão de ver os arquivos escolhidos no seletor. Clique em "Conectar Google Drive" de novo e deixe marcada a permissão do Google Drive.'
      : 'O OneDrive foi autorizado sem a permissão de ler os arquivos. Clique em "Conectar OneDrive" de novo e aceite todas as permissões pedidas.',
  connected: (provider: CloudProvider, clientName: string, label: string) =>
    `${providerLabel(provider)} conectado ao cliente ${clientName} (${label}). Agora os arquivos dessa conta podem entrar na biblioteca.`,
  connectedGeneric: 'Nuvem conectada. Agora os arquivos dessa conta podem entrar na biblioteca.',
  failedGeneric:
    'A conexão com a nuvem não foi concluída. Volte à página do cliente e clique em "Conectar" de novo.',
  unavailable:
    'Não foi possível iniciar a conexão com a nuvem porque um serviço interno está fora do ar. Tente de novo em alguns minutos.',
  /**
   * `automatic`: publicação automática ligada (`INSTAGRAM_ENABLED`). Desligada (o organizador,
   * Fase 1; ARQUITETURA §34) nada é publicado pelo sistema: o aviso não fala de publicar nem de
   * "Publicar de novo" (que não existe nesse modo).
   */
  disconnected: (provider: CloudProvider, assets: number, automatic = true) =>
    assets === 0
      ? `${providerLabel(provider)} desconectado.`
      : automatic
        ? `${providerLabel(provider)} desconectado. ${assets} arquivo(s) importado(s) continuam na biblioteca, mas só publicam depois de reconectar. ${CLOUD_SCHEDULED_POSTS_NOTE}`
        : `${providerLabel(provider)} desconectado. ${assets} arquivo(s) importado(s) continuam na biblioteca; para importar novos, conecte de novo.`,
  disconnectedLastError:
    'Conexão desfeita pela equipe. Clique em "Reconectar" para voltar a usar arquivos desta conta.',
  noRefreshToken: (provider: CloudProvider) =>
    `A conexão com o ${providerLabel(provider)} não tem token de renovação. Clique em "Reconectar" e autorize novamente.`,
  pickerReconnect: 'A conexão precisa ser refeita. Clique em "Reconectar" na página do cliente.',
  disconnectConfirm: (provider: CloudProvider, label: string, automatic = true) =>
    automatic
      ? `Desconectar ${providerLabel(provider)} (${label})? Os arquivos importados continuam na biblioteca, mas só publicam depois de reconectar. ${CLOUD_SCHEDULED_POSTS_NOTE}`
      : `Desconectar ${providerLabel(provider)} (${label})? Os arquivos já importados continuam na biblioteca; para importar novos desta conta, conecte de novo.`,
  connectionGone:
    'Esta conexão de nuvem não existe mais. Atualize a página para ver as conexões como estão agora.',
  clientGone:
    'O cliente desta conexão não existe mais (foi removido enquanto a autorização acontecia). Confira a lista de clientes.',
  /** Importação cujo cliente foi arquivado ou excluído de vez (LGPD) no meio (ARQUITETURA §30). */
  importClientGone:
    'O cliente foi arquivado ou excluído enquanto o arquivo era importado; nada entrou na biblioteca. Confira a lista de clientes.',

  // Seletor (MIDIA-198 a MIDIA-203)
  brokenDefault: 'Esta conexão precisa ser refeita.',
  googleNotice:
    'O Google só mostra ao sistema os arquivos que você escolher no seletor. A lista abaixo é o que já foi escolhido antes.',
  emptyGoogle:
    'Nenhum arquivo escolhido ainda. Clique em "Abrir o Google Drive" para selecionar imagens ou vídeos.',
  emptyOneDrive: 'Esta pasta está vazia.',

  // Google Picker no navegador (MIDIA-168, MIDIA-351)
  pickerNoAccess: 'Não foi possível obter acesso ao Google Drive. Reconecte a conta.',
  pickerScriptFailed:
    'Não foi possível carregar o seletor do Google. Verifique a conexão e tente de novo.',
  pickerLoadFailed: 'O seletor do Google não carregou. Tente de novo em instantes.',
  pickerForbidden:
    'A sua conta não tem permissão para usar o Google Drive deste cliente. Peça a um gestor da agência para revisar o seu acesso.',
  pickerSession: 'Sua sessão terminou. Entre de novo e abra o Google Drive outra vez.',
  pickerBadResponse:
    'O servidor não respondeu direito agora (ele pode estar sendo atualizado). Aguarde alguns instantes e tente de novo.',
  pickerOffline:
    'Sem conexão com a internet: o seletor do Google não abriu. Confira a conexão e tente de novo.',

  // Página do cliente (MIDIA-208)
  emptyCanConnect:
    'Conecte o Google Drive ou o OneDrive do cliente para escolher imagens e vídeos direto de lá, sem baixar e subir de novo. O original continua na nuvem; aqui fica só a miniatura.',
  emptyCannotConnect:
    'Peça a um gestor de contas para conectar o Google Drive ou o OneDrive deste cliente. Até lá, envie os arquivos pela biblioteca.',
});

/** Textos da borda de conexão do seletor (queda de rede ou resposta inesperada do servidor). */
export const CLOUD_CONNECTION_MESSAGES = Object.freeze({
  offline:
    'Sem conexão com a internet: a nuvem não respondeu. Confira a conexão e tente de novo; nada foi importado enquanto isso.',
  badResponse:
    'O servidor não respondeu direito agora (ele pode estar sendo atualizado). Aguarde alguns instantes e tente de novo.',
});
