import type { Metadata } from 'next';
import { ERROR_CONTENT } from '@/components/errors/error-content';
import { ErrorPanel } from '@/components/errors/error-panel';

export const metadata: Metadata = {
  title: ERROR_CONTENT[403].title,
  robots: { index: false, follow: false },
};

/**
 * 403 (TELAS-189): `forbidden()` do Next — chamado direto na página ou por
 * `withPageErrors()` quando a policy lança `ForbiddenError`.
 */
export default function Forbidden() {
  return <ErrorPanel content={ERROR_CONTENT[403]} />;
}
