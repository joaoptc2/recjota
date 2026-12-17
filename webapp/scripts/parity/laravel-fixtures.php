<?php

/**
 * Popula um banco MariaDB/MySQL já migrado pelo Laravel (../) com um pouco de tudo, usando os
 * models, os casts e o Encrypter de verdade, e grava as fixtures do importador do webapp:
 *
 *   tests/fixtures/laravel/manifest.json  chaves de teste, textos em claro (senhas, tokens dos
 *                                         links e das contas de teste) e os caminhos de arquivo
 *   tests/fixtures/laravel/crypto.json    payloads do cast `encrypted` (chave atual e anterior)
 *
 * O DDL e os dados vão para schema.sql e data.sql pelo `laravel-fixtures.sh`, que chama este
 * script. Não rode direto: use
 *
 *   bash scripts/parity/laravel-fixtures.sh
 *
 * Tudo aqui é de teste: chaves fixas, tokens inventados (`IGAA-fixture-...`), e-mails `.test`.
 */

declare(strict_types=1);

$root = dirname(__DIR__, 3);
$out = $argv[1] ?? null;
if ($out === null || ! is_dir($out)) {
    fwrite(STDERR, "Uso: php scripts/parity/laravel-fixtures.php <pasta de saída>\n");
    exit(1);
}

require $root.'/vendor/autoload.php';
$app = require $root.'/bootstrap/app.php';
$app->make(Kernel::class)->bootstrap();

use App\Models\Approval;
use App\Models\ApprovalLink;
use App\Models\Brief;
use App\Models\CalendarEvent;
use App\Models\Campaign;
use App\Models\Client;
use App\Models\ClientSetting;
use App\Models\CloudConnection;
use App\Models\Comment;
use App\Models\HashtagSet;
use App\Models\Invitation;
use App\Models\MediaAsset;
use App\Models\MediaFolder;
use App\Models\MetricAccountDaily;
use App\Models\MetricPost;
use App\Models\Post;
use App\Models\PostMedia;
use App\Models\PostVersion;
use App\Models\PublishingQuota;
use App\Models\PublishLog;
use App\Models\Report;
use App\Models\Setting;
use App\Models\SocialAccount;
use App\Models\SystemHeartbeat;
use App\Models\Task;
use App\Models\User;
use Database\Seeders\RolesAndPermissionsSeeder;
use Illuminate\Contracts\Console\Kernel;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Encryption\Encrypter;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;

Model::unguard();
Carbon::setTestNow(Carbon::parse('2026-11-10 12:00:00', 'UTC'));

/** ULID fixo e legível: 01K + zeros + etiqueta de 2 letras + número de 3 dígitos. */
function fx(string $tag, int $n): string
{
    return '01K'.str_repeat('0', 18).$tag.sprintf('%03d', $n);
}

$at = static fn (string $value): Carbon => Carbon::parse($value, 'UTC');

(new RolesAndPermissionsSeeder)->run();

// ---------------------------------------------------------------- usuários

$passwords = [
    'ana@agencia.test' => 'senha-antiga-do-laravel',
    'bruno@agencia.test' => 'outra-senha-antiga-123',
];

$owner = User::query()->forceCreate([
    'ulid' => fx('AA', 1), 'name' => 'Ana Dona', 'email' => 'ana@agencia.test',
    'password' => $passwords['ana@agencia.test'], 'type' => 'agency', 'email_verified_at' => now(),
    'timezone' => 'America/Sao_Paulo', 'locale' => 'pt_BR', 'is_active' => true,
    'last_login_at' => $at('2026-11-09 18:30:00'),
    'notification_preferences' => ['email' => true, 'resumo' => 'diário'],
]);
$owner->assignRole('owner');

// Dois papéis no spatie: o webapp tem um só (o primeiro, como primaryRole()).
$admin = User::query()->forceCreate([
    'ulid' => fx('AA', 2), 'name' => 'Bruno Admin', 'email' => 'bruno@agencia.test',
    'password' => $passwords['bruno@agencia.test'], 'type' => 'agency', 'is_active' => true,
]);
$admin->assignRole(['admin', 'gestor']);

$gestor = User::query()->forceCreate([
    'ulid' => fx('AA', 3), 'name' => 'Carla Gestora', 'email' => 'carla@agencia.test',
    'password' => 'senha-da-carla-1234', 'type' => 'agency', 'is_active' => true,
]);
$gestor->assignRole('gestor');

// Criador com 2FA (cast encrypted e encrypted:array): o webapp descarta esses segredos.
$criador = User::query()->forceCreate([
    'ulid' => fx('AA', 4), 'name' => 'Davi Criador', 'email' => 'davi@agencia.test',
    'password' => 'senha-do-davi-1234', 'type' => 'agency', 'is_active' => false,
    'two_factor_secret' => 'JBSWY3DPEHPK3PXP',
    'two_factor_recovery_codes' => ['codigo-um', 'codigo-dois'],
    'two_factor_confirmed_at' => $at('2026-10-01 10:00:00'),
    'remember_token' => Str::random(60),
]);
$criador->assignRole('criador');

