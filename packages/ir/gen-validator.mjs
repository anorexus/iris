// Generate an Ajv standalone validator (no eval at runtime: safe for MV3 pages and the Figma UI).
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import standaloneCode from 'ajv/dist/standalone/index.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const schema = JSON.parse(await readFile(`${here}schema/capture.schema.json`, 'utf8'));
const ajv = new Ajv({ code: { source: true, esm: true }, strict: false, allErrors: true });
await mkdir(`${here}generated`, { recursive: true });
await writeFile(`${here}generated/validate.js`, standaloneCode(ajv, ajv.compile(schema)));
await writeFile(
  `${here}generated/validate.d.ts`,
  'declare const validate: ((data: unknown) => boolean) & { errors?: { instancePath: string; message?: string }[] | null };\nexport default validate;\n',
);
