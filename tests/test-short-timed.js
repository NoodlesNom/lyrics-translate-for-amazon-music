// 1.3.12: Amazon lyrics that stop well before the track, the playback clock, and the lyrics-column hide fix.
// All lyric lines are invented placeholders. No real lyrics. lrclib.net and Google are mocked.
const { chromium } = require('playwright');
const fs = require('fs');
const EXT = require('path').resolve(__dirname, '..', 'extension');
let failed = 0;
const check = (name, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? '  ' + info : '')); if (!ok) failed++; };
const ASIN = 'B0TEST0482';
// 31 timed lines: starts 10 s, 16 s, ... 190 s; each 5.5 s long, so the list's last end is 195.5 s (~3:15).
const placeholder = (n) => Array.from({ length: n }, (_, i) => ({ text: 'Placeholder line ' + (i + 1), start: 10000 + i * 6000, end: 15500 + i * 6000 }));
const post = (page, ids, lines) => page.evaluate(([ids, lines]) => window.postMessage({ source: 'amlt-page', type: 'lyrics', trackId: ids[0], ids, lines }, location.origin), [ids, lines]);
const settle = (page, want) => page.waitForFunction(({ lines, active }) => {
  const els = [...document.querySelectorAll('.amlt-stage-line')], on = document.querySelector('.amlt-stage-on');
  return els.length === lines && (on ? els.indexOf(on) : -1) === active;
}, want, { timeout: 4000, polling: 50 }).catch(() => {});
const stage = (page) => page.evaluate(() => {
  const root = document.querySelector('.amlt-stage');
  const els = [...document.querySelectorAll('.amlt-stage-line')];
  const on = document.querySelector('.amlt-stage-on');
  const credit = (root && root.querySelector('.amlt-stage-credit') || {}).textContent || '';
  const sc = document.getElementById('scroller');
  return {
    lines: els.length, active: on ? els.indexOf(on) : -1, visible: !!root && els.length > 0,
    last: els.length ? els[els.length - 1].textContent : null, credit,
    amazonScrollerHidden: !!(sc && getComputedStyle(sc).display === 'none'),
  };
});
const addDecoy = (page, secs, at) => page.evaluate(([secs, at]) => new Promise((res) => {
  const rate = 8000, n = rate * secs * 2, buf = new ArrayBuffer(44 + n), v = new DataView(buf);
  const s = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  s(0, 'RIFF'); v.setUint32(4, 36 + n, true); s(8, 'WAVE'); s(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, n, true);
  const vid = document.createElement('video'); vid.id = 'decoy'; vid.muted = true; vid.preload = 'auto';
  vid.src = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  vid.onerror = () => res('media error ' + (vid.error && vid.error.code));
  vid.addEventListener('loadedmetadata', () => { vid.currentTime = at; vid.addEventListener('seeked', () => res(vid.duration), { once: true }); }, { once: true });
  document.body.prepend(vid);
}), [secs, at]);
const rec = (id, trackName, artistName, duration, synced) => ({
  id, name: trackName, trackName, artistName, albumName: 'Mock Album', duration, instrumental: false,
  plainLyrics: synced.replace(/\[[^\]]*\]/g, ''), syncedLyrics: synced,
});
const longSynced = Array.from({ length: 24 }, (_, i) => {
  const t = 10 + i * 20; // 10 .. 470
  const mm = String(Math.floor(t / 60)).padStart(2, '0'), ss = String(t % 60).padStart(2, '0');
  return `[${mm}:${ss}.00]Placeholder long ${i + 1}`;
}).join('\n');
const shortSynced = Array.from({ length: 10 }, (_, i) => {
  const t = 20 + i * 20; // 20 .. 200
  const mm = String(Math.floor(t / 60)).padStart(2, '0'), ss = String(t % 60).padStart(2, '0');
  return `[${mm}:${ss}.00]Placeholder short ${i + 1}`;
}).join('\n');
// 15 invented lines ending at 4:50, like LRCLIB's ~296 s records (last stamp ~290 s).
const midSynced = Array.from({ length: 15 }, (_, i) => {
  const t = 10 + i * 20; // 10 .. 290
  const mm = String(Math.floor(t / 60)).padStart(2, '0'), ss = String(t % 60).padStart(2, '0');
  return `[${mm}:${ss}.00]Placeholder mid ${i + 1}`;
}).join('\n');
// Invented record shaped like a sparse sync: 6 lines with a long stretch (18 s .. 300 s) that has no timed lines.
const gapSynced = [10, 14, 18, 300, 304, 308].map((t, i) => `[${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}.00]Placeholder gap ${i + 1}`).join('\n');
// Playing <video> with a real WAV so the content script (isolated world) can read duration and currentTime.
// delayMs: play first with a MediaStream (duration Infinity) so the lookup waits, then attach the WAV.
const addPlaying = (page, opts) => page.evaluate(async ({ secs, at, delayMs, id }) => {
  const elId = id || 'playingMedia';
  const old = document.getElementById(elId);
  if (old) { if (old.src && old.src.startsWith('blob:')) URL.revokeObjectURL(old.src); old.remove(); }
  const makeWav = (seconds) => {
    const rate = 8000, n = rate * seconds * 2, buf = new ArrayBuffer(44 + n), v = new DataView(buf);
    const w = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
    v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n, true);
    return new Blob([buf], { type: 'audio/wav' });
  };
  const attachWav = (vid, seconds, pos) => new Promise((res, rej) => {
    if (vid.src && vid.src.startsWith('blob:')) URL.revokeObjectURL(vid.src);
    vid.srcObject = null;
    vid.muted = true;
    vid.src = URL.createObjectURL(makeWav(seconds));
    vid.onerror = () => rej(new Error('media error ' + (vid.error && vid.error.code)));
    vid.addEventListener('loadedmetadata', () => {
      vid.currentTime = pos;
      vid.addEventListener('seeked', () => {
        vid.play().then(() => res({ duration: vid.duration, paused: vid.paused, currentTime: vid.currentTime }), (e) => rej(e));
      }, { once: true });
    }, { once: true });
  });
  const vid = document.createElement('video');
  vid.id = elId;
  vid.muted = true;
  vid.playsInline = true;
  document.body.prepend(vid);
  if (delayMs > 0) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error('no AudioContext');
    const ctx = new AC();
    await ctx.resume().catch(() => {});
    const dest = ctx.createMediaStreamDestination();
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    gain.gain.value = 0;
    osc.connect(gain).connect(dest);
    osc.start();
    vid.srcObject = dest.stream;
    await vid.play();
    await new Promise((r) => setTimeout(r, delayMs));
    vid.pause();
    vid.srcObject = null;
    try { osc.stop(); } catch (e) {}
    await ctx.close().catch(() => {});
  }
  return attachWav(vid, secs, at);
}, opts);