$aprovadora = User::query()->forceCreate([
    'ulid' => fx('AA', 5), 'name' => 'Bia Aprovadora 🌸', 'email' => 'bia@cliente-a.test',
    'password' => 'senha-da-bia-1234', 'type' => 'client', 'is_active' => true,
    'timezone' => 'America/Manaus',
]);
$aprovadora->assignRole('client_admin');

$visualizador = User::query()->forceCreate([
    'ulid' => fx('AA', 6), 'name' => 'Edu Visualizador', 'email' => 'edu@cliente-b.test',
    'password' => 'senha-do-edu-1234', 'type' => 'client', 'is_active' => true,
]);
$visualizador->assignRole('client_viewer');

// Pessoa do portal removida por uma exclusão LGPD no Laravel: soft delete e sem vínculo.
$apagada = User::query()->forceCreate([
    'ulid' => fx('AA', 7), 'name' => 'Fabi Removida', 'email' => 'fabi@cliente-excluido.test',
    'password' => 'senha-da-fabi-1234', 'type' => 'client', 'is_active' => true,
]);
$apagada->assignRole('client_admin');
$apagada->delete();

// Pessoa da agência em soft delete (o webapp mantém a linha com deleted_at).
$exAgencia = User::query()->forceCreate([
    'ulid' => fx('AA', 8), 'name' => 'Gil Ex-equipe', 'email' => 'gil@agencia.test',
    'password' => 'senha-do-gil-1234', 'type' => 'agency', 'is_active' => true,
]);
$exAgencia->assignRole('criador');
$exAgencia->delete();

// Sem papel nenhum no spatie (o webapp grava role nulo).
$semPapel = User::query()->forceCreate([
    'ulid' => fx('AA', 9), 'name' => 'Hugo Sem Papel', 'email' => 'hugo@agencia.test',
    'password' => 'senha-do-hugo-1234', 'type' => 'agency', 'is_active' => true,
]);

// ---------------------------------------------------------------- clientes

$clienteA = Client::query()->forceCreate([
    'ulid' => fx('CA', 1), 'name' => 'Padaria Pão & Café ☕', 'legal_name' => 'Padaria Pão e Café Ltda.',
    'document' => '12.345.678/0001-90', 'brand_colors' => ['primary' => '#FF5500'],
    'timezone' => 'America/Sao_Paulo', 'contract_start' => '2026-01-15', 'status' => 'active',
    'notes' => "Cliente desde janeiro.\nPrefere aprovar pelo celular.", 'created_by' => $owner->id,
]);
$clienteA->forceFill(['logo_path' => sprintf('clients/%d/logo.webp', $clienteA->id)])->save();

$clienteB = Client::query()->forceCreate([
    'ulid' => fx('CA', 2), 'name' => 'Loja Arquivada', 'timezone' => 'America/Manaus',
    'status' => 'paused', 'created_by' => $owner->id,
]);
$clienteB->delete();

$clienteC = Client::query()->forceCreate([
    'ulid' => fx('CA', 3), 'name' => 'Studio Bonsai', 'timezone' => 'America/Sao_Paulo',
    'status' => 'active', 'brand_colors' => ['primary' => null],
]);

$clienteA->users()->attach($gestor->id, ['role' => 'gestor', 'is_primary_contact' => false]);
$clienteA->users()->attach($criador->id, ['role' => 'criador', 'is_primary_contact' => false]);
$clienteA->users()->attach($aprovadora->id, ['role' => 'client_admin', 'is_primary_contact' => true]);
$clienteB->users()->attach($visualizador->id, ['role' => 'client_viewer', 'is_primary_contact' => false]);
$clienteC->users()->attach($gestor->id, ['role' => 'gestor', 'is_primary_contact' => false]);

ClientSetting::query()->forceCreate([
    'client_id' => $clienteA->id, 'approval_required' => true, 'internal_review_required' => true,
    'approval_deadline_hours' => 24, 'auto_publish_on_approval' => true, 'min_approvals' => 1,
    'notify_channels' => ['email', 'whatsapp'], 'brand_guidelines' => 'Tom leve, sem gírias.',
]);

// ---------------------------------------------------------------- integrações

$tokens = [
    'social_a' => 'IGAA-fixture-token-cliente-a-'.str_repeat('x', 24),
    'social_c' => 'IGAA-fixture-token-cliente-c-'.str_repeat('y', 24),
    'cloud_access' => 'ya29.fixture-google-access-'.str_repeat('g', 20),
    'cloud_refresh' => '1//fixture-google-refresh-'.str_repeat('r', 20),
    'onedrive_access' => 'EwB-fixture-onedrive-'.str_repeat('o', 20),
];

