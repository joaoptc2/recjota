import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import FirstAccessPage from '@/app/(publico)/primeiro-acesso/page';
import { FirstOwnerForm } from '@/components/auth/auth-forms';
import { firstAccessKey } from '@/server/modules/users/first-access-key';
import { RoleName } from '@/shared/enums';
import { resetDb } from '../../helpers/db';
import { createUser } from '../../helpers/factories';

// `connection()` só existe dentro de uma requisição do Next.
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  connection: async () => undefined,
}));

/**
 * A página `/primeiro-acesso` (Server Component) é chamada direto: o teste
 * percorre a árvore de elementos devolvida, sem renderizar, para saber se o
 * formulário aparece e com qual chave.
 */

function findElements(node: ReactNode, type: unknown): ReactElement[] {
  if (Array.isArray(node)) {
    return node.flatMap((child) => findElements(child, type));
  }
  if (!isValidElement(node)) {
    return [];
  }
  const own = node.type === type ? [node] : [];
  const props = node.props as { children?: ReactNode };
  return [...own, ...findElements(props.children, type)];
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(textOf).join('');
  }
  if (isValidElement(node)) {
    return textOf((node.props as { children?: ReactNode }).children);
  }
  return '';
}

async function renderPage(query: Record<string, string | undefined>): Promise<ReactElement> {
  return FirstAccessPage({ searchParams: Promise.resolve(query) });
}

describe('/primeiro-acesso exige a chave de instalação', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('sem chave: não mostra o formulário e diz onde achar o link', async () => {
    const page = await renderPage({});
    expect(findElements(page, FirstOwnerForm)).toHaveLength(0);
    const text = textOf(page);
    // O link sai no serviço migrate (o web só espera o banco com o papel do app e não imprime o
    // link): mandar procurar no log do web deixava o operador sem o link (VER-05).
    expect(text).toContain('docker compose logs migrate | grep "Primeiro acesso"');
    expect(text).not.toContain('docker compose logs web');
    expect(text).toContain('create-owner.js');
  });

  it('com chave errada: sem formulário, avisando que a chave não confere', async () => {
    const page = await renderPage({ chave: 'chave-errada' });
    expect(findElements(page, FirstOwnerForm)).toHaveLength(0);
    expect(textOf(page)).toContain('A chave deste link não confere');
  });

  it('com a chave certa: mostra o formulário e repassa a chave à Server Action', async () => {
    const page = await renderPage({ chave: firstAccessKey() });
    const [form] = findElements(page, FirstOwnerForm);
    expect(form).toBeDefined();
    expect((form?.props as { accessKey?: string } | undefined)?.accessKey).toBe(firstAccessKey());
  });

  it('existindo usuário, responde 404 mesmo com a chave certa', async () => {
    await createUser({ role: RoleName.Owner });
    const error = await renderPage({ chave: firstAccessKey() }).catch((e: unknown) => e);
    expect((error as { digest?: string }).digest).toMatch(/^NEXT_HTTP_ERROR_FALLBACK;404/);
  });
});
