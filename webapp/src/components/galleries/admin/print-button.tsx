'use client';

import { Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';

/** "Imprimir ou salvar em PDF" do comprovante (o diálogo de impressão do navegador salva em PDF). */
export function PrintButton() {
  return (
    <Button variant="primary" className="print:hidden" onClick={() => window.print()}>
      <Printer aria-hidden="true" size={16} strokeWidth={1.8} />
      Imprimir ou salvar em PDF
    </Button>
  );
}
