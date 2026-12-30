// Makes files small before upload. Redrawing also drops hidden details such as
// the place where a photo or video was taken.
async function hasPicture(blob) {
  const v = document.createElement('video'), url = URL.createObjectURL(blob); v.muted = true; v.src = url;
  await Promise.race([new Promise((r) => { v.onloadeddata = v.onerror = r; }), new Promise((r) => setTimeout(r, 5000))]);
  const ok = v.videoWidth > 0; v.removeAttribute('src'); URL.revokeObjectURL(url); return ok;
}
window.Shrink = {
  async photo(file) {
    const img = new Image(), url = URL.createObjectURL(file);
    try {
      img.src = url; await img.decode().catch(() => { throw new Error("This phone can't open that photo. Try a JPG or a screenshot of it."); });
      const k = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
      return await new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('That photo could not be prepared.'))), 'image/jpeg', 0.8));
    } finally { URL.revokeObjectURL(url); }
  },
  // Plays the video once and records it smaller, so it takes as long as the video.
  async video(file, progress) {
    // WebM first: with some graphics cards, Chrome and Edge record MP4 without a picture. Safari only has MP4.
    const type = window.MediaRecorder && HTMLCanvasElement.prototype.captureStream && ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/mp4'].find((t) => MediaRecorder.isTypeSupported(t));
    if (!type) throw new Error("This browser can't prepare videos. Please try Chrome or Safari.");
    const v = document.createElement('video'), url = URL.createObjectURL(file); let ac, timer;
    const event = (ok, ms = 15000) => new Promise((yes, no) => { v.addEventListener(ok, yes, { once: true }); v.addEventListener('error', () => no(new Error("That video can't be opened.")), { once: true }); setTimeout(() => no(new Error("That video can't be opened.")), ms); });
    try {
      v.playsInline = true; v.preload = 'auto'; let wait = event('loadeddata'); v.src = url; v.load(); await wait; let len = v.duration;
      if (!Number.isFinite(len)) { // some phones don't save the length, so jump to the end to find it
        wait = event('seeked'); v.currentTime = 1e7; await wait; len = v.currentTime; const zero = event('seeked'); v.currentTime = 0; await zero; }
      if (len > 15.9) throw new Error('Videos can be up to 15 seconds. Please trim it first.');
      const k = Math.min(1, 960 / Math.max(v.videoWidth, v.videoHeight)), c = document.createElement('canvas'), even = (n) => Math.max(2, Math.round(n * k / 2) * 2);
      c.width = even(v.videoWidth); c.height = even(v.videoHeight); const x = c.getContext('2d', { willReadFrequently: true });
      if (!v.videoWidth) throw new Error('That video has no picture.');
      // Hand over each frame ourselves: left to itself, Chrome can record no picture at all.
      const stream = c.captureStream(0), track = stream.getVideoTracks()[0], frame = () => { x.drawImage(v, 0, 0, c.width, c.height); track.requestFrame(); };
      ac = new (window.AudioContext || window.webkitAudioContext)(); await Promise.race([ac.resume(), new Promise((r) => setTimeout(r, 500))]);
      const out = ac.createMediaStreamDestination(); ac.createMediaElementSource(v).connect(out); out.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
      // A recorder can take seconds to wake up the first time. Wake it with a throwaway
      // recording, then hold the first frame until the real one runs, so nothing is lost.
      const parts = [], options = { mimeType: type, videoBitsPerSecond: 2_000_000, audioBitsPerSecond: 96_000 };
      const start = async (rec) => { const awake = new Promise((ok, no) => { rec.onstart = ok; rec.onerror = no; setTimeout(() => no(new Error('That video could not be prepared. Please try again.')), 12000); }); rec.start(250); await awake; return rec; };
      timer = setInterval(frame, 33); (await start(new MediaRecorder(stream, options))).stop();
      const rec = new MediaRecorder(stream, options), stopped = new Promise((r) => { rec.onstop = r; });
      rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
      await start(rec); clearInterval(timer); rec.pause();
      const ended = event('ended', 40000); await v.play(); rec.resume(); frame();
      timer = setInterval(() => { frame(); progress?.(Math.min(99, Math.round(v.currentTime / len * 100))); }, 33);
      await ended; rec.stop(); await stopped; stream.getTracks().forEach((t) => t.stop());
      const done = new Blob(parts, { type: type.split(';')[0] });
      if (!await hasPicture(done)) throw new Error('That video could not be prepared. Please try another browser.');
      return done;
    } finally { clearInterval(timer); ac?.close(); v.removeAttribute('src'); URL.revokeObjectURL(url); }
  },
};
