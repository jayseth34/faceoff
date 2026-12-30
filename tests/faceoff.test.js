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

test('a whole competition: post, approve, vote every day, losers deleted, one winner', async () => {
  const { L, boss, ids } = await setup(6), entries = [];
  for (const u of ids.slice(0, 5)) entries.push(await post(L, u));
  assert.equal((await L.as(null)('home')).open[0].entries, 0, 'unchecked posts are not counted or shown');
  await assert.rejects(L.as(boss)('end_now', { p_id: 1 }), /waiting posts/);
  for (const e of entries) await L.media(boss, { do: 'approve', entry: e });
  await L.media(null, { do: 'cleanup' });
  for (const e of entries) { assert.ok(await L.files.has('live', await keyOf(L, e))); assert.ok(!await L.files.has('pending', await keyOf(L, e))); }
  await L.as(boss)('end_now', { p_id: 1 });
  let days = 0;
  while ((await L.as(null)('home')).duels.length) {
    const { duels } = await L.as(ids[5])('home');
    assert.equal(duels.length, [2, 1, 1][days], '5 posts: 2 face-offs and a free pass, then 1 and a free pass, then the final');
    if (days === 2) assert.equal(duels[0].final, true);
    for (const d of duels) await L.as(ids[5])('vote', { p_duel: d.id, p_pick: d.b.id });
    await L.as(boss)('end_now', { p_id: 1 }); await L.media(null, { do: 'cleanup' }); days++;
    for (const d of duels) { assert.ok(!await L.files.has('live', d.a.key), 'loser file deleted'); assert.ok(await L.files.has('live', d.b.key), 'winner file kept'); }
  }
  const h = await L.as(null)('home');
  assert.equal(days, 3); assert.equal(h.winners.length, 1); assert.ok(h.winners[0].winner.key);
  assert.equal(h.recent[0].a.key, null, 'deleted posts are not linked');
  await q(L, "update private.competitions set finished_at = now() - interval '8 days'"); await L.media(null, { do: 'cleanup' });
  assert.ok(!await L.files.has('live', h.winners[0].winner.key), 'winner deleted after a week');
  assert.equal((await L.as(null)('home')).winners[0].winner.key, null);
});

test('voting: signed in, once, not your own, only the two shown, only while open', async () => {
  const { L, boss, ids } = await setup(4);
  for (const u of ids.slice(0, 2)) await L.media(boss, { do: 'approve', entry: await post(L, u) });
  await L.as(boss)('end_now', { p_id: 1 });
  const d = (await L.as(ids[2])('home')).duels[0];
  assert.equal(d.votes, null, 'the score is hidden until you vote');
  await assert.rejects(L.as(null)('vote', { p_duel: d.id, p_pick: d.a.id }), /permission denied/);
  await assert.rejects(L.as(ids[0])('vote', { p_duel: d.id, p_pick: d.a.id }), /own face-off/);
  await assert.rejects(L.as(ids[2])('vote', { p_duel: d.id, p_pick: 999 }), /Pick one/);
  await assert.rejects(L.as(ids[2])('vote', { p_duel: d.id, p_pick: null }), /Pick one/);
  assert.deepEqual(await L.as(ids[2])('vote', { p_duel: d.id, p_pick: d.a.id }), [1, 0]);
  await assert.rejects(L.as(ids[2])('vote', { p_duel: d.id, p_pick: d.b.id }), /already voted/);
  await q(L, 'update private.competitions set round_ends_at = now()');
  await assert.rejects(L.as(ids[3])('vote', { p_duel: d.id, p_pick: d.a.id }), /ended/);
});

test('ties go to the first post, and too few posts means one more day', async () => {
  const { L, boss, ids } = await setup(2);
  const first = await post(L, ids[0]); await L.media(boss, { do: 'approve', entry: first });
  await q(L, 'update private.competitions set closes_at = now()'); await L.server('tick');
  assert.equal((await L.as(null)('home')).open.length, 1); assert.ok(new Date((await L.as(null)('home')).open[0].closes) > new Date());
  const second = await post(L, ids[1]);
  await q(L, 'update private.competitions set closes_at = now()'); await L.server('tick');
  assert.equal((await L.as(null)('home')).open.length, 1, 'waits for the owner to check posts');
  await L.media(boss, { do: 'approve', entry: second }); await L.server('tick');
  const [c] = await q(L, "select status, round_ends_at - now() > interval '11 hours' as long from private.competitions"); assert.deepEqual(c, { status: 'voting', long: true });
  await L.as(boss)('end_now', { p_id: 1 });
  assert.equal((await L.as(null)('home')).winners[0].winner.id, first);
});

test('posting: right type, one each, size limits, rejected people may retry', async () => {
  const { L, boss, ids } = await setup(4), start = (u, o) => L.media(u, { do: 'start', competition: 1, title: 'Hello', mime: 'image/jpeg', ...o });
  await assert.rejects(start(null), /permission denied/); await assert.rejects(start(ids[0], { mime: 'video/mp4' }), /needs a photo/); await assert.rejects(start(ids[0], { mime: 'image/svg+xml' }), /needs a photo/); await assert.rejects(start(ids[0], { title: ' ' }), /title/);
  const e = await post(L, ids[0]); await assert.rejects(start(ids[0]), /already posted/);
  await L.as(boss)('review', { p_entry: e, p_ok: false }); await L.media(null, { do: 'cleanup' }); assert.ok(!await L.files.has('pending', await keyOf(L, e)));
  await post(L, ids[0]);
  await q(L, 'update private.settings set max_file = 100'); await assert.rejects(post(L, ids[1]), /too big/);
  const r = await start(ids[2]); await assert.rejects(L.media(ids[2], { do: 'finish', entry: r.id }), /did not arrive/); await assert.rejects(L.media(ids[3], { do: 'finish', entry: r.id }), /not found/);
  await q(L, 'update private.settings set max_bytes = 100'); await assert.rejects(start(ids[3]), /full right now/);
});