$contaA = SocialAccount::query()->forceCreate([
    'ulid' => fx('SA', 1), 'client_id' => $clienteA->id, 'platform' => 'instagram',
    'external_id' => '17841400000000001', 'username' => 'padaria.paoecafe', 'display_name' => 'Padaria Pão & Café',
    'account_type' => 'business', 'access_token' => $tokens['social_a'],
    'token_expires_at' => $at('2026-12-30 00:00:00'), 'token_refreshed_at' => $at('2026-10-31 03:00:00'),
    'scopes' => ['instagram_business_basic', 'instagram_business_content_publish', 'instagram_business_manage_comments'],
    'connection_status' => 'connected', 'last_synced_at' => $at('2026-11-10 04:10:00'),
    'consent_given_at' => $at('2026-01-20 14:00:00'), 'consent_given_by' => $owner->id,
]);
$contaC = SocialAccount::query()->forceCreate([
    'ulid' => fx('SA', 2), 'client_id' => $clienteC->id, 'platform' => 'instagram',
    'external_id' => '17841400000000002', 'username' => 'studio.bonsai', 'account_type' => 'creator',
    'access_token' => $tokens['social_c'], 'connection_status' => 'expired',
    'last_error' => 'O Instagram recusou o token da conta @studio.bonsai. Reconecte a conta.',
]);
PublishingQuota::query()->forceCreate([
    'social_account_id' => $contaA->id, 'window_start' => $at('2026-11-09 12:00:00'),
    'used_count' => 3, 'quota_total' => 50, 'checked_at' => $at('2026-11-10 11:00:00'),
]);

$nuvemA = CloudConnection::query()->forceCreate([
    'ulid' => fx('NC', 1), 'client_id' => $clienteA->id, 'user_id' => $gestor->id, 'provider' => 'google_drive',
    'account_id' => 'google-123', 'account_email' => 'midia@padaria.test', 'account_name' => 'Mídia Padaria',
    'access_token' => $tokens['cloud_access'], 'refresh_token' => $tokens['cloud_refresh'],
    'token_expires_at' => $at('2026-11-10 13:00:00'), 'root_folder_id' => 'root',
    'scopes' => ['https://www.googleapis.com/auth/drive.file'], 'status' => 'connected',
    'consent_given_at' => $at('2026-02-01 09:00:00'), 'consent_given_by' => $gestor->id,
]);
$nuvemAgencia = CloudConnection::query()->forceCreate([
    'ulid' => fx('NC', 2), 'client_id' => null, 'user_id' => $owner->id, 'provider' => 'onedrive',
    'account_email' => 'agencia@onedrive.test', 'access_token' => $tokens['onedrive_access'], 'status' => 'expired',
    'last_error' => 'O acesso ao OneDrive foi perdido. Reconecte.',
]);
// O consentimento auditado no Laravel leva o token mascarado na chave `token` (no webapp, `token_mascarado`).
activity('CloudConnection')->performedOn($nuvemA)->causedBy($gestor)->event('consent')
    ->withProperties(['provedor' => 'google_drive', 'conta' => 'midia@padaria.test', 'token' => 'ya29…gggg'])
    ->log('Conexão com a nuvem autorizada');

// ---------------------------------------------------------------- mídia

$pastaFilha = MediaFolder::query()->forceCreate([
    'ulid' => fx('FD', 1), 'client_id' => $clienteA->id, 'parent_id' => null, 'name' => 'Natal', 'path' => 'Campanhas/Natal',
]);
$pastaRaiz = MediaFolder::query()->forceCreate([
    'ulid' => fx('FD', 2), 'client_id' => $clienteA->id, 'parent_id' => null, 'name' => 'Campanhas', 'path' => 'Campanhas',
]);
// A filha foi criada antes da mãe (referência "para a frente" no id).
$pastaFilha->forceFill(['parent_id' => $pastaRaiz->id])->save();

$files = [];
$foto = MediaAsset::query()->forceCreate([
    'ulid' => fx('MA', 1), 'client_id' => $clienteA->id, 'uploaded_by' => $criador->id, 'folder_id' => $pastaFilha->id,
    'source' => 'upload', 'filename' => 'pão-de-queijo.jpg', 'mime_type' => 'image/jpeg', 'size_bytes' => 2048,
    'width' => 1080, 'height' => 1350, 'checksum' => str_repeat('a', 64),
    'local_path' => sprintf('clients/%d/midia/%s-pao-de-queijo.jpg', $clienteA->id, fx('UP', 1)),
    'tags' => ['natal', 'pão'],
]);
$foto->forceFill([
    'local_thumb_path' => sprintf('clients/%d/derivados/%s-thumb.webp', $clienteA->id, $foto->ulid),
    'local_preview_path' => sprintf('clients/%d/derivados/%s-preview.webp', $clienteA->id, $foto->ulid),
])->save();
$files['foto'] = ['original' => $foto->local_path, 'thumb' => $foto->local_thumb_path, 'preview' => $foto->local_preview_path];

