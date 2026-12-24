import { LinkButton } from '@/components/ui/button';
import { FINANCE_SCREEN_TEXT as T } from '@/shared/finance-screens';
import { FINANCE_ROUTES, type FinanceReceivableRow } from '@/shared/finance-view';
import { formatBrl } from '@/shared/rules/money';
import { ChargeSheet } from './charge-sheet';
import { ReceivableItem } from './finance-ui';

/**
 * Lista de títulos a receber com as ações de cada linha (H.7, wireframe): **Cobrar** (a folha, para
 * quem tem `finance.receivables` no cliente) e **Registrar recebimento** (o detalhe, para quem tem
 * `finance.manage`). O gestor vê só **Cobrar**.
 */
export function ReceivableList({
  rows,
  testId,
  canEditContact,
}: {
  rows: readonly FinanceReceivableRow[];
  testId: string;
  canEditContact: boolean;
}) {
  return (
    <ul className="flex flex-col gap-2" data-testid={testId}>
      {rows.map((row) => (
        <li key={row.ulid} className="min-w-0">
          <ReceivableItem
            row={row}
            href={FINANCE_ROUTES.entry(row.ulid)}
            actions={
              row.canCollect || row.canRegisterPayment ? (
                <>
                  {row.canCollect && (
                    <ChargeSheet
                      entryUlid={row.ulid}
                      clientUlid={row.clientUlid}
                      description={row.description}
                      balanceText={formatBrl(row.balanceCents)}
                      remindersPaused={false}
                      canEditContact={canEditContact}
                    />
                  )}
                  {row.canRegisterPayment && (
                    <LinkButton
                      href={`${FINANCE_ROUTES.entry(row.ulid)}#registrar`}
                      prefetch={false}
                      variant="secondary"
                      className="min-h-11 px-3 text-sm"
                    >
                      {T.registerReceipt}
                    </LinkButton>
                  )}
                </>
              ) : undefined
            }
          />
        </li>
      ))}
    </ul>
  );
}
