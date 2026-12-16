export interface ToolCall { id: string; name: string; args: Record<string, unknown>; providerMeta?: unknown }

export type Message =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text?: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string };

export interface ToolSpec { name: string; description: string; parameters: Record<string, unknown> }

export type LlmEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'tool_call'; call: ToolCall }
  | { type: 'usage'; inputTokens?: number; outputTokens?: number }
  | { type: 'done' };

export interface LlmRequest {
  system: string;
  messages: Message[];
  tools: ToolSpec[];
  signal: AbortSignal;
  hints: { lastLoanNumber?: string; today: string };
}

export interface LlmAdapter {
  readonly name: string;
  stream(req: LlmRequest): AsyncIterable<LlmEvent>;
}

export class LlmError extends Error {
  constructor(message: string, public status?: number, public retryable = false) { super(message); }
}
