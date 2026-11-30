/** Date helpers keep all stored timestamps in UTC and expose UTC day boundaries. */

export function dayRange(dateInput: string): { start: Date; end: Date } {
  const date = new Date(dateInput);
  if (Number.isNaN(date.getTime())) throw new Error('Invalid date');
  const start = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 0, 0, 0, 0),
  );
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}

export function monthRange(year: number, month: number): { start: Date; end: Date } {
  const start = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0));
  const end = new Date(Date.UTC(year, month, 1, 0, 0, 0, 0));
  return { start, end };
}

export function rangeFromQuery(from?: string, to?: string): { gte?: Date; lte?: Date } {
  const range: { gte?: Date; lte?: Date } = {};
  if (from) {
    const start = new Date(from);
    if (Number.isNaN(start.getTime())) throw new Error('Invalid "from" date');
    range.gte = start;
  }
  if (to) {
    const end = new Date(to);
    if (Number.isNaN(end.getTime())) throw new Error('Invalid "to" date');
    // Include the whole day when a date-only value is supplied.
    if (/^\d{4}-\d{2}-\d{2}$/.test(to)) end.setUTCHours(23, 59, 59, 999);
    range.lte = end;
  }
  return range;
}

export function formatUtcDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}
