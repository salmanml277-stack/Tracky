import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { validateLocalBackup } from '../src/database';
import { amountToMinor, compareSpendingPeriods, crossedBudgetThresholds, filteredTotal, getSpendingInsight, inferCsvColumnMapping, mapCsvRows, matchesExpenseSearch, matchesPeriod, nextRecurringDate, parseCsvText, parseQuickEntryLink, recurringMonthlyEquivalent, savingsGoalProgress } from '../src/domain';

describe('entry amount', () => {
  it('converts decimal input to integer minor units', () => {
    assert.equal(amountToMinor('125.50'), 12550);
    assert.equal(amountToMinor('0'), 0);
  });
});

describe('CSV transaction import', () => {
  it('parses quoted commas, escaped quotes, and embedded newlines', () => {
    const parsed = parseCsvText('\uFEFFDate,Amount,Note\r\n2026-11-29,"1,250.00","Cafe, ""Central""\nbranch"\r\n');
    assert.deepEqual(parsed.headers, ['Date', 'Amount', 'Note']);
    assert.deepEqual(parsed.rows, [['2026-11-29', '1,250.00', 'Cafe, "Central"\nbranch']]);
  });

  it('infers common columns and maps ISO dates and currency amounts', () => {
    const mapping = inferCsvColumnMapping(['Transaction Date', 'Description', 'Amount', 'Category']);
    const mapped = mapCsvRows(
      [['2026-11-29', 'Market', 'Rs 1,250.50', 'Food']],
      mapping,
      'auto',
    );
    assert.equal(mapped.errors.length, 0);
    assert.deepEqual(mapped.records.map(record => ({
      amountMinor: record.amountMinor,
      categoryName: record.categoryName,
      note: record.note,
      kind: record.kind,
    })), [{ amountMinor: 125050, categoryName: 'Food', note: 'Market', kind: 'expense' }]);
  });

  it('supports semicolon-delimited bank exports, explicit date formats, and localized amounts', () => {
    const parsed = parseCsvText('Transaction Date;Amount;Time;Description\n30/11/2026;"1.234,50";"9:15 PM";Rent\n');
    const mapping = inferCsvColumnMapping(parsed.headers);
    const mapped = mapCsvRows(parsed.rows, mapping, 'DMY');
    assert.equal(mapped.errors.length, 0);
    assert.equal(mapped.records[0].amountMinor, 123450);
    assert.equal(mapped.records[0].occurredAt.getHours(), 21);
    assert.equal(mapped.records[0].occurredAt.getMinutes(), 15);
  });

  it('reports ambiguous dates and recognizes negative amounts as credits', () => {
    const mapped = mapCsvRows([
      ['03/04/2026', '-25.50'],
      ['2026-04-03', '-25.50'],
    ], { dateColumn: 0, amountColumn: 1 }, 'auto');
    assert.deepEqual(mapped.errors, [{ rowNumber: 2, message: 'date is invalid or ambiguous' }]);
    assert.equal(mapped.records[0].kind, 'credit');
    assert.equal(mapped.records[0].amountMinor, 2550);
  });

  it('maps income and payment methods while keeping income out of spending totals', () => {
    const headers = ['Date', 'Amount', 'Type', 'Payment Method'];
    const mapping = inferCsvColumnMapping(headers);
    const mapped = mapCsvRows([
      ['2026-11-29', '2500.00', 'Salary', 'Bank transfer'],
      ['2026-11-29', '12.50', 'Expense', 'Cash'],
    ], mapping, 'auto');

    assert.deepEqual(mapped.records.map(({ kind, paymentMethod }) => ({ kind, paymentMethod })), [
      { kind: 'income', paymentMethod: 'bank' },
      { kind: 'expense', paymentMethod: 'cash' },
    ]);
    assert.equal(filteredTotal([
      { amount_minor: 250000, kind: 'income' as const },
      { amount_minor: 1250, kind: 'expense' as const },
    ]), 1250);
  });

  it('rejects malformed or oversized CSV input', () => {
    assert.throws(() => parseCsvText('Date,Amount\n"2026-11-29,12'), /unfinished quoted/);
    assert.throws(() => parseCsvText('x'.repeat(5_000_001)), /5 MB/);
  });
});

describe('history period filters', () => {
  const now = new Date(2026, 10, 29, 12);
  it('matches today and current calendar month', () => {
    assert.equal(matchesPeriod(new Date(2026, 10, 29, 8).toISOString(), 'Today', now), true);
    assert.equal(matchesPeriod(new Date(2026, 9, 29).toISOString(), 'This Month', now), false);
  });
  it('keeps All inclusive and applies credit offsets to totals', () => {
    assert.equal(matchesPeriod('2020-01-01T00:00:00.000Z', 'All', now), true);
    assert.equal(filteredTotal([{ amount_minor: 10000, kind: 'expense' }, { amount_minor: 2500, kind: 'credit' }]), 7500);
  });
});

describe('cash-flow period comparisons', () => {
  it('reports the signed difference and percentage, and avoids a zero baseline', () => {
    assert.deepEqual(compareSpendingPeriods(12500, 10000), {
      differenceMinor: 2500, changePercent: 25, direction: 'up',
    });
    assert.deepEqual(compareSpendingPeriods(7500, 10000), {
      differenceMinor: -2500, changePercent: 25, direction: 'down',
    });
    assert.equal(compareSpendingPeriods(10000, 0), null);
  });
});

