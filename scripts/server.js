// npm start            practice version on this computer, with sample posts
// npm start -- --online   the same screens, using the real Supabase project
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const online = process.argv.includes('--online'), port = Number(process.env.PORT ?? (online ? 4401 : 4400));
const root = fileURLToPath(new URL('../docs/', import.meta.url)), dir = process.env.DATA ?? fileURLToPath(new URL('../.data/top-two/', import.meta.url));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.webm': 'video/webm' };
let L;
if (!online) {
  const { local } = await import('./local.js'); L = await local(dir);
  if (L.fresh) await (await import('./samples.js')).samples(L);
  setInterval(() => L.media(null, { do: 'cleanup' }).catch((e) => console.error(e.message)), 5000);
}
const tokens = new Map(); // token -> person; forgotten when the server stops
const session = (id) => { const t = randomBytes(24).toString('hex'); tokens.set(t, id); return { access_token: t, refresh_token: t, expires_in: 86400 }; };
const read = (req, max = 21e6) => new Promise((ok, no) => { const a = []; let n = 0; req.on('data', (c) => { n += c.length; if (n > max) { no(new Error('That file is too big.')); req.destroy(); } a.push(c); }).on('end', () => ok(Buffer.concat(a))).on('error', no); });

function sendFile(req, res, data, type) { // with ranges, which iPhones need for video
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? ''), head = { 'content-type': type, 'cache-control': 'no-store', 'accept-ranges': 'bytes' };
  if (!m || Number(m[1]) >= data.length) return res.writeHead(200, head).end(data);
  const from = Number(m[1]), to = Math.min(m[2] ? Number(m[2]) : data.length - 1, data.length - 1);
  res.writeHead(206, { ...head, 'content-range': `bytes ${from}-${to}/${data.length}` }).end(data.subarray(from, to + 1));
}
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), path = decodeURIComponent(url.pathname), json = (code, o) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(o));
  try {
    if (L) {
      const uid = tokens.get((req.headers.authorization ?? '').replace('Bearer ', '')), file = /^\/(pending|live)\/([\w-]+\.\w+)$/.exec(path);
      if (path === '/config.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end('window.CONFIG = { url: "", key: "local", media: "/live/", practice: true };');
      if (file) {
        if (file[1] === 'pending' && !L.store.linkOk(url.searchParams.get('t'), file[2])) return json(403, { message: 'Not allowed.' });
        if (req.method === 'PUT' && file[1] === 'pending') { await L.files.put('pending', file[2], await read(req)); return json(200, {}); }
        const data = await L.files.get(file[1], file[2]); return data ? sendFile(req, res, data, types[extname(file[2])] ?? 'application/octet-stream') : json(404, {});
      }
      if (req.method === 'POST') {
        const body = JSON.parse((await read(req, 1e5)).toString() || '{}');
        if (path === '/auth/v1/signup') { if (String(body.password).length < 8) throw new Error('Use at least 8 characters.'); return json(200, session(await L.signup(body.email, body.password, body.data?.name))); }
        if (path === '/auth/v1/token') { if (body.refresh_token) return tokens.has(body.refresh_token) ? json(200, session(tokens.get(body.refresh_token))) : json(400, { message: 'Please sign in again.' }); return json(200, session(await L.login(body.email, body.password))); }
        if (path === '/functions/v1/media') return json(200, await L.media(uid, body));
        const fn = /^\/rest\/v1\/rpc\/(\w+)$/.exec(path); if (fn) return json(200, await L.as(uid)(fn[1], body));
      }
    }
    const f = normalize(join(root, path === '/' ? 'index.html' : path)); if (!f.startsWith(normalize(root))) return json(403, {});
    sendFile(req, res, await readFile(f), types[extname(f)] ?? 'application/octet-stream');
  } catch (e) { json(e.code === 'ENOENT' ? 404 : 400, { message: /permission denied/.test(e.message) ? 'Please sign in first.' : e.message }); }
}).listen(port, '127.0.0.1', () => console.log(`Open http://localhost:${port}`));
