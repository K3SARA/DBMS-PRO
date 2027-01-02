/**
 * What one bill did to the cash box and to the customer's balance when it was made. The balance sheet, the
 * ledger and the cancelling of bills all use this, so they cannot disagree.
 *
 * A cheque bill is owed in full and its cheque is an ordinary payment on it. That stays right when the cheque
 * bounces or is voided, or when the bill is edited.
 */
export interface BillForParts {
  netTotal: number | null;
  subtotal: number;
  discountAmount: number;
  returnAmount: number | null;
  paidAmount: number | null;
  cashReceived: number | null;
  paymentMethod: string | null;
  paymentStatus?: string | null;
  customer?: { code: string } | null;
  allocations?: { amount: number; payment?: { chequeStatus: string | null } | null }[];
}

const cents = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

/** Value of returned goods above the value of the bill they came back on */
export const excessReturns = (o: Pick<BillForParts, 'subtotal' | 'discountAmount' | 'returnAmount'>) =>
  cents(Math.max(0, (o.returnAmount || 0) - Math.max(0, (o.subtotal || 0) - (o.discountAmount || 0))));

export function billParts(o: BillForParts) {
  const net = cents(o.netTotal || 0);
  const excess = excessReturns(o);
  const walkIn = o.customer?.code === 'WALK-IN';
  const cheque = o.paymentMethod === 'CHEQUE';
  const allocations = o.allocations || [];
  const later = allocations.filter((a) => a.payment?.chequeStatus !== 'BOUNCED').reduce((s, a) => s + (a.amount || 0), 0);
  // Old bills have only cashReceived. An unpaid bill can still hold it from a cheque that bounced later.
  const base = (o.paidAmount || 0) > 0 || allocations.length > 0 ? o.paidAmount || 0
    : o.paymentStatus === 'UNPAID' ? 0 : Math.min(net, o.cashReceived || 0);
  // Can be more than the bill: a paid bill that was lowered later leaves the customer with credit
  const paid = cents(walkIn ? Math.min(net, Math.max(0, base - later)) : Math.max(0, base - later));
  return {
    net,
    excess,
    /** Cash taken on the bill */
    cash: cheque ? 0 : paid,
    /** Marked as paid by cheque, but there is no cheque in the records */
    missingCheque: cheque ? paid : 0,
    /** Change in what the customer owes, before any payment recorded separately. Counter customers have no account. */
    receivable: walkIn && !cheque ? 0 : cents(net - paid - (walkIn ? 0 : excess))
  };
}
