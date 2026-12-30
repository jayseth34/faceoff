// ImageKit shows the two picked posts to everyone. Private posts never go there.
export function imagekit({ key, url, privateUrl, fetch = globalThis.fetch }) {
  const auth = { authorization: `Basic ${btoa(`${key}:`)}` }, sent = new Map(), base = url.replace(/\/+$/, '');
  const call = async (method, to, body, headers = {}) => {
    const r = await fetch(to, { method, headers: { ...auth, ...headers }, body }), j = await r.json().catch(() => ({}));
    if (!r.ok && !(method === 'DELETE' && r.status === 404)) throw new Error(`ImageKit: ${j.message ?? r.status}`);
    return j;
  };
  return {
    // ImageKit fetches the file itself through a short-lived private link.
    async publish(name) {
      const f = new FormData();
      for (const [k, v] of Object.entries({ file: await privateUrl(name), fileName: name, folder: '/live', useUniqueFileName: 'false' })) f.append(k, v);
      const r = await call('POST', 'https://upload.imagekit.io/api/v1/files/upload', f);
      if (r.fileId) sent.set(name, r.fileId);
      if (r.filePath !== `/live/${name}`) throw new Error('ImageKit: the file was saved under another name.');
    },
    async remove(name) {
      const ids = sent.has(name) ? [sent.get(name)] : (await call('GET', `https://api.imagekit.io/v1/files?searchQuery=${encodeURIComponent(`name = "${name}"`)}`)).map((x) => x.fileId);
      for (const id of ids) await call('DELETE', `https://api.imagekit.io/v1/files/${id}`);
      // Without this, copies around the world could stay visible after deletion.
      if (ids.length) await call('POST', 'https://api.imagekit.io/v1/files/purge', JSON.stringify({ url: `${base}/live/${name}*` }), { 'content-type': 'application/json' });
    },
  };
}
