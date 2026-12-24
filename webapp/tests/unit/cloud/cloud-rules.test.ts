import { describe, expect, it } from 'vitest';
import { CloudApiError, cloudActionableMessage } from '@/server/integrations/cloud/errors';
import { CloudProvider } from '@/shared/enums';
import {
  CLOUD_MESSAGES,
  cloudConnectionLabel,
  cloudFileMayHaveChanged,
  cloudImportProblem,
  cloudNeedsReconnection,
  googleAppId,
  isCloudMediaMime,
  isCloudTokenExpiring,
  missingEssentialScope,
  scopesFromText,
} from '@/shared/rules/cloud';
import { cloudBrowseSchema, cloudImportSchema } from '@/shared/schemas/cloud';

// CloudApiException.php, CloudConnection.php, ImportCloudFile.php e CloudOAuthController.php
// (MIDIA-011, MIDIA-016, MIDIA-073, MIDIA-080, MIDIA-083, MIDIA-143 a MIDIA-169, MIDIA-238 a
// MIDIA-240, MIDIA-357) como regras puras.

const G = CloudProvider.GoogleDrive;
const O = CloudProvider.OneDrive;

describe('mensagens acionáveis e classificação (MIDIA-151 a MIDIA-157, MIDIA-239, MIDIA-240)', () => {
  it('a ordem do Laravel: rede, autorização perdida, arquivo sumido, 403, 429, 5xx, resto', () => {
    const base = { network: false, authorizationLost: false, fileGone: false, httpStatus: null };
    expect(cloudActionableMessage(G, { ...base, network: true, authorizationLost: true })).toBe(
      'Não foi possível falar com o Google Drive agora. Verifique a conexão e tente de novo em alguns minutos.',
    );
    expect(cloudActionableMessage(O, { ...base, authorizationLost: true, fileGone: true })).toBe(
      'O OneDrive não reconhece mais o acesso desta conexão. Clique em "Reconectar" e autorize novamente.',
    );
    expect(cloudActionableMessage(G, { ...base, fileGone: true, httpStatus: 403 })).toBe(
      'O arquivo não existe mais no Google Drive ou o acesso a ele foi removido. Escolha o arquivo de novo.',
    );
    expect(cloudActionableMessage(G, { ...base, httpStatus: 403 })).toBe(
      'O Google Drive negou o acesso a este arquivo. Reconecte a conta aceitando todas as permissões ou escolha o arquivo pelo seletor.',
    );
    expect(cloudActionableMessage(O, { ...base, httpStatus: 429 })).toBe(
      'O OneDrive limitou temporariamente as chamadas. Aguarde alguns minutos e tente de novo.',
    );
    expect(cloudActionableMessage(O, { ...base, httpStatus: 503 })).toBe(
      'O OneDrive está instável no momento. Tente de novo em alguns minutos.',
    );
    expect(cloudActionableMessage(G, { ...base, httpStatus: 400 })).toBe(
      'O Google Drive devolveu um erro inesperado. Tente de novo; se persistir, reconecte a conta.',
    );
  });

  it('lê os três formatos de erro e classifica pelo HTTP e pelo código; errors[].reason só para o limite de uso da Google em 403, que é transitório (MIDIA-238, MIDIA-357)', () => {
    const google = CloudApiError.fromResponse(G, 404, {
      error: {
        code: 404,
        message: 'File not found: x.',
        status: 'NOT_FOUND',
        errors: [{ reason: 'notFound' }],
      },
    });
    expect(google.apiCode).toBe('NOT_FOUND');
    expect(google.message).toBe('Google Drive: File not found: x.');
    expect(google.isFileGone() && google.isPermanent()).toBe(true);

    const oauth = CloudApiError.fromResponse(O, 400, {
      error: 'invalid_grant',
      error_description: 'AADSTS70000: grant expirado',
    });
    expect([oauth.apiCode, oauth.message]).toEqual([
      'invalid_grant',
      'OneDrive: AADSTS70000: grant expirado',
    ]);
    expect(oauth.isAuthorizationLost() && oauth.isPermanent()).toBe(true);

    const graph = CloudApiError.fromResponse(O, 404, {
      error: { code: 'itemNotFound', message: 'The resource could not be found.' },
    });
    expect(graph.apiCode).toBe('itemNotFound');

    // Limite de uso da Google em HTTP 403 (divergência de MIDIA-357): no Laravel era permanente,
    // com "negou o acesso… Reconecte a conta"; aqui é transitório, com a mensagem do 429.
    for (const reason of ['userRateLimitExceeded', 'rateLimitExceeded', 'dailyLimitExceeded']) {
      const quota = CloudApiError.fromResponse(G, 403, {
        error: {
          code: 403,
          message: 'Rate Limit Exceeded',
          status: 'PERMISSION_DENIED',
          errors: [{ domain: 'usageLimits', reason, message: 'Rate Limit Exceeded' }],
        },
      });
      expect(quota.rateLimited).toBe(true);
      expect(quota.isPermanent()).toBe(false);
      expect(quota.isAuthorizationLost()).toBe(false);
      expect(quota.actionableMessage()).toBe(
        'O Google Drive limitou temporariamente as chamadas. Aguarde alguns minutos e tente de novo.',
      );
    }
    // 403 sem motivo de limite (permissão de verdade) continua permanente e manda reconectar.
    const denied = CloudApiError.fromResponse(G, 403, {
      error: {
        code: 403,
        message: 'Insufficient Permission',
        status: 'PERMISSION_DENIED',
        errors: [{ domain: 'global', reason: 'insufficientPermissions' }],
      },
    });
    expect(denied.rateLimited).toBe(false);
    expect(denied.isPermanent()).toBe(true);
    expect(denied.actionableMessage()).toContain('negou o acesso');
    // O motivo só vale no 403 e no formato da Google (`error.errors[]`): lixo no lugar é ignorado.
    expect(
      CloudApiError.fromResponse(G, 400, {
        error: { code: 400, errors: [{ reason: 'rateLimitExceeded' }] },
      }).rateLimited,
    ).toBe(false);
    expect(
      CloudApiError.fromResponse(G, 403, {
        error: { code: 403, errors: 'rateLimitExceeded' },
      }).isPermanent(),
    ).toBe(true);

    expect(CloudApiError.fromResponse(G, 401, null).isAuthorizationLost()).toBe(true);
    // 401/403 da URL pré-assinada (sem o nosso token): transitório e sem "Reconectar" (M20).
    const presigned = new CloudApiError('OneDrive: tempauth expirado', O, {
      httpStatus: 401,
      apiCode: 'InvalidAuthenticationToken',
      presignedRejected: true,
    });
    expect(presigned.isAuthorizationLost()).toBe(false);
    expect(presigned.isPermanent()).toBe(false);
    expect(presigned.actionableMessage()).toBe(
      'O OneDrive recusou o link temporário de download do arquivo. Tente de novo em alguns minutos; a conexão continua valendo.',
    );
    expect(CloudApiError.fromResponse(G, 502, 'html').message).toBe(
      'Google Drive: HTTP 502 sem corpo de erro reconhecível',
    );
    expect(CloudApiError.fromResponse(G, 502, null).isPermanent()).toBe(false);
    expect(CloudApiError.fromResponse(G, 429, null).isPermanent()).toBe(false);
    expect(CloudApiError.fromResponse(G, 400, { error: 'invalid_request' }).isPermanent()).toBe(
      false,
    );
    expect(CloudApiError.network(G, 'FalhaDeConexao', 'x').isPermanent()).toBe(false);
  });

  it('segredos saem mascarados da mensagem técnica (MIDIA-158, MIDIA-241)', () => {
    const secret = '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mLog';
    const error = CloudApiError.fromResponse(
      G,
      400,
      { error: 'x', error_description: `falhou com ${secret}` },
      [secret],
    );
    expect(error.message).not.toContain(secret);
    expect(error.message).toContain('GOCS…mLog');
    expect(CloudApiError.malformed(O, `campo "id" ausente ${secret}`, [secret]).message).toBe(
      'Resposta inesperada do OneDrive: campo "id" ausente GOCS…mLog',
    );
  });
});

