import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { geminiSchema } from './gemini';

describe('geminiSchema', () => {
  it('removes keys Gemini rejects and keeps the constraint it can express', () => {
    const raw = z.toJSONSchema(z.object({ amountCents: z.number().int().positive(), note: z.string().optional(), kind: z.literal('x') }));
    const out = geminiSchema(raw);
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/exclusiveMinimum|additionalProperties|\$schema|"const"/);
    expect(out.properties.amountCents.minimum).toBe(0);
    expect(out.properties.kind.enum).toEqual(['x']);
    expect(out.required).toContain('amountCents');
  });
});
