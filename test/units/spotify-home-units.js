// The Spotify card's Home tab (features/spotify-api-card.js loadShelf, features/spotify-recs.js, features/spotify-view.js, features/widgets.js) against a stand-in Web API
// (test/helpers/_spotify-api.js).
// Your own shelves (quick picks, jump back in, made for you, recently played, top songs, top artists, new releases, your playlists, albums, followed artists): each is read
// when asked for, once per source (shared and cached for a minute), and has covers as small data: URLs; "made for you" is the account's Spotify-owned Daily Mix / Discover
// Weekly style playlists only; a missing scope marks that shelf (and only it); a shelf the API refuses is left out; a tile plays and a song queues through the same calls as
// the rest of the card; the Play-as-Lumen card shows Home only when the account is connected.
// The suggestion shelves, with a Web API that either REFUSES the endpoints Spotify closed to newer apps (GET /recommendations, /artists/{id}/related-artists,
// /artists/{id}/top-tracks: 403 / 404) or ALLOWS them (an app with extended access): each is probed once per session; allowed, its answer is the shelf; refused, the shelves are
// built from endpoints that still work (the newest albums and singles of your artists, genre searches, top songs you have not saved) and say what they are built from; no item
// repeats across the suggestion shelves or is one already on the library shelves; the artists and genres taken rotate daily; tiles play and queue.
'use strict';
const SV = require('../../src/features/spotify-view');
const { reply, SMALL, img, mosaic, small, idleEngine, spotifyCard } = require('../helpers/_spotify-api');
const { check, part, finish } = require('../helpers/_checks')();

const DAY = 86400e3;
const album = (n) => ({ id: `AL${n}`, type: 'album', name: `Album ${n}`, artists: [{ name: 'Ann' }], release_date: '2024-01-01', images: img(`al${n}`) });
const track = (n, al = n) => ({ id: `T${n}`, type: 'track', name: `Song ${n}`, duration_ms: 1000, artists: [{ name: 'Ann' }], album: album(al) });
const playlist = (id, name, owner = 'someone') => ({ id, type: 'playlist', name, owner: { id: owner, display_name: owner }, images: mosaic(id) });
const artist = (id, name, genres = []) => ({ id, type: 'artist', name, genres, images: img(`a${id}`, [640, 320, 160]) });
const keys = (s) => (s ? s.items.map((i) => `${i.kind}:${i.id}`) : []);

// ---------------------------------------------------------------------------------------------------- your own shelves

function homeAccount({ p, u, method, opts, world }) {
  if (p === '/me/player/recently-played') {
    // 8 plays: songs 1..8 from albums 1..4 (two songs each), the first four from playlist PLMIX1 / album context
    const items = Array.from({ length: 8 }, (_, i) => ({ track: track(i + 1, Math.floor(i / 2) + 1), played_at: 'x', context: i < 4 ? { type: 'playlist', uri: 'spotify:playlist:PLMIX1' } : { type: 'album', uri: `spotify:album:AL${Math.floor(i / 2) + 1}` } }));
    items.push({ track: track(1, 1), played_at: 'x', context: { type: 'artist', uri: 'spotify:artist:AR1' } }); // (song 1 again: shown once)
    return reply(200, { items });
  }
  if (p === '/me/playlists') return reply(200, { items: [playlist('PLMIX1', 'Daily Mix 1', 'spotify'), playlist('PLDW', 'Discover Weekly', 'spotify'), playlist('PLHITS', 'Today’s Top Hits', 'spotify'), playlist('PLMINE', 'Road trip', 'me'), playlist('PLFRIEND', 'Daily Mix 2', 'someone')], next: null });
  if (p === '/me/albums') return reply(200, { items: [{ album: album(7) }, { album: album(8) }], next: null });
  if (p === '/me/following') return reply(200, { artists: { items: [{ id: 'AR1', type: 'artist', name: 'Followed', images: img('ar1', [640, 320, 160]) }], next: null } });
  if (p === '/me/top/artists') return reply(200, { items: [{ id: 'AR2', type: 'artist', name: 'Top Artist', images: img('ar2', [640, 320, 160]) }] });
  if (p === '/me/top/tracks') return reply(200, { items: [track(21), track(22)] });
  if (p === '/browse/new-releases') return reply(200, { albums: { items: [album(31), album(32), album(33)] } });
  if (p === '/me/player/devices') return reply(200, { devices: [] });
  if (p === '/me/player') return reply(204);
  if (p === '/me/player/play' || p === '/me/player/queue') { world.calls = (world.calls || []).concat(`${method} ${p}${u.search} ${opts.body || ''}`.trim()); return reply(204); }
  return null;
}
const homeCard = (world, opts = {}) => spotifyCard(world, homeAccount, { t: (key) => (key === 'spotify.home.made' ? 'Made for you (en.json)' : key), ...opts });