describe('conexão e token (MIDIA-011, MIDIA-069, MIDIA-073, MIDIA-080, MIDIA-356)', () => {
  it('label, reconexão e vencimento', () => {
    expect(cloudConnectionLabel({ provider: G, accountEmail: 'a@b.com', accountName: 'A' })).toBe(
      'a@b.com',
    );
    expect(cloudConnectionLabel({ provider: G, accountEmail: null, accountName: 'Ana' })).toBe(
      'Ana',
    );
    expect(cloudConnectionLabel({ provider: O, accountEmail: null, accountName: null })).toBe(
      'OneDrive',
    );
    expect(cloudNeedsReconnection('connected')).toBe(false);
    for (const status of ['expired', 'revoked', 'error', null]) {
      expect(cloudNeedsReconnection(status)).toBe(true);
    }
    const now = new Date('2026-12-11T12:00:00Z');
    expect(isCloudTokenExpiring(null, now)).toBe(true);
    expect(isCloudTokenExpiring(new Date('2026-12-11T12:05:00Z'), now)).toBe(true);
    expect(isCloudTokenExpiring(new Date('2026-12-11T12:05:01Z'), now)).toBe(false);
  });

  it('número do projeto do Picker, escopos do token e escopo essencial', () => {
    expect(googleAppId('123456789012-abcdefghijklmnop.apps.googleusercontent.com')).toBe(
      '123456789012',
    );
    expect(googleAppId('semhifen')).toBe('semhifen');
    expect(scopesFromText(' a  b ')).toEqual(['a', 'b']);
    expect(scopesFromText('')).toEqual([]);
    expect(scopesFromText(undefined)).toEqual([]);
    // Texto do provedor limpo: sem NUL nem controles de direção, sem itens vazios.
    expect(scopesFromText('Files.Read\u200f x\u0000y \u0000 \u2066openid\u2069\t')).toEqual([
      'Files.Read',
      'xy',
      'openid',
    ]);
    expect(missingEssentialScope(G, ['https://www.googleapis.com/auth/userinfo.email'])).toBe(true);
    expect(missingEssentialScope(G, ['https://www.googleapis.com/auth/drive.file'])).toBe(false);
    expect(missingEssentialScope(O, ['User.Read'])).toBe(true);
    expect(missingEssentialScope(O, [])).toBe(false);
  });
});

