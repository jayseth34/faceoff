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
      await Promise.all(q.pending.map(async (p) => { p.url = await store.getUrl(p.key).catch(() => null); }));
      return q;
    }
    case 'approve': {
      const key = await asUser('admin_pending_key', { p_entry: id });
      if (!key) throw new Error('Already checked.');
      await store.publish(key);
      await asUser('review', { p_entry: id, p_ok: true });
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
