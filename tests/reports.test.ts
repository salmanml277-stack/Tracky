import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { createSpendingReport, escapeCsvCell, isValidReportDateRange, spendingReportCsv, spendingReportHtml } from '../src/reports';

const report = createSpendingReport({
  period: 'Custom',
  from: '2026-11-01',
  through: '2026-11-02',
  currencyCode: 'USD',
  averageDays: 2,
  projectedMinor: null,
  budgetMinor: null,
  budgetRemainingMinor: null,
  transactions: [
    { id: 'expense', occurredAt: '2026-11-01T12:00:00', categoryId: 'food', category: 'Food', emoji: '🍎', note: 'Private lunch', amountMinor: 500, kind: 'expense', paymentMethod: 'cash' },
    { id: 'refund', occurredAt: '2026-11-02T12:00:00', categoryId: 'food', category: 'Food', emoji: '🍎', note: null, amountMinor: 100, kind: 'credit', paymentMethod: 'cash' },
    { id: 'income', occurredAt: '2026-11-02T13:00:00', categoryId: 'income', category: 'Income', emoji: '💰', note: null, amountMinor: 1000, kind: 'income', paymentMethod: 'card' },
  ],
});

describe('spending reports', () => {
  it('neutralizes spreadsheet formulas after whitespace and invisible controls', () => {
    assert.equal(escapeCsvCell(' =HYPERLINK("https://example.com")'), `"' =HYPERLINK(""https://example.com"")"`);
    assert.equal(escapeCsvCell('\u200B@SUM(A1:A2)'), `"'\u200B@SUM(A1:A2)"`);
    assert.equal(escapeCsvCell('ordinary text'), '"ordinary text"');
  });

  it('summarizes net spending, income, categories, and payment methods separately', () => {
    assert.equal(report.totalMinor, 400);
    assert.equal(report.expenseMinor, 500);
    assert.equal(report.refundMinor, 100);
    assert.equal(report.incomeMinor, 1000);
    assert.equal(report.averageMinor, 200);
    assert.deepEqual(report.categories.map(({ name, amountMinor }) => ({ name, amountMinor })), [{ name: 'Food', amountMinor: 400 }]);
    assert.deepEqual(report.paymentMethods.map(({ method, expenseMinor, refundMinor, expenseCount, refundCount }) => ({ method, expenseMinor, refundMinor, expenseCount, refundCount })), [
      { method: 'cash', expenseMinor: 500, refundMinor: 100, expenseCount: 1, refundCount: 1 },
    ]);
  });

  it('ends CSV and PDF exports with a period-end financial summary', () => {
    const csv = spendingReportCsv(report);
    const csvSummaryIndex = csv.lastIndexOf('"Period-end summary"');
    assert.ok(csvSummaryIndex > csv.indexOf('"Transactions"'));
    assert.match(csv, /"Total income","10\.00","USD"/);
    assert.match(csv, /"Total expenses","5\.00","USD"/);
    assert.match(csv, /"Refunds","1\.00","USD"/);
    assert.match(csv, /"Net expenses","4\.00","USD"/);
    assert.match(csv, /"Net balance \(period cash flow\)","6\.00","USD"/);
    assert.ok(csv.trimEnd().endsWith('"Balance basis","Selected report period only; opening account balances are not included.",""'));

    const html = spendingReportHtml(report);
    assert.ok(html.indexOf('<h2>Transactions</h2>') < html.indexOf('<h2>Period-end summary</h2>'));
    assert.match(html, /Total income/);
    assert.match(html, /Total expenses/);
    assert.match(html, /Refunds/);
    assert.match(html, /Net expenses/);
    assert.match(html, /Net balance · period cash flow/);
    assert.match(html, /not a live bank balance/);
  });

  it('omits category and payment method details for income transactions', () => {
    const incomeCsvRow = spendingReportCsv(report).split('\r\n').find(row => row.includes('"income"'));
    assert.ok(incomeCsvRow);
    assert.match(incomeCsvRow, /"Income","",/);
    assert.ok(incomeCsvRow.endsWith('"income",""'));

    const html = spendingReportHtml(report);
    assert.match(html, /<td>Income<\/td><td><\/td><td>Income<\/td><td>—<\/td>/);
  });

  it('validates inclusive custom date ranges', () => {
    assert.equal(isValidReportDateRange('2026-02-28', '2026-03-01'), true);
    assert.equal(isValidReportDateRange('2026-02-30', '2026-03-01'), false);
    assert.equal(isValidReportDateRange('2026-03-02', '2026-03-01'), false);
  });

  it('omits transaction-level data and private notes when requested in CSV and PDF', () => {
    const csvWithoutTransactions = spendingReportCsv(report, { includeTransactions: false, includeNotes: false });
    assert.equal(csvWithoutTransactions.includes('Transactions'), false);
    assert.equal(csvWithoutTransactions.includes('Private lunch'), false);
    assert.match(csvWithoutTransactions, /Payment method summary/);

    const csvWithoutNotes = spendingReportCsv(report, { includeTransactions: true, includeNotes: false });
    assert.equal(csvWithoutNotes.includes('Private lunch'), false);
    assert.match(csvWithoutNotes, /"Date","Time","Category","Amount","Currency","Type","Payment method"/);

    const html = spendingReportHtml(report, { includeTransactions: false, includeNotes: false });
    assert.equal(html.includes('Private lunch'), false);
    assert.equal(html.includes('<h2>Transactions</h2>'), false);
    assert.match(html, /Payment method summary/);
    assert.match(html, /display:table-header-group/);
    assert.match(html, /counter\(page\)/);
  });
});
