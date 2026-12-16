import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const here = (p: string) => join(import.meta.dirname, p);
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') && !p.endsWith('.test.ts') ? [p] : []; });
const imports = (file: string) => [...readFileSync(file, 'utf8').matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);

describe('architecture rules', () => {
  it('the pipeline never imports a concrete action', () => {
    for (const f of files(here('actions/pipeline'))) {
      for (const i of imports(f)) expect(i, `${f} imports ${i}`).not.toMatch(/definitions|registry/);
    }
  });

  it('only the registry imports concrete action definitions (shared helpers in common.ts are allowed)', () => {
    for (const f of files(here('.'))) {
      if (f.endsWith('actions/registry.ts') || f.includes('/actions/definitions/')) continue;
      for (const i of imports(f)) expect(i, `${f} imports ${i}`).not.toMatch(/actions\/definitions\/(?!common)/);
    }
  });

  it('the orchestrator reaches systems only through tools, never a mock or the database', () => {
    for (const f of files(here('orchestrator'))) {
      for (const i of imports(f)) expect(i, `${f} imports ${i}`).not.toMatch(/@loan\/db|@loan\/mocks|apps\/mocks/);
    }
  });

  it('the transport layer holds no business logic: it imports no action or query internals', () => {
    for (const f of files(here('transport'))) {
      for (const i of imports(f)) expect(i, `${f} imports ${i}`).not.toMatch(/actions\/definitions|query\/(policy|engine)/);
    }
  });
});
