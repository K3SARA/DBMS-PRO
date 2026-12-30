import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Eye, Plus, Save, XCircle } from 'lucide-react';
import { Customer, DailyEntryData, DailyTotalRow, Order, Product } from '../types';
import { CustomerService, DailyEntryService, OrderService, ProductService } from '../services/api';
import { useCurrency } from '../context/CurrencyContext';
import { useLiveRefresh } from '../hooks/useLiveRefresh';
import { DailyBillForm } from '../components/DailyBillForm';
import { QtyInput } from '../components/QtyInput';
import { formatQty } from '../utils/weightUnits';
import { localYmd } from '../utils/localDate';

type Field = 'sold' | 'free' | 'good' | 'damage';
type Units = Record<Field, number>;
interface Entry extends Units { unitPrice: string }

const FIELDS: { id: Field; label: string }[] = [
  { id: 'sold', label: 'Total sold' },
  { id: 'free', label: 'Total free' },
  { id: 'good', label: 'Good returns' },
  { id: 'damage', label: 'Damaged returns' }
];
const none: Units = { sold: 0, free: 0, good: 0, damage: 0 };
const emptyEntry: Entry = { ...none, unitPrice: '' };
const round = (n: number, d = 100) => Math.round(n * d) / d;
const draftKey = (date: string) => `distributor_daily_cash_draft_${date}`;
// The server accepts bills up to 45 days back
const oldestDate = () => localYmd(Date.now() - 44 * 86400000);

interface DailyEntryProps {
  isActive?: boolean;
  date: string;
  onDateChange: (date: string) => void;
  onViewInvoice?: (order: Order) => void;
}

