// The Spotify card's Library and queue (features/spotify-library.js, features/spotify-api-card.js, features/widgets.js) against a stand-in Web API
// (test/helpers/_spotify-api.js). No real network.
//   The Library tab (loadTab): a big paginated library (bounded: two pages a list), the first list on the card quickly with the others filling in, an expired token (one
//     refresh, no loop), a 429 (answers at once, says so, no retry storm), a request that never answers (cut off, the others still show); the engine card with a connected
//     account reads the same way and falls back to the page's own library. GET /me/albums sends every saved album WITH its track list (50 albums are over 1 MB), which the old
//     256 KB read cut into invalid JSON and showed as an empty list. Spotify's artist (160 px), playlist (300 px) and cover pictures are bigger than the small data: URL the
//     card accepts, so every row came out blank: they are made small first (deps.resizeThumb), for the rows on screen (ethumb).
//   The queue: POST /me/player/queue with the song's uri; a Play as Lumen card with the account connected queues through the Web API (and says "Added" only when Spotify did);
//     with no active device a device the account has is woken, with none the message says what to do; an expired token is refreshed first.
//   The lists like Spotify's (elib, edetail): every playlist across pages (no two-page cap), Liked Songs with its count, albums and followed artists; a playlist of 260 songs
//     read page by page with each song's place (a skipped local file still counts); a row played inside its list (context_uri with an offset); Liked Songs played in its
//     collection context (and as a list when Spotify refuses that); an album and an artist opened; pictures asked for lazily; the same from a Play as Lumen card.
//   The songs of an opened playlist. The bug this guards: a playlist the account follows but does not own (Spotify answers 403 for its songs since February 2026) opened with
//     its header and no songs, "Couldn't read this part of your library", and Try again asked the same refused question. Now: the songs are read from the player's own page of
//     the playlist; a failure says WHICH cause (signed out, Spotify changed its page, too slow, not shared, rate limit, offline) and is logged with the [spotify] prefix; Try
//     again really asks again. Also: pages of 50 (76 songs), null/removed entries, episodes, local files, a later page failing, a throw while reading.
'use strict';
const SV = require('../../src/features/spotify-view');
const { reply, SMALL, img, mosaic, small, idleEngine, spotifyCard } = require('../helpers/_spotify-api');
const { check, part, finish } = require('../helpers/_checks')();

let logged = [];
console.warn = (...a) => { logged.push(a.join(' ')); };

const track = (n) => ({ id: `T${n}`, type: 'track', name: `Song ${n}`, duration_ms: 180000 + n, artists: [{ name: `Artist ${n % 7}` }], album: { name: `Album ${n % 5}`, images: img(`t${n}`) } });
const playlist = (id, name, owner = 'me', total = 10) => ({ id, type: 'playlist', name, owner: { id: owner, display_name: owner }, images: mosaic(id), items: { total } });
const lastPlay = (world) => JSON.parse(world.plays[world.plays.length - 1]);

// ---------------------------------------------------------------------------------------------------- the Library tab and the queue

// world: { pages: how many pages of 50 playlists, devices, noDevice }, and it is written to: queued, woken
const trackObj = (id, name) => ({ id, type: 'track', name, duration_ms: 200000, artists: [{ name: 'Ann' }], album: { name: 'Quiet Hours', images: img(`al${id}`) } });
function libraryAccount({ p, u, method, off, world }) {
  if (p === '/me/playlists') {
    const total = world.pages || 1;
    const items = Array.from({ length: 50 }, (_, i) => ({ id: `PL${off + i}`, type: 'playlist', name: `Playlist ${off + i}`, owner: { display_name: 'You' }, images: i === 0 ? null : [{ url: `https://mosaic.scdn.co/640/pl${off + i}`, width: null, height: null }] }));
    return reply(200, { items, next: off / 50 + 1 < total ? `https://api.spotify.com/v1/me/playlists?offset=${off + 50}&limit=50` : null });
  }
  if (p === '/me/tracks') return reply(200, { items: [{ added_at: 'x', track: trackObj('LK1', 'Saved One') }], next: null });
  if (p === '/me/albums') {
    // the real shape: each saved album carries its whole track list
    const items = Array.from({ length: 50 }, (_, i) => ({ added_at: 'x', album: { id: `SAL${i}`, type: 'album', name: `Saved Album ${i}`, artists: [{ name: 'Ann', id: 'a', href: 'https://api.spotify.com/v1/artists/a', external_urls: { spotify: 'https://open.spotify.com/artist/a' } }], release_date: '2021-03-04', images: img(`sal${i}`, [640, 300, 64]), tracks: { total: 40, items: Array.from({ length: 40 }, (_, k) => ({ id: `T${i}_${k}`, name: `Track ${k} of album ${i} with a realistic name`, duration_ms: 1, track_number: k + 1, artists: [{ name: 'Ann', id: 'a', href: 'https://api.spotify.com/v1/artists/a', uri: 'spotify:artist:a', external_urls: { spotify: 'https://open.spotify.com/artist/a' } }], href: `https://api.spotify.com/v1/tracks/T${i}_${k}`, uri: `spotify:track:T${i}_${k}`, preview_url: null, external_urls: { spotify: 'https://open.spotify.com/track/x' } })) } } }));
    return reply(200, { items, next: null });
  }
  if (p === '/me/following') return reply(200, { artists: { items: [{ id: 'FAR1', type: 'artist', name: 'Followed Artist', images: img('far', [640, 320, 160]) }], next: null, cursors: { after: null } } });
  if (p === '/me/player/recently-played') return reply(200, { items: [{ track: trackObj('R1', 'Afterglow') }] });
  if (p === '/me/player' && method === 'PUT') { world.woken = true; return reply(204); }
  if (p === '/me/player/devices') return reply(200, { devices: world.devices || [] });
  if (p === '/me/player/queue' && method === 'POST') {
    if (world.noDevice && !world.woken) return reply(404, { error: { status: 404, message: 'Player command failed: No active device found', reason: 'NO_ACTIVE_DEVICE' } });
    world.queued = (world.queued || []).concat(u.searchParams.get('uri'));
    return reply(204);
  }
  if (p === '/me/player') return reply(204);
  return null;
}
const libraryCard = (world, opts) => spotifyCard(world, libraryAccount, opts);
const notice = (t) => (t.w.cache.get(t.id).notice || {}).text || t.data().notice || '';
// (without the note the last press left)
const press = (t, a) => { const e = t.w.cache.get(t.id); e.notice = null; if (e.data) delete e.data.notice; return t.act(a); };

