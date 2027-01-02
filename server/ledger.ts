import type { Express, Request, Response } from 'express';
import { ASSET_LABELS, type BalanceSheetCore, type StockEvent } from './balanceSheet';
import { billParts } from './billParts';

/**
 * Double entry ledger.
 *
 * Nothing is typed into it: every entry is worked out from the bills, payments, purchases, expenses, payslips
 * and balance sheet entries each time, so it always shows what is recorded now. Each entry adds up to zero
 * (debits +, credits -). Any running balance that no record explains is brought in as an opening balance.
 */
interface Helpers {
  roundMoney: (n: number) => number;
  localYmd: (d: Date) => string;
  getSettings: () => Promise<any>;
}

type Group = 'asset' | 'liability' | 'equity' | 'income' | 'expense';
interface Account { id: string; name: string; group: Group; /** What the account is split by */ parties?: string; note?: string }
interface Line { account: string; party?: string; amount: number; qty?: number; text?: string }
interface Entry { date: Date; kind: string; ref: string; text: string; lines: Line[]; orderId?: string }

const NEAR_ZERO = 0.005;
const PAGE = 300;

const ACCOUNTS: Account[] = [
  { id: 'cash', name: 'Cash in hand', group: 'asset' },
  { id: 'bank', name: 'Bank', group: 'asset' },
  { id: 'cheques', name: 'Cheques in hand', group: 'asset' },
  { id: 'chequesDeposited', name: 'Cheques waiting to clear', group: 'asset' },
  { id: 'customers', name: 'Customers', group: 'asset', parties: 'Customer' },
  { id: 'allowance', name: 'Customer debts that may not be paid', group: 'asset' },
  { id: 'stock', name: 'Stock', group: 'asset', parties: 'Item', note: "Valued at today's cost price. Damaged and free issue stock is not counted." },
  { id: 'staffAdvances', name: 'Salary advances to staff', group: 'asset', parties: 'Employee' },
  { id: 'otherAssets', name: 'Other money owed or paid in advance', group: 'asset', parties: 'Name' },
  { id: 'fixedAssets', name: 'Vehicles, equipment and other assets', group: 'asset', parties: 'Asset' },
  { id: 'wear', name: 'Depreciation to date', group: 'asset', parties: 'Asset' },
  { id: 'suppliers', name: 'Suppliers', group: 'liability', parties: 'Supplier' },
  { id: 'salaries', name: 'Salaries to pay', group: 'liability', parties: 'Employee' },
  { id: 'epf', name: 'EPF and ETF to pay', group: 'liability' },
  { id: 'loans', name: 'Loans', group: 'liability', parties: 'Lender' },
  { id: 'debts', name: 'Unpaid bills, taxes and other debts', group: 'liability', parties: 'Name' },
  { id: 'capital', name: "Owner's capital", group: 'equity' },
  { id: 'drawings', name: 'Money taken by the owner', group: 'equity' },
  { id: 'earlier', name: 'Profits of earlier years', group: 'equity' },
  { id: 'opening', name: 'Opening balances', group: 'equity', note: 'What the business already had and owed, set against the accounts it was brought into.' },
  { id: 'stockChanges', name: 'Stock corrections and cost changes', group: 'equity', note: 'Stock added, corrected or produced, free units given from paid stock, and purchases made at a cost different from today\'s.' },
  { id: 'countChanges', name: 'Cash and bank count differences', group: 'equity', note: 'The gap between the money counted and the money recorded.' },
  { id: 'check', name: 'Differences to check', group: 'equity', note: 'Amounts the records do not fully explain. This should be zero.' },
  { id: 'sales', name: 'Sales', group: 'income' },
  { id: 'discounts', name: 'Discounts given', group: 'income' },
  { id: 'returns', name: 'Goods returned by customers', group: 'income' },
  { id: 'assetGains', name: 'Gain or loss on assets sold', group: 'income' },
  { id: 'costOfSales', name: 'Cost of goods sold', group: 'expense', note: "Uses today's cost price, like the Profit & Loss report." }
];
const EXPENSE_NAMES: Record<string, string> = {
  FUEL: 'Fuel', VEHICLE_MAINTENANCE: 'Vehicle repairs', DRIVER_ALLOWANCE: 'Crew allowances', RENT: 'Rent', UTILITIES: 'Electricity, water and phone',
  SALARIES: 'Salaries', PACKAGING: 'Packaging and supplies', PETTY_CASH: 'Petty cash', OTHER: 'Other expenses'
};
const LAST_ACCOUNTS: Account[] = [
  { id: 'billsExpense', name: 'Unpaid bills and taxes', group: 'expense' },
  { id: 'wearExpense', name: 'Depreciation', group: 'expense' },
  { id: 'badDebts', name: 'Debts that may not be paid', group: 'expense' }
];
const GROUP_ORDER: Group[] = ['asset', 'liability', 'equity', 'income', 'expense'];

