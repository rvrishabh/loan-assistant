/** About a dozen policy snippets for explanation questions. Synthetic text, labelled by source. */
export interface PolicySnippet { id: string; title: string; source: string; text: string; keywords: string[] }

export const POLICIES: PolicySnippet[] = [
  { id: 'escrow-annual', title: 'Annual escrow analysis', source: 'Servicing policy 4.1', keywords: ['escrow', 'analysis', 'annual', 'payment', 'increase', 'change', 'tax', 'insurance', 'shortage'],
    text: 'We review each escrow account once a year. If property tax or insurance bills change, the monthly escrow amount is reset so the account can pay them, and your total monthly payment changes with it.' },
  { id: 'escrow-shortage', title: 'Escrow shortage', source: 'Servicing policy 4.2', keywords: ['escrow', 'shortage', 'cushion', 'short', 'deficiency'],
    text: 'A shortage means the account is projected to fall below its cushion, which is two months of escrow deposits. A shortage is spread over 12 months in the new monthly escrow amount unless you pay it in a lump sum.' },
  { id: 'late-fee', title: 'Late fees', source: 'Servicing policy 3.1', keywords: ['late', 'fee', 'grace', 'overdue', 'past', 'due'],
    text: 'A payment is late after a 15 day grace period. One late fee of $75.00 is added to the loan for each late installment.' },
  { id: 'extra-principal', title: 'Extra principal payments', source: 'Servicing policy 2.3', keywords: ['extra', 'principal', 'additional', 'prepay', 'curtailment'],
    text: 'An extra principal payment lowers the balance once the bank transfer is posted. It does not change the monthly payment, but it can shorten the loan and reduce total interest.' },
  { id: 'payoff', title: 'Payoff quotes', source: 'Servicing policy 2.5', keywords: ['payoff', 'pay off', 'quote', 'per diem', 'interest', 'close'],
    text: 'A payoff quote is the principal balance, plus interest accrued daily since the last paid installment, plus any unpaid fees. The amount changes each day by the per diem interest.' },
  { id: 'hardship', title: 'Hardship assistance', source: 'Servicing policy 5.1', keywords: ['hardship', 'struggling', 'job', 'lost', 'miss', 'assistance', 'forbearance', 'help'],
    text: 'If you cannot make your payments, you can ask for a hardship plan. A specialist reviews each request. Submitting a request does not guarantee approval, and your payment stays due until a plan is approved.' },
  { id: 'due-date', title: 'Changing your due date', source: 'Servicing policy 2.8', keywords: ['due', 'date', 'move', 'change', 'schedule'],
    text: 'You can move your due date to the 1st through the 28th of the month when your loan is current. The new date must be within 45 days of the current one.' },
  { id: 'step-up', title: 'Why we ask for a one-time code', source: 'Security policy 1.2', keywords: ['code', 'verify', 'otp', 'security', 'confirm', 'why'],
    text: 'Money movement and account changes need a one-time code and your own Confirm click. A spoken or typed yes alone never changes your account.' },
  { id: 'ach-timing', title: 'Bank transfer timing', source: 'Payments policy 1.1', keywords: ['ach', 'transfer', 'settle', 'how long', 'timing', 'pending', 'bank'],
    text: 'Payments from your bank account are pending until the transfer settles, which usually takes one to three business days.' },
  { id: 'documents', title: 'Statements and notices', source: 'Servicing policy 6.1', keywords: ['statement', 'document', 'notice', '1098', 'tax form', 'letter'],
    text: 'Monthly statements, the annual escrow analysis and Form 1098 are available in your documents list.' },
  { id: 'advice', title: 'Legal and tax questions', source: 'Compliance 7.1', keywords: ['legal', 'tax', 'lawyer', 'advice', 'deduct', 'bankruptcy', 'foreclosure'],
    text: 'The assistant cannot give legal, tax or financial advice. For those questions, speak with a qualified professional or ask for a specialist handoff.' },
  { id: 'handoff', title: 'Talking to a person', source: 'Servicing policy 8.1', keywords: ['person', 'human', 'agent', 'someone', 'talk', 'call', 'speak', 'representative'],
    text: 'A servicing specialist is available Monday to Friday, 8 a.m. to 6 p.m. Central time, on the number printed on your statement.' },
];

export function searchPolicy(query: string, limit = 2): PolicySnippet[] {
  const q = query.toLowerCase();
  const scored = POLICIES.map((p) => ({
    p,
    score: p.keywords.reduce((s, k) => s + (q.includes(k) ? (k.length > 4 ? 2 : 1) : 0), 0) + (q.includes(p.title.toLowerCase()) ? 3 : 0),
  })).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((x) => x.p);
}
