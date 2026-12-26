import React, { useMemo, useState } from 'react';
import { PackageMinus, X, AlertCircle, Undo2 } from 'lucide-react';
import { Lorry, LorryLoading } from '../types';
import { LorryService } from '../services/api';
import { QtyInput } from './QtyInput';

const roundQ = (n: number) => Math.round(n * 1000) / 1000;

interface Props {
  lorry: Lorry;
  loading: LorryLoading;
  onClose: () => void;
  onDone: (result: LorryLoading & { unloadedUnits: number }) => void;
}

/**
 * Unload items that were loaded by mistake: they go back to the warehouse and come off the open gate pass.
 * Only what was loaded on this gate pass and is still on the lorry can be taken off.
 */
export const UnloadItemsModal: React.FC<Props> = ({ lorry, loading, onClose, onDone }) => {
  const [qty, setQty] = useState<Record<string, { reg: number; free: number }>>({});
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rows = useMemo(() => loading.items.map(item => {
    const stock = lorry.lorryStocks?.find(s => s.productId === item.productId);
    const maxReg = roundQ(Math.max(0, Math.min(stock?.quantity || 0, item.loadedQty || 0)));
    const maxFree = roundQ(Math.max(0, Math.min(stock?.freeQuantity || 0, item.loadedFreeQty || 0)));
    return { item, maxReg, maxFree };
  }).filter(r => (r.item.loadedQty || 0) > 0 || (r.item.loadedFreeQty || 0) > 0), [loading, lorry]);

  const set = (productId: string, key: 'reg' | 'free', v: number) =>
    setQty(prev => ({ ...prev, [productId]: { ...(prev[productId] || { reg: 0, free: 0 }), [key]: v } }));

  const chosen = rows
    .map(r => ({ r, q: qty[r.item.productId] || { reg: 0, free: 0 } }))
    .filter(x => x.q.reg > 0 || x.q.free > 0);
  const totalUnits = roundQ(chosen.reduce((s, x) => s + x.q.reg + x.q.free, 0));

  const submit = async () => {
    setError(null);
    if (!chosen.length) { setError('Enter how much to unload for at least one item.'); return; }
    const lines = chosen.map(x => `- ${x.r.item.product.name}: ${x.q.reg}${x.q.free ? ` + ${x.q.free} free` : ''} ${x.r.item.product.unit}`);
    if (!window.confirm(`Unload these from ${lorry.vehicleNumber} back to the warehouse?\n\n${lines.join('\n')}\n\nThey will be taken off gate pass ${loading.loadingNumber}.`)) return;
    try {
      setSaving(true);
      const res = await LorryService.unloadStock(lorry.id, {
        items: chosen.map(x => ({ productId: x.r.item.productId, quantity: x.q.reg, freeQuantity: x.q.free })),
        notes: reason.trim() || undefined
      });
      onDone(res);
    } catch (err: any) {
      setError(err.response?.data?.error || err.message || 'Could not unload the items.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4" onClick={onClose}>
      <div className="bg-white rounded-3xl w-full max-w-2xl max-h-[92vh] flex flex-col shadow-2xl border border-slate-100" onClick={e => e.stopPropagation()}>
        {/* Header */}
        <div className="flex items-start justify-between gap-3 p-5 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-50 text-amber-600 border border-amber-200/70 flex items-center justify-center shrink-0">
              <PackageMinus className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">Unload items from {lorry.vehicleNumber}</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Loaded the wrong item or too much? Enter what to take off. It goes back to the warehouse and comes off gate pass{' '}
                <span className="font-mono font-bold text-slate-700">{loading.loadingNumber}</span>.
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer" aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Items */}
        <div className="flex-1 overflow-y-auto p-5 space-y-2.5">
          {rows.length === 0 ? (
            <div className="text-center py-10 text-sm text-slate-500">Nothing loaded on this gate pass can be unloaded.</div>
          ) : rows.map(({ item, maxReg, maxFree }) => {
            const q = qty[item.productId] || { reg: 0, free: 0 };
            const picked = q.reg > 0 || q.free > 0;
            const hasFree = (item.loadedFreeQty || 0) > 0;
            return (
              <div key={item.id} className={`p-3.5 rounded-2xl border transition ${picked ? 'bg-amber-50/60 border-amber-300' : 'bg-slate-50 border-slate-200/70'}`}>
                <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-bold text-slate-900 truncate">{item.product.name}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      Loaded {item.loadedQty}{hasFree ? ` + ${item.loadedFreeQty} free` : ''} {item.product.unit}
                      {(item.soldQty || 0) > 0 && <> • {item.soldQty} sold</>}
                      {' '}• can unload <strong className="text-slate-800">{maxReg}{hasFree ? ` + ${maxFree} free` : ''}</strong>
                    </div>
                  </div>
                  <div className="flex items-end gap-2 shrink-0">
                    <label className="block">
                      <span className="block text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1">Unload</span>
                      <QtyInput
                        unit={item.product.unit}
                        disabled={maxReg <= 0}
                        value={q.reg}
                        onValueChange={v => set(item.productId, 'reg', Math.min(v, maxReg))}
                        placeholder="0"
                        className="w-24 h-10 bg-white border border-slate-200 rounded-xl px-3 text-sm font-mono font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500 disabled:bg-slate-100 disabled:text-slate-400"
                      />
                    </label>
                    {hasFree && (
                      <label className="block">
                        <span className="block text-[10px] font-bold text-emerald-700 uppercase tracking-wider mb-1">Free</span>
                        <QtyInput
                          unit={item.product.unit}
                          disabled={maxFree <= 0}
                          value={q.free}
                          onValueChange={v => set(item.productId, 'free', Math.min(v, maxFree))}
                          placeholder="0"
                          className="w-20 h-10 bg-white border border-slate-200 rounded-xl px-3 text-sm font-mono font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500 disabled:bg-slate-100 disabled:text-slate-400"
                        />
                      </label>
                    )}
                    <button
                      type="button"
                      disabled={maxReg <= 0 && maxFree <= 0}
                      onClick={() => setQty(prev => ({ ...prev, [item.productId]: picked ? { reg: 0, free: 0 } : { reg: maxReg, free: maxFree } }))}
                      className="h-10 px-3 rounded-xl text-xs font-bold border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                    >
                      {picked ? 'Clear' : 'All'}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}

          <label className="block pt-2">
            <span className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5">Reason (optional)</span>
            <input
              type="text"
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder="e.g. Wrong item loaded"
              className="w-full h-10 bg-white border border-slate-200 rounded-xl px-3 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500"
            />
          </label>

          {error && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-2xl flex items-center gap-2 text-rose-800 text-xs font-medium">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 p-4 sm:p-5 border-t border-slate-100">
          <span className="text-xs text-slate-500">
            {totalUnits > 0 ? <>Unloading <strong className="text-slate-900">{totalUnits}</strong> units back to the warehouse</> : 'Nothing chosen yet'}
          </span>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="px-4 py-2.5 rounded-2xl text-xs font-bold text-slate-600 border border-slate-200 hover:bg-slate-50 cursor-pointer">
              Cancel
            </button>
            <button
              type="button"
              onClick={submit}
              disabled={saving || totalUnits <= 0}
              className="px-5 py-2.5 rounded-2xl text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
            >
              <Undo2 className="w-4 h-4" />
              <span>{saving ? 'Unloading...' : 'Unload to Warehouse'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
