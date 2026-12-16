import type { Evidence } from '@loan/contracts';

const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

const monthNum = (s: string) => MONTH_NAMES.findIndex((m) => m.startsWith(s.slice(0, 3).toLowerCase())) + 1;

export interface Tokens {
  money: Set<string>; // cents as a string
  percents: Set<string>;
  dates: Set<string>; // 'm-d' and 'y-m-d'
  loans: Set<string>;
  last4: Set<string>;
  numbers: Set<string>; // plain numbers, normalised
}

const blank = (): Tokens => ({ money: new Set(), percents: new Set(), dates: new Set(), loans: new Set(), last4: new Set(), numbers: new Set() });
const centsOf = (s: string) => String(Math.round(Number(s.replace(/[,$\s]/g, '')) * 100));
const normNum = (s: string) => String(Number(s.replace(/,/g, '')));

/** Pulls every checkable figure out of a piece of text: amounts, rates, dates, loan numbers, account endings, plain numbers. */
export function extract(text: string): Tokens {
  const t = blank();
  let work = text;
  // Each pattern consumes what it matched, so "$1,000.50" is not read again as the plain number 1000.50.
  const take = (re: RegExp, fn: (groups: string[]) => void) => {
    work = work.replace(re, (...args: any[]) => {
      const groups = args.slice(0, args.findIndex((a) => typeof a === 'number'));
      fn(groups);
      return ' ';
    });
  };
  take(/\bLN-?(\d{4,8})\b/gi, (m) => t.loans.add(m[1]));
  take(/\bending\s+(?:in\s+)?(\d{4})\b/gi, (m) => t.last4.add(m[1]));
  take(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m) => {
    t.dates.add(`${Number(m[2])}-${Number(m[3])}`);
    t.dates.add(`${m[1]}-${Number(m[2])}-${Number(m[3])}`);
  });
  take(new RegExp(`\\b${MONTH_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`, 'gi'), (m) => {
    const mo = monthNum(m[1]);
    t.dates.add(`${mo}-${Number(m[2])}`);
    if (m[3]) t.dates.add(`${m[3]}-${mo}-${Number(m[2])}`);
  });
  take(/\$\s?(\d[\d,]*(?:\.\d{1,2})?)/g, (m) => t.money.add(centsOf(m[1])));
  take(/(\d+(?:\.\d+)?)\s?%/g, (m) => t.percents.add(String(Number(m[1]))));
  take(/\b(\d[\d,]*(?:\.\d+)?)\b/g, (m) => t.numbers.add(normNum(m[1])));
  return t;
}

export function mergeTokens(...all: Tokens[]): Tokens {
  const out = blank();
  for (const x of all) for (const k of Object.keys(out) as (keyof Tokens)[]) for (const v of x[k]) out[k].add(v);
  return out;
}

export function evidenceTokens(evidence: Evidence[]): Tokens {
  return mergeTokens(...evidence.map((e) => extract([...e.facts, e.value].join(' \n '))));
}

export interface Verdict {
  ok: boolean;
  unmatched: string[];
}

// Small counts and times in plain wording are not facts about the account.
const TRAILING_SAFE = /^\s*(?:minutes?|seconds?|hours?|business days?|steps?|a\.m\.|p\.m\.|am|pm)\b/i;

/**
 * A sentence passes only if every amount, percent, date, loan number, account ending and number above 12
 * also appears in this turn's evidence, or in what the customer wrote in this turn. Numbers up to 12 are
 * allowed as plain wording, such as "2 loans".
 */
export function verifySentence(sentence: string, evidence: Tokens, customerSaid?: Tokens): Verdict {
  const s = extract(sentence);
  const ok = (k: keyof Tokens, v: string) => evidence[k].has(v) || (customerSaid?.[k].has(v) ?? false);
  const unmatched: string[] = [];
  for (const v of s.money) if (!ok('money', v)) unmatched.push(`$${(Number(v) / 100).toFixed(2)}`);
  for (const v of s.percents) if (!ok('percents', v)) unmatched.push(`${v}%`);
  for (const v of s.dates) if (!ok('dates', v)) unmatched.push(`date ${v}`);
  for (const v of s.loans) if (!ok('loans', v)) unmatched.push(`LN-${v}`);
  for (const v of s.last4) if (!ok('last4', v)) unmatched.push(`account ${v}`);
  for (const v of s.numbers) {
    if (ok('numbers', v) || Number(v) <= 12) continue;
    const idx = sentence.indexOf(v);
    if (idx >= 0 && TRAILING_SAFE.test(sentence.slice(idx + v.length))) continue;
    unmatched.push(v);
  }
  return { ok: unmatched.length === 0, unmatched };
}

/** Splits streamed text into sentences. A boundary is . ! or ? followed by a space and then a capital, digit or $. */
export class SentenceSplitter {
  private buf = '';
  push(chunk: string): string[] {
    this.buf += chunk;
    const out: string[] = [];
    for (;;) {
      const m = /([.!?])(?:["')\]]*)\s+(?=[A-Z0-9$"'(])|\n+/.exec(this.buf);
      if (!m) break;
      const end = m.index + m[0].length;
      const piece = this.buf.slice(0, end).trim();
      this.buf = this.buf.slice(end);
      if (piece) out.push(piece);
    }
    return out;
  }
  flush(): string | null {
    const rest = this.buf.trim();
    this.buf = '';
    return rest || null;
  }
}

export const UNVERIFIED_REPLACEMENT = "I couldn't confirm that figure from your records, so I won't state it.";
