import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, ArrowRight, ClipboardList, RefreshCw } from 'lucide-react';
import { OfficeOverview } from '../types';
import { ReportService } from '../services/api';
import { useCurrency } from '../context/CurrencyContext';
import { DateRangeFilter, todayRange } from '../components/DateRangeFilter';
import { useLiveRefresh } from '../hooks/useLiveRefresh';
import { formatQty } from '../utils/weightUnits';
import { localYmd } from '../utils/localDate';

interface OfficeDashboardProps {
  isActive?: boolean;
  onNavigate: (tab: string) => void;
}

const Panel: React.FC<{ title: string; summary: string; action: string; onAction: () => void; empty?: string | false; children: React.ReactNode }> = ({
  title, summary, action, onAction, empty, children
}) => (
  <section className="bg-white border border-slate-200/80 rounded-2xl p-5 flex flex-col">
    <div className="flex items-start justify-between gap-3 mb-3">
      <div>
        <h2 className="text-base font-bold text-slate-900">{title}</h2>
        <p className="text-sm text-slate-600 mt-0.5">{summary}</p>
      </div>
      <button onClick={onAction} className="shrink-0 inline-flex items-center gap-1 text-sm font-semibold text-blue-700 hover:text-blue-900">
        {action} <ArrowRight className="w-4 h-4" />
      </button>
    </div>
    {empty ? <p className="text-sm text-slate-500 py-3">{empty}</p> : <ul className="divide-y divide-slate-100">{children}</ul>}
  </section>
);

const Row: React.FC<{ name: string; detail?: React.ReactNode; value: string; tone?: string }> = ({ name, detail, value, tone = 'text-slate-900' }) => (
  <li className="py-2.5 flex items-center justify-between gap-3 text-sm">
    <div className="min-w-0">
      <p className="font-semibold text-slate-900 truncate">{name}</p>
      {detail && <p className="text-xs text-slate-500">{detail}</p>}
    </div>
    <span className={`font-semibold tabular-nums whitespace-nowrap ${tone}`}>{value}</span>
  </li>
);