async function libraryTab() {
  // ---- a big paginated library: two pages a list at most, rows capped, nothing unbounded; the albums come with their track lists (over 1 MB) ----
  await part('Library tab: a big library', async () => {
    const t = libraryCard({ pages: 12 });
    await t.look();
    const t0 = Date.now();
    const d = await t.library();
    const pageCalls = t.api.log.filter((l) => l.startsWith('GET /me/playlists')).length;
    check('library API, big library (12 pages of playlists): at most two pages of a list are read, the rows are capped at 100, and it finishes quickly', pageCalls === 2 && d.playlists.length === 100 && d.libraryOk === true && d.libraryPending === false && Date.now() - t0 < 3000, JSON.stringify([pageCalls, d.playlists.length, d.libraryPending]));
    check('library: a second page of playlists is read (offset=50: the next address Spotify gives is turned into a path of ours) and its rows are shown', t.api.log.some((l) => /\/me\/playlists\?offset=50/.test(l)) && d.playlists[99].id === 'PL99', JSON.stringify(t.api.log));
    check('library: 50 saved albums (an answer over 1 MB, each with its tracks) all show', d.albums.length === 50 && d.albums[0].title === 'Saved Album 0', `${d.albums.length} albums, ok=${d.libraryOk}`);
    check('library: the other lists show beside them (recent, Liked Songs, artists)', d.recent.length === 1 && d.likedSongs.length === 1 && d.artists.length === 1, JSON.stringify([d.recent.length, d.likedSongs.length, d.artists.length]));
  });
  // ---- an expired token: one refresh, the call is asked again, the library shows; the token endpoint is not hammered ----
  await part('Library tab: an expired token', async () => {
    const world = { expiredToken: true };
    const t = libraryCard(world);
    await t.look();
    const d = await t.library();
    check('library API, expired token (401): a new token is fetched and the library shows (no loop, a handful of token requests)', d.playlists.length === 50 && d.albums.length === 50 && d.libraryOk === true && world.tokenCalls >= 2 && world.tokenCalls <= 3, JSON.stringify([d.playlists.length, d.albums.length, d.libraryOk, world.tokenCalls]));
  });
  // ---- the first list is on the card at once; a slow list fills in after (pending until the last answers) ----
  await part('Library tab: a slow list', async () => {
    const world = { pages: 1, delay: { '/me/tracks': 400 } };
    const t = libraryCard(world);
    await t.look();
    await t.act({ do: 'etab', arg: 'library', force: true });
    let d = t.data();
    check('library API, a slow list: the tab answers with the playlists while Liked Songs is still coming (libraryPending true, no failure shown)', d.playlists.length === 50 && d.libraryPending === true && d.likedSongs.length === 0 && d.libraryOk === true, JSON.stringify([d.playlists.length, d.libraryPending, d.likedSongs.length]));
    const n = t.updates.n;
    d = await t.settled();
    check('library API, a slow list: …then it fills in by itself (the card is told), and the pending flag ends', d.likedSongs.length === 1 && d.libraryPending === false && t.updates.n > n, JSON.stringify([d.likedSongs.length, d.libraryPending, t.updates.n - n]));
  });
  // ---- a 429: every list fails at once, the card says Spotify asked to slow down (Try again), nothing waits for the Retry-After, no retry storm ----
  await part('Library tab: rate limited', async () => {
    const world = { pages: 1 };
    const t = libraryCard(world);
    await t.look();
    world.status429 = true; // (the player answered; the library is what Spotify then limits)
    const t0 = Date.now();
    const d = await t.library();
    check('library API, rate limited (429, Retry-After 30 s): it answers at once (does not sit out the wait), says "rate", and asked Spotify only a few times', Date.now() - t0 < 2000 && d.libraryOk === false && d.libraryWhy === 'rate' && t.api.log.length <= 6, JSON.stringify([Date.now() - t0, d.libraryOk, d.libraryWhy, t.api.log.length]));
  });
  // ---- a request that never answers: that list is cut off after its time, the others show ----
  await part('Library tab: one list never answers', async () => {
    const world = { pages: 1, hang: new Set(['/me/playlists']) };
    const t = libraryCard(world, { libraryListMs: () => 300 });
    await t.look();
    const t0 = Date.now();
    const d = await t.library();
    check('library API, one list never answers: the tab does not hang (answered after that list\'s time), the lists that answered are shown', Date.now() - t0 < 2500 && d.libraryOk === true && d.playlists.length === 0 && d.likedSongs.length === 1 && d.albums.length === 50, JSON.stringify([Date.now() - t0, d.libraryOk, d.likedSongs.length]));
  });
  await part('Library tab: nothing answers', async () => {
    const world = { pages: 1, hang: new Set(['/me/playlists', '/me/tracks', '/me/albums', '/me/following', '/me/player/recently-played']) };
    const t = libraryCard(world, { libraryListMs: () => 300 });
    await t.look();
    const t0 = Date.now();
    const d = await t.library();
    check('library API, nothing answers: it ends as a failure the card names ("timeout": Try again), within the lists\' time, never "Loading…" for ever', Date.now() - t0 < 2500 && d.libraryOk === false && d.libraryWhy === 'timeout' && d.libraryPending === false, JSON.stringify([Date.now() - t0, d.libraryOk, d.libraryWhy, d.libraryPending]));
    // Try again after the API is back reads it again
    world.hang = new Set();
    const d2 = await t.library();
    check('library API: …and Try again, with the API answering again, shows the rows', d2.libraryOk === true && d2.playlists.length === 50, JSON.stringify([d2.libraryOk, d2.playlists.length]));
  });
  // ---- the engine card with a connected account: the API's library; when the API hangs, the page's own library (no waiting on both) ----
  await part('Library tab: the player page when the API hangs', async () => {
    const asked = [];
    const pageRows = [{ id: 'PAGEPLAYLIST', kind: 'playlist', title: 'From the page' }];
    const engine = { read: async () => ({ mode: 'status', state: 'playing', title: 'Night Shift', artist: 'Ann', album: 'Quiet Hours', progressMs: 0, durationMs: 200000, at: Date.now(), source: 'engine', kind: 'track', reason: '', art: '', signedIn: true, recent: [], likedSongs: [], playlists: pageRows, albums: [], artists: [], libraryOk: true, libraryWhy: '', libraryPending: false, libraryEmpty: false }), command: (n, a) => { asked.push(`${n}:${a}`); return true; }, refreshLists: () => {}, control: async () => true };
    const world = { pages: 1, hang: new Set(['/me/playlists']) };
    const t = libraryCard(world, { mode: 'status', engine, libraryListMs: () => 300 });
    await t.look();
    const t0 = Date.now();
    await t.act({ do: 'etab', arg: 'library', force: true });
    const d = await t.look();
    check('engine card + connected account, the API list hangs: the page\'s own library is asked and shown, within the list\'s time', Date.now() - t0 < 2500 && asked.includes('tab:library') && d.playlists.length === 1 && d.playlists[0].id === 'PAGEPLAYLIST', JSON.stringify([Date.now() - t0, asked, d.playlists.map((p) => p.id)]));
  });
  // ---- pictures: the library rows ask for theirs; artists, playlists (no width) and covers all come as small data: URLs ----
  await part('Library tab: pictures', async () => {
    const world = {};
    const t = libraryCard(world);
    await t.look();
    let d = await t.library();
    check('library: rows start without a picture (the card asks for the ones on screen)', d.playlists.every((r) => !r.thumb) && !t.api.log.some((l) => l.startsWith('IMG')), '');
    d = await t.act({ do: 'ethumb', ids: ['PL1', 'PL2', 'FAR1', 'SAL0', 'LK1'] });
    check('library pictures: a playlist (width unknown, 300 px), a followed artist (160 px), a saved album and a liked song each get a small picture the card draws', small(d.playlists.find((r) => r.id === 'PL1')) && small(d.artists[0]) && small(d.albums[0]) && small(d.likedSongs[0]), JSON.stringify([d.playlists[1]?.thumb?.length, d.artists[0]?.thumb?.length, d.albums[0]?.thumb?.length, d.likedSongs[0]?.thumb?.length]));
    check('library pictures: a playlist with no pictures at all (images: null) has none, and nothing breaks', d.playlists[0].id === 'PL0' && !d.playlists[0].thumb, '');
    // read again: the rows keep the pictures they had
    d = await t.library();
    check('library pictures: reading the library again keeps the pictures', small(d.playlists.find((r) => r.id === 'PL1')), '');
  });
}

