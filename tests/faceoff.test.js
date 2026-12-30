import test from 'node:test';
import assert from 'node:assert/strict';
import { local } from '../scripts/local.js';

const q = async (L, sql, p) => (await L.db.query(sql, p)).rows;
async function setup(people = 6) {
  const L = await local(), ids = [];
  const boss = await L.signup('boss@example.test', 'pw-for-tests', 'Boss');
  for (let i = 0; i < people; i++) ids.push(await L.signup(`p${i}@example.test`, 'pw-for-tests', `Person ${i}`));
  await L.as(boss)('create_competition', { p_title: 'Best sunset', p_kind: 'photo', p_days: 1 });
  return { L, boss, ids, comp: 1 };
}
async function post(L, u, comp = 1, size = 500, title = 'My post') {
  const r = await L.media(u, { do: 'start', competition: comp, title, mime: 'image/jpeg' });
  await L.files.put('pending', r.put.match(/pending\/([^?]+)/)[1], Buffer.alloc(size));
  await L.media(u, { do: 'finish', entry: r.id });
  return r.id;
}
const keyOf = async (L, id) => (await q(L, 'select key from private.entries where id = $1', [id]))[0].key;

const start = (L, boss, a, b, days = 1) => L.media(boss, { do: 'pick', competition: 1, picks: [a, b], days });

test('a whole competition: many post, owner picks two, the rest are deleted, winner kept a week', async () => {
  const { L, boss, ids } = await setup(6), e = []; for (const u of ids.slice(0, 5)) e.push(await post(L, u));
  const pub = JSON.stringify(await L.as(null)('home')); for (const x of e) assert.ok(!pub.includes(await keyOf(L, x)), 'posts are private');
  await assert.rejects(start(L, boss, e[0], e[0]), /Pick two/); await assert.rejects(start(L, boss, e[0], 999), /Pick two/); await assert.rejects(L.media(boss, { do: 'pick', competition: 1, picks: [e[0]], days: 1 }), /Pick two/); await assert.rejects(start(L, boss, e[0], e[1], 99), /1 to 14/);
  await start(L, boss, e[1], e[3]); await L.media(null, { do: 'cleanup' });
  for (const x of e) { assert.equal(await L.files.has('live', await keyOf(L, x)), [e[1], e[3]].includes(x)); assert.ok(!await L.files.has('pending', await keyOf(L, x)), 'private copies are deleted'); }
  await assert.rejects(start(L, boss, e[1], e[3]), /Pick two|already started/); await assert.rejects(post(L, ids[5]), /closed/);
  assert.equal((await L.as(ids[0])('home')).posts[0].status, 'unpicked');
  const { duels } = await L.as(ids[5])('home'); assert.equal(duels.length, 1); await L.as(ids[5])('vote', { p_duel: duels[0].id, p_pick: e[3] });
  await L.server('tick'); assert.equal((await L.as(null)('home')).winners.length, 0, 'nothing happens before the timer ends');
  await q(L, 'update private.competitions set round_ends_at = now()'); await L.media(null, { do: 'cleanup' });
  const w = (await L.as(null)('home')).winners[0]; assert.equal(w.winner.id, e[3]); assert.deepEqual(w.votes, [1, 0]); assert.equal(w.loser.key, null);
  assert.ok(!await L.files.has('live', await keyOf(L, e[1]))); assert.ok(await L.files.has('live', w.winner.key));
  await q(L, "update private.competitions set finished_at = now() - interval '8 days'"); await L.media(null, { do: 'cleanup' }); assert.ok(!await L.files.has('live', w.winner.key), 'winner deleted after a week');
});

test('votes stay secret from everyone but the owner until the timer ends', async () => {
  const { L, boss, ids } = await setup(6), a = await post(L, ids[0]), b = await post(L, ids[1]); await start(L, boss, a, b);
  const d = (await L.as(ids[2])('home')).duels[0], said = []; for (const u of [ids[2], ids[3], ids[4]]) said.push(await L.as(u)('vote', { p_duel: d.id, p_pick: a }));
  assert.deepEqual(said, ['', '', ''].map(() => said[0])); assert.ok(!said[0], 'voting tells you nothing');
  for (const u of [null, ids[0], ids[2], ids[5]]) { const h = await L.as(u)('home'); assert.ok(!('votes' in h.duels[0]), 'no numbers'); assert.deepEqual(Object.keys(h.duels[0]).sort(), ['a', 'b', 'competition', 'ends', 'id', 'kind', 'own', 'pick']); }
  await assert.rejects(L.as(ids[2])('admin_queue'), /Only the owner/); assert.deepEqual((await L.media(boss, { do: 'queue' })).competitions[0].duel.votes, [3, 0]);
  await L.as(boss)('end_now', { p_id: 1 }); assert.deepEqual((await L.as(null)('home')).winners[0].votes, [3, 0], 'then everyone sees them');
});

