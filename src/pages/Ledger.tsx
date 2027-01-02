import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft, CheckCircle2, ChevronLeft, ChevronRight, Download, Plus, Printer, RefreshCw } from 'lucide-react';
import { LedgerAccount, LedgerAccountData, LedgerChecks, LedgerFigures, LedgerJournal, LedgerSummary, Order } from '../types';
import { LedgerService, OrderService, SettingsService } from '../services/api';
import { useCurrency } from '../context/CurrencyContext';
import { useLiveRefresh } from '../hooks/useLiveRefresh';
import { AccountEntryModal } from '../components/AccountEntryModal';
import { printReport, PrintSummaryItem } from '../utils/reportPrint';
import { downloadCsv } from '../utils/csv';
import { localYmd } from '../utils/localDate';

interface LedgerProps {
  isActive?: boolean;
  onViewInvoice: (order: Order) => void;
}

type View = 'accounts' | 'customers' | 'suppliers' | 'stock' | 'journal';
type Period = 'today' | 'month' | 'lastMonth' | 'year' | 'all' | 'custom';
/** What is open on the page: an account, and maybe one person or item in it */
interface Open { account: string; party?: string; entries?: boolean }
type Data = { view: 'summary'; data: LedgerSummary } | { view: 'account'; data: LedgerAccountData; list: boolean } | { view: 'journal'; data: LedgerJournal };

interface Column { label: string; kind: 'text' | 'money' | 'balance' | 'qty' }
interface Row { cells: (string | number | null)[]; style?: 'heading' | 'subtotal' | 'grand'; note?: string; onOpen?: () => void }
interface Sheet { columns: Column[]; rows: Row[]; footer?: (string | number | null)[] }

const VIEWS: [View, string][] = [['accounts', 'All accounts'], ['customers', 'Customers'], ['suppliers', 'Suppliers'], ['stock', 'Stock'], ['journal', 'Day book']];
const PERIODS: [Period, string][] = [['today', 'Today'], ['month', 'This month'], ['lastMonth', 'Last month'], ['year', 'This financial year'], ['all', 'All dates'], ['custom', 'Choose dates']];
const GROUPS: Record<LedgerAccount['group'], string> = { asset: 'What the business owns', liability: 'What the business owes', equity: "Owner's side", income: 'Income', expense: 'Costs' };
const FIRST_DATE = '2000-01-01';

