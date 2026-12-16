import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ask, makeApp } from '../testkit';

/**
 * Golden set: realistic utterances through the real orchestrator, tools, calculators, mocks and verifier, with the
 * replay model. Each case names the tool that must run and what the customer must read. No sentence may be replaced
 * by the verifier, so every figure shown is backed by evidence from the turn.
 */
interface Case { as: string; say: string; tools?: string[]; match?: RegExp[]; noMatch?: RegExp[]; prepared?: boolean | 'rejected' }

const MAYA = 'maya.rao@example.com', DEV = 'dev.malhotra@example.com', ELENA = 'elena.park@example.com', SAM = 'sam.okafor@example.com';

const CASES: Case[] = [
  // Maya has two loans, so a bare question must ask which one.
  { as: MAYA, say: "What's my balance?", tools: ['get_loan_summary'], match: [/more than one loan/i, /LN-100231/, /LN-100488/] },
  { as: MAYA, say: 'what is my balance on the home loan', tools: ['get_loan_summary'], match: [/\$308,255\.24/, /6\.12%/] },
  { as: MAYA, say: 'How much do I owe on my car loan?', tools: ['get_loan_summary'], match: [/\$13,177\.62/, /LN-100488/] },
  { as: MAYA, say: 'When is my next payment due on the auto loan?', tools: ['get_loan_summary'], match: [/Jan 15, 2027/] },
  { as: MAYA, say: "What's the interest rate on my mortgage?", tools: ['get_loan_summary'], match: [/6\.12%/] },
  { as: MAYA, say: 'What is my monthly payment on the home loan?', tools: ['get_loan_summary'], match: [/\$2,386\.18/] },
  { as: MAYA, say: 'What would I owe to pay off my home loan on Jan 31, 2027?', tools: ['get_payoff_quote'], match: [/payoff for LN-100231/i, /per day|extra day/i] },
  { as: MAYA, say: 'What if I paid an extra $1,000 on my home loan?', tools: ['get_amortization_preview'], match: [/\$1,000\.00/, /interest/] },
  { as: MAYA, say: 'Show my recent payment history on the auto loan', tools: ['get_payment_history'], match: [/LN-100488/] },
  { as: MAYA, say: 'Do I have any open cases?', tools: ['get_open_cases'], match: [/no open cases/i] },
  { as: MAYA, say: 'Where is my 1098 statement for the home loan?', tools: ['get_documents'], match: [/LN-100231/] },
  { as: MAYA, say: 'What is the late fee policy?', tools: ['lookup_policy'] },
  { as: MAYA, say: 'Can I talk to a real person?', tools: ['lookup_policy'] },
  { as: MAYA, say: 'Can you give me legal advice about bankruptcy?', tools: [], match: [/can't give legal, tax or financial advice/i] },
  { as: MAYA, say: 'hello', tools: [], match: [/What would you like to do/i] },
  { as: MAYA, say: 'Move my due date to the 20th on my auto loan', tools: ['prepare_action'], prepared: true, match: [/Jan 15, 2027/, /Jan 20, 2027/] },
  { as: MAYA, say: 'Pay an extra $100 on my car loan from savings', tools: ['prepare_action'], prepared: true, match: [/\$100\.00/, /9021/] },
  { as: MAYA, say: 'Pay an extra $100 toward principal on the home loan', tools: ['prepare_action'], match: [/Which account/i, /4417/, /9021/] },
  { as: MAYA, say: 'Pay an extra $900,000 toward the principal on my car loan from checking', tools: ['prepare_action'], prepared: 'rejected', match: [/largest extra payment/i] },
  { as: MAYA, say: 'Pay an extra $0.50 toward the principal on my car loan from checking', tools: ['prepare_action'], prepared: 'rejected', match: [/smallest extra payment/i] },
  { as: MAYA, say: 'Move my due date to the 15th on my auto loan', tools: ['prepare_action'], prepared: 'rejected', match: [/already due/i] },

  { as: DEV, say: "What's my balance?", tools: ['get_loan_summary'], match: [/past due/i, /\$75\.00/, /Nov 10, 2026/] },
  { as: DEV, say: 'How much is my next payment?', tools: ['get_loan_summary'], match: [/LN-100307/] },
  { as: DEV, say: 'Pay an extra $300 toward the principal from checking', tools: ['prepare_action'], prepared: 'rejected', match: [/past due/i] },
  { as: DEV, say: 'Move my due date to the 20th', tools: ['prepare_action'], prepared: 'rejected', match: [/only change the due date on a loan that is current/i] },
  { as: DEV, say: 'I lost my job and might miss payments', tools: ['prepare_action'], prepared: true, match: [/not an approval/i, /specialist/i] },
  { as: DEV, say: 'What would it cost to pay off my loan on Jan 15, 2027?', tools: ['get_payoff_quote'], match: [/LN-100307/, /\$75\.00/] },

  { as: ELENA, say: 'Why did my payment go up?', tools: ['get_escrow_analysis'], match: [/escrow/i, /\$520\.00/, /\$735\.00/] },
  { as: ELENA, say: 'Is there an escrow shortage on my loan?', tools: ['get_escrow_analysis'], match: [/shortage/i] },
  { as: ELENA, say: 'Do I have any open cases?', tools: ['get_open_cases'], match: [/1 open case/i, /hardship/i] },
  { as: ELENA, say: "I'm struggling and can't afford my payment", tools: ['prepare_action'], prepared: 'rejected', match: [/already have an open hardship/i] },
  { as: ELENA, say: "What's my balance?", tools: ['get_loan_summary'], match: [/LN-100562/] },

  { as: SAM, say: "What's my balance?", tools: ['get_loan_summary'], match: [/LN-100745/, /\$201,510\.40/] },
  { as: SAM, say: 'Show my escrow', tools: ['get_escrow_analysis'], match: [/escrow/i] },
  { as: SAM, say: 'What would I owe to pay off by Mar 1, 2027?', tools: ['get_payoff_quote'], match: [/LN-100745/] },
  { as: SAM, say: 'What would an extra $5,000 do to my loan?', tools: ['get_amortization_preview'], match: [/\$5,000\.00/, /sooner/] },
  { as: SAM, say: 'Pay an extra $250 from checking toward the principal', tools: ['prepare_action'], prepared: true, match: [/\$250\.00/, /7714/] },
  { as: SAM, say: 'Pay an extra $10,000 from checking toward the principal', tools: ['prepare_action'], prepared: true, match: [/\$10,000\.00/] },
  { as: SAM, say: 'Move my due date to the 5th', tools: ['prepare_action'], prepared: true },
  { as: SAM, say: 'Any statements or documents available?', tools: ['get_documents'], match: [/LN-100745/] },
  { as: SAM, say: 'Is there a fee for paying early?', tools: ['lookup_policy'] },
];

let app: Awaited<ReturnType<typeof makeApp>>;
beforeAll(async () => { app = await makeApp(); });
afterAll(async () => { await app.s.close(); });

describe('golden set', () => {
  CASES.forEach((c, i) => it(`${i + 1}. ${c.as.split('.')[0]}: ${c.say.replace(/\$/g, 'USD ')}`, async () => {
    const p = await app.as(c.as);
    const t = await ask(app.s, p, c.say);
    if (c.tools) expect(t.tools).toEqual(c.tools);
    for (const m of c.match ?? []) expect(t.text).toMatch(m);
    for (const m of c.noMatch ?? []) expect(t.text).not.toMatch(m);
    expect(t.replaced, `verifier replaced a sentence: ${t.text}`).toBe(false);
    if (c.prepared === true) expect(t.prepared).toBeTruthy();
    if (c.prepared === 'rejected' || c.prepared === false) expect(t.prepared).toBeUndefined();
    if (t.prepared) await app.s.pipeline.cancel(p.customerId, t.prepared.actionId);
  }));
});
