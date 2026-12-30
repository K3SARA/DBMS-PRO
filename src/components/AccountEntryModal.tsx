import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { AccountEntry, AccountEntryType } from '../types';
import { BalanceSheetService } from '../services/api';
import { localYmd } from '../utils/localDate';

type Account = AccountEntry['account'];

interface Kind {
  label: string;
  hint: string;
  amountLabel: string;
  dateLabel?: string;
  /** Question above the cash/bank choice, and the text for "no money moved" when that is allowed */
  accountLabel?: string;
  noneLabel?: string;
  nameLabel?: string;
  categories?: [string, string][];
}

export const ENTRY_KINDS: Record<Exclude<AccountEntryType, 'SETTLE'>, Kind> = {
  BALANCE: {
    label: 'Cash or bank balance', amountLabel: 'Balance', dateLabel: 'At the end of', accountLabel: 'Which balance',
    hint: 'Count the cash or read the bank statement. Sales, payments and expenses after this day are added by the app. Enter it again any time to correct the figure.'
  },
  TRANSFER: {
    label: 'Cash put in or taken from the bank', amountLabel: 'Amount', accountLabel: 'Direction',
    hint: 'Moves money between the cash box and the bank. The total does not change.'
  },
  ASSET: {
    label: 'Vehicle, equipment or other asset', amountLabel: 'Cost', dateLabel: 'Date bought', accountLabel: 'Paid from', nameLabel: 'Name',
    noneLabel: 'Not from this cash or bank',
    hint: 'Things the business owns and uses for years. Choose "Not from this cash or bank" if you already owned it or a loan paid for it.',
    categories: [['VEHICLE', 'Vehicle'], ['EQUIPMENT', 'Machine or equipment'], ['FURNITURE', 'Furniture or fittings'], ['COMPUTER', 'Computer or phone'],
      ['BUILDING', 'Building'], ['LAND', 'Land'], ['INTANGIBLE', 'Software or other right']]
  },
  LOAN: {
    label: 'Loan', amountLabel: 'Amount borrowed', dateLabel: 'Date received', accountLabel: 'Received into', nameLabel: 'Lender',
    noneLabel: 'Not received as money',
    hint: 'For a loan you already had, enter only the amount still owed. Record repayments on the loan, without interest. Enter interest as an expense.'
  },
  CAPITAL: {
    label: 'Money the owner put in', amountLabel: 'Amount', accountLabel: 'Received into', noneLabel: 'Goods or an asset, not money', nameLabel: 'Description (optional)',
    hint: "The owner's own money put into the business."
  },
  DRAWINGS: {
    label: 'Money the owner took out', amountLabel: 'Amount', accountLabel: 'Taken from', nameLabel: 'Description (optional)',
    hint: 'For personal use. This is not a business expense.'
  },
  OTHER_ASSET: {
    label: 'Money owed to the business or paid in advance', amountLabel: 'Amount', accountLabel: 'Paid from', noneLabel: 'Not from this cash or bank', nameLabel: 'Name',
    hint: 'For anything other than customer bills. Customer balances are included already.',
    categories: [['PREPAID', 'Expense paid in advance'], ['LENT', 'Money lent'], ['DEPOSIT', 'Long-term deposit, such as rent'], ['INVESTMENT', 'Investment'], ['OTHER', 'Other']]
  },
  OTHER_LIABILITY: {
    label: 'Unpaid bill, tax or other debt', amountLabel: 'Amount', accountLabel: 'Received into', noneLabel: 'No money received', nameLabel: 'Name',
    hint: 'Supplier balances are included already. When you pay an unpaid bill or tax entered here, record the payment here and not as an expense.',
    categories: [['BILL', 'Unpaid bill'], ['TAX', 'Tax to pay'], ['CUSTOMER_DEPOSIT', 'Deposit held for a customer'], ['OTHER', 'Other debt']]
  },
  EPF_PAID: {
    label: 'EPF or ETF payment', amountLabel: 'Amount paid', accountLabel: 'Paid from',
    hint: 'Lowers the EPF and ETF to pay, which comes from the payslips. Do not enter it as an expense too.'
  },
  ALLOWANCE: {
    label: 'Customer debts that may not be paid', amountLabel: 'Total you may not receive', dateLabel: 'From date',
    hint: 'Enter the full amount you doubt, not only the change. The newest entry is used. Enter 0 to remove it.'
  }
};

