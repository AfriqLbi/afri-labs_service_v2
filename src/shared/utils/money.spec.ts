import { assertMinorUnit, formatMinorUnits, parseToMinorUnits, addMinorUnits, computeAverageCost } from './money';

describe('Money utilities', () => {
  describe('assertMinorUnit', () => {
    it('accepts zero', () => expect(() => assertMinorUnit(0)).not.toThrow());
    it('accepts positive integers', () => expect(() => assertMinorUnit(100000)).not.toThrow());
    it('rejects negative values', () => expect(() => assertMinorUnit(-1)).toThrow());
    it('rejects floats', () => expect(() => assertMinorUnit(10.5)).toThrow());
    it('rejects strings', () => expect(() => assertMinorUnit('100')).toThrow());
    it('rejects null', () => expect(() => assertMinorUnit(null)).toThrow());
  });

  describe('formatMinorUnits', () => {
    it('formats NGN correctly', () => {
      const result = formatMinorUnits(100050, 'NGN');
      expect(result).toContain('1,000');
    });
    it('formats USD correctly', () => {
      const result = formatMinorUnits(1099, 'USD');
      expect(result).toContain('10.99');
    });
  });

  describe('parseToMinorUnits', () => {
    it('converts 10.99 USD → 1099', () => expect(parseToMinorUnits('10.99', 'USD')).toBe(1099));
    it('converts 1000 NGN → 100000', () => expect(parseToMinorUnits(1000, 'NGN')).toBe(100000));
    it('throws on invalid string', () => expect(() => parseToMinorUnits('abc', 'NGN')).toThrow());
  });

  describe('addMinorUnits', () => {
    it('adds correctly', () => expect(addMinorUnits(100, 200)).toBe(300));
    it('throws on negative input', () => expect(() => addMinorUnits(-1, 100)).toThrow());
  });

  describe('computeAverageCost', () => {
    it('calculates average on first receipt (onHand=0)', () => {
      expect(computeAverageCost(0, 0, 10, 5000)).toBe(5000);
    });
    it('blends new cost with existing', () => {
      // 10 units @ 5000 existing, 5 units @ 6000 new → (50000+30000)/15 = 5333
      expect(computeAverageCost(10, 5000, 5, 6000)).toBe(5333);
    });
    it('returns 0 when qty=0 and onHand=0', () => {
      expect(computeAverageCost(0, 0, 0, 0)).toBe(0);
    });
  });
});
