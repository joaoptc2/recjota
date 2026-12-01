import type { Metadata } from 'next';
import { ERROR_CONTENT } from '@/components/errors/error-content';
import { ErrorPanel } from '@/components/errors/error-panel';

export const metadata: Metadata = {
  title: ERROR_CONTENT[404].title,
  robots: { index: false, follow: false },
};

/** 404 (TELAS-190): rota inexistente e `notFound()` (convite vencido, registro removido). */
export default function NotFound() {
  return <ErrorPanel content={ERROR_CONTENT[404]} />;
}
