import { join } from 'node:path';

/**
 * Porta, banco e prefixo do Redis de uma execução do e2e — usados pelo
 * `playwright.config.ts` (servidor) e pelos specs que precisam preparar um
 * estado que a tela não produz sozinha (ex.: uma mídia excluída da biblioteca
 * por outra pessoa enquanto o composer está aberto). A porta 3100 mantém os
 * nomes de sempre; outra porta (`E2E_PORT=3200`) muda banco e prefixo, para
 * execuções simultâneas não apagarem os dados uma da outra.
 */
export const E2E_PORT = Number(process.env.E2E_PORT ?? 3100);

export const E2E_RUN_NAME = E2E_PORT === 3100 ? 'recjota_e2e' : `recjota_${E2E_PORT}_e2e`;

/**
 * O banco do e2e tem duas conexões, como em produção (DEPLOY.md seção 4, achado AUD-05):
 *
 * - a do **dono** (`E2E_OWNER_DATABASE_URL`, o superusuário dos serviços locais): recria o banco,
 *   aplica as migrations e cria o papel do app (scripts/e2e-db.ts, o papel do serviço `migrate`),
 *   e é a dos helpers dos specs que gravam ou leem direto no banco (fixtures, travas, limpeza);
 * - a do **papel do app** (`E2E_APP_DATABASE_URL`): a única que o servidor e o worker do e2e
 *   recebem, só com leitura e escrita (`ensureRuntimeRole`), como o `app_recjota` do compose.
 *   Uma operação que o app faz e o papel não pode (o UPDATE em tabela só de inclusão do VER-01)
 *   falha no e2e, e não só em produção.
 *
 * O `E2E_DATABASE_URL` antigo misturava as duas (o servidor rodava como superusuário): quem ainda
 * o define recebe o erro abaixo em vez de ver o valor ignorado.
 */
if (process.env.E2E_DATABASE_URL !== undefined) {
  throw new Error(
    'E2E_DATABASE_URL não é mais usada: defina E2E_OWNER_DATABASE_URL (o dono, que recria o banco e aplica as migrations) e, se quiser outro papel para o app, E2E_APP_DATABASE_URL (tests/e2e/run-env.ts).',
  );
}

export const E2E_OWNER_DATABASE_URL =
  process.env.E2E_OWNER_DATABASE_URL ?? `postgres://postgres@127.0.0.1:54329/${E2E_RUN_NAME}`;

/**
 * Papel de login do app no e2e: os papéis são do servidor do Postgres inteiro (não do banco), e
 * execuções simultâneas em outras portas usam o mesmo, com a mesma senha (o `ensureRuntimeRole`
 * só acerta atributos e permissões, por banco). A senha é só do teste.
 */
export const E2E_APP_ROLE = 'recjota_e2e_app';
const E2E_APP_PASSWORD = 'e2e-papel-do-app';

function appDatabaseUrl(): string {
  if (process.env.E2E_APP_DATABASE_URL !== undefined) {
    return process.env.E2E_APP_DATABASE_URL;
  }
  const url = new URL(E2E_OWNER_DATABASE_URL);
  url.username = E2E_APP_ROLE;
  url.password = E2E_APP_PASSWORD;
  return url.toString();
}

export const E2E_APP_DATABASE_URL = appDatabaseUrl();

/**
 * Pasta de arquivos (logos e mídias enviadas) própria de cada porta, fora do
 * build: caminho absoluto, porque o servidor standalone roda de outra pasta (a
 * cópia fora do projeto). O scripts/e2e-db.ts a esvazia no início de cada
 * execução. Os specs que preparam uma mídia direto no banco gravam o arquivo
 * aqui.
 */
export const E2E_STORAGE_PATH = join(process.cwd(), '.tmp', `e2e-storage-${E2E_PORT}`);

/**
 * Pasta dos backups do banco (`BACKUP_PATH`) de cada porta, como a de arquivos: o
 * scripts/e2e-db.ts a esvazia no início; o spec de saúde grava ali um backup falso para listar e
 * baixar (no servidor de verdade é o volume que o serviço `backup` do compose preenche).
 */
export const E2E_BACKUP_PATH = join(process.cwd(), '.tmp', `e2e-backups-${E2E_PORT}`);

/**
 * Porta do servidor falso das APIs externas (scripts/e2e-fake-apis.mjs): a do app + 1000. O
 * servidor do Next e o worker do e2e falam com ele por `INTEGRATIONS_FAKE_BASE_URL`
 * (ARQUITETURA, seção 24).
 */
export const E2E_FAKE_APIS_PORT = Number(process.env.E2E_FAKE_APIS_PORT ?? E2E_PORT + 1000);

/**
 * `APP_KEY` do servidor e do worker do e2e (só para os testes, nunca usada fora daqui): os
 * specs que gravam um token de conta direto no banco (tests/e2e/publicacao.spec.ts) cifram com
 * ela, como o `encryptSecret` da aplicação.
 */
export const E2E_APP_KEY = 'ZTJlLW9ubHktYXBwLWtleS1yZWNqb3RhLTMyLWJ5dGU=';

/** Prefixo do Redis do e2e (o `REDIS_PREFIX` do servidor e do worker). */
export const E2E_REDIS_URL = process.env.E2E_REDIS_URL ?? 'redis://127.0.0.1:63799';

/**
 * Reserva de disco livre do .zip das galerias no servidor do e2e (`E2E_GALLERY_ZIP_DISK_RESERVE_BYTES`
 * do env.ts, recusada em produção). A de produção é 5 GiB (`GALLERY_LIMITS.zipDiskReserveBytes`):
 * com ela os specs que pedem o .zip falhavam com "O servidor está sem espaço…" em qualquer máquina
 * com menos de ~5 GiB livres. Os .zip do e2e têm poucos KB; 64 MiB ainda exercita a conta
 * (estimativa × 1,1 + reserva) de verdade, sem depender do disco da máquina.
 */
export const E2E_GALLERY_ZIP_DISK_RESERVE_BYTES = 64 * 1024 ** 2;

/**
 * Espaço livre mínimo no disco do STORAGE_PATH para o e2e começar (tests/e2e/global-setup.ts): a
 * reserva do .zip acima mais folga para o que a suíte grava (mídias enviadas, provas, .zip, PDFs e
 * backups, poucos MB por execução). Abaixo disto os specs falhariam no meio com erro de disco.
 */
export const E2E_MIN_FREE_BYTES = E2E_GALLERY_ZIP_DISK_RESERVE_BYTES + 256 * 1024 ** 2;
