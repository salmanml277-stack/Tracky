export function amountToMinor(amount: string): number {
  return Math.round((Number.parseFloat(amount) || 0) * 100);
}

export type TransactionKind = 'expense' | 'credit' | 'income';
export type PaymentMethod = 'cash' | 'card' | 'bank' | 'other';

export type CsvDateFormat = 'auto' | 'YMD' | 'DMY' | 'MDY';
export type CsvColumnMapping = {
  dateColumn: number;
  amountColumn: number;
  categoryColumn?: number;
  noteColumn?: number;
  typeColumn?: number;
  paymentColumn?: number;
  timeColumn?: number;
};
export type CsvImportRecord = {
  rowNumber: number;
  amountMinor: number;
  occurredAt: Date;
  categoryName: string | null;
  note: string;
  kind: TransactionKind;
  paymentMethod: PaymentMethod;
};

export function parseCsvText(input: string): { headers: string[]; rows: string[][] } {
  if (input.length > 5_000_000) throw new Error('This CSV is larger than Tracky can import (5 MB).');
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const delimiterCounts = new Map<string, number>([[',', 0], [';', 0], ['\t', 0]]);
  let headerQuoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"') {
      if (headerQuoted && text[index + 1] === '"') index += 1;
      else headerQuoted = !headerQuoted;
    } else if (!headerQuoted && (character === '\r' || character === '\n')) {
      break;
    } else if (!headerQuoted && delimiterCounts.has(character)) {
      delimiterCounts.set(character, (delimiterCounts.get(character) ?? 0) + 1);
    }
  }
  const delimiter = [...delimiterCounts.entries()].sort((left, right) => right[1] - left[1])[0][0];
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;
  let closedQuote = false;

  const finishField = () => {
    record.push(field);
    field = '';
    closedQuote = false;
  };
  const finishRecord = () => {
    finishField();
    if (record.some(value => value.trim() !== '')) {
      if (record.length > 100) throw new Error('This CSV has too many columns.');
      records.push(record);
      if (records.length > 10_001) throw new Error('This CSV has too many rows (10,000 maximum).');
    }
    record = [];
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
          closedQuote = true;
        }
      } else {
        field += character;
      }
      continue;
    }
    if (closedQuote && character !== delimiter && character !== '\r' && character !== '\n' && !/\s/.test(character)) {
      throw new Error('This CSV has an invalid quoted field.');
    }
    if (character === '"' && field.length === 0 && !closedQuote) {
      quoted = true;
    } else if (character === delimiter) {
      finishField();
    } else if (character === '\r' || character === '\n') {
      if (character === '\r' && text[index + 1] === '\n') index += 1;
      finishRecord();
    } else if (!closedQuote) {
      field += character;
    }
  }
  if (quoted) throw new Error('This CSV has an unfinished quoted field.');
  if (field.length > 0 || record.length > 0) finishRecord();
  if (records.length < 2) throw new Error('The CSV needs a header row and at least one transaction.');

  const headers = records[0].map(header => header.trim());
  if (headers.some(header => !header)) throw new Error('Every CSV column needs a header.');
  const rows = records.slice(1).map(row => {
    if (row.length > headers.length && row.slice(headers.length).some(value => value.trim() !== '')) {
      throw new Error('A CSV row has more columns than the header. Check that separators inside values are quoted.');
    }
    return [...row.slice(0, headers.length), ...Array(Math.max(0, headers.length - row.length)).fill('')];
  });
  return { headers, rows };
}

export function inferCsvColumnMapping(headers: string[]): CsvColumnMapping {
  const normalized = headers.map(header => header.toLowerCase().replace(/[^a-z]/g, ''));
  const find = (names: string[]) => normalized.findIndex(header => names.includes(header));
  const dateColumn = find(['date', 'transactiondate', 'transdate', 'posteddate', 'valuedate']);
  const amountColumn = find(['amount', 'transactionamount', 'value', 'debitamount', 'creditamount']);
  const categoryColumn = find(['category', 'typecategory']);
  const noteColumn = find(['note', 'description', 'details', 'memo', 'merchant', 'payee']);
  const typeColumn = find(['type', 'kind', 'transactiontype', 'debitcredit', 'direction']);
  const paymentColumn = find(['paymentmethod', 'paymenttype', 'method', 'accounttype']);
  const timeColumn = find(['time', 'transactiontime', 'transtime']);
  return {
    dateColumn: Math.max(0, dateColumn),
    amountColumn: Math.max(0, amountColumn),
    ...(categoryColumn >= 0 ? { categoryColumn } : {}),
    ...(noteColumn >= 0 ? { noteColumn } : {}),
    ...(typeColumn >= 0 ? { typeColumn } : {}),
    ...(paymentColumn >= 0 ? { paymentColumn } : {}),
    ...(timeColumn >= 0 ? { timeColumn } : {}),
  };
}