async function queue() {
  // ---- the queue: the request, the notice, no device, an expired token ----
  await part('Queue: the request and its message', async () => {
    const world = { devices: [] };
    const t = libraryCard(world);
    await t.look();
    await press(t, { do: 'playlater', kind: 'song', item: 'S9' });
    check('queue: POST /me/player/queue with the song uri, and the card says Added', t.api.log.includes('POST /me/player/queue?uri=spotify%3Atrack%3AS9') && /Added to the queue/.test(notice(t)), JSON.stringify(t.api.log.slice(-2)));
    world.noDevice = true;
    await press(t, { do: 'playlater', kind: 'song', item: 'S10' });
    check('queue, no active device and none to wake: the message says to open Spotify on a device and play something', /No active Spotify device\. Open Spotify on a phone, computer or speaker/.test(notice(t)), notice(t));
    world.devices = [{ id: 'd1abc', name: 'This PC', type: 'Computer', is_active: false, is_restricted: false }];
    await press(t, { do: 'playlater', kind: 'song', item: 'S11' });
    check('queue, no active device but the account has one: it is woken (PUT /me/player) and the song is queued there', world.woken === true && (world.queued || []).includes('spotify:track:S11') && /Added to the queue/.test(notice(t)), JSON.stringify([world.woken, world.queued, notice(t)]));
  });
  // ---- what the page is shown: a failure replaces the last success's note, and survives the next look at the player ----
  await part('Queue: what the page shows', async () => {
    const world = { devices: [] };
    const t = libraryCard(world);
    await t.look();
    const pageNote = () => (t.w.forPage().find((c) => c.id === t.id).data || {}).notice || '';
    await t.act({ do: 'playlater', kind: 'song', item: 'S30' });
    check('queue, on the page: the card says "Added to the queue."', /Added to the queue/.test(pageNote()), pageNote());
    world.noDevice = true;
    await t.act({ do: 'playlater', kind: 'song', item: 'S31' });
    check('queue, on the page: a failed press shows ITS message, not the previous press note', /No active Spotify device/.test(pageNote()) && !/Added/.test(pageNote()), pageNote());
    await t.look(); // (the next look at the player replaces the card's data)
    check('queue, on the page: ...and the message is still there after the next look at the player', /No active Spotify device/.test(pageNote()), pageNote());
  });
  await part('Queue: an expired token', async () => {
    const world = { expiredToken: true };
    const t = libraryCard(world);
    await t.look();
    await press(t, { do: 'playlater', kind: 'song', item: 'S12' });
    check('queue: an expired token (401) is refreshed and the song is queued', (world.queued || []).includes('spotify:track:S12') && world.tokenCalls >= 2, JSON.stringify([world.queued, world.tokenCalls]));
  });
  // ---- the Play-as-Lumen card with the account connected: the Web API queues it; when it can't, the player's page does ----
  await part('Queue: Play as Lumen', async () => {
    const asked = [];
    const engine = {
      read: async () => ({ mode: 'status', state: 'playing', title: 'Night Shift', artist: 'Ann', album: 'Quiet Hours', progressMs: 0, durationMs: 200000, at: Date.now(), source: 'engine', kind: 'track', reason: '', art: '', signedIn: true, results: [], recent: [], playlists: [], queue: { items: [] } }),
      playLater: (kind, id) => { asked.push(`${kind}:${id}`); return true; },
      warm: () => {}, refreshLists: () => {}, command: () => true,
    };
    const world = { devices: [] };
    const t = libraryCard(world, { mode: 'status', engine });
    await t.look();
    await press(t, { do: 'playlater', kind: 'song', item: 'S20' });
    check('Play as Lumen + connected account: Add to queue goes through the Web API (the page is not asked), and says Added', (world.queued || []).includes('spotify:track:S20') && asked.length === 0 && /Added to the queue/.test(notice(t)), JSON.stringify([world.queued, asked]));
    world.noDevice = true;
    await press(t, { do: 'playlater', kind: 'song', item: 'S21' });
    check('Play as Lumen: when the Web API can\'t queue it (no active device), the player\'s own page does', asked.join() === 'song:S21', JSON.stringify(asked));
  });
}

// ---------------------------------------------------------------------------------------------------- the lists like Spotify's