/** Usual years of use, as a starting point */
const USUAL_LIFE: Record<string, string> = { VEHICLE: '5', EQUIPMENT: '5', FURNITURE: '5', COMPUTER: '4', BUILDING: '20', INTANGIBLE: '5', LAND: '' };

export const settleLabel = (parentType: AccountEntryType) =>
  parentType === 'ASSET' ? 'Sell or write off' : parentType === 'OTHER_ASSET' ? 'Record money received' : 'Record a payment';

const inputCls = 'w-full bg-white border border-slate-300 rounded-lg px-3 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500';
const labelCls = 'text-xs font-semibold text-slate-600 block mb-1';

interface AccountEntryModalProps {
  /** Entry being changed */
  entry?: AccountEntry | null;
  /** Loan, debt or asset a new payment or sale belongs to */
  parent?: AccountEntry | null;
  initialType?: Exclude<AccountEntryType, 'SETTLE'>;
  onSaved: () => void;
  onClose: () => void;
}

export const AccountEntryModal: React.FC<AccountEntryModalProps> = ({ entry, parent, initialType = 'BALANCE', onSaved, onClose }) => {
  const yesterday = () => localYmd(Date.now() - 86400000);
  const [type, setType] = useState<AccountEntryType>(entry?.type || (parent ? 'SETTLE' : initialType));
  const [category, setCategory] = useState(entry?.category || '');
  const [name, setName] = useState(entry?.name || '');
  const [amount, setAmount] = useState(entry ? String(entry.amount) : '');
  // A balance is counted after the day's work, so it starts at yesterday: today's sales are then still added
  const [date, setDate] = useState(entry ? localYmd(entry.date) : type === 'BALANCE' ? yesterday() : localYmd());
  const [account, setAccount] = useState<Account>(entry?.account || (type === 'BALANCE' ? 'CASH' : 'BANK'));
  const [dueDate, setDueDate] = useState(entry?.dueDate ? localYmd(entry.dueDate) : '');
  const [lifeYears, setLifeYears] = useState(entry?.lifeYears ? String(entry.lifeYears) : '');
  const [residualValue, setResidualValue] = useState(entry?.residualValue ? String(entry.residualValue) : '');
  const [notes, setNotes] = useState(entry?.notes || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const sale = parent?.type === 'ASSET';
  const kind: Kind = type !== 'SETTLE' ? ENTRY_KINDS[type] : {
    label: parent ? settleLabel(parent.type) : '',
    amountLabel: sale ? 'Sold for' : 'Amount',
    dateLabel: sale ? 'Date sold or written off' : 'Date',
    accountLabel: sale || parent?.type === 'OTHER_ASSET' ? 'Received into' : 'Paid from',
    hint: sale ? 'Enter 0 if it was scrapped, lost or given away.' : parent?.type === 'LOAN' ? 'Only the loan part. Enter the interest as an expense.' : ''
  };

  const changeType = (next: Exclude<AccountEntryType, 'SETTLE'>) => {
    setType(next);
    setError(null);
    setCategory('');
    setAccount(next === 'BALANCE' || next === 'TRANSFER' ? 'CASH' : next === 'ASSET' ? 'NONE' : next === 'OTHER_LIABILITY' ? 'NONE' : 'BANK');
    setDate(next === 'BALANCE' ? yesterday() : localYmd());
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await BalanceSheetService.saveEntry({ type, parentId: parent?.id, category, name, amount, date, account, dueDate, lifeYears, residualValue, notes }, entry?.id);
      onSaved();
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not save. Check the connection and try again.');
      setSaving(false);
    }
  };

  const accounts: [Account, string][] = type === 'TRANSFER'
    ? [['CASH', 'Cash to bank'], ['BANK', 'Bank to cash']]
    : [['CASH', 'Cash'], ['BANK', 'Bank'], ...(kind.noneLabel ? [['NONE', kind.noneLabel] as [Account, string]] : [])];
  const isAsset = type === 'ASSET';

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="entry-title" className="bg-white w-full max-w-lg rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[92vh] flex flex-col">
        <div className="flex items-start justify-between gap-3 px-5 sm:px-6 pt-5">
          <div>
            <h2 id="entry-title" className="text-lg font-bold text-slate-900">{type === 'SETTLE' ? kind.label : entry ? 'Change entry' : 'Add entry'}</h2>
            {type === 'SETTLE' && <p className="text-sm text-slate-600">{parent?.name}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 -mr-1.5 text-slate-500 hover:text-slate-900 rounded-lg"><X className="w-5 h-5" /></button>
        </div>

        <form onSubmit={submit} className="px-5 sm:px-6 py-5 space-y-4 overflow-y-auto">
          {type !== 'SETTLE' && (
            <div>
              <label htmlFor="entry-type" className={labelCls}>What is it?</label>
              <select id="entry-type" autoFocus={!entry} disabled={!!entry} value={type} onChange={(e) => changeType(e.target.value as Exclude<AccountEntryType, 'SETTLE'>)} className={`${inputCls} disabled:bg-slate-100`}>
                {Object.entries(ENTRY_KINDS).map(([id, k]) => <option key={id} value={id}>{k.label}</option>)}
              </select>
            </div>
          )}
          {kind.hint && <p className="text-sm text-slate-600">{kind.hint}</p>}

          {kind.categories && (
            <div>
              <label htmlFor="entry-category" className={labelCls}>Kind</label>
              <select
                id="entry-category" required value={category} className={inputCls}
                onChange={(e) => { setCategory(e.target.value); if (isAsset) setLifeYears(USUAL_LIFE[e.target.value] || ''); }}
              >
                <option value="">Choose</option>
                {kind.categories.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </div>
          )}
          {kind.nameLabel && (
            <div>
              <label htmlFor="entry-name" className={labelCls}>{kind.nameLabel}</label>
              <input id="entry-name" value={name} maxLength={120} required={!kind.nameLabel.includes('optional')} onChange={(e) => setName(e.target.value)} className={inputCls} />
            </div>
          )}

          {kind.accountLabel && (
            <fieldset>
              <legend className={labelCls}>{kind.accountLabel}</legend>
              <div className="flex flex-wrap gap-2">
                {accounts.map(([id, label]) => (
                  <label key={id} className={`cursor-pointer px-3.5 py-2 rounded-lg border text-sm font-medium focus-within:ring-2 focus-within:ring-blue-500 ${account === id ? 'border-blue-600 bg-blue-50 text-blue-800' : 'border-slate-300 text-slate-700 hover:bg-slate-50'}`}>
                    <input type="radio" name="entry-account" className="sr-only" checked={account === id} onChange={() => setAccount(id)} />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="entry-amount" className={labelCls}>{kind.amountLabel}</label>
              <input id="entry-amount" type="number" step="0.01" inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} className={`${inputCls} tabular-nums`} />
            </div>
            <div>
              <label htmlFor="entry-date" className={labelCls}>{kind.dateLabel || 'Date'}</label>
              <input id="entry-date" type="date" required max={localYmd()} value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
            </div>
            {isAsset && category !== 'LAND' && (
              <>
                <div>
                  <label htmlFor="entry-life" className={labelCls}>Years of use</label>
                  <input id="entry-life" type="number" step="0.5" min="0.5" max="100" value={lifeYears} onChange={(e) => setLifeYears(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label htmlFor="entry-residual" className={labelCls}>Value after that (optional)</label>
                  <input id="entry-residual" type="number" step="0.01" min="0" value={residualValue} onChange={(e) => setResidualValue(e.target.value)} className={inputCls} />
                </div>
              </>
            )}
            {(type === 'LOAN' || type === 'OTHER_LIABILITY') && (
              <div className="col-span-2">
                <label htmlFor="entry-due" className={labelCls}>Final payment date (optional)</label>
                <input id="entry-due" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className={inputCls} />
              </div>
            )}
          </div>
          {isAsset && category !== 'LAND' && <p className="text-xs text-slate-600">The value goes down evenly over these years. Leave the years empty if it does not lose value.</p>}

          <div>
            <label htmlFor="entry-notes" className={labelCls}>Notes (optional)</label>
            <input id="entry-notes" value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} className={inputCls} />
          </div>

          {error && <p role="alert" className="text-sm font-medium text-rose-700">{error}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className="px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-100 rounded-xl">Cancel</button>
            <button type="submit" disabled={saving} className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-xl disabled:opacity-50">{saving ? 'Saving...' : 'Save'}</button>
          </div>
        </form>
      </div>
    </div>
  );
};
