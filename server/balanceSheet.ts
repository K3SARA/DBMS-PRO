import type { Express, Request, Response } from 'express';
import { prisma } from './prisma';
import { billParts } from './billParts';

/**
 * Balance sheet for any date.
 *
 * Customers, suppliers, stock, cheques, sales and expenses come from the app's own records. What the app
 * cannot know (counted cash, bank balance, vehicles, loans, owner's money...) is entered as AccountEntry.
 * A past date is worked out backwards from today's balances, because the app keeps running balances.
 */
interface Helpers {
  roundMoney: (n: number) => number;
  localYmd: (d: Date) => string;
  computeProfitAndLoss: (from: Date, to: Date) => Promise<any>;
  getSettings: () => Promise<any>;
}

type Section = 'currentAssets' | 'fixedAssets' | 'currentLiabilities' | 'longTermLiabilities' | 'equity';
interface Detail { label: string; amount: number }
interface Line { key: string; section: Section; label: string; amount: number; details: Detail[]; note?: string }
export interface AssetRow { id: string; name: string; category: string; date: string; cost: number; depreciation: number; value: number }

const ENTRY_TYPES = ['BALANCE', 'TRANSFER', 'ASSET', 'LOAN', 'CAPITAL', 'DRAWINGS', 'OTHER_ASSET', 'OTHER_LIABILITY', 'EPF_PAID', 'ALLOWANCE', 'SETTLE'];
const CATEGORIES: Record<string, string[]> = {
  ASSET: ['LAND', 'BUILDING', 'VEHICLE', 'EQUIPMENT', 'FURNITURE', 'COMPUTER', 'INTANGIBLE'],
  OTHER_ASSET: ['PREPAID', 'LENT', 'OTHER', 'DEPOSIT', 'INVESTMENT'],
  OTHER_LIABILITY: ['BILL', 'TAX', 'CUSTOMER_DEPOSIT', 'OTHER']
};
export const ASSET_LABELS: Record<string, string> = {
  LAND: 'Land', BUILDING: 'Buildings', VEHICLE: 'Vehicles', EQUIPMENT: 'Machines and equipment',
  FURNITURE: 'Furniture and fittings', COMPUTER: 'Computers and phones', INTANGIBLE: 'Software and other rights'
};
const MONEY_ACCOUNTS = ['CASH', 'BANK'];
/** One change in the units of an item held in the store or on lorries */
export interface StockEvent { date: Date; productId: string; qty: number; kind: 'SALE' | 'FREE' | 'RETURN' | 'PURCHASE' | 'MOVE'; source: any }
const SETTLED = ['LOAN', 'OTHER_LIABILITY', 'OTHER_ASSET'];
const NEAR_ZERO = 0.005;

const endOf = (y: number, m: number, d: number) => new Date(y, m, d, 23, 59, 59, 999);
const parseDay = (value: unknown, localYmd: (d: Date) => string): Date => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
  const day = m ? endOf(+m[1], +m[2] - 1, +m[3]) : null;
  if (!day || localYmd(day) !== value) throw new Error('Choose a valid date.');
  return day;
};

export type BalanceSheetCore = ReturnType<typeof registerBalanceSheetRoutes>;