// ---------------------------------------------------------------------------------------------------- suggestions

const day = (now, ago) => new Date(now - ago * DAY).toISOString().slice(0, 10);
// (an album inside a song without its artists or its date: Spotify leaves them out in some answers)
const bareTrack = (n) => ({ ...track(n), album: { id: `AL${n}`, name: `Album ${n}`, images: img(`t${n}`) } });
const recsAccount = (clock) => ({ p, u, method, opts, world }) => {
  const now = clock.now;
  const closed = (name, status) => (world.allowed.has(name) ? null : reply(status, { error: { status, message: 'Forbidden' } }));
  if (p === '/me/top/artists') return reply(200, { items: [artist('A1', 'Top One', ['indie pop', 'dream pop']), artist('A2', 'Top Two', ['indie pop']), artist('A3', 'Top Three', ['shoegaze'])] });
  if (p === '/me/top/tracks') return reply(200, { items: [bareTrack(21), bareTrack(22)] });
  if (p === '/me/following') return reply(200, { artists: { items: [artist('F1', 'Followed One', ['folk'])], next: null } });
  if (p === '/me/playlists') return reply(200, { items: [{ id: 'PL1', type: 'playlist', name: 'Road trip', owner: { id: 'me', display_name: 'me' }, images: img('pl1') }], next: null });
  if (p === '/me/albums') return reply(200, { items: [{ album: { id: 'ALIB', type: 'album', name: 'Library album', artists: [{ name: 'Ann' }], release_date: day(now, 5), images: img('alib') } }], next: null });
  if (p === '/me/player/recently-played') return reply(200, { items: [{ track: bareTrack(31), context: null }] });
  if (p === '/recommendations') return closed('recs', 403) || reply(200, { tracks: [bareTrack(21), bareTrack(41), bareTrack(42), bareTrack(43)] }); // (21 is one of your top songs: not shown twice)
  if (/^\/artists\/[A-Za-z0-9]+\/related-artists$/.test(p)) return closed('related', 404) || reply(200, { artists: [artist('F1', 'Followed One'), artist('R1', 'Related One'), artist('R2', 'Related Two')] });
  if (/^\/artists\/[A-Za-z0-9]+\/top-tracks$/.test(p)) { const id = p.split('/')[2]; return closed('toptracks', 403) || reply(200, { tracks: [bareTrack(51 + id.length), bareTrack(61), bareTrack(62)] }); }
  if (/^\/artists\/[A-Za-z0-9]+\/albums$/.test(p)) {
    const id = p.split('/')[2];
    return reply(200, { items: [
      { id: `N${id}`, type: 'album', name: `New from ${id}`, artists: [{ name: id }], release_date: day(now, id === 'A1' ? 10 : id === 'A2' ? 3 : 40), images: img(`n${id}`) },
      { id: `O${id}`, type: 'album', name: `Old from ${id}`, artists: [{ name: id }], release_date: day(now, 900), images: img(`o${id}`) },
      { id: 'ALIB', type: 'album', name: 'Library album', artists: [{ name: id }], release_date: day(now, 5), images: img('alib') },
    ] });
  }
  if (p === '/me/library/contains') { const uris = (u.searchParams.get('uris') || '').split(','); return reply(200, uris.map((x) => /T61$/.test(x))); } // (song 61 is saved)
  if (p === '/search') {
    const q = u.searchParams.get('q') || '';
    world.searches.push(q + '|' + u.searchParams.get('type'));
    if (u.searchParams.get('type') === 'track') return reply(200, { tracks: { items: [bareTrack(71), bareTrack(72), bareTrack(61), bareTrack(21)] } });
    return reply(200, { artists: { items: [artist('A1', 'Top One'), artist('G1', 'Genre One'), artist('G2', 'Genre Two')] } });
  }
  if (p === '/me/player/play' || p === '/me/player/queue') { world.calls = (world.calls || []).concat(`${method} ${p}${u.search} ${opts.body || ''}`.trim()); return reply(204); }
  if (p === '/me/player') return reply(204);
  return null;
};
function recsCard(allowed, clock) {
  const world = { allowed: new Set(allowed), searches: [] };
  const t = spotifyCard(world, recsAccount(clock), { image: SMALL, now: () => clock.now });
  const all = async () => { for (const k of ['quick', 'jump', 'made', 'recommended', 'newfrom', 'recent', 'toptracks', 'topartists', 'moretop', 'related', 'genres', 'genreartists', 'new', 'playlists', 'albums', 'artists']) await t.shelf(k); return t.data().home.shelves; };
  return { ...t, world, all };
}
const REC_KEYS = ['recommended', 'related', 'newfrom', 'moretop', 'genres', 'genreartists'];
const NOON = Math.ceil(Date.UTC(2026, 9, 18) / DAY / 3) * 3 * DAY + 12 * 3600e3; // (a date whose day number is a multiple of 3: the first genre and artist)

