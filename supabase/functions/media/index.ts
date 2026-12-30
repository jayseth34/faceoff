import { AwsClient } from 'npm:aws4fetch@1.0.20';
import { handle } from './core.js';

const env = (k: string) => Deno.env.get(k) ?? '';
const URL_ = env('SUPABASE_URL'), ANON = env('SUPABASE_ANON_KEY'), SERVICE = env('SUPABASE_SERVICE_ROLE_KEY');
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, apikey, content-type' };

async function rpc(name: string, args: unknown, key: string, token: string) {
  const r = await fetch(`${URL_}/rest/v1/rpc/${name}`, { method: 'POST', headers: { apikey: key, authorization: token, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  const t = await r.text(), j = t ? JSON.parse(t) : null;
  if (!r.ok) throw new Error(j?.message ?? 'Something went wrong.');
  return j;
}

// Supabase's own storage: used until Cloudflare R2 is connected.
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

// Cloudflare R2: used once the keys and R2_PUBLIC (the public address) are all saved.
// Needs two buckets, faceoff-pending (private) and faceoff-live (public).
function r2Store() {
  const aws = new AwsClient({ accessKeyId: env('R2_KEY_ID'), secretAccessKey: env('R2_SECRET'), service: 's3', region: 'auto' });
  const at = (bucket: string, key: string) => `https://${env('R2_ACCOUNT')}.r2.cloudflarestorage.com/faceoff-${bucket}/${key}`;
  const link = async (method: string, key: string) => (await aws.sign(`${at('pending', key)}?X-Amz-Expires=3600`, { method, aws: { signQuery: true } })).url;
  const go = async (url: string, init: RequestInit) => { const r = await aws.fetch(url, init); if (!r.ok && !(init.method === 'DELETE' && r.status === 404)) throw new Error(`storage ${r.status}`); return r; };
  return {
    putUrl: (key: string) => link('PUT', key), getUrl: (key: string) => link('GET', key),
    size: async (key: string) => { const r = await aws.fetch(at('pending', key), { method: 'HEAD' }); return r.ok ? Number(r.headers.get('content-length')) : 0; },
    publish: (key: string) => go(at('live', key), { method: 'PUT', headers: { 'x-amz-copy-source': `/faceoff-pending/${key}` } }),
    remove: (bucket: string, key: string) => go(at(bucket, key), { method: 'DELETE' }),
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const token = req.headers.get('authorization') ?? '';
    const out = await handle(await req.json(), {
      asUser: (n: string, a: unknown) => { if (!token) throw new Error('Please sign in first.'); return rpc(n, a, ANON, token); },
      asServer: (n: string, a: unknown) => rpc(n, a, SERVICE, `Bearer ${SERVICE}`),
      store: env('R2_PUBLIC') && env('R2_KEY_ID') ? r2Store() : supabaseStore(),
    });
    return Response.json(out, { headers: cors });
  } catch (e) { return Response.json({ message: (e as Error).message }, { status: 400, headers: cors }); }
});
