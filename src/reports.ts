import type { PaymentMethod, TransactionKind } from './domain';

export type ReportCategory = { id: string; name: string; emoji: string; amountMinor: number };
export type ReportTransaction = { id: string; occurredAt: string; categoryId: string; category: string; emoji: string; note: string | null; amountMinor: number; kind: TransactionKind; paymentMethod: PaymentMethod };
export type ReportPaymentMethod = { method: PaymentMethod; expenseMinor: number; refundMinor: number; expenseCount: number; refundCount: number };
export type ReportPeriod = 'Week' | 'Month' | 'Year' | 'Custom';
export type ReportExportOptions = { includeTransactions: boolean; includeNotes: boolean };
export type SpendingReport = {
  period: ReportPeriod;
  from: string;
  through: string;
  currencyCode: string;
  totalMinor: number;
  expenseMinor: number;
  refundMinor: number;
  incomeMinor: number;
  averageMinor: number;
  projectedMinor: number | null;
  budgetMinor: number | null;
  budgetRemainingMinor: number | null;
  categories: ReportCategory[];
  paymentMethods: ReportPaymentMethod[];
  transactions: ReportTransaction[];
};
export const chartPalette = ['#55D6C2', '#77B8FF', '#F3A46F', '#B49BFF', '#E8CF69', '#FA7189', '#83D39E', '#E58DCF'] as const;