test('voting: signed in, once, not your own, only the two shown, only while open', async () => {
  const { L, boss, ids } = await setup(4), a = await post(L, ids[0]), b = await post(L, ids[1]); await start(L, boss, a, b); const d = (await L.as(ids[2])('home')).duels[0], v = (u, p) => L.as(u)('vote', { p_duel: d.id, p_pick: p });
  await assert.rejects(v(null, a), /permission denied/); await assert.rejects(v(ids[0], a), /own face-off/); await assert.rejects(v(ids[2], 999), /Pick one/); await assert.rejects(v(ids[2], null), /Pick one/);
  await v(ids[2], a); await assert.rejects(v(ids[2], b), /already voted/); await q(L, 'update private.competitions set round_ends_at = now()'); await assert.rejects(v(ids[3], a), /ended/);
});

test('timing: too few posts waits a day, enough posts waits for the owner, ties go to the first post', async () => {
  const { L, boss, ids } = await setup(3), first = await post(L, ids[0]), close = () => q(L, 'update private.competitions set closes_at = now()'), open = async () => (await L.as(null)('home')).open[0];
  await close(); await L.server('tick'); assert.equal((await open()).closed, false, 'one more day'); const second = await post(L, ids[1]);
  await close(); await L.server('tick'); assert.equal((await open()).closed, true); await assert.rejects(post(L, ids[2]), /closed/);
  await start(L, boss, second, first, 3); assert.ok((await q(L, "select round_ends_at - now() > interval '2 days' as ok from private.competitions"))[0].ok); await L.as(boss)('end_now', { p_id: 1 }); assert.equal((await L.as(null)('home')).winners[0].winner.id, first);
});

test('posting: right type, one each, size limits, rejected people may retry', async () => {
  const { L, boss, ids } = await setup(4), begin = (u, o) => L.media(u, { do: 'start', competition: 1, title: 'Hello', mime: 'image/jpeg', ...o });
  await assert.rejects(begin(null), /permission denied/); await assert.rejects(begin(ids[0], { mime: 'video/mp4' }), /needs a photo/); await assert.rejects(begin(ids[0], { mime: 'image/svg+xml' }), /needs a photo/); await assert.rejects(begin(ids[0], { title: ' ' }), /title/);
  const e = await post(L, ids[0]); await assert.rejects(begin(ids[0]), /already posted/);
  await L.as(boss)('reject', { p_entry: e }); await L.media(null, { do: 'cleanup' }); assert.ok(!await L.files.has('pending', await keyOf(L, e)));
  await post(L, ids[0]);
  await q(L, 'update private.settings set max_file = 100'); await assert.rejects(post(L, ids[1]), /too big/);
  const r = await begin(ids[2]); await assert.rejects(L.media(ids[2], { do: 'finish', entry: r.id }), /did not arrive/); await assert.rejects(L.media(ids[3], { do: 'finish', entry: r.id }), /not found/);
  await q(L, 'update private.settings set max_bytes = 100'); await assert.rejects(begin(ids[3]), /full right now/);
});

test('only the owner can approve, create, cancel, end or see waiting posts', async () => {
  const { L, ids } = await setup(2), e = await post(L, ids[0]), me = L.as(ids[1]);
  for (const [f, a] of [['admin_queue', {}], ['admin_pending_key', { p_entry: e }], ['reject', { p_entry: e }], ['pick_two', { p_competition: 1, p_a: e, p_b: e, p_days: 1 }], ['resolve_report', { p_entry: e, p_remove: true }], ['create_competition', { p_title: 'Mine', p_kind: 'photo', p_days: 1 }], ['cancel_competition', { p_id: 1 }], ['end_now', { p_id: 1 }]])
    { await assert.rejects(me(f, a), /Only the owner/, f); await assert.rejects(L.as(null)(f, a), /permission denied/, f); }
  await assert.rejects(L.media(ids[1], { do: 'pick', competition: 1, picks: [e, e], days: 1 }), /Only the owner/);
  for (const f of ['finish_entry', 'get_trash', 'clear_trash', 'tick']) await assert.rejects(me(f, f === 'finish_entry' ? { p_entry: e, p_bytes: 5 } : f === 'clear_trash' ? { p_ids: [1] } : {}), /permission denied/, f);
  await assert.rejects(L.db.transaction(async (t) => { await t.exec('set local role authenticated'); await t.query('select * from private.votes'); }), /permission denied/);
});

