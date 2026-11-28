// Every entry, loaded with import.
import { createRequire } from 'node:module';

const entries = Object.keys(createRequire(import.meta.url)('./entries.json'));
const found = {};
for (const entry of entries) found[entry] = Object.keys(await import(entry)).sort();
console.log(JSON.stringify(found));
