import { DateTime } from 'luxon';
import { atTime, isWorkingDay, toDateOnly } from './workspace-time';

describe('workspace time', () => {
  it.each([
    ['Asia/Jakarta', '2026-12-21T00:30'],
    ['Asia/Jakarta', '2026-12-21T09:00'],
    ['Asia/Tokyo', '2026-12-21T23:59'],
    ['UTC', '2026-12-21T00:00'],
    ['America/New_York', '2026-12-21T23:59'],
  ])('stores the calendar day people in %s see at %s', (zone, local) => {
    expect(toDateOnly(DateTime.fromISO(local, { zone })).toISOString()).toBe(
      '2026-12-21T00:00:00.000Z',
    );
  });

  it('reads HH:mm as wall-clock time in the zone of the day', () => {
    const day = DateTime.fromISO('2026-12-21T17:45', { zone: 'Asia/Jakarta' });
    expect(atTime(day, '09:05').toUTC().toISO()).toBe(
      '2026-12-21T02:05:00.000Z',
    );
  });

  it('treats 0 as Sunday', () => {
    const sunday = DateTime.fromISO('2026-12-20', { zone: 'UTC' });
    expect(isWorkingDay(sunday, [0])).toBe(true);
    expect(isWorkingDay(sunday, [1, 2, 3, 4, 5, 6])).toBe(false);
    expect(isWorkingDay(sunday.plus({ days: 1 }), [0])).toBe(false);
  });
});
