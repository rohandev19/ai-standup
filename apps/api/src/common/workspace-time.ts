import { DateTime } from 'luxon';

/**
 * Value for a @db.Date column: midnight UTC of the calendar day `local` shows.
 * A plain local midnight is stored as the day before in every zone east of UTC.
 */
export function toDateOnly(local: DateTime): Date {
  return local
    .setZone('utc', { keepLocalTime: true })
    .startOf('day')
    .toJSDate();
}

/** `day` at a wall-clock time written as "HH:mm". */
export function atTime(day: DateTime, time: string): DateTime {
  const [hour, minute] = time.split(':').map(Number);
  return day.set({ hour, minute, second: 0, millisecond: 0 });
}

/** workingDays uses 0 (Sun) to 6 (Sat); Luxon counts Sunday as 7, so both are accepted. */
export function isWorkingDay(day: DateTime, workingDays: number[]): boolean {
  return (
    workingDays.includes(day.weekday) || workingDays.includes(day.weekday % 7)
  );
}
