import { nextOccurrence, type IsoDate } from '@loan/domain';
import type { LlmAdapter, LlmEvent, LlmRequest, ToolCall } from './types';

/**
 * Deterministic stand-in for a model. It routes by keyword to the same tools a real model would call and
 * writes answers from the tool results word for word. Used offline, in tests and for stable benchmark runs
 * (LLM_PROVIDER=replay). It is not a language model and says so in the UI badge.
 */
export class ReplayAdapter implements LlmAdapter {
  readonly name = 'replay';
  constructor(private readonly latencyMs = 0) {}

  async *stream(req: LlmRequest): AsyncGenerator<LlmEvent> {
    const lastUser = [...req.messages].map((m, i) => ({ m, i })).reverse().find((x) => x.m.role === 'user');
    const after = req.messages.slice((lastUser?.i ?? -1) + 1);
    const results = after.filter((m) => m.role === 'tool') as { name: string; content: string; role: 'tool' }[];
    if (this.latencyMs) await new Promise((r) => setTimeout(r, this.latencyMs));

    if (results.length === 0) {
      let text = lastUser && lastUser.m.role === 'user' ? lastUser.m.text : '';
      // A short answer to "which account?" or "which loan?" continues the earlier request.
      const before = req.messages.slice(0, lastUser?.i ?? 0);
      const prevAssistant = [...before].reverse().find((m) => m.role === 'assistant') as { text?: string } | undefined;
      if (prevAssistant?.text && /^(Which account|You have more than one loan|Which one do you mean)/.test(prevAssistant.text)) {
        const prevUser = [...before].reverse().find((m) => m.role === 'user') as { text: string } | undefined;
        if (prevUser) text = `${prevUser.text} ${text}`;
      }
      const plan = route(text, req.hints);
      if ('say' in plan) {
        for (const chunk of plan.say.match(/.{1,24}/gs) ?? []) yield { type: 'text_delta', text: chunk };
      } else {
        let n = 0;
        for (const c of plan.calls) {
          n += 1;
          const call: ToolCall = { id: `replay_${Date.now()}_${n}`, name: c.name, args: c.args };
          yield { type: 'tool_call', call };
        }
      }
      yield { type: 'done' };
      return;
    }
    const text = compose(results);
    for (const chunk of text.match(/.{1,24}/gs) ?? []) yield { type: 'text_delta', text: chunk };
    yield { type: 'done' };
  }
}

type Plan = { say: string } | { calls: { name: string; args: Record<string, unknown> }[] };

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

