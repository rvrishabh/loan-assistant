import type { Principal } from './auth';
import type { Message } from '../llm/types';

export interface TurnHandle {
  id: string;
  abort: AbortController;
  startedAt: number;
}

/** In-memory per WebSocket connection. Pending actions live in the database, not here. */
export class Session {
  history: Message[] = []; // last 12 user and assistant messages
  lastLoanNumber?: string;
  currentTurn?: TurnHandle;
  seenMessageIds = new Set<string>();
  voiceActive = false;
  constructor(public principal: Principal, public ip: string) {}
  get customerId() { return this.principal.customerId; }

  remember(m: Message) {
    this.history.push(m);
    if (this.history.length > 12) this.history = this.history.slice(-12);
  }
}