export function registerBalanceSheetRoutes(app: Express, h: Helpers) {
  const { roundMoney, localYmd } = h;
  const sum = <T>(list: T[], pick: (x: T) => number) => roundMoney(list.reduce((s, x) => s + (pick(x) || 0), 0));

  /** Everything that can change a balance, read once and used for each date */
  async function loadBooks() {
    const [entries, orders, payments, expenses, purchases, supplierPayments, customers, suppliers, products, lorryStocks, movements, snapshots, payrolls, advances] =
      await Promise.all([
        prisma.accountEntry.findMany({ orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] }),
        prisma.order.findMany({
          select: {
            id: true, orderNumber: true, paperBillNumber: true, customerId: true, createdAt: true, status: true, paymentMethod: true, paymentStatus: true, netTotal: true, paidAmount: true, cashReceived: true,
            subtotal: true, discountAmount: true, returnAmount: true, lorryId: true, customer: { select: { code: true } },
            allocations: { select: { amount: true, payment: { select: { chequeStatus: true } } } }
          }
        }),
        prisma.customerPayment.findMany({
          include: { customer: { select: { name: true } } }
        }),
        prisma.expense.findMany(),
        prisma.purchaseOrder.findMany({ where: { status: 'RECEIVED' }, include: { items: true } }),
        prisma.supplierPayment.findMany(),
        prisma.customer.findMany({ select: { id: true, code: true, name: true, companyName: true, phone: true, outstandingBalance: true, openingBalance: true, openingBalanceDate: true } }),
        prisma.supplier.findMany({ select: { id: true, code: true, name: true, phone: true, outstandingBalance: true } }),
        prisma.product.findMany({ select: { id: true, name: true, sku: true, unit: true, category: true, isRawMaterial: true, costPrice: true, currentStock: true, damageStock: true } }),
        prisma.lorryStock.findMany({ select: { productId: true, quantity: true } }),
        prisma.stockMovement.findMany({ select: { id: true, productId: true, type: true, quantity: true, isFreeIssue: true, referenceId: true, notes: true, createdAt: true } }),
        prisma.appSetting.findMany({ where: { key: { startsWith: 'daily-cash:' } } }),
        prisma.payroll.findMany({ where: { paymentStatus: { not: 'DRAFT' } }, include: { employee: { select: { fullName: true } } } }),
        prisma.salaryAdvance.findMany({
          where: { status: { not: 'CANCELLED' } }, include: { employee: { select: { fullName: true } }, payroll: { select: { createdAt: true } } }
        })
      ]);
    const parents = new Map(entries.filter((e) => e.type !== 'SETTLE').map((e) => [e.id, e]));
    const settlements = new Map<string, typeof entries>();
    for (const e of entries) {
      if (e.type === 'SETTLE' && e.parentId && parents.has(e.parentId)) settlements.set(e.parentId, [...(settlements.get(e.parentId) || []), e]);
    }

    // Money in (+) and out (-) of the cash box and the bank
    const flows: Array<{ account: string; date: Date; amount: number }> = [];
    const flow = (account: string, date: Date, amount: number) => {
      if (amount && MONEY_ACCOUNTS.includes(account)) flows.push({ account, date, amount });
    };
    const accountOf = (method: string | null) => ((method || 'CASH') === 'CASH' ? 'CASH' : 'BANK');
    for (const o of orders) {
      if (o.status !== 'CANCELLED') flow('CASH', o.createdAt, billParts(o).cash);
    }
    for (const p of payments) {
      const { cleared } = chequeDates(p);
      if (p.paymentMethod !== 'CHEQUE') flow(accountOf(p.paymentMethod), p.createdAt, p.amount);
      else if (cleared) flow('BANK', cleared, p.amount);
    }
    for (const e of expenses) flow(accountOf(e.paymentMethod), e.date, -e.amount);
    for (const p of purchases) flow(accountOf(p.paymentMethod), p.date, -p.paidAmount);
    for (const p of supplierPayments) flow(accountOf(p.paymentMethod), p.date, -p.amount);
    for (const e of entries) {
      if (['LOAN', 'CAPITAL', 'OTHER_LIABILITY'].includes(e.type)) flow(e.account, e.date, e.amount);
      else if (['ASSET', 'DRAWINGS', 'OTHER_ASSET', 'EPF_PAID'].includes(e.type)) flow(e.account, e.date, -e.amount);
      else if (e.type === 'TRANSFER') {
        flow(e.account, e.date, -e.amount);
        flow(e.account === 'CASH' ? 'BANK' : 'CASH', e.date, e.amount);
      } else if (e.type === 'SETTLE') {
        const parent = parents.get(e.parentId || '');
        if (parent) flow(e.account, e.date, ['ASSET', 'OTHER_ASSET'].includes(parent.type) ? e.amount : -e.amount);
      }
    }
    return { entries, settlements, flows, orders, payments, expenses, purchases, supplierPayments, customers, suppliers, products, lorryStocks, movements, snapshots, payrolls, advances };
  }
  type Books = Awaited<ReturnType<typeof loadBooks>>;

  /** Balance of the cash box or bank: the nearest counted balance plus (or minus) the money moved since */
  function moneyAt(b: Books, account: string, at: Date) {
    const counted = b.entries.filter((e) => e.type === 'BALANCE' && e.account === account);
    const anchor = [...counted].reverse().find((e) => e.date <= at) || counted[0];
    const moved = (after: Date | null, until: Date) =>
      b.flows.reduce((s, f) => (f.account === account && (!after || f.date > after) && f.date <= until ? s + f.amount : s), 0);
    if (!anchor) return { amount: roundMoney(moved(null, at)), counted: false };
    const anchorEnd = new Date(anchor.date);
    anchorEnd.setHours(23, 59, 59, 999); // counted after that day's work
    return { amount: roundMoney(anchorEnd <= at ? anchor.amount + moved(anchorEnd, at) : anchor.amount - moved(at, anchorEnd)), counted: true };
  }

  function receivablesAt(b: Books, at: Date) {
    const owed = new Map(b.customers.map((c) => [c.id, c.outstandingBalance || 0]));
    const add = (id: string, amount: number) => owed.set(id, (owed.get(id) || 0) + amount);
    for (const c of b.customers) if (c.openingBalanceDate && c.openingBalanceDate > at) add(c.id, -c.openingBalance);
    for (const o of b.orders) {
      if (o.createdAt > at && o.status !== 'CANCELLED') add(o.customerId, -billParts(o).receivable);
    }
    for (const p of b.payments) {
      if (p.createdAt > at) add(p.customerId, roundMoney(p.amount));
      const { bounced } = chequeDates(p);
      if (bounced && bounced > at) add(p.customerId, -roundMoney(p.amount));
    }
    return b.customers.map((c) => ({ label: c.name, amount: roundMoney(owed.get(c.id) || 0) }));
  }

  /** When a cheque was banked, cleared or bounced. Never before it was received, even if an earlier day was typed. */
  function chequeDates(p: { paymentMethod: string; chequeStatus: string | null; createdAt: Date; updatedAt: Date; depositDate: Date | null; clearedDate: Date | null; bouncedDate: Date | null }) {
    const from = (d: Date) => (d > p.createdAt ? d : p.createdAt);
    const isCheque = p.paymentMethod === 'CHEQUE';
    const cleared = isCheque && p.chequeStatus === 'CLEARED' ? from(p.clearedDate || p.updatedAt) : null;
    const bounced = isCheque && p.chequeStatus === 'BOUNCED' ? from(p.bouncedDate || p.updatedAt) : null;
    const closed = cleared || bounced;
    const banked = p.chequeStatus === 'DEPOSITED' ? p.depositDate || p.updatedAt : closed ? p.depositDate : null;
    const deposited = isCheque && banked && (!closed || from(banked) <= closed) ? from(banked) : null;
    return { cleared, bounced, closed, deposited };
  }

  function chequesAt(b: Books, at: Date) {
    const inHand: Detail[] = [];
    const deposited: Detail[] = [];
    for (const p of b.payments) {
      if (p.paymentMethod !== 'CHEQUE' || p.createdAt > at) continue;
      const { deposited: depositedOn, closed } = chequeDates(p);
      if (closed && closed <= at) continue;
      (depositedOn && depositedOn <= at ? deposited : inHand).push({ label: `${p.customer.name}${p.chequeNumber ? `, ${p.chequeNumber}` : ''}`, amount: p.amount });
    }
    return { inHand, deposited };
  }

  function suppliersAt(b: Books, at: Date) {
    const owed = new Map(b.suppliers.map((s) => [s.id, s.outstandingBalance || 0]));
    const add = (id: string, amount: number) => owed.has(id) && owed.set(id, owed.get(id)! + amount);
    for (const p of b.purchases) if (p.date > at) add(p.supplierId, -Math.max(0, p.totalAmount - p.paidAmount));
    for (const p of b.supplierPayments) if (p.date > at) add(p.supplierId, p.amount);
    return b.suppliers.map((s) => ({ label: s.name, amount: roundMoney(owed.get(s.id)!) }));
  }

  /**
   * Every change after a moment in the units held, free issue stock left out because it has no cost.
   * Bills and purchases count on their own date, not the day they were typed.
   */
  async function stockEvents(b: Books, after: Date | null): Promise<StockEvent[]> {
    const bills = await prisma.order.findMany({
      where: { ...(after ? { createdAt: { gt: after } } : {}), status: { not: 'CANCELLED' } },
      select: {
        id: true, orderNumber: true, lorryId: true, createdAt: true, items: { select: { productId: true, quantity: true, freeQuantity: true } },
        returns: { where: { returnType: 'RESALE' }, select: { productId: true, quantity: true } }
      }
    });
    const freeIssued = new Map<string, number>(); // free units that came out of free issue stock
    for (const m of b.movements) {
      const key = `${m.referenceId}|${m.productId}`;
      if (m.type === 'OUTBOUND' && m.isFreeIssue) freeIssued.set(key, (freeIssued.get(key) || 0) - m.quantity);
    }
    for (const s of b.snapshots) {
      const order = `CASH-${s.key.slice('daily-cash:'.length).replace(/-/g, '')}`;
      try {
        for (const [id, qty] of Object.entries(JSON.parse(s.value).fromFree || {})) freeIssued.set(`${order}|${id}`, Number(qty) || 0);
      } catch { /* unreadable totals: treated as no free stock used */ }
    }
    const events: StockEvent[] = [];
    const add = (date: Date, productId: string, qty: number, kind: StockEvent['kind'], source: any) => {
      if (qty && (!after || date > after)) events.push({ date, productId, qty, kind, source });
    };
    for (const o of bills) {
      for (const i of o.items) {
        add(o.createdAt, i.productId, -i.quantity, 'SALE', o);
        const key = `${o.orderNumber}|${i.productId}`;
        const fromFree = Math.min(i.freeQuantity || 0, freeIssued.get(key) || 0);
        if (freeIssued.has(key)) freeIssued.set(key, freeIssued.get(key)! - fromFree); // the same item can be on two lines
        if (!o.lorryId) add(o.createdAt, i.productId, -((i.freeQuantity || 0) - fromFree), 'FREE', o);
      }
      for (const r of o.returns) add(o.createdAt, r.productId, r.quantity, 'RETURN', o);
    }
    for (const p of b.purchases) for (const i of p.items) add(p.date, i.productId, i.quantity, 'PURCHASE', p);

    const documents = new Set([...b.orders.map((o) => o.orderNumber), ...b.purchases.map((p) => p.orderNumber)]);
    for (const m of b.movements) {
      if (m.isFreeIssue || (m.referenceId && documents.has(m.referenceId))) continue;
      if (['INBOUND', 'ADJUSTMENT', 'MANUFACTURING_CONSUMPTION', 'MANUFACTURING_OUTPUT'].includes(m.type)) add(m.createdAt, m.productId, m.quantity, 'MOVE', m);
    }
    return events;
  }

  /** Units of each item now, in the store and on lorries */
  function unitsNow(b: Books) {
    const units = new Map(b.products.map((p) => [p.id, p.currentStock]));
    for (const s of b.lorryStocks) if (units.has(s.productId)) units.set(s.productId, units.get(s.productId)! + s.quantity);
    return units;
  }
  const stockValue = (units: number, costPrice: number) => roundMoney(Math.max(0, Math.round(units * 10000) / 10000) * costPrice);

  async function stockAt(b: Books, at: Date) {
    const units = unitsNow(b);
    for (const e of await stockEvents(b, at)) if (units.has(e.productId)) units.set(e.productId, units.get(e.productId)! - e.qty);
    const groups = new Map<string, number>();
    for (const p of b.products) {
      const value = stockValue(units.get(p.id) || 0, p.costPrice);
      if (value > NEAR_ZERO) groups.set(p.category || 'Other', (groups.get(p.category || 'Other') || 0) + value);
    }
    return [...groups].map(([label, amount]) => ({ label, amount: roundMoney(amount) }));
  }

  function assetsAt(b: Books, at: Date): AssetRow[] {
    return b.entries
      .filter((e) => e.type === 'ASSET' && e.date <= at && !(b.settlements.get(e.id) || []).some((s) => s.date <= at))
      .map((e) => {
        const depreciation = depreciationOf(e, at);
        return {
          id: e.id, name: e.name, category: ASSET_LABELS[e.category || ''] || 'Other assets', date: localYmd(e.date),
          cost: e.amount, depreciation, value: roundMoney(e.amount - depreciation)
        };
      });
  }
  /** Straight line: the same amount for each day of use */
  function depreciationOf(e: Books['entries'][number], at: Date) {
    if (!e.lifeYears || at <= e.date) return 0;
    const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date(e.date).setHours(0, 0, 0, 0)) / 86400000);
    const used = Math.min(1, days / (e.lifeYears * 365.25));
    return roundMoney(Math.max(0, e.amount - e.residualValue) * used);
  }

  /** What is still open on a loan, debt or amount owed to the business */
  const openAt = (b: Books, type: string, at: Date) =>
    b.entries.filter((e) => e.type === type && e.date <= at)
      .map((e) => ({ entry: e, open: roundMoney(e.amount - sum((b.settlements.get(e.id) || []).filter((s) => s.date <= at), (s) => s.amount)) }))
      .filter((x) => x.open > NEAR_ZERO);

  /** Splits a debt into the part to pay within 12 months and the rest, assuming equal monthly payments */
  const withinYear = (open: number, dueDate: Date | null, at: Date, whole: boolean) => {
    if (!dueDate) return open; // can be asked for at any time
    const months = (dueDate.getFullYear() - at.getFullYear()) * 12 + dueDate.getMonth() - at.getMonth();
    if (months <= 12) return open;
    return whole ? 0 : roundMoney((open * 12) / months);
  };

  const allowanceAt = (b: Books, at: Date) => [...b.entries].reverse().find((e) => e.type === 'ALLOWANCE' && e.date <= at)?.amount || 0;
  const salariesOwedAt = (b: Books, at: Date) =>
    b.payrolls.filter((p) => p.createdAt <= at && (p.paymentStatus !== 'PAID' || (p.paidAt && p.paidAt > at)))
      .map((p) => ({ label: `${p.employee.fullName}, ${p.month}/${p.year}`, amount: p.netPayable }));
  const epfEarnedAt = (b: Books, at: Date) =>
    sum(b.payrolls.filter((p) => p.createdAt <= at), (p) => p.epfDeduction + p.employerEpf + p.employerEtf);
  const advancesAt = (b: Books, at: Date) =>
    b.advances.filter((a) => a.date <= at && !(a.payroll && a.payroll.createdAt <= at) && (a.status === 'PENDING' || a.payroll))
      .map((a) => ({ label: a.employee.fullName, amount: a.amount }));

  async function sheetAt(b: Books, at: Date, yearStart: Date) {
    const lines: Line[] = [];
    const put = (section: Section, key: string, label: string, details: Detail[], note?: string, amount = sum(details, (d) => d.amount)) => {
      const rows = details.filter((d) => Math.abs(d.amount) > NEAR_ZERO).sort((x, y) => y.amount - x.amount);
      lines.push({ key, section, label, amount: roundMoney(amount), details: rows, note });
    };
    const only = (list: Detail[], sign: 1 | -1) => list.filter((d) => d.amount * sign > NEAR_ZERO).map((d) => ({ ...d, amount: Math.abs(d.amount) }));

    // ---- Assets
    const cash = moneyAt(b, 'CASH', at);
    const bank = moneyAt(b, 'BANK', at);
    put('currentAssets', 'cash', 'Cash in hand', [], undefined, cash.amount);
    put('currentAssets', 'bank', 'Cash at bank', [], undefined, Math.max(0, bank.amount));
    const cheques = chequesAt(b, at);
    put('currentAssets', 'cheques', 'Cheques in hand', cheques.inHand);
    put('currentAssets', 'chequesDeposited', 'Cheques waiting to clear', cheques.deposited);
    const customers = receivablesAt(b, at);
    put('currentAssets', 'customers', 'Owed by customers', only(customers, 1));
    const allowance = allowanceAt(b, at);
    put('currentAssets', 'allowance', 'Less: debts that may not be paid', [], undefined, -allowance);
    put('currentAssets', 'stock', 'Stock', await stockAt(b, at), 'At cost price. Damaged and free issue stock is not counted.');
    const suppliers = suppliersAt(b, at);
    put('currentAssets', 'supplierAdvances', 'Paid in advance to suppliers', only(suppliers, -1));
    put('currentAssets', 'staffAdvances', 'Salary advances to staff', advancesAt(b, at));
    const otherAssets = openAt(b, 'OTHER_ASSET', at);
    const isLongTerm = (c: string | null) => c === 'DEPOSIT' || c === 'INVESTMENT';
    const pick = (list: typeof otherAssets, test: (c: string | null) => boolean) =>
      list.filter((x) => test(x.entry.category)).map((x) => ({ label: x.entry.name, amount: x.open }));
    put('currentAssets', 'prepaid', 'Expenses paid in advance', pick(otherAssets, (c) => c === 'PREPAID'));
    put('currentAssets', 'otherCurrent', 'Other money owed to the business', pick(otherAssets, (c) => !isLongTerm(c) && c !== 'PREPAID'));

    const assets = assetsAt(b, at);
    for (const label of [...Object.values(ASSET_LABELS), 'Other assets']) {
      const rows = assets.filter((a) => a.category === label);
      put('fixedAssets', `asset:${label}`, label, rows.map((a) => ({ label: a.name, amount: a.value })), 'Cost less depreciation to this date.');
    }
    put('fixedAssets', 'deposits', 'Long-term deposits', pick(otherAssets, (c) => c === 'DEPOSIT'));
    put('fixedAssets', 'investments', 'Investments', pick(otherAssets, (c) => c === 'INVESTMENT'));

    // ---- Liabilities
    put('currentLiabilities', 'overdraft', 'Bank overdraft', [], undefined, Math.max(0, -bank.amount));
    put('currentLiabilities', 'suppliers', 'Owed to suppliers', only(suppliers, 1));
    put('currentLiabilities', 'customerCredit', 'Customers paid in advance', only(customers, -1));
    const salaries = salariesOwedAt(b, at);
    put('currentLiabilities', 'salaries', 'Salaries to pay', salaries);
    const epfPaid = sum(b.entries.filter((e) => e.type === 'EPF_PAID' && e.date <= at), (e) => e.amount);
    put('currentLiabilities', 'epf', 'EPF and ETF to pay', [], undefined, Math.max(0, epfEarnedAt(b, at) - epfPaid));
    const debts = openAt(b, 'OTHER_LIABILITY', at).map((x) => ({ ...x, soon: withinYear(x.open, x.entry.dueDate, at, true) }));
    const debt = (test: (c: string | null) => boolean) => debts.filter((x) => test(x.entry.category)).map((x) => ({ label: x.entry.name, amount: x.soon }));
    put('currentLiabilities', 'bills', 'Unpaid bills', debt((c) => c === 'BILL'));
    put('currentLiabilities', 'tax', 'Tax to pay', debt((c) => c === 'TAX'));
    put('currentLiabilities', 'customerDeposits', 'Deposits held for customers', debt((c) => c === 'CUSTOMER_DEPOSIT'));
    put('currentLiabilities', 'otherDebts', 'Other debts', debt((c) => !['BILL', 'TAX', 'CUSTOMER_DEPOSIT'].includes(c || '')));
    const loans = openAt(b, 'LOAN', at).map((x) => ({ ...x, soon: withinYear(x.open, x.entry.dueDate, at, false) }));
    put('currentLiabilities', 'loansSoon', 'Loans to repay within 12 months', loans.map((x) => ({ label: x.entry.name, amount: x.soon })), 'Taken as equal monthly payments up to the final payment date. A loan without that date is counted here in full.');
    put('longTermLiabilities', 'loansLater', 'Loans to repay after 12 months', loans.map((x) => ({ label: x.entry.name, amount: roundMoney(x.open - x.soon) })));
    put('longTermLiabilities', 'debtsLater', 'Other debts due after 12 months', debts.map((x) => ({ label: x.entry.name, amount: roundMoney(x.open - x.soon) })));

    // ---- Equity
    const upTo = (type: string) => b.entries.filter((e) => e.type === type && e.date <= at);
    put('equity', 'capital', "Owner's capital", upTo('CAPITAL').map((e) => ({ label: `${e.name}, ${localYmd(e.date)}`, amount: e.amount })));

    const before = new Date(yearStart.getTime() - 1);
    const change = (value: (d: Date) => number) => roundMoney(value(at) - value(before));
    const pnl = (await h.computeProfitAndLoss(yearStart, at)).summary;
    const inYear = (d: Date) => d >= yearStart && d <= at;
    // Wear in the year, also for assets sold during it, and the gain or loss on those sales
    let worn = 0;
    let gains = 0;
    for (const e of b.entries.filter((x) => x.type === 'ASSET' && x.date <= at)) {
      const sale = (b.settlements.get(e.id) || [])[0];
      const end = sale && sale.date < at ? sale.date : at;
      if (end > before) worn += depreciationOf(e, end) - depreciationOf(e, before);
      if (sale && inYear(sale.date)) gains += sale.amount - (e.amount - depreciationOf(e, sale.date));
    }
    const accrued = b.entries.filter((e) => e.type === 'OTHER_LIABILITY' && e.account === 'NONE' && ['BILL', 'TAX'].includes(e.category || '') && inYear(e.date));
    const profit: Detail[] = [
      { label: 'Sales less cost of goods', amount: roundMoney(pnl.grossProfit) },
      { label: 'Expenses', amount: -roundMoney(pnl.totalExpenses) },
      { label: 'Depreciation', amount: -roundMoney(worn) },
      { label: 'Gain or loss on assets sold', amount: roundMoney(gains) },
      { label: 'Unpaid bills and taxes', amount: -sum(accrued, (e) => e.amount) },
      { label: 'Salaries, EPF and ETF not paid yet', amount: -change((d) => sum(salariesOwedAt(b, d), (s) => s.amount) + epfEarnedAt(b, d)) },
      { label: 'Salary advances still to be deducted', amount: change((d) => sum(advancesAt(b, d), (a) => a.amount)) },
      { label: 'Debts that may not be paid', amount: -change((d) => allowanceAt(b, d)) }
    ];
    const profitTotal = sum(profit, (p) => p.amount);
    const drawings = upTo('DRAWINGS');

    const total = (s: Section) => sum(lines.filter((l) => l.section === s), (l) => l.amount);
    const totalAssets = roundMoney(total('currentAssets') + total('fixedAssets'));
    const totalLiabilities = roundMoney(total('currentLiabilities') + total('longTermLiabilities'));
    const netWorth = roundMoney(totalAssets - totalLiabilities);
    const earlier = roundMoney(netWorth - total('equity') - profitTotal + sum(drawings, (e) => e.amount));
    put('equity', 'earlier', 'Earlier profits and opening balances', [], 'The part of the business value not explained by the other lines: profits from earlier years, what the business had when the app was started, stock corrections and cost price changes.', earlier);
    lines.push({
      key: 'profit', section: 'equity', label: profitTotal < 0 ? 'Loss this financial year' : 'Profit this financial year', amount: profitTotal,
      details: profit.filter((p) => Math.abs(p.amount) > NEAR_ZERO), note: `From ${yearStart.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}. Uses the same figures as the Profit & Loss report.`
    });
    put('equity', 'drawings', 'Less: money taken by the owner', drawings.map((e) => ({ label: `${e.name}, ${localYmd(e.date)}`, amount: -e.amount })));

    return {
      lines, assets, cashCounted: cash.counted, bankCounted: bank.counted, cashNegative: cash.amount < -NEAR_ZERO,
      totals: {
        currentAssets: total('currentAssets'), fixedAssets: total('fixedAssets'), assets: totalAssets,
        currentLiabilities: total('currentLiabilities'), longTermLiabilities: total('longTermLiabilities'), liabilities: totalLiabilities,
        equity: total('equity')
      },
      damagedAtCost: sum(b.products, (p) => Math.max(0, p.damageStock) * p.costPrice)
    };
  }

  /** First day of the financial year a date falls in */
  const yearStartOf = (at: Date, month: number) =>
    new Date(at.getMonth() + 1 >= month ? at.getFullYear() : at.getFullYear() - 1, month - 1, 1);

  const ALWAYS_SHOWN = ['cash', 'bank', 'customers', 'stock', 'suppliers', 'capital', 'earlier', 'profit'];

  app.get('/api/balance-sheet', async (req: Request, res: Response) => {
    try {
      const at = parseDay(req.query.date || localYmd(new Date()), localYmd);
      if (localYmd(at) > localYmd(new Date())) throw new Error('Choose today or an earlier date.');
      const compareAt = req.query.compare ? parseDay(req.query.compare, localYmd) : null;
      if (compareAt && compareAt >= at) throw new Error('Compare with an earlier date.');
      const month = Math.min(12, Math.max(1, Number((await h.getSettings()).financialYearStartMonth) || 4));

      const books = await loadBooks();
      const now = await sheetAt(books, at, yearStartOf(at, month));
      const then = compareAt ? await sheetAt(books, compareAt, yearStartOf(compareAt, month)) : null;
      const previous = new Map(then?.lines.map((l) => [l.key, l.amount]) || []);

      res.json({
        date: localYmd(at),
        compareDate: compareAt ? localYmd(compareAt) : null,
        yearStart: localYmd(yearStartOf(at, month)),
        yearStartMonth: month,
        lines: now.lines
          .map((l) => ({ ...l, previous: then ? previous.get(l.key) || 0 : null }))
          .filter((l) => ALWAYS_SHOWN.includes(l.key) || Math.abs(l.amount) > NEAR_ZERO || Math.abs(l.previous || 0) > NEAR_ZERO),
        totals: now.totals,
        previousTotals: then?.totals || null,
        assets: now.assets,
        damagedAtCost: now.damagedAtCost,
        missing: { cash: !now.cashCounted, bank: !now.bankCounted },
        cashNegative: now.cashNegative
      });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  });

  // ---------------------------------------------------------------- entries typed by the office
  app.get('/api/balance-sheet/entries', async (_req: Request, res: Response) => {
    try {
      res.json(await prisma.accountEntry.findMany({ orderBy: [{ date: 'desc' }, { createdAt: 'desc' }] }));
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  async function readEntry(body: any, id?: string) {
    const existing = id ? await prisma.accountEntry.findUnique({ where: { id } }) : null;
    if (id && !existing) throw new Error('This entry no longer exists. Refresh the page.');
    const type = existing?.type || String(body?.type || '');
    if (!ENTRY_TYPES.includes(type)) throw new Error('Choose what you want to add.');

    const number = (v: unknown) => (v === '' || v === null || v === undefined ? NaN : Number(v));
    const amount = roundMoney(number(body.amount));
    if (!Number.isFinite(number(body.amount))) throw new Error('Enter the amount.');
    const day = parseDay(body.date, localYmd);
    if (localYmd(day) > localYmd(new Date())) throw new Error('The date cannot be in the future.');
    const date = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 12);

    const parentId = type === 'SETTLE' ? existing?.parentId || String(body.parentId || '') : null;
    const parent = parentId ? await prisma.accountEntry.findUnique({ where: { id: parentId } }) : null;
    const sellsAsset = parent?.type === 'ASSET';
    const zeroAllowed = type === 'BALANCE' || type === 'ALLOWANCE' || sellsAsset;
    if (amount < 0 && !(type === 'BALANCE' && body.account === 'BANK')) throw new Error('The amount cannot be below zero.');
    if (amount === 0 && !zeroAllowed) throw new Error('Enter an amount above zero.');

    let account = String(body.account || 'NONE');
    if (type === 'ALLOWANCE') account = 'NONE';
    if (account !== 'NONE' && !MONEY_ACCOUNTS.includes(account)) throw new Error('Choose cash or bank.');
    if (account === 'NONE' && ['BALANCE', 'TRANSFER', 'EPF_PAID', 'DRAWINGS'].includes(type)) throw new Error('Choose cash or bank.');

    const categories = CATEGORIES[type];
    const category = categories ? String(body.category || '') : null;
    if (categories && !categories.includes(category!)) throw new Error('Choose the kind.');

    const defaults: Record<string, string> = {
      BALANCE: account === 'CASH' ? 'Cash counted' : 'Bank balance', TRANSFER: account === 'CASH' ? 'Cash put in the bank' : 'Cash taken from the bank',
      CAPITAL: 'Money put in', DRAWINGS: 'Money taken', EPF_PAID: 'EPF and ETF payment', ALLOWANCE: 'Debts that may not be paid', SETTLE: parent?.name || ''
    };
    const name = String(body.name || '').trim().slice(0, 120) || defaults[type] || '';
    if (!name) throw new Error('Enter a name.');

    let lifeYears: number | null = null;
    let residualValue = 0;
    if (type === 'ASSET' && category !== 'LAND') {
      const life = number(body.lifeYears);
      if (Number.isFinite(life)) {
        if (life <= 0 || life > 100) throw new Error('Years of use must be between 1 and 100.');
        lifeYears = life;
      }
      residualValue = roundMoney(number(body.residualValue) || 0);
      if (residualValue < 0 || residualValue > amount) throw new Error('The value at the end cannot be more than the cost.');
    }
    let dueDate: Date | null = null;
    if (['LOAN', 'OTHER_LIABILITY'].includes(type) && body.dueDate) {
      dueDate = parseDay(body.dueDate, localYmd);
      if (dueDate < date) throw new Error('The final payment date must be after the start date.');
    }

    if (type === 'SETTLE') {
      if (!parent || ![...SETTLED, 'ASSET'].includes(parent.type)) throw new Error('The entry this belongs to no longer exists.');
      if (localYmd(date) < localYmd(parent.date)) throw new Error(`The date cannot be before ${localYmd(parent.date)}, when it started.`);
      const others = (await prisma.accountEntry.findMany({ where: { parentId: parent.id } })).filter((s) => s.id !== id);
      if (sellsAsset && others.length) throw new Error('This asset is already sold or written off.');
      const open = roundMoney(parent.amount - sum(others, (s) => s.amount));
      if (!sellsAsset && amount > open + NEAR_ZERO) throw new Error(`Only ${open.toFixed(2)} is still open.`);
      // Paying a debt with no money moving would make it disappear without a reason
      if (!sellsAsset && account === 'NONE') throw new Error('Choose cash or bank.');
      if (sellsAsset && amount > 0 && account === 'NONE') throw new Error('Choose where the money went.');
      if (sellsAsset && amount === 0) account = 'NONE';
    } else if (existing) {
      const children = await prisma.accountEntry.findMany({ where: { parentId: existing.id } });
      if (SETTLED.includes(type) && amount < sum(children, (c) => c.amount) - NEAR_ZERO) throw new Error('The amount cannot be less than what is already paid on it.');
      if (children.some((c) => localYmd(c.date) < localYmd(date))) throw new Error('The date cannot be after a payment or sale already recorded on it.');
    }
    return { type, name, category, amount, date, account, parentId, dueDate, lifeYears, residualValue, notes: String(body.notes || '').trim().slice(0, 500) || null };
  }

  app.post('/api/balance-sheet/entries', async (req: Request, res: Response) => {
    try {
      res.status(201).json(await prisma.accountEntry.create({ data: await readEntry(req.body) }));
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  });

  app.put('/api/balance-sheet/entries/:id', async (req: Request, res: Response) => {
    try {
      res.json(await prisma.accountEntry.update({ where: { id: req.params.id }, data: await readEntry(req.body, req.params.id) }));
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  });

  // Deleting a loan, debt or asset also deletes the payments or sale recorded on it
  app.delete('/api/balance-sheet/entries/:id', async (req: Request, res: Response) => {
    try {
      await prisma.accountEntry.deleteMany({ where: { OR: [{ id: req.params.id }, { parentId: req.params.id }] } });
      res.json({ success: true });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  });

  return { loadBooks, sheetAt, yearStartOf, stockEvents, unitsNow, stockValue, chequeDates, depreciationOf, parseDay: (v: unknown) => parseDay(v, localYmd) };
}
