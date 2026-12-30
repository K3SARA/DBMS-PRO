import type { Express, Request, Response } from 'express';
import { prisma } from './prisma';

/**
 * Daily Entry: the office types only the credit and cheque bills one by one, then the day's TOTAL
 * sold per item (from the reps' own app). Cash = total - bills already entered, saved as a single
 * cash bill per day (order number CASH-YYYYMMDD) without customer details.
 */
export const CASH_BILL_PREFIX = 'CASH-';
const SNAPSHOT_PREFIX = 'daily-cash:';
const EPS = 0.0005;

export const isDailyCashBill = (o: { orderNumber: string }) => /^CASH-\d{8}$/.test(o.orderNumber);

/** Forget typed totals when the database is wiped or replaced by a backup */
export const clearDailyEntryTotals = () =>
  prisma.appSetting.deleteMany({ where: { key: { startsWith: SNAPSHOT_PREFIX } } });

interface Helpers {
  parseQty: (v: any) => number;
  roundQty: (n: number) => number;
  roundMoney: (n: number) => number;
  localYmd: (d: Date) => string;
  assertQtyAllowed: (product: { name: string; unit?: string | null }, ...qtys: number[]) => void;
  withBillingSplit: (o: any) => any;
  isBillTimeCheque: (p: any) => boolean;
}

interface Qty { sold: number; free: number; good: number; damage: number }
interface TotalRow extends Qty { productId: string; unitPrice: number }
interface Snapshot {
  rows: TotalRow[];
  /** Units of each product that were taken from the free-issue stock, so a correction puts them back there */
  fromFree: Record<string, number>;
}

const FIELDS = ['sold', 'free', 'good', 'damage'] as const;
const zero = (): Qty => ({ sold: 0, free: 0, good: 0, damage: 0 });

/** Units per product on a set of bills */
const unitsOf = (orders: any[]): Map<string, Qty> => {
  const map = new Map<string, Qty>();
  const at = (id: string) => {
    if (!map.has(id)) map.set(id, zero());
    return map.get(id)!;
  };
  for (const o of orders) {
    for (const i of o.items || []) {
      at(i.productId).sold += i.quantity || 0;
      at(i.productId).free += i.freeQuantity || 0;
    }
    for (const r of o.returns || []) {
      at(r.productId)[r.returnType === 'RESALE' ? 'good' : 'damage'] += r.quantity || 0;
    }
  }
  return map;
};

const billInclude = {
  customer: true,
  items: { include: { product: true } },
  returns: { include: { product: true } },
  allocations: { select: { amount: true, payment: { select: { chequeStatus: true } } } }
};

