import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { loadConfig } from './core/config';
import { buildServices } from './services';
import { EnvelopeFilter, RestController, SERVICES } from './transport/rest';
import { Gateway } from './transport/gateway';

async function main() {
  const cfg = loadConfig();
  const services = await buildServices(cfg);

  @Module({ controllers: [RestController], providers: [{ provide: SERVICES, useValue: services }] })
  class AppModule {}

  const app = await NestFactory.create(AppModule, { logger: ['error', 'warn'] });
  app.enableCors({ origin: cfg.corsOrigins, credentials: false, allowedHeaders: ['authorization', 'content-type', 'x-request-id'], exposedHeaders: ['x-request-id', 'retry-after'] });
  app.use((req: any, res: any, next: () => void) => {
    req.requestId = String(req.headers['x-request-id'] ?? randomUUID());
    res.setHeader('x-request-id', req.requestId);
    next();
  });
  app.useGlobalFilters(new EnvelopeFilter());
  app.getHttpAdapter().getInstance().set('trust proxy', 1);

  await app.listen(cfg.port, '0.0.0.0');
  const gateway = new Gateway(services);
  gateway.attach(app.getHttpServer());

  console.log(`\nAPI ready on http://localhost:${cfg.port}  (ws path /ws)`);
  console.log(`  auth: ${cfg.authMode}   llm: ${services.llm.name}   voice: ${cfg.deepgramKey ? 'deepgram' : 'browser fallback'}   demo clock: ${services.today()}`);
  if (cfg.authMode === 'local') console.log('  demo login: maya.rao@example.com / LoanDemo!2026');

  const stop = async () => { gateway.close(); await app.close(); await services.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e) => { console.error(e); process.exit(1); });