function parseCsvDate(value: string, format: CsvDateFormat): Date | null {
  const dateText = value.trim();
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(dateText);
  let year: number;
  let month: number;
  let day: number;
  if (iso) {
    year = Number(iso[1]); month = Number(iso[2]); day = Number(iso[3]);
  } else {
    const parts = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(dateText);
    if (!parts) return null;
    const first = Number(parts[1]);
    const second = Number(parts[2]);
    year = Number(parts[3]);
    const selectedFormat = format === 'auto'
      ? first > 12 ? 'DMY' : second > 12 ? 'MDY' : null
      : format;
    if (selectedFormat === 'YMD' || selectedFormat === null) return null;
    month = selectedFormat === 'DMY' ? second : first;
    day = selectedFormat === 'DMY' ? first : second;
  }
  const parsed = new Date(year, month - 1, day, 12);
  return parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === day
    ? parsed
    : null;
}

function parseCsvAmount(value: string): { amountMinor: number; negative: boolean } | null {
  let normalized = value.trim().replace(/[\s\u00a0]/g, '');
  const parenthesized = normalized.startsWith('(') && normalized.endsWith(')');
  if (parenthesized) normalized = normalized.slice(1, -1);
  normalized = normalized.replace(/[^\d.,+-]/g, '');
  if (normalized.includes(',') && normalized.includes('.') && normalized.lastIndexOf(',') > normalized.lastIndexOf('.')) {
    normalized = normalized.replace(/\./g, '').replace(',', '.');
  } else if (normalized.includes(',') && !normalized.includes('.')) {
    const commaDecimal = /,\d{1,2}$/.test(normalized);
    normalized = commaDecimal ? normalized.replace(',', '.') : normalized.replace(/,/g, '');
  } else {
    normalized = normalized.replace(/,/g, '');
    if (/^\d+\.\d{3}$/.test(normalized)) normalized = normalized.replace('.', '');
  }
  if (!/^[+-]?\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const amount = Number(normalized);
  const amountMinor = Math.round(Math.abs(amount) * 100);
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) return null;
  return { amountMinor, negative: parenthesized || amount < 0 };
}

export function mapCsvRows(
  rows: string[][],
  mapping: CsvColumnMapping,
  dateFormat: CsvDateFormat,
): { records: CsvImportRecord[]; errors: Array<{ rowNumber: number; message: string }> } {
  const records: CsvImportRecord[] = [];
  const errors: Array<{ rowNumber: number; message: string }> = [];
  for (const [index, row] of rows.entries()) {
    const rowNumber = index + 2;
    const date = parseCsvDate(row[mapping.dateColumn] ?? '', dateFormat);
    if (!date) {
      errors.push({ rowNumber, message: 'date is invalid or ambiguous' });
      continue;
    }
    const amount = parseCsvAmount(row[mapping.amountColumn] ?? '');
    if (!amount) {
      errors.push({ rowNumber, message: 'amount is invalid or zero' });
      continue;
    }
    const explicitType = mapping.typeColumn === undefined ? '' : (row[mapping.typeColumn] ?? '').trim().toLowerCase();
    const kind: TransactionKind = /salary|payroll|income|wage|earning/.test(explicitType)
      ? 'income'
      : /credit|refund|deposit/.test(explicitType) || (!explicitType && amount.negative)
        ? 'credit'
        : 'expense';
    const rawPayment = mapping.paymentColumn === undefined ? '' : (row[mapping.paymentColumn] ?? '').trim().toLowerCase();
    const paymentMethod: PaymentMethod = /cash|wallet/.test(rawPayment)
      ? 'cash'
      : /card|credit|debit/.test(rawPayment)
        ? 'card'
        : /bank|transfer|online/.test(rawPayment)
          ? 'bank'
          : 'other';
    const timeValue = mapping.timeColumn === undefined ? '' : (row[mapping.timeColumn] ?? '').trim();
    let hours = 12;
    let minutes = 0;
    if (timeValue) {
      const time = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/i.exec(timeValue);
      if (!time || Number(time[1]) > (time[3] ? 12 : 23) || Number(time[1]) < (time[3] ? 1 : 0) || Number(time[2]) > 59) {
        errors.push({ rowNumber, message: 'time is invalid' });
        continue;
      }
      hours = Number(time[1]) % 12 + (/PM/i.test(time[3] ?? '') ? 12 : 0);
      if (!time[3]) hours = Number(time[1]);
      minutes = Number(time[2]);
    }
    records.push({
      rowNumber,
      amountMinor: amount.amountMinor,
      occurredAt: new Date(date.getFullYear(), date.getMonth(), date.getDate(), hours, minutes),
      categoryName: mapping.categoryColumn === undefined ? null : (row[mapping.categoryColumn] ?? '').trim() || null,
      note: mapping.noteColumn === undefined ? '' : (row[mapping.noteColumn] ?? '').trim().slice(0, 140),
      kind,
      paymentMethod,
    });
  }
  return { records, errors };
}

