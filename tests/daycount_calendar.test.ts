import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addDays,
  addMonths,
  adjustBusinessDay,
  fromEpochDays,
  getCalendar,
  isLeapYear,
  toEpochDays,
} from '../src/calendar.ts';
import { dayCountFraction } from '../src/daycount.ts';
import { BusinessDayConvention, DayCountConvention } from '../src/types.ts';

test('calendar civil <-> epoch-day roundtrip across leap & century boundaries', () => {
  const probeDates = [
    '1900-03-01',
    '1970-01-01',
    '2000-02-29',
    '2024-02-29',
    '2026-12-04',
    '2100-02-28',
    '2100-03-01',
  ];
  for (const d of probeDates) {
    assert.equal(fromEpochDays(toEpochDays(d)), d);
  }
  assert.equal(isLeapYear(2000), true);
  assert.equal(isLeapYear(1900), false);
  assert.equal(isLeapYear(2024), true);
  assert.equal(isLeapYear(2100), false);
  assert.equal(addDays('2024-02-28', 1), '2024-02-29');
  assert.equal(addDays('2025-02-28', 1), '2025-03-01');
  assert.equal(addMonths('2026-02-28', 1, true), '2026-03-31');
  assert.equal(addMonths('2026-01-31', 1, true), '2026-02-28');
});

test('business-day roll conventions handle weekends, month-end, and holidays', () => {
  const mumbai = getCalendar('IN_MUMBAI');
  // 2026-10-02 is Friday Gandhi Jayanti (holiday in Mumbai), followed by Sat/Sun -> Mon 2026-10-05
  assert.equal(
    adjustBusinessDay('2026-10-02', BusinessDayConvention.FOLLOWING, mumbai),
    '2026-10-05',
  );
  assert.equal(
    adjustBusinessDay('2026-10-02', BusinessDayConvention.PRECEDING, mumbai),
    '2026-10-01',
  );
  // 2026-10-31 is Saturday -> FOLLOWING rolls into Nov (2026-11-02), MODIFIED_FOLLOWING rolls back to Friday 2026-10-30
  assert.equal(
    adjustBusinessDay('2026-10-31', BusinessDayConvention.FOLLOWING, mumbai),
    '2026-11-02',
  );
  assert.equal(
    adjustBusinessDay('2026-10-31', BusinessDayConvention.MODIFIED_FOLLOWING, mumbai),
    '2026-10-30',
  );
});

test('day-count conventions match exact ISDA/ICMA closed-form values', () => {
  // ACT/360 and ACT/365F
  assert.equal(
    dayCountFraction('2026-01-01', '2026-07-01', DayCountConvention.ACT_360),
    181 / 360,
  );
  assert.equal(
    dayCountFraction('2026-01-01', '2026-07-01', DayCountConvention.ACT_365F),
    181 / 365,
  );

  // ACT/ACT ISDA crossing leap-year (2024) to non-leap (2025)
  const isdaCross = dayCountFraction('2024-07-01', '2025-07-01', DayCountConvention.ACT_ACT_ISDA);
  assert.ok(Math.abs(isdaCross - (184 / 366 + 181 / 365)) < 1e-14);

  // ACT/ACT ICMA semi-annual regular period = exact 0.5
  const icmaReg = dayCountFraction('2026-01-15', '2026-07-15', DayCountConvention.ACT_ACT_ICMA, {
    frequency: 2,
    refPeriodStart: '2026-01-15',
    refPeriodEnd: '2026-07-15',
  });
  assert.equal(icmaReg, 0.5);

  // 30/360 US vs 30E/360
  assert.equal(
    dayCountFraction('2026-01-31', '2026-03-31', DayCountConvention.THIRTY_360_US),
    60 / 360,
  );
  assert.equal(
    dayCountFraction('2024-02-29', '2024-03-31', DayCountConvention.THIRTY_360_US),
    30 / 360,
  );
  assert.equal(
    dayCountFraction('2024-02-29', '2024-03-31', DayCountConvention.THIRTY_E_360),
    31 / 360,
  );
});

test('invariant: additive day-count fractions & zero-length intervals', () => {
  const additiveConvs = [
    DayCountConvention.ACT_360,
    DayCountConvention.ACT_365F,
    DayCountConvention.ACT_ACT_ISDA,
  ];
  for (const conv of additiveConvs) {
    assert.equal(dayCountFraction('2026-05-01', '2026-05-01', conv), 0);
    const a = dayCountFraction('2024-02-15', '2024-11-20', conv);
    const b = dayCountFraction('2024-11-20', '2025-08-10', conv);
    const whole = dayCountFraction('2024-02-15', '2025-08-10', conv);
    assert.ok(Math.abs(a + b - whole) < 1e-13, `Additivity failed for ${conv}`);
  }
});
