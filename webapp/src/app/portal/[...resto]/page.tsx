import type { Metadata } from 'next';
import { NotFoundError } from '@/server/lib/errors';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { requireClientContext } from '@/server/modules/shell/guards';

/**
 * Endereço inexistente do portal (`/portal/<qualquer coisa>` sem página: link velho, digitação).
 * Sem esta rota, o 404 saía da raiz, fora da casca do portal — sem menu nem logo e com a aba
 * "Página não encontrada — {agência}", enquanto o 403 e o 404 do post do portal levam o nome do
 * cliente. Aqui o `notFound()` sai dentro da casca e o `not-found.tsx` ao lado dá a página e o
 * título ("Página não encontrada — {cliente}", o modelo do layout do portal). Quem não está
 * logado (ou é da agência) passa antes pela guarda do portal, como em qualquer página dele.
 */
const MISSING = 'Este endereço não existe no portal.';

export async function generateMetadata(): Promise<Metadata> {
  await requireClientContext();
  return titleOrHttpInterrupt(
    async () => {
      throw new NotFoundError(MISSING);
    },
    () => '',
  );
}

export default async function PortalMissingPage(): Promise<never> {
  await requireClientContext();
  return withPageErrors(async () => {
    throw new NotFoundError(MISSING);
  });
}