describe('budget alert thresholds', () => {
  it('only reports thresholds crossed by an increase in spending', () => {
    assert.deepEqual(crossedBudgetThresholds(700, 850, 1000), [80]);
    assert.deepEqual(crossedBudgetThresholds(850, 1100, 1000), [100]);
    assert.deepEqual(crossedBudgetThresholds(700, 1100, 1000), [100]);
    assert.deepEqual(crossedBudgetThresholds(900, 800, 1000), []);
    assert.deepEqual(crossedBudgetThresholds(0, 1000, null), []);
  });
});

describe('transaction search', () => {
  const item = {
    category_name: 'Groceries',
    note: 'Sunday market',
    amount_minor: 12550,
    kind: 'expense' as const,
    occurred_at: '2026-11-29T10:00:00.000Z',
  };

  it('matches category, note, amount, and transaction type without case sensitivity', () => {
    assert.equal(matchesExpenseSearch(item, 'GROC'), true);
    assert.equal(matchesExpenseSearch(item, 'market'), true);
    assert.equal(matchesExpenseSearch(item, '125.50'), true);
    assert.equal(matchesExpenseSearch(item, 'expense'), true);
    assert.equal(matchesExpenseSearch(item, 'coffee'), false);
  });

  it('treats a blank query as no additional filter', () => {
    assert.equal(matchesExpenseSearch(item, '  '), true);
  });
});

describe('quick-entry links', () => {
  it('parses valid draft values without saving a transaction', () => {
    assert.deepEqual(
      parseQuickEntryLink('tracky:///?action=quick-add&amount=125.50&category=food&note=Lunch%20out'),
      { amount: '125.50', categoryId: 'food', note: 'Lunch out' },
    );
    assert.equal(parseQuickEntryLink('https://example.com/?action=quick-add'), null);
    assert.equal(parseQuickEntryLink('tracky:///?action=history'), null);
  });

  it('rejects invalid amounts and oversized notes', () => {
    assert.equal('error' in (parseQuickEntryLink('tracky:///?action=quick-add&amount=1.234') ?? {}), true);
    const longNote = 'a'.repeat(141);
    assert.equal('error' in (parseQuickEntryLink(`tracky:///?action=quick-add&note=${longNote}`) ?? {}), true);
  });
});

describe('recurring schedules', () => {
  it('advances weekly schedules by seven days', () => {
    assert.equal(nextRecurringDate('2026-11-29', 'weekly', 29), '2026-12-06');
  });

  it('keeps the anchored monthly day after short months', () => {
    assert.equal(nextRecurringDate('2026-01-31', 'monthly', 31), '2026-02-28');
    assert.equal(nextRecurringDate('2026-02-28', 'monthly', 31), '2026-03-31');
  });

  it('rejects invalid dates and anchors', () => {
    assert.throws(() => nextRecurringDate('2026-02-30', 'monthly', 30), /date is invalid/);
    assert.throws(() => nextRecurringDate('2026-02-28', 'monthly', 0), /anchor day is invalid/);
  });
});

describe('savings goals and spending insights', () => {
  it('clamps savings progress to the completed range and rejects invalid amounts', () => {
    assert.equal(savingsGoalProgress(2500, 10000), 0.25);
    assert.equal(savingsGoalProgress(12000, 10000), 1);
    assert.throws(() => savingsGoalProgress(0, 0), /invalid/);
  });

  it('normalizes weekly recurring expenses to a monthly estimate', () => {
    assert.equal(recurringMonthlyEquivalent(12000, 'weekly'), 52000);
    assert.equal(recurringMonthlyEquivalent(12000, 'monthly'), 12000);
    assert.throws(() => recurringMonthlyEquivalent(0, 'weekly'), /invalid/);
  });

  it('prioritizes a projected budget overrun, then the leading category', () => {
    assert.deepEqual(getSpendingInsight({
      spentMinor: 8000, projectedMinor: 12000, budgetMinor: 10000,
      topCategory: { name: 'Food', amountMinor: 4000 },
    }), { kind: 'budget-over', amountMinor: 2000 });
    assert.deepEqual(getSpendingInsight({
      spentMinor: 8000, projectedMinor: 9000, budgetMinor: 10000,
      topCategory: { name: 'Food', amountMinor: 4000 },
    }), { kind: 'top-category', categoryName: 'Food', sharePercent: 50 });
    assert.deepEqual(getSpendingInsight({
      spentMinor: 0, projectedMinor: 0, budgetMinor: null, topCategory: null,
    }), { kind: 'no-data' });
  });
});

describe('savings goal backups', () => {
  const legacyBackup = {
    format: 'tracky-local-backup',
    version: 1,
    createdAt: '2026-11-30T00:00:00.000Z',
    data: {
      categories: [{ id: 'food', name: 'Food', emoji: '🍜', color: '#000000', sort_order: 0, is_default: 1, is_active: 1, monthly_budget_minor: null }],
      expenses: [],
      settings: [],
    },
  };

  it('continues to accept older backups and validates saved goal records', () => {
    assert.doesNotThrow(() => validateLocalBackup(legacyBackup));
    assert.doesNotThrow(() => validateLocalBackup({
      ...legacyBackup,
      data: {
        ...legacyBackup.data,
        savings_goals: [{ id: 'goal-1', title: 'Emergency fund', target_minor: 100000, saved_minor: 25000, deadline_on: null, created_at: '2026-11-30T00:00:00.000Z' }],
      },
    }));
    assert.throws(() => validateLocalBackup({
      ...legacyBackup,
      data: {
        ...legacyBackup.data,
        savings_goals: [{ id: 'goal-1', title: 'Emergency fund', target_minor: 100000, saved_minor: -1, deadline_on: null, created_at: '2026-11-30T00:00:00.000Z' }],
      },
    }), /savings goal.*invalid/i);
  });
});