export function matchesPeriod(dateValue: string, filter: 'Today' | 'This Week' | 'This Month' | 'All', now: Date): boolean {
  const date = new Date(dateValue);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (filter === 'Today') {
    const tomorrow = new Date(startOfToday);
    tomorrow.setDate(tomorrow.getDate() + 1);
    return date >= startOfToday && date < tomorrow;
  }
  if (filter === 'This Week') {
    const start = new Date(startOfToday);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    const end = new Date(start);
    end.setDate(end.getDate() + 7);
    return date >= start && date < end;
  }
  if (filter === 'This Month') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    const end = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    return date >= start && date < end;
  }
  return true;
}

export function matchesExpenseSearch(
  item: { category_name: string; note: string | null; amount_minor: number; kind: TransactionKind; occurred_at: string },
  query: string,
): boolean {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return true;
  const searchableText = [
    item.category_name,
    item.note ?? '',
    (item.amount_minor / 100).toFixed(2),
    String(item.amount_minor),
    item.kind,
    item.occurred_at,
  ].join(' ').toLowerCase();
  return searchableText.includes(normalizedQuery);
}

export type QuickEntryLink = {
  amount: string | null;
  categoryId: string | null;
  note: string | null;
};

export function parseQuickEntryLink(value: string): QuickEntryLink | { error: string } | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'tracky:' || url.searchParams.get('action') !== 'quick-add') return null;

  const amount = url.searchParams.get('amount');
  if (amount !== null && (!/^\d+(?:\.\d{1,2})?$/.test(amount) || !Number.isSafeInteger(Math.round(Number(amount) * 100)) || Number(amount) <= 0)) {
    return { error: 'The quick-entry amount is invalid. Use a positive amount with up to two decimal places.' };
  }
  const categoryId = url.searchParams.get('category');
  const note = url.searchParams.get('note');
  if (note !== null && note.length > 140) return { error: 'The quick-entry note must be 140 characters or fewer.' };

  return { amount, categoryId, note };
}

export function filteredTotal<T extends { amount_minor: number; kind: TransactionKind }>(items: T[]): number {
  // [I] Tracky treats a credit as an offset in totals; evidence doesn't define this accounting rule.
  return items.reduce((sum, item) => sum + (item.kind === 'income' ? 0 : item.kind === 'credit' ? -item.amount_minor : item.amount_minor), 0);
}

export function budgetCycleFor(date: Date, cycleStartDay: number) {
  const startForMonth = (year: number, month: number) => {
    const lastDay = new Date(year, month + 1, 0).getDate();
    return new Date(year, month, Math.min(cycleStartDay, lastDay));
  };
  let start = startForMonth(date.getFullYear(), date.getMonth());
  if (date < start) start = startForMonth(date.getFullYear(), date.getMonth() - 1);
  const end = startForMonth(start.getFullYear(), start.getMonth() + 1);
  return { start, end };
}