(async () => {
  const lrcReqs = [];
  let lrcKind = 'long'; // long | short | none
  const ctx = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true, viewport: { width: 1600, height: 820 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--autoplay-policy=no-user-gesture-required'] });
  await ctx.route(/api\.github\.com/, (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ tag_name: 'v' + JSON.parse(fs.readFileSync(EXT + '/manifest.json', 'utf8')).version, html_url: 'https://github.com/NoodlesNom/lyrics-translate-for-amazon-music/releases/latest' }) }));
  await ctx.route(/clients5\.google\.com|translate\.googleapis\.com/, (r) => {
    const q = new URLSearchParams(r.request().postData() || '').get('q') || '';
    const ls = q.split('\n|\n');
    const t = ls.map((l, i) => 'Invented translation ' + (i + 1)).join('\n|\n');
    const rm = ls.map((l, i) => 'invented rom ' + (i + 1)).join(' | ');
    r.fulfill({ contentType: 'application/json', body: JSON.stringify([[[t, q, null, null], [null, null, null, rm]], null, 'ja']) });
  });
  await ctx.route(/lrclib\.net/, (r) => {
    const u = new URL(r.request().url());
    const title = u.searchParams.get('track_name') || '';
    const duration = Number(u.searchParams.get('duration'));
    if (u.pathname.endsWith('/get') || u.pathname.endsWith('/search')) lrcReqs.push({ path: u.pathname, title, duration });
    // Slider ~296 s vs playing media ~482 s (the mislabeled-length case). Both records exist; match by duration.
    if (/^Mislabeled /.test(title)) {
      const mid = rec(9002, title, 'Mock Singer', 296, midSynced);
      const longRec = rec(9003, title, 'Mock Singer', 482, longSynced);
      if (u.pathname.endsWith('/get')) {
        const pick = Math.abs(duration - 482) <= 2 ? longRec : Math.abs(duration - 296) <= 2 ? mid : null;
        return pick
          ? r.fulfill({ contentType: 'application/json', body: JSON.stringify(pick) })
          : r.fulfill({ status: 404, contentType: 'application/json', body: '{"code":404}' });
      }
      if (u.pathname.endsWith('/search')) return r.fulfill({ contentType: 'application/json', body: JSON.stringify([mid, longRec]) });
    }
    if (title === 'Gap Mix (Test)') {
      const g = rec(9004, title, 'Mock Singer', 482, gapSynced);
      if (u.pathname.endsWith('/get')) return r.fulfill({ contentType: 'application/json', body: JSON.stringify(g) });
      if (u.pathname.endsWith('/search')) return r.fulfill({ contentType: 'application/json', body: JSON.stringify([g]) });
    }
    if (lrcKind === 'none') return r.fulfill({ status: 404, contentType: 'application/json', body: '{"code":404}' });
    if (title !== 'Long Mix (Test)' && title !== 'Long Mix Short (Test)') return r.fulfill({ status: 404, contentType: 'application/json', body: '{"code":404}' });
    const synced = lrcKind === 'short' ? shortSynced : longSynced;
    const recs = rec(9001, title, 'Mock Singer', 482, synced);
    if (u.pathname.endsWith('/get')) return r.fulfill({ contentType: 'application/json', body: JSON.stringify(recs) });
    if (u.pathname.endsWith('/search')) return r.fulfill({ contentType: 'application/json', body: JSON.stringify([recs]) });
    r.fulfill({ status: 404, body: '' });
  });
  await ctx.route('https://music.amazon.com/**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: fs.readFileSync(__dirname + '/mock.html') }));
  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
  await sw.evaluate(() => chrome.storage.sync.set({ trans: false, rom: false, lrclib: true, translator: 'google' }));
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  const songMsg = () => sw.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      try {
        const s = await chrome.tabs.sendMessage(tab.id, { type: 'song' });
        if (s && (s.title || s.key || s.lrc || s.source)) return s;
      } catch (e) {}
    }
    return null;
  });

  // ---------- 1. 8:02 track, Amazon's timed list ends at 3:15, long LRCLIB match ----------
  lrcKind = 'long';
  lrcReqs.length = 0;
  await page.goto(`https://music.amazon.com/?song=17&dur=482&start=150&asin=${ASIN}&stagehref=tracks&title=Long%20Mix%20(Test)&artist=Mock%20Singer`);
  await page.waitForTimeout(800);
  await post(page, [ASIN], placeholder(31));
  await page.waitForFunction(() => document.querySelectorAll('.amlt-stage-line').length > 0, null, { timeout: 10000 });
  // Amazon may paint first; LRCLIB should replace it once.
  await page.waitForFunction(() => {
    const c = document.querySelector('.amlt-stage-credit');
    return c && /Lyrics from LRCLIB/.test(c.textContent) && /3:15/.test(c.textContent);
  }, null, { timeout: 12000 });
  let s = await stage(page);
  check('long match: LRCLIB lines shown with credit including Amazon\'s stop at 3:15', s.visible && s.lines === 24 && s.last === 'Placeholder long 24' && /Lyrics from LRCLIB/.test(s.credit) && /Amazon's stop at 3:15/.test(s.credit), JSON.stringify(s));
  check('long match: Amazon\'s rows stay hidden', s.amazonScrollerHidden, JSON.stringify(s));
  const sent = lrcReqs.filter((x) => x.path.endsWith('/get') || x.path.endsWith('/search'));
  check('long match: LRCLIB was asked with the real 482 s duration', sent.some((x) => x.duration === 482 && x.title === 'Long Mix (Test)'), JSON.stringify(sent));
  const msg = await songMsg();
  check('long match: popup "This song" says the lyrics came from LRCLIB', !!(msg && (msg.source === 'lrclib' || (msg.lrc && String(msg.lrc).startsWith('synced')))), JSON.stringify({ source: msg && msg.source, lrc: msg && msg.lrc }));
  // no flip-flop back to the 31 Amazon lines
  await page.waitForTimeout(1500);
  s = await stage(page);
  check('long match: stays on the LRCLIB list (no swap-back)', s.lines === 24 && /Lyrics from LRCLIB/.test(s.credit), JSON.stringify(s));

  // Translation still works on the replacement lines
  await sw.evaluate(() => chrome.storage.sync.set({ trans: true, rom: true }));
  await page.waitForFunction(() => document.querySelectorAll('.amlt-stage .amlt-trans').length >= 20, null, { timeout: 15000 }).catch(() => {});
  const tr = await page.evaluate(() => document.querySelectorAll('.amlt-stage .amlt-trans').length);
  check('long match: translations are painted on the LRCLIB lines', tr >= 20, 'trans=' + tr);
  await sw.evaluate(() => chrome.storage.sync.set({ trans: false, rom: false }));

  // ---------- 2. Same setup, only a short LRCLIB match (last stamp 200 s, not 60 s past Amazon) ----------
  lrcKind = 'short';
  lrcReqs.length = 0;
  await page.goto('https://music.amazon.com/?song=17&dur=482&start=150&asin=B0TESTSHORT&stagehref=tracks&title=Long%20Mix%20Short%20(Test)&artist=Mock%20Singer');
  await page.waitForTimeout(800);
  await post(page, ['B0TESTSHORT'], placeholder(31));
  await page.waitForFunction(() => document.querySelectorAll('.amlt-stage-line').length === 31, null, { timeout: 10000 });
  await page.waitForTimeout(3500);
  s = await stage(page);
  check('short match: Amazon\'s 31 lines stay (LRCLIB is not long enough)', s.visible && s.lines === 31 && s.last === 'Placeholder line 31' && !/Lyrics from LRCLIB/.test(s.credit), JSON.stringify(s));
  check('short match: LRCLIB was still asked (and rejected)', lrcReqs.some((x) => x.duration === 482 && x.title === 'Long Mix Short (Test)'), JSON.stringify(lrcReqs));

  // ---------- 3. Normal song whose Amazon lines run to near the end: no LRCLIB request ----------
  lrcKind = 'none';
  lrcReqs.length = 0;
  await page.goto(`https://music.amazon.com/?song=17&dur=200&start=150&asin=B0NEAR0001&stagehref=tracks&title=Near%20End%20(Test)&artist=Mock%20Singer`);
  await page.waitForTimeout(800);
  await post(page, ['B0NEAR0001'], placeholder(31));
  await page.waitForFunction(() => document.querySelectorAll('.amlt-stage-line').length === 31, null, { timeout: 10000 });
  await settle(page, { lines: 31, active: 23 });
  await page.waitForTimeout(2500);
  check('near-end Amazon list: LRCLIB is not asked', lrcReqs.length === 0, JSON.stringify(lrcReqs));
  s = await stage(page);
  check('near-end Amazon list: all 31 Amazon lines stay', s.lines === 31 && !/Lyrics from LRCLIB/.test(s.credit), JSON.stringify(s));

  // ---------- 4. Paused decoy <video> before the real player: clock follows the real 2:30 position ----------
  const decoyDur = await addDecoy(page, 217, 60);
  await settle(page, { lines: 31, active: 23 });
  s = await stage(page);
  check(`decoy paused <video> (${Math.round(decoyDur)} s at 60 s) is ignored; highlight follows the real 2:30 clock`, s.active === 23, 'active=' + s.active + ' decoy=' + decoyDur);

  // ---------- 5. Stage is not rebuilt every 200 ms ----------
  const rebuilds = await page.evaluate(() => new Promise((res) => {
    let n = 0;
    const mo = new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((x) => { if (x.classList && x.classList.contains('amlt-stage')) n++; })));
    mo.observe(document.body, { childList: true });
    setTimeout(() => { mo.disconnect(); res(n); }, 3000);
  }));
  check('stage is not re-created every 200 ms', rebuilds === 0, 'rebuilds=' + rebuilds);

  // ---------- 6. Slider says 4:56 (296 s), playing video is 8:02 (482 s): use the 482 s LRCLIB record ----------
  // Models a mislabeled long mix (real-world example: Amazon ASIN B07W115CLD). Invented lines only.
  lrcReqs.length = 0;
  await page.goto('https://music.amazon.com/?song=17&dur=296&start=280&asin=B07W115CLD&stagehref=tracks&title=Mislabeled%20Mix%20(Test)&artist=Mock%20Singer');
  const live = await addPlaying(page, { secs: 482, at: 350 });
  check('mislabeled: playing video reports 482 s at 5:50, not paused', live && live.duration === 482 && live.paused === false && Math.abs(live.currentTime - 350) < 1, JSON.stringify(live));
  await post(page, ['B07W115CLD'], placeholder(31));
  await page.waitForFunction(() => {
    const c = document.querySelector('.amlt-stage-credit');
    return c && /Lyrics from LRCLIB/.test(c.textContent) && /3:15/.test(c.textContent) && document.querySelectorAll('.amlt-stage-line').length === 24;
  }, null, { timeout: 12000 }).catch(() => {});
  s = await stage(page);
  check('mislabeled: 482 s LRCLIB record is shown (not the 296 s one that ends at 4:50)', s.visible && s.lines === 24 && s.last === 'Placeholder long 24' && /Lyrics from LRCLIB/.test(s.credit) && /Amazon's stop at 3:15/.test(s.credit), JSON.stringify(s));
  const misSent = lrcReqs.filter((x) => x.title === 'Mislabeled Mix (Test)');
  check('mislabeled: LRCLIB was asked with 482 s, not 296 s', misSent.some((x) => x.duration === 482) && !misSent.some((x) => x.duration === 296), JSON.stringify(misSent));
  check('mislabeled: highlight follows the media currentTime (5:50), not the slider (~4:40)', s.active === 17, 'active=' + s.active + ' (slider would be 13)');

  // ---------- 7. Playing media duration arrives after ~800 ms: do not look up with the slider's 296 s ----------
  lrcReqs.length = 0;
  await page.goto('https://music.amazon.com/?song=17&dur=296&start=150&asin=B0TESTWAIT&stagehref=tracks&title=Mislabeled%20Wait%20(Test)&artist=Mock%20Singer');
  const waitP = addPlaying(page, { secs: 482, at: 150, delayMs: 800 });
  await post(page, ['B0TESTWAIT'], placeholder(31));
  const waited = await waitP;
  check('mislabeled wait: duration becomes 482 s after 800 ms', waited && waited.duration === 482 && waited.paused === false, JSON.stringify(waited));
  await page.waitForFunction(() => document.querySelectorAll('.amlt-stage-line').length === 24 && /Lyrics from LRCLIB/.test((document.querySelector('.amlt-stage-credit') || {}).textContent || ''), null, { timeout: 12000 }).catch(() => {});
  s = await stage(page);
  const waitSent = lrcReqs.filter((x) => x.title === 'Mislabeled Wait (Test)');
  check('mislabeled wait: 482 s record shown, no 296 s request', s.lines === 24 && s.last === 'Placeholder long 24' && waitSent.some((x) => x.duration === 482) && !waitSent.some((x) => x.duration === 296), JSON.stringify({ s, waitSent }));

  // ---------- 8. Already cached under 296 s, then the real 482 s length is known: look up again ----------
  lrcReqs.length = 0;
  await page.goto('https://music.amazon.com/?song=17&dur=296&start=150&asin=B0TESTRECK&stagehref=tracks&title=Mislabeled%20Recheck%20(Test)&artist=Mock%20Singer');
  await page.waitForTimeout(800);
  await post(page, ['B0TESTRECK'], placeholder(31));
  await page.waitForFunction(() => {
    const els = document.querySelectorAll('.amlt-stage-line');
    const last = els.length ? els[els.length - 1].textContent : '';
    return els.length === 15 && last === 'Placeholder mid 15';
  }, null, { timeout: 12000 }).catch(() => {});
  s = await stage(page);
  const before = lrcReqs.filter((x) => x.title === 'Mislabeled Recheck (Test)');
  check('mislabeled recheck: slider-only first pass shows the 296 s record', s.lines === 15 && s.last === 'Placeholder mid 15' && before.some((x) => x.duration === 296), JSON.stringify({ s, before }));
  lrcReqs.length = 0;
  const later = await addPlaying(page, { secs: 482, at: 350 });
  check('mislabeled recheck: playing video attached at 482 s', later && later.duration === 482 && later.paused === false, JSON.stringify(later));
  await page.waitForFunction(() => document.querySelectorAll('.amlt-stage-line').length === 24 && ((document.querySelector('.amlt-stage-credit') || {}).textContent || '').indexOf('Lyrics from LRCLIB') >= 0, null, { timeout: 12000 }).catch(() => {});
  s = await stage(page);
  const after = lrcReqs.filter((x) => x.title === 'Mislabeled Recheck (Test)');
  check('mislabeled recheck: 482 s record replaces the 296 s cache', s.lines === 24 && s.last === 'Placeholder long 24' && after.some((x) => x.duration === 482), JSON.stringify({ s, after }));

  // ---------- 9. Long stretch with no timed lines: nothing stays lit (not the last line before it); the last line stays ----------
  await page.goto('https://music.amazon.com/?song=9&dur=482&start=20&asin=B0TESTGAP&stagehref=tracks&title=Gap%20Mix%20(Test)&artist=Mock%20Singer');
  await addPlaying(page, { secs: 482, at: 11 });
  await page.waitForFunction(() => document.querySelectorAll('.amlt-stage-line').length === 6, null, { timeout: 12000 }).catch(() => {});
  const activeAt = async (sec) => {
    await page.evaluate((t) => { document.getElementById('playingMedia').currentTime = t; }, sec);
    await page.waitForTimeout(700);
    return (await stage(page)).active;
  };
  const gapRes = { at11: await activeAt(11), at19: await activeAt(19), at40: await activeAt(40), at200: await activeAt(200), at301: await activeAt(301), at330: await activeAt(330) };
  check('gap record: lines are lit in time (0:11 → line 1, 0:19 → line 3, 5:01 → line 4)', gapRes.at11 === 0 && gapRes.at19 === 2 && gapRes.at301 === 3, JSON.stringify(gapRes));
  check('gap record: nothing lit 20 s and 3 min into the empty stretch (was: the last line before it)', gapRes.at40 === -1 && gapRes.at200 === -1, JSON.stringify(gapRes));
  check('gap record: the final line stays lit after its time', gapRes.at330 === 5, JSON.stringify(gapRes));

  check('no page errors', errors.length === 0, errors.join(' | '));
  await ctx.close();
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FAIL', e.stack || e.message); process.exit(1); });
