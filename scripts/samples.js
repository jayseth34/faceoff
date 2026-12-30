// Made-up posts so the practice version isn't empty. Never used online.
import { randomUUID } from 'node:crypto';
const R = Math.random, pick = (a) => a[Math.floor(R() * a.length)];
const svg = (s) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="800" height="800">${s}</svg>`);
const hill = (y, c) => `<path fill="${c}" d="M0 ${y}Q${60 + R() * 80} ${y - 70 * R()} 200 ${y}T400 ${y - 20}V400H0z"/>`;
const sunset = (i) => { const [a, b, c, d] = [['#2b1b5a', '#e8505b', '#ffb347', '#1b1035'], ['#0b3954', '#ff6663', '#ffd97d', '#06202f'], ['#5f0f40', '#fb8b24', '#ffe169', '#2c0620'], ['#264653', '#e76f51', '#f4d58d', '#14262d'], ['#3d348b', '#f35b04', '#f7b801', '#1d1846'], ['#22223b', '#c9688a', '#f2d5c4', '#12121f']][i];
  return svg(`<linearGradient id="g" x2="0" y2="1"><stop stop-color="${a}"/><stop offset=".6" stop-color="${b}"/><stop offset="1" stop-color="${c}"/></linearGradient><path fill="url(#g)" d="M0 0h400v400H0z"/><circle cx="${100 + R() * 200}" cy="${190 + R() * 60}" r="${34 + R() * 26}" fill="${c}"/>${i % 2 ? `<path d="M0 280h400v120H0z" fill="${a}"/><path d="M120 300h160M90 322h200M140 344h130" stroke="${c}" stroke-width="6" stroke-linecap="round"/>` : hill(300, a) + hill(340, d)}`); };
const pizza = (i) => { const top = Array.from({ length: 16 }, (_, k) => { const t = k * 2.4, r = 24 + k * 7.4, x = 200 + Math.cos(t) * r, y = 200 + Math.sin(t) * r;
  return [`<circle cx="${x}" cy="${y}" r="15" fill="#b5301f"/>`, `<ellipse cx="${x}" cy="${y}" rx="15" ry="7" fill="#3f8f3a" transform="rotate(${k * 40} ${x} ${y})"/>`, `<circle cx="${x}" cy="${y}" r="9" fill="none" stroke="#2b2b35" stroke-width="7"/>`, `<path d="M${x - 11} ${y + 9}l11-20 11 20z" fill="#ffe14d" stroke="#d99a00" stroke-width="3"/>`][(i + (k % 2 ? i : 0) + (k % 3 ? 0 : 1)) % 4]; }).join('');
  return svg(`<path fill="${['#2f5d62', '#7a3b2e', '#3a4a6b', '#d8c3a5'][i]}" d="M0 0h400v400H0z"/><circle cx="200" cy="200" r="172" fill="#d8923b"/><circle cx="200" cy="200" r="150" fill="#ffd36e"/>${top}`); };
export async function samples(L) {
  const names = ['Riya', 'Sam', 'Leo', 'Anu', 'Max', 'Tara', 'Kofi', 'Mei', 'Omar', 'Ines', 'Jo', 'Dev'], people = [];
  for (const n of names) people.push(await L.signup(null, null, n));
  const comp = async (title, kind, days) => (await L.db.query("insert into private.competitions (title, kind, closes_at) values ($1, $2, private.midnight($3)) returning id", [title, kind, days])).rows[0].id;
  const add = async (c, make, titles, who) => { const ids = []; for (const [i, t] of titles.entries()) { const data = make(i), key = `${randomUUID()}.svg`; await L.files.put('pending', key, data);
    ids.push((await L.db.query("insert into private.entries (competition, user_id, title, mime, key, bytes, status) values ($1, $2, $3, 'image/svg+xml', $4, $5, 'pending') returning id", [c, people[(who + i) % people.length], t, key, data.length])).rows[0].id); } return ids; };
  await L.db.query("update private.settings set gift = 'Sample gift: free t-shirt', gift_points = 12, gifts_left = 5"); // low, so it is quick to try
  await add(await comp('Best sunset', 'photo', 1), sunset, ['Over the hills', 'Beach evening', 'Last light', 'Still water', 'Golden hour', 'Quiet sea'], 0); // for you to pick from
  const c = await comp('Best homemade pizza', 'photo', 1), [a, b] = await add(c, pizza, ['Friday special', 'Garden pizza', 'Extra olives', 'Pineapple, sorry'], 6);
  await L.db.query('update private.profiles set is_admin = true where id = $1', [people[0]]); await L.media(people[0], { do: 'pick', competition: c, picks: [a, b], days: 1 }); await L.db.query('update private.profiles set is_admin = false');
  for (const p of people) for (const d of (await L.as(p)('home')).duels) if (!d.own && R() < 0.8) await L.as(p)('vote', { p_duel: d.id, p_pick: pick([d.a.id, d.b.id]) });
  await comp('Funniest pet', 'photo', 2); await comp('15-second talent', 'video', 3);
}