export const DailyEntry: React.FC<DailyEntryProps> = ({ isActive = true, date, onDateChange, onViewInvoice }) => {
  const { formatMoney } = useCurrency();
  const [products, setProducts] = useState<Product[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [data, setData] = useState<DailyEntryData | null>(null);
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [discount, setDiscount] = useState('');
  const [dirty, setDirty] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const dateRef = useRef(date);
  dateRef.current = date;

  const fillFrom = (d: DailyEntryData) => {
    const next: Record<string, Entry> = {};
    d.totals.forEach((r: DailyTotalRow) => {
      next[r.productId] = { sold: r.sold, free: r.free, good: r.good, damage: r.damage, unitPrice: r.unitPrice >= 0 ? String(r.unitPrice) : '' };
    });
    setEntries(next);
    setDiscount(d.cashBill?.discountAmount ? String(d.cashBill.discountAmount) : '');
  };

  const load = useCallback(async () => {
    const wanted = dateRef.current;
    try {
      const [day, productList, customerList] = await Promise.all([
        DailyEntryService.get(wanted), ProductService.getAll(), CustomerService.getAll()
      ]);
      if (wanted !== dateRef.current) return;
      setData(day);
      setProducts(productList.filter((p) => !p.isRawMaterial));
      setCustomers(customerList.filter((c) => c.code !== 'WALK-IN'));
      if (!dirtyRef.current) fillFrom(day);
    } catch (err: any) {
      if (wanted === dateRef.current) setError(err.response?.data?.error || 'Could not load this day. Check that the server is running.');
    }
  }, []);

  // Another day: start from its unsaved draft if there is one, otherwise from what was saved
  useEffect(() => {
    setData(null);
    setError(null);
    setMessage(null);
    setEntries({});
    setDiscount('');
    let hasDraft = false;
    try {
      const raw = localStorage.getItem(draftKey(date));
      if (raw) {
        const draft = JSON.parse(raw);
        setEntries(draft.entries || {});
        setDiscount(draft.discount || '');
        hasDraft = true;
      }
    } catch { /* ignore a broken draft */ }
    dirtyRef.current = hasDraft;
    setDirty(hasDraft);
    load();
  }, [date, load]);
  useLiveRefresh(load, { isActive, pollInterval: 60000 });

  // Keep typed totals if the app is closed or logs out before saving
  useEffect(() => {
    if (!dirty) return;
    try {
      localStorage.setItem(draftKey(date), JSON.stringify({ entries, discount }));
    } catch { /* storage full: the page still works */ }
    // Written on edits only; a date change loads its own draft above
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, discount, dirty]);

  const clearDraft = () => {
    localStorage.removeItem(draftKey(date));
    dirtyRef.current = false;
    setDirty(false);
  };

  const setEntry = (productId: string, patch: Partial<Entry>) => {
    setMessage(null);
    setDirty(true);
    setEntries((all) => ({ ...all, [productId]: { ...(all[productId] || emptyEntry), ...patch } }));
  };

  // Units already typed on the day's credit and cheque bills
  const billed = useMemo(() => {
    const map = new Map<string, Units>();
    const at = (id: string) => {
      if (!map.has(id)) map.set(id, { ...none });
      return map.get(id)!;
    };
    (data?.bills || []).forEach((o) => {
      o.items.forEach((i) => {
        at(i.productId).sold += i.quantity;
        at(i.productId).free += i.freeQuantity || 0;
      });
      (o.returns || []).forEach((r) => {
        at(r.productId)[r.returnType === 'RESALE' ? 'good' : 'damage'] += r.quantity;
      });
    });
    return map;
  }, [data]);

  const rows = useMemo(() => products.map((product) => {
    const entry = entries[product.id] || emptyEntry;
    const b = billed.get(product.id) || none;
    const cash = { ...none };
    FIELDS.forEach(({ id }) => { cash[id] = round(entry[id] - b[id], 1000); });
    const typed = parseFloat(entry.unitPrice);
    const price = Number.isFinite(typed) ? typed : product.unitPrice;
    return {
      product, entry, billed: b, cash, price,
      tooLow: FIELDS.filter(({ id }) => cash[id] < 0),
      amount: round(cash.sold * price) - round((cash.good + cash.damage) * price)
    };
  }), [products, entries, billed]);

  const problems = rows.filter((r) => r.tooLow.length > 0);
  const hasTotals = rows.some((r) => FIELDS.some(({ id }) => r.entry[id] > 0));
  const discountAmount = parseFloat(discount) || 0;
  const cashNet = round(rows.reduce((s, r) => s + r.amount, 0) - discountAmount);

  const bills = data?.bills || [];
  const creditTotal = bills.reduce((s, o) => s + (o.creditAtBilling || 0), 0);
  const chequeTotal = bills.filter((o) => o.paymentMethod === 'CHEQUE').reduce((s, o) => s + o.netTotal, 0);
  const cashOnBills = bills.reduce((s, o) => s + (o.cashAtBilling || 0), 0);
  // Until totals are typed there is no cash figure to show
  const cashSales = hasTotals ? cashNet : 0;

  const shown = rows.filter((r) => !search.trim() ||
    `${r.product.name} ${r.product.sku}`.toLowerCase().includes(search.trim().toLowerCase()));

  const save = async () => {
    setError(null);
    setMessage(null);
    setSaving(true);
    try {
      await DailyEntryService.saveCash(date, {
        discountAmount,
        rows: rows
          .filter((r) => FIELDS.some(({ id }) => r.entry[id] > 0))
          .map((r) => ({ productId: r.product.id, unitPrice: r.price, sold: r.entry.sold, free: r.entry.free, good: r.entry.good, damage: r.entry.damage }))
      });
      clearDraft();
      setMessage(`Cash sales of ${formatMoney(cashNet)} saved. Stock is updated.`);
      await load();
    } catch (err: any) {
      setError(err.response?.data?.error || err.message || 'Could not save the cash sales.');
    } finally {
      setSaving(false);
    }
  };

  const cancelBill = async (o: Order) => {
    if (!window.confirm(`Cancel the bill of ${o.customer.name} (${formatMoney(o.netTotal)})? Its stock and balance will be put back.`)) return;
    try {
      await OrderService.updateStatus(o.id, 'CANCELLED');
      await load();
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not cancel the bill.');
    }
  };

  // Enter moves down the same column, like a spreadsheet
  const moveDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const field = e.currentTarget.dataset.field;
    const all = Array.from(document.querySelectorAll<HTMLInputElement>(`#daily-cash-table input[data-field="${field}"]`));
    const next = all[all.indexOf(e.currentTarget) + (e.shiftKey ? -1 : 1)];
    next?.focus();
    next?.select();
  };

  const needsUpdate = !!data?.saved && data.outOfDate && !dirty;

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200/80 pb-5">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#1D1D1F]">Daily Entry</h1>
          <p className="text-slate-600 text-sm mt-1">Enter credit and cheque bills, then the day's item totals. The rest is saved as cash sales.</p>
        </div>
        <div>
          <label htmlFor="daily-date" className="text-xs font-semibold text-slate-600 block mb-1">Sales date</label>
          <input
            id="daily-date"
            type="date"
            value={date}
            min={oldestDate()}
            max={localYmd()}
            onChange={(e) => e.target.value && e.target.value >= oldestDate() && e.target.value <= localYmd() && onDateChange(e.target.value)}
            className="bg-white border border-slate-300 rounded-xl px-3 py-2 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
      </div>

      {/* Day summary */}
      <dl className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-slate-200/80 rounded-2xl divide-x divide-slate-100">
        {[
          { label: 'Cash', value: cashSales + cashOnBills, note: cashOnBills > 0 ? `Includes ${formatMoney(cashOnBills)} paid on credit bills` : 'Compare with the cash in hand' },
          { label: 'Credit', value: creditTotal, note: 'Added to customer balances' },
          { label: 'Cheque', value: chequeTotal, note: 'Added to Cheques' },
          { label: 'Total sales', value: cashSales + cashOnBills + creditTotal + chequeTotal, note: hasTotals ? 'After returns and discount' : 'Item totals not entered yet' }
        ].map((s) => (
          <div key={s.label} className="p-4 sm:p-5">
            <dt className="text-sm font-semibold text-slate-600">{s.label}</dt>
            <dd className="text-xl sm:text-2xl font-bold text-slate-900 tabular-nums mt-1">{formatMoney(s.value)}</dd>
            <dd className="text-xs text-slate-500 mt-1">{s.note}</dd>
          </div>
        ))}
      </dl>

      {/* Credit & cheque bills */}
      <section className="bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-6 space-y-4">
        <div data-tour="daily-bills" className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-slate-900">1. Credit and cheque bills</h2>
          {!showForm && (
            <button onClick={() => setShowForm(true)} className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-xl">
              <Plus className="w-4 h-4" /> Add bill
            </button>
          )}
        </div>

        {showForm && (
          <DailyBillForm key={date} date={date} customers={customers} products={products} onSaved={load} onClose={() => setShowForm(false)} />
        )}

        {bills.length === 0 ? (
          <p className="text-sm text-slate-500">No credit or cheque bills entered for this date.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-600 border-b border-slate-200">
                  <th className="font-semibold py-2">Bill</th>
                  <th className="font-semibold py-2">Customer</th>
                  <th className="font-semibold py-2">Type</th>
                  <th className="font-semibold py-2 text-right">Total</th>
                  <th className="font-semibold py-2 text-right">On credit</th>
                  <th className="w-24" />
                </tr>
              </thead>
              <tbody>
                {bills.map((o) => (
                  <tr key={o.id} className="border-b border-slate-100 last:border-0">
                    <td className="py-2.5 font-mono text-xs">{o.paperBillNumber || o.orderNumber}</td>
                    <td className="py-2.5 font-semibold text-slate-900">{o.customer.name}</td>
                    <td className="py-2.5 text-slate-700">
                      {o.paymentMethod === 'CHEQUE' ? `Cheque ${o.chequeNumber || ''}` : o.paymentMethod === 'CASH' ? 'Cash' : 'Credit'}
                    </td>
                    <td className="py-2.5 text-right tabular-nums">{formatMoney(o.netTotal)}</td>
                    <td className="py-2.5 text-right tabular-nums">{o.creditAtBilling ? formatMoney(o.creditAtBilling) : '-'}</td>
                    <td className="py-2.5 text-right whitespace-nowrap">
                      <button onClick={() => onViewInvoice?.(o)} aria-label={`View bill of ${o.customer.name}`} title="View or edit" className="p-1.5 text-slate-500 hover:text-blue-700">
                        <Eye className="w-4 h-4" />
                      </button>
                      <button onClick={() => cancelBill(o)} aria-label={`Cancel bill of ${o.customer.name}`} title="Cancel bill" className="p-1.5 text-slate-500 hover:text-rose-700">
                        <XCircle className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Item totals -> cash */}
      <section className="bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-6 space-y-4">
        <div data-tour="daily-totals" className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900">2. Item totals for the day</h2>
            <p className="text-sm text-slate-600 mt-0.5">
              Type the totals from the reps' app, including credit and cheque bills. Press Enter to go to the next item.
            </p>
          </div>
          <input
            type="search"
            aria-label="Find an item"
            placeholder="Find an item"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full sm:w-56 border border-slate-300 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        {needsUpdate && (
          <p role="alert" className="flex items-start gap-2 text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded-xl p-3">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
            The credit or cheque bills changed after the cash sales were saved. Check the totals below and save again.
          </p>
        )}

        <div className="overflow-x-auto">
          <table id="daily-cash-table" className="w-full min-w-[860px] text-sm">
            <thead>
              <tr className="text-right text-xs text-slate-600 border-b border-slate-200">
                <th className="font-semibold py-2 text-left">Item</th>
                <th className="font-semibold py-2 pl-2 w-24">Price</th>
                {FIELDS.map((f) => <th key={f.id} className="font-semibold py-2 pl-2 w-24">{f.label}</th>)}
                <th className="font-semibold py-2 pl-3 w-28">Credit + cheque</th>
                <th className="font-semibold py-2 pl-3 w-20">Cash qty</th>
                <th className="font-semibold py-2 pl-3 w-28">Cash amount</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.product.id} className={`border-b border-slate-100 ${r.tooLow.length ? 'bg-rose-50' : ''}`}>
                  <td className="py-1.5">
                    <span className="font-semibold text-slate-900">{r.product.name}</span>
                    <span className="block text-xs text-slate-500">In stock now: {formatQty(r.product.currentStock)} {r.product.unit}</span>
                    {r.tooLow.length > 0 && (
                      <span className="block text-xs font-medium text-rose-700">
                        {r.tooLow.map((f) => `${f.label} must be at least ${formatQty(r.billed[f.id])}`).join('. ')}
                      </span>
                    )}
                  </td>
                  <td className="py-1.5 pl-2">
                    <input
                      aria-label={`Price of ${r.product.name}`}
                      inputMode="decimal"
                      data-field="price"
                      onKeyDown={moveDown}
                      value={r.entry.unitPrice}
                      placeholder={String(r.product.unitPrice)}
                      onChange={(e) => /^\d*\.?\d{0,2}$/.test(e.target.value) && setEntry(r.product.id, { unitPrice: e.target.value })}
                      className="w-full border border-slate-200 rounded-lg px-2 py-1.5 text-right tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </td>
                  {FIELDS.map((f) => (
                    <td key={f.id} className="py-1.5 pl-2">
                      <QtyInput
                        aria-label={`${f.label} of ${r.product.name}`}
                        data-field={f.id}
                        onKeyDown={moveDown}
                        value={r.entry[f.id]}
                        unit={r.product.unit}
                        onValueChange={(q) => setEntry(r.product.id, { [f.id]: q })}
                        className={`w-full border rounded-lg px-2 py-1.5 text-right tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-500 ${f.id === 'sold' ? 'border-slate-400 font-semibold' : 'border-slate-200'}`}
                      />
                    </td>
                  ))}
                  <td className="py-1.5 pl-3 text-right tabular-nums text-slate-600">{r.billed.sold ? formatQty(r.billed.sold) : '-'}</td>
                  <td className="py-1.5 pl-3 text-right tabular-nums font-bold text-slate-900">
                    {FIELDS.some((f) => r.entry[f.id] > 0) ? formatQty(Math.max(0, r.cash.sold)) : '-'}
                  </td>
                  <td className="py-1.5 pl-3 text-right tabular-nums text-slate-900">{r.amount && !r.tooLow.length ? formatMoney(r.amount) : '-'}</td>
                </tr>
              ))}
              {shown.length === 0 && (
                <tr><td colSpan={9} className="py-6 text-center text-slate-500">{products.length ? 'No item matches your search.' : 'No items yet. Add them on the Stock page.'}</td></tr>
              )}
            </tbody>
          </table>
        </div>

        <div data-tour="daily-save" className="flex flex-wrap items-end gap-4 border-t border-slate-200 pt-4">
          <div className="w-44">
            <label htmlFor="cash-discount" className="text-xs font-semibold text-slate-600 block mb-1">Discount on cash bills (Rs.)</label>
            <input
              id="cash-discount"
              inputMode="decimal"
              value={discount}
              placeholder="0"
              onChange={(e) => {
                if (!/^\d*\.?\d{0,2}$/.test(e.target.value)) return;
                setDirty(true);
                setMessage(null);
                setDiscount(e.target.value);
              }}
              className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-sm text-right tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
          {data?.cashBill && (
            <button onClick={() => onViewInvoice?.(data.cashBill!)} className="text-sm font-semibold text-blue-700 hover:text-blue-900 py-2">
              View saved cash bill
            </button>
          )}
          {dirty && data && (
            <button
              onClick={() => { clearDraft(); setError(null); fillFrom(data); }}
              className="text-sm font-semibold text-slate-600 hover:text-slate-900 py-2"
            >
              Undo unsaved changes
            </button>
          )}
          <div className="ml-auto text-right">
            <p className="text-xs text-slate-600">Cash sales</p>
            <p className="text-xl font-bold text-slate-900 tabular-nums">{formatMoney(cashSales)}</p>
          </div>
          <button
            onClick={save}
            disabled={saving || !data || problems.length > 0 || (!hasTotals && !data.saved) || (hasTotals && cashNet < 0)}
            className="inline-flex items-center gap-2 px-6 py-3 bg-slate-900 hover:bg-black text-white text-sm font-semibold rounded-xl disabled:opacity-40"
          >
            <Save className="w-4 h-4" /> {saving ? 'Saving...' : data?.saved ? 'Save changes' : 'Save cash sales'}
          </button>
        </div>

        {problems.length > 0 && hasTotals && (
          <p className="text-sm text-rose-700">{problems.length} item{problems.length > 1 ? 's have' : ' has'} a total lower than the bills in step 1. Correct {problems.length > 1 ? 'them' : 'it'} to save.</p>
        )}
        {error && <p role="alert" className="text-sm font-medium text-rose-700 whitespace-pre-line">{error}</p>}
        {message && <p role="status" className="flex items-center gap-2 text-sm font-medium text-emerald-700"><CheckCircle2 className="w-4 h-4" /> {message}</p>}
      </section>
    </div>
  );
};