$video = MediaAsset::query()->forceCreate([
    'ulid' => fx('MA', 2), 'client_id' => $clienteA->id, 'uploaded_by' => $criador->id,
    'source' => 'upload', 'filename' => 'bastidores.mp4', 'mime_type' => 'video/mp4', 'size_bytes' => 4096,
    'width' => 1080, 'height' => 1920, 'duration_ms' => 12000, 'checksum' => str_repeat('b', 64),
    'local_path' => sprintf('clients/%d/midia/%s-bastidores.mp4', $clienteA->id, fx('UP', 2)),
]);
$files['video'] = ['original' => $video->local_path];

$semArquivo = MediaAsset::query()->forceCreate([
    'ulid' => fx('MA', 3), 'client_id' => $clienteA->id, 'source' => 'upload', 'filename' => 'sumiu.png',
    'mime_type' => 'image/png', 'size_bytes' => 100, 'width' => 10, 'height' => 10,
    'local_path' => sprintf('clients/%d/midia/%s-sumiu.png', $clienteA->id, fx('UP', 3)),
]);
$files['sem_arquivo'] = ['original' => $semArquivo->local_path];

$naLixeira = MediaAsset::query()->forceCreate([
    'ulid' => fx('MA', 4), 'client_id' => $clienteA->id, 'source' => 'upload', 'filename' => 'antiga.jpg',
    'mime_type' => 'image/jpeg', 'size_bytes' => 512, 'width' => 100, 'height' => 100,
    'local_path' => sprintf('clients/%d/midia/%s-antiga.jpg', $clienteA->id, fx('UP', 4)),
]);
$naLixeira->delete();
$files['lixeira'] = ['original' => $naLixeira->local_path];

$daNuvem = MediaAsset::query()->forceCreate([
    'ulid' => fx('MA', 5), 'client_id' => $clienteA->id, 'source' => 'google_drive', 'external_file_id' => 'drive-file-1',
    'external_account_id' => $nuvemA->id, 'filename' => 'arte-final.png', 'mime_type' => 'image/png',
    'size_bytes' => 3000, 'width' => 1080, 'height' => 1080,
]);

// ---------------------------------------------------------------- campanhas, posts e afins

$campanha = Campaign::query()->forceCreate([
    'ulid' => fx('CP', 1), 'client_id' => $clienteA->id, 'name' => 'Natal 2026', 'objective' => 'Vender panetone',
    'starts_at' => $at('2026-12-01 03:00:00'), 'ends_at' => $at('2026-12-25 02:59:59'), 'color' => '#22AA55',
    'created_by' => $gestor->id,
]);

$post = static function (int $n, array $attributes) use ($clienteA, $contaA, $criador): Post {
    return Post::query()->forceCreate(array_merge([
        'ulid' => fx('PP', $n), 'client_id' => $clienteA->id, 'social_account_id' => $contaA->id,
        'created_by' => $criador->id, 'type' => 'feed_image', 'caption' => "Post {$n}",
        'status' => 'draft', 'approval_status' => 'pending',
    ], $attributes));
};

$p1 = $post(1, [
    'caption' => "Pão de queijo quentinho 🧀\nPeça já! #padaria", 'first_comment' => '#paodequeijo',
    'campaign_id' => $campanha->id, 'scheduled_at' => $at('2026-12-05 13:00:00'),
]);
PostMedia::query()->forceCreate(['post_id' => $p1->id, 'media_asset_id' => $foto->id, 'position' => 0, 'alt_text' => 'Pães']);
PostVersion::query()->forceCreate([
    'post_id' => $p1->id, 'version' => 1, 'created_by' => $criador->id, 'change_summary' => 'Primeira versão',
    'snapshot' => ['caption' => $p1->caption, 'media' => [$foto->ulid], 'url' => 'https://exemplo.test/a/b'],
]);

$p2 = $post(2, [
    'status' => 'published', 'approval_status' => 'approved', 'approved_version' => 1,
    'published_at' => $at('2026-11-05 15:00:00'), 'external_post_id' => '18000000000000002',
    'external_permalink' => 'https://www.instagram.com/p/ABCDEF/',
]);
PostMedia::query()->forceCreate(['post_id' => $p2->id, 'media_asset_id' => $video->id, 'position' => 0, 'thumbnail_offset_ms' => 1500]);
MetricPost::query()->forceCreate([
    'post_id' => $p2->id, 'collected_at' => $at('2026-11-09 00:00:00'), 'reach' => 1200, 'impressions' => null,
    'likes' => 80, 'comments' => 5, 'saves' => 3, 'shares' => 0, 'video_views' => 900, 'engagement_rate' => '7.3333',
    'raw' => ['fields' => ['like_count' => 80], 'insights' => [['name' => 'reach', 'values' => [['value' => 1200]]]]],
]);

