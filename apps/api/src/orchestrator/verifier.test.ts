import { describe, expect, it } from 'vitest';
import type { Evidence } from '@loan/contracts';
import { SentenceSplitter, evidenceTokens, extract, verifySentence } from './verifier';

const ev = (facts: string[]): Evidence => ({ id: 'e1', source: { system: 'x', recordId: 'y' }, label: 'l', value: '', asOf: '', facts });
const tokens = evidenceTokens([ev(['$284,120.45', '6.12%', 'Jan 1, 2027', 'LN-100231', '$2,140.80', '35'])]);

describe('verifier', () => {
  it('passes figures that appear in evidence', () => {
    expect(verifySentence('Your balance is $284,120.45 at 6.12%.', tokens).ok).toBe(true);
    expect(verifySentence('Your next payment of $2,140.80 is due on January 1, 2027.', tokens).ok).toBe(true);
    expect(verifySentence('Loan LN-100231 is 35 days past due.', tokens).ok).toBe(true);
  });
  it('blocks an amount that is not in evidence', () => {
    const v = verifySentence('Your balance is $284,120.46.', tokens);
    expect(v.ok).toBe(false);
    expect(v.unmatched).toContain('$284120.46');
  });
  it('blocks a wrong date, a wrong rate and a wrong loan number', () => {
    expect(verifySentence('It is due on Jan 2, 2027.', tokens).ok).toBe(false);
    expect(verifySentence('Your rate is 6.5%.', tokens).ok).toBe(false);
    expect(verifySentence('Loan LN-100999 is current.', tokens).ok).toBe(false);
  });
  it('allows small plain counts and times, blocks large invented numbers', () => {
    expect(verifySentence('You have 2 loans and the code lasts 5 minutes.', tokens).ok).toBe(true);
    expect(verifySentence('It will take 4000 days.', tokens).ok).toBe(false);
  });
  it('accepts figures the customer stated themselves', () => {
    const said = extract('pay $500 extra');
    expect(verifySentence('I cannot move $500.00 right now.', tokens).ok).toBe(false);
    expect(verifySentence('I cannot move $500.00 right now.', tokens, said).ok).toBe(true);
  });
  it('matches $500 with $500.00', () => {
    const t = evidenceTokens([ev(['$500.00'])]);
    expect(verifySentence('You asked for $500.', t).ok).toBe(true);
  });
  it('splits sentences without breaking decimals or amounts', () => {
    const s = new SentenceSplitter();
    const out = [...s.push('Your rate is 6.12% today. Your balance is $1,000.50. Done'), s.flush()].filter(Boolean);
    expect(out).toEqual(['Your rate is 6.12% today.', 'Your balance is $1,000.50.', 'Done']);
  });
});
