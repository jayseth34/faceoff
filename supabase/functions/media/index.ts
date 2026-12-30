import { handle } from './core.js';
import { imagekit } from './imagekit.js';

const env = (k: string) => Deno.env.get(k) ?? '';
const URL_ = env('SUPABASE_URL'), ANON = env('SUPABASE_ANON_KEY'), SERVICE = env('SUPABASE_SERVICE_ROLE_KEY');
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, apikey, content-type' };

async function rpc(name: string, args: unknown, key: string, token: string) {
  const r = await fetch(`${URL_}/rest/v1/rpc/${name}`, { method: 'POST', headers: { apikey: key, authorization: token, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  const t = await r.text(), j = t ? JSON.parse(t) : null;
  if (!r.ok) throw new Error(j?.message ?? 'Something went wrong.');
  return j;
}

// Private posts always live in Supabase's storage.
function supabaseStore() {
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${URL_}/storage/v1/${path}`, { method, headers: { apikey: SERVICE, authorization: `Bearer ${SERVICE}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message ?? `storage ${r.status}`);
    return j;
  };
  return {
    putUrl: async (key: string) => `${URL_}/storage/v1${(await call('POST', `object/upload/sign/pending/${key}`, {})).url}`,
    getUrl: async (key: string) => `${URL_}/storage/v1${(await call('POST', `object/sign/pending/${key}`, { expiresIn: 3600 })).signedURL}`,
    size: async (key: string) => { const i = await call('GET', `object/info/pending/${key}`).catch(() => ({})); return Number(i.size ?? i.metadata?.size ?? 0); },
    publish: (key: string) => call('POST', 'object/copy', { bucketId: 'pending', sourceKey: key, destinationBucket: 'live', destinationKey: key }),
    remove: (bucket: string, key: string) => call('DELETE', `object/${bucket}`, { prefixes: [key] }),
  };
}

// The public posts move to ImageKit once its key and address are both saved.
function pickStore() {
  const own = supabaseStore(), key = env('IMAGEKIT_PRIVATE_KEY'), url = env('IMAGEKIT_URL');
  if (!key || !url) return own;
  const kit = imagekit({ key, url, privateUrl: own.getUrl });
  return { ...own, publish: kit.publish, remove: (bucket: string, name: string) => (bucket === 'live' ? kit.remove(name) : own.remove(bucket, name)) };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const token = req.headers.get('authorization') ?? '';
    const out = await handle(await req.json(), {
      asUser: (n: string, a: unknown) => { if (!token) throw new Error('Please sign in first.'); return rpc(n, a, ANON, token); },
      asServer: (n: string, a: unknown) => rpc(n, a, SERVICE, `Bearer ${SERVICE}`),
      store: pickStore(),
    });
    return Response.json(out, { headers: cors });
  } catch (e) { return Response.json({ message: (e as Error).message }, { status: 400, headers: cors }); }
});
