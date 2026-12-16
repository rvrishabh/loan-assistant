# Latency benchmark

Generated 2026-12-15T10:37:33.969Z

- Node v26.13.0 on darwin 27.2.0, Apple M2 x8
- LLM: replay. Replay LLM: measures orchestrator, tools, mocks and verifier. It is not model latency.
- Loan cache off, so every turn reads the mock systems
- 30 timed turns per scenario after 3 warm-up turns

| Scenario | First sentence p50 / p95 / p99 (ms) | Whole turn p50 / p95 / p99 (ms) | Tools p50 (ms) |
|---|---|---|---|
| balance_and_due_date @ mocks +0ms | 1.5 / 2.5 / 3.7 | 1.5 / 2.5 / 3.7 | 1 |
| payoff_quote @ mocks +0ms | 1.4 / 1.6 / 2.3 | 1.4 / 1.6 / 2.3 | 1 |
| escrow_increase @ mocks +0ms | 2.6 / 3 / 3.2 | 2.6 / 3 / 3.2 | 2 |
| extra_payment_prepare @ mocks +0ms | 5.5 / 6.4 / 7.4 | 5.5 / 6.4 / 7.4 | 5 |
| balance_and_due_date @ mocks +80ms | 88.9 / 90.9 / 91.5 | 88.9 / 90.9 / 91.5 | 87 |
| payoff_quote @ mocks +80ms | 89.1 / 92.1 / 99.5 | 89.1 / 92.1 / 99.5 | 87 |
| escrow_increase @ mocks +80ms | 177.7 / 181.1 / 181.7 | 177.7 / 181.1 / 181.7 | 176 |
| extra_payment_prepare @ mocks +80ms | 442.8 / 447.9 / 449.8 | 442.8 / 447.9 / 449.8 | 441 |

Times are measured by the client from sending the message to the first sentence and to turn.done. Voice is not covered here because it needs audio fixtures and a Deepgram key; the Latency page shows live STT and TTS spans.