/** Dashboard of the simple (office only) menu: sales, who owes, cheques and stock */
export const OfficeDashboard: React.FC<OfficeDashboardProps> = ({ isActive = true, onNavigate }) => {
  const { formatMoney } = useCurrency();
  const [range, setRange] = useState(todayRange);
  const [data, setData] = useState<OfficeOverview | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await ReportService.getOfficeOverview(range.from, range.to));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [range]);
  useEffect(() => { load(); }, [load]);
  useLiveRefresh(load, { isActive });

  const today = localYmd();
  const chequeDetail = (date?: string | null) => {
    if (!date) return 'No date';
    const day = localYmd(date);
    const label = new Date(date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    return day < today ? `${label} (date passed)` : day === today ? `${label} (today)` : label;
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-200/80 pb-5">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#1D1D1F]">Dashboard</h1>
        <DateRangeFilter initialPreset="today" onRangeChange={(r) => setRange({ from: r.from, to: r.to })} />
      </div>

      {failed && (
        <p role="alert" className="text-sm font-medium text-rose-700">Could not load the latest figures. Check that the server is running.</p>
      )}
      {!data && !failed && (
        <p className="flex items-center gap-2 text-slate-500 text-sm"><RefreshCw className="w-4 h-4 animate-spin" /> Loading...</p>
      )}

      {data && (
        <>
          {!data.todayCashSaved && (
            <div className="bg-blue-50 border border-blue-200 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className="flex items-center gap-2.5 text-sm font-medium text-blue-950">
                <ClipboardList className="w-5 h-5 text-blue-700 shrink-0" /> Today's cash sales are not entered yet, so today's sales and stock are not complete.
              </p>
              <button onClick={() => onNavigate('daily-entry')} className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-xl self-start sm:self-auto">
                Open Daily Entry
              </button>
            </div>
          )}

          <dl className="bg-white border border-slate-200/80 rounded-2xl grid grid-cols-2 lg:grid-cols-5">
            {[
              { label: 'Total sales', value: data.sales.total, strong: true },
              { label: 'Cash sales', value: data.sales.cash },
              { label: 'Credit sales', value: data.sales.credit },
              { label: 'Cheque sales', value: data.sales.cheque },
              { label: 'Old dues collected', value: data.collected }
            ].map((s) => (
              <div key={s.label} className="p-4 sm:p-5">
                <dt className="text-sm font-semibold text-slate-600">{s.label}</dt>
                <dd className={`font-bold tabular-nums mt-1 ${s.strong ? 'text-2xl text-blue-700' : 'text-xl text-slate-900'}`}>{formatMoney(s.value)}</dd>
              </div>
            ))}
          </dl>

          {data.cheques.bouncedCount > 0 && (
            <button onClick={() => onNavigate('cheques')} className="w-full text-left bg-rose-50 border border-rose-200 rounded-2xl p-4 flex items-center gap-2.5 text-sm font-medium text-rose-900 hover:bg-rose-100">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              {data.cheques.bouncedCount} bounced cheque{data.cheques.bouncedCount > 1 ? 's' : ''}, {formatMoney(data.cheques.bouncedAmount)}: {data.cheques.bounced.map((c) => c.customer.name).join(', ')}
            </button>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <Panel
              title="Outstanding customers"
              summary={`${formatMoney(data.outstanding.total)} owed by ${data.outstanding.count} customer${data.outstanding.count === 1 ? '' : 's'}`}
              action="All customers"
              onAction={() => onNavigate('customers')}
              empty={data.outstanding.count === 0 && 'No customer owes money.'}
            >
              {data.outstanding.top.map((c) => (
                <Row key={c.id} name={c.name} detail={[c.city, c.phone].filter(Boolean).join(' - ')} value={formatMoney(c.outstandingBalance)} />
              ))}
            </Panel>

            <Panel
              title="Cheques due in 7 days"
              summary={`${formatMoney(data.cheques.dueAmount)} due. ${formatMoney(data.cheques.inHandAmount)} in hand (${data.cheques.inHandCount})`}
              action="All cheques"
              onAction={() => onNavigate('cheques')}
              empty={data.cheques.dueCount === 0 && 'No cheques to deposit in the next 7 days.'}
            >
              {data.cheques.due.map((c) => (
                <Row key={c.id} name={c.customer.name} detail={`${c.chequeNumber || 'No number'}${c.bankName ? `, ${c.bankName}` : ''} - ${chequeDetail(c.chequeDate)}`} value={formatMoney(c.amount)} />
              ))}
            </Panel>

            <Panel
              title="Low stock"
              summary={`${data.stock.lowCount} item${data.stock.lowCount === 1 ? '' : 's'} low. Stock value ${formatMoney(data.stock.value)} at cost`}
              action="All stock"
              onAction={() => onNavigate('inventory')}
              empty={data.stock.lowCount === 0 && 'All items are above their minimum level.'}
            >
              {data.stock.low.map((p) => (
                <Row key={p.id} name={p.name} detail={`Minimum ${formatQty(p.minStockAlert)}`} value={`${formatQty(p.currentStock)} ${p.unit}`} tone={p.currentStock <= 0 ? 'text-rose-700' : 'text-amber-800'} />
              ))}
            </Panel>

            <Panel
              title="Best selling items"
              summary="In the selected period"
              action="Reports"
              onAction={() => onNavigate('reports')}
              empty={data.topItems.length === 0 && 'No sales in this period.'}
            >
              {data.topItems.map((i) => (
                <Row key={i.productId} name={i.name} detail={`${formatQty(i.quantity)} ${i.unit}`} value={formatMoney(i.amount)} />
              ))}
            </Panel>
          </div>
        </>
      )}
    </div>
  );
};
