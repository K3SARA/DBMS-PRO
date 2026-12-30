import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight, Download, Pencil, Plus, Printer, RefreshCw, Trash2 } from 'lucide-react';
import { AccountEntry, AccountEntryType, BalanceSheetData, BalanceSheetLine, BalanceSheetTotals } from '../types';
import { BalanceSheetService, SettingsService } from '../services/api';
import { useCurrency } from '../context/CurrencyContext';
import { useLiveRefresh } from '../hooks/useLiveRefresh';
import { AccountEntryModal, ENTRY_KINDS, settleLabel } from '../components/AccountEntryModal';
import { printReport, PrintTable } from '../utils/reportPrint';
import { localYmd } from '../utils/localDate';

interface BalanceSheetProps {
  isActive?: boolean;
  onNavigate: (tab: string) => void;
}

type Section = BalanceSheetLine['section'];
type Compare = 'none' | 'month' | 'year' | 'yearAgo';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SECTION_TITLES: Record<Section, string> = {
  currentAssets: 'Current assets', fixedAssets: 'Long-term assets', currentLiabilities: 'Due within 12 months', longTermLiabilities: 'Due after 12 months', equity: "Owner's equity"
};

/** Accounting style: brackets for minus, a dash for nothing */
const plain = (n: number | null | undefined) => {
  const v = Math.round((n || 0) * 100) / 100;
  if (!v) return '-';
  const text = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return v < 0 ? `(${text})` : text;
};
const day = (ymd: string) => new Date(`${ymd}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** The earlier date to compare with */
const compareDate = (kind: Compare, date: string, yearStartMonth: number): string | undefined => {
  const [y, m, d] = date.split('-').map(Number);
  if (kind === 'month') return localYmd(new Date(y, m - 1, 0));
  if (kind === 'year') return localYmd(new Date(m >= yearStartMonth ? y : y - 1, yearStartMonth - 1, 0));
  if (kind === 'yearAgo') return localYmd(new Date(y - 1, m - 1, Math.min(d, new Date(y - 1, m, 0).getDate())));
  return undefined;
};

const Amounts: React.FC<{ now: number; before?: number | null; className?: string }> = ({ now, before, className = '' }) => (
  <>
    <span className={`w-[6.6rem] sm:w-32 shrink-0 text-right tabular-nums ${className}`}>{plain(now)}</span>
    {before !== undefined && before !== null && <span className="w-[6.6rem] sm:w-32 shrink-0 text-right tabular-nums text-slate-500">{plain(before)}</span>}
  </>
);

const LineRow: React.FC<{ line: BalanceSheetLine }> = ({ line }) => {
  const [open, setOpen] = useState(false);
  const canOpen = line.details.length > 0 || !!line.note;
  return (
    <li>
      <button
        type="button" disabled={!canOpen} aria-expanded={canOpen ? open : undefined} onClick={() => setOpen(!open)}
        className={`w-full flex items-baseline gap-2 py-2 text-left text-sm text-slate-800 rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${canOpen ? 'hover:text-blue-800 cursor-pointer' : 'cursor-default'}`}
      >
        <span className="flex-1 min-w-0">
          {line.label}{canOpen && '\u00a0'}
          {canOpen && <ChevronRight className={`inline w-3.5 h-3.5 ml-0.5 -mr-4 -mt-0.5 text-slate-400 transition-transform ${open ? 'rotate-90' : ''}`} />}
        </span>
        <Amounts now={line.amount} before={line.previous} />
      </button>
      {open && (
        <div className="mb-2 pl-3 border-l-2 border-slate-200 text-[13px] text-slate-600">
          {line.note && <p className="py-1">{line.note}</p>}
          {line.details.length > 0 && (
            <ul className="max-h-60 overflow-y-auto">
              {line.details.map((d, i) => (
                <li key={i} className="flex gap-2 py-1"><span className="flex-1 min-w-0">{d.label}</span><span className="tabular-nums">{plain(d.amount)}</span>{line.previous !== null && <span className="w-[6.6rem] sm:w-32 shrink-0" />}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
};

export const BalanceSheet: React.FC<BalanceSheetProps> = ({ isActive = true, onNavigate }) => {
  const { formatMoney, currencyConfig } = useCurrency();
  const [date, setDate] = useState(() => localYmd());
  const [compare, setCompare] = useState<Compare>('none');
  const [yearStartMonth, setYearStartMonth] = useState(4);
  const [data, setData] = useState<BalanceSheetData | null>(null);
  const [entries, setEntries] = useState<AccountEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [modal, setModal] = useState<{ entry?: AccountEntry; parent?: AccountEntry; type?: Exclude<AccountEntryType, 'SETTLE'> } | null>(null);
  const request = useRef(0);

  const load = useCallback(async () => {
    const id = ++request.current;
    setLoading(true);
    try {
      const [sheet, list] = await Promise.all([BalanceSheetService.get(date, compareDate(compare, date, yearStartMonth)), BalanceSheetService.getEntries()]);
      if (id !== request.current) return; // a newer date was chosen meanwhile
      setData(sheet);
      setEntries(list);
      setYearStartMonth(sheet.yearStartMonth);
      setError(null);
    } catch (err: any) {
      if (id === request.current) setError(err.response?.data?.error || 'Could not load the balance sheet. Check that the server is running.');
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [date, compare, yearStartMonth]);
  useEffect(() => { if (isActive) load(); }, [load]); // eslint-disable-line react-hooks/exhaustive-deps
  useLiveRefresh(load, { isActive, pollInterval: 0 });

  const closeModal = useCallback(() => setModal(null), []);
  const saveYearStart = async (month: number) => {
    try {
      await SettingsService.update({ financialYearStartMonth: month });
      setYearStartMonth(month);
    } catch {
      setError('Could not save the financial year. Try again.');
    }
  };
  const remove = async (e: AccountEntry) => {
    const linked = entries.some((x) => x.parentId === e.id);
    if (!window.confirm(`Delete "${e.name}"${linked ? ' and the payments or sale recorded on it' : ''}?`)) return;
    try {
      await BalanceSheetService.deleteEntry(e.id);
    } catch {
      setError('Could not delete the entry. Try again.');
    }
  };

  const before = data?.previousTotals;
  const linesOf = (s: Section) => data?.lines.filter((l) => l.section === s) || [];
  const ownerTotal = (t: BalanceSheetTotals) => t.liabilities + t.equity;

  const printSheet = () => {
    if (!data) return;
    const rows: PrintTable['rows'] = [];
    const rowStyles: NonNullable<PrintTable['rowStyles']> = [];
    const row = (style: (typeof rowStyles)[number], label: string, now?: number, then?: number | null) => {
      rowStyles.push(style);
      rows.push([label, now === undefined ? '' : plain(now), ...(before ? [now === undefined ? '' : plain(then)] : [])]);
    };
    const section = (s: Section) => {
      if (!linesOf(s).length) return;
      row('heading', SECTION_TITLES[s]);
      linesOf(s).forEach((l) => row(null, l.label, l.amount, l.previous));
      row('subtotal', `Total ${SECTION_TITLES[s].toLowerCase()}`, data.totals[s], before?.[s]);
    };
    section('currentAssets');
    section('fixedAssets');
    row('grand', 'Total assets', data.totals.assets, before?.assets);
    section('currentLiabilities');
    section('longTermLiabilities');
    section('equity');
    row('grand', 'Total liabilities and equity', ownerTotal(data.totals), before && ownerTotal(before));
    printReport({
      title: 'Balance Sheet',
      subtitle: `As at ${day(data.date)}`,
      jobName: `Balance Sheet ${data.date}`,
      tables: [
        {
          columns: [{ label: `Amounts in ${currencyConfig.symbol}` }, { label: day(data.date), align: 'right' }, ...(before ? [{ label: day(data.compareDate!), align: 'right' as const }] : [])],
          rows, rowStyles
        },
        ...(data.assets.length ? [{
          title: 'Long-term assets in detail',
          columns: [{ label: 'Asset' }, { label: 'Kind' }, { label: 'Bought' }, { label: 'Cost', align: 'right' as const }, { label: 'Depreciation', align: 'right' as const }, { label: 'Value', align: 'right' as const }],
          rows: data.assets.map((a) => [a.name, a.category, day(a.date), plain(a.cost), plain(a.depreciation), plain(a.value)])
        }] : [])
      ],
      signatures: ['Prepared by', 'Approved by', 'Date']
    });
  };

  const exportCsv = () => {
    if (!data) return;
    const rows: (string | number)[][] = [['Balance Sheet'], ['As at', data.date], ['Currency', currencyConfig.code], [], ['', data.date, ...(before ? [data.compareDate!] : [])]];
    const row = (label: string, now: number, then?: number | null) => rows.push([label, now, ...(before ? [then || 0] : [])]);
    const section = (s: Section) => {
      if (!linesOf(s).length) return;
      rows.push([], [SECTION_TITLES[s]]);
      linesOf(s).forEach((l) => row(l.label, l.amount, l.previous));
      row(`Total ${SECTION_TITLES[s].toLowerCase()}`, data.totals[s], before?.[s]);
    };
    (['currentAssets', 'fixedAssets'] as Section[]).forEach(section);
    row('TOTAL ASSETS', data.totals.assets, before?.assets);
    (['currentLiabilities', 'longTermLiabilities', 'equity'] as Section[]).forEach(section);
    row('TOTAL LIABILITIES AND EQUITY', Math.round(ownerTotal(data.totals) * 100) / 100, before && Math.round(ownerTotal(before) * 100) / 100);
    // A leading = + - or @ in a typed name would run as a formula in Excel
    const cell = (v: string | number) => (typeof v === 'number' ? String(v) : `"${v.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"`);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob(['\ufeff' + rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    link.download = `Balance_Sheet_${data.date}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  const renderSection = (s: Section, alwaysTotal = true) => {
    const lines = linesOf(s);
    if (!data || lines.length === 0) return null;
    return (
      <div key={s}>
        <h3 className="text-sm font-bold text-slate-900 mb-1">{SECTION_TITLES[s]}</h3>
        <ul>{lines.map((l) => <LineRow key={l.key} line={l} />)}</ul>
        {alwaysTotal && (
          <p className="flex items-baseline gap-2 pt-2 mt-1 border-t border-slate-200 text-sm font-semibold text-slate-900">
            <span className="flex-1">Total</span>
            <Amounts now={data.totals[s]} before={before ? before[s] : undefined} />
          </p>
        )}
      </div>
    );
  };
  const grandTotal = (label: string, now: number, then?: number) => (
    <p className="flex items-baseline gap-2 mt-auto pt-3 border-t-2 border-slate-900 text-[15px] font-bold text-slate-900">
      <span className="flex-1">{label}</span>
      <Amounts now={now} before={then} />
    </p>
  );
  const columnHead = (title: string) => data && (
    <div className="flex items-baseline gap-2 pb-3 border-b border-slate-200">
      <h2 className="flex-1 text-lg font-bold text-slate-900">{title}</h2>
      {before && <><span className="w-[6.6rem] sm:w-32 text-right text-xs font-semibold text-slate-600">{day(data.date)}</span><span className="w-[6.6rem] sm:w-32 text-right text-xs font-semibold text-slate-500">{day(data.compareDate!)}</span></>}
    </div>
  );

  const t = data?.totals;
  const quick = data && t ? t.currentAssets - data.lines.filter((l) => ['stock', 'prepaid'].includes(l.key)).reduce((s, l) => s + l.amount, 0) : 0;
  const ratio = (a: number, b: number) => (b > 0 ? (a / b).toFixed(2) : '-');
  const missing = data ? [data.missing.cash && 'cash in hand', data.missing.bank && 'bank balance'].filter(Boolean).join(' and ') : '';
  const secondaryBtn = 'inline-flex items-center gap-1.5 px-3.5 py-2.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-sm font-semibold rounded-xl disabled:opacity-50';
  const fieldCls = 'h-10 bg-white border border-slate-300 rounded-xl px-3 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500';

  const entryTitle = (e: AccountEntry) => {
    if (e.type !== 'SETTLE') return ENTRY_KINDS[e.type].label;
    const parent = entries.find((p) => p.id === e.parentId);
    return parent?.type === 'ASSET' ? 'Sold or written off' : parent?.type === 'OTHER_ASSET' ? 'Money received' : 'Payment';
  };
  const openAmount = (e: AccountEntry) => {
    const linked = entries.filter((x) => x.parentId === e.id);
    if (e.type === 'ASSET') return linked.length ? 0 : 1;
    return ['LOAN', 'OTHER_ASSET', 'OTHER_LIABILITY'].includes(e.type) ? Math.round((e.amount - linked.reduce((s, x) => s + x.amount, 0)) * 100) / 100 : 0;
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-[1400px]">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-slate-200/80 pb-5">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#1D1D1F]">Balance Sheet</h1>
          <p className="text-sm text-slate-600 mt-0.5">What the business owns, what it owes, and what is left for the owner.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={exportCsv} disabled={!data} className={secondaryBtn}><Download className="w-4 h-4" /> Export</button>
          <button onClick={printSheet} disabled={!data} className={secondaryBtn}><Printer className="w-4 h-4" /> Print</button>
          <button onClick={() => setModal({})} className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-xl"><Plus className="w-4 h-4" /> Add entry</button>
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <div>
          <label htmlFor="bs-date" className="text-xs font-semibold text-slate-600 block mb-1">As at</label>
          <input id="bs-date" type="date" value={date} max={localYmd()} onChange={(e) => e.target.value && e.target.value <= localYmd() && setDate(e.target.value)} className={fieldCls} />
        </div>
        <div>
          <label htmlFor="bs-compare" className="text-xs font-semibold text-slate-600 block mb-1">Compare with</label>
          <select id="bs-compare" value={compare} onChange={(e) => setCompare(e.target.value as Compare)} className={fieldCls}>
            <option value="none">Nothing</option>
            <option value="month">End of last month</option>
            <option value="year">End of last financial year</option>
            <option value="yearAgo">Same day last year</option>
          </select>
        </div>
        <div>
          <label htmlFor="bs-year" className="text-xs font-semibold text-slate-600 block mb-1">Financial year starts</label>
          <select id="bs-year" value={yearStartMonth} onChange={(e) => saveYearStart(Number(e.target.value))} className={fieldCls}>
            {MONTHS.map((m, i) => <option key={m} value={i + 1}>1 {m}</option>)}
          </select>
        </div>
        {loading && <RefreshCw className="w-4 h-4 mb-3 animate-spin text-slate-500" aria-label="Loading" />}
      </div>

      {error && <p role="alert" className="text-sm font-medium text-rose-700">{error}</p>}

      {data && (missing || data.cashNegative) && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-sm font-medium text-amber-950">
            {missing
              ? `Enter your ${missing} once to make this sheet correct. Until then the app counts only the money recorded in it.`
              : 'Cash in hand is below zero. Count the cash and enter the balance, or record the bank withdrawal that is missing.'}
          </p>
          <button onClick={() => setModal({ type: 'BALANCE' })} className="px-4 py-2 bg-white border border-amber-300 hover:bg-amber-100 text-amber-950 text-sm font-semibold rounded-xl self-start sm:self-auto shrink-0">Enter balance</button>
        </div>
      )}

      {data && t && (
        <>
          <section aria-label="Balance sheet" className={`bg-white border border-slate-200/80 rounded-2xl p-5 sm:p-8 transition-opacity ${loading ? 'opacity-60' : ''}`}>
            <p className="text-sm text-slate-600 mb-5">As at <strong className="text-slate-900">{day(data.date)}</strong>. Amounts in {currencyConfig.symbol}</p>
            <div className={`grid grid-cols-1 gap-x-14 gap-y-10 ${before ? 'xl:grid-cols-2' : 'lg:grid-cols-2'}`}>
              <div className="flex flex-col gap-6">
                {columnHead('Assets')}
                {renderSection('currentAssets')}
                {renderSection('fixedAssets')}
                {grandTotal('Total assets', t.assets, before?.assets)}
              </div>
              <div className="flex flex-col gap-6">
                {columnHead('Liabilities and equity')}
                {renderSection('currentLiabilities')}
                {renderSection('longTermLiabilities')}
                {renderSection('equity')}
                {grandTotal('Total liabilities and equity', ownerTotal(t), before ? ownerTotal(before) : undefined)}
              </div>
            </div>
          </section>

          <dl className="bg-white border border-slate-200/80 rounded-2xl grid grid-cols-2 lg:grid-cols-4">
            {[
              { label: 'Working capital', value: formatMoney(t.currentAssets - t.currentLiabilities), note: 'Current assets less debts due within 12 months' },
              { label: 'Current ratio', value: ratio(t.currentAssets, t.currentLiabilities), note: 'Current assets for each 1.00 due within 12 months' },
              { label: 'Quick ratio', value: ratio(quick, t.currentLiabilities), note: 'The same, without stock and advance payments' },
              { label: 'Debt to equity', value: ratio(t.liabilities, t.equity), note: "Debt for each 1.00 of the owner's equity" }
            ].map((s) => (
              <div key={s.label} className="p-4 sm:p-5">
                <dt className="text-sm font-semibold text-slate-600">{s.label}</dt>
                <dd className="text-xl font-bold text-slate-900 tabular-nums mt-1">{s.value}</dd>
                <dd className="text-xs text-slate-500 mt-1">{s.note}</dd>
              </div>
            ))}
          </dl>

          <section className="bg-white border border-slate-200/80 rounded-2xl p-5 sm:p-6">
            <h2 className="text-lg font-bold text-slate-900">Your entries</h2>
            {entries.length === 0 ? (
              <p className="text-sm text-slate-600 mt-2">Nothing entered yet. Add your cash and bank balance, then vehicles, equipment, loans and the owner's money. Everything else comes from the app.</p>
            ) : (
              <ul className="divide-y divide-slate-100 mt-2">
                {entries.map((e) => {
                  const open = openAmount(e);
                  const canSettle = open > 0;
                  return (
                    <li key={e.id} className="py-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm">
                      <div className="flex-1 min-w-[11rem]">
                        <p className="font-semibold text-slate-900">{e.name}</p>
                        <p className="text-xs text-slate-600">
                          {[entryTitle(e), day(localYmd(e.date)), canSettle && e.type !== 'ASSET' && open < e.amount && `${plain(open)} still open`, e.notes].filter(Boolean).join(' · ')}
                        </p>
                      </div>
                      <span className="font-semibold tabular-nums text-slate-900">{plain(e.amount)}</span>
                      <span className="flex items-center gap-1 ml-auto">
                        {canSettle && <button onClick={() => setModal({ parent: e })} className="px-2.5 py-1.5 text-sm font-semibold text-blue-700 hover:bg-blue-50 rounded-lg">{settleLabel(e.type)}</button>}
                        <button onClick={() => setModal({ entry: e, parent: entries.find((p) => p.id === e.parentId) })} aria-label={`Change ${e.name}`} title="Change" className="p-2 text-slate-500 hover:text-blue-700"><Pencil className="w-4 h-4" /></button>
                        <button onClick={() => remove(e)} aria-label={`Delete ${e.name}`} title="Delete" className="p-2 text-slate-500 hover:text-rose-700"><Trash2 className="w-4 h-4" /></button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <details className="text-sm text-slate-600 group">
            <summary className="cursor-pointer font-semibold text-slate-800">How this is worked out</summary>
            <ul className="list-disc pl-5 mt-2 space-y-1.5 max-w-3xl">
              <li>Customers, suppliers, stock, cheques and profit come from the app. Cash and bank start from the balance you entered, then follow recorded sales, payments and expenses.</li>
              <li>Record rent, fuel, wages and other costs in <button onClick={() => onNavigate('expenses')} className="font-semibold text-blue-700 hover:underline">Expenses</button>. Without them the profit and cash shown here are too high.</li>
              <li>Stock is counted at today's cost price, also for earlier dates.{data.damagedAtCost > 0 && ` Damaged stock now in the store cost ${formatMoney(data.damagedAtCost)} and is counted as zero.`}</li>
              <li>The two sides always match because "Earlier profits and opening balances" takes up any difference. If that line changes a lot for no clear reason, check your entries.</li>
              <li>Earlier dates are worked out backwards from today's records. Payments to suppliers are dated only from this version on.</li>
              <li>Show this sheet to your accountant before using it for tax or a bank loan.</li>
            </ul>
          </details>
        </>
      )}

      {modal && <AccountEntryModal entry={modal.entry} parent={modal.parent} initialType={modal.type} onSaved={closeModal} onClose={closeModal} />}
    </div>
  );
};