test('only the owner can approve, create, cancel, end or see waiting posts', async () => {
  const { L, ids } = await setup(2), e = await post(L, ids[0]), me = L.as(ids[1]);
  for (const [f, a] of [['admin_queue', {}], ['admin_pending_key', { p_entry: e }], ['review', { p_entry: e, p_ok: true }], ['resolve_report', { p_entry: e, p_remove: true }], ['create_competition', { p_title: 'Mine', p_kind: 'photo', p_days: 1 }], ['cancel_competition', { p_id: 1 }], ['end_now', { p_id: 1 }]])
    { await assert.rejects(me(f, a), /Only the owner/, f); await assert.rejects(L.as(null)(f, a), /permission denied/, f); }
  await assert.rejects(L.media(ids[1], { do: 'approve', entry: e }), /Only the owner/);
  for (const f of ['finish_entry', 'get_trash', 'clear_trash', 'tick']) await assert.rejects(me(f, f === 'finish_entry' ? { p_entry: e, p_bytes: 5 } : f === 'clear_trash' ? { p_ids: [1] } : {}), /permission denied/, f);
  await assert.rejects(L.db.transaction(async (t) => { await t.exec('set local role authenticated'); await t.query('select * from private.votes'); }), /permission denied/);
});

test('reports: owner removes a post, its rival goes through', async () => {
  const { L, boss, ids } = await setup(3), e = [];
  for (const u of ids.slice(0, 2)) { e.push(await post(L, u)); await L.media(boss, { do: 'approve', entry: e.at(-1) }); }
  await L.as(boss)('end_now', { p_id: 1 }); await L.as(ids[2])('report', { p_entry: e[0], p_reason: 'Stolen' });
  assert.deepEqual((await L.media(boss, { do: 'queue' })).reports[0].reasons, ['Stolen']);
  await L.as(boss)('resolve_report', { p_entry: e[0], p_remove: true });
  assert.equal((await L.as(ids[2])('home')).duels.length, 0);
  await L.as(boss)('end_now', { p_id: 1 }); assert.equal((await L.as(null)('home')).winners[0].winner.id, e[1]);
});

test('deleting an account removes the person, votes and files', async () => {
  const { L, boss, ids } = await setup(3), e = await post(L, ids[0]); await L.media(boss, { do: 'approve', entry: e }); await L.media(boss, { do: 'approve', entry: await post(L, ids[1]) });
  await L.as(boss)('end_now', { p_id: 1 }); const k = await keyOf(L, e), d = (await L.as(ids[2])('home')).duels[0];
  await L.as(ids[2])('vote', { p_duel: d.id, p_pick: d.a.id }); await L.as(ids[2])('delete_me'); assert.equal((await q(L, 'select * from private.votes')).length, 0);
  await L.as(ids[0])('delete_me'); await L.media(null, { do: 'cleanup' });
  assert.ok(!await L.files.has('live', k)); assert.equal((await q(L, 'select 1 from auth.users where id = $1', [ids[0]])).length, 0);
  await assert.rejects(L.as(ids[0])('begin_entry', { p_competition: 1, p_title: 'Again', p_mime: 'image/jpeg' }), /sign in/);
});

test('names: odd names are replaced and copies get a number', async () => {
  const L = await local(); await L.signup('a@example.test', 'x', '<b>hi</b>'); await L.signup('b@example.test', 'x', 'Riya'); await L.signup('c@example.test', 'x', 'riya');
  const n = (await q(L, 'select name from private.profiles order by created_at')).map((r) => r.name); assert.match(n[0], /^Player /); assert.equal(n[1], 'Riya'); assert.match(n[2], /^riya \w{6}$/);
});

test('points: 1 for voting, 5 more when your pick wins, none for the losing side', async () => {
  const { L, boss, ids } = await setup(5); for (const u of ids.slice(0, 2)) await L.media(boss, { do: 'approve', entry: await post(L, u) });
  await L.as(boss)('end_now', { p_id: 1 }); const d = (await L.as(ids[2])('home')).duels[0], pts = async (u) => (await L.as(u)('home')).me.points;
  await L.as(ids[2])('vote', { p_duel: d.id, p_pick: d.a.id }); await L.as(ids[3])('vote', { p_duel: d.id, p_pick: d.a.id }); await L.as(ids[4])('vote', { p_duel: d.id, p_pick: d.b.id });
  await assert.rejects(L.as(ids[2])('vote', { p_duel: d.id, p_pick: d.a.id })); assert.equal(await pts(ids[2]), 1, 'a refused second vote earns nothing');
  await L.as(boss)('end_now', { p_id: 1 }); await L.server('tick'); await L.server('tick');
  assert.deepEqual([await pts(ids[2]), await pts(ids[3]), await pts(ids[4]), await pts(ids[0])], [6, 6, 1, 0]);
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
