import { RateLimitTracker } from './rate-limit.tracker';

describe('RateLimitTracker', () => {
  let tracker: RateLimitTracker;

  beforeEach(() => {
    tracker = new RateLimitTracker();
  });

  it('reports null ratio before any response is observed', () => {
    expect(tracker.remainingRatio(1)).toBeNull();
    expect(tracker.isLow(1)).toBe(false);
  });

  it('tracks the last observed ratio', () => {
    tracker.record(1, 4000, 5000);
    expect(tracker.remainingRatio(1)).toBeCloseTo(0.8, 5);
    expect(tracker.isLow(1)).toBe(false);
  });

  it('flags an installation below the 10% low-water mark', () => {
    tracker.record(1, 400, 5000); // 8%
    expect(tracker.isLow(1)).toBe(true);
  });

  it('keeps installations independent', () => {
    tracker.record(1, 100, 5000); // low
    tracker.record(2, 5000, 5000); // full
    expect(tracker.isLow(1)).toBe(true);
    expect(tracker.isLow(2)).toBe(false);
  });

  it('ignores malformed header values', () => {
    tracker.record(1, NaN, 5000);
    tracker.record(1, 100, 0);
    expect(tracker.remainingRatio(1)).toBeNull();
  });
});
