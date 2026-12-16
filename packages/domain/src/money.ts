/** Money is integer cents. Rates are integer basis points. Rounding rule: half up, to the cent. */
export type Cents = number;

export function roundCents(x: number): Cents {
  return Math.round(x + Number.EPSILON * Math.sign(x));
}

export function dollarsToCents(dollars: number): Cents {
  if (!Number.isFinite(dollars)) throw new Error('not a finite amount');
  return Math.round(dollars * 100);
}

/** $284,120.45 — always two decimals. */
export function formatUsd(cents: Cents): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${sign}$${whole.toLocaleString('en-US')}.${frac}`;
}

/** 612 -> 6.12% ; 587.5 is not allowed, rates are integer bps. */
export function formatRate(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`;
}

export function maskLast4(last4: string): string {
  return `ending in ${last4}`;
}
