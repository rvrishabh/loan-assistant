# AI loan servicing assistant (text and voice PoC)

A customer signs in, asks about their loan in text or voice, and can make an extra principal payment, move a due date or ask for hardship help. Every figure comes from a system or from code. Every change needs a one-time code and a Confirm click.

Design documents are in [docs](docs). How it is built: [ARCHITECTURE.md](ARCHITECTURE.md).

## Run it

Needs Node 22 or newer and pnpm.

```bash
pnpm install
pnpm dev
```

Open http://localhost:5173 and click a demo account. No keys, accounts or Docker needed. The API starts an embedded Postgres, applies the migrations, loads seed data and starts six mock systems.

| Demo account | Password | Good for |
| --- | --- | --- |
| maya.rao@example.com | `LoanDemo!2026` | Two loans (home, auto). Extra payment, due date, "which loan?" |
| dev.malhotra@example.com | same | 35 days past due, $75 fee. Hardship request. Payments are refused |
| elena.park@example.com | same | Escrow shortage ("why did my payment go up?"). Open hardship case |
| sam.okafor@example.com | same | One loan. Clean path for large payments |

Things to try: "What's my balance?", "What would I owe to pay off my home loan on Jan 31?", "Pay an extra $500 toward the principal on my home loan from checking". The one-time code is shown on the card and in the Outbox page.

## What runs without keys, and what does not

| Part | No keys | With keys |
| --- | --- | --- |
| Model | Scripted `replay` adapter. Handles the demo phrases, not free language | Gemini (primary), Groq (fallback) |
| Speech | Browser speech recognition and synthesis (Chrome, Edge, Safari) | Deepgram nova-3 streaming STT and Aura-2 TTS, with barge-in |
| Database | Embedded Postgres in `.data/` | Supabase Postgres via `DATABASE_URL` |
| Sign-in | Local demo accounts | Supabase Auth |

Set keys in `.env` (copy [.env.example](.env.example)).

## Commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | API on :8787 and web on :5173 |
| `pnpm test` | 95 tests: calculators, database, mocks, verifier, pipeline, adversarial, golden set, architecture rules |
| `pnpm typecheck` | All packages |
| `pnpm bench` | Latency benchmark over WebSocket. Writes `bench/results/latest.{json,md,csv}`. `BENCH_N=50` for more runs |
| `pnpm migrate` / `pnpm seed` | Database only |

## Deploy

Web on Vercel, API on Render, database and auth on Supabase.

1. Supabase: create a project. Copy the pooled connection string (`DATABASE_URL`), project URL and service role key.
2. Render: new Blueprint from this repo ([render.yaml](render.yaml)). Set `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, model and Deepgram keys, and `CORS_ORIGIN` to the Vercel URL. First start migrates and seeds. The free tier sleeps; the web app pings `/healthz` on load to wake it.
3. Vercel: import the repo, root directory `apps/web` ([vercel.json](apps/web/vercel.json)). Set `VITE_API_URL` to the Render URL, plus `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.
4. Set `MOCK_EXPOSE_OTP=0` for anything but a demo.
5. With Supabase keys set, the first seed creates the four demo users in Supabase Auth and links them to the seeded customers. Same emails and password as above.

## Reuse proof

[apps/api/src/actions/reuse.test.ts](apps/api/src/actions/reuse.test.ts) runs a new workflow through the whole pipeline with one 25-line definition and no pipeline changes. [architecture.test.ts](apps/api/src/architecture.test.ts) fails the build if the pipeline imports a concrete action.

## Known limits

Read these before trusting the demo.

- **Not tested live:** Gemini, Groq, Deepgram, Supabase Auth and Supabase Postgres, Vercel and Render. No keys were available. Adapters are written to the vendors' documented APIs and the offline paths are tested; the live paths are not. Expect small fixes on first contact.
- **Replay model is not a language model.** The golden set (41 utterances) proves tools, calculators, rules and the verifier, not model behaviour. Model quality and model latency need a live key.
- **Voice** was not exercised end to end: no microphone input was driven in tests. The audio worklet, Deepgram socket and playback code compile and run offline, nothing more.
- **Benchmark numbers** from `pnpm bench` describe the orchestrator, mocks and verifier with the replay model on one laptop. They are not model or network latency.
- Mocks are synthetic. Hardship requests are requests, not approvals. No real money moves.
- The one-time code is shown on screen for the demo. A real deployment sends it by SMS.