(async () => {
  console.warn = () => {};
  await part('Home: your own shelves', async () => {
    const world = {};
    const t = homeCard(world);
    const first = await t.look();
    check('home: the card has the Home tab (can.home) and its words come from locales (spotify.home.*)', first.can.home === true && first.homeText.made === 'Made for you (en.json)' && first.homeText.jump === 'Jump back in', JSON.stringify(first.can));
    check('home: nothing is asked of Spotify until a shelf is (no home field yet)', !first.home && !t.api.log.some((l) => /recently-played\?limit=50|top|browse/.test(l)), '');

    const quick = await t.shelf('quick');
    check('home, quick picks: the albums of what was played recently, each once, six at most, with covers', quick.ok && quick.items.length === 4 && quick.items.map((i) => i.id).join() === 'AL1,AL2,AL3,AL4' && quick.items.every((i) => i.kind === 'album' && small(i)), JSON.stringify(quick.items.map((i) => [i.id, i.kind, Boolean(i.thumb)])));
    const jump = await t.shelf('jump');
    check('home, jump back in: the playlists, albums and artists those plays came from, named from your library', jump.ok && jump.items.map((i) => `${i.kind}:${i.id}`).join() === 'playlist:PLMIX1,artist:AR1' && jump.items.every(small), JSON.stringify(jump.items.map((i) => `${i.kind}:${i.id}`)));
    const recent = await t.shelf('recent');
    check('home, recently played: songs, each once (a song played twice is one tile), with covers', recent.ok && recent.items.length === 8 && new Set(recent.items.map((i) => i.id)).size === 8 && recent.items.every((i) => i.kind === 'song' && small(i)), JSON.stringify(recent.items.map((i) => i.id)));
    check('home: quick picks, jump back in and recently played share ONE recently-played request', t.api.log.filter((l) => l.includes('recently-played?limit=50')).length === 1, JSON.stringify(t.api.log.filter((l) => l.includes('recently-played'))));
    const made = await t.shelf('made');
    check('home, made for you: only Spotify-owned Daily Mix / Discover Weekly style playlists (not a friend\'s "Daily Mix 2", not Today\'s Top Hits, not your own)', made.ok && made.items.map((i) => i.id).join() === 'PLMIX1,PLDW' && made.items.every(small), JSON.stringify(made.items.map((i) => i.id)));
    const pls = await t.shelf('playlists');
    check('home, your playlists: your list without the made-for-you ones', pls.ok && pls.items.map((i) => i.id).join() === 'PLHITS,PLMINE,PLFRIEND', JSON.stringify(pls.items.map((i) => i.id)));
    check('home: made for you and your playlists share ONE playlists request', t.api.log.filter((l) => l.startsWith('GET /me/playlists')).length === 1, JSON.stringify(t.api.log.filter((l) => l.includes('/me/playlists'))));
    const ta = await t.shelf('topartists');
    const tt = await t.shelf('toptracks');
    const nr = await t.shelf('new');
    const al = await t.shelf('albums');
    const ar = await t.shelf('artists');
    check('home: top artists, top songs, new releases, your albums and followed artists each have tiles with covers (an artist\'s 160 px picture too)', ta.items.length === 1 && tt.items.length === 2 && nr.items.length === 3 && al.items.length === 2 && ar.items.length === 1 && [ta, tt, nr, al, ar].every((s) => s.ok && s.items.every(small)), JSON.stringify([ta.items.length, tt.items.length, nr.items.length, al.items.length, ar.items.length]));
    check('home: a tile has an id, a kind, a title and a subtitle', nr.items[0].title === 'Album 31' && nr.items[0].sub.startsWith('Ann') && tt.items[0].sub === 'Ann' && ta.items[0].kind === 'artist', JSON.stringify([nr.items[0], tt.items[0]]));
    // the cache
    const before = t.api.log.length;
    await t.shelf('quick');
    await t.shelf('made');
    check('home: a shelf asked again within a minute is not read again', t.api.log.length === before, JSON.stringify(t.api.log.slice(before)));
    await t.shelf('made', true);
    check('home: Try again (force) reads it again', t.api.log.length > before, '');
    // play and queue from a tile
    await t.w.act({ id: t.id, do: 'playitem', kind: 'album', item: 'AL1' });
    await t.w.act({ id: t.id, do: 'playitem', kind: 'playlist', item: 'PLMIX1' });
    await t.w.act({ id: t.id, do: 'playlater', kind: 'song', item: 'T21' });
    check('home: pressing an album or playlist tile plays its context; a song tile\'s queue button adds it to the queue', world.calls.some((c) => /PUT \/me\/player\/play .*"context_uri":"spotify:album:AL1"/.test(c)) && world.calls.some((c) => /"context_uri":"spotify:playlist:PLMIX1"/.test(c)) && world.calls.some((c) => c.startsWith('POST /me/player/queue?uri=spotify%3Atrack%3AT21')), JSON.stringify(world.calls));
  });
  await part('Home: a missing scope, a refused shelf', async () => {
    // a missing scope marks that shelf only; a shelf the API refuses is left out
    const world = { deny: { '/me/top/artists': 403, '/browse/new-releases': 404 } };
    const t = homeCard(world);
    await t.look();
    const ta = await t.shelf('topartists');
    const nr = await t.shelf('new');
    const ok = await t.shelf('albums');
    check('home, missing scope (user-top-read): that shelf says why = scope (the card shows "Reconnect Spotify to show more"), the others still load', ta.ok === false && ta.why === 'scope' && ok.ok === true && ok.items.length === 2 && t.data().needsScopes === true, JSON.stringify([ta, ok.ok]));
    check('home, new releases refused (404): the shelf is not ok (the card leaves it out), nothing is invented', nr.ok === false && nr.why === 'page' && nr.items.length === 0, JSON.stringify(nr));
  });
  await part('Home: Play as Lumen', async () => {
    // Play as Lumen: Home only with the account connected
    const engine = idleEngine({ refreshLists: () => {} }, { search: true, library: true });
    const on = homeCard({}, { mode: 'status', engine });
    const d1 = await on.look();
    await on.w.act({ id: on.id, do: 'ehome', arg: 'made' });
    const d2 = on.data();
    check('Play as Lumen + connected account: Home is offered (can.home, and the engine\'s own can is kept) and its shelves load', d1.can.home === true && d1.can.search === true && d2.home?.shelves?.made?.items?.length === 2, JSON.stringify([d1.can, d2.home && Object.keys(d2.home.shelves)]));
    const off = homeCard({}, { mode: 'status', engine, secret: '' });
    const d3 = await off.look();
    check('Play as Lumen without a connected account: the Home tab is offered with a connect prompt and no shelves (nothing to read them with; test/units/spotify-reconnect-units.js covers the button)', d3.can.home === true && d3.home.connect === true && Object.keys(d3.home.shelves).length === 0, JSON.stringify([d3.can, d3.home]));
  });
  await part('Home: pictures and the request budget', async () => {
    // the covers of a whole Home (about forty here, a hundred for a full one) come from Spotify's picture hosts: they do not spend the API's request budget
    const t = homeCard({}, { searchRateMax: () => 12 }); // (the API's own budget is tiny: twelve calls a minute)
    await t.look();
    for (const k of ['quick', 'jump', 'made', 'recent', 'toptracks', 'topartists', 'new', 'playlists', 'albums', 'artists']) await t.shelf(k);
    const shelves = t.data().home.shelves;
    const pics = t.api.log.filter((l) => l.startsWith('IMG')).length;
    check('home: every shelf loads with its covers although the API budget is twelve calls (pictures have a budget of their own)', Object.values(shelves).every((s) => s.ok) && pics > 12 && Object.values(shelves).every((s) => s.items.every(small)), JSON.stringify([Object.entries(shelves).filter(([, s]) => !s.ok).map(([k]) => k), pics]));
  });
  await part('Home: which playlists are Spotify-made', async () => {
    check('home: Spotify-owned detection patterns', ['Daily Mix 3', 'Discover Weekly', 'Release Radar', 'On Repeat', 'Repeat Rewind', 'Your Top Songs 2025', 'Time Capsule'].every((n) => SV.MADE_RE.test(n)) && !['Top Hits', 'Chill Mix', 'Today’s Top Hits'].some((n) => SV.MADE_RE.test(n)), '');
  });
  await part('Home suggestions: the recommendation endpoints refused', async () => {
    // ---- Spotify's own recommendation endpoints refused ----
    const clock = { now: NOON }; // (a date whose day number is a multiple of 3: the first genre and artist)
    const t = recsCard([], clock);
    await t.look();
    const rec = await t.shelf('recommended');
    const rel = await t.shelf('related');
    check('blocked: "Recommended for you" and "Fans also like" are not drawn (Spotify refuses the endpoints: ok false, why blocked), and nothing stands in for them under those names', rec.ok === false && rec.why === 'blocked' && rel.ok === false && rel.why === 'blocked' && rec.items.length === 0, JSON.stringify([rec, rel]));
    const nf = await t.shelf('newfrom');
    check('blocked: "New from artists you love" is built from your artists\' albums and singles: only recent ones (not the 900-day-old), newest first, never one already in your library', nf.ok && nf.items.length >= 3 && nf.items.every((i) => /^N/.test(i.id)), JSON.stringify(nf.items.map((i) => [i.id, i.released])));
    check('blocked: ...in date order, each with its cover, none from the library', nf.items.length >= 2 && nf.items.every((i, k, a) => k === 0 || a[k - 1].released >= i.released) && nf.items.every(small) && !nf.items.some((i) => i.id === 'ALIB'), JSON.stringify(nf.items.map((i) => [i.id, i.released, Boolean(i.thumb)])));
    const mt = await t.shelf('moretop');
    check('blocked: "More from your top artists" (the artist top-songs endpoint is closed to this app too) is not drawn', mt.ok === false && mt.why === 'blocked', JSON.stringify(mt));
    const gs = await t.shelf('genres');
    check('blocked: "Based on your genres" searches the most common genre of your top artists (indie pop), and shows songs you have not saved, none already on your shelves', gs.ok && t.world.searches[0] === 'genre:"indie pop"|track' && gs.items.map((i) => i.id).join() === 'T71,T72' && gs.captionVars.title === 'indie pop' && gs.items.every(small), JSON.stringify([t.world.searches, gs.items.map((i) => i.id)]));
    const ga = await t.shelf('genreartists');
    check('blocked: "Artists to try" shows artists of another of your genres that you do not follow (not your top artist)', ga.ok && ga.items.map((i) => i.id).join() === 'G1,G2' && ga.captionVars.title === 'dream pop', JSON.stringify([ga.items.map((i) => i.id), ga.captionVars]));
    await t.shelf('new');
    const shelves = await t.all();
    const recKeys = REC_KEYS.flatMap((k) => keys(shelves[k]));
    const libKeys = new Set(Object.entries(shelves).filter(([k]) => !REC_KEYS.includes(k)).flatMap(([, s]) => keys(s)));
    check('no item repeats across the suggestion shelves, and none is on the library shelves', new Set(recKeys).size === recKeys.length && !recKeys.some((k) => libKeys.has(k)), JSON.stringify(recKeys));
    check('suggestions are not library items: the song you saved (61) and your top song (21) are not in them', !recKeys.includes('song:T61') && !recKeys.includes('song:T21'), JSON.stringify(recKeys));
    // probed once, cached
    const before = t.api.log.length;
    await t.shelf('recommended');
    await t.shelf('related');
    await t.shelf('moretop');
    check('a refused endpoint is probed once per session: asking again is not another request', t.api.log.length === before && t.api.log.filter((l) => l.startsWith('GET /recommendations')).length === 1, JSON.stringify(t.api.log.slice(before)));
    const before2 = t.api.log.length;
    await t.shelf('newfrom');
    await t.shelf('genres');
    check('a built shelf is cached for half an hour: asked again, nothing is requested', t.api.log.length === before2, JSON.stringify(t.api.log.slice(before2)));
    // the daily seed
    const first = t.api.log.filter((l) => /^GET \/artists\/\w+\/albums/.test(l)).map((l) => l.split('/')[2]);
    clock.now += DAY + 60e3;
    await t.shelf('newfrom', true);
    const second = t.api.log.filter((l) => /^GET \/artists\/\w+\/albums/.test(l)).slice(first.length).map((l) => l.split('/')[2]);
    check('the artists taken rotate with the date (a new day starts from another of your artists)', first.length > 0 && second.length > 0 && first[0] !== second[0], JSON.stringify([first, second]));
    const gsDay2 = await t.shelf('genres', true);
    check('the genre rotates with the date too', gsDay2.captionVars && gsDay2.captionVars.title !== 'indie pop', JSON.stringify(gsDay2.captionVars));
    // playing and queueing a tile
    const g = t.data().home.shelves.genres.items.find((i) => i.kind === 'song') || { id: 'T71' };
    await t.w.act({ id: t.id, do: 'playitem', kind: 'album', item: 'NA1' });
    await t.w.act({ id: t.id, do: 'playlater', kind: 'song', item: g.id });
    check('tiles of the suggestion shelves play (an album: its context) and queue (a song: POST /me/player/queue)', t.world.calls.some((c) => /PUT \/me\/player\/play .*"context_uri":"spotify:album:NA1"/.test(c)) && t.world.calls.some((c) => c.startsWith(`POST /me/player/queue?uri=spotify%3Atrack%3A${g.id}`)), JSON.stringify(t.world.calls));
  });
  await part('Home suggestions: an app with extended access', async () => {
    // ---- an app with extended access: Spotify's own recommendations ----
    const clock = { now: Math.ceil(Date.UTC(2026, 9, 18) / DAY / 3) * 3 * DAY + 12 * 3600e3 };
    const t = recsCard(['recs', 'related', 'toptracks'], clock);
    await t.look();
    const rec = await t.shelf('recommended');
    check('allowed: "Recommended for you" is Spotify\'s own answer, seeded from your top songs and artists, without the song already on your top-songs shelf', rec.ok && rec.items.map((i) => i.id).join() === 'T41,T42,T43' && rec.items.every(small) && t.api.log.some((l) => /^GET \/recommendations\?.*seed_artists=\w+,\w+,\w+.*seed_tracks=T21,T22/.test(l)), JSON.stringify([rec.items && rec.items.map((i) => i.id), t.api.log.filter((l) => l.includes('recommendations'))]));
    await t.shelf('toptracks');
    const shelves = await t.all();
    check('allowed: "Recommended for you" shows only what is not on the library shelves (the top song 21 Spotify also recommended is dropped there)', !keys(shelves.recommended).includes('song:T21') && keys(shelves.recommended).length === 3, JSON.stringify(keys(shelves.recommended)));
    const rel = shelves.related;
    check('allowed: "Fans also like" is Spotify\'s related artists of one of your artists, without anyone you already follow, with the caption\'s name', rel.ok && rel.items.map((i) => i.id).join() === 'R1,R2' && Boolean(rel.captionVars && rel.captionVars.title), JSON.stringify([rel.items.map((i) => i.id), rel.captionVars]));
    const mt = shelves.moretop;
    check('allowed: "More from your top artists" shows their top songs you have not saved (the saved song 61 is left out)', mt.ok && mt.items.length > 0 && !keys(mt).includes('song:T61'), JSON.stringify(keys(mt)));
    const recKeys = REC_KEYS.flatMap((k) => keys(shelves[k]));
    check('allowed: still no item twice across the suggestion shelves', new Set(recKeys).size === recKeys.length, JSON.stringify(recKeys));
    check('allowed: the probe is one request each', t.api.log.filter((l) => l.startsWith('GET /recommendations')).length === 1, '');
  });
  finish();
})();