function listsAccount({ p, u, method, off, opts, world }) {
  if (p === '/me') return reply(200, { id: 'ME1', display_name: 'Me' });
  if (p === '/me/playlists') {
    const all = [...Array.from({ length: 128 }, (_, i) => playlist(`P${i}`, `Playlist ${i}`, i % 10 === 0 ? 'spotify' : 'me')), playlist('BIG', 'The big one', 'me', 260), playlist('EMPTY', 'Empty', 'me', 0)];
    const items = all.slice(off, off + 50);
    return reply(200, { items, total: all.length, next: off + 50 < all.length ? `https://api.spotify.com/v1/me/playlists?offset=${off + 50}&limit=50` : null });
  }
  if (p === '/me/albums') return reply(200, { items: [{ album: { id: 'AL1', type: 'album', name: 'Saved One', artists: [{ name: 'Ann' }], release_date: '2020-01-01', total_tracks: 3, images: img('al1') } }], total: 1, next: null });
  if (p === '/me/following') return reply(200, { artists: { items: [{ id: 'AR1', type: 'artist', name: 'Followed', images: img('ar1', [640, 320, 160]) }], total: 1, next: null } });
  if (p === '/me/tracks') {
    const limit = Number(u.searchParams.get('limit') || 20);
    return reply(200, { items: Array.from({ length: Math.max(0, Math.min(limit, 120 - off)) }, (_, i) => ({ added_at: 'x', track: track(1000 + off + i) })), total: 120, next: null });
  }
  if (p === '/playlists/BIG/items') {
    const total = 260;
    const items = Array.from({ length: Math.max(0, Math.min(50, total - off)) }, (_, i) => { const n = off + i; return n === 3 ? { item: { id: null, type: 'track', name: 'A local file', is_local: true, artists: [], album: {} } } : n === 5 ? { item: { id: 'EP1', type: 'episode', name: 'An episode' } } : { item: track(n) }; });
    return reply(200, { items, total, next: null });
  }
  if (p === '/playlists/EMPTY/items') return reply(200, { items: [], total: 0 });
  if (p === '/albums/AL1/tracks') return reply(200, { items: [1, 2, 3].map((n) => ({ id: `AT${n}`, type: 'track', name: `Album song ${n}`, duration_ms: 1000, artists: [{ name: 'Ann' }] })), total: 3, next: null });
  if (p === '/artists/AR1/albums') return reply(200, { items: [{ id: 'AL9', type: 'album', name: 'Newest', artists: [{ name: 'Followed' }], release_date: '2025-05-05', total_tracks: 9, images: img('al9') }] });
  if (p === '/artists/AR1/top-tracks') return world.topBlocked ? reply(403, { error: { status: 403, message: 'Forbidden' } }) : reply(200, { tracks: [track(77)] });
  if (p === '/me/player/devices') return reply(200, { devices: world.devices || [] });
  if (p === '/me/player' && method === 'PUT') { world.woken = true; return reply(204); }
  if (p === '/me/player/shuffle') return reply(204);
  if (p === '/me/player/play') {
    const body = JSON.parse(opts.body || '{}');
    if (world.noDevice && !world.woken) return reply(404, { error: { status: 404, reason: 'NO_ACTIVE_DEVICE', message: 'No active device' } });
    if (world.noCollection && /:collection$/.test(body.context_uri || '')) return reply(400, { error: { status: 400, message: 'Invalid context uri' } });
    world.plays = (world.plays || []).concat(JSON.stringify(body));
    return reply(204);
  }
  if (p === '/me/player/queue') { world.queued = (world.queued || []).concat(u.searchParams.get('uri')); return reply(204); }
  if (p === '/me/player') return reply(204);
  return null;
}
const listsCard = (world, opts) => spotifyCard(world, listsAccount, { image: SMALL, t: (key) => (key === 'spotify.library.liked' ? 'Liked Songs (en.json)' : key), ...opts });

