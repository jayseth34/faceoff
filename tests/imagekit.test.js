import test from 'node:test';
import assert from 'node:assert/strict';
import { imagekit } from '../supabase/functions/media/imagekit.js';

function fake(reply) {
  const log = [], fetch = async (url, o) => { log.push({ url: String(url), ...o }); const [status, body] = reply(o.method, String(url), o.body); return new Response(status === 204 ? null : JSON.stringify(body), { status }); };
  return { log, kit: imagekit({ key: 'private_test', url: 'https://ik.example/me/', privateUrl: async (n) => `https://private.example/${n}?t=1`, fetch }) };
}
test('ImageKit: sends the private link, keeps our file name, signs in with the key', async () => {
  const { log, kit } = fake(() => [200, { fileId: 'f1', filePath: '/live/a.webm' }]); await kit.publish('a.webm'); const f = log[0].body;
  assert.deepEqual([f.get('file'), f.get('fileName'), f.get('folder'), f.get('useUniqueFileName')], ['https://private.example/a.webm?t=1', 'a.webm', '/live', 'false']); assert.equal(log[0].headers.authorization, `Basic ${Buffer.from('private_test:').toString('base64')}`);
});
test('ImageKit: deleting removes the file and clears copies', async () => {
  const { log, kit } = fake((m) => (m === 'GET' ? [200, [{ fileId: 'f9' }]] : m === 'DELETE' ? [204] : [201, {}])); await kit.remove('a.webm');
  assert.deepEqual(log.map((l) => l.method), ['GET', 'DELETE', 'POST']); assert.ok(decodeURIComponent(log[0].url).endsWith('name = "a.webm"')); assert.ok(log[1].url.endsWith('/f9')); assert.equal(JSON.parse(log[2].body).url, 'https://ik.example/me/live/a.webm*');
});
test('ImageKit: already deleted is fine, real errors are not hidden', async () => {
  const none = fake(() => [200, []]); await none.kit.remove('x.jpg'); assert.equal(none.log.length, 1);
  await assert.rejects(fake(() => [403, { message: 'Your account cannot be authenticated.' }]).kit.publish('a.jpg'), /cannot be authenticated/); await assert.rejects(fake(() => [403, { message: 'no' }]).kit.remove('a.jpg'), /no/);
});
test('ImageKit: a file saved under the wrong name is refused and can be taken back', async () => {
  const { log, kit } = fake((m) => (m === 'POST' ? [200, { fileId: 'f2', filePath: '/live/a_xyz.jpg' }] : [204])); await assert.rejects(kit.publish('a.jpg'), /another name/); await kit.remove('a.jpg'); assert.ok(log.some((l) => l.method === 'DELETE' && l.url.endsWith('/f2')));
});