function parseDate(t: string, today: IsoDate): IsoDate | null {
  const iso = /\b(\d{4}-\d{2}-\d{2})\b/.exec(t);
  if (iso) return iso[1];
  const m1 = /\b(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?/i.exec(t);
  if (m1) {
    const month = MONTHS[m1[1].toLowerCase()];
    const day = Number(m1[2]);
    if (m1[3]) return `${m1[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    return nextOccurrence(month, day, today);
  }
  const m2 = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*/i.exec(t);
  if (m2) return nextOccurrence(MONTHS[m2[2].toLowerCase()], Number(m2[1]), today);
  return null;
}

function amount(t: string): number | null {
  const m = /\$\s?(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s*(?:dollars|bucks|usd)/i.exec(t);
  const raw = m?.[1] ?? m?.[2];
  return raw ? Number(raw.replace(/,/g, '')) : null;
}

function loanRef(t: string, hints: { lastLoanNumber?: string }): { loanNumber?: string; loanType?: 'mortgage' | 'auto' } {
  const n = /\bLN-?\s?(\d{4,7})\b/i.exec(t);
  if (n) return { loanNumber: `LN-${n[1]}` };
  if (/\b(home|house|mortgage)\b/i.test(t)) return { loanType: 'mortgage' };
  if (/\b(auto|car|vehicle|truck)\b/i.test(t)) return { loanType: 'auto' };
  if (/\b(that|this|same|the)\s+loan\b|\bsame one\b|\bsame amount\b/i.test(t) && hints.lastLoanNumber) return { loanNumber: hints.lastLoanNumber };
  return {};
}

export function route(raw: string, hints: { lastLoanNumber?: string; today: string }): Plan {
  const t = raw.toLowerCase();
  const loan = loanRef(raw, hints);
  const call = (name: string, args: Record<string, unknown> = {}) => ({ calls: [{ name, args }] });

  if (/\b(legal advice|lawyer|sue\b|bankruptcy|tax advice|tax deduct|deduct|invest)/.test(t)) {
    return { say: "I can't give legal, tax or financial advice. I can hand you to a servicing specialist if you'd like." };
  }
  if (/\b(talk|speak) to (someone|a person|a human|an agent|a representative)|human|representative|real person/.test(t)) return call('lookup_policy', { topic: 'talk to a person' });
  if (/lost my job|laid off|hardship|struggl|can'?t (afford|pay|make)|miss(ing)? (my |next |a )?(month|payment)|might miss|reduced hours|medical bills/.test(t)) {
    return call('prepare_action', { action: 'request_hardship_plan', ...loan, reason: /job|laid off|hours/.test(t) ? 'job_loss' : /medical/.test(t) ? 'medical' : 'other', months: 3, planType: 'forbearance' });
  }
  if (/\b(move|change|switch|shift)\b.*\bdue date\b|\bdue date\b.*\b(to|on)\b|move (it|my due date) to the/.test(t)) {
    const day = /\b(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b/.exec(t) ?? /\bto (?:the )?(\d{1,2})\b/.exec(t);
    if (day) return call('prepare_action', { action: 'change_due_date', ...loan, newDueDay: Number(day[1]) });
    return { say: 'Which day of the month would you like your payment due? Pick a day from the 1st to the 28th.' };
  }
  const amt = amount(raw);
  const asks = /what if|how much (faster|sooner|interest|would)|what would happen|effect of|would .*(save|shorten)|if i (pay|paid|add)|extra .*\bdo\b/.test(t);
  if (asks && amt) return call('get_amortization_preview', { ...loan, extraAmountUsd: amt });
  if (/\b(pay|make|send|put|apply|add)\b/.test(t) && /\b(extra|additional|toward|towards|principal|curtail)\b/.test(t) && amt) {
    const last4 = /\b(\d{4})\b(?!,)/.exec(raw.replace(/\$\s?[\d,.]+/g, ''));
    const method = /saving/.test(t) ? 'savings' : /checking/.test(t) ? 'checking' : last4?.[1];
    return call('prepare_action', { action: 'make_principal_payment', ...loan, amountUsd: amt, ...(method ? { paymentMethod: method } : {}) });
  }
  if (/\bpay\s*off\b|payoff|pay it off|close out/.test(t)) {
    const d = parseDate(raw, hints.today);
    if (!d) return { say: 'Which date would you like the payoff quote for?' };
    return call('get_payoff_quote', { ...loan, payoffDate: d });
  }
  if (/escrow|why .*(payment|bill).*(up|increase|higher|change|went|rise|more)|(payment|bill).*(went up|increased|higher|changed)|shortage/.test(t)) {
    return { calls: [{ name: 'get_escrow_analysis', args: { ...loan } }] };
  }
  if (/statement|document|1098|notice|letter/.test(t)) return call('get_documents', { ...loan });
  if (/\b(cases?|request status|status of my (request|hardship))\b/.test(t)) return call('get_open_cases');
  if (/history|recent payment|last payment|transactions|where did my payment|payments (i|i've|i have) made/.test(t)) return call('get_payment_history', { ...loan });
  if (/policy|why (do|am) i|late fee|fee\b|how does|what is an?/.test(t)) return call('lookup_policy', { topic: raw });
  if (/owe|balance|due|next payment|how much|rate|payment|loan|account/.test(t)) return call('get_loan_summary', { ...loan });
  return { say: 'I can check your balance and due date, quote a payoff, explain your escrow, prepare an extra principal payment, move your due date, or start a hardship request. What would you like to do?' };
}

const j = (s: string) => { try { return JSON.parse(s) as any; } catch { return {}; } };
const type = (l: any) => (l.loanType === 'auto' ? 'auto loan' : 'home loan');

export function compose(results: { name: string; content: string }[]): string {
  const out: string[] = [];
  for (const r of results) {
    const d = j(r.content);
    if (d.needsLoan) { out.push(`You have more than one loan. Which one do you mean: ${d.needsLoan.map((l: any) => `${l.loanNumber} (${l.label})`).join(' or ')}?`); continue; }
    if (d.needsPaymentMethod) { out.push(`Which account should I use: ${d.needsPaymentMethod.map((m: any) => `your ${m.nickname.toLowerCase()} ${m.ending}`).join(' or ')}?`); continue; }
    if (d.error) { out.push(String(d.error)); continue; }
    if (d.unavailable) { out.push(`I couldn't check that right now (${d.unavailable}). Nothing was changed, and no figure was guessed. Please try again in a moment.`); continue; }
    switch (r.name) {
      case 'get_loan_summary': {
        out.push(`Your ${type(d)} ${d.loanNumber} has a principal balance of ${d.principalBalance} at ${d.interestRate}.`);
        out.push(`Your next payment of ${d.totalMonthlyPayment} is due on ${d.nextDueDate}.`);
        if (d.status === 'late') out.push(`The payment due ${d.paymentOverdueSince} is ${d.daysPastDue} days past due${d.outstandingFees ? `, and there is a late fee of ${d.outstandingFees}` : ''}.`);
        break;
      }
      case 'get_payoff_quote':
        out.push(`The payoff for ${d.loanNumber} on ${d.payoffDate} would be ${d.totalPayoff}.`);
        out.push(`That is ${d.principal} of principal plus ${d.accruedInterest} of interest for ${d.interestAccruedForDays} days${d.fees !== '$0.00' ? ` and ${d.fees} in fees` : ''}.`);
        out.push(`Interest adds ${d.perDiemInterest} for each extra day.`);
        break;
      case 'get_amortization_preview':
        out.push(`An extra ${d.extraPayment} on ${d.loanNumber} would save about ${d.interestSaved} in interest.`);
        out.push(`Your payoff date would move from ${d.payoffDateBefore} to ${d.payoffDateAfter}, which is ${d.monthsSaved} months sooner.`);
        break;
      case 'get_escrow_analysis': {
        if (d.escrow) { out.push(String(d.escrow)); break; }
        if (d.previousMonthlyEscrow && d.monthlyEscrowChange !== 'no change') {
          out.push(`Your monthly escrow went ${d.monthlyEscrowChange}, from ${d.previousMonthlyEscrow} to ${d.monthlyEscrow}, so your total payment is now ${d.totalMonthlyPayment}.`);
        } else out.push(`Your monthly escrow is ${d.monthlyEscrow}, and your total monthly payment is ${d.totalMonthlyPayment}.`);
        for (const c of d.billIncreases ?? []) out.push(`Your next ${c.item} bill is ${c.upcoming}, up ${c.increase} from ${c.previous}.`);
        out.push(d.projectedShortage === 'none' ? `Your escrow balance is ${d.escrowBalance} and no shortage is projected.` : `Your escrow balance is ${d.escrowBalance}, and a shortage of ${d.projectedShortage} is projected.`);
        break;
      }
      case 'get_payment_history': {
        const rows = (d.recentTransactions ?? []).slice(0, 3);
        if (!rows.length) { out.push('I found no recent transactions on that loan.'); break; }
        out.push(`Your most recent activity on ${d.loanNumber}: ${rows.map((x: any) => `${x.amount} on ${x.date}`).join(', ')}.`);
        const p = d.pendingTransfers?.[0];
        if (p) out.push(`A bank transfer of ${p.amount} requested ${p.requested} is still pending.`);
        break;
      }
      case 'get_open_cases':
        out.push(d.count ? `You have ${d.count} open ${d.count === 1 ? 'case' : 'cases'}. The ${d.openCases[0].type} case, opened ${d.openCases[0].opened}, is ${d.openCases[0].status}.` : 'You have no open cases.');
        break;
      case 'get_documents':
        out.push(`I found these for ${d.loanNumber}: ${(d.documents ?? []).slice(0, 3).map((x: any) => x.title).join('; ')}.`);
        break;
      case 'lookup_policy':
        out.push(d.found ? String(d.policies[0].text) : "I couldn't find a policy on that. I can hand you to a specialist.");
        break;
      case 'prepare_action':
        if (d.status === 'rejected') out.push(String(d.reason));
        else {
          out.push(`I've prepared this for you to review: ${d.readBack}`);
          out.push(d.needsStepUp ? 'Enter the one-time code from your outbox, then press Confirm on the card. Nothing happens until you do.' : 'Press Confirm on the card to go ahead. Nothing happens until you do.');
        }
        break;
      default:
        out.push('Done.');
    }
  }
  return out.join(' ');
}
