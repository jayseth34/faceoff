import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

// Supabase refuses these when they come from the website, but the local stand-in allows them.
test('no update or delete is missing its "where"', () => {
  const dir = new URL('../supabase/migrations/', import.meta.url), latest = new Map();
  for (const f of readdirSync(dir).sort()) for (const m of readFileSync(new URL(f, dir), 'utf8').matchAll(/create (?:or replace )?function ([\w.]+)\(.*?\$\$(.*?)\$\$/gs)) latest.set(m[1], m[2]);
  assert.ok(latest.size > 15);
  const bad = []; for (const [name, body] of latest) for (const m of body.matchAll(/\b(?:update\s+private\.|delete\s+from\s+private\.)[^;]*/g)) if (!/\bwhere\b/.test(m[0])) bad.push(`${name}: ${m[0]}`);
  assert.deepEqual(bad, []);
});
