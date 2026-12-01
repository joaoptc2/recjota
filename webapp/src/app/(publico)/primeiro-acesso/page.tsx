import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { criarProprietario } from '@/app/_actions/auth';
import { FirstOwnerForm } from '@/components/auth/auth-forms';
import { GuestShell } from '@/components/layout/guest-shell';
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
  return { title: 'Primeiro acesso', robots: { index: false } };
}

/**
 * `/primeiro-acesso`: o que sobrou do instalador do Laravel (AUTH-195,
 * Adaptação 1 de telas.md). Só existe com a tabela de usuários vazia; com
 * qualquer usuário (ou banco fora do ar) responde 404. Cria o proprietário
 * e já entra no painel.
 */
export default async function FirstAccessPage() {
  await assertAvailable();
  return (
    <GuestShell subtitle="Seu acesso">
      <p className="mb-4 text-sm text-slate-600 dark:text-slate-300">
        Este será o usuário <strong>proprietário</strong>, o único que pode excluir clientes.
      </p>
      <FirstOwnerForm action={criarProprietario} />
    </GuestShell>
  );
}
