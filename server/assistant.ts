/**
 * In-app AI assistant (admins only).
 *
 * Answers questions about how to use this app and about the business's own data, using
 * read-only lookups. It refuses anything unrelated to the app. Runs on Claude Haiku 5.5
 * through the Anthropic API; the key stays on the server (ANTHROPIC_API_KEY).
 */
import type { Express, Request, Response } from 'express';
import Anthropic from '@anthropic-ai/sdk';
import { betaTool } from '@anthropic-ai/sdk/helpers/beta/json-schema';

const MODEL = 'claude-haiku-5-5';
const MAX_TURNS_KEPT = 20; // earlier messages of a chat are dropped
const MAX_MESSAGE_CHARS = 4000;
const ROW_CAP = 25; // most rows any lookup returns

export interface AssistantDeps {
  prisma: any;
  localYmd: (d: Date) => string;
  splitBillAtBilling: (o: any) => { paid: number; credit: number };
  computeLoadingTotals: (db: any, loadingId: string) => Promise<any>;
  isBillTimeCheque: (p: any) => boolean;
  /** Case-insensitive contains (Postgres needs mode: insensitive, SQLite rejects it) */
  textMatch: (value: string) => any;
}

// ---------------------------------------------------------------------------
// The app guide the assistant answers from. Keep it stable: it is cached.
// ---------------------------------------------------------------------------
const APP_GUIDE = `You are the built-in assistant of a distributor management app used by a bakery products distributor in Sri Lanka. Money is in Sri Lankan Rupees (Rs.). Dates are Sri Lanka time.

SCOPE - follow strictly:
- Answer only questions about this app: how to use its screens and workflows, what its figures and reports mean, and the business data in it (sales, bills, customers, balances, lorries, stock, expenses).
- For anything else (general knowledge, coding, news, maths homework, writing unrelated text, other software, personal advice), reply only: "I can only help with this app and its data." Do not answer it even partly.
- You can only read data. You cannot create, change, cancel or delete anything. When asked to change something, explain where in the app to do it.
- Never invent figures. Use the lookup tools for every number about the business. If a tool returns nothing, say so. Say which period and filters a figure covers.
- Keep replies short and plain: short paragraphs or "-" bullets, no tables, no headings. Format money as "Rs. 12,345.00".

HOW THE APP IS ORGANISED (office/admin menu):
- Dashboard: today's or a period's sales, cash, credit, targets and a tile per lorry.
- Warehouse Stock (Step 1): products, units, prices, cost prices, warehouse stock, free-issue stock, damage stock, low-stock alerts. Units Kg and Litre allow decimal quantities (1.5 = 1 Kg 500 g); other units are whole numbers.
- Suppliers: suppliers, purchase orders / goods received, supplier balances and payments.
- Manufacturing & BOM: recipes (bill of materials) and production runs. "Est. Overhead Cost per Batch" (fixed or % of ingredient cost) is added to ingredient cost in a production run; total / quantity made becomes the product's cost price. The run's overhead box is filled from the recipe, scaled to the quantity.
- Morning Lorry Load (Step 2): load stock from the warehouse onto a lorry. One gate pass per trip: the first loading opens a gate pass; further loadings before settlement are added to the same gate pass (top-ups). Printing shows the full gate pass.
- Office Bill Entry (Step 3): enter paper bills from drivers, or counter bills, with items, free issues, returns (Good/Resale or Damage), discount and payment (Cash, Credit, Partial, Cheque).
- Day Settlement (Step 4) has two types. Full settlement (unload): count unsold stock per product, confirm the cash handover and settle; unsold stock and anything left on the lorry go back to the warehouse, so the lorry ends at 0, and the next loading opens a new gate pass. Cash only (stock stays on lorry): only the cash handover is taken; the gate pass closes with its sales and cash, the stock stays on the lorry and a new gate pass opens at once with that stock as "carried over" (nothing goes back to the warehouse). Later loadings add to that new gate pass, and the next full settlement counts everything, carried stock included. Make sure the rep's phone has sent its bills before settling.
- Live Fleet Map: GPS positions of reps/lorries.
- Clients & Accounts: customers by route, credit limits, outstanding balances, bills, payments (collect a payment, allocate it to bills).
- HR & Payroll: employees, attendance, salary advances, payroll; rep commission is on their sales less discounts and returns.
- Cheque Management: received cheques (post-dated), mark cleared or bounced; a bounced cheque goes back onto the customer's balance.
- Expenses & Opex: expenses, optionally linked to a lorry trip.
- Profit & Loss: revenue, cost of sales, returns, expenses and profit for a period, with a product-by-product profit table.
- Billed Free Issues: free units given, item-wise.
- Reports & Audit tabs: Profit & Loss (P&L), Lorry Audit (per lorry and per gate pass: loaded, sold, free, returned, sales, cash, credit, old dues collected), Vehicle Returns (Damage vs Resale returns), Sales Reps (targets, sales, credit, rep bills), Routes (sales and outstanding per route), Sales & Bills, Billed Free Issues, Stock Movements, Receivables (customer balances). Most have date filters, print and CSV.
- Fleet & Settings: lorries, routes, users (admin / rep), targets, backups.

BILLS:
- Bill numbers count up per lorry per day: ORD-YYYYMMDD-<last 4 of lorry number>-001, -002 ... Office bills: ORD-YYYYMMDD-0001.
- Returns on a bill reduce its total. Good (Resale) returns go back to warehouse sellable stock; Damage returns go to damage stock.
- Paid at billing vs credit: cash or cheque paid when the bill was made counts as paid on the bill; money collected later is a collection of old dues, not a cash sale.
- Admins can edit a bill (open the bill, Edit): items, quantities, free units, prices, discount, paper bill number, and switch payment between Cash, Credit and Partial. Cheque bills cannot be switched; walk-in bills must be fully paid; money collected later stays. Stock, the customer's balance and the trip's figures adjust automatically. Bills can also be cancelled, which reverses stock and balance.
- Bill-to-Bill: a customer may be limited to a number of unpaid bills; the rep collects the old bill when making a new one.

REP MOBILE APP (Android):
- Rep logs in, picks the route, picks a customer. The panel at the bottom shows the customer's balance with Collect (take a debt payment) and Return (direct returns without billing), Normal Bill / Bill-to-Bill, then "Select Brand & Products" to build the cart, add returns, choose payment and finish. Receipts print by Bluetooth.
- Works offline: bills, payments and expenses are saved on the phone and sent when back online, keeping their bill number and the time they were made.
- Bottom bar: Target, Bills (today's bills and summary with net cash handover), Collections, Expenses.
- Updating the app means installing the new APK over the old one (do not uninstall first, or unsent offline bills are lost).

LOOKUP TOOLS: use find_entities to turn a name (lorry number, rep, route, customer, product) into an id before filtering by it. Dates are "YYYY-MM-DD"; "today", "this month" etc. must be turned into dates using today's date given in the conversation.`;