export function isValidReportDateRange(from: string, through: string) {
  const isDate = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00`);
    return !Number.isNaN(parsed.getTime()) &&
      parsed.getFullYear() === Number(value.slice(0, 4)) &&
      parsed.getMonth() + 1 === Number(value.slice(5, 7)) &&
      parsed.getDate() === Number(value.slice(8, 10));
  };
  return isDate(from) && isDate(through) && from <= through;
}

export function createSpendingReport(input: {
  period: ReportPeriod;
  from: string;
  through: string;
  currencyCode: string;
  averageDays: number;
  projectedMinor: number | null;
  budgetMinor: number | null;
  budgetRemainingMinor: number | null;
  transactions: ReportTransaction[];
}): SpendingReport {
  const categories = new Map<string, ReportCategory>();
  const payments = new Map<PaymentMethod, ReportPaymentMethod>();
  let totalMinor = 0;
  let expenseMinor = 0;
  let refundMinor = 0;
  let incomeMinor = 0;

  for (const transaction of input.transactions) {
    if (transaction.kind === 'income') {
      incomeMinor += transaction.amountMinor;
      continue;
    }

    const isRefund = transaction.kind === 'credit';
    const amount = isRefund ? -transaction.amountMinor : transaction.amountMinor;
    totalMinor += amount;
    if (isRefund) refundMinor += transaction.amountMinor;
    else expenseMinor += transaction.amountMinor;

    const category = categories.get(transaction.categoryId);
    if (category) category.amountMinor += amount;
    else categories.set(transaction.categoryId, {
      id: transaction.categoryId,
      name: transaction.category,
      emoji: transaction.emoji,
      amountMinor: amount,
    });

    const payment = payments.get(transaction.paymentMethod) ?? {
      method: transaction.paymentMethod,
      expenseMinor: 0,
      refundMinor: 0,
      expenseCount: 0,
      refundCount: 0,
    };
    if (isRefund) {
      payment.refundMinor += transaction.amountMinor;
      payment.refundCount += 1;
    } else {
      payment.expenseMinor += transaction.amountMinor;
      payment.expenseCount += 1;
    }
    payments.set(transaction.paymentMethod, payment);
  }

  const methodOrder: PaymentMethod[] = ['cash', 'card', 'bank', 'other'];
  return {
    period: input.period,
    from: input.from,
    through: input.through,
    currencyCode: input.currencyCode,
    totalMinor,
    expenseMinor,
    refundMinor,
    incomeMinor,
    averageMinor: Math.round(totalMinor / Math.max(1, input.averageDays)),
    projectedMinor: input.projectedMinor,
    budgetMinor: input.budgetMinor,
    budgetRemainingMinor: input.budgetRemainingMinor,
    categories: [...categories.values()].filter(category => category.amountMinor > 0).sort((a, b) => b.amountMinor - a.amountMinor),
    paymentMethods: methodOrder.flatMap(method => {
      const payment = payments.get(method);
      return payment ? [payment] : [];
    }),
    transactions: input.transactions,
  };
}

const money = (minor: number, currencyCode: string) => {
  try { return new Intl.NumberFormat('en', { style: 'currency', currency: currencyCode, currencyDisplay: 'code', maximumFractionDigits: 2 }).format(minor / 100); }
  catch { return `${currencyCode} ${(minor / 100).toFixed(2)}`; }
};
export const escapeCsvCell = (value: string | number) => {
  let text = String(value);
  if (/^[\s\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u206F]*[=+\-@]/u.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ?? character);

const paymentLabel = (method: PaymentMethod) => method === 'bank' ? 'Transfer' : method === 'other' ? 'Other' : `${method[0].toUpperCase()}${method.slice(1)}`;

export function spendingReportCsv(report: SpendingReport, options: Partial<ReportExportOptions> = {}) {
  const includeTransactions = options.includeTransactions ?? true;
  const includeNotes = options.includeNotes ?? true;
  const rows: Array<Array<string | number>> = [
    ['Tracky Spending Summary'], ['Period', report.period], ['From', report.from], ['Through', report.through], ['Currency', report.currencyCode],
    ['Net spending', (report.totalMinor / 100).toFixed(2)], ['Average per day', (report.averageMinor / 100).toFixed(2)],
    ['Income', (report.incomeMinor / 100).toFixed(2)], ['Net cash flow', ((report.incomeMinor - report.totalMinor) / 100).toFixed(2)],
    [report.projectedMinor === null ? 'Selected-range actual' : 'Projected period spending', report.projectedMinor === null ? (report.totalMinor / 100).toFixed(2) : (report.projectedMinor / 100).toFixed(2)],
    ['Budget', report.budgetMinor === null ? 'Not set' : (report.budgetMinor / 100).toFixed(2)],
    ['Budget remaining', report.budgetRemainingMinor === null ? 'Not set' : (report.budgetRemainingMinor / 100).toFixed(2)],
    [], ['Category summary'], ['Category', 'Amount', 'Currency', 'Share'],
  ];
  const categoryTotal = report.categories.reduce((total, category) => total + category.amountMinor, 0);
  for (const category of report.categories) rows.push([`${category.emoji} ${category.name}`, (category.amountMinor / 100).toFixed(2), report.currencyCode, categoryTotal ? `${Math.round(category.amountMinor / categoryTotal * 100)}%` : '0%']);
  rows.push([], ['Payment method summary'], ['Method', 'Expenses', 'Refunds', 'Net', 'Currency', 'Expense count', 'Refund count']);
  for (const item of report.paymentMethods) {
    rows.push([paymentLabel(item.method), (item.expenseMinor / 100).toFixed(2), (item.refundMinor / 100).toFixed(2), ((item.expenseMinor - item.refundMinor) / 100).toFixed(2), report.currencyCode, item.expenseCount, item.refundCount]);
  }
  if (includeTransactions) {
    rows.push([], ['Transactions'], includeNotes
      ? ['Date', 'Time', 'Category', 'Note', 'Amount', 'Currency', 'Type', 'Payment method']
      : ['Date', 'Time', 'Category', 'Amount', 'Currency', 'Type', 'Payment method']);
    for (const item of report.transactions) {
      const date = new Date(item.occurredAt);
      const transaction = [`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`, date.toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit' }), item.category];
      if (includeNotes) transaction.push(item.note ?? '');
      rows.push([...transaction, (item.amountMinor / 100).toFixed(2), report.currencyCode, item.kind, item.kind === 'income' ? '' : paymentLabel(item.paymentMethod)]);
    }
  }
  rows.push(
    [],
    ['Period-end summary'],
    ['Metric', 'Amount', 'Currency'],
    ['Total income', (report.incomeMinor / 100).toFixed(2), report.currencyCode],
    ['Total expenses', (report.expenseMinor / 100).toFixed(2), report.currencyCode],
    ['Refunds', (report.refundMinor / 100).toFixed(2), report.currencyCode],
    ['Net expenses', (report.totalMinor / 100).toFixed(2), report.currencyCode],
    ['Net balance (period cash flow)', ((report.incomeMinor - report.totalMinor) / 100).toFixed(2), report.currencyCode],
    ['Balance basis', 'Selected report period only; opening account balances are not included.', ''],
  );
  return `\uFEFF${rows.map(row => row.map(escapeCsvCell).join(',')).join('\r\n')}`;
}

function donutSvg(categories: ReportCategory[]) {
  const total = categories.reduce((sum, item) => sum + item.amountMinor, 0);
  if (!total) return '<circle cx="100" cy="100" r="68" fill="none" stroke="#29292E" stroke-width="32" />';
  if (categories.length === 1) return `<circle cx="100" cy="100" r="68" fill="${chartPalette[0]}" />`;
  let start = -Math.PI / 2;
  return categories.map((category, index) => {
    const sweep = category.amountMinor / total * Math.PI * 2;
    const end = start + sweep;
    const x1 = 100 + 68 * Math.cos(start); const y1 = 100 + 68 * Math.sin(start);
    const x2 = 100 + 68 * Math.cos(end); const y2 = 100 + 68 * Math.sin(end);
    const path = `M 100 100 L ${x1} ${y1} A 68 68 0 ${sweep > Math.PI ? 1 : 0} 1 ${x2} ${y2} Z`;
    start = end;
    return `<path d="${path}" fill="${chartPalette[index % chartPalette.length]}" />`;
  }).join('');
}

function barSvg(categories: ReportCategory[], currencyCode: string) {
  const max = Math.max(1, ...categories.map(category => category.amountMinor));
  return categories.map((category, index) => {
    const y = 12 + index * 46;
    const width = Math.max(2, category.amountMinor / max * 330);
    return `<text x="0" y="${y + 12}" fill="#B6B6BC" font-size="12">${escapeHtml(category.emoji)} ${escapeHtml(category.name)}</text><text x="520" y="${y + 12}" text-anchor="end" fill="#F5F5F7" font-size="12">${escapeHtml(money(category.amountMinor, currencyCode))}</text><rect x="0" y="${y + 20}" width="520" height="10" rx="5" fill="#26262B"/><rect x="0" y="${y + 20}" width="${width}" height="10" rx="5" fill="${chartPalette[index % chartPalette.length]}"/>`;
  }).join('');
}

export function spendingReportHtml(report: SpendingReport, options: Partial<ReportExportOptions> = {}) {
  const includeTransactions = options.includeTransactions ?? true;
  const includeNotes = options.includeNotes ?? true;
  const legend = report.categories.map((category, index) => `<li><i style="background:${chartPalette[index % chartPalette.length]}"></i>${escapeHtml(category.emoji)} ${escapeHtml(category.name)} <b>${escapeHtml(money(category.amountMinor, report.currencyCode))}</b></li>`).join('');
  const transactions = report.transactions.map(item => {
    const date = new Date(item.occurredAt);
    const dateText = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    return `<tr><td>${dateText}<br><small>${escapeHtml(date.toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit' }))}</small></td><td>${escapeHtml(item.kind === 'income' ? 'Income' : item.category)}</td>${includeNotes ? `<td>${escapeHtml(item.note ?? '')}</td>` : ''}<td>${item.kind === 'income' ? 'Income' : item.kind === 'credit' ? 'Refund' : 'Expense'}</td><td>${item.kind === 'income' ? '—' : escapeHtml(paymentLabel(item.paymentMethod))}</td><td class="right">${escapeHtml(money(item.amountMinor, report.currencyCode))}</td></tr>`;
  }).join('');
  const paymentRows = report.paymentMethods.map(item => `<tr><td>${escapeHtml(paymentLabel(item.method))}</td><td class="right">${escapeHtml(money(item.expenseMinor, report.currencyCode))}</td><td class="right">${escapeHtml(money(item.refundMinor, report.currencyCode))}</td><td class="right">${escapeHtml(money(item.expenseMinor - item.refundMinor, report.currencyCode))}</td><td class="right">${item.expenseCount} / ${item.refundCount}</td></tr>`).join('');
  const budgetSummary = report.budgetMinor === null ? 'No budget set' : `${escapeHtml(money(report.budgetRemainingMinor ?? 0, report.currencyCode))} remaining of ${escapeHtml(money(report.budgetMinor, report.currencyCode))}`;
  const catCount = Math.max(1, report.categories.length);
  const projectionLabel = report.projectedMinor === null ? 'Selected-range actual' : 'Projected period spending';
  const projectionAmount = report.projectedMinor === null ? report.totalMinor : report.projectedMinor;
  const transactionSection = includeTransactions
    ? `<section class="table-section"><h2>Transactions</h2><table><thead><tr><th>Date</th><th>Category</th>${includeNotes ? '<th>Note</th>' : ''}<th>Type</th><th>Payment method</th><th class="right">Amount</th></tr></thead><tbody>${transactions || `<tr><td colspan="${includeNotes ? 6 : 5}">No transactions in this period.</td></tr>`}</tbody></table></section>`
    : '';
  const closingSummary = `<section class="closing-summary"><div class="summary-heading"><h2>Period-end summary</h2><span>${escapeHtml(report.period)} closing figures</span></div><div class="summary-grid"><div class="summary-item"><span>Total income</span><b>${escapeHtml(money(report.incomeMinor, report.currencyCode))}</b></div><div class="summary-item"><span>Total expenses</span><b>${escapeHtml(money(report.expenseMinor, report.currencyCode))}</b></div><div class="summary-item"><span>Refunds</span><b>${escapeHtml(money(report.refundMinor, report.currencyCode))}</b></div><div class="summary-item"><span>Net expenses</span><b>${escapeHtml(money(report.totalMinor, report.currencyCode))}</b></div><div class="summary-item summary-balance"><span>Net balance · period cash flow</span><b>${escapeHtml(money(report.incomeMinor - report.totalMinor, report.currencyCode))}</b></div></div><p class="summary-note">Net balance is income less net expenses for this selected period. It does not include opening account balances and is not a live bank balance.</p></section>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
    *{box-sizing:border-box}body{margin:0;background:#f3f5f7;color:#15151a;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;padding:34px}.page{max-width:900px;margin:auto;background:#fff;border-radius:24px;padding:36px;box-shadow:0 12px 40px #1111}h1{font-size:30px;margin:0 0 6px}.sub{color:#666;font-size:14px}.stats{display:grid;grid-template-columns:repeat(5,1fr);gap:12px;margin:26px 0}.stat{background:#f4f6f7;border-radius:14px;padding:16px}.stat span{display:block;color:#73737a;font-size:12px;margin-bottom:8px}.stat b{font-size:17px}.charts{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin:28px 0}.chart{border:1px solid #e5e7eb;border-radius:18px;padding:20px}.chart h2{font-size:17px;margin:0 0 14px}.pie{display:flex;align-items:center;gap:18px}.pie svg{width:180px;max-width:48%;height:auto}.legend{list-style:none;padding:0;margin:0;flex:1}.legend li{font-size:12px;padding:6px 0;display:flex;align-items:center;gap:7px}.legend i{width:9px;height:9px;border-radius:9px;display:inline-block}.legend b{margin-left:auto}.bars{width:100%;height:${Math.max(64, catCount * 46)}px}table{width:100%;border-collapse:collapse;margin-top:18px;font-size:12px}thead{display:table-header-group}tr{break-inside:avoid;page-break-inside:avoid}th,td{text-align:left;vertical-align:top;border-bottom:1px solid #e8e8ec;padding:10px 7px}th{color:#777;text-transform:uppercase;font-size:10px;letter-spacing:.6px}.right{text-align:right;white-space:nowrap}small{color:#777}.table-section{break-inside:auto;page-break-inside:auto}.table-section h2{break-after:avoid-page;page-break-after:avoid}.closing-summary{margin-top:30px;padding:22px;border:1px solid #dfe5e7;border-radius:18px;background:#f8fafb;break-inside:avoid;page-break-inside:avoid}.summary-heading{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:14px}.summary-heading h2{margin:0;font-size:18px}.summary-heading span,.summary-note{color:#687078;font-size:11px}.summary-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.summary-item{display:flex;justify-content:space-between;gap:12px;padding:12px 14px;border:1px solid #e4e9eb;border-radius:11px;background:#fff}.summary-item span{color:#687078;font-size:12px}.summary-item b{font-size:13px;text-align:right}.summary-balance{grid-column:1/-1;background:#eaf5f2;border-color:#cfe6df}.summary-balance span,.summary-balance b{color:#145c4b;font-weight:700}.summary-note{line-height:1.5;margin:12px 0 0}.foot{margin-top:22px;color:#81818a;font-size:11px}@page{size:A4;margin:16mm 14mm 20mm;@bottom-right{content:"Page " counter(page) " of " counter(pages);font-size:9px;color:#777}}@media(max-width:640px){body{padding:12px}.page{padding:20px}.stats{grid-template-columns:repeat(2,1fr)}.charts{grid-template-columns:1fr}.summary-grid{grid-template-columns:1fr}.summary-balance{grid-column:auto}}@media print{body{padding:0;background:#fff}.page{max-width:none;padding:0;border-radius:0;box-shadow:none}.stats,.charts{break-inside:avoid;page-break-inside:avoid}.chart{break-inside:avoid;page-break-inside:avoid}.closing-summary{break-inside:avoid;page-break-inside:avoid}}
  </style></head><body><main class="page"><h1>Tracky Spending Summary</h1><div class="sub">${escapeHtml(report.period)} · ${escapeHtml(report.from)} to ${escapeHtml(report.through)} · ${escapeHtml(report.currencyCode)}</div>
  <section class="stats"><div class="stat"><span>Net spending</span><b>${escapeHtml(money(report.totalMinor, report.currencyCode))}</b></div><div class="stat"><span>Income</span><b>${escapeHtml(money(report.incomeMinor, report.currencyCode))}</b></div><div class="stat"><span>Net cash flow</span><b>${escapeHtml(money(report.incomeMinor - report.totalMinor, report.currencyCode))}</b></div><div class="stat"><span>${projectionLabel}</span><b>${escapeHtml(money(projectionAmount, report.currencyCode))}</b></div><div class="stat"><span>Daily average</span><b>${escapeHtml(money(report.averageMinor, report.currencyCode))}</b></div></section>
  <section class="charts"><div class="chart"><h2>Category share</h2><div class="pie"><svg viewBox="0 0 200 200" role="img" aria-label="Spending share by category">${donutSvg(report.categories)}<circle cx="100" cy="100" r="43" fill="#fff"/><text x="100" y="96" text-anchor="middle" font-size="11" fill="#777">NET SPEND</text><text x="100" y="117" text-anchor="middle" font-size="13" font-weight="700" fill="#15151a">${escapeHtml(money(report.totalMinor, report.currencyCode))}</text></svg><ul class="legend">${legend || '<li>No category spending</li>'}</ul></div></div><div class="chart"><h2>Category comparison</h2><svg class="bars" viewBox="0 0 520 ${Math.max(64, catCount * 46)}" preserveAspectRatio="none" role="img" aria-label="Bar chart of category spending">${barSvg(report.categories, report.currencyCode)}</svg></div></section>
  <section class="table-section"><h2>Payment method summary</h2><table><thead><tr><th>Method</th><th class="right">Expenses</th><th class="right">Refunds</th><th class="right">Net</th><th class="right">Expense / refund count</th></tr></thead><tbody>${paymentRows || '<tr><td colspan="5">No expense or refund transactions in this period.</td></tr>'}</tbody></table></section>
  ${transactionSection}
  ${closingSummary}
  <div class="foot">Generated on this device by Tracky. Refunds offset net spending; income is reported separately. This report is a summary, not financial advice.</div></main></body></html>`;
}