async function lists() {
  await part('Lists: every list, opened, played', async () => {
    const world = {};
    const t = listsCard(world);
    const d0 = await t.look();
    check('library v2: the card says it has the new Library (libV2) and its words come from locales (spotify.library.*)', d0.libV2 === true && d0.libText.liked === 'Liked Songs (en.json)' && d0.libText.chipPlaylists === 'Playlists', JSON.stringify([d0.libV2, d0.libText && d0.libText.liked]));
    check('library v2: nothing is read until the Library is asked for', !t.api.log.some((l) => /\/me\/playlists/.test(l)) && !d0.lib2, JSON.stringify(t.api.log));
    let d = await t.act({ do: 'elib', arg: 'init' });
    check('library v2: the first page of playlists (50) and Liked Songs\' count (120) come first', d.lib2.lists.playlists.items.length === 50 && d.lib2.lists.playlists.done === false && d.lib2.likedTotal === 120, JSON.stringify([d.lib2.lists.playlists.items.length, d.lib2.likedTotal]));
    for (let i = 0; i < 6 && !d.lib2.lists.playlists.done; i++) d = await t.act({ do: 'elib', arg: 'playlists', more: true });
    const pl = d.lib2.lists.playlists;
    check('library v2: ALL the playlists load across pages (130, no two-page cap), each once, owned and followed alike', pl.items.length === 130 && pl.done === true && new Set(pl.items.map((r) => r.id)).size === 130 && pl.items.some((r) => r.ownerId === 'spotify'), `${pl.items.length} done=${pl.done}`);
    check('library v2: a playlist row has its name, owner and song count', pl.items.find((r) => r.id === 'BIG').sub === 'me' && pl.items.find((r) => r.id === 'BIG').count === 260 && pl.items.find((r) => r.id === 'EMPTY').count === 0, JSON.stringify(pl.items.find((r) => r.id === 'BIG')));
    const pageReads = t.api.log.filter((l) => l.startsWith('GET /me/playlists')).length;
    await t.act({ do: 'elib', arg: 'playlists', more: true });
    check('library v2: a finished list is not read again', t.api.log.filter((l) => l.startsWith('GET /me/playlists')).length === pageReads && pageReads === 3, String(pageReads));
    await t.act({ do: 'elib', arg: 'albums' });
    d = await t.act({ do: 'elib', arg: 'artists' });
    check('library v2: saved albums and followed artists are their own lists (the chips)', d.lib2.lists.albums.items[0].id === 'AL1' && d.lib2.lists.albums.items[0].count === 3 && d.lib2.lists.artists.items[0].id === 'AR1', JSON.stringify([d.lib2.lists.albums.items.length, d.lib2.lists.artists.items.length]));

    // pictures: asked for lazily, small
    check('library v2: no picture is fetched until the card asks for the rows on screen', !t.api.log.some((l) => l.startsWith('IMG')), '');
    d = await t.act({ do: 'ethumb', ids: ['P1', 'P2', 'AL1', 'AR1'] });
    check('library v2: the rows asked for get a small picture (a playlist, an album, an artist)', [d.lib2.lists.playlists.items.find((r) => r.id === 'P1'), d.lib2.lists.albums.items[0], d.lib2.lists.artists.items[0]].every(small) && t.api.log.filter((l) => l.startsWith('IMG')).length === 4, t.api.log.filter((l) => l.startsWith('IMG')).join());

    { const dd = await t.look(); check('library v2: the Library state survives the next look at the player (the poll after a press)', Boolean(dd.lib2) && dd.lib2.lists.playlists.items.length === 130, JSON.stringify(Object.keys(dd))); }
    // a big playlist, a page at a time
    d = await t.act({ do: 'edetail', kind: 'playlist', item: 'BIG' });
    let det = d.lib2.detail;
    check('opened playlist: the first page of songs (50) with the header facts, more to come', det.kind === 'playlist' && det.id === 'BIG' && det.title === 'The big one' && det.sub === 'me' && det.count === 260 && det.total === 260 && det.items.length === 48 && det.done === false, JSON.stringify([det.title, det.total, det.items.length, det.done]));
    check('opened playlist: a local file and an episode are skipped but still count: song 4 sits at place 4 and the song after the episode at place 6', det.items[2].title === 'Song 2' && det.items[3].pos === 4 && det.items[3].title === 'Song 4' && det.items[4].pos === 6, JSON.stringify(det.items.slice(0, 6).map((r) => [r.pos, r.title])));
    for (let i = 0; i < 8 && !det.done; i++) { d = await t.act({ do: 'edetail', kind: 'playlist', item: 'BIG', more: true }); det = d.lib2.detail; }
    check('opened playlist: scrolling pages in the rest (260 places, 258 playable songs), each once, in order', det.done === true && det.items.length === 258 && det.items[det.items.length - 1].pos === 259 && new Set(det.items.map((r) => r.pos)).size === 258 && t.api.log.filter((l) => l.startsWith('GET /playlists/BIG/items')).length === 6, `${det.items.length} reads=${t.api.log.filter((l) => l.startsWith('GET /playlists/BIG/items')).length}`);
    const reads = t.api.log.length;
    await t.act({ do: 'edetail', kind: 'playlist', item: 'BIG' });
    check('opened playlist: opened again within two minutes it is not read again (the back button costs nothing)', t.api.log.length === reads, '');
    d = await t.act({ do: 'ethumb', ids: ['T10', 'T11'] });
    check('opened playlist: the songs on screen get their small pictures', d.lib2.detail.items.filter(small).length === 2, String(d.lib2.detail.items.filter(small).length));

    // playing inside the list
    await t.act({ do: 'eplay', kind: 'playlist', item: 'BIG', pos: 120, with: 'T120' });
    check('clicking song N plays it inside its playlist: PUT /me/player/play with context_uri and offset N, so the next songs continue from it', lastPlay(world).context_uri === 'spotify:playlist:BIG' && lastPlay(world).offset.position === 120, world.plays.join());
    await t.act({ do: 'eplay', kind: 'playlist', item: 'BIG', pos: 4, with: 'T4' });
    check('...the place is the entry\'s own (a skipped local file counts): song 4 plays at offset 4', lastPlay(world).offset.position === 4, world.plays.join());
    const before = world.plays.length;
    await t.act({ do: 'eplay', kind: 'playlist', item: 'BIG', pos: 120, with: 'T999' });
    check('...a row that is not the one the card showed is not played ("The list changed")', world.plays.length === before && /list changed/.test(t.data().notice || ''), JSON.stringify([world.plays.length, before, t.data().notice]));
    await t.act({ do: 'eplay', kind: 'playlist', item: 'BIG', shuffle: true });
    check('Play / Shuffle of the whole playlist: shuffle on, then the playlist from its start', t.api.log.includes('PUT /me/player/shuffle?state=true') && lastPlay(world).context_uri === 'spotify:playlist:BIG' && !('offset' in lastPlay(world)), world.plays.join());
    await t.act({ do: 'playlater', kind: 'song', item: 'T10' });
    check('a song of an opened list can be added to the queue', (world.queued || []).includes('spotify:track:T10'), JSON.stringify(world.queued));

    // Liked Songs
    d = await t.act({ do: 'edetail', kind: 'liked', item: 'liked' });
    det = d.lib2.detail;
    check('Liked Songs opens like a playlist: its 120 songs (the card names it from its words), the first page of 50', det.kind === 'liked' && det.title === '' && det.total === 120 && det.items.length === 50 && det.done === false && det.items[0].title === 'Song 1000', JSON.stringify([det.title, det.total, det.items.length]));
    for (let i = 0; i < 4 && !det.done; i++) { d = await t.act({ do: 'edetail', kind: 'liked', item: 'liked', more: true }); det = d.lib2.detail; }
    check('Liked Songs: the rest pages in (120)', det.items.length === 120 && det.done === true, String(det.items.length));
    await t.act({ do: 'eplay', kind: 'liked', item: 'liked', pos: 7, with: 'T1007' });
    check('Liked Songs plays in its collection context: context_uri spotify:user:<id>:collection with offset 7', lastPlay(world).context_uri === 'spotify:user:ME1:collection' && lastPlay(world).offset.position === 7, world.plays.join());
    world.noCollection = true;
    await t.act({ do: 'eplay', kind: 'liked', item: 'liked', pos: 7, with: 'T1007' });
    const last = lastPlay(world);
    check('...and when Spotify refuses that context, the songs read so far play as a list from song 7', Array.isArray(last.uris) && last.uris[0] === 'spotify:track:T1007' && last.uris.length === 100 && last.offset.position === 0, JSON.stringify(last).slice(0, 160));
    world.noCollection = false;

    // album and artist
    d = await t.act({ do: 'edetail', kind: 'album', item: 'AL1' });
    check('an album opens with its songs (their own pictures are the album\'s) and plays inside it', d.lib2.detail.items.length === 3 && d.lib2.detail.items[1].title === 'Album song 2' && d.lib2.detail.title === 'Saved One', JSON.stringify(d.lib2.detail.items.map((r) => r.title)));
    await t.act({ do: 'eplay', kind: 'album', item: 'AL1', pos: 1, with: 'AT2' });
    check('...album song 2 plays at offset 1 of the album', lastPlay(world).context_uri === 'spotify:album:AL1' && lastPlay(world).offset.position === 1, world.plays.join());
    d = await t.act({ do: 'edetail', kind: 'artist', item: 'AR1' });
    check('an artist opens with its top songs and its albums', d.lib2.detail.sections.topOk === true && d.lib2.detail.sections.top[0].title === 'Song 77' && d.lib2.detail.sections.albums[0].id === 'AL9', JSON.stringify(d.lib2.detail.sections));
    world.topBlocked = true;
    d = await t.act({ do: 'edetail', kind: 'artist', item: 'AR1', force: true });
    check('an artist whose top songs Spotify does not give an app: the albums still show, and the card can say so (topOk false), nothing invented', d.lib2.detail.sections.topOk === false && d.lib2.detail.sections.top.length === 0 && d.lib2.detail.sections.albums.length === 1, JSON.stringify(d.lib2.detail.sections));
    await t.act({ do: 'eplay', kind: 'artist', item: 'AR1' });
    check('an artist plays by its context', lastPlay(world).context_uri === 'spotify:artist:AR1', world.plays.join());
  });
  await part('Lists: Play as Lumen, no active device', async () => {
    // no active device: a device the account has is woken; Play as Lumen waits for its own player
    const world = { noDevice: true, devices: [{ id: 'dev1', name: 'Web Player', type: 'Computer', is_active: false, is_restricted: false }] };
    let warmed = 0;
    const engine = idleEngine({ warm: () => { warmed++; } });
    const t = listsCard(world, { mode: 'status', engine });
    const d0 = await t.look();
    check('Play as Lumen + connected account: the card has the new Library (libV2) too', d0.libV2 === true, JSON.stringify(Object.keys(d0)));
    await t.act({ do: 'elib', arg: 'init' });
    await t.act({ do: 'edetail', kind: 'playlist', item: 'BIG' });
    await t.act({ do: 'eplay', kind: 'playlist', item: 'BIG', pos: 9, with: 'T9' });
    check('Play as Lumen: a song plays in its playlist on Lumen\'s own player (started, a device woken, context and offset sent)', warmed >= 1 && world.woken === true && lastPlay(world).offset.position === 9, JSON.stringify([warmed, world.woken, world.plays]));
  });
}