describe('importação (MIDIA-083, MIDIA-143 a MIDIA-150, MIDIA-016)', () => {
  const file = {
    id: 'x',
    name: 'banner.jpg',
    mimeType: 'image/jpeg',
    sizeBytes: 48_213,
    isFolder: false,
  };

  it('recusa pasta, o que não é mídia e o que passa de 100 MB antes de baixar; tamanho desconhecido segue', () => {
    expect(cloudImportProblem(file, G)).toBeNull();
    expect(cloudImportProblem({ ...file, sizeBytes: null }, G)).toBeNull();
    expect(cloudImportProblem({ ...file, name: 'Fotos', isFolder: true, mimeType: null }, G)).toBe(
      '"Fotos" é uma pasta. Abra-a e escolha um arquivo de imagem ou vídeo.',
    );
    expect(
      cloudImportProblem({ ...file, name: 'contrato.pdf', mimeType: 'application/pdf' }, G),
    ).toBe(
      '"contrato.pdf" não é imagem nem vídeo (application/pdf). Só JPEG, PNG, WebP, GIF, MP4 e MOV entram na biblioteca.',
    );
    expect(cloudImportProblem({ ...file, mimeType: null }, O)).toContain('(tipo desconhecido)');
    expect(
      cloudImportProblem(
        { ...file, name: 'filme.mp4', mimeType: 'video/mp4', sizeBytes: 300 * 1_048_576 },
        O,
      ),
    ).toBe(
      '"filme.mp4" tem 300,0 MB; o limite para publicar no Instagram é 100 MB. Reduza o arquivo no OneDrive e tente de novo.',
    );
    expect(isCloudMediaMime('image/heic')).toBe(true);
    expect(isCloudMediaMime('application/pdf')).toBe(false);
  });

  it('textos do Laravel nos retornos', () => {
    expect(CLOUD_MESSAGES.connectionBroken(O)).toBe(
      'A conexão com o OneDrive precisa ser refeita antes de importar arquivos. Clique em "Reconectar" na página do cliente.',
    );
    expect(CLOUD_MESSAGES.wrongRealType('a.jpg', null)).toBe(
      'O arquivo "a.jpg" não é um tipo aceito (desconhecido). Escolha JPEG, PNG, WebP, GIF, MP4 ou MOV.',
    );
    expect(CLOUD_MESSAGES.imported('vitrine.jpg')).toBe('"vitrine.jpg" entrou na biblioteca.');
    expect(CLOUD_MESSAGES.noConnection).toBe('Escolha uma conexão antes de importar.');
    expect(CLOUD_MESSAGES.unexpected).toBe(
      'Não foi possível importar o arquivo agora. Tente de novo; se persistir, fale com o suporte.',
    );
  });

  it('download acima do teto diz "mais de 100 MB" (não o parcial) e a versão nova diz o que fazer (MIDIA-257, MIDIA-400)', () => {
    expect(CLOUD_MESSAGES.tooLargeDownloaded('x.jpg', G)).toBe(
      '"x.jpg" tem mais de 100 MB; o limite para publicar no Instagram é 100 MB. Reduza o arquivo no Google Drive e tente de novo.',
    );
    expect(CLOUD_MESSAGES.importedNewVersion('vitrine.jpg', O)).toBe(
      '"vitrine.jpg" mudou no OneDrive desde a última importação e entrou na biblioteca como uma mídia nova. Troque a mídia nos posts que usam a versão anterior e peça a aprovação outra vez.',
    );
  });

  it('arquivo já vinculado pode ter mudado no provedor: tamanho diferente ou alteração depois do import; sem dados, não (MIDIA-085, MIDIA-400)', () => {
    const imported = { sizeBytes: 48213, createdAt: new Date('2026-10-01T12:00:00Z') };
    const at = (iso: string) => new Date(iso);
    expect(
      cloudFileMayHaveChanged(
        { sizeBytes: 48213, modifiedAt: at('2026-09-20T14:02:11Z') },
        imported,
      ),
    ).toBe(false);
    expect(cloudFileMayHaveChanged({ sizeBytes: null, modifiedAt: null }, imported)).toBe(false);
    expect(
      cloudFileMayHaveChanged(
        { sizeBytes: 48213, modifiedAt: at('2026-10-01T12:00:00Z') },
        imported,
      ),
    ).toBe(false);
    expect(
      cloudFileMayHaveChanged(
        { sizeBytes: 48213, modifiedAt: at('2026-10-01T12:00:01Z') },
        imported,
      ),
    ).toBe(true);
    expect(cloudFileMayHaveChanged({ sizeBytes: 50000, modifiedAt: null }, imported)).toBe(true);
    expect(
      cloudFileMayHaveChanged(
        { sizeBytes: 50000, modifiedAt: null },
        { sizeBytes: null, createdAt: imported.createdAt },
      ),
    ).toBe(false);
  });

  it('OAuth, desconexão e Picker com os textos do Laravel (MIDIA-159 a MIDIA-169)', () => {
    expect(CLOUD_MESSAGES.notConfigured(G)).toContain('GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET');
    expect(CLOUD_MESSAGES.notConfigured(O)).toContain('MS_CLIENT_ID e MS_CLIENT_SECRET');
    expect(CLOUD_MESSAGES.invalidState(O)).toBe(
      'A autorização do OneDrive não corresponde a um pedido iniciado aqui ou expirou. Volte à página do cliente e clique em "Conectar" novamente.',
    );
    expect(CLOUD_MESSAGES.cancelled(G, 'access_denied')).toBe(
      'A autorização não foi concluída no Google Drive (access_denied). Clique em "Conectar" e aceite todas as permissões.',
    );
    const long = `${'x'.repeat(170)}`;
    expect(CLOUD_MESSAGES.cancelled(G, long)).toContain(`(${'x'.repeat(160)}...)`);
    expect(CLOUD_MESSAGES.noCode(G)).toBe(
      'O Google Drive não devolveu o código de autorização. Tente conectar novamente.',
    );
    expect(CLOUD_MESSAGES.connected(O, 'Padaria', 'joao@x.com')).toBe(
      'OneDrive conectado ao cliente Padaria (joao@x.com). Agora os arquivos dessa conta podem entrar na biblioteca.',
    );
    expect(CLOUD_MESSAGES.disconnected(G, 2)).toBe(
      'Google Drive desconectado. 2 arquivo(s) importado(s) continuam na biblioteca, mas só publicam depois de reconectar. Posts agendados com esses arquivos que vencerem antes disso falham; depois de reconectar, use "Publicar de novo" em cada um.',
    );
    expect(CLOUD_MESSAGES.disconnected(G, 0)).toBe('Google Drive desconectado.');
    expect(CLOUD_MESSAGES.disconnectedLastError).toBe(
      'Conexão desfeita pela equipe. Clique em "Reconectar" para voltar a usar arquivos desta conta.',
    );
    expect(CLOUD_MESSAGES.noRefreshToken(O)).toBe(
      'A conexão com o OneDrive não tem token de renovação. Clique em "Reconectar" e autorize novamente.',
    );
    expect(CLOUD_MESSAGES.pickerReconnect).toBe(
      'A conexão precisa ser refeita. Clique em "Reconectar" na página do cliente.',
    );
    expect(CLOUD_MESSAGES.disconnectConfirm(O, 'one@x.com')).toBe(
      'Desconectar OneDrive (one@x.com)? Os arquivos importados continuam na biblioteca, mas só publicam depois de reconectar. Posts agendados com esses arquivos que vencerem antes disso falham; depois de reconectar, use "Publicar de novo" em cada um.',
    );
    // Publicação automática desligada (Fase 1, ARQUITETURA §34): sem prometer publicação.
    expect(CLOUD_MESSAGES.disconnectConfirm(O, 'one@x.com', false)).toBe(
      'Desconectar OneDrive (one@x.com)? Os arquivos já importados continuam na biblioteca; para importar novos desta conta, conecte de novo.',
    );
    expect(CLOUD_MESSAGES.disconnected(G, 2, false)).toBe(
      'Google Drive desconectado. 2 arquivo(s) importado(s) continuam na biblioteca; para importar novos, conecte de novo.',
    );
    expect(CLOUD_MESSAGES.disconnected(G, 0, false)).toBe('Google Drive desconectado.');
  });
});