// ---------------------------------------------------------------------------
// Read-only lookups
// ---------------------------------------------------------------------------
const money = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const qty = (n: number) => Math.round((Number(n) || 0) * 1000) / 1000;

function dayRange(from?: string, to?: string) {
  const parse = (s?: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((s || '').trim());
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  };
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = parse(from) || today;
  const endDay = parse(to) || parse(from) || today;
  const end = new Date(endDay.getTime());
  end.setDate(end.getDate() + 1); // to is inclusive
  return { gte: start, lt: end };
}

const json = (v: unknown) => JSON.stringify(v);

export function buildTools(d: AssistantDeps) {
  const { prisma, textMatch } = d;

  const orderWhere = (a: { from?: string; to?: string; lorryId?: string; repId?: string; routeId?: string; customerId?: string }) => ({
    status: { not: 'CANCELLED' },
    createdAt: dayRange(a.from, a.to),
    ...(a.lorryId ? { lorryId: a.lorryId } : {}),
    ...(a.repId ? { repId: a.repId } : {}),
    ...(a.routeId ? { routeId: a.routeId } : {}),
    ...(a.customerId ? { customerId: a.customerId } : {})
  });

  const filters = {
    from: { type: 'string', description: 'Start date YYYY-MM-DD (default today)' },
    to: { type: 'string', description: 'End date YYYY-MM-DD, inclusive (default = from)' },
    lorryId: { type: 'string', description: 'Only this lorry (id from find_entities)' },
    repId: { type: 'string', description: 'Only bills made by this rep (user id from find_entities)' },
    routeId: { type: 'string', description: 'Only this route (id from find_entities)' }
  } as const;

  return [
    betaTool({
      name: 'find_entities',
      description: 'Find lorries, reps, routes, customers or products by name/number/code and get their ids. Use before filtering other lookups.',
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['lorry', 'rep', 'route', 'customer', 'product'] },
          search: { type: 'string', description: 'Part of the name, number or code; empty lists all (capped)' }
        },
        required: ['kind'],
        additionalProperties: false
      },
      run: async ({ kind, search }) => {
        const s = (search || '').trim();
        const has = (f: string) => (s ? { [f]: textMatch(s) } : {});
        if (kind === 'lorry') {
          const rows = await prisma.lorry.findMany({ where: s ? { OR: [has('vehicleNumber'), has('driverName')] } : {}, include: { route: true }, take: ROW_CAP });
          return json(rows.map((l: any) => ({ id: l.id, vehicleNumber: l.vehicleNumber, driver: l.driverName, route: l.route?.name || null, status: l.status })));
        }
        if (kind === 'rep') {
          const rows = await prisma.user.findMany({ where: { role: 'REP', ...(s ? { OR: [has('fullName'), has('username')] } : {}) }, include: { lorry: true }, take: ROW_CAP });
          return json(rows.map((u: any) => ({ id: u.id, name: u.fullName, username: u.username, lorry: u.lorry?.vehicleNumber || null, status: u.status, monthlyTarget: u.monthlyTarget, dailyTarget: u.dailyTarget })));
        }
        if (kind === 'route') {
          const rows = await prisma.route.findMany({ where: s ? { OR: [has('name'), has('code')] } : {}, take: ROW_CAP });
          return json(rows.map((r: any) => ({ id: r.id, code: r.code, name: r.name })));
        }
        if (kind === 'customer') {
          const rows = await prisma.customer.findMany({ where: s ? { OR: [has('name'), has('code'), has('phone')] } : {}, include: { route: true }, take: ROW_CAP });
          return json(rows.map((c: any) => ({ id: c.id, code: c.code, name: c.name, phone: c.phone, route: c.route?.name || null, outstanding: money(c.outstandingBalance) })));
        }
        const rows = await prisma.product.findMany({ where: s ? { OR: [has('name'), has('sku'), has('category')] } : {}, take: ROW_CAP });
        return json(rows.map((p: any) => ({ id: p.id, sku: p.sku, name: p.name, unit: p.unit, price: p.unitPrice, category: p.category, rawMaterial: p.isRawMaterial })));
      }
    }),

    betaTool({
      name: 'sales_summary',
      description: 'Sales totals for a period (bills not cancelled): bill count, net sales, paid on the bill (cash/cheque), credit given, discounts, returns, plus old dues collected in the period. Optional lorry/rep/route/customer filter.',
      inputSchema: {
        type: 'object',
        properties: { ...filters, customerId: { type: 'string', description: 'Only this customer' } },
        additionalProperties: false
      },
      run: async (a) => {
        const orders = await prisma.order.findMany({
          where: orderWhere(a),
          select: { netTotal: true, subtotal: true, discountAmount: true, returnAmount: true, paidAmount: true, cashReceived: true, paymentMethod: true,
            allocations: { select: { amount: true, payment: { select: { chequeStatus: true } } } } }
        });
        let net = 0, gross = 0, disc = 0, ret = 0, paidOnBill = 0, cashOnBill = 0, chequeOnBill = 0, credit = 0;
        for (const o of orders) {
          const split = d.splitBillAtBilling(o);
          net += o.netTotal || 0; gross += o.subtotal || 0; disc += o.discountAmount || 0; ret += o.returnAmount || 0;
          paidOnBill += split.paid; credit += split.credit;
          if (o.paymentMethod === 'CHEQUE') chequeOnBill += split.paid; else cashOnBill += split.paid;
        }
        const pays = await prisma.customerPayment.findMany({
          where: { createdAt: dayRange(a.from, a.to), ...(a.lorryId ? { lorryId: a.lorryId } : {}), ...(a.customerId ? { customerId: a.customerId } : {}) },
          select: { amount: true, paymentMethod: true, chequeStatus: true, createdAt: true,
            allocations: { select: { order: { select: { paymentMethod: true, createdAt: true } } } } }
        });
        const dues = pays.filter((p: any) => !d.isBillTimeCheque(p) && p.chequeStatus !== 'BOUNCED');
        const cancelled = await prisma.order.count({ where: { ...orderWhere(a), status: 'CANCELLED' } });
        return json({
          period: { from: a.from || d.localYmd(new Date()), to: a.to || a.from || d.localYmd(new Date()) },
          bills: orders.length, cancelledBills: cancelled,
          grossSales: money(gross), discounts: money(disc), returnsDeducted: money(ret), netSales: money(net),
          paidOnBill: money(paidOnBill), cashOnBill: money(cashOnBill), chequeOnBill: money(chequeOnBill), creditGiven: money(credit),
          oldDuesCollected: money(dues.reduce((s: number, p: any) => s + (p.amount || 0), 0)),
          oldDuesCollectedCash: money(dues.filter((p: any) => p.paymentMethod === 'CASH').reduce((s: number, p: any) => s + (p.amount || 0), 0)),
          note: a.repId ? 'Old dues are not filtered by rep.' : undefined
        });
      }
    }),

    betaTool({
      name: 'product_sales',
      description: 'Item-wise sales for a period: units sold, free units, amount (line totals before bill discount) and units returned per product, highest amount first.',
      inputSchema: {
        type: 'object',
        properties: { ...filters, limit: { type: 'number', description: 'Max products (default 15, max 25)' } },
        additionalProperties: false
      },
      run: async (a) => {
        const where = orderWhere(a);
        const items = await prisma.orderItem.findMany({ where: { order: where }, select: { productId: true, quantity: true, freeQuantity: true, lineTotal: true, product: { select: { name: true, unit: true } } } });
        const rets = await prisma.orderReturn.findMany({ where: { order: where }, select: { productId: true, quantity: true, returnType: true, total: true } });
        const map = new Map<string, any>();
        const row = (pid: string, name?: string, unit?: string) => {
          if (!map.has(pid)) map.set(pid, { product: name || pid, unit, units: 0, freeUnits: 0, amount: 0, returnedUnits: 0, returnValue: 0 });
          return map.get(pid);
        };
        for (const i of items) { const r = row(i.productId, i.product?.name, i.product?.unit); r.units += i.quantity || 0; r.freeUnits += i.freeQuantity || 0; r.amount += i.lineTotal || 0; }
        for (const x of rets) { const r = row(x.productId); r.returnedUnits += x.quantity || 0; r.returnValue += x.total || 0; }
        const names = await prisma.product.findMany({ where: { id: { in: [...map.keys()] } }, select: { id: true, name: true, unit: true } });
        for (const p of names) { const r = map.get(p.id); r.product = p.name; r.unit = p.unit; }
        const limit = Math.min(ROW_CAP, Math.max(1, Number(a.limit) || 15));
        const all = [...map.values()].map(r => ({ ...r, units: qty(r.units), freeUnits: qty(r.freeUnits), amount: money(r.amount), returnedUnits: qty(r.returnedUnits), returnValue: money(r.returnValue) }))
          .sort((x, y) => y.amount - x.amount);
        return json({ productsWithSales: all.length, shown: all.slice(0, limit) });
      }
    }),

    betaTool({
      name: 'customer_balances',
      description: 'Customers with their current outstanding balance, highest first. Optional name search, route filter, only those who owe.',
      inputSchema: {
        type: 'object',
        properties: {
          search: { type: 'string' },
          routeId: { type: 'string' },
          onlyOwing: { type: 'boolean', description: 'Only customers with a balance above 0 (default true)' },
          limit: { type: 'number', description: 'Max rows (default 15, max 25)' }
        },
        additionalProperties: false
      },
      run: async (a) => {
        const s = (a.search || '').trim();
        const where: any = {
          ...(a.routeId ? { routeId: a.routeId } : {}),
          ...(a.onlyOwing === false ? {} : { outstandingBalance: { gt: 0.009 } }),
          ...(s ? { OR: [{ name: textMatch(s) }, { code: textMatch(s) }] } : {})
        };
        const [rows, totals] = await Promise.all([
          prisma.customer.findMany({ where, include: { route: true }, orderBy: { outstandingBalance: 'desc' }, take: Math.min(ROW_CAP, Math.max(1, Number(a.limit) || 15)) }),
          prisma.customer.aggregate({ where, _sum: { outstandingBalance: true }, _count: { _all: true } })
        ]);
        return json({
          customersMatching: totals._count?._all || 0,
          totalOutstanding: money(totals._sum?.outstandingBalance || 0),
          shown: rows.map((c: any) => ({ id: c.id, code: c.code, name: c.name, route: c.route?.name || null, outstanding: money(c.outstandingBalance), creditLimit: c.creditLimit }))
        });
      }
    }),

    betaTool({
      name: 'customer_detail',
      description: "One customer's balance, latest bills (with what is still due on each) and latest payments.",
      inputSchema: {
        type: 'object',
        properties: { customerId: { type: 'string' } },
        required: ['customerId'],
        additionalProperties: false
      },
      run: async ({ customerId }) => {
        const c = await prisma.customer.findUnique({ where: { id: customerId }, include: { route: true } });
        if (!c) return json({ error: 'Customer not found' });
        const [bills, pays] = await Promise.all([
          prisma.order.findMany({ where: { customerId }, orderBy: { createdAt: 'desc' }, take: 10,
            select: { orderNumber: true, paperBillNumber: true, createdAt: true, netTotal: true, balanceAmount: true, paymentMethod: true, status: true } }),
          prisma.customerPayment.findMany({ where: { customerId }, orderBy: { createdAt: 'desc' }, take: 5,
            select: { receiptNumber: true, createdAt: true, amount: true, paymentMethod: true, chequeStatus: true } })
        ]);
        return json({
          code: c.code, name: c.name, phone: c.phone, route: c.route?.name || null,
          outstanding: money(c.outstandingBalance), creditLimit: c.creditLimit, maxUnpaidBills: c.maxCreditInvoices,
          latestBills: bills.map((b: any) => ({ bill: b.paperBillNumber || b.orderNumber, date: d.localYmd(b.createdAt), net: money(b.netTotal),
            due: b.status === 'CANCELLED' ? 0 : money(b.balanceAmount), payment: b.paymentMethod, status: b.status })),
          latestPayments: pays.map((p: any) => ({ receipt: p.receiptNumber, date: d.localYmd(p.createdAt), amount: money(p.amount), method: p.paymentMethod, cheque: p.chequeStatus || undefined }))
        });
      }
    }),

    betaTool({
      name: 'lorry_status',
      description: "Each lorry's open gate pass (or one lorry): loaded, sold and free units, sales, cash and credit on the trip, and the biggest stock still on the lorry.",
      inputSchema: {
        type: 'object',
        properties: { lorryId: { type: 'string', description: 'One lorry; omit for all' } },
        additionalProperties: false
      },
      run: async ({ lorryId }) => {
        const lorries = await prisma.lorry.findMany({ where: lorryId ? { id: lorryId } : {}, include: { route: true, users: { select: { fullName: true } } }, take: ROW_CAP });
        const out = [];
        for (const l of lorries) {
          const open = await prisma.lorryLoading.findFirst({ where: { lorryId: l.id, status: { in: ['LOADED', 'IN_TRANSIT'] } }, orderBy: { date: 'desc' } });
          const totals = open ? await d.computeLoadingTotals(prisma, open.id) : null;
          const stock = await prisma.lorryStock.findMany({ where: { lorryId: l.id, OR: [{ quantity: { gt: 0 } }, { freeQuantity: { gt: 0 } }] },
            include: { product: { select: { name: true, unit: true } } }, orderBy: { quantity: 'desc' }, take: 10 });
          out.push({
            vehicleNumber: l.vehicleNumber, driver: l.driverName, route: l.route?.name || null, reps: l.users.map((u: any) => u.fullName),
            gatePass: open ? {
              number: open.loadingNumber, opened: d.localYmd(open.date), loadedUnits: qty(open.totalLoadedItems),
              soldUnits: qty(totals?.totalSoldItems), freeUnits: qty(totals?.totalFreeItems), sales: money(totals?.totalSalesAmount),
              cash: money(totals?.cashCollected), credit: money(totals?.creditGiven)
            } : null,
            stockOnLorry: stock.map((s: any) => ({ product: s.product?.name, unit: s.product?.unit, qty: qty(s.quantity), free: qty(s.freeQuantity) }))
          });
        }
        return json(out);
      }
    }),

    betaTool({
      name: 'stock_levels',
      description: 'Warehouse stock per product (sellable, free-issue, damage) and the low-stock alert level. Optional name search or only low stock.',
      inputSchema: {
        type: 'object',
        properties: { search: { type: 'string' }, lowOnly: { type: 'boolean', description: 'Only products at or below their alert level' } },
        additionalProperties: false
      },
      run: async ({ search, lowOnly }) => {
        const s = (search || '').trim();
        const rows = await prisma.product.findMany({ where: s ? { OR: [{ name: textMatch(s) }, { sku: textMatch(s) }] } : {}, orderBy: { name: 'asc' } });
        const list = rows.filter((p: any) => !lowOnly || (p.currentStock || 0) <= (p.minStockAlert || 0));
        return json({
          productsMatching: list.length,
          shown: list.slice(0, ROW_CAP).map((p: any) => ({ product: p.name, sku: p.sku, unit: p.unit, stock: qty(p.currentStock), freeStock: qty(p.freeStock),
            damageStock: qty(p.damageStock), alertLevel: p.minStockAlert, rawMaterial: p.isRawMaterial }))
        });
      }
    }),

    betaTool({
      name: 'bill_lookup',
      description: 'One bill by its bill number or paper bill number: customer, lorry, items, returns, totals, payment and what is still due.',
      inputSchema: {
        type: 'object',
        properties: { number: { type: 'string', description: 'Bill number (ORD-...) or paper bill number' } },
        required: ['number'],
        additionalProperties: false
      },
      run: async ({ number }) => {
        const n = number.trim();
        if (!n) return json({ error: 'Give a bill number' });
        let match = await prisma.order.findFirst({ where: { OR: [{ orderNumber: n }, { paperBillNumber: n }] }, select: { id: true } });
        if (!match) {
          const like = await prisma.order.findMany({
            where: { OR: [{ orderNumber: textMatch(n) }, { paperBillNumber: textMatch(n) }] },
            orderBy: { createdAt: 'desc' }, take: 10,
            select: { id: true, orderNumber: true, paperBillNumber: true, createdAt: true, netTotal: true, customer: { select: { name: true } } }
          });
          if (like.length === 0) return json({ error: 'No bill with that number' });
          if (like.length > 1) {
            return json({
              note: 'Several bills match; ask which one (latest 10 shown)',
              matches: like.map((b: any) => ({ bill: b.orderNumber, paperBill: b.paperBillNumber, date: d.localYmd(b.createdAt), customer: b.customer?.name, net: money(b.netTotal) }))
            });
          }
          match = like[0];
        }
        const o = await prisma.order.findUnique({
          where: { id: match.id },
          include: { customer: true, lorry: true, items: { include: { product: true } }, returns: { include: { product: true } },
            allocations: { select: { amount: true, payment: { select: { chequeStatus: true } } } } }
        });
        if (!o) return json({ error: 'No bill with that number' });
        const split = d.splitBillAtBilling(o);
        return json({
          bill: o.orderNumber, paperBill: o.paperBillNumber, date: d.localYmd(o.createdAt), status: o.status,
          customer: o.customer?.name, lorry: o.lorry?.vehicleNumber || null,
          items: o.items.slice(0, ROW_CAP).map((i: any) => ({ product: i.product?.name, qty: qty(i.quantity), free: qty(i.freeQuantity), rate: i.unitPrice, amount: money(i.lineTotal) })),
          returns: o.returns.slice(0, ROW_CAP).map((r: any) => ({ product: r.product?.name, qty: qty(r.quantity), type: r.returnType, value: money(r.total) })),
          subtotal: money(o.subtotal), discount: money(o.discountAmount), returnsDeducted: money(o.returnAmount), net: money(o.netTotal),
          payment: o.paymentMethod, paidOnBill: split.paid, dueNow: o.status === 'CANCELLED' ? 0 : money(o.balanceAmount)
        });
      }
    }),

    betaTool({
      name: 'expenses_summary',
      description: 'Expenses in a period by category, with the total. Optional lorry filter.',
      inputSchema: {
        type: 'object',
        properties: { from: filters.from, to: filters.to, lorryId: filters.lorryId },
        additionalProperties: false
      },
      run: async (a) => {
        const rows = await prisma.expense.findMany({ where: { date: dayRange(a.from, a.to), ...(a.lorryId ? { lorryId: a.lorryId } : {}) }, select: { category: true, amount: true } });
        const by = new Map<string, number>();
        for (const e of rows) by.set(e.category, (by.get(e.category) || 0) + (e.amount || 0));
        return json({
          expenses: rows.length,
          total: money(rows.reduce((s: number, e: any) => s + (e.amount || 0), 0)),
          byCategory: [...by.entries()].map(([category, amount]) => ({ category, amount: money(amount) })).sort((x, y) => y.amount - x.amount)
        });
      }
    })
  ];
}