test('reports: owner removes a post, its rival wins', async () => {
  const { L, boss, ids } = await setup(3), a = await post(L, ids[0]), b = await post(L, ids[1]); await start(L, boss, a, b); await L.as(ids[2])('report', { p_entry: a, p_reason: 'Stolen' });
  assert.deepEqual((await L.media(boss, { do: 'queue' })).reports[0].reasons, ['Stolen']); await L.as(boss)('resolve_report', { p_entry: a, p_remove: true }); assert.equal((await L.as(ids[2])('home')).duels.length, 0);
  await L.as(boss)('end_now', { p_id: 1 }); assert.equal((await L.as(null)('home')).winners[0].winner.id, b);
});

test('deleting an account removes the person, votes and files', async () => {
  const { L, boss, ids } = await setup(4), a = await post(L, ids[0]), b = await post(L, ids[1]); await start(L, boss, a, b); const k = await keyOf(L, a), d = (await L.as(ids[2])('home')).duels[0];
  await L.as(ids[2])('vote', { p_duel: d.id, p_pick: a }); await L.as(ids[2])('delete_me'); assert.equal((await q(L, 'select * from private.votes')).length, 0);
  await L.as(ids[0])('delete_me'); await L.media(null, { do: 'cleanup' }); assert.ok(!await L.files.has('live', k)); assert.equal((await q(L, 'select 1 from auth.users where id = $1', [ids[0]])).length, 0);
  await assert.rejects(L.as(ids[0])('begin_entry', { p_competition: 1, p_title: 'Again', p_mime: 'image/jpeg' }), /sign in/);
});

test('names: odd names are replaced and copies get a number', async () => {
  const L = await local(); await L.signup('a@example.test', 'x', '<b>hi</b>'); await L.signup('b@example.test', 'x', 'Riya'); await L.signup('c@example.test', 'x', 'riya');
  const n = (await q(L, 'select name from private.profiles order by created_at')).map((r) => r.name); assert.match(n[0], /^Player /); assert.equal(n[1], 'Riya'); assert.match(n[2], /^riya \w{6}$/);
});

test('points: 1 for voting, 5 more when your pick wins, none for the losing side', async () => {
  const { L, boss, ids } = await setup(5), a = await post(L, ids[0]), b = await post(L, ids[1]); await start(L, boss, a, b); const d = (await L.as(ids[2])('home')).duels[0], pts = async (u) => (await L.as(u)('home')).me.points;
  for (const [u, p] of [[2, a], [3, a], [4, b]]) await L.as(ids[u])('vote', { p_duel: d.id, p_pick: p }); await assert.rejects(L.as(ids[2])('vote', { p_duel: d.id, p_pick: a })); assert.equal(await pts(ids[2]), 1);
  await L.as(boss)('end_now', { p_id: 1 }); await L.server('tick'); await L.server('tick'); assert.deepEqual([await pts(ids[2]), await pts(ids[3]), await pts(ids[4]), await pts(ids[0])], [6, 6, 1, 0]);
});

test('gifts: enough points, one at a time, limited number, refusal returns points', async () => {
  const { L, boss, ids } = await setup(3), [a, b, c] = ids, me = async (u) => (await L.as(u)('home')).me;
  await q(L, 'update private.profiles set points = 120, earned = 120'); assert.equal((await L.as(a)('home')).gift, null); await assert.rejects(L.as(a)('ask_gift'), /no gifts left/);
  await assert.rejects(L.as(a)('set_gift', { p_name: 'Car', p_points: 10, p_left: 9 }), /Only the owner/); await assert.rejects(L.as(a)('answer_gift', { p_id: 1, p_sent: true }), /Only the owner/); await assert.rejects(L.as(null)('ask_gift'), /permission denied/);
  await L.as(boss)('set_gift', { p_name: 'T-shirt', p_points: 50, p_left: 2 }); await L.as(a)('ask_gift'); await assert.rejects(L.as(a)('ask_gift'), /already asked/);
  assert.deepEqual([(await me(a)).points, (await me(a)).asked, (await me(a)).earned], [70, 'T-shirt', 120]);
  await L.as(b)('ask_gift'); await assert.rejects(L.as(c)('ask_gift'), /no gifts left/);
  const g = (await L.media(boss, { do: 'queue' })).gifts; assert.equal(g.length, 2); assert.equal(g[0].email, 'p0@example.test');
  await L.as(boss)('answer_gift', { p_id: g[0].id, p_sent: true }); await L.as(boss)('answer_gift', { p_id: g[1].id, p_sent: false }); await assert.rejects(L.as(boss)('answer_gift', { p_id: g[1].id, p_sent: false }), /Already answered/);
  assert.equal((await me(a)).points, 70); assert.equal((await me(b)).points, 120); await q(L, 'update private.profiles set points = 49'); await assert.rejects(L.as(c)('ask_gift'), /need 50 points/);
});
