(() => {
  const C = window.CONFIG, app = document.getElementById('app'), $ = (s) => app.querySelector(s), $$ = (s) => [...app.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  let home = null, session = null, seen = new Set(), toastTimer;
  try { session = JSON.parse(localStorage.getItem('faceoff')); } catch { /* private mode */ }
  const keep = (s) => { session = s && { token: s.access_token, refresh: s.refresh_token, until: Date.now() + (s.expires_in - 60) * 1000 }; try { session ? localStorage.setItem('faceoff', JSON.stringify(session)) : localStorage.removeItem('faceoff'); } catch { /* stay signed in for this visit only */ } };
  // Coming back from the "confirm your email" link.
  const back = new URLSearchParams(location.hash.slice(1));
  if (back.get('access_token')) { keep({ access_token: back.get('access_token'), refresh_token: back.get('refresh_token'), expires_in: Number(back.get('expires_in')) }); history.replaceState(null, '', '#vote'); }

  // ---------- talking to the server ----------
  async function send(path, body, token) {
    let r; try { r = await fetch(C.url + path, { method: 'POST', headers: { apikey: C.key, 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) }); } catch { throw new Error('No connection. Please try again.'); }
    const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { /* not json */ }
    if (!r.ok) throw Object.assign(new Error(j?.message || j?.msg || j?.error_description || 'Something went wrong. Please try again.'), { code: r.status });
    return j;
  }
  let renewing;
  async function token() {
    if (session && Date.now() > session.until) renewing ??= send('/auth/v1/token?grant_type=refresh_token', { refresh_token: session.refresh }).then(keep, (e) => { if (e.code) keep(null); else throw e; }).finally(() => { renewing = null; });
    await renewing; return session?.token;
  }
  const rpc = async (n, a = {}) => send(`/rest/v1/rpc/${n}`, a, await token());
  const media = async (a) => send('/functions/v1/media', a, await token());
  const load = async () => { try { home = await rpc('home'); } catch (e) { if (e.code !== 401) throw e; keep(null); home = await rpc('home'); } if (session && !home.me) { keep(null); } };

  // ---------- little helpers ----------
  function toast(t) { const el = document.getElementById('toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('on'), 3200); }
  function show(html, on = {}) { app.innerHTML = html; for (const b of $$('[data-do]')) b.onclick = () => guard(b, on[b.dataset.do]); const h = $('h1'); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); } scrollTo(0, 0); $$('video').forEach((v) => v.play().catch(() => {})); }
  async function guard(b, f) { if (b.disabled) return; b.disabled = true; try { await f(b); } catch (e) { toast(e.message); } finally { if (b.isConnected && !b.dataset.off) b.disabled = false; } }
  function left(t) { const h = (new Date(t) - Date.now()) / 36e5; return h <= 0 ? 'any minute now' : h < 1 ? `in ${Math.ceil(h * 60)} min` : h < 36 ? `in ${Math.round(h)} hour${Math.round(h) === 1 ? '' : 's'}` : `in ${Math.round(h / 24)} days`; }
  const pic = (e, kind, src = e?.key && C.media + e.key + ((kind === 'video' ? C.video : C.photo) ?? '')) => !src ? '<div class="media none">Deleted after the face-off</div>' : kind === 'video' ? `<video class="media" src="${esc(src)}" muted loop playsinline autoplay></video>` : `<img class="media" src="${esc(src)}" alt="${esc(e.title)}">`;
  const needMe = (why) => { if (home.me) return true; toast(why); location.hash = 'account'; return false; };

  // ---------- points ----------
  const LEVELS = [[0, 'New voter'], [50, 'Regular'], [200, 'Sharp eye'], [500, 'Expert'], [1500, 'Legend']];
  const level = (n) => LEVELS.filter(([p]) => n >= p).at(-1)[1], more = (n) => LEVELS.find(([p]) => p > n);
  function points() {
    const m = home.me, g = home.gift, n = more(m.earned), [v, r] = home.earn;
    return `<div class="points"><b>${m.points}</b><span>points<br>${level(m.earned)}</span></div>
      <p>${v} point for each vote. ${r} more if your pick wins the face-off.</p>
      ${m.asked ? `<p class="note"><b>You asked for: ${esc(m.asked)}.</b> We'll check it and contact you.</p>` : g ? `<div class="gift"><b>Gift: ${esc(g.name)}</b><div class="meter"><i style="width:${Math.min(100, m.points / g.points * 100)}%"></i></div><p>${m.points >= g.points ? 'You have enough points!' : `${g.points - m.points} points to go`}</p>${m.points >= g.points ? `<button class="btn" data-do="gift">Get it for ${g.points} points</button>` : ''}</div>` : ''}
      ${!m.asked && m.last ? `<p class="mute">Your last gift, ${esc(m.last.gift)}: ${m.last.status === 'sent' ? 'sent' : 'not approved, points returned'}.</p>` : ''}
      ${n ? `<p class="mute">${n[0] - m.earned} more points to become ${n[1]}.</p>` : ''}`;
  }

  // ---------- vote ----------
  function vote() {
    const all = home.duels, d = all.find((x) => !x.pick && !x.own && !seen.has(x.id));
    if (d) return face(d);
    show(`<h1>${all.length ? "You've seen every face-off" : 'No face-offs right now'}</h1><p>${all.length ? 'Votes stay secret until the time is up.' : 'Voting opens once the top two are picked.'}</p><a class="btn" href="#enter">Post your own</a>
      ${all.length ? `<h2>Being decided</h2><div class="list">${all.map((x) => `<div class="item"><div><b>${esc(x.a.title)} or ${esc(x.b.title)}</b><p class="mute">${x.own ? 'Your post is in this one. ' : x.pick ? `You voted for ${esc(x.pick === x.a.id ? x.a.title : x.b.title)}. ` : ''}Result ${left(x.ends)}.</p></div></div>`).join('')}</div>` : ''}`);
  }
  function face(d) {
    const side = (k) => `<div class="side ${k}">${pic(d[k], d.kind)}${d.kind === 'video' ? '<button class="flag sound" data-do="sound">Sound on</button>' : ''}<button class="flag" data-do="report" data-id="${d[k].id}">Report</button><button class="pick" data-do="vote" data-k="${k}"><span><b>${esc(d[k].title)}</b><small>by ${esc(d[k].by)}</small></span><span class="do">Vote</span></button></div>`;
    show(`<div><h1>${esc(d.competition)}</h1><p class="mute">Voting ends ${left(d.ends)}.</p></div><div class="ring">${side('a')}${side('b')}<span class="or">or</span></div><div id="after"><button class="link" data-do="skip">Skip this one</button></div>`, {
      vote: async (b) => {
        if (!needMe('Sign in to vote. It takes a minute.')) return;
        const k = b.dataset.k; await rpc('vote', { p_duel: d.id, p_pick: d[k].id }); d.pick = d[k].id; home.me.points += home.earn[0]; home.me.earned += home.earn[0]; who();
        for (const x of $$('.pick')) { const mine = x.dataset.k === k; x.dataset.off = 1; x.disabled = true; x.querySelector('.do').textContent = mine ? 'Your vote' : ''; x.parentElement.classList.toggle('mine', mine); }
        $('#after').innerHTML = `<button class="btn">Next</button><p role="status" style="margin-top:8px"><b>+${home.earn[0]} point.</b> ${home.earn[1]} more if it wins. <span class="mute">Votes stay secret. Result ${left(d.ends)}.</span></p>`; const next = $('#after .btn'); next.onclick = vote; next.focus({ preventScroll: true }); next.scrollIntoView({ block: 'end' }); scrollBy(0, 90);
      },
      skip: () => { seen.add(d.id); vote(); },
      sound: (b) => { const v = b.parentElement.querySelector('video'), on = v.muted; $$('video').forEach((x) => { x.muted = true; }); $$('.sound').forEach((x) => { x.textContent = 'Sound on'; }); v.muted = !on; b.textContent = on ? 'Sound off' : 'Sound on'; },
      report: async (b) => { if (!needMe('Sign in to report a post.')) return; const why = prompt("What's wrong with this post? The owner will look at it."); if (why?.trim()) { await rpc('report', { p_entry: Number(b.dataset.id), p_reason: why }); toast('Thank you. We will check it.'); } },
    });
  }

  // ---------- enter ----------
  const STATE = { uploading: 'Upload not finished', pending: "You're in. The top two get picked soon.", live: 'Picked! People are voting now', winner: 'Won', out: 'Lost the face-off', unpicked: 'Not picked this time', rejected: 'Not accepted. You can post another.', removed: 'Removed' };
  function enter() {
    show(`<h1>Open competitions</h1><p>Post your best. The top two go head to head, and everyone votes.</p>
      <div class="list">${home.open.map((c) => { const again = !c.closed && (!c.mine || ['uploading', 'rejected'].includes(c.mine.status)); return `<div class="item"><div><b>${esc(c.title)}</b><p class="mute">${c.kind === 'video' ? 'Video' : 'Photo'}, ${c.closed ? 'closed. The top two are being picked' : `closes ${left(c.closes)}`}${c.entries ? `, ${c.entries} in` : ''}</p>${c.mine ? `<p>${STATE[c.mine.status]}</p>` : ''}</div>${again ? `<button class="btn small" data-do="post" data-id="${c.id}">Post</button>` : ''}</div>`; }).join('') || '<p class="note">Nothing is open right now. Check back tomorrow.</p>'}</div>
      ${home.posts.length ? `<h2>Your earlier posts</h2><div class="list">${home.posts.map((x) => `<div class="item"><div><b>${esc(x.title)}</b><p class="mute">${esc(x.competition)}</p></div><span>${STATE[x.status]}</span></div>`).join('')}</div>` : ''}`,
    { post: (b) => { if (needMe('Sign in to post.')) form(home.open.find((c) => c.id === Number(b.dataset.id))); } });
  }
  function form(c) {
    let ready = null, turn = 0;
    show(`<h1>${esc(c.title)}</h1><form><label>${c.kind === 'video' ? 'Your video (up to 15 seconds)' : 'Your photo'}<input type="file" name="file" accept="${c.kind}/*" required></label><div id="pre"></div>
      <label>Title<input name="title" maxlength="40" minlength="2" required autocomplete="off"></label>
      <label class="check"><input type="checkbox" required><span>I made this myself, and everyone in it agrees to be shown. Nothing nude, violent or hateful.</span></label>
      <p class="note">Only the owner sees your post at first. If it is one of the top two, everyone can see it and vote. If it isn't picked or it loses, the ${c.kind} is deleted. The winner is deleted 7 days later.</p><p class="err" role="alert"></p><button class="btn">Post it</button><button type="button" class="link" data-do="back">Back</button></form>`, { back: enter });
    const f = $('form'), err = $('.err'), pre = $('#pre'), btn = $('form .btn');
    f.file.onchange = async () => {
      const file = f.file.files[0], me = ++turn; ready = null; err.textContent = ''; pre.innerHTML = ''; if (!file) return;
      btn.disabled = true; pre.innerHTML = '<p class="mute">Getting it ready...</p>';
      try {
        const out = c.kind === 'video' ? await Shrink.video(file, (p) => { if (me === turn) pre.firstElementChild.textContent = `Getting it ready... ${p}%. Keep this page open.`; }) : await Shrink.photo(file);
        if (me !== turn || !f.isConnected) return; ready = out; const u = URL.createObjectURL(out);
        pre.innerHTML = c.kind === 'video' ? `<video class="preview" src="${u}" controls playsinline></video>` : `<img class="preview" src="${u}" alt="Your photo">`;
      } catch (e) { if (me === turn) { pre.innerHTML = ''; err.textContent = e.message; } } finally { if (me === turn) btn.disabled = false; }
    };
    f.onsubmit = async (e) => {
      e.preventDefault(); if (!ready) { err.textContent = `Choose a ${c.kind} first.`; return; } btn.disabled = true; btn.textContent = 'Posting...'; err.textContent = '';
      try {
        const s = await media({ do: 'start', competition: c.id, title: f.elements.title.value, mime: ready.type });
        const r = await fetch(s.put, { method: 'PUT', headers: { 'content-type': ready.type }, body: ready }).catch(() => null); if (!r?.ok) throw new Error('The upload failed. Please try again.');
        await media({ do: 'finish', entry: s.id }); await load(); show(`<h1>Posted!</h1><p>The top two are picked after posting closes ${left(c.closes)}.</p><a class="btn" href="#vote">Vote on others</a>`);
      } catch (x) { err.textContent = x.message; btn.disabled = false; btn.textContent = 'Post it'; }
    };
  }

  // ---------- winners ----------
  function winners() {
    const [top, ...rest] = home.winners, beat = (w) => `Won ${esc(w.title)}, ${w.votes[0]} to ${w.votes[1]} against ${esc(w.loser.title)}`;
    show(`<h1>${top ? 'Champions' : 'No champion yet'}</h1>${top ? `<div class="champ">${pic(top.winner, top.kind)}<div class="cap"><b>${esc(top.winner.title)}</b> by ${esc(top.winner.by)}<p class="mute">${beat(top)}</p></div></div>` : '<p>The first competition is still being decided.</p>'}
      ${rest.length ? `<div class="list">${rest.map((w) => `<div class="item"><div><b>${esc(w.winner.title)}</b> by ${esc(w.winner.by)}<p class="mute">${beat(w)}</p></div></div>`).join('')}</div>` : ''}`);
  }

  // ---------- account ----------
  function account(up = true) {
    if (home.me) return show(`<h1>Hi, ${esc(home.me.name)}</h1>${points()}<button class="btn light" data-do="out">Sign out</button><button class="link" data-do="gone">Delete my account and posts</button><a class="link" href="privacy.html">Privacy</a>`, {
      gift: async () => { await rpc('ask_gift'); toast('Asked! We will check it and contact you.'); await load(); who(); account(); },
      out: async () => { keep(null); await load(); go('vote'); },
      gone: async () => { if (!confirm("Delete your account, votes and posts? This can't be undone.")) return; await rpc('delete_me'); keep(null); await load(); toast('Your account is deleted.'); go('vote'); },
    });
    show(`<h1>${up ? 'Join to vote and post' : 'Welcome back'}</h1>${up ? `<p>Earn points every time you vote${home.gift ? `. ${home.gift.points} points gets you: ${esc(home.gift.name)}` : ''}.</p>` : ''}<form>${up ? '<label>Name others will see<input name="nick" minlength="2" maxlength="20" required autocomplete="nickname"></label>' : ''}
      <label>Email<input name="email" type="email" required autocomplete="email"></label><label>Password${up ? ' (8 or more characters)' : ''}<input name="pw" type="password" minlength="8" required autocomplete="${up ? 'new' : 'current'}-password"></label>
      ${up ? '<label class="check"><input type="checkbox" required><span>I am 18 or older and have read the <a href="privacy.html">privacy page</a>.</span></label>' : ''}<p class="err" role="alert"></p><button class="btn">${up ? 'Join' : 'Sign in'}</button><button type="button" class="link" data-do="swap">${up ? 'I already have an account' : 'I need an account'}</button></form>`, { swap: () => account(!up) });
    const f = $('form');
    f.onsubmit = async (e) => {
      e.preventDefault(); const b = $('form .btn'); b.disabled = true;
      try {
        const cred = { email: f.email.value.trim(), password: f.pw.value }, here = encodeURIComponent(location.origin + location.pathname);
        const s = await send(up ? `/auth/v1/signup?redirect_to=${here}` : '/auth/v1/token?grant_type=password', up ? { ...cred, data: { name: f.nick.value.trim() } } : cred);
        if (!s.access_token) return show('<h1>Check your email</h1><p>Tap the link we sent you, and you are in.</p>');
        keep(s); await load(); go('vote');
      } catch (x) { $('.err').textContent = x.message; b.disabled = false; }
    };
  }

  // ---------- owner ----------
  async function check() {
    if (!home.me?.admin) return go('vote');
    const q = await media({ do: 'queue' }), id = (b) => Number(b.dataset.id), again = async (t) => { toast(t); await load(); await check(); };
    const src = (p) => (p.url?.startsWith('/') ? C.url + p.url : p.url), ready = q.competitions.filter((c) => c.status === 'open' && c.closed).length;
    show(`<h1>${ready ? `Pick the top two` : 'Your competitions'}</h1>
      ${q.competitions.map((c) => `<section data-c="${c.id}"><h2>${esc(c.title)}</h2>${c.status === 'open' ? `<p class="mute">${c.posts.length} post${c.posts.length === 1 ? '' : 's'}. ${c.closed ? 'Posting is closed.' : `Posting closes ${left(c.ends)}.`} Only you can see them.</p>
        <div class="grid">${c.posts.map((p) => `<div class="post">${p.url ? pic(p, c.kind, src(p)) : '<div class="media none">The file did not load</div>'}<b>${esc(p.title)}</b><p class="mute">by ${esc(p.by)}</p><div class="row"><button class="btn small light" data-do="pick" data-id="${p.id}" aria-pressed="false">Pick</button>${c.kind === 'video' ? '<button class="link" data-do="hear">Sound</button>' : ''}<button class="link" data-do="no" data-id="${p.id}">Reject</button></div></div>`).join('')}</div>
        ${c.posts.length > 1 ? `<label class="days">Days of voting<input type="number" min="1" max="14" value="1"></label><button class="btn" data-do="begin" data-id="${c.id}">Start voting on these two</button>` : ''}` :
        `<div class="secret"><div><b>${c.duel.votes[0]}</b>${esc(c.duel.a.title)}</div><div><b>${c.duel.votes[1]}</b>${esc(c.duel.b.title)}</div></div><p class="mute">Only you can see these votes. Voting ends ${left(c.ends)}.</p>`}
        <div class="row">${c.status === 'voting' ? `<button class="link" data-do="end" data-id="${c.id}">End voting now</button>` : ''}<button class="link" data-do="cancel" data-id="${c.id}">Cancel competition</button></div></section>`).join('') || '<p>None yet. Create one below.</p>'}
      ${q.reports.length ? `<h2>Reported posts</h2>${q.reports.map((r) => `<div class="champ">${pic(r, r.kind)}<div class="cap"><b>${esc(r.title)}</b> by ${esc(r.by)}<p class="mute">${r.reasons.map(esc).join('. ')}</p></div></div><div class="row"><button class="btn small" data-do="drop" data-id="${r.id}">Remove it</button><button class="btn small light" data-do="stay" data-id="${r.id}">Keep it</button></div>`).join('')}` : ''}
      ${q.gifts.length ? `<h2>Gift requests</h2><div class="list">${q.gifts.map((g) => `<div class="item"><div><b>${esc(g.by)}</b> wants ${esc(g.gift)}<p class="mute">${esc(g.email)}, ${g.votes} votes, joined ${new Date(g.since).toLocaleDateString()}</p><div class="row"><button class="btn small" data-do="sent" data-id="${g.id}">I sent it</button><button class="btn small light" data-do="refuse" data-id="${g.id}">Refuse</button></div></div></div>`).join('')}</div>` : ''}
      <h2>New competition</h2><form id="make"><label>Title<input name="title" minlength="3" maxlength="50" placeholder="Best street food" required></label><label>People post<select name="kind"><option value="photo">Photos</option><option value="video">Videos, up to 15 seconds</option></select></label><label>Days open for posting<input name="days" type="number" min="1" max="14" value="1" required></label><p class="err" role="alert"></p><button class="btn">Create</button></form>
      <h2>Gift for voters</h2><form id="giftform"><label>Gift (leave empty for none)<input name="title" maxlength="60" placeholder="Free t-shirt" value="${esc(q.gift.name)}"></label><label>Points needed<input name="points" type="number" min="10" max="100000" value="${q.gift.points}" required></label><label>How many you can give<input name="left" type="number" min="0" max="1000" value="${q.gift.left}" required></label><button class="btn">Save gift</button></form>
      <p class="mute">Storage used: ${Math.round(q.used / 1e6)} of ${Math.round(q.max / 1e6)} MB</p>`, {
      pick: (b) => {
        const box = b.closest('section'), on = b.getAttribute('aria-pressed') !== 'true';
        if (on && box.querySelectorAll('.post [aria-pressed=true]').length === 2) return toast('Two are picked already. Tap one to take it out.');
        b.setAttribute('aria-pressed', on); b.textContent = on ? 'Picked' : 'Pick'; b.closest('.post').classList.toggle('on', on);
      },
      begin: async (b) => {
        const box = b.closest('section'), picks = [...box.querySelectorAll('.post [aria-pressed=true]')].map(id), rest = box.querySelectorAll('.post').length - 2;
        if (picks.length !== 2) return toast('Pick two posts first.');
        if (!confirm(`Start voting on these two?${rest ? ` The other ${rest} will be deleted, which can't be undone.` : ''}`)) return;
        await media({ do: 'pick', competition: id(b), picks, days: Number(box.querySelector('.days input').value) }); await again('Voting has started.');
      },
      no: async (b) => { if (confirm("Reject this post? It will be deleted, which can't be undone.")) { await rpc('reject', { p_entry: id(b) }); await again('Rejected.'); } },
      hear: (b) => { const v = b.closest('.post').querySelector('video'); v.muted = !v.muted; },
      drop: async (b) => { await rpc('resolve_report', { p_entry: id(b), p_remove: true }); await again('Removed.'); }, stay: async (b) => { await rpc('resolve_report', { p_entry: id(b), p_remove: false }); await again('Kept.'); },
      sent: async (b) => { await rpc('answer_gift', { p_id: id(b), p_sent: true }); await again('Marked as sent.'); }, refuse: async (b) => { await rpc('answer_gift', { p_id: id(b), p_sent: false }); await again('Refused. Points returned.'); },
      end: async (b) => { if (confirm('End voting now? The result is shown to everyone straight away.')) { await rpc('end_now', { p_id: id(b) }); await again('Done.'); } },
      cancel: async (b) => { if (confirm("Cancel this competition and delete its posts? This can't be undone.")) { await rpc('cancel_competition', { p_id: id(b) }); await again('Cancelled.'); } },
    });
    const g = $('#giftform'); g.onsubmit = async (e) => { e.preventDefault(); try { await rpc('set_gift', { p_name: g.elements.title.value, p_points: Number(g.points.value), p_left: Number(g.left.value) }); await again('Gift saved.'); } catch (x) { toast(x.message); } };
    const f = $('#make'); f.onsubmit = async (e) => { e.preventDefault(); try { await rpc('create_competition', { p_title: f.elements.title.value, p_kind: f.kind.value, p_days: Number(f.days.value) }); await again('Competition created.'); } catch (x) { $('.err').textContent = x.message; } };
  }

  // ---------- moving around ----------
  const who = () => { document.getElementById('who').textContent = home.me ? `${home.me.points} point${home.me.points === 1 ? '' : 's'}` : 'Join'; };
  const pages = { vote, enter, winners, account: () => account(), check };
  const go = (p) => (location.hash === `#${p}` ? route() : (location.hash = p));
  async function route() {
    const p = pages[location.hash.slice(1)] ? location.hash.slice(1) : 'vote';
    try {
      await load();
      who();
      document.getElementById('nav').innerHTML = [['vote', 'Vote'], ['enter', 'Post'], ['winners', 'Winners'], ...(home.me?.admin ? [['check', 'Manage']] : [])].map(([k, t]) => `<a href="#${k}"${k === p ? ' aria-current="page"' : ''}>${t}</a>`).join('');
      await pages[p]();
    } catch (e) { show(`<h1>That didn't load</h1><p>${esc(e.message)}</p><button class="btn" data-do="retry">Try again</button>`, { retry: route }); }
  }
  addEventListener('hashchange', route); route();
})();