const number = (n: number, digits = 2) => Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits || 3 });
const day = (d: string) => new Date(/^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T12:00:00` : d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
const show = (value: string | number | null | undefined, kind: Column['kind']) => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (kind === 'qty') return value ? `${value < 0 ? '-' : ''}${number(value, 0)}` : '-';
  if (!value) return '-';
  return kind === 'balance' ? `${number(value)} ${value > 0 ? 'Dr' : 'Cr'}` : `${value < 0 ? '-' : ''}${number(value)}`;
};

const periodDates = (period: Period, yearMonth: number): [string, string] => {
  const now = new Date();
  const [y, m] = [now.getFullYear(), now.getMonth()];
  if (period === 'today') return [localYmd(now), localYmd(now)];
  if (period === 'lastMonth') return [localYmd(new Date(y, m - 1, 1)), localYmd(new Date(y, m, 0))];
  if (period === 'year') return [localYmd(new Date(m + 1 >= yearMonth ? y : y - 1, yearMonth - 1, 1)), localYmd(now)];
  if (period === 'all') return [FIRST_DATE, localYmd(now)];
  return [localYmd(new Date(y, m, 1)), localYmd(now)];
};

const SheetTable: React.FC<{ sheet: Sheet; label: string }> = ({ sheet, label }) => (
  <div className="overflow-x-auto">
    <table className="w-full text-sm text-slate-800" aria-label={label}>
      <thead>
        <tr className="border-b border-slate-300 text-slate-600">
          {sheet.columns.map((c, i) => <th key={i} scope="col" className={`py-2.5 px-3 first:pl-0 last:pr-0 font-semibold whitespace-nowrap ${c.kind === 'text' ? 'text-left' : 'text-right'}`}>{c.label}</th>)}
        </tr>
      </thead>
      <tbody>
        {sheet.rows.map((r, n) => (
          <tr key={n} className={r.style === 'heading' ? 'font-bold text-slate-900' : r.style ? 'font-semibold text-slate-900 border-t border-slate-200' : `border-t border-slate-100 ${r.onOpen ? 'hover:bg-slate-50' : ''}`}>
            {r.cells.map((cell, i) => {
              const c = sheet.columns[i];
              const text = show(cell, c.kind);
              const opens = r.onOpen && c.kind === 'text' && text && !r.cells.slice(0, i).some((x, k) => sheet.columns[k].kind === 'text' && sheet.columns[k].label !== 'Date' && x);
              return (
                <td key={i} className={`px-3 first:pl-0 last:pr-0 align-baseline ${r.style === 'heading' ? 'pt-5 pb-1.5' : 'py-2'} ${c.kind === 'text' ? (c.label === 'Date' ? 'whitespace-nowrap' : 'min-w-[10rem]') : 'text-right tabular-nums whitespace-nowrap'}`}>
                  {opens && c.label !== 'Date'
                    ? <button type="button" onClick={r.onOpen} className="text-left text-blue-700 hover:underline rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">{text}</button>
                    : text}
                  {r.note && c.kind === 'text' && c.label !== 'Date' && !r.cells.slice(0, i).some((x, k) => sheet.columns[k].label !== 'Date' && x) && <span className="block text-xs text-slate-500">{r.note}</span>}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
      {sheet.footer && (
        <tfoot>
          <tr className="border-t-2 border-slate-900 font-bold text-slate-900">
            {sheet.footer.map((cell, i) => <td key={i} className={`py-2.5 px-3 first:pl-0 last:pr-0 ${sheet.columns[i].kind === 'text' ? '' : 'text-right tabular-nums whitespace-nowrap'}`}>{show(cell, sheet.columns[i].kind)}</td>)}
          </tr>
        </tfoot>
      )}
    </table>
  </div>
);

/** One line that says what a balance means */
const meaning = (account: LedgerAccount, closing: number, party: boolean): string => {
  if (!closing) return 'Nothing is open.';
  if (account.id === 'customers') return closing > 0 ? (party ? 'This customer owes you this amount.' : 'Customers owe you this amount in total.') : 'Paid in advance. You owe this to the customer.';
  if (account.id === 'suppliers') return closing < 0 ? (party ? 'You owe this supplier this amount.' : 'You owe suppliers this amount in total.') : 'Paid in advance. The supplier owes you this.';
  return '';
};

export const Ledger: React.FC<LedgerProps> = ({ isActive = true, onViewInvoice }) => {
  const { formatMoney, currencyConfig } = useCurrency();
  const [view, setView] = useState<View>('accounts');
  const [open, setOpen] = useState<Open | null>(null);
  const [period, setPeriod] = useState<Period>('month');
  const [yearMonth, setYearMonth] = useState(4);
  const [[from, to], setDates] = useState<[string, string]>(() => periodDates('month', 4));
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState(''); // search of the day book, sent when typing stops
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Data | null>(null);
  const [checks, setChecks] = useState<LedgerChecks | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState(false);
  const request = useRef(0);

  useEffect(() => {
    if (!isActive) return;
    SettingsService.get().then((s) => setYearMonth(s.financialYearStartMonth || 4)).catch(() => { /* April stays */ });
  }, [isActive]);
  useEffect(() => { if (period !== 'custom') setDates(periodDates(period, yearMonth)); }, [period, yearMonth]);
  useEffect(() => {
    const timer = setTimeout(() => { setQuery(search.trim()); setPage(1); }, 350);
    return () => clearTimeout(timer);
  }, [search]);

  const target: Open | null = open || (view === 'customers' || view === 'suppliers' || view === 'stock' ? { account: view } : null);
  const { account: accountId, party, entries: showEntries } = target || {};
  const journalQuery = view === 'journal' && !open ? query : '';

  const fetchView = useCallback(async (all?: boolean): Promise<Data> => {
    const range = { from, to, page, all: all ? '1' : undefined };
    if (accountId) {
      // Customers, suppliers and items are listed by name first; their entries open from there
      const data = await LedgerService.getAccount(accountId, { ...range, party, view: party || showEntries ? undefined : 'auto' });
      return { view: 'account', data, list: !party && !showEntries && !!data.account.parties };
    }
    if (view === 'journal') return { view: 'journal', data: await LedgerService.getJournal({ ...range, search: journalQuery || undefined }) };
    return { view: 'summary', data: await LedgerService.get(from, to) };
  }, [accountId, party, showEntries, view, from, to, page, journalQuery]);

  const load = useCallback(async () => {
    const id = ++request.current;
    setLoading(true);
    try {
      const next = await fetchView();
      if (id !== request.current) return; // something else was chosen meanwhile
      setResult(next);
      setError(null);
      if (next.view === 'summary') {
        const found = await LedgerService.getChecks(to);
        if (id === request.current) setChecks(found);
      }
    } catch (err: any) {
      if (id === request.current) setError(err.response?.data?.error || 'Could not load the ledger. Check that the server is running.');
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [fetchView, to]);
  useEffect(() => { if (isActive) load(); }, [load]); // eslint-disable-line react-hooks/exhaustive-deps
  useLiveRefresh(load, { isActive, pollInterval: 0 });

  const go = (next: Open | null) => { setOpen(next); setSearch(''); setQuery(''); setPage(1); setResult(null); };
  const changeView = (next: View) => { setView(next); go(null); };
  const changePeriod = (next: Period) => { setPeriod(next); setPage(1); };
  const changeDate = (next: [string, string]) => {
    if (!next[0] || !next[1] || next[1] > localYmd()) return;
    setDates(next[0] > next[1] ? [next[1], next[1]] : next);
    setPage(1);
  };
  const openBill = (orderId: string) => OrderService.getById(orderId).then(onViewInvoice).catch(() => setError('Could not open this bill. Try again.'));

  // ---------------------------------------------------------------- the table of what is open; also used to print and export
  const figures = (f: LedgerFigures) => [f.opening, f.debit, f.credit, f.closing];
  const sheetOf = (r: Data): Sheet => {
    const money: Column[] = [{ label: 'Opening', kind: 'balance' }, { label: 'Debit', kind: 'money' }, { label: 'Credit', kind: 'money' }, { label: 'Closing', kind: 'balance' }];
    if (r.view === 'summary') {
      const rows: Row[] = [];
      (Object.keys(GROUPS) as LedgerAccount['group'][]).forEach((g) => {
        const list = r.data.accounts.filter((a) => a.group === g);
        if (!list.length) return;
        rows.push({ style: 'heading', cells: [GROUPS[g], null, null, null, null] });
        list.forEach((a) => rows.push({ cells: [a.name, ...figures(a)], onOpen: () => go({ account: a.id }) }));
      });
      const t = r.data.totals;
      rows.push({ style: 'subtotal', cells: ['Total of debit balances (Dr)', t.openingDebit, null, null, t.closingDebit] }, { style: 'subtotal', cells: ['Total of credit balances (Cr)', -t.openingCredit, null, null, -t.closingCredit] });
      return { columns: [{ label: 'Account', kind: 'text' }, ...money], rows, footer: ['Total movement', null, t.debit, t.credit, null] };
    }
    if (r.view === 'journal') {
      return {
        columns: [{ label: 'Date', kind: 'text' }, { label: 'Entry', kind: 'text' }, { label: 'Number', kind: 'text' }, { label: 'Debit', kind: 'money' }, { label: 'Credit', kind: 'money' }],
        rows: r.data.entries.flatMap((e): Row[] => [
          { style: 'heading', cells: [day(e.date), `${e.kind}: ${e.text}`, e.ref, null, null], onOpen: e.orderId ? () => openBill(e.orderId!) : undefined },
          ...e.lines.map((l) => ({ cells: ['', `${l.name}${l.party ? `, ${l.party}` : ''}`, '', l.debit || null, l.credit || null] }))
        ]),
        footer: ['Total', r.data.pages > 1 ? 'All pages' : '', '', r.data.amount, r.data.amount]
      };
    }
    const d = r.data;
    const stock = d.account.id === 'stock';
    if (r.list) {
      const word = search.trim().toLowerCase();
      const rows = d.parties.filter((p) => !word || `${p.name} ${p.code || ''} ${p.phone || ''}`.toLowerCase().includes(word));
      const sum = (k: 'opening' | 'debit' | 'credit' | 'closing') => Math.round(rows.reduce((s, p) => s + p[k], 0) * 100) / 100;
      const name: Column = { label: d.account.parties!, kind: 'text' };
      const toRow = (cells: (p: (typeof rows)[number]) => Row['cells']) => rows.map((p): Row => ({ cells: cells(p), note: p.code, onOpen: () => go({ account: d.account.id, party: p.id }) }));
      return stock ? {
        columns: [name, { label: 'Opening units', kind: 'qty' }, { label: 'In', kind: 'qty' }, { label: 'Out', kind: 'qty' }, { label: 'Closing units', kind: 'qty' }, { label: 'Value at cost', kind: 'money' }],
        rows: toRow((p) => [`${p.name}${p.unit ? ` (${p.unit})` : ''}`, p.openingQty, p.qtyIn, p.qtyOut, p.closingQty, p.closing]),
        footer: ['Total', null, null, null, null, sum('closing')]
      } : { columns: [name, ...money], rows: toRow((p) => [p.name, ...figures(p)]), footer: ['Total', sum('opening'), sum('debit'), sum('credit'), sum('closing')] };
    }
    const withName = !!d.account.parties && !d.party;
    const item = stock && !!d.party;
    const names = (v: string) => (withName ? [v] : []);
    const first = d.page === 1;
    const openingRow: Row = { style: 'subtotal', cells: [day(d.from), 'Opening balance', '', ...names(''), ...(item ? [null, null, d.openingQty, d.opening] : [null, null, d.opening])] };
    return {
      columns: [
        { label: 'Date', kind: 'text' }, { label: 'Details', kind: 'text' }, { label: 'Number', kind: 'text' }, ...(withName ? [{ label: d.account.parties!, kind: 'text' } as Column] : []),
        ...((item ? [{ label: 'In', kind: 'qty' }, { label: 'Out', kind: 'qty' }, { label: 'Units left', kind: 'qty' }, { label: 'Value at cost', kind: 'money' }]
          : [{ label: 'Debit', kind: 'money' }, { label: 'Credit', kind: 'money' }, { label: 'Balance', kind: 'balance' }]) as Column[])
      ],
      rows: [
        ...(first ? [openingRow] : []),
        ...d.lines.map((l): Row => ({
          cells: [day(l.date), l.text, l.ref, ...names(l.party || ''), ...(item ? [l.qty > 0 ? l.qty : null, l.qty < 0 ? -l.qty : null, l.balanceQty, l.balance] : [l.debit || null, l.credit || null, l.balance])],
          note: l.text.toLowerCase().startsWith(l.kind.toLowerCase()) ? undefined : l.kind, onOpen: l.orderId ? () => openBill(l.orderId!) : undefined
        }))
      ],
      footer: ['Closing', d.pages > 1 ? 'All pages' : '', '', ...names(''), ...(item ? [d.qtyIn, d.qtyOut, d.closingQty, d.closing] : [d.debit, d.credit, d.closing])]
    };
  };

  const titleOf = (r: Data) => r.view === 'summary' ? 'Trial Balance' : r.view === 'journal' ? 'Day Book'
    : r.data.party ? `${r.data.account.id === 'customers' ? 'Customer Statement' : r.data.account.id === 'suppliers' ? 'Supplier Statement' : `${r.data.account.name} Ledger`}: ${r.data.party.name}` : `${r.data.account.name} Ledger`;
  const periodText = `${from === FIRST_DATE ? 'All dates up to' : `${day(from)} to`} ${day(to)}`;

  /** Prints or exports everything in the period, not only the page on screen */
  const output = async (kind: 'print' | 'csv') => {
    try {
      const r = await fetchView(true);
      const sheet = sheetOf(r);
      const title = titleOf(r);
      const file = `${title.replace(/[^\p{L}\p{M}\p{N}]+/gu, '_')}_${from === FIRST_DATE ? 'all' : from}_${to}`;
      if (kind === 'csv') {
        downloadCsv(`${file}.csv`, [[title], ['From', from === FIRST_DATE ? 'First record' : from], ['To', to], ['Currency', currencyConfig.code], ['Balances: plus is Dr, minus is Cr'], [],
          sheet.columns.map((c) => c.label), ...sheet.rows.map((x) => x.cells), ...(sheet.footer ? [sheet.footer] : [])]);
        return;
      }
      const summary: PrintSummaryItem[] | undefined = r.view === 'account' && r.data.party && r.data.account.id !== 'stock' ? [
        { label: 'Opening balance', value: show(r.data.opening, 'balance') }, { label: 'Debit', value: show(r.data.debit, 'money') },
        { label: 'Credit', value: show(r.data.credit, 'money') }, { label: 'Closing balance', value: show(r.data.closing, 'balance') }
      ] : undefined;
      await printReport({
        title, subtitle: `${periodText}. Amounts in ${currencyConfig.symbol}`, jobName: file, summary,
        tables: [{
          columns: sheet.columns.map((c) => ({ label: c.label, align: c.kind === 'text' ? 'left' : 'right' })),
          rows: sheet.rows.map((x) => x.cells.map((v, i) => show(v, sheet.columns[i].kind))), rowStyles: sheet.rows.map((x) => x.style || null),
          footer: sheet.footer?.map((v, i) => show(v, sheet.columns[i].kind)),
          note: r.view === 'account' && r.data.party ? meaning(r.data.account, r.data.closing, true) || undefined : undefined
        }],
        signatures: r.view === 'summary' ? ['Prepared by', 'Approved by', 'Date'] : undefined
      });
    } catch {
      setError('Could not prepare the ledger. Try again.');
    }
  };

  // ---------------------------------------------------------------- screen
  const secondaryBtn = 'inline-flex items-center gap-1.5 px-3.5 py-2.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-sm font-semibold rounded-xl disabled:opacity-50';
  const fieldCls = 'h-10 bg-white border border-slate-300 rounded-xl px-3 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500';
  const account = result?.view === 'account' ? result.data : null;
  const isList = result?.view === 'account' && result.list;
  const sheet = result && sheetOf(result);
  const isEmpty = result?.view === 'summary' ? !result.data.accounts.length : result?.view === 'journal' ? !result.data.count : isList ? !sheet!.rows.length : false;
  const paging = result?.view === 'journal' ? result.data : account && !isList ? account : null;
  const problems = checks ? checks.rows.filter((r) => !r.ok).length + checks.unexplained.length + (Math.abs(checks.toCheck) > 0.005 ? 1 : 0) + (checks.debits !== checks.credits ? 1 : 0) : 0;
  const back = open && (() => {
    // From one person back to the list of names, from an account back to all accounts
    if (open.party || open.entries) go(view === open.account ? null : { account: open.account });
    else go(null);
  });

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-[1400px]">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-slate-200/80 pb-5">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#1D1D1F]">Ledger</h1>
          <p className="text-sm text-slate-600 mt-0.5">Every amount recorded in the app, by account, with a running balance.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => output('csv')} disabled={!result || isEmpty} className={secondaryBtn}><Download className="w-4 h-4" /> Export</button>
          <button onClick={() => output('print')} disabled={!result || isEmpty} className={secondaryBtn}><Printer className="w-4 h-4" /> Print</button>
          <button onClick={() => setAdding(true)} className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-xl"><Plus className="w-4 h-4" /> Add entry</button>
        </div>
      </div>

      <div className="flex flex-wrap gap-1" role="group" aria-label="Ledger">
        {VIEWS.map(([id, label]) => (
          <button key={id} type="button" aria-pressed={view === id} onClick={() => changeView(id)}
            className={`px-3.5 py-2 text-sm font-semibold rounded-xl ${view === id ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-200/70'}`}>{label}</button>
        ))}
      </div>

      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <div>
          <label htmlFor="lg-period" className="text-xs font-semibold text-slate-600 block mb-1">Period</label>
          <select id="lg-period" value={period} onChange={(e) => changePeriod(e.target.value as Period)} className={fieldCls}>
            {PERIODS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </div>
        {period === 'custom' ? (
          <>
            <div>
              <label htmlFor="lg-from" className="text-xs font-semibold text-slate-600 block mb-1">From</label>
              <input id="lg-from" type="date" value={from} max={to} onChange={(e) => changeDate([e.target.value, to])} className={fieldCls} />
            </div>
            <div>
              <label htmlFor="lg-to" className="text-xs font-semibold text-slate-600 block mb-1">To</label>
              <input id="lg-to" type="date" value={to} max={localYmd()} onChange={(e) => changeDate([from, e.target.value])} className={fieldCls} />
            </div>
          </>
        ) : <p className="text-sm text-slate-600 h-10 flex items-center">{periodText}</p>}
        {(isList || (view === 'journal' && !open)) && (
          <div className="flex-1 min-w-[12rem] max-w-sm">
            <label htmlFor="lg-search" className="text-xs font-semibold text-slate-600 block mb-1">Search</label>
            <input id="lg-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={view === 'journal' ? 'Name, bill number or kind' : 'Name, code or phone'} className={`${fieldCls} w-full font-normal`} />
          </div>
        )}
        {loading && <RefreshCw className="w-4 h-4 mb-3 animate-spin text-slate-500" aria-label="Loading" />}
      </div>

      {error && <p role="alert" className="text-sm font-medium text-rose-700">{error}</p>}

      {result?.view === 'summary' && checks && (
        <details className={`border rounded-2xl p-4 text-sm ${problems ? 'bg-amber-50 border-amber-200 text-amber-950' : 'bg-emerald-50 border-emerald-200 text-emerald-950'}`}>
          <summary className="cursor-pointer font-semibold">
            {problems ? <AlertTriangle className="inline w-4 h-4 mr-1.5 -mt-0.5" /> : <CheckCircle2 className="inline w-4 h-4 mr-1.5 -mt-0.5" />}
            {problems ? `${problems} ${problems === 1 ? 'thing needs' : 'things need'} checking. Open to see.` : 'The ledger balances and agrees with the balance sheet.'}
          </summary>
          <div className="mt-3 space-y-4 text-slate-800">
            {checks.unexplained.length > 0 && (
              <div>
                <p>These balances are not explained by any bill, payment or opening balance. They are included as opening balances. Compare them with your own books.</p>
                <ul className="mt-1.5 max-h-48 overflow-y-auto">
                  {checks.unexplained.map((u, i) => <li key={i} className="flex gap-4 py-0.5 max-w-xl"><span className="flex-1">{u.name} ({u.kind})</span><span className="tabular-nums">{show(u.amount, 'money')}</span></li>)}
                </ul>
              </div>
            )}
            {Math.abs(checks.toCheck) > 0.005 && <p>{formatMoney(Math.abs(checks.toCheck))} could not be matched. Open the account "Differences to check" to see where it comes from.</p>}
            <p>All debits: {show(checks.debits, 'money')}. All credits: {show(checks.credits, 'money')}. {checks.debits === checks.credits ? 'They are equal, as they must be.' : 'They must be equal.'}</p>
            <SheetTable label="Ledger compared with the balance sheet" sheet={{
              columns: [{ label: `On ${day(checks.to)}`, kind: 'text' }, { label: 'Ledger', kind: 'balance' }, { label: 'Balance sheet', kind: 'balance' }, { label: 'Result', kind: 'text' }],
              rows: checks.rows.map((r) => ({ cells: [r.label, r.ledger, r.sheet, r.ok ? 'Same' : 'Different'] }))
            }} />
          </div>
        </details>
      )}

      {!result && loading && <p className="text-sm text-slate-600">Loading the ledger...</p>}
      {result && sheet && (
        <section aria-label={titleOf(result)} className={`bg-white border border-slate-200/80 rounded-2xl p-5 sm:p-6 transition-opacity ${loading ? 'opacity-60' : ''}`}>
          {back && <button type="button" onClick={back} className="inline-flex items-center gap-1 text-sm font-semibold text-blue-700 hover:underline mb-3"><ArrowLeft className="w-4 h-4" /> Back</button>}
          <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
            <div>
              <h2 className="text-lg font-bold text-slate-900">{result.view === 'summary' ? 'All accounts' : result.view === 'journal' ? 'Day book' : account!.party?.name || account!.account.name}</h2>
              <p className="text-sm text-slate-600">
                {result.view === 'summary' ? 'Press an account to see its entries.' : result.view === 'journal' ? 'Each entry with both of its sides, oldest first.'
                  : [account!.party && [account!.account.name, account!.party.code, account!.party.phone].filter(Boolean).join(', '), !account!.party && account!.account.note].filter(Boolean).join('. ')}
              </p>
            </div>
            {account && (
              <div className="text-right">
                <p className="text-xl font-bold text-slate-900 tabular-nums">{account.account.id === 'stock' ? formatMoney(account.closing) : `${formatMoney(Math.abs(account.closing))}${account.closing ? (account.closing > 0 ? ' Dr' : ' Cr') : ''}`}</p>
                <p className="text-xs text-slate-600">{account.account.id === 'stock' && account.party ? `${show(account.closingQty, 'qty')} ${account.party.unit || 'units'} left` : meaning(account.account, account.closing, !!account.party) || `On ${day(to)}`}</p>
              </div>
            )}
          </div>
          {account?.account.parties && !account.party && (
            <div className="flex gap-4 mb-3 text-sm font-semibold">
              {([[false, 'By name'], [true, 'All entries']] as const).map(([value, label]) => (
                <button key={label} type="button" aria-pressed={!isList === value} onClick={() => go(value ? { account: account.account.id, entries: true } : view === account.account.id ? null : { account: account.account.id })}
                  className={!isList === value ? 'text-slate-900 underline underline-offset-4 decoration-2' : 'text-blue-700 hover:underline'}>{label}</button>
              ))}
            </div>
          )}
          {isEmpty
            ? <p className="text-sm text-slate-600 py-6">{search.trim() ? `Nothing matches "${search.trim()}" in this period.` : 'Nothing is recorded for this period. Choose other dates above.'}</p>
            : <SheetTable sheet={sheet} label={titleOf(result)} />}
          {paging && paging.pages > 1 && (
            <div className="flex items-center justify-end gap-2 mt-4 text-sm text-slate-700">
              <span>Page {paging.page} of {paging.pages}, {paging.count.toLocaleString('en-US')} entries</span>
              <button type="button" aria-label="Earlier entries" disabled={paging.page <= 1 || loading} onClick={() => setPage(paging.page - 1)} className={secondaryBtn}><ChevronLeft className="w-4 h-4" /></button>
              <button type="button" aria-label="Later entries" disabled={paging.page >= paging.pages || loading} onClick={() => setPage(paging.page + 1)} className={secondaryBtn}><ChevronRight className="w-4 h-4" /></button>
            </div>
          )}
        </section>
      )}

      <details className="text-sm text-slate-600">
        <summary className="cursor-pointer font-semibold text-slate-800">How to read the ledger</summary>
        <ul className="list-disc pl-5 mt-2 space-y-1.5 max-w-3xl">
          <li>Dr (debit) on a customer means the customer owes you. Cr (credit) on a supplier means you owe the supplier. Money coming into cash or bank is a debit, money going out is a credit.</li>
          <li>You do not type into the ledger. It is made from your bills, payments, cheques, purchases and expenses. To correct an amount, correct the bill or payment itself and the ledger follows.</li>
          <li>Use "Add entry" for what those pages do not cover: counted cash, bank balance, loans, assets and the owner's money. These are the same entries as on the Balance Sheet page.</li>
          <li>Cash and bank are only as correct as the balances you count. Enter both once, and again whenever you count them.</li>
          <li>Stock and cost of goods use today's cost price, also for earlier dates.</li>
          <li>At the start of each financial year, income and costs begin again from zero and the profit moves to "Profits of earlier years".</li>
        </ul>
      </details>

      {adding && <AccountEntryModal onSaved={() => setAdding(false)} onClose={() => setAdding(false)} />}
    </div>
  );
};
