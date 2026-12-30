// A stand-in for Supabase that runs on this computer, for trying things and for tests.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile, readFile, rm, stat, copyFile } from 'node:fs/promises';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { handle } from '../supabase/functions/media/core.js';

export async function local(dir) {
  if (dir) await mkdir(dir, { recursive: true });
  const db = new PGlite(dir ? join(dir, 'db') : undefined);
  const fresh = !(await db.query("select 1 from pg_namespace where nspname = 'private'")).rows.length;
  if (fresh) {
    await db.exec(`create role anon; create role authenticated; create role service_role; create schema auth;
      create table auth.users (id uuid primary key default gen_random_uuid(), email text unique, encrypted_password text, raw_user_meta_data jsonb default '{}');
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('app.uid', true), '')::uuid $$;
      grant usage on schema auth to anon, authenticated, service_role; grant usage on schema public to anon, authenticated, service_role;`);
    for (const f of ['20261230000001_faceoff', '20261230000003_top_two', '20261230000004_gift_fix']) await db.exec(readFileSync(new URL(`../supabase/migrations/${f}.sql`, import.meta.url), 'utf8'));
  }
  const call = (role, uid, name, args = {}) => db.transaction(async (tx) => {
    if (!/^[a-z_]+$/.test(name) || !Object.keys(args).every((k) => /^[a-z_]+$/.test(k))) throw new Error('Unknown request.');
    await tx.query("select set_config('app.uid', $1, true)", [uid ?? '']);
    await tx.exec(`set local role ${role}`);
    const keys = Object.keys(args);
    return (await tx.query(`select public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`)}) as r`, keys.map((k) => args[k]))).rows[0]?.r ?? null;
  });
  const as = (uid) => (name, args) => call(uid ? 'authenticated' : 'anon', uid, name, args);
  const server = (name, args) => call('service_role', null, name, args);

  // Files go in a folder, or in memory for tests.
  const mem = new Map(), at = (b, k) => join(dir, b, k), okKey = (k) => /^[\w-]+\.\w+$/.test(k);
  if (dir) for (const b of ['pending', 'live']) await mkdir(join(dir, b), { recursive: true });
  const files = {
    put: async (b, k, data) => { if (!okKey(k)) throw new Error('bad name'); dir ? await writeFile(at(b, k), data) : mem.set(`${b}/${k}`, data); },
    get: async (b, k) => (!okKey(k) ? null : dir ? readFile(at(b, k)).catch(() => null) : mem.get(`${b}/${k}`) ?? null),
    has: (b, k) => (dir ? stat(at(b, k)).then(() => true, () => false) : mem.has(`${b}/${k}`)),
  };
  const links = new Map(); // one-off upload and preview links
  const link = (key) => { const t = randomBytes(16).toString('hex'); links.set(t, key); return `/pending/${key}?t=${t}`; };
  const store = {
    putUrl: async (k) => link(k), getUrl: async (k) => link(k), linkOk: (t, k) => links.get(t) === k,
    size: async (k) => (await files.get('pending', k))?.length ?? 0,
    publish: async (k) => (dir ? copyFile(at('pending', k), at('live', k)) : mem.set(`live/${k}`, mem.get(`pending/${k}`))),
    remove: async (b, k) => (dir ? rm(at(b, k), { force: true }) : mem.delete(`${b}/${k}`)),
  };
  const media = (uid, body) => handle(body, { asUser: as(uid), asServer: server, store });

  const hash = (p, salt = randomBytes(16).toString('hex')) => `${salt}:${scryptSync(p, salt, 32).toString('hex')}`;
  async function signup(email, password, name) {
    const first = !(await db.query('select 1 from auth.users where encrypted_password is not null')).rows.length;
    const id = randomUUID();
    await db.query('insert into auth.users (id, email, encrypted_password, raw_user_meta_data) values ($1, $2, $3, $4)', [id, email?.toLowerCase(), password ? hash(password) : null, { name }])
      .catch((e) => { throw /unique|duplicate/.test(e.message) ? new Error('That email already has an account.') : e; });
    if (first && password) await db.query('update private.profiles set is_admin = true where id = $1', [id]); // on this computer only
    return id;
  }
  async function login(email, password) {
    const u = (await db.query('select id, encrypted_password p from auth.users where email = $1', [String(email).toLowerCase()])).rows[0];
    if (!u?.p) throw new Error('Wrong email or password.');
    const [salt, h] = u.p.split(':');
    if (!timingSafeEqual(Buffer.from(h, 'hex'), scryptSync(String(password), salt, 32))) throw new Error('Wrong email or password.');
    return u.id;
  }
  return { db, as, server, media, store, files, signup, login, fresh };
}