export function registerDailyEntryRoutes(app: Express, h: Helpers) {
  const { parseQty, roundQty, roundMoney, localYmd } = h;

  /** Checks the date and gives the day's bounds in business time */
  const dayOf = (value: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
    const start = m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
    if (!start || localYmd(start) !== value) throw new Error('Choose a valid date.');
    const end = new Date(start);
    end.setHours(23, 59, 59, 999);
    return { start, end, orderNumber: CASH_BILL_PREFIX + value.replace(/-/g, '') };
  };

  /** Bills typed one by one that day. Counter walk-ins are not in the reps' totals, so they are left out. */
  const individualBills = (db: any, start: Date, end: Date) =>
    db.order.findMany({
      where: {
        createdAt: { gte: start, lte: end },
        status: { not: 'CANCELLED' },
        customer: { code: { not: 'WALK-IN' } }
      },
      include: billInclude,
      orderBy: { createdAt: 'asc' }
    });

  const readSnapshot = async (db: any, date: string): Promise<Snapshot | null> => {
    const row = await db.appSetting.findUnique({ where: { key: SNAPSHOT_PREFIX + date } });
    if (!row) return null;
    try {
      return JSON.parse(row.value);
    } catch {
      return null;
    }
  };

  app.get('/api/daily-entry/:date', async (req: Request, res: Response) => {
    try {
      const { start, end, orderNumber } = dayOf(req.params.date);
      const [bills, cashOrder, snapshot] = await Promise.all([
        individualBills(prisma, start, end),
        prisma.order.findUnique({ where: { orderNumber }, include: billInclude }),
        readSnapshot(prisma, req.params.date)
      ]);
      const cashBill = cashOrder && cashOrder.status !== 'CANCELLED' ? cashOrder : null;
      const billed = unitsOf(bills);
      const cashUnits = unitsOf(cashBill ? [cashBill] : []);

      let totals: TotalRow[] = snapshot?.rows || [];
      if (!snapshot && cashBill) {
        // Restored from a backup: rebuild the day's totals from the bills themselves
        const priceOf = new Map(cashBill.items.map((i: any) => [i.productId, i.unitPrice]));
        totals = [...new Set([...billed.keys(), ...cashUnits.keys()])].map((productId) => {
          const b = billed.get(productId) || zero();
          const c = cashUnits.get(productId) || zero();
          return {
            productId,
            unitPrice: (priceOf.get(productId) as number) ?? -1,
            sold: roundQty(b.sold + c.sold),
            free: roundQty(b.free + c.free),
            good: roundQty(b.good + c.good),
            damage: roundQty(b.damage + c.damage)
          };
        });
      }

      // A credit/cheque bill added, edited or cancelled after the cash was saved changes the cash part
      const outOfDate = !!snapshot && snapshot.rows.some((r) => {
        const b = billed.get(r.productId) || zero();
        const c = cashUnits.get(r.productId) || zero();
        return FIELDS.some((f) => Math.abs(r[f] - b[f] - c[f]) > EPS);
      }) || (!!snapshot && [...billed.keys()].some((id) => !snapshot.rows.some((r) => r.productId === id)));

      res.json({
        date: req.params.date,
        bills: bills.map(h.withBillingSplit),
        cashBill: cashBill ? h.withBillingSplit(cashBill) : null,
        totals,
        saved: !!snapshot || !!cashBill,
        outOfDate
      });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  });

  // Save (or correct) the day's cash bill from the day's total quantities
  app.put('/api/daily-entry/:date/cash', async (req: Request, res: Response) => {
    try {
      const date = req.params.date;
      const { start, end, orderNumber } = dayOf(date);
      const today = localYmd(new Date());
      if (date > today) throw new Error('You cannot save sales for a future date.');
      if (!Array.isArray(req.body?.rows)) throw new Error('Item totals are required.');

      const rows = new Map<string, TotalRow>();
      for (const r of req.body.rows) {
        const productId = String(r.productId || '');
        if (rows.has(productId)) throw new Error('The same item was sent twice.');
        const price = parseFloat(r.unitPrice);
        const row: TotalRow = {
          productId,
          unitPrice: Number.isFinite(price) && price >= 0 ? price : -1,
          sold: parseQty(r.sold), free: parseQty(r.free), good: parseQty(r.good), damage: parseQty(r.damage)
        };
        if (FIELDS.some((f) => row[f] > 0)) rows.set(productId, row);
      }
      const rawDiscount = parseFloat(req.body.discountAmount);
      const discountAmount = Number.isFinite(rawDiscount) ? roundMoney(Math.max(0, rawDiscount)) : 0;

      await prisma.$transaction(async (tx: any) => {
        const bills = await individualBills(tx, start, end);
        const billed = unitsOf(bills);
        const existing = await tx.order.findUnique({ where: { orderNumber }, include: { items: true, returns: true } });
        const active = existing && existing.status !== 'CANCELLED' ? existing : null;
        const before = unitsOf(active ? [active] : []);
        const oldFromFree = (active && (await readSnapshot(tx, date))?.fromFree) || {};

        const ids = [...new Set([...rows.keys(), ...billed.keys(), ...before.keys()])];
        const products = new Map<string, any>(
          (await tx.product.findMany({ where: { id: { in: ids } } })).map((p: any) => [p.id, p])
        );

        // 1. Cash part of each item = day's total - bills entered one by one
        const problems: string[] = [];
        const after = new Map<string, Qty>();
        const labels = { sold: 'sold', free: 'free', good: 'good returns', damage: 'damaged returns' };
        for (const id of ids) {
          const product = products.get(id);
          if (!product) throw new Error('An item on this page no longer exists. Refresh and try again.');
          const total = rows.get(id) || zero();
          const b = billed.get(id) || zero();
          h.assertQtyAllowed(product, total.sold, total.free, total.good, total.damage);
          const cash = zero();
          for (const f of FIELDS) {
            cash[f] = roundQty(total[f] - b[f]);
            if (cash[f] < 0) {
              problems.push(`${product.name}: total ${labels[f]} is ${total[f]}, but the credit and cheque bills already have ${roundQty(b[f])}`);
            }
          }
          after.set(id, cash);
        }
        if (problems.length) throw new Error(problems.join('\n'));

        // 2. Stock: change it only by the difference from what was saved before
        const fromFree: Record<string, number> = {};
        const updates: Array<() => Promise<any>> = [];
        const note = `Cash sales ${date}`;
        const move = (productId: string, type: string, quantity: number, text: string) =>
          updates.push(() => tx.stockMovement.create({ data: { productId, type, quantity, referenceId: orderNumber, notes: text } }));

        for (const id of ids) {
          const product = products.get(id);
          const old = before.get(id) || zero();
          const now = after.get(id)!;
          const oldOut = roundQty(old.sold + old.free);
          const newOut = roundQty(now.sold + now.free);
          const oldFree = Math.min(oldFromFree[id] || 0, oldOut);
          if (FIELDS.every((f) => Math.abs(old[f] - now[f]) < EPS)) {
            if (oldFree > 0) fromFree[id] = oldFree;
            continue;
          }
          // As if the earlier version of this cash bill was never saved
          const regular = product.currentStock + (oldOut - oldFree) - old.good + now.good;
          const freeStock = product.freeStock + oldFree;
          let takeFree = Math.min(Math.max(0, freeStock), now.free);
          let takeRegular = newOut - takeFree;
          if (takeRegular > regular + EPS) {
            const extra = Math.min(Math.max(0, freeStock - takeFree), takeRegular - Math.max(0, regular));
            takeFree += extra;
            takeRegular -= extra;
          }
          if (takeRegular > 0 && takeRegular > regular + EPS) {
            problems.push(`${product.name}: not enough stock. Cash sales need ${newOut}, only ${roundQty(Math.max(0, regular) + Math.max(0, freeStock))} in stock`);
            continue;
          }
          if (takeFree > 0) fromFree[id] = roundQty(takeFree);
          const data = {
            currentStock: roundQty(regular - takeRegular),
            freeStock: roundQty(freeStock - takeFree),
            damageStock: roundQty(product.damageStock - old.damage + now.damage)
          };
          updates.push(() => tx.product.update({ where: { id }, data }));

          const out = roundQty(newOut - oldOut);
          if (out > 0) move(id, 'OUTBOUND', -out, note);
          if (out < 0) move(id, 'RETURN', -out, `${note} corrected: units back to stock`);
          const good = roundQty(now.good - old.good);
          if (good !== 0) move(id, good > 0 ? 'RETURN' : 'ADJUSTMENT', good, `${note}: good condition returns`);
          const damage = roundQty(now.damage - old.damage);
          if (damage !== 0) move(id, damage > 0 ? 'DAMAGE_RETURN' : 'ADJUSTMENT', damage, `${note}: damaged returns`);
        }
        if (problems.length) throw new Error(problems.join('\n'));
        for (const run of updates) await run();

        // 3. The bill itself
        const createdAt = active?.createdAt || (date === today ? new Date() : new Date(start.getTime() + 12 * 3600000));
        const items: any[] = [];
        const returns: any[] = [];
        for (const id of ids) {
          const q = after.get(id)!;
          const typed = rows.get(id)?.unitPrice ?? -1;
          const unitPrice = typed >= 0 ? typed : products.get(id).unitPrice;
          if (q.sold > 0 || q.free > 0) {
            items.push({ productId: id, quantity: q.sold, freeQuantity: q.free, unitPrice, lineTotal: roundMoney(q.sold * unitPrice) });
          }
          for (const [qty, returnType] of [[q.good, 'RESALE'], [q.damage, 'DAMAGE']] as Array<[number, string]>) {
            if (qty > 0) {
              returns.push({
                productId: id, quantity: qty, unitPrice, total: roundMoney(qty * unitPrice), returnType, createdAt,
                reason: returnType === 'DAMAGE' ? 'Market return / Damaged / Expired' : 'Good condition return'
              });
            }
          }
        }

        if (existing) {
          await tx.orderItem.deleteMany({ where: { orderId: existing.id } });
          await tx.orderReturn.deleteMany({ where: { orderId: existing.id } });
        }
        const subtotal = roundMoney(items.reduce((s, i) => s + i.lineTotal, 0));
        const returnAmount = roundMoney(returns.reduce((s, r) => s + r.total, 0));
        const netTotal = roundMoney(subtotal - discountAmount - returnAmount);
        if (netTotal < 0) throw new Error('Returns and discount are more than the cash sales. Check the quantities.');

        const isEmpty = items.length === 0 && returns.length === 0;
        const bill = {
          status: isEmpty ? 'CANCELLED' : 'DELIVERED',
          paymentStatus: 'PAID', paymentMethod: 'CASH',
          subtotal, discountAmount, taxAmount: 0, returnAmount, netTotal,
          cashReceived: netTotal, paidAmount: netTotal, balanceAmount: 0,
          notes: `Cash sales of ${date} (all cash bills together)`,
          createdAt
        };
        if (existing) {
          await tx.order.update({ where: { id: existing.id }, data: { ...bill, items: { create: items }, returns: { create: returns } } });
        } else if (!isEmpty) {
          const customer = await tx.customer.upsert({
            where: { code: 'WALK-IN' },
            update: {},
            create: {
              code: 'WALK-IN', name: 'Walk-in Cash Customer', companyName: 'Counter Customer', phone: '—',
              deliveryAddress: 'Direct Warehouse Sales Counter', city: 'Warehouse Counter', creditLimit: 0
            }
          });
          await tx.order.create({
            data: { orderNumber, customerId: customer.id, ...bill, items: { create: items }, returns: { create: returns } }
          });
        }

        const value = JSON.stringify({ rows: [...rows.values()], fromFree } as Snapshot);
        const key = SNAPSHOT_PREFIX + date;
        await tx.appSetting.upsert({ where: { key }, update: { value }, create: { key, value } });
      }, { timeout: 30000, maxWait: 10000 });

      res.json({ success: true });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  });

  // Everything on the simple dashboard
  app.get('/api/reports/office-overview', async (req: Request, res: Response) => {
    try {
      const now = new Date();
      const from = req.query.from ? new Date(String(req.query.from)) : new Date(new Date().setHours(0, 0, 0, 0));
      const to = req.query.to ? new Date(String(req.query.to)) : new Date(new Date().setHours(23, 59, 59, 999));
      const range = { gte: from, lte: to };

      const [orders, payments, owing, openCheques, products, todayBill, todaySnapshot] = await Promise.all([
        prisma.order.findMany({ where: { createdAt: range, status: { not: 'CANCELLED' } }, include: billInclude }),
        prisma.customerPayment.findMany({
          where: { createdAt: range },
          include: { allocations: { select: { amount: true, order: { select: { paymentMethod: true, createdAt: true } } } } }
        }),
        prisma.customer.findMany({
          where: { outstandingBalance: { gt: 0.009 }, code: { not: 'WALK-IN' } },
          select: { id: true, name: true, companyName: true, phone: true, city: true, outstandingBalance: true },
          orderBy: { outstandingBalance: 'desc' }
        }),
        prisma.customerPayment.findMany({
          where: { paymentMethod: 'CHEQUE', OR: [{ chequeStatus: { in: ['PENDING', 'DEPOSITED', 'BOUNCED'] } }, { chequeStatus: null }] },
          select: {
            id: true, amount: true, chequeNumber: true, bankName: true, chequeDate: true, chequeStatus: true, bouncedDate: true,
            customer: { select: { name: true, phone: true } }
          },
          orderBy: { chequeDate: 'asc' }
        }),
        prisma.product.findMany(),
        prisma.order.findUnique({
          where: { orderNumber: CASH_BILL_PREFIX + localYmd(now).replace(/-/g, '') }, select: { status: true }
        }),
        readSnapshot(prisma, localYmd(now))
      ]);

      const bills = orders.map(h.withBillingSplit);
      const sum = (list: any[], pick: (x: any) => number) => roundMoney(list.reduce((s, x) => s + (pick(x) || 0), 0));

      const itemMap = new Map<string, { productId: string; name: string; unit: string; quantity: number; amount: number }>();
      for (const o of orders) {
        for (const i of o.items) {
          const e = itemMap.get(i.productId) || { productId: i.productId, name: i.product.name, unit: i.product.unit, quantity: 0, amount: 0 };
          e.quantity = roundQty(e.quantity + i.quantity);
          e.amount = roundMoney(e.amount + i.lineTotal);
          itemMap.set(i.productId, e);
        }
      }

      const soon = new Date();
      soon.setDate(soon.getDate() + 7);
      soon.setHours(23, 59, 59, 999);
      const inHand = openCheques.filter((c) => (c.chequeStatus || 'PENDING') === 'PENDING');
      const due = inHand.filter((c) => !c.chequeDate || c.chequeDate <= soon);
      const bounced = openCheques.filter((c) => c.chequeStatus === 'BOUNCED');
      const deposited = openCheques.filter((c) => c.chequeStatus === 'DEPOSITED');
      const low = products.filter((p) => p.currentStock <= p.minStockAlert);

      res.json({
        sales: {
          total: sum(bills, (o) => o.netTotal),
          cash: sum(bills, (o) => o.cashAtBilling),
          credit: sum(bills, (o) => o.creditAtBilling),
          cheque: sum(bills.filter((o) => o.paymentMethod === 'CHEQUE'), (o) => o.netTotal)
        },
        collected: sum(payments.filter((p) => p.chequeStatus !== 'BOUNCED' && !h.isBillTimeCheque(p)), (p) => p.amount),
        outstanding: { total: sum(owing, (c) => c.outstandingBalance), count: owing.length, top: owing.slice(0, 8) },
        cheques: {
          inHandCount: inHand.length, inHandAmount: sum(inHand, (c) => c.amount),
          depositedCount: deposited.length, depositedAmount: sum(deposited, (c) => c.amount),
          bouncedCount: bounced.length, bouncedAmount: sum(bounced, (c) => c.amount),
          due: due.slice(0, 8), dueCount: due.length, dueAmount: sum(due, (c) => c.amount),
          bounced: bounced.slice(0, 5)
        },
        stock: {
          value: sum(products, (p) => Math.max(0, p.currentStock) * p.costPrice),
          lowCount: low.length,
          low: low.sort((a, b) => a.currentStock - b.currentStock).slice(0, 8)
            .map((p) => ({ id: p.id, name: p.name, unit: p.unit, currentStock: p.currentStock, minStockAlert: p.minStockAlert }))
        },
        topItems: [...itemMap.values()].sort((a, b) => b.amount - a.amount).slice(0, 8),
        todayCashSaved: !!todaySnapshot || (!!todayBill && todayBill.status !== 'CANCELLED')
      });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });
}