describe('Google Picker no navegador e pasta temporária (MIDIA-168, MIDIA-351, MIDIA-352)', () => {
  it('textos do Laravel no Picker, mais os próprios de 401, 403, corpo que não é JSON e falta de rede, e o da pasta temporária', () => {
    // MIDIA-168 / TELAS-081: os três do resources/js/app.js.
    expect(CLOUD_MESSAGES.pickerNoAccess).toBe(
      'Não foi possível obter acesso ao Google Drive. Reconecte a conta.',
    );
    expect(CLOUD_MESSAGES.pickerScriptFailed).toBe(
      'Não foi possível carregar o seletor do Google. Verifique a conexão e tente de novo.',
    );
    expect(CLOUD_MESSAGES.pickerLoadFailed).toBe(
      'O seletor do Google não carregou. Tente de novo em instantes.',
    );
    // MIDIA-351: quem não tem permissão ou só precisa entrar de novo não lê "Reconecte a conta".
    expect(CLOUD_MESSAGES.pickerSession).toBe(
      'Sua sessão terminou. Entre de novo e abra o Google Drive outra vez.',
    );
    expect(CLOUD_MESSAGES.pickerForbidden).toBe(
      'A sua conta não tem permissão para usar o Google Drive deste cliente. Peça a um gestor da agência para revisar o seu acesso.',
    );
    expect(CLOUD_MESSAGES.pickerBadResponse).toBe(
      'O servidor não respondeu direito agora (ele pode estar sendo atualizado). Aguarde alguns instantes e tente de novo.',
    );
    expect(CLOUD_MESSAGES.pickerOffline).toBe(
      'Sem conexão com a internet: o seletor do Google não abriu. Confira a conexão e tente de novo.',
    );
    for (const text of [
      CLOUD_MESSAGES.pickerSession,
      CLOUD_MESSAGES.pickerForbidden,
      CLOUD_MESSAGES.pickerBadResponse,
      CLOUD_MESSAGES.pickerOffline,
    ]) {
      expect(text).not.toContain('Reconecte');
    }
    // MIDIA-352: a pasta temporária tem mensagem própria, sem citar MEDIA_BRIDGE_PATH.
    expect(CLOUD_MESSAGES.tempWriteFailed).toBe(
      'Não foi possível gravar o arquivo baixado em STORAGE_PATH/tmp. Verifique se a pasta existe e aceita gravação, e tente de novo.',
    );
    expect(CLOUD_MESSAGES.tempWriteFailed).not.toContain('MEDIA_BRIDGE');
    // MIDIA-203: os vazios do seletor.
    expect(CLOUD_MESSAGES.emptyOneDrive).toBe('Esta pasta está vazia.');
    expect(CLOUD_MESSAGES.emptyGoogle).toBe(
      'Nenhum arquivo escolhido ainda. Clique em "Abrir o Google Drive" para selecionar imagens ou vídeos.',
    );
  });
});

