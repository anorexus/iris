import Ajv from 'ajv';
import schema from '../schema/capture.schema.json';
import type { Capture } from './types';

let compiled: ReturnType<Ajv['compile']> | null = null;

/** Validate a parsed capture against the generated JSON schema. */
export function validateCapture(data: unknown): { ok: true; capture: Capture } | { ok: false; errors: string[] } {
  if (!compiled) {
    const ajv = new Ajv({ allErrors: true, strict: false });
    compiled = ajv.compile(schema);
  }
  if (compiled(data)) return { ok: true, capture: data as Capture };
  const errors = (compiled.errors || []).slice(0, 50).map((e) => `${e.instancePath || '/'} ${e.message}`);
  return { ok: false, errors };
}