export function crossedBudgetThresholds(previousSpent: number, nextSpent: number, budget: number | null): Array<80 | 100> {
  if (budget === null || !Number.isSafeInteger(budget) || budget <= 0 || nextSpent <= previousSpent) return [];
  if (previousSpent < budget && nextSpent >= budget) return [100];
  if (previousSpent < budget * 0.8 && nextSpent >= budget * 0.8) return [80];
  return [];
}

export type RecurrenceFrequency = 'weekly' | 'monthly';

export function nextRecurringDate(dueOn: string, frequency: RecurrenceFrequency, anchorDay: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dueOn);
  if (!match || !Number.isInteger(anchorDay) || anchorDay < 1 || anchorDay > 31) throw new Error('The recurrence date or anchor day is invalid.');
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const current = new Date(Date.UTC(year, month, day));
  if (current.getUTCFullYear() !== year || current.getUTCMonth() !== month || current.getUTCDate() !== day) throw new Error('The recurrence date is invalid.');

  if (frequency === 'weekly') {
    current.setUTCDate(current.getUTCDate() + 7);
  } else {
    const nextMonth = new Date(Date.UTC(year, month + 1, 1));
    const lastDay = new Date(Date.UTC(nextMonth.getUTCFullYear(), nextMonth.getUTCMonth() + 1, 0)).getUTCDate();
    nextMonth.setUTCDate(Math.min(anchorDay, lastDay));
    return `${nextMonth.getUTCFullYear()}-${String(nextMonth.getUTCMonth() + 1).padStart(2, '0')}-${String(nextMonth.getUTCDate()).padStart(2, '0')}`;
  }
  return `${current.getUTCFullYear()}-${String(current.getUTCMonth() + 1).padStart(2, '0')}-${String(current.getUTCDate()).padStart(2, '0')}`;
}

export function savingsGoalProgress(savedMinor: number, targetMinor: number): number {
  if (!Number.isSafeInteger(savedMinor) || savedMinor < 0 || !Number.isSafeInteger(targetMinor) || targetMinor <= 0) {
    throw new Error('Savings goal amounts are invalid.');
  }
  return Math.min(1, savedMinor / targetMinor);
}

export function recurringMonthlyEquivalent(amountMinor: number, frequency: RecurrenceFrequency): number {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) throw new Error('Recurring amount is invalid.');
  const equivalent = frequency === 'weekly' ? Math.round(amountMinor * 52 / 12) : amountMinor;
  if (!Number.isSafeInteger(equivalent)) throw new Error('Recurring amount is too large.');
  return equivalent;
}

export type SpendingInsight =
  | { kind: 'no-data' }
  | { kind: 'budget-over'; amountMinor: number }
  | { kind: 'top-category'; categoryName: string; sharePercent: number }
  | { kind: 'projection'; projectedMinor: number };

export function getSpendingInsight(input: {
  spentMinor: number;
  projectedMinor: number;
  budgetMinor: number | null;
  topCategory: { name: string; amountMinor: number } | null;
}): SpendingInsight {
  if (input.spentMinor <= 0) return { kind: 'no-data' };
  if (input.budgetMinor !== null && input.budgetMinor > 0 && input.projectedMinor > input.budgetMinor) {
    return { kind: 'budget-over', amountMinor: input.projectedMinor - input.budgetMinor };
  }
  if (input.topCategory && input.topCategory.amountMinor > 0) {
    return {
      kind: 'top-category',
      categoryName: input.topCategory.name,
      sharePercent: Math.min(100, Math.round(input.topCategory.amountMinor / input.spentMinor * 100)),
    };
  }
  return { kind: 'projection', projectedMinor: input.projectedMinor };
}

export function compareSpendingPeriods(currentMinor: number, previousMinor: number) {
  if (!Number.isSafeInteger(currentMinor) || !Number.isSafeInteger(previousMinor) || previousMinor <= 0) return null;
  const differenceMinor = currentMinor - previousMinor;
  return {
    differenceMinor,
    changePercent: Math.round(Math.abs(differenceMinor) / previousMinor * 100),
    direction: differenceMinor > 0 ? 'up' as const : differenceMinor < 0 ? 'down' as const : 'same' as const,
  };
}
