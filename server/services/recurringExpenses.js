'use strict';

// The SQL RPC repeats this guard while holding the recurring row lock. Keeping
// it here makes the regular (non-racing) API response and UI state explicit.
function isRecurringAppliedForPeriod(lastAppliedPeriod, periodStart) {
  return Boolean(lastAppliedPeriod && lastAppliedPeriod === periodStart);
}

module.exports = { isRecurringAppliedForPeriod };