// ---------------------------------------------------------------------------------------------------- the songs of an opened playlist

function followAccount({ p, off, opts, world }) {
  if (p === '/me') return reply(200, { id: 'ME1' });
  if (p === '/me/tracks') return reply(200, { items: [], total: 0 });
  if (p === '/me/player/devices') return reply(200, { devices: [] });
  if (p === '/me/player') return reply(204);
  if (p === '/me/player/play') { world.plays = (world.plays || []).concat(opts.body); return reply(204); }
  if (p === '/me/playlists') {
    const all = [playlist('FOLLOW', 'Best of Fakemink', 'Sumi', 76), playlist('PAGED', 'Seventy-six', 'me', 76), playlist('MIXED', 'Mixed bag', 'me', 60), playlist('LATE', 'Page two fails', 'me', 120), playlist('THROWS', 'Odd answer', 'me', 5), playlist('STATUS', 'Status', 'Sumi', 9)];
    return reply(200, { items: all, total: all.length, next: null });
  }
  const m = /^\/playlists\/(\w+)\/items$/.exec(p);
  if (m) {
    const id = m[1];
    world.itemCalls = (world.itemCalls || 0) + 1;
    if (id === 'FOLLOW') return world.followStatus === 200 ? reply(200, { href: 'x', total: 76 }) : world.followStatus === 'empty' ? reply(200, { items: [], total: 76 }) : reply(world.followStatus || 403, { error: { status: world.followStatus || 403, message: 'Forbidden' } });
    if (id === 'PAGED') { // 76 songs: 50 then 26, a `next` on the first page; entry 7 has no song (removed), 9 is an episode, 11 a local file
      const items = Array.from({ length: Math.max(0, Math.min(50, 76 - off)) }, (_, i) => { const n = off + i; return n === 7 ? { item: null } : n === 9 ? { item: { id: 'EP1', type: 'episode', name: 'An episode' } } : n === 11 ? { item: { id: null, type: 'track', name: 'A local file', is_local: true, artists: [], album: {} } } : { item: track(n) }; });
      return reply(200, { items, total: 76, next: off + 50 < 76 ? `https://api.spotify.com/v1/playlists/PAGED/items?offset=${off + 50}&limit=50` : null });
    }
    if (id === 'MIXED') return reply(200, { items: [{ track: track(0) }, null, { item: undefined }, { item: { ...track(1), id: undefined } }, 'junk', { item: track(2) }], total: 6 }); // (older `track` key; nulls)
    if (id === 'LATE') return off === 0 ? reply(200, { items: Array.from({ length: 50 }, (_, i) => ({ item: track(i) })), total: 120 }) : reply(503, 'busy');
    if (id === 'THROWS') return new Response('<html>not json</html>', { status: 200 });
    if (id === 'STATUS') return world.status === 'offline' ? Promise.reject(new Error('connect ECONNREFUSED')) : reply(world.status || 500, { error: { status: world.status || 500, message: 'x' } });
  }
  return null;
}
const followCard = (world, opts) => spotifyCard(world, followAccount, { mode: 'status', image: Buffer.alloc(10), resizeThumb: () => null, t: (k) => k, ...opts });
const engineOf = (readItem) => idleEngine(readItem ? { readItem } : {});
const pageRows = (n) => Array.from({ length: n }, (_, i) => ({ id: `P${i}`, kind: 'song', title: `Page song ${i}`, sub: `Artist ${i}`, album: 'Alb', ms: 1000 * (i + 1), art: `https://i.scdn.co/image/p${i}` }));

