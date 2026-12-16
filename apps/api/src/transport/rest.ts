import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, Req, Catch, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { DEMO_ACCOUNTS } from '@loan/contracts';
import { z } from 'zod';
import { AppError } from '../core/errors';
import type { Principal } from '../core/auth';
import type { Services } from '../services';
import { SYSTEMS } from '@loan/mocks';

export const SERVICES = Symbol('SERVICES');

/** One error envelope for every failure: { error: { code, message, retryable, requestId } }. */
@Catch()
export class EnvelopeFilter implements ExceptionFilter {
  catch(e: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse();
    const req = host.switchToHttp().getRequest();
    const requestId = String(req.headers?.['x-request-id'] ?? req.requestId ?? '');
    let err: AppError;
    if (e instanceof AppError) err = e;
    else if (e && typeof e === 'object' && 'getStatus' in e && typeof (e as any).getStatus === 'function') {
      const st = (e as any).getStatus() as number;
      err = new AppError(st === 404 ? 'not_found' : st === 401 ? 'auth_invalid' : st === 429 ? 'rate_limited' : 'validation_failed', st === 404 ? 'Not found.' : 'That request was not valid.', false, st);
    } else {
      console.error('[rest]', e);
      err = new AppError('internal', 'Something went wrong. Nothing was changed.', true, 500);
    }
    if (err.extra.retryAfterMs) res.setHeader('Retry-After', String(Math.ceil(err.extra.retryAfterMs / 1000)));
    res.status(err.status).json({ error: err.toBody(requestId || undefined) });
  }
}

const loginBody = z.object({ email: z.string().email(), password: z.string().min(1) });
const faultBody = z.object({ system: z.enum(['all', ...SYSTEMS]), delayMs: z.number().min(0).max(10000).optional(), faultRate: z.number().min(0).max(1).optional(), writeFaultRate: z.number().min(0).max(1).optional() });

@Controller()
export class RestController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  private async who(authz: string | undefined): Promise<Principal> {
    const m = /^Bearer (.+)$/i.exec(authz ?? '');
    if (!m) throw new AppError('auth_invalid', 'Please sign in again.');
    const p = await this.s.auth.verify(m[1]);
    const wait = this.s.limits.rest.take(p.customerId);
    if (wait > 0) throw new AppError('rate_limited', 'Too many requests. Please slow down.', true, 429, { retryAfterMs: wait });
    return p;
  }

  @Get('healthz')
  async health() {
    await this.s.db.query('select 1');
    return { ok: true, db: this.s.rawDb.kind, llm: this.s.llm.name };
  }

  @Get('config')
  config() {
    const c = this.s.cfg;
    return {
      authMode: c.authMode,
      llm: this.s.llm.name,
      voice: { stt: c.deepgramKey ? 'deepgram' : 'browser', tts: c.deepgramKey ? 'deepgram' : 'browser' },
      demoFaults: c.demoFaults,
      today: this.s.today(),
      ...(c.authMode === 'local' ? { demoAccounts: DEMO_ACCOUNTS } : {}),
    };
  }

  @Post('auth/login')
  @HttpCode(200)
  async login(@Body() body: unknown, @Req() req: any) {
    const wait = this.s.limits.ip.take(`login:${req.ip}`);
    if (wait > 0) throw new AppError('rate_limited', 'Too many sign-in attempts. Please wait a moment.', true, 429, { retryAfterMs: wait });
    const b = loginBody.safeParse(body);
    if (!b.success) throw new AppError('validation_failed', 'Enter an email and password.');
    return this.s.auth.localLogin(b.data.email, b.data.password);
  }

  @Get('me')
  async me(@Headers('authorization') a?: string) {
    const p = await this.who(a);
    return { customerId: p.customerId, fullName: p.fullName, email: p.email };
  }

  @Get('loans')
  async loans(@Headers('authorization') a?: string) {
    const p = await this.who(a);
    return { items: await this.s.scope.list(p.customerId) };
  }

  @Get('loans/:id')
  async loan(@Headers('authorization') a: string | undefined, @Param('id') id: string) {
    const p = await this.who(a);
    return this.s.scope.byId(p.customerId, id);
  }

  @Get('actions/pending')
  async pending(@Headers('authorization') a?: string) {
    const p = await this.who(a);
    return { action: await this.s.pipeline.pending(p.customerId) };
  }

  @Get('audit')
  async audit(@Headers('authorization') a: string | undefined, @Query('limit') limit?: string, @Query('before') before?: string) {
    const p = await this.who(a);
    return this.s.audit.list(p.customerId, Number(limit) || 20, before);
  }

  @Get('traces/:turnId')
  async trace(@Headers('authorization') a: string | undefined, @Param('turnId') turnId: string) {
    const p = await this.who(a);
    const spans = await this.s.telemetry.spansFor(turnId, p.customerId);
    if (!spans) throw new AppError('not_found', 'That record was not found.');
    return { traceId: turnId, spans };
  }

  @Get('metrics/latency')
  async latency(@Headers('authorization') a?: string) {
    await this.who(a);
    return { stats: this.s.telemetry.stats(), breakers: this.s.integ.breakerState(), faults: this.s.mocks.getFaults(), benchmark: this.s.telemetry.latestBenchmark(), llm: this.s.llm.name };
  }

  @Get('outbox')
  async outbox(@Headers('authorization') a?: string) {
    const p = await this.who(a);
    return this.s.integ.get('notifications', '/messages', { customerId: p.customerId });
  }

  /** Demo only: slows or breaks a mock system so the failure handling can be shown on screen. */
  @Post('demo/faults')
  @HttpCode(200)
  async faults(@Headers('authorization') a: string | undefined, @Body() body: unknown) {
    await this.who(a);
    if (!this.s.cfg.demoFaults) throw new AppError('not_found', 'Not found.');
    const b = faultBody.safeParse(body);
    if (!b.success) throw new AppError('validation_failed', 'Bad fault settings.');
    this.s.mocks.setFaults(b.data.system, { ...(b.data.delayMs !== undefined ? { delayMs: b.data.delayMs } : {}), ...(b.data.faultRate !== undefined ? { faultRate: b.data.faultRate } : {}), ...(b.data.writeFaultRate !== undefined ? { writeFaultRate: b.data.writeFaultRate } : {}) });
    if (b.data.faultRate === 0 || b.data.delayMs === 0 || b.data.writeFaultRate === 0) this.s.integ.resetBreakers();
    return { faults: this.s.mocks.getFaults() };
  }
}
