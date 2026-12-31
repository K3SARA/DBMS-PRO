import React, { useMemo, useState } from 'react';
import { Plus, Trash2, UserPlus, X } from 'lucide-react';
import { Customer, Product } from '../types';
import { OrderService } from '../services/api';
import { useCurrency } from '../context/CurrencyContext';
import { CustomerModal } from './CustomerModal';
import { QtyInput } from './QtyInput';
import { localYmd } from '../utils/localDate';

interface Line {
  key: number;
  productId: string;
  quantity: number;
  freeQuantity: number;
  unitPrice: string;
  goodReturn: number;
  damageReturn: number;
}

interface DailyBillFormProps {
  date: string;
  customers: Customer[];
  products: Product[];
  onSaved: () => void;
  onClose: () => void;
}

let lineKey = 0;
const newLine = (): Line => ({
  key: ++lineKey, productId: '', quantity: 0, freeQuantity: 0, unitPrice: '', goodReturn: 0, damageReturn: 0
});

const inputCls =
  'w-full bg-white border border-slate-300 rounded-lg px-2.5 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500';
const labelCls = 'text-xs font-semibold text-slate-600 block mb-1';

/** One credit or cheque bill, copied from the rep's printed bill */
export const DailyBillForm: React.FC<DailyBillFormProps> = ({ date, customers, products, onSaved, onClose }) => {
  const { formatMoney } = useCurrency();
  const [method, setMethod] = useState<'CREDIT' | 'CHEQUE'>('CREDIT');
  const [billNumber, setBillNumber] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [addedCustomer, setAddedCustomer] = useState<Customer | null>(null);
  const [cash, setCash] = useState('');
  const [chequeNumber, setChequeNumber] = useState('');
  const [bankName, setBankName] = useState('');
  const [chequeDate, setChequeDate] = useState(date);
  const [discount, setDiscount] = useState('');
  const [lines, setLines] = useState<Line[]>([newLine()]);
  const [showReturns, setShowReturns] = useState(false);
  const [showNewCustomer, setShowNewCustomer] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  // Same bill sent twice (double click, retry) is saved once
  const [clientRef, setClientRef] = useState(() => `daily-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

  const allCustomers = useMemo(
    () => (addedCustomer && !customers.some((c) => c.id === addedCustomer.id) ? [...customers, addedCustomer] : customers),
    [customers, addedCustomer]
  );
  const customer = allCustomers.find((c) => c.id === customerId);
  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const priceOf = (l: Line) => {
    const typed = parseFloat(l.unitPrice);
    return Number.isFinite(typed) && typed >= 0 ? typed : productById.get(l.productId)?.unitPrice || 0;
  };
  const subtotal = lines.reduce((s, l) => s + l.quantity * priceOf(l), 0);
  const returns = lines.reduce((s, l) => s + (l.goodReturn + l.damageReturn) * priceOf(l), 0);
  // The customer's own discount % applies unless a discount is typed
  const defaultDiscount = Math.round(subtotal * (customer?.discountPercentage || 0)) / 100;
  const discountAmount = discount.trim() === '' ? defaultDiscount : Math.max(0, parseFloat(discount) || 0);
  const net = Math.round((subtotal - discountAmount - returns) * 100) / 100;
  const cashPaid = method === 'CREDIT' ? Math.max(0, parseFloat(cash) || 0) : 0;

  const update = (key: number, patch: Partial<Line>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSavedMessage(null);
    const used = lines.filter((l) => l.productId);
    if (!customerId) return setError('Choose the customer.');
    if (used.length === 0 || used.every((l) => l.quantity + l.freeQuantity + l.goodReturn + l.damageReturn === 0)) {
      return setError('Add at least one item with a quantity.');
    }
    if (net < 0) return setError('Returns and discount are more than the bill total.');
    if (cashPaid > net) return setError('Cash received cannot be more than the bill total.');
    if (method === 'CHEQUE' && !chequeNumber.trim()) return setError('Enter the cheque number.');
    if (method === 'CHEQUE' && !chequeDate) return setError('Enter the cheque date.');

    setSaving(true);
    try {
      await OrderService.create({
        clientRef,
        billedAt: date === localYmd() ? undefined : new Date(`${date}T12:00:00`).toISOString(),
        customerId,
        paperBillNumber: billNumber.trim() || undefined,
        paymentMethod: method === 'CREDIT' && cashPaid > 0 ? 'PARTIAL' : method,
        cashReceived: cashPaid,
        chequeNumber: method === 'CHEQUE' ? chequeNumber.trim() : undefined,
        bankName: method === 'CHEQUE' ? bankName.trim() : undefined,
        chequeDate: method === 'CHEQUE' ? chequeDate : undefined,
        discountAmount,
        notes: 'Entered from the rep\'s printed bill',
        items: used
          .filter((l) => l.quantity > 0 || l.freeQuantity > 0)
          .map((l) => ({ productId: l.productId, quantity: l.quantity, freeQuantity: l.freeQuantity, unitPrice: priceOf(l) })),
        returnItems: used.flatMap((l) => [
          ...(l.goodReturn > 0 ? [{ productId: l.productId, quantity: l.goodReturn, unitPrice: priceOf(l), returnType: 'RESALE' as const }] : []),
          ...(l.damageReturn > 0 ? [{ productId: l.productId, quantity: l.damageReturn, unitPrice: priceOf(l), returnType: 'DAMAGE' as const }] : [])
        ])
      });
      setSavedMessage(`Saved ${customer?.name || 'bill'} - ${formatMoney(net)}. You can enter the next bill.`);
      setClientRef(`daily-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
      setBillNumber('');
      setCustomerId('');
      setCash('');
      setChequeNumber('');
      setBankName('');
      setChequeDate(date);
      setDiscount('');
      setLines([newLine()]);
      onSaved();
    } catch (err: any) {
      setError(err.response?.data?.error || err.message || 'Could not save the bill.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <form onSubmit={save} className="border border-blue-200 bg-blue-50/40 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="inline-flex bg-white border border-slate-200 rounded-xl p-1" role="group" aria-label="Payment type">
            {(['CREDIT', 'CHEQUE'] as const).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={method === m}
                onClick={() => setMethod(m)}
                className={`px-4 py-1.5 rounded-lg text-sm font-semibold ${method === m ? 'bg-blue-600 text-white' : 'text-slate-600 hover:text-slate-900'}`}
              >
                {m === 'CREDIT' ? 'Credit bill' : 'Cheque bill'}
              </button>
            ))}
          </div>
          <button type="button" onClick={onClose} aria-label="Close bill form" className="p-2 text-slate-500 hover:text-slate-800 rounded-lg">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2">
            <label className={labelCls} htmlFor="daily-customer">Customer</label>
            <div className="flex gap-2">
              <select id="daily-customer" value={customerId} onChange={(e) => setCustomerId(e.target.value)} className={inputCls}>
                <option value="">Choose customer</option>
                {allCustomers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}{c.companyName ? ` - ${c.companyName}` : ''}{c.city ? ` (${c.city})` : ''}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setShowNewCustomer(true)}
                className="shrink-0 inline-flex items-center gap-1.5 px-3 bg-white border border-slate-300 rounded-lg text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                <UserPlus className="w-4 h-4" /> New
              </button>
            </div>
            {customer && customer.outstandingBalance > 0 && (
              <p className="text-xs text-amber-800 mt-1">Already owes {formatMoney(customer.outstandingBalance)}</p>
            )}
          </div>
          <div>
            <label className={labelCls} htmlFor="daily-billno">Printed bill number</label>
            <input id="daily-billno" value={billNumber} onChange={(e) => setBillNumber(e.target.value)} className={inputCls} />
          </div>
        </div>

        {method === 'CHEQUE' && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className={labelCls} htmlFor="daily-chq">Cheque number</label>
              <input id="daily-chq" value={chequeNumber} onChange={(e) => setChequeNumber(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className={labelCls} htmlFor="daily-bank">Bank</label>
              <input id="daily-bank" value={bankName} onChange={(e) => setBankName(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className={labelCls} htmlFor="daily-chqdate">Cheque date</label>
              <input id="daily-chqdate" type="date" value={chequeDate} onChange={(e) => setChequeDate(e.target.value)} className={inputCls} />
            </div>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full min-w-[620px] text-sm">
            <thead>
              <tr className="text-left text-xs text-slate-600">
                <th className="font-semibold pb-1">Item</th>
                <th className="font-semibold pb-1 w-24 pl-2">Price</th>
                <th className="font-semibold pb-1 w-20 pl-2">Qty</th>
                <th className="font-semibold pb-1 w-20 pl-2">Free</th>
                {showReturns && <th className="font-semibold pb-1 w-24 pl-2">Good return</th>}
                {showReturns && <th className="font-semibold pb-1 w-24 pl-2">Damaged</th>}
                <th className="font-semibold pb-1 w-28 pl-2 text-right">Amount</th>
                <th className="w-9" />
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => {
                const product = productById.get(l.productId);
                const qty = (field: 'quantity' | 'freeQuantity' | 'goodReturn' | 'damageReturn', label: string) => (
                  <td className="py-1 pl-2">
                    <QtyInput
                      aria-label={label}
                      value={l[field]}
                      unit={product?.unit}
                      onValueChange={(q) => update(l.key, { [field]: q })}
                      className={`${inputCls} text-right tabular-nums`}
                    />
                  </td>
                );
                return (
                  <tr key={l.key}>
                    <td className="py-1">
                      <select
                        aria-label="Item"
                        value={l.productId}
                        onChange={(e) => update(l.key, { productId: e.target.value, unitPrice: '' })}
                        className={inputCls}
                      >
                        <option value="">Choose item</option>
                        {products.map((p) => (
                          <option key={p.id} value={p.id} disabled={p.id !== l.productId && lines.some((x) => x.productId === p.id)}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-1 pl-2">
                      <input
                        aria-label="Price"
                        inputMode="decimal"
                        value={l.unitPrice}
                        placeholder={product ? String(product.unitPrice) : ''}
                        onChange={(e) => /^\d*\.?\d{0,2}$/.test(e.target.value) && update(l.key, { unitPrice: e.target.value })}
                        className={`${inputCls} text-right tabular-nums`}
                      />
                    </td>
                    {qty('quantity', 'Quantity')}
                    {qty('freeQuantity', 'Free quantity')}
                    {showReturns && qty('goodReturn', 'Good return quantity')}
                    {showReturns && qty('damageReturn', 'Damaged return quantity')}
                    <td className="py-1 pl-2 text-right font-semibold tabular-nums">
                      {formatMoney((l.quantity - l.goodReturn - l.damageReturn) * priceOf(l))}
                    </td>
                    <td className="py-1 text-right">
                      <button
                        type="button"
                        aria-label="Remove item"
                        onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((x) => x.key !== l.key) : [newLine()]))}
                        className="p-1.5 text-slate-400 hover:text-rose-600"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <button type="button" onClick={() => setLines((ls) => [...ls, newLine()])} className="inline-flex items-center gap-1.5 text-sm font-semibold text-blue-700 hover:text-blue-900">
            <Plus className="w-4 h-4" /> Add item
          </button>
          {!showReturns && (
            <button type="button" onClick={() => setShowReturns(true)} className="text-sm font-semibold text-slate-600 hover:text-slate-900">
              This bill has returns
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-end gap-3 border-t border-blue-200/70 pt-4">
          <div className="w-36">
            <label className={labelCls} htmlFor="daily-disc">Discount (Rs.)</label>
            <input
              id="daily-disc"
              inputMode="decimal"
              value={discount}
              placeholder={defaultDiscount ? defaultDiscount.toFixed(2) : '0'}
              onChange={(e) => /^\d*\.?\d{0,2}$/.test(e.target.value) && setDiscount(e.target.value)}
              className={`${inputCls} text-right tabular-nums`}
            />
          </div>
          {method === 'CREDIT' && (
            <div className="w-40">
              <label className={labelCls} htmlFor="daily-cash">Cash received now</label>
              <input
                id="daily-cash"
                inputMode="decimal"
                value={cash}
                placeholder="0"
                onChange={(e) => /^\d*\.?\d{0,2}$/.test(e.target.value) && setCash(e.target.value)}
                className={`${inputCls} text-right tabular-nums`}
              />
            </div>
          )}
          <div className="ml-auto text-right">
            <p className="text-xs text-slate-600">
              Bill total <strong className="text-slate-900 tabular-nums">{formatMoney(net)}</strong>
            </p>
            <p className="text-lg font-bold text-slate-900 tabular-nums">
              {method === 'CHEQUE' ? 'Cheque' : 'On credit'} {formatMoney(Math.max(0, net - cashPaid))}
            </p>
          </div>
          <button type="submit" disabled={saving} className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-xl disabled:opacity-50">
            {saving ? 'Saving...' : 'Save bill'}
          </button>
        </div>

        {error && <p role="alert" className="text-sm font-medium text-rose-700">{error}</p>}
        {savedMessage && <p role="status" className="text-sm font-medium text-emerald-700">{savedMessage}</p>}
      </form>

      <CustomerModal
        customer={null}
        isOpen={showNewCustomer}
        showOpeningBalance
        onClose={() => setShowNewCustomer(false)}
        onSaved={(c) => {
          setShowNewCustomer(false);
          if (c) {
            setAddedCustomer(c);
            setCustomerId(c.id);
          }
        }}
      />
    </>
  );
};