// Container sem id de mídia (a marca publish_unconfirmed do webapp; PENDENCIAS, casos a e b).
$falhaRede = $post(3, ['status' => 'failed', 'external_container_id' => '17900000000000003', 'publish_attempts' => 6,
    'last_error' => 'Falha de rede ao publicar.', 'container_created_at' => $at('2026-11-08 10:00:00')]);
$falhaRecusa = $post(4, ['status' => 'failed', 'external_container_id' => '17900000000000004', 'publish_attempts' => 1,
    'last_error' => 'O Instagram recusou a mídia.', 'last_error_is_permanent' => true]);
$falhaSemLog = $post(5, ['status' => 'failed', 'external_container_id' => '17900000000000005']);
$publicandoPronto = $post(6, ['status' => 'publishing', 'external_container_id' => '17900000000000006',
    'container_created_at' => $at('2026-11-10 11:50:00'), 'locked_at' => $at('2026-11-10 11:50:00')]);
$publicandoProcessando = $post(7, ['status' => 'publishing', 'external_container_id' => '17900000000000007',
    'container_created_at' => $at('2026-11-10 11:55:00'), 'container_next_check_at' => $at('2026-11-10 11:56:00'),
    'publish_meta' => ['children' => ['1', '2']]]);
$falhaCodigo2 = $post(8, ['status' => 'failed', 'external_container_id' => '17900000000000008']);

$log = static function (Post $p, string $stage, bool $ok, ?array $response, ?string $error, string $quando) use ($at): void {
    PublishLog::query()->forceCreate([
        'post_id' => $p->id, 'attempt' => 1, 'stage' => $stage, 'succeeded' => $ok,
        'request' => ['container_id' => $p->external_container_id, 'access_token' => 'IGAA…xxxx'],
        'response' => $response, 'error' => $error, 'created_at' => $at($quando),
    ]);
};
$log($falhaRede, 'container', true, ['id' => $falhaRede->external_container_id], null, '2026-11-08 10:00:00');
$log($falhaRede, 'publish', false, ['error' => ['network' => true]], 'Falha de rede ao falar com o Instagram.', '2026-11-08 10:02:00');
$log($falhaRecusa, 'publish', false, ['error' => ['code' => 9007, 'error_subcode' => 2207027, 'http_status' => 400, 'type' => 'OAuthException']],
    'Mídia ainda não está pronta.', '2026-11-08 11:00:00');
$log($publicandoPronto, 'status', true, ['status_code' => 'FINISHED', 'status' => 'Finished: Media has been uploaded'], null, '2026-11-10 11:51:00');
$log($publicandoProcessando, 'status', true, ['status_code' => 'IN_PROGRESS'], null, '2026-11-10 11:56:00');
$log($falhaCodigo2, 'publish', false, ['error' => ['code' => 2, 'http_status' => 400, 'type' => 'OAuthException']],
    'Serviço temporariamente indisponível.', '2026-11-08 12:00:00');

// Aprovação: dois pedidos pendentes da mesma versão (a corrida do Laravel) e um decidido antes.
$p9 = $post(9, ['status' => 'awaiting_client', 'approval_status' => 'pending', 'current_version' => 2]);
Approval::query()->forceCreate(['client_id' => $clienteA->id, 'post_id' => $p9->id, 'post_version' => 1,
    'requested_by' => $gestor->id, 'requested_at' => $at('2026-11-01 10:00:00'), 'status' => 'changes_requested',
    'decided_by_name' => 'Bia', 'decided_at' => $at('2026-11-01 12:00:00'), 'decision_note' => 'Trocar a foto', 'decided_via' => 'magic_link']);
Approval::query()->forceCreate(['client_id' => $clienteA->id, 'post_id' => $p9->id, 'post_version' => 2,
    'requested_by' => $gestor->id, 'requested_at' => $at('2026-11-02 10:00:00'), 'due_at' => $at('2026-11-03 10:00:00'), 'status' => 'pending']);
Approval::query()->forceCreate(['client_id' => $clienteA->id, 'post_id' => $p9->id, 'post_version' => 2,
    'requested_by' => $gestor->id, 'requested_at' => $at('2026-11-02 10:00:01'), 'due_at' => $at('2026-11-03 10:00:01'), 'status' => 'pending']);

