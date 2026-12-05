import { describe, it, expect } from 'vitest';
import { checkAtCafe } from './geo';

const cafe = { lat: 19.2584498, lng: 72.977272, radius: 150 };

describe('checkAtCafe', () => {
  it('refuses the clock-in that got through in the trial, about 230 m away', () => {
    const r = checkAtCafe({ lat: 19.259637322414193, lng: 72.97908483105354, accuracy: 35 }, cafe);
    expect(r.ok).toBe(false);
    expect(r.distance).toBeGreaterThan(200);
  });

  it('allows a good fix at the café', () => {
    expect(checkAtCafe({ lat: cafe.lat, lng: cafe.lng, accuracy: 15 }, cafe).ok).toBe(true);
  });

  it('refuses a weak GPS fix even when it points at the café', () => {
    const r = checkAtCafe({ lat: cafe.lat, lng: cafe.lng, accuracy: 900 }, cafe);
    expect(r.ok).toBe(false);
    expect(r.weak).toBe(true);
  });
});