// ---------------------------------------------------------------------------
// Route
// ---------------------------------------------------------------------------
export function registerAssistantRoutes(app: Express, deps: AssistantDeps) {
  let client: Anthropic | null = null;
  const tools = buildTools(deps);

  app.post('/api/assistant/chat', async (req: Request, res: Response) => {
    const { userId, messages } = req.body || {};

    const user = typeof userId === 'string' && userId
      ? await deps.prisma.user.findUnique({ where: { id: userId }, select: { role: true, status: true } })
      : null;
    if (!user || user.role !== 'ADMIN' || user.status !== 'ACTIVE') {
      return res.status(403).json({ error: 'The assistant is available to admins only.' });
    }

    // Plain text history from the chat window: user/assistant turns, ending with the new question
    const history = (Array.isArray(messages) ? messages : [])
      .filter((m: any) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
      .slice(-MAX_TURNS_KEPT)
      .map((m: any) => ({ role: m.role as 'user' | 'assistant', content: String(m.content).slice(0, MAX_MESSAGE_CHARS) }));
    while (history.length && history[0].role !== 'user') history.shift();
    if (!history.length || history[history.length - 1].role !== 'user') {
      return res.status(400).json({ error: 'Type a question.' });
    }
    // Today's date goes with the question (not in the cached guide)
    const now = new Date();
    const last = history[history.length - 1];
    last.content = `[Today is ${deps.localYmd(now)} (${now.toLocaleDateString('en-GB', { weekday: 'long' })}), Sri Lanka time]\n${last.content}`;

    try {
      if (!client) client = new Anthropic();
      const final = await client.beta.messages.toolRunner({
        model: MODEL,
        max_tokens: 16000,
        max_iterations: 8,
        output_config: { effort: 'medium' },
        system: [{ type: 'text', text: APP_GUIDE, cache_control: { type: 'ephemeral' } }],
        tools,
        messages: history
      });

      const u: any = final.usage || {};
      console.log(`[Assistant] in ${u.input_tokens ?? '?'} (cache read ${u.cache_read_input_tokens ?? 0}) / out ${u.output_tokens ?? '?'} tokens, stop ${final.stop_reason}`);

      if (final.stop_reason === 'refusal') {
        return res.json({ reply: 'I can only help with this app and its data.' });
      }
      const text = final.content
        .filter((b: any) => b.type === 'text')
        .map((b: any) => b.text)
        .join('\n')
        .trim();
      if (!text) {
        return res.json({ reply: 'Sorry, I could not finish that answer. Try asking in a simpler or narrower way (for example one lorry or one day).' });
      }
      res.json({ reply: text });
    } catch (error) {
      if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
        return res.status(503).json({ error: 'The AI assistant is not set up on the server (missing or invalid ANTHROPIC_API_KEY).' });
      }
      if (error instanceof Anthropic.RateLimitError) {
        return res.status(429).json({ error: 'The AI assistant is busy. Try again in a minute.' });
      }
      if (error instanceof Anthropic.APIError) {
        console.error('[Assistant] API error', error.status, error.message);
        return res.status(502).json({ error: 'The AI service returned an error. Try again shortly.' });
      }
      const msg = error instanceof Error ? error.message : String(error);
      if (/api key|apiKey|credentials|authentication/i.test(msg)) {
        return res.status(503).json({ error: 'The AI assistant is not set up on the server (missing ANTHROPIC_API_KEY).' });
      }
      console.error('[Assistant] failed', error);
      res.status(500).json({ error: 'The assistant could not answer. Try again.' });
    }
  });
}