$linkToken = 'LinkFixtureToken0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJK';
ApprovalLink::query()->forceCreate([
    'ulid' => fx('AK', 1), 'token' => ApprovalLink::hashToken($linkToken), 'client_id' => $clienteA->id, 'post_id' => $p9->id,
    'scope' => 'single_post', 'expires_at' => $at('2026-12-31 00:00:00'), 'max_uses' => 20, 'used_count' => 2,
    'recipient_email' => 'bia@cliente-a.test', 'recipient_name' => 'Bia', 'bound_version' => 2, 'created_by' => $gestor->id,
    'last_used_at' => $at('2026-11-02 11:00:00'),
]);
ApprovalLink::query()->forceCreate([
    'ulid' => fx('AK', 2), 'token' => ApprovalLink::hashToken(Str::random(64)), 'client_id' => $clienteA->id, 'post_id' => null,
    'scope' => 'batch', 'expires_at' => $at('2026-11-20 00:00:00'), 'max_uses' => 20, 'used_count' => 0,
    'recipient_name' => 'Só o nome', 'created_by' => $gestor->id,
]);

// Irmãos: o post 10 aponta para o 11, criado depois (referência "para a frente").
$p10 = $post(10, ['caption' => 'Irmão A']);
$p11 = $post(11, ['caption' => 'Irmão B', 'social_account_id' => null]);
$p10->forceFill(['sibling_group_id' => $p11->id])->save();
$p11->forceFill(['sibling_group_id' => $p11->id])->save();

$excluido = $post(12, ['caption' => 'Post na lixeira']);
$excluido->delete();

// Comentários (post e briefing, interno, convidado, resposta).
$brief = Brief::query()->forceCreate([
    'ulid' => fx('BR', 1), 'client_id' => $clienteA->id, 'title' => 'Briefing de Natal', 'body' => 'Queremos vender panetone.',
    'status' => 'submitted', 'submitted_by' => $aprovadora->id, 'submitted_at' => $at('2026-11-03 09:00:00'),
    'attachments' => [['nome' => 'referencia.pdf']],
]);
$c1 = Comment::query()->forceCreate([
    'client_id' => $clienteA->id, 'commentable_type' => Post::class, 'commentable_id' => $p9->id, 'user_id' => $gestor->id,
    'body' => 'Nota interna: cliente prefere tons quentes.', 'is_internal' => true, 'post_version' => 2,
]);
Comment::query()->forceCreate([
    'client_id' => $clienteA->id, 'commentable_type' => Post::class, 'commentable_id' => $p9->id,
    'guest_name' => 'Bia', 'guest_email' => 'bia@cliente-a.test', 'body' => 'Pode trocar a foto? 🙏', 'is_internal' => false,
    'parent_id' => $c1->id, 'post_version' => 1, 'resolved_at' => $at('2026-11-02 09:00:00'), 'resolved_by' => $gestor->id,
]);
Comment::query()->forceCreate([
    'client_id' => $clienteA->id, 'commentable_type' => Brief::class, 'commentable_id' => $brief->id, 'user_id' => $aprovadora->id,
    'body' => 'Segue o briefing.', 'is_internal' => false,
]);

Task::query()->forceCreate([
    'ulid' => fx('TK', 1), 'client_id' => $clienteA->id, 'title' => 'Fotografar panetone', 'description' => 'No estúdio',
    'assignee_id' => $criador->id, 'created_by' => $gestor->id, 'due_at' => $at('2026-11-20 18:00:00'), 'priority' => 'high',
    'status' => 'doing', 'checklist' => [['texto' => 'Luz', 'feito' => true]], 'related_post_id' => $p1->id,
    'related_campaign_id' => $campanha->id,
]);
CalendarEvent::query()->forceCreate([
    'ulid' => fx('EV', 1), 'client_id' => $clienteA->id, 'title' => 'Reunião de pauta', 'type' => 'meeting',
    'starts_at' => $at('2026-11-12 13:00:00'), 'ends_at' => $at('2026-11-12 14:00:00'), 'all_day' => false,
    'attendees' => ['ana@agencia.test'], 'location' => 'Online', 'created_by' => $gestor->id, 'is_suggestion' => false,
]);
HashtagSet::query()->forceCreate([
    'ulid' => fx('HS', 1), 'client_id' => $clienteA->id, 'name' => 'Padaria', 'hashtags' => ['#pao', '#cafe'],
    'created_by' => $gestor->id,
]);

// Métricas da conta (o raw da Meta traz o token na URL de paginação).
foreach (['2026-11-07', '2026-11-08', '2026-11-09'] as $i => $dia) {
    MetricAccountDaily::query()->forceCreate([
        'social_account_id' => $contaA->id, 'date' => $dia, 'followers' => 1000 + $i * 10,
        'follows' => 50, 'reach' => $i === 1 ? null : 300 + $i, 'impressions' => null, 'profile_views' => 12,
        'website_clicks' => 0,
        'raw' => ['serie' => ['paging' => ['next' => 'https://graph.instagram.com/v23.0/me/insights?access_token='.$tokens['social_a'].'&since=1']]],
    ]);
}

