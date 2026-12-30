// Moves files around. Used by the real server (index.ts) and by scripts/server.js.
// asUser runs a database function as the visitor, asServer as ourselves.
export async function handle(body, { asUser, asServer, store }) {
  const id = Number(body.entry);
  switch (body.do) {
    case 'start': {
      const e = await asUser('begin_entry', { p_competition: Number(body.competition), p_title: String(body.title ?? ''), p_mime: String(body.mime ?? '') });
      return { id: e.id, put: await store.putUrl(e.key, body.mime) };
    }
    case 'finish': {
      const key = await asUser('my_upload', { p_entry: id });
      const size = await store.size(key);
      if (!size) throw new Error('The upload did not arrive. Please try again.');
      if (!await asServer('finish_entry', { p_entry: id, p_bytes: size })) throw new Error('That file is too big.');
      return {};
    }
    case 'queue': {
      const q = await asUser('admin_queue', {});
      await Promise.all(q.competitions.flatMap((c) => c.posts).map(async (p) => { p.url = await store.getUrl(p.key).catch(() => null); }));
      return q;
    }
    // The owner's top two go public, then the voting starts.
    case 'pick': {
      const [a, b] = (body.picks ?? []).map(Number);
      const keys = await Promise.all([a, b].map((e) => asUser('admin_pending_key', { p_entry: e || 0 })));
      if (!keys[0] || !keys[1] || a === b) throw new Error('Pick two posts.');
      try {
        await Promise.all(keys.map((k) => store.publish(k)));
        await asUser('pick_two', { p_competition: Number(body.competition), p_a: a, p_b: b, p_days: Number(body.days) });
      } catch (e) { // never leave a private post in the public place
        await Promise.allSettled(keys.map((k) => store.remove('live', k)));
        throw e;
      }
      return {};
    }
    // Safe for anyone to call: it only does work that is already due.
    case 'cleanup': {
      await asServer('tick', {});
      const trash = await asServer('get_trash', {}), done = [];
      for (const t of trash) { try { await store.remove(t.bucket, t.key); done.push(t.id); } catch (e) { console.error('could not delete', t.key, e.message); } }
      if (done.length) await asServer('clear_trash', { p_ids: done });
      return { deleted: done.length };
    }
    default: throw new Error('Unknown request.');
  }
}