export function registerLedgerRoutes(app: Express, h: Helpers, sheet: BalanceSheetCore) {
  const { roundMoney, localYmd } = h;
  const total = (lines: { amount: number }[]) => roundMoney(lines.reduce((s, l) => s + l.amount, 0));
  const dayEnd = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
  const moneyOf = (method: string | null) => ((method || 'CASH') === 'CASH' ? 'cash' : 'bank');

  /** All entries from the first record up to the end of the period, oldest first */
  async function buildLedger(from: Date, to: Date) {
    const books = await sheet.loadBooks();
    const yearMonth = Math.min(12, Math.max(1, Number((await h.getSettings()).financialYearStartMonth) || 4));
    const names = new Map<string, { name: string; code?: string; phone?: string; unit?: string }>();
    const entries: Entry[] = [];
    const accounts = new Map(ACCOUNTS.map((a) => [a.id, a]));
    const post = (date: Date, kind: string, ref: string | null, text: string, lines: Line[], extra: Partial<Entry> = {}, rest = 'check') => {
      const kept = lines.map((l) => ({ ...l, amount: roundMoney(l.amount) })).filter((l) => Math.abs(l.amount) > NEAR_ZERO || l.qty);
      const gap = total(kept);
      if (Math.abs(gap) > NEAR_ZERO) kept.push({ account: rest, amount: -gap });
      const entry = { date, kind, ref: ref || '', text, lines: kept, ...extra };
      if (kept.length) entries.push(entry);
      return entry;
    };

    // ---- Stock: worked out per item in date order, so a value never goes below zero
    const products = new Map(books.products.map((p) => [p.id, p]));
    books.products.forEach((p) => names.set(p.id, { name: p.name, code: p.sku, unit: p.unit }));
    const events = (await sheet.stockEvents(books, null)).filter((e) => products.has(e.productId));
    events.sort((a, b) => a.date.getTime() - b.date.getTime());
    const units = sheet.unitsNow(books);
    for (const e of events) units.set(e.productId, units.get(e.productId)! - e.qty);
    const openingStock: Line[] = [];
    for (const p of books.products) {
      const qty = Math.round(units.get(p.id)! * 1000) / 1000;
      const amount = sheet.stockValue(units.get(p.id)!, p.costPrice);
      if (qty || amount) openingStock.push({ account: 'stock', party: p.id, amount, qty, text: 'Opening stock' });
    }
    const stockLines = new Map<any, Line[]>(); // by the bill, purchase or movement it belongs to
    const KIND_TEXT: Record<StockEvent['kind'], string> = { SALE: 'Sold', FREE: 'Given free', RETURN: 'Returned in good condition', PURCHASE: 'Received', MOVE: '' };
    for (const e of events) {
      const cost = products.get(e.productId)!.costPrice;
      const before = units.get(e.productId)!;
      units.set(e.productId, before + e.qty);
      const change = roundMoney(sheet.stockValue(before + e.qty, cost) - sheet.stockValue(before, cost));
      const key = e.source.id;
      if (!stockLines.has(key)) stockLines.set(key, []);
      const lines = stockLines.get(key)!;
      lines.push({ account: 'stock', party: e.productId, amount: change, qty: e.qty, text: KIND_TEXT[e.kind] || undefined });
      if (e.kind === 'SALE' || e.kind === 'RETURN') {
        // More sold than there was: the sale still costs the full amount
        const full = before < 0 || before + e.qty < 0 ? roundMoney(e.qty * cost) : change;
        lines.push({ account: 'costOfSales', amount: -full }, { account: 'stockChanges', amount: roundMoney(full - change) });
      } else if (e.kind !== 'PURCHASE') lines.push({ account: 'stockChanges', amount: -change });
    }
    /** One line for each account and person, so a bill does not list the same account many times */
    const merged = (lines: Line[]) => {
      const out = new Map<string, Line>();
      for (const l of lines) {
        const key = `${l.account}|${l.party || ''}|${l.account === 'stock' ? l.text : ''}`;
        const have = out.get(key);
        if (have) { have.amount = roundMoney(have.amount + l.amount); have.qty = (have.qty || 0) + (l.qty || 0); } else out.set(key, { ...l });
      }
      return [...out.values()];
    };
    const stockOf = (id: string) => merged(stockLines.get(id) || []);

    // ---- Customers: bills, payments and cheques
    books.customers.forEach((c) => names.set(c.id, { name: c.name, code: c.code, phone: c.phone }));
    for (const o of books.orders) {
      if (o.status === 'CANCELLED') continue;
      const p = billParts(o);
      const number = o.paperBillNumber || o.orderNumber;
      const day = /^CASH-\d{8}$/.test(o.orderNumber);
      // A discount typed as a percentage can have part cents: use the one that makes the bill add up
      const exact = roundMoney(roundMoney(o.subtotal) - roundMoney(o.returnAmount) - (p.net - p.excess));
      const sale: Line[] = [
        { account: 'sales', amount: -o.subtotal }, { account: 'discounts', amount: Math.abs(exact - o.discountAmount) < 0.05 ? exact : o.discountAmount },
        { account: 'returns', amount: o.returnAmount }
      ];
      if (o.customer.code === 'WALK-IN' && p.receivable === 0) sale.push({ account: 'cash', amount: p.cash });
      else {
        const paid = roundMoney(p.cash + p.missingCheque);
        sale.push(
          { account: 'customers', party: o.customerId, amount: roundMoney(p.receivable + paid), text: `Bill ${number}` },
          { account: 'customers', party: o.customerId, amount: -paid, text: `Paid on bill ${number}` },
          { account: 'cash', amount: p.cash }
        );
      }
      // A cheque bill with no cheque in the records is left over and lands in "Differences to check"
      post(o.createdAt, 'Bill', number, day ? 'Cash sales of the day' : `Bill ${number}, ${names.get(o.customerId)?.name || 'customer'}`, [...sale, ...stockOf(o.id)], { orderId: o.id });
    }
    for (const p of books.payments) {
      const who = p.customer.name;
      const { deposited, closed, cleared } = sheet.chequeDates(p);
      const cheque = p.paymentMethod === 'CHEQUE';
      const label = cheque ? `Cheque${p.chequeNumber ? ` ${p.chequeNumber}` : ''}` : 'Payment';
      const owed = (amount: number, text?: string): Line => ({ account: 'customers', party: p.customerId, amount, text });
      post(p.createdAt, cheque ? 'Cheque received' : 'Payment received', p.receiptNumber, `${label} from ${who}`, [
        { account: cheque ? 'cheques' : moneyOf(p.paymentMethod), amount: p.amount }, owed(-p.amount, `${label}, ${p.paymentMethod === 'CASH' ? 'cash' : cheque ? p.bankName || 'received' : 'bank transfer'}`)
      ]);
      if (deposited) post(deposited, 'Cheque banked', p.receiptNumber, `${label} from ${who} put in the bank`, [{ account: 'chequesDeposited', amount: p.amount }, { account: 'cheques', amount: -p.amount }]);
      if (closed) {
        post(closed, cleared ? 'Cheque cleared' : 'Cheque bounced', p.receiptNumber, `${label} from ${who} ${cleared ? 'cleared' : 'bounced'}`, [
          cleared ? { account: 'bank', amount: p.amount } : owed(p.amount, `${label} bounced`), { account: deposited ? 'chequesDeposited' : 'cheques', amount: -p.amount }
        ]);
      }
    }

    // ---- Suppliers and stock
    books.suppliers.forEach((s) => names.set(s.id, { name: s.name, code: s.code, phone: s.phone }));
    for (const p of books.purchases) {
      const number = p.supplierInvoiceNumber || p.orderNumber;
      const paid = roundMoney(p.paidAmount);
      const unpaid = roundMoney(Math.max(0, p.totalAmount - p.paidAmount));
      const supplier = names.get(p.supplierId)?.name || 'supplier';
      const lines = [...stockOf(p.id)];
      lines.push({ account: 'stockChanges', amount: roundMoney((p.paidAmount > p.totalAmount ? p.totalAmount : paid + unpaid) - total(lines)), text: 'Cost price differs from today' });
      lines.push(
        { account: 'suppliers', party: p.supplierId, amount: -roundMoney(unpaid + paid) }, { account: 'suppliers', party: p.supplierId, amount: paid, text: `Paid on ${number}` },
        { account: moneyOf(p.paymentMethod), amount: -paid }
      );
      post(p.date, 'Purchase', number, `Goods from ${supplier}`, lines);
    }
    for (const p of books.supplierPayments) {
      const known = names.has(p.supplierId);
      post(p.date, 'Supplier payment', null, `Payment to ${p.supplierName}${p.notes ? `, ${p.notes}` : ''}`, [
        known ? { account: 'suppliers', party: p.supplierId, amount: p.amount } : { account: 'check', amount: p.amount, text: `Paid to ${p.supplierName}, who was deleted` },
        { account: moneyOf(p.paymentMethod), amount: -p.amount }
      ]);
    }
    const MOVE_TEXT: Record<string, string> = { INBOUND: 'Stock added', ADJUSTMENT: 'Stock corrected', MANUFACTURING_CONSUMPTION: 'Used in production', MANUFACTURING_OUTPUT: 'Produced' };
    for (const m of books.movements) {
      if (stockLines.has(m.id)) {
        const text = MOVE_TEXT[m.type] || 'Stock changed';
        post(m.createdAt, text, m.referenceId, `${names.get(m.productId)?.name || 'Item'}${m.notes ? `, ${m.notes}` : ''}`, stockOf(m.id).map((l) => (l.account === 'stock' ? { ...l, text: m.notes || text } : l)));
      }
    }

    // ---- Expenses, salaries and advances. The app saves the money paid for these as an expense.
    const salaryExpense = 'expense:SALARIES';
    const usedExpenses = new Set<string>();
    const paidAs = (ref: string, id: string | null, amount: number, date: Date) =>
      books.expenses.find((e) => !usedExpenses.has(e.id) && (e.id === id || e.referenceNumber === ref) && Math.abs(e.amount - amount) < NEAR_ZERO && localYmd(e.date) === localYmd(date));
    for (const p of books.payrolls) {
      const who = p.employee.fullName;
      const month = `${p.month}/${p.year}`;
      names.set(p.employeeId, { name: who });
      const epf = roundMoney(p.epfDeduction + p.employerEpf + p.employerEtf);
      post(p.createdAt, 'Payslip', p.payslipNumber, `Salary of ${who}, ${month}`, [
        { account: salaryExpense, amount: roundMoney(roundMoney(p.netPayable) + epf) }, { account: 'salaries', party: p.employeeId, amount: -p.netPayable }, { account: 'epf', amount: -epf }
      ]);
      if (p.paymentStatus !== 'PAID') continue;
      const paidAt = p.paidAt && p.paidAt > p.createdAt ? p.paidAt : p.createdAt;
      const expense = paidAs(p.payslipNumber, p.expenseId, p.netPayable, paidAt);
      if (expense) usedExpenses.add(expense.id);
      post(expense && expense.date > paidAt ? expense.date : paidAt, 'Salary paid', p.payslipNumber, `Salary of ${who}, ${month}, paid`, [
        { account: 'salaries', party: p.employeeId, amount: p.netPayable }, { account: expense ? moneyOf(expense.paymentMethod) : salaryExpense, amount: -p.netPayable }
      ]);
    }
    for (const a of books.advances) {
      if (a.status !== 'PENDING' && !a.payroll) continue;
      if (a.payroll && a.payroll.createdAt < a.date) continue;
      const who = a.employee.fullName;
      names.set(a.employeeId, { name: who });
      const expense = paidAs(a.advanceNumber, null, a.amount, a.date);
      if (expense) usedExpenses.add(expense.id);
      post(a.date, 'Salary advance', a.advanceNumber, `Advance to ${who}`, [
        { account: 'staffAdvances', party: a.employeeId, amount: a.amount }, { account: expense ? moneyOf(expense.paymentMethod) : salaryExpense, amount: -a.amount }
      ]);
      if (a.payroll) {
        post(a.payroll.createdAt, 'Advance deducted', a.advanceNumber, `Advance to ${who} taken from the salary`, [
          { account: salaryExpense, amount: a.amount }, { account: 'staffAdvances', party: a.employeeId, amount: -a.amount }
        ]);
      }
    }
    for (const e of books.expenses) {
      const id = `expense:${e.category || 'OTHER'}`;
      if (!accounts.has(id)) accounts.set(id, { id, name: EXPENSE_NAMES[e.category] || e.category, group: 'expense' });
      if (usedExpenses.has(e.id)) continue;
      post(e.date, 'Expense', e.referenceNumber || e.expenseNumber, `${e.title}${e.paidTo ? `, ${e.paidTo}` : ''}`, [{ account: id, amount: e.amount }, { account: moneyOf(e.paymentMethod), amount: -e.amount }]);
    }
    if (!accounts.has(salaryExpense)) accounts.set(salaryExpense, { id: salaryExpense, name: EXPENSE_NAMES.SALARIES, group: 'expense' });

    // ---- Entries typed for the balance sheet
    const money = (account: string, date: Date, amount: number): Line => (account === 'NONE' ? { account: 'opening', amount } : { account: account === 'CASH' ? 'cash' : 'bank', amount });
    const TYPED: Record<string, { account: string; sign: 1 | -1; kind: string; party: boolean }> = {
      CAPITAL: { account: 'capital', sign: -1, kind: 'Money from the owner', party: false }, DRAWINGS: { account: 'drawings', sign: 1, kind: 'Money to the owner', party: false },
      ASSET: { account: 'fixedAssets', sign: 1, kind: 'Asset bought', party: true }, LOAN: { account: 'loans', sign: -1, kind: 'Loan received', party: true },
      OTHER_ASSET: { account: 'otherAssets', sign: 1, kind: 'Paid in advance or lent', party: true }, OTHER_LIABILITY: { account: 'debts', sign: -1, kind: 'Debt added', party: true }
    };
    const wearDates = (asset: { date: Date }, end: Date) => {
      const dates = [end];
      if (from.getTime() - 1 < end.getTime()) dates.push(new Date(from.getTime() - 1)); // so the period opens with the exact figure
      for (let d = new Date(asset.date.getFullYear(), asset.date.getMonth() + 1, 1); d.getTime() - 1 < end.getTime(); d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) dates.push(new Date(d.getTime() - 1));
      return [...new Set(dates.map((d) => d.getTime()))].filter((t) => t > asset.date.getTime()).sort((a, b) => a - b).map((t) => new Date(t));
    };
    const wear = new Map<number, Line[]>();
    let doubtful = 0;
    for (const e of books.entries) {
      const typed = TYPED[e.type];
      if (typed) {
        names.set(e.id, { name: e.name });
        const expense = e.type === 'OTHER_LIABILITY' && e.account === 'NONE' && ['BILL', 'TAX'].includes(e.category || '');
        post(e.date, typed.kind, null, e.name, [
          { account: typed.account, party: typed.party ? e.id : undefined, amount: typed.sign * e.amount },
          expense ? { account: 'billsExpense', amount: e.amount } : money(e.account, e.date, -typed.sign * e.amount)
        ]);
      }
      if (e.type === 'TRANSFER') {
        post(e.date, 'Transfer', null, e.name, [money(e.account, e.date, -e.amount), money(e.account === 'CASH' ? 'BANK' : 'CASH', e.date, e.amount)]);
      } else if (e.type === 'ALLOWANCE') {
        post(e.date, 'Doubtful debts', null, e.name, [{ account: 'badDebts', amount: e.amount - doubtful }, { account: 'allowance', amount: doubtful - e.amount }]);
        doubtful = e.amount;
      } else if (e.type === 'SETTLE') {
        const parent = books.entries.find((x) => x.id === e.parentId);
        if (!parent || parent.type === 'ASSET') continue;
        const t = TYPED[parent.type];
        if (t) post(e.date, parent.type === 'OTHER_ASSET' ? 'Money received' : 'Debt paid', null, parent.name, [{ account: t.account, party: parent.id, amount: -t.sign * e.amount }, money(e.account, e.date, t.sign * e.amount)]);
      }
      if (e.type === 'ASSET') {
        const sale = (books.settlements.get(e.id) || [])[0];
        let worn = 0;
        for (const d of e.lifeYears ? wearDates(e, sale && sale.date < to ? sale.date : to) : []) {
          const now = sheet.depreciationOf(e, d);
          const line = roundMoney(now - worn);
          worn = now;
          if (line) wear.set(d.getTime(), [...(wear.get(d.getTime()) || []), { account: 'wear', party: e.id, amount: -line }]);
        }
        if (sale) {
          const lost = sheet.depreciationOf(e, sale.date);
          post(sale.date, sale.amount ? 'Asset sold' : 'Asset written off', null, e.name, [
            money(sale.account, sale.date, sale.amount), { account: 'wear', party: e.id, amount: lost }, { account: 'fixedAssets', party: e.id, amount: -e.amount },
            { account: 'assetGains', amount: roundMoney(e.amount - lost - sale.amount) }
          ]);
        }
      }
    }
    for (const [time, lines] of wear) post(new Date(time), 'Depreciation', null, 'Loss of value of assets', [...lines, { account: 'wearExpense', amount: -total(lines) }]);

    // EPF to pay never goes below zero, as on the balance sheet
    const epfMoves = [
      ...books.payrolls.map((p) => ({ date: p.createdAt, amount: roundMoney(p.epfDeduction + p.employerEpf + p.employerEtf), entry: null as null | (typeof books.entries)[number] })),
      ...books.entries.filter((e) => e.type === 'EPF_PAID').map((e) => ({ date: e.date, amount: -e.amount, entry: e }))
    ].sort((a, b) => a.date.getTime() - b.date.getTime());
    let epfTotal = 0;
    for (const m of epfMoves) {
      const before = Math.max(0, epfTotal);
      epfTotal = roundMoney(epfTotal + m.amount);
      const change = roundMoney(Math.max(0, epfTotal) - before);
      if (m.entry) post(m.date, 'EPF and ETF paid', null, m.entry.name, [money(m.entry.account, m.date, m.amount), { account: 'epf', amount: -change }, { account: 'check', amount: -roundMoney(m.amount - change), text: 'EPF or ETF paid without a payslip' }]);
      else if (Math.abs(change - m.amount) > NEAR_ZERO) post(m.date, 'EPF and ETF', null, 'Already paid before the payslip', [{ account: 'epf', amount: roundMoney(m.amount - change) }, { account: 'check', amount: -roundMoney(m.amount - change) }]);
    }

    // ---- Opening balances: what is left of each running balance after everything above
    const openingDays = [...books.customers.map((c) => c.openingBalanceDate), ...books.entries.map((e) => e.date)].filter((d): d is Date => !!d);
    const firstRecord = [...entries.map((e) => e.date), ...openingDays].reduce((t, d) => Math.min(t, d.getTime()), Date.now());
    const openingDate = new Date(Math.min(new Date(firstRecord).setHours(0, 0, 0, 0) - 1, to.getTime()));
    const recorded = new Map<string, number>();
    for (const e of entries) for (const l of e.lines) if (l.party) recorded.set(`${l.account}|${l.party}`, (recorded.get(`${l.account}|${l.party}`) || 0) + l.amount);
    const unexplained: { kind: 'customer' | 'supplier'; name: string; amount: number }[] = [];
    const bringIn = (account: string, kind: 'customer' | 'supplier', list: { id: string; name: string; now: number }[]) => {
      const lines: Line[] = [];
      for (const x of list) {
        const gap = roundMoney(x.now - (recorded.get(`${account}|${x.id}`) || 0));
        if (Math.abs(gap) <= NEAR_ZERO) continue;
        if (Math.abs(gap) > 1) unexplained.push({ kind, name: x.name, amount: kind === 'supplier' ? -gap : gap });
        lines.push({ account, party: x.id, amount: gap, text: Math.abs(gap) > 1 ? 'Balance with no bill or payment behind it' : 'Cents lost in rounding' });
      }
      if (lines.length) post(openingDate, 'Opening balance', null, kind === 'customer' ? 'Customer balances' : 'Supplier balances', lines, {}, 'opening');
    };
    for (const c of books.customers) {
      if (!c.openingBalance) continue;
      const date = c.openingBalanceDate || openingDate;
      post(date, 'Opening balance', null, `${c.name}, owed before the app was used`, [{ account: 'customers', party: c.id, amount: c.openingBalance, text: 'Opening balance' }, { account: 'opening', amount: -c.openingBalance }]);
      recorded.set(`customers|${c.id}`, (recorded.get(`customers|${c.id}`) || 0) + c.openingBalance);
    }
    bringIn('customers', 'customer', books.customers.map((c) => ({ id: c.id, name: c.name, now: c.outstandingBalance || 0 })));
    bringIn('suppliers', 'supplier', books.suppliers.map((s) => ({ id: s.id, name: s.name, now: -(s.outstandingBalance || 0) })));
    if (openingStock.length) post(openingDate, 'Opening balance', null, 'Stock before the first record', openingStock, {}, 'opening');

    // ---- Cash and bank follow the counted balances
    for (const [account, id] of [['CASH', 'cash'], ['BANK', 'bank']] as const) {
      const counted = books.entries.filter((e) => e.type === 'BALANCE' && e.account === account);
      if (!counted.length) continue;
      const flows = entries.flatMap((e) => e.lines.filter((l) => l.account === id).map((l) => ({ date: e.date, amount: l.amount })));
      const upTo = (d: Date) => flows.reduce((s, f) => (f.date <= d ? s + f.amount : s), 0);
      let offset = roundMoney(counted[0].amount - upTo(dayEnd(counted[0].date)));
      if (offset) post(openingDate, 'Opening balance', null, `${accounts.get(id)!.name}, worked back from the first count`, [{ account: id, amount: offset }], {}, 'opening');
      const perDay = new Map(counted.map((e) => [localYmd(e.date), e])); // the last one entered for a day counts
      for (const e of perDay.values()) {
        const end = dayEnd(e.date);
        const gap = roundMoney(e.amount - offset - upTo(end));
        if (gap) post(end, id === 'cash' ? 'Cash counted' : 'Bank balance checked', null, `${accounts.get(id)!.name} ${gap > 0 ? 'was more' : 'was less'} than recorded`, [{ account: id, amount: gap }], {}, 'countChanges');
        offset = roundMoney(offset + gap);
      }
    }

    // ---- Oldest first; each financial year ends by moving its profit to the owner's side
    LAST_ACCOUNTS.forEach((a) => accounts.set(a.id, a));
    const list = [...accounts.values()].sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));
    const nominal = new Set(list.filter((a) => a.group === 'income' || a.group === 'expense').map((a) => a.id));
    const sorted = entries.filter((e) => e.date <= to).map((e, i) => ({ e, i })).sort((a, b) => a.e.date.getTime() - b.e.date.getTime() || a.i - b.i).map((x) => x.e);
    const result: Entry[] = [];
    const running = new Map<string, number>();
    let next = sheet.yearStartOf(openingDate, yearMonth);
    next = new Date(next.getFullYear() + 1, next.getMonth(), 1);
    const closeYears = (until: Date) => {
      for (; next <= until; next = new Date(next.getFullYear() + 1, next.getMonth(), 1)) {
        const lines: Line[] = [...running].filter(([, v]) => Math.abs(v) > NEAR_ZERO).map(([account, v]) => ({ account, amount: -roundMoney(v) }));
        if (lines.length) result.push({ date: new Date(next.getTime() - 1), kind: 'New financial year', ref: '', text: 'Profit of the year before moved to the owner', lines: [...lines, { account: 'earlier', amount: -total(lines) }] });
        running.clear();
      }
    };
    for (const e of sorted) {
      closeYears(e.date);
      result.push(e);
      for (const l of e.lines) if (nominal.has(l.account)) running.set(l.account, (running.get(l.account) || 0) + l.amount);
    }
    closeYears(to);
    return { books, list, entries: result, names, unexplained, yearStart: sheet.yearStartOf(to, yearMonth) };
  }

  const readPeriod = (q: any) => {
    const to = sheet.parseDay(q.to || localYmd(new Date()));
    if (localYmd(to) > localYmd(new Date())) throw new Error('Choose today or an earlier date.');
    const from = sheet.parseDay(q.from || localYmd(to));
    from.setHours(0, 0, 0, 0);
    if (from > to) throw new Error('The first date must be before the last date.');
    return { from, to };
  };
  const pageOf = <T>(list: T[], q: any) => {
    if (q.all === '1') return { rows: list, page: 1, pages: 1, count: list.length };
    const pages = Math.max(1, Math.ceil(list.length / PAGE));
    const page = Math.min(pages, Math.max(1, Math.floor(Number(q.page)) || 1));
    return { rows: list.slice((page - 1) * PAGE, page * PAGE), page, pages, count: list.length };
  };
  const answer = (work: (req: Request) => Promise<any>) => async (req: Request, res: Response) => {
    try {
      res.json(await work(req));
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  };
  class Sums {
    opening = 0; debit = 0; credit = 0; openingQty = 0; qtyIn = 0; qtyOut = 0;
    add(l: Line, before: boolean) {
      const qty = l.qty || 0;
      if (before) { this.opening += l.amount; this.openingQty += qty; return; }
      if (l.amount > 0) this.debit += l.amount; else this.credit -= l.amount;
      if (qty > 0) this.qtyIn += qty; else this.qtyOut -= qty;
    }
    get figures() {
      const q = (n: number) => Math.round(n * 1000) / 1000;
      const [opening, debit, credit] = [this.opening, this.debit, this.credit].map(roundMoney);
      return {
        opening, debit, credit, closing: roundMoney(opening + debit - credit),
        openingQty: q(this.openingQty), qtyIn: q(this.qtyIn), qtyOut: q(this.qtyOut), closingQty: q(this.openingQty + this.qtyIn - this.qtyOut)
      };
    }
  }

  /** Every account with its opening balance, movement and closing balance (the trial balance) */
  app.get('/api/ledger', answer(async (req) => {
    const { from, to } = readPeriod(req.query);
    const ledger = await buildLedger(from, to);
    const sums = new Map(ledger.list.map((a) => [a.id, new Sums()]));
    for (const e of ledger.entries) for (const l of e.lines) sums.get(l.account)!.add(l, e.date < from);
    const accounts = ledger.list.map((a) => ({ ...a, ...sums.get(a.id)!.figures })).filter((a) => a.opening || a.debit || a.credit);
    const side = (pick: (a: (typeof accounts)[number]) => number) => roundMoney(accounts.reduce((s, a) => s + Math.max(0, pick(a)), 0));
    return {
      from: localYmd(from), to: localYmd(to), yearStart: localYmd(ledger.yearStart), accounts,
      totals: {
        openingDebit: side((a) => a.opening), openingCredit: side((a) => -a.opening), debit: side((a) => a.debit), credit: side((a) => a.credit),
        closingDebit: side((a) => a.closing), closingCredit: side((a) => -a.closing)
      }
    };
  }));

  /** Compares the ledger with the balance sheet, which is worked out separately from the running balances */
  app.get('/api/ledger/checks', answer(async (req) => {
    const { to } = readPeriod({ to: req.query.to });
    const ledger = await buildLedger(to, to);
    const s = await sheet.sheetAt(ledger.books, to, ledger.yearStart);
    const balance = new Map<string, number>();
    for (const e of ledger.entries) for (const l of e.lines) balance.set(l.account, (balance.get(l.account) || 0) + l.amount);
    const own = (...ids: string[]) => roundMoney(ids.reduce((t, id) => t + (balance.get(id) || 0), 0));
    const on = (test: (key: string) => boolean) => roundMoney(s.lines.filter((l) => test(l.key)).reduce((t, l) => t + (['currentAssets', 'fixedAssets'].includes(l.section) ? l.amount : -l.amount), 0));
    const keys = (...k: string[]) => on((x) => k.includes(x));
    const group = (...g: Group[]) => own(...ledger.list.filter((a) => g.includes(a.group)).map((a) => a.id));
    const rows: [string, number, number][] = [
      ['Cash in hand', own('cash'), keys('cash')], ['Bank', own('bank'), keys('bank', 'overdraft')],
      ['Cheques', own('cheques', 'chequesDeposited'), keys('cheques', 'chequesDeposited')], ['Customers', own('customers'), keys('customers', 'customerCredit')],
      ['Doubtful debts', own('allowance'), keys('allowance')], ['Stock', own('stock'), keys('stock')], ['Suppliers', own('suppliers'), keys('suppliers', 'supplierAdvances')],
      ['Staff advances, salaries, EPF and ETF', own('staffAdvances', 'salaries', 'epf'), keys('staffAdvances', 'salaries', 'epf')],
      ['Assets less depreciation', own('fixedAssets', 'wear'), on((k) => k.startsWith('asset:'))],
      ['Other money owed or paid in advance', own('otherAssets'), keys('prepaid', 'otherCurrent', 'deposits', 'investments')],
      ['Loans', own('loans'), keys('loansSoon', 'loansLater')], ['Other debts', own('debts'), keys('bills', 'tax', 'customerDeposits', 'otherDebts', 'debtsLater')],
      ["Owner's money", own('capital', 'drawings'), keys('capital', 'drawings')], ['Profit or loss this financial year', group('income', 'expense'), keys('profit')]
    ];
    const debits = roundMoney(ledger.entries.reduce((t, e) => t + e.lines.reduce((x, l) => x + Math.max(0, l.amount), 0), 0));
    const credits = roundMoney(ledger.entries.reduce((t, e) => t + e.lines.reduce((x, l) => x + Math.max(0, -l.amount), 0), 0));
    return {
      to: localYmd(to), debits, credits, entries: ledger.entries.length,
      // Balances are exact. Profit may differ by cents, because the report adds up unrounded costs.
      rows: rows.map(([label, a, b]) => ({ label, ledger: a, sheet: b, ok: Math.abs(a - b) < (label.startsWith('Profit') ? 1 : 0.01) })),
      toCheck: own('check'), unexplained: ledger.unexplained
    };
  }));

  /** One account: its people or items, or its entries with a running balance */
  app.get('/api/ledger/account/:id', answer(async (req) => {
    const { from, to } = readPeriod(req.query);
    const party = req.query.party ? String(req.query.party) : null;
    const ledger = await buildLedger(from, to);
    const account = ledger.list.find((a) => a.id === req.params.id);
    if (!account) throw new Error('This account does not exist.');
    const sums = new Sums();
    const parties = new Map<string, Sums>();
    const lines: any[] = [];
    for (const e of ledger.entries) {
      for (const l of e.lines) {
        if (l.account !== account.id || (party && l.party !== party)) continue;
        const before = e.date < from;
        sums.add(l, before);
        if (l.party && !party) {
          if (!parties.has(l.party)) parties.set(l.party, new Sums());
          parties.get(l.party)!.add(l, before);
        }
        if (before) continue;
        const f = sums.figures;
        lines.push({
          date: e.date, kind: e.kind, ref: e.ref, text: !party || !l.text ? e.text : account.id === 'stock' && ['Bill', 'Purchase'].includes(e.kind) ? `${l.text}: ${e.text}` : l.text, party: l.party ? ledger.names.get(l.party)?.name || '' : null, orderId: e.orderId || null,
          debit: Math.max(0, l.amount), credit: Math.max(0, -l.amount), balance: f.closing, qty: l.qty || 0, balanceQty: f.closingQty
        });
      }
    }
    const { rows, ...paging } = pageOf(lines, req.query);
    return {
      account, party: party ? { id: party, ...(ledger.names.get(party) || { name: '' }) } : null, from: localYmd(from), to: localYmd(to), ...sums.figures,
      parties: [...parties].map(([id, s]) => ({ id, ...(ledger.names.get(id) || { name: '' }), ...s.figures }))
        .filter((p) => p.opening || p.debit || p.credit || p.closingQty || p.qtyIn || p.qtyOut).sort((a, b) => a.name.localeCompare(b.name)),
      lines: req.query.view === 'auto' && account.parties ? [] : rows, ...paging
    };
  }));

  /** Every entry of the period with both of its sides */
  app.get('/api/ledger/journal', answer(async (req) => {
    const { from, to } = readPeriod(req.query);
    const ledger = await buildLedger(from, to);
    const accountName = new Map(ledger.list.map((a) => [a.id, a.name]));
    const search = String(req.query.search || '').trim().toLowerCase();
    const found = ledger.entries.filter((e) => e.date >= from && (!search || [e.kind, e.ref, e.text].some((t) => t.toLowerCase().includes(search))
      || e.lines.some((l) => l.party && ledger.names.get(l.party)?.name.toLowerCase().includes(search))));
    const { rows, ...paging } = pageOf(found, req.query);
    const amount = roundMoney(found.reduce((t, e) => t + e.lines.reduce((x, l) => x + Math.max(0, l.amount), 0), 0));
    return {
      from: localYmd(from), to: localYmd(to), amount, ...paging,
      entries: rows.map((e) => {
        // Items of one bill are shown as one stock line
        const sides = new Map<string, { account: string; name: string; debit: number; credit: number; parties: Set<string> }>();
        for (const l of e.lines) {
          const key = `${l.account}|${l.amount > 0}`;
          const row = sides.get(key) || { account: l.account, name: accountName.get(l.account)!, debit: 0, credit: 0, parties: new Set<string>() };
          if (l.amount > 0) row.debit = roundMoney(row.debit + l.amount); else row.credit = roundMoney(row.credit - l.amount);
          if (l.party) row.parties.add(l.party);
          sides.set(key, row);
        }
        return {
          date: e.date, kind: e.kind, ref: e.ref, text: e.text, orderId: e.orderId || null,
          lines: [...sides.values()].filter((r) => r.debit || r.credit).sort((a, b) => Number(a.credit > 0) - Number(b.credit > 0))
            .map(({ parties, ...r }) => ({ ...r, party: parties.size === 1 ? ledger.names.get([...parties][0])?.name || null : parties.size ? `${parties.size} items` : null }))
        };
      })
    };
  }));
}