// Relatórios (um com o PDF no disco, outro cujo arquivo sumiu).
$relatorio = Report::query()->forceCreate([
    'ulid' => fx('RP', 1), 'client_id' => $clienteA->id, 'period_start' => '2026-10-01', 'period_end' => '2026-10-31',
    'path' => sprintf('clients/%d/relatorios/2026-10-abcdefghijkl.pdf', $clienteA->id), 'size_bytes' => 2345,
    'generated_by' => null, 'generated_at' => $at('2026-11-01 09:00:00'), 'sent_at' => $at('2026-11-01 09:01:00'),
]);
$relatorioSumido = Report::query()->forceCreate([
    'ulid' => fx('RP', 2), 'client_id' => $clienteA->id, 'period_start' => '2026-09-01', 'period_end' => '2026-09-30',
    'path' => sprintf('clients/%d/relatorios/2026-09-mnopqrstuvwx.pdf', $clienteA->id), 'size_bytes' => 2000,
    'generated_by' => $gestor->id, 'generated_at' => $at('2026-10-05 10:00:00'),
]);
$files['relatorio'] = ['pdf' => $relatorio->path];
$files['relatorio_sumido'] = ['pdf' => $relatorioSumido->path];
$files['logo'] = ['logo' => $clienteA->logo_path];

Setting::query()->forceCreate(['key' => 'agency.name', 'value' => 'Agência Fixture', 'client_id' => null]);
Setting::query()->forceCreate(['key' => 'agency.primary_color', 'value' => '#4F46E5', 'client_id' => null]);
Setting::query()->forceCreate(['key' => 'portal.welcome', 'value' => ['texto' => 'Olá!'], 'client_id' => $clienteA->id]);

// Convites (pendente com token conhecido, aceito, revogado).
$conviteToken = 'ConviteFixtureToken0123456789abcdefghijklmnopqrstuvwxyzABCDEFGH';
Invitation::query()->forceCreate([
    'ulid' => fx('NV', 1), 'token' => Invitation::hashToken($conviteToken), 'email' => 'novo@cliente-a.test', 'name' => 'Novo Aprovador',
    'type' => 'client', 'role' => 'client_admin', 'client_id' => $clienteA->id, 'invited_by' => $gestor->id,
    'expires_at' => $at('2026-12-31 00:00:00'),
]);
Invitation::query()->forceCreate([
    'ulid' => fx('NV', 2), 'token' => Invitation::hashToken(Str::random(64)), 'email' => 'bia@cliente-a.test', 'type' => 'client',
    'role' => 'client_admin', 'client_id' => $clienteA->id, 'invited_by' => $apagada->id, 'expires_at' => $at('2026-01-10 00:00:00'),
    'accepted_at' => $at('2026-01-05 00:00:00'), 'accepted_user_id' => $aprovadora->id,
]);
Invitation::query()->forceCreate([
    'ulid' => fx('NV', 3), 'token' => Invitation::hashToken(Str::random(64)), 'email' => 'x@agencia.test', 'type' => 'agency',
    'role' => 'criador', 'client_id' => null, 'invited_by' => $owner->id, 'expires_at' => $at('2026-02-01 00:00:00'),
    'revoked_at' => $at('2026-01-20 00:00:00'),
]);

// Notificações do Laravel (classe PHP em `type`, `data` em texto JSON).
DB::table('notifications')->insert([
    'id' => '9a1f2c3d-0000-4000-8000-000000000001', 'type' => 'App\\Notifications\\PostAwaitingApproval',
    'notifiable_type' => User::class, 'notifiable_id' => $aprovadora->id,
    'data' => json_encode(['post_ulid' => $p9->ulid, 'client_ulid' => $clienteA->ulid, 'prazo' => '2026-11-03T10:00:00+00:00', 'url' => 'https://app.test/aprovar/xxx']),
    'read_at' => null, 'created_at' => now(), 'updated_at' => now(),
]);
DB::table('notifications')->insert([
    'id' => '9a1f2c3d-0000-4000-8000-000000000002', 'type' => 'App\\Notifications\\SystemAlert',
    'notifiable_type' => User::class, 'notifiable_id' => $owner->id,
    'data' => json_encode(['tipo' => 'cron_parado', 'mensagem' => 'O agendador parou.']),
    'read_at' => $at('2026-11-10 08:00:00'), 'created_at' => now(), 'updated_at' => now(),
]);

// Registro de uma exclusão LGPD antiga do Laravel (sem client_ulid).
activity('Client')->event('erase')->withProperties(['client_id' => 99, 'nome' => 'Cliente Excluído', 'pessoas_removidas' => 1])
    ->causedBy($owner)->log('Cliente e todos os seus dados excluídos definitivamente (LGPD)');

