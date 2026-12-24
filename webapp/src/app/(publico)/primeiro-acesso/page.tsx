import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { criarProprietario } from '@/app/_actions/auth';
import { FirstOwnerForm } from '@/components/auth/auth-forms';
import { GuestShell } from '@/components/layout/guest-shell';
import { Alert } from '@/components/ui/display';
import { isValidFirstAccessKey } from '@/server/modules/users/first-access-key';
import { isFirstAccessAvailable } from '@/server/modules/users/queries';

async function assertAvailable(): Promise<void> {
  await connection();
  if (!(await isFirstAccessAvailable())) {
    notFound();
  }
}

/** Indisponível → 404 também no título da aba (o metadata roda à parte da página). */
export async function generateMetadata(): Promise<Metadata> {
  await assertAvailable();
  // Sem `robots` próprio: vale o `noindex, nofollow` do layout raiz (TELAS-390).
  return { title: 'Primeiro acesso' };
}

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * `/primeiro-acesso`: o que sobrou do instalador do Laravel (AUTH-195,
 * Adaptação 1 de telas.md). Só existe com a tabela de usuários vazia; com
 * qualquer usuário (ou banco fora do ar) responde 404. O formulário só
 * aparece com a chave de instalação (`?chave=`, impressa no log do start do
 * container): sem ela, a página diz onde achar o link (seção 4.1 da
 * arquitetura). Cria o proprietário e já entra no painel.
 */
export default async function FirstAccessPage({ searchParams }: { searchParams: SearchParams }) {
  await assertAvailable();
  const { chave } = await searchParams;
  const accessKey = typeof chave === 'string' ? chave : undefined;

  if (accessKey === undefined || !isValidFirstAccessKey(accessKey)) {
    return (
      <GuestShell subtitle="Primeiro acesso">
        <Alert type="info" className="mb-4">
          {accessKey === undefined
            ? 'Para criar o proprietário, abra o link de primeiro acesso completo, com a chave de instalação.'
            : 'A chave deste link não confere. Copie de novo o link completo de primeiro acesso.'}
        </Alert>
        <div className="space-y-3 text-sm text-slate-600 dark:text-slate-300">
          <p>
            O link aparece no log do serviço que prepara o banco quando o sistema sobe. No servidor,
            rode{' '}
            <code className="break-all">docker compose logs migrate | grep "Primeiro acesso"</code>{' '}
            e abra o endereço mostrado.
          </p>
          <p>
            Se preferir, crie o proprietário pela linha de comando:{' '}
            <code className="break-all">
              docker compose exec web node /app/worker/dist/create-owner.js --name "Seu nome"
              --email voce@agencia.com.br
            </code>
          </p>
        </div>
      </GuestShell>
    );
  }

  return (
    <GuestShell subtitle="Seu acesso">
      <p className="mb-4 text-sm text-slate-600 dark:text-slate-300">
        Este será o usuário <strong>proprietário</strong>, o único que pode excluir clientes.
      </p>
      <FirstOwnerForm action={criarProprietario} accessKey={accessKey} />
    </GuestShell>
  );
}