describe('entrada das ações da nuvem', () => {
  it('ids do provedor: texto imprimível de até 200 caracteres, sem NUL nem controles', () => {
    const ulid = '01J0000000000000000000000A';
    expect(cloudBrowseSchema.safeParse({ connectionUlid: ulid, folderId: null }).success).toBe(
      true,
    );
    expect(
      cloudBrowseSchema.safeParse({ connectionUlid: ulid, folderId: 'a\u0000b' }).success,
    ).toBe(false);
    expect(
      cloudBrowseSchema.safeParse({ connectionUlid: ulid, folderId: 'x'.repeat(201) }).success,
    ).toBe(false);
    expect(cloudBrowseSchema.safeParse({ connectionUlid: 'abc', folderId: null }).success).toBe(
      false,
    );
    expect(
      cloudImportSchema.safeParse({ connectionUlid: ulid, folderUlid: null, fileIds: [] }).success,
    ).toBe(false);
    expect(
      cloudImportSchema.safeParse({
        connectionUlid: ulid,
        folderUlid: null,
        fileIds: Array(21).fill('a'),
      }).success,
    ).toBe(false);
  });

  it('id recusado (vazio, acima de 200 ou com controle) dá a mensagem em pt-BR com o que fazer (M21)', () => {
    const ulid = '01J0000000000000000000000A';
    for (const id of ['', 'x'.repeat(201), 'a\u0000b', 5]) {
      const parsed = cloudImportSchema.safeParse({
        connectionUlid: ulid,
        folderUlid: null,
        fileIds: [id],
      });
      // O vazio também falha na regex: as duas recusas dizem a mesma frase.
      expect([...new Set(parsed.error?.issues.map((issue) => issue.message))]).toEqual([
        CLOUD_MESSAGES.fileIdInvalid,
      ]);
    }
  });
});