// O que só o framework usa (não entra no webapp).
DB::table('password_reset_tokens')->insert(['email' => 'carla@agencia.test', 'token' => Hash::make(Str::random(64)), 'created_at' => now()]);
DB::table('sessions')->insert(['id' => Str::random(40), 'user_id' => $owner->id, 'ip_address' => '10.0.0.1', 'user_agent' => 'x', 'payload' => 'eyJ4Ijox', 'last_activity' => now()->timestamp]);
DB::table('cache')->insert(['key' => 'laravel_cache_x', 'value' => 's:1:"x";', 'expiration' => now()->timestamp + 60]);
DB::table('jobs')->insert(['queue' => 'default', 'payload' => '{}', 'attempts' => 0, 'available_at' => now()->timestamp, 'created_at' => now()->timestamp]);
DB::table('failed_jobs')->insert(['uuid' => (string) Str::uuid(), 'connection' => 'database', 'queue' => 'default', 'payload' => '{}', 'exception' => 'Erro']);
SystemHeartbeat::query()->forceCreate(['name' => 'scheduler', 'last_run_at' => $at('2026-11-10 11:45:00'), 'last_duration_ms' => 120, 'last_status' => 'ok']);

// ---------------------------------------------------------------- saídas

$appKey = (string) config('app.key');
$previousKey = 'base64:'.base64_encode('laravel-fixture-OLD-key-tests!!!');
$previous = new Encrypter(base64_decode(substr($previousKey, 7)), 'AES-256-CBC');

$crypto = [
    'cipher' => config('app.cipher'),
    'app_key' => $appKey,
    'previous_key' => $previousKey,
    'payloads' => [
        ['key' => 'current', 'plaintext' => $tokens['social_a'], 'payload' => Crypt::encryptString($tokens['social_a'])],
        ['key' => 'current', 'plaintext' => 'acentuação, emoji 🎉 e "aspas"', 'payload' => Crypt::encryptString('acentuação, emoji 🎉 e "aspas"')],
        ['key' => 'current', 'plaintext' => '', 'payload' => Crypt::encryptString('')],
        ['key' => 'current', 'plaintext' => json_encode(['codigo-um', 'codigo-dois']), 'payload' => Crypt::encryptString(json_encode(['codigo-um', 'codigo-dois']))],
        ['key' => 'previous', 'plaintext' => 'token-cifrado-com-a-chave-antiga', 'payload' => $previous->encryptString('token-cifrado-com-a-chave-antiga')],
    ],
    // O cast `encrypted` usa encryptString (sem serialize); o encrypt() padrão serializa.
    'serialized' => ['plaintext' => 'valor serializado', 'payload' => Crypt::encrypt('valor serializado')],
    'bcrypt' => ['plaintext' => $passwords['ana@agencia.test'], 'hash' => Hash::make($passwords['ana@agencia.test'])],
];

$manifest = [
    'gerado_por' => 'scripts/parity/laravel-fixtures.sh',
    'app_key' => $appKey,
    'previous_key' => $previousKey,
    'mysql_time_zone' => '+00:00',
    'passwords' => $passwords,
    'approval_link_token' => $linkToken,
    'invitation_token' => $conviteToken,
    'tokens' => $tokens,
    'files' => $files,
    'ids' => [
        'owner' => $owner->id, 'admin' => $admin->id, 'gestor' => $gestor->id, 'criador' => $criador->id,
        'aprovadora' => $aprovadora->id, 'visualizador' => $visualizador->id, 'apagada' => $apagada->id,
        'ex_agencia' => $exAgencia->id, 'sem_papel' => $semPapel->id,
        'cliente_a' => $clienteA->id, 'cliente_b' => $clienteB->id, 'cliente_c' => $clienteC->id,
        'conta_a' => $contaA->id, 'conta_c' => $contaC->id, 'nuvem_a' => $nuvemA->id, 'nuvem_agencia' => $nuvemAgencia->id,
        'foto' => $foto->id, 'video' => $video->id, 'sem_arquivo' => $semArquivo->id, 'lixeira' => $naLixeira->id, 'da_nuvem' => $daNuvem->id,
        'pasta_filha' => $pastaFilha->id, 'pasta_raiz' => $pastaRaiz->id,
        'posts' => [
            'rascunho' => $p1->id, 'publicado' => $p2->id, 'falha_rede' => $falhaRede->id, 'falha_recusa' => $falhaRecusa->id,
            'falha_sem_log' => $falhaSemLog->id, 'publicando_pronto' => $publicandoPronto->id,
            'publicando_processando' => $publicandoProcessando->id, 'falha_codigo2' => $falhaCodigo2->id,
            'aguardando' => $p9->id, 'irmao_a' => $p10->id, 'irmao_b' => $p11->id, 'lixeira' => $excluido->id,
        ],
        'relatorio' => $relatorio->id, 'relatorio_sumido' => $relatorioSumido->id,
    ],
];

$json = JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE;
file_put_contents($out.'/manifest.json', json_encode($manifest, $json)."\n");
file_put_contents($out.'/crypto.json', json_encode($crypto, $json)."\n");
fwrite(STDOUT, "Fixtures do Laravel gravadas em {$out}.\n");