async function openedPlaylist() {
  // ---- the cause: a followed playlist, 403 ----
  await part('Playlist: followed, its songs refused (403)', async () => {
    const reads = [];
    const world = {};
    const t = followCard(world, { engine: engineOf(async (kind, id) => { reads.push([kind, id]); return { ok: true, why: '', detail: '', title: 'Best of Fakemink', items: pageRows(76), partial: false }; }) });
    await t.act({ do: 'elib', arg: 'init' });
    let d = await t.act({ do: 'edetail', kind: 'playlist', item: 'FOLLOW' });
    let det = d.lib2.detail;
    check('followed playlist (Web API 403 for its songs): the songs are read from the player\'s page of it, all 76, in order, nothing failed', det.ok === true && det.why === '' && det.items.length === 76 && det.items[0].title === 'Page song 0' && det.items[75].pos === 75 && det.done === true && det.truncated === false, JSON.stringify([det.ok, det.why, det.items.length, det.done]));
    check('...the header facts stay what the library said (by Sumi, 76 songs) and the page was asked for that playlist only', det.sub === 'Sumi' && det.count === 76 && det.total === 76 && JSON.stringify(reads) === JSON.stringify([['playlist', 'FOLLOW']]), JSON.stringify([det.sub, det.total, reads]));
    check('...the 403 and the fallback are logged with the [spotify] prefix, with the cause', logged.some((l) => l.startsWith('[spotify] playlist FOLLOW:') && /answered 403/.test(l) && /player's page/.test(l)), logged.join(' | '));
    check('...the rows have pictures to ask for (the page\'s own addresses) and no field the card should not get', det.items.every((r) => !('images' in r)) && det.items[3].album === 'Alb' && det.items[3].ms === 4000, JSON.stringify(det.items[3]));
    const calls = t.api.log.length;
    await t.act({ do: 'edetail', kind: 'playlist', item: 'FOLLOW' });
    check('...opened again within two minutes it is not read again (neither the Web API nor the page)', t.api.log.length === calls && reads.length === 1, '');
    await t.act({ do: 'eplay', kind: 'playlist', item: 'FOLLOW', pos: 3, with: 'P3' });
    check('...Play works, and a song of such a list starts at that song (its uri), since the places on the page may not be Spotify own', Boolean(world.plays) && world.plays.length === 1 && world.plays[0] === '{"context_uri":"spotify:playlist:FOLLOW","offset":{"uri":"spotify:track:P3"}}', JSON.stringify(world.plays));
    check('playContext with a song starts the context at that song\'s uri; with a place at the place; with neither at the start', JSON.stringify(SV.PLAYER.playContext('playlist', 'PL', 3, 'P3')[2]) === '{"context_uri":"spotify:playlist:PL","offset":{"uri":"spotify:track:P3"}}' && JSON.stringify(SV.PLAYER.playContext('playlist', 'PL', 3)[2]) === '{"context_uri":"spotify:playlist:PL","offset":{"position":3}}' && JSON.stringify(SV.PLAYER.playContext('playlist', 'PL')[2]) === '{"context_uri":"spotify:playlist:PL"}' , '');
  });
  // 200 without `items` (Spotify leaving the songs out), or total > 0 and an empty first page: the same fallback
  for (const [label, status] of [['an answer with no `items` list', 200], ['an empty first page for a playlist with songs', 'empty']]) await part(`Playlist: followed, ${label}`, async () => {
    const world = { followStatus: status };
    const t = followCard(world, { engine: engineOf(async () => ({ ok: true, items: pageRows(3), partial: false })) });
    await t.act({ do: 'elib', arg: 'init' });
    const det = (await t.act({ do: 'edetail', kind: 'playlist', item: 'FOLLOW' })).lib2.detail;
    check(`followed playlist, Web API sends ${label}: the player's page is used`, det.ok === true && det.items.length === 3, JSON.stringify([det.ok, det.why, det.items.length]));
  });
  await part('Playlist: 404 from the Web API', async () => {
    const world = { followStatus: 404 };
    const t = followCard(world, { engine: engineOf(async () => ({ ok: true, items: pageRows(2), partial: false })) });
    await t.act({ do: 'elib', arg: 'init' });
    const det = (await t.act({ do: 'edetail', kind: 'playlist', item: 'FOLLOW' })).lib2.detail;
    check('a playlist the Web API answers 404 for (Spotify\'s own mixes) is read from the page too', det.ok === true && det.items.length === 2, JSON.stringify([det.ok, det.why]));
  });
  await part('Playlist: a page read that ran out of time', async () => {
    // a partial page read (too slow to finish) shows what it got and says so
    const t = followCard({}, { engine: engineOf(async () => ({ ok: true, items: pageRows(40), partial: true })) });
    await t.act({ do: 'elib', arg: 'init' });
    const det = (await t.act({ do: 'edetail', kind: 'playlist', item: 'FOLLOW' })).lib2.detail;
    check('a page read that ran out of time keeps its 40 songs and marks the list as cut (the card says "Showing the first 40 songs")', det.ok === true && det.items.length === 40 && det.truncated === true && det.done === true, JSON.stringify([det.ok, det.items.length, det.truncated]));
  });

  // ---- the cause, said: each failure of the page and of the API ----
  const why = async (readItem, world = {}, item = 'FOLLOW') => {
    logged = [];
    const t = followCard(world, readItem === null ? { engine: null, mode: 'api' } : { engine: engineOf(readItem) });
    await t.act({ do: 'elib', arg: 'init' });
    const det = (await t.act({ do: 'edetail', kind: 'playlist', item })).lib2.detail;
    return { det, t };
  };
  for (const [pageWhy, expect] of [['signedOut', 'signedOut'], ['noPlayer', 'changed'], ['page', 'changed'], ['timeout', 'slow'], ['missing', 'missing'], ['noPanel', 'changed']]) await part(`Playlist: the page says ${pageWhy}`, async () => {
    const { det } = await why(async () => ({ ok: false, why: pageWhy, detail: 'path /playlist/FOLLOW, 0 song rows', items: [] }));
    check(`player page says ${pageWhy}: the card says ${expect} (not one general failure), and the log has both the API's and the page's side`, det.ok === false && det.why === expect && det.done === true && logged.some((l) => l.startsWith('[spotify] library playlist FOLLOW:') && l.includes(`${expect} (`) && /answered 403/.test(l) && l.includes(pageWhy)), JSON.stringify([det.ok, det.why, logged.at(-1)]));
  });
  await part('Playlist: the page read throws', async () => {
    const { det } = await why(async () => { throw new Error('the page went away'); });
    check('a page read that throws is a failure with a cause (changed), never a card stuck loading', det.ok === false && det.why === 'changed' && det.loading === false, JSON.stringify([det.ok, det.why, det.loading]));
  });
  await part('Playlist: no player page to fall back on', async () => {
    const { det } = await why(null);
    check('a card with no player page to fall back on (Web API only): a followed playlist says forbidden ("Spotify doesn\'t share these songs with apps"), not a general failure', det.ok === false && det.why === 'forbidden', JSON.stringify([det.ok, det.why]));
  });
  for (const [status, expect] of [[429, 'rate'], [500, 'page'], [503, 'page'], ['offline', 'offline'], [401, 'scope']]) await part(`Playlist: the Web API says ${status}`, async () => {
    const { det } = await why(async () => { throw new Error('the page must not be asked for this'); }, { status }, 'STATUS');
    check(`Web API ${status}: the cause is ${expect}${status === 429 || status === 500 || status === 503 || status === 'offline' ? ' and the player page is not asked (it is a problem of the moment, not of this playlist)' : ''}`, det.ok === false && det.why === expect && !logged.some((l) => /player's page instead/.test(l)), JSON.stringify([det.ok, det.why]));
  });
  await part('Playlist: failureWhy', async () => {
    check('SV.failureWhy: scope, forbidden, missing, rate, big, offline, page, and nothing for an ok answer', SV.failureWhy({ ok: false, status: 403, body: '{"error":{"status":403,"message":"Insufficient client scope"}}' }) === 'scope' && SV.failureWhy({ ok: false, status: 403, body: '{"error":{"message":"Forbidden"}}' }) === 'forbidden' && SV.failureWhy({ ok: false, status: 404, body: '' }) === 'missing' && SV.failureWhy({ ok: false, status: 429, body: '' }) === 'rate' && SV.failureWhy({ ok: false, status: 200, error: { why: 'big' } }) === 'big' && SV.failureWhy({ ok: false, status: 0 }) === 'offline' && SV.failureWhy({ ok: false, status: 418 }) === 'page' && SV.failureWhy({ ok: true, status: 200 }) === '', '');
  });

  // ---- Try again really asks again ----
  await part('Playlist: Try again', async () => {
    let pageCalls = 0;
    let answer = { ok: false, why: 'timeout', detail: 'slow', items: [] };
    const world = {};
    const t = followCard(world, { engine: engineOf(async () => { pageCalls++; return answer; }) });
    await t.act({ do: 'elib', arg: 'init' });
    let det = (await t.act({ do: 'edetail', kind: 'playlist', item: 'FOLLOW' })).lib2.detail;
    check('Try again (setup): the first open failed as slow', det.ok === false && det.why === 'slow' && pageCalls === 1 && world.itemCalls === 1, JSON.stringify([det.why, pageCalls, world.itemCalls]));
    det = (await t.act({ do: 'edetail', kind: 'playlist', item: 'FOLLOW', force: true })).lib2.detail;
    check('Try again asks the Web API and the page again (a failure is never cached, force or not)', det.why === 'slow' && pageCalls === 2 && world.itemCalls === 2, JSON.stringify([pageCalls, world.itemCalls]));
    await t.act({ do: 'edetail', kind: 'playlist', item: 'FOLLOW' });
    check('...and opening the playlist again without force asks again too (only a good read is kept)', pageCalls === 3 && world.itemCalls === 3, JSON.stringify([pageCalls, world.itemCalls]));
    answer = { ok: true, items: pageRows(5), partial: false };
    det = (await t.act({ do: 'edetail', kind: 'playlist', item: 'FOLLOW', force: true })).lib2.detail;
    check('...and when the page then answers, the songs replace the failure', det.ok === true && det.why === '' && det.items.length === 5 && det.loading === false, JSON.stringify([det.ok, det.why, det.items.length]));
  });

  // ---- paging, null entries, episodes, local files ----
  await part('Playlist: paging and entries that are not songs', async () => {
    const world = {};
    const t = followCard(world, { engine: engineOf(async () => { throw new Error('not for a playlist the API can read'); }) });
    await t.act({ do: 'elib', arg: 'init' });
    let det = (await t.act({ do: 'edetail', kind: 'playlist', item: 'PAGED' })).lib2.detail;
    check('76 songs: the first page is 50 entries (47 songs: a removed entry, an episode and a local file are skipped) with more to come', det.ok === true && det.items.length === 47 && det.done === false && det.total === 76, JSON.stringify([det.items.length, det.done, det.total]));
    for (let i = 0; i < 3 && !det.done; i++) det = (await t.act({ do: 'edetail', kind: 'playlist', item: 'PAGED', more: true })).lib2.detail;
    check('...the second page (26 entries) completes it: 73 songs, each once, in order, the entries that are not songs keep their places (song 8 is at place 8, 10 at 10)', det.done === true && det.items.length === 73 && det.items[6].pos === 6 && det.items[7].pos === 8 && det.items[8].pos === 10 && det.items[9].pos === 12 && det.items.at(-1).pos === 75 && new Set(det.items.map((r) => r.pos)).size === 73 && world.itemCalls === 2, JSON.stringify([det.items.length, det.items.slice(6, 10).map((r) => r.pos), world.itemCalls]));
    check('...reading it never asked the player\'s page and logged nothing', !logged.some((l) => /PAGED/.test(l)), logged.join('|'));
    det = (await t.act({ do: 'edetail', kind: 'playlist', item: 'MIXED' })).lib2.detail;
    check('nulls, junk, a song without an id and the older `track` key in one page: the readable songs show (3 of 6 places), nothing throws, nothing fails', det.ok === true && det.items.map((r) => r.id).join() === 'T0,T2' && det.items[1].pos === 5 && det.done === true, JSON.stringify(det.items.map((r) => [r.id, r.pos])));
    det = (await t.act({ do: 'edetail', kind: 'playlist', item: 'LATE' })).lib2.detail;
    check('page one of two read (50 songs of 120)', det.ok === true && det.items.length === 50 && det.done === false, JSON.stringify([det.ok, det.items.length]));
    logged = [];
    det = (await t.act({ do: 'edetail', kind: 'playlist', item: 'LATE', more: true })).lib2.detail;
    check('the second page failing (503) keeps the 50 songs read, marks the list cut, and logs the cause — it does not blank the list with "Couldn\'t read"', det.ok === true && det.items.length === 50 && det.done === true && det.truncated === true && logged.some((l) => l.startsWith('[spotify] library playlist LATE') && /503/.test(l)), JSON.stringify([det.ok, det.items.length, det.truncated, logged]));
    det = (await t.act({ do: 'edetail', kind: 'playlist', item: 'THROWS' })).lib2.detail;
    check('an answer that is not JSON at all is a failure with a cause (not usable, so the player page is tried; here it throws: changed), logged, and the card is not left loading', det.ok === false && det.why === 'changed' && det.loading === false && det.done === true && logged.some((l) => /THROWS/.test(l)), JSON.stringify([det.ok, det.why, det.loading]));
  });
  // ---- a throw while reading never leaves the card loading ----
  await part('Playlist: a throw while reading', async () => {
    const t = followCard({}, { engine: engineOf(null) });
    await t.act({ do: 'elib', arg: 'init' });
    const real = SV.normalizeTrackPage;
    SV.normalizeTrackPage = () => { throw new Error('boom'); };
    let det;
    try { det = (await t.act({ do: 'edetail', kind: 'playlist', item: 'PAGED' })).lib2.detail; } finally { SV.normalizeTrackPage = real; }
    check('a throw while reading the songs ends as a failure (not "loading" for ever), logged with [spotify]', det.ok === false && det.loading === false && logged.some((l) => l.startsWith('[spotify] library playlist PAGED') && /boom/.test(l)), JSON.stringify([det.ok, det.loading, logged.at(-1)]));
    det = (await t.act({ do: 'edetail', kind: 'playlist', item: 'PAGED', force: true })).lib2.detail;
    check('...and Try again then works', det.ok === true && det.items.length === 47, JSON.stringify([det.ok, det.items.length]));
  });
}

(async () => {
  await libraryTab();
  await queue();
  await lists();
  await openedPlaylist();
  finish();
})();
