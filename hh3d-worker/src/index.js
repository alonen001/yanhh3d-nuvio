const DISCOVERY_URL = 'https://bit.ly/hh3d';
const FALLBACK_ORIGIN = 'https://hoathinh3d.pw';
const ORIGIN_MIRRORS = ['https://hoathinh3d.pw', 'https://hoathinh3d.de', 'https://hoathinh3d.you'];
const BUILD_VERSION = '2026-12-16-atvn1';
const HHTQ_ORIGIN = 'https://hhhtq.team';
const ORIGIN_TTL_MS = 6 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 30_000;
const INITIAL_SEGMENTS_TO_PREWARM = 4;
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36';
const PROXIED_SEGMENT_HOSTS = new Set(['m.ckjdsib32rkjvsd.xyz']);
const EMBED_SEGMENT_HOST = /^scontent-[a-z0-9-]+\.xx\.cdnfb\.net$/i;
const YAN_PLAYER_HOSTS = new Set(['rptcdn.site', 'streamrpt.xyz', 'streamrpt1.site', 'streamrpt2.site']);
const YAN_SITE_ORIGIN = 'https://yanhh3d.chat';
const YAN_SEGMENT_HOSTS = new Set(['m.defifa.com']);
const YAN_TIKTOK_SEGMENT_HOST = /^p\d{1,3}-ad-site-sign-sg\.tiktokcdn\.com$/i;
const YAN_TIKTOK_ADS_SEGMENT_HOST = /^sf\d+-ads-format-sign\.tiktokcdn\.com$/i;

let originCache = { value: FALLBACK_ORIGIN, expiresAt: Date.now() + 10 * 60 * 1000 };
const postIdCache = new Map();
const segmentInflight = new Map();

function corsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Range',
    ...extra,
  };
}

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8', ...headers }),
  });
}

async function cachedResponse(request) {
  if (typeof caches === 'undefined') return null;
  return caches.default.match(request);
}

async function storeResponse(request, response) {
  if (typeof caches !== 'undefined') await caches.default.put(request, response.clone());
  return response;
}

async function timedFetch(url, init = {}, timeout = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort('timeout'), timeout);
  try {
    return await fetch(url, { ...init, signal: controller.signal, redirect: init.redirect || 'follow' });
  } finally {
    clearTimeout(timer);
  }
}

function siteHeaders(origin, extra = {}) {
  return {
    'User-Agent': UA,
    Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
    'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
    Referer: `${origin}/`,
    'Cache-Control': 'no-cache',
    'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    'Sec-Fetch-User': '?1',
    ...extra,
  };
}

function decodeHtml(value) {
  return String(value || '').replace(/&amp;/g, '&').replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

function cleanHtml(value) {
  return decodeHtml(String(value || '').replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function attribute(tag, name) {
  const match = String(tag || '').match(new RegExp(`${name}\\s*=\\s*["']([^"']+)["']`, 'i'));
  return match ? decodeHtml(match[1]) : null;
}

function absoluteUrl(value, origin) {
  if (!value) return null;
  try { return new URL(decodeHtml(value), origin).href; } catch (_) { return null; }
}

async function fetchSitePath(path, timeout = REQUEST_TIMEOUT_MS) {
  let lastError;
  for (const force of [false, true]) {
    for (const origin of await originCandidates(force)) {
      try {
        const response = await timedFetch(new URL(path, origin), { headers: siteHeaders(origin) }, timeout);
        if (!response.ok) throw new Error(`HH3D page HTTP ${response.status}`);
        const html = await response.text();
        if (!/(?:halim-item|halim-episode|info-hero)/i.test(html)) throw new Error('HH3D page không hợp lệ');
        const finalOrigin = new URL(response.url).origin;
        originCache = { value: finalOrigin, expiresAt: Date.now() + ORIGIN_TTL_MS };
        return { html, origin: finalOrigin };
      } catch (error) {
        lastError = error;
        originCache.expiresAt = 0;
      }
    }
  }
  throw lastError || new Error('Không tải được trang HH3D');
}

function parseCatalogCards(html, origin) {
  const items = [], seen = new Set();
  for (const match of String(html || '').matchAll(/<article\b[^>]*>[\s\S]*?<\/article>/gi)) {
    const anchor = match[0].match(/<a\b(?=[^>]*class=["'][^"']*\bhalim-thumb\b)[^>]*>/i);
    const image = match[0].match(/<img\b[^>]*>/i);
    if (!anchor) continue;
    const url = absoluteUrl(attribute(anchor[0], 'href'), origin);
    let slug = '';
    try {
      const parts = new URL(url).pathname.split('/').filter(Boolean);
      if (parts.length === 1 && !/^(?:page|category|tag|search)$/i.test(parts[0])) slug = parts[0];
    } catch (_) {}
    if (!slug || seen.has(slug)) continue;
    const title = cleanHtml(attribute(anchor[0], 'title') || attribute(image?.[0], 'alt'));
    if (!title) continue;
    const poster = absoluteUrl(attribute(image?.[0], 'data-src') || attribute(image?.[0], 'data-original')
      || attribute(image?.[0], 'data-lazy-src') || attribute(image?.[0], 'src'), origin);
    seen.add(slug);
    items.push({ slug, title, poster });
  }
  return items;
}

async function catalogData(search, skip) {
  const page = Math.floor(Math.max(0, skip) / 40) + 1;
  const paths = search ? [`/?s=${encodeURIComponent(search)}`]
    : [page === 1 ? '/' : `/page/${page}/`, `/page/${page + 1}/`];
  const results = await Promise.allSettled(paths.map(path => fetchSitePath(path, 25_000)));
  const items = [], seen = new Set();
  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    for (const item of parseCatalogCards(result.value.html, result.value.origin)) {
      if (seen.has(item.slug)) continue;
      seen.add(item.slug);
      items.push(item);
    }
  }
  if (!items.length && results.every(result => result.status === 'rejected')) {
    throw results.find(result => result.status === 'rejected')?.reason || new Error('Không tải được danh mục HH3D');
  }
  return items;
}

function metaDescription(html) {
  for (const pattern of [/<meta\b[^>]*name=["']description["'][^>]*>/i, /<meta\b[^>]*property=["']og:description["'][^>]*>/i]) {
    const value = cleanHtml(attribute(String(html || '').match(pattern)?.[0], 'content'));
    if (value) return value;
  }
  return 'HH3D • Hoạt hình 3D';
}

async function metaData(slugValue) {
  const slug = validateSlug(slugValue);
  const { html, origin } = await fetchSitePath(`/${slug}/`, 30_000);
  const titleTag = html.match(/<h1\b[^>]*class=["'][^"']*\binfo-hero__title\b[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i);
  const posterBlock = html.match(/<div\b[^>]*class=["'][^"']*\binfo-hero__poster\b[^"']*["'][^>]*>[\s\S]*?<\/div>/i)?.[0];
  const image = posterBlock?.match(/<img\b[^>]*>/i)?.[0];
  const poster = absoluteUrl(attribute(image, 'data-accent-src') || attribute(image, 'src'), origin);
  const episodes = new Set();
  for (const match of html.matchAll(/\/tap-(\d+)(?:-sv\d+)?\.html/gi)) episodes.add(Number(match[1]));
  for (const match of html.matchAll(/data-episode-slug=["']tap-(\d+)["']/gi)) episodes.add(Number(match[1]));
  return { slug, title: cleanHtml(titleTag?.[1]) || slug.replace(/-/g, ' '), poster,
    description: metaDescription(html), episodes: [...episodes].filter(Boolean).sort((a, b) => a - b) };
}

async function discoverOrigin(force = false) {
  if (!force && Date.now() < originCache.expiresAt) return originCache.value;
  try {
    const response = await timedFetch(DISCOVERY_URL, {
      headers: { 'User-Agent': UA, Accept: 'text/html,*/*' },
    }, 15_000);
    const origin = new URL(response.url).origin;
    if (/^https:\/\//i.test(origin)) {
      originCache = { value: origin, expiresAt: Date.now() + ORIGIN_TTL_MS };
      return origin;
    }
  } catch (_) {
    // The fallback is intentionally kept when the short-link service is unavailable.
  }
  originCache = { value: FALLBACK_ORIGIN, expiresAt: Date.now() + 10 * 60 * 1000 };
  return FALLBACK_ORIGIN;
}

async function originCandidates(force = false) {
  const discovered = await discoverOrigin(force);
  const candidates = [discovered];
  for (const mirror of ORIGIN_MIRRORS) {
    if (!candidates.includes(mirror)) candidates.push(mirror);
  }
  return candidates;
}

function validateSlug(value) {
  const slug = String(value || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,159}$/.test(slug)) throw new Error('Invalid slug');
  return slug;
}

function validateEpisode(value) {
  const episode = Number(value);
  if (!Number.isInteger(episode) || episode < 1 || episode > 100_000) throw new Error('Invalid episode');
  return episode;
}

function validateHhtqId(value) {
  const id = String(value || '').trim();
  if (!/^\d{1,6}$/.test(id)) throw new Error('Invalid HHTQ id');
  return id;
}

function hhtqHeaders(referer) {
  return {
    'User-Agent': UA,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
    Referer: referer || `${HHTQ_ORIGIN}/`,
    'Cache-Control': 'no-cache',
  };
}

async function fetchHhtqPage(path, timeout = REQUEST_TIMEOUT_MS) {
  const response = await timedFetch(new URL(path, HHTQ_ORIGIN), { headers: hhtqHeaders() }, timeout);
  if (!response.ok) throw new Error(`HHTQ page HTTP ${response.status}`);
  return response.text();
}

function parseHhtqCatalog(html) {
  // Only the "Mới Cập Nhật" module: slice from its heading to the next module heading.
  let section = String(html || '');
  const start = section.indexOf('Mới Cập Nhật');
  if (start >= 0) {
    const next = section.indexOf('module-title', start + 12);
    section = next > start ? section.slice(start, next) : section.slice(start);
  }
  const items = [], seen = new Set();
  for (const match of section.matchAll(/<a\b[^>]*href=["']\/xem\/(\d+)-sv\d+-ep\d+\/["'][^>]*title=["']([^"']+)["'][^>]*>/gi)) {
    const id = match[1];
    if (seen.has(id)) continue;
    const after = section.slice(match.index, match.index + 1200);
    const poster = after.match(/<img\b[^>]*data-src=["']([^"']+)["']/i)?.[1]
      || after.match(/<img\b[^>]*src=["']([^"']+)["']/i)?.[1];
    const title = cleanHtml(match[2]);
    if (!title) continue;
    seen.add(id);
    items.push({ id, title, poster: poster ? decodeHtml(poster) : null });
  }
  return items;
}

async function hhtqCatalogData(skip) {
  const html = await fetchHhtqPage('/', 25_000);
  const items = parseHhtqCatalog(html);
  if (!items.length) throw new Error('Không tải được danh mục HHTQ');
  const from = Math.max(0, skip || 0);
  return items.slice(from, from + 80);
}

function hhtqSeriesTitle(html, fallback) {
  const h1 = String(html || '').match(/<h1\b[^>]*class=["'][^"']*page-title[^"']*["'][^>]*>[\s\S]*?<a\b[^>]*title=["']([^"']+)["']/i);
  if (h1?.[1]) return cleanHtml(h1[1]);
  const og = String(html || '').match(/<meta\b[^>]*property=["']og:title["'][^>]*>/i);
  const ogTitle = cleanHtml(attribute(og?.[0], 'content') || '');
  const stripped = ogTitle.replace(/^Tập\s+\d+\s+/i, '').replace(/\s+Server\s+\d+.*$/i, '').trim();
  return stripped || fallback;
}

async function hhtqMetaData(idValue) {
  const id = validateHhtqId(idValue);
  const html = await fetchHhtqPage(`/xem/${id}-sv1-ep1/`, 30_000);
  const posterTag = String(html || '').match(/<meta\b[^>]*property=["']og:image["'][^>]*>/i);
  const poster = absoluteUrl(attribute(posterTag?.[0], 'content'), HHTQ_ORIGIN);
  const episodes = new Set();
  for (const match of html.matchAll(new RegExp(`/xem/${id}-sv\\d+-ep(\\d+)/`, 'g'))) episodes.add(Number(match[1]));
  const description = metaDescription(html);
  return { id, title: hhtqSeriesTitle(html, `HHTQ ${id}`), poster,
    description: description === 'HH3D • Hoạt hình 3D' ? 'HHTQ • Hoạt hình Trung Quốc' : description,
    episodes: [...episodes].filter(Boolean).sort((a, b) => a - b) };
}

function hhtqPlayerUrl(html) {
  const match = String(html || '').match(/player_aaaa\s*=\s*(\{[\s\S]*?\})\s*<\/script>/i)
    || String(html || '').match(/player_aaaa\s*=\s*(\{[^<]*\})/i);
  if (!match) return null;
  try {
    const data = JSON.parse(match[1].replace(/\\\//g, '/'));
    return typeof data.url === 'string' ? data.url.trim() : null;
  } catch (_) { return null; }
}

function okruEmbedId(url) {
  const match = String(url || '').match(/ok\.ru\/videoembed\/(\d+)/i);
  return match?.[1] || null;
}

function okruHlsUrl(embedHtml) {
  const decoded = decodeHtml(String(embedHtml || ''));
  const match = decoded.match(/"ondemandHls"\s*:\s*"([^"]+)"/i);
  if (!match) return null;
  return match[1].replace(/\\\//g, '/');
}

function pickHhtqVariant(masterPlaylist, masterUrl) {
  const variants = [];
  const lines = String(masterPlaylist || '').split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const info = lines[index].match(/#EXT-X-STREAM-INF:[^\n]*BANDWIDTH=(\d+)/i);
    if (!info) continue;
    const uri = (lines[index + 1] || '').trim();
    if (!uri || uri.startsWith('#')) continue;
    variants.push({ bandwidth: Number(info[1]), uri });
  }
  if (!variants.length) return null;
  variants.sort((a, b) => b.bandwidth - a.bandwidth);
  return new URL(variants[0].uri, masterUrl).href;
}

function rewriteHhtqPlaylist(text, playlistUrl, resolverOrigin = '') {
  const prefix = resolverOrigin ? `${resolverOrigin}/hhtq/segment?url=` : '/hhtq/segment?url=';
  return String(text).split(/\r?\n/).map(line => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) {
      return line.replace(/URI="([^"]+)"/g, (_, value) => `URI="${prefix}${encodeURIComponent(new URL(value, playlistUrl).href)}"`);
    }
    return `${prefix}${encodeURIComponent(new URL(trimmed, playlistUrl).href)}`;
  }).join('\n');
}

async function fetchHhtqPlaylist(url, referer) {
  const response = await timedFetch(url, {
    headers: { 'User-Agent': UA, Referer: referer, Accept: 'application/vnd.apple.mpegurl,*/*' },
  }, 30_000);
  if (!response.ok) throw new Error(`HHTQ playlist HTTP ${response.status}`);
  const text = await response.text();
  if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('HHTQ playlist is not HLS');
  return text;
}

async function resolveHhtqVariant(masterUrl, referer, resolverOrigin) {
  const master = await fetchHhtqPlaylist(masterUrl, referer);
  const variantUrl = pickHhtqVariant(master, masterUrl);
  if (!variantUrl) throw new Error('HHTQ không có chất lượng phát');
  let playlist = await fetchHhtqPlaylist(variantUrl, referer);
  // A variant entry can itself be another master playlist; descend once.
  if (/#EXT-X-STREAM-INF/i.test(playlist)) {
    const nested = pickHhtqVariant(playlist, variantUrl);
    if (!nested) throw new Error('HHTQ không có chất lượng phát');
    playlist = await fetchHhtqPlaylist(nested, referer);
    return rewriteHhtqPlaylist(playlist, nested, resolverOrigin);
  }
  return rewriteHhtqPlaylist(playlist, variantUrl, resolverOrigin);
}

async function hhtqEpisodePlayerUrls(id, episode) {
  // The site rotates embed hosts per episode and per server slot: sv3 is
  // OK.ru on ep 1 but abyssplayer on ep 167, sv1 is Dailymotion on ep 1
  // but Archive.org on ep 167. Collect every server's player URL and
  // dispatch on the host instead of assuming a fixed host per slot.
  const pages = await Promise.allSettled([1, 2, 3].map(server =>
    fetchHhtqPage(`/xem/${id}-sv${server}-ep${episode}/`, 25_000)
      .then(html => ({ html, referer: `${HHTQ_ORIGIN}/xem/${id}-sv${server}-ep${episode}/` }))));
  const urls = [];
  for (const result of pages) {
    if (result.status !== 'fulfilled') continue;
    const url = hhtqPlayerUrl(result.value.html);
    if (url && !urls.some(item => item.url === url)) urls.push({ url, referer: result.value.referer });
  }
  return urls;
}

function hhtqHostKind(url) {
  const value = String(url || '');
  if (/ok\.ru\/videoembed\/\d+/i.test(value)) return 'okru';
  if (/archive\.org\/embed\//i.test(value)) return 'archive';
  if (/rumble\.com\/embed\//i.test(value)) return 'rumble';
  if (/dailymotion\.com/i.test(value)) return 'dailymotion';
  return 'unknown';
}

const HHTQ_HOST_PRIORITY = { okru: 0, archive: 1, rumble: 2, dailymotion: 3, unknown: 4 };

async function resolveOkruUrl(playerUrl, referer, resolverOrigin) {
  const embedId = okruEmbedId(playerUrl);
  if (!embedId) throw new Error('HHTQ server OK.ru không có link phát');
  const embedResponse = await timedFetch(`https://ok.ru/videoembed/${embedId}`, {
    headers: { 'User-Agent': UA, Referer: referer, Accept: 'text/html,*/*' },
  }, 25_000);
  if (!embedResponse.ok) throw new Error(`HHTQ embed HTTP ${embedResponse.status}`);
  const hlsUrl = okruHlsUrl(await embedResponse.text());
  if (!hlsUrl) throw new Error('HHTQ không tìm thấy link phát');
  const playlist = await resolveHhtqVariant(hlsUrl, 'https://ok.ru/', resolverOrigin);
  return { playlist, label: '1080' };
}

async function resolveArchiveUrl(playerUrl) {
  const identifier = (String(playerUrl || '').match(/archive\.org\/embed\/([^/?#]+)/i) || [])[1];
  if (!identifier) throw new Error('HHTQ Archive.org không có link phát');
  const metaResponse = await timedFetch(`https://archive.org/metadata/${encodeURIComponent(identifier)}`, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
  }, 25_000);
  if (!metaResponse.ok) throw new Error(`HHTQ Archive.org HTTP ${metaResponse.status}`);
  const meta = await metaResponse.json();
  const files = (meta?.files || []).filter(file =>
    /\.mp4$/i.test(file?.name || '') && Number(file?.size) > 0);
  if (!files.length) throw new Error('HHTQ Archive.org không có file video');
  files.sort((a, b) => Number(b.size) - Number(a.size));
  const file = files[0];
  const direct = `https://archive.org/download/${encodeURIComponent(identifier)}/${encodeURIComponent(file.name)}`;
  return { redirect: direct, label: '1080' };
}

async function resolveRumbleUrl(playerUrl, referer, resolverOrigin) {
  const embedResponse = await timedFetch(playerUrl, {
    headers: { 'User-Agent': UA, Referer: referer, Accept: 'text/html,*/*' },
  }, 25_000);
  if (!embedResponse.ok) throw new Error(`HHTQ Rumble HTTP ${embedResponse.status}`);
  const html = (await embedResponse.text()).replace(/\\\//g, '/');
  const masterUrl = (html.match(/https:\/\/rumble\.com\/hls-vod\/[A-Za-z0-9]+\/playlist\.m3u8(?:\?[^\s"'<>]*)?/i) || [])[0];
  if (!masterUrl) throw new Error('HHTQ Rumble không có link phát');
  const playlist = await resolveHhtqVariant(masterUrl, 'https://rumble.com/', resolverOrigin);
  return { playlist, label: '1080' };
}

async function resolveDailymotionUrl(playerUrl, resolverOrigin) {
  const videoId = (String(playerUrl || '').match(/[?&]video=([A-Za-z0-9]+)/i) || [])[1];
  if (!videoId) throw new Error('HHTQ server 1 không có link phát');
  const metaResponse = await timedFetch(`https://www.dailymotion.com/player/metadata/video/${videoId}`, {
    headers: { 'User-Agent': UA, Accept: 'application/json, */*' },
  }, 25_000);
  if (!metaResponse.ok) throw new Error(`HHTQ Dailymotion HTTP ${metaResponse.status}`);
  const meta = await metaResponse.json();
  const masterUrl = meta?.qualities?.auto?.[0]?.url;
  if (!masterUrl) throw new Error('HHTQ Dailymotion không có link phát');
  const playlist = await resolveHhtqVariant(masterUrl, 'https://geo.dailymotion.com/', resolverOrigin);
  return { playlist, label: '1080' };
}

export async function resolveHhtqPlaylist(idValue, episodeValue, resolverOrigin = '') {
  const id = validateHhtqId(idValue);
  const episode = validateEpisode(episodeValue);
  const players = await hhtqEpisodePlayerUrls(id, episode);
  if (!players.length) throw new Error('HHTQ không tìm thấy link phát cho tập này');
  players.sort((a, b) => HHTQ_HOST_PRIORITY[hhtqHostKind(a.url)] - HHTQ_HOST_PRIORITY[hhtqHostKind(b.url)]);
  let lastError;
  for (const player of players) {
    try {
      const kind = hhtqHostKind(player.url);
      if (kind === 'okru') return { ...(await resolveOkruUrl(player.url, player.referer, resolverOrigin)), origin: HHTQ_ORIGIN };
      if (kind === 'archive') return { ...(await resolveArchiveUrl(player.url)), origin: HHTQ_ORIGIN };
      if (kind === 'rumble') return { ...(await resolveRumbleUrl(player.url, player.referer, resolverOrigin)), origin: HHTQ_ORIGIN };
      if (kind === 'dailymotion') return { ...(await resolveDailymotionUrl(player.url, resolverOrigin)), origin: HHTQ_ORIGIN };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error('Không lấy được nguồn HHTQ');
}

function validateHhtqSegmentUrl(value) {
  const url = new URL(String(value || ''));
  if (url.protocol !== 'https:' || url.pathname.length > 600) throw new Error('HHTQ segment host is not allowed');
  const host = url.hostname.toLowerCase();
  const isOkcdn = /^vd\d+\.okcdn\.ru$/i.test(host) && url.pathname.startsWith('/expires/');
  const isDailymotion = host === 'cdndirector.dailymotion.com' || host.endsWith('.dailymotion.com')
    || host.endsWith('.dmcdn.net') || host === 'vod-progressive.akamaized.net';
  // Rumble serves HLS segments as byte ranges of .tar archives on its CDN.
  const isRumble = host === 'hugh.cdn.rumble.cloud' && url.pathname.endsWith('.tar')
    && /^(?:media-\d+\.ts|chunklist\.m3u8)$/i.test(url.searchParams.get('r_file') || '');
  if (!isOkcdn && !isDailymotion && !isRumble) throw new Error('HHTQ segment host is not allowed');
  if (!isRumble && !/\.(ts|m3u8|mp4)([?#]|$)/i.test(url.pathname) && !url.pathname.endsWith('.ts')) {
    throw new Error('Invalid HHTQ segment path');
  }
  return url;
}

async function proxyHhtqSegment(request) {
  const cacheKey = new Request(request.url, { method: 'GET' });
  const cached = await cachedResponse(cacheKey);
  if (cached) {
    const headers = new Headers(cached.headers);
    headers.set('X-HHTQ-Segment-Cache', 'HIT');
    return new Response(cached.body, { status: cached.status, headers });
  }
  const target = validateHhtqSegmentUrl(new URL(request.url).searchParams.get('url'));
  const host = target.hostname.toLowerCase();
  const referer = /\.okcdn\.ru$/i.test(host) ? 'https://ok.ru/'
    : host.endsWith('.rumble.cloud') ? 'https://rumble.com/'
    : 'https://geo.dailymotion.com/';
  const response = await timedFetch(target, {
    headers: {
      'User-Agent': UA,
      Referer: referer,
      Accept: '*/*',
    },
  });
  if (!response.ok) throw new Error(`HHTQ segment HTTP ${response.status}`);
  const contentType = response.headers.get('content-type') || '';
  const buffer = new Uint8Array(await response.arrayBuffer());
  const head = new TextDecoder().decode(buffer.slice(0, 16));
  if (head.startsWith('#EXTM3U') || /mpegurl/i.test(contentType)) {
    // Nested playlist: rewrite its entries through this proxy and return it.
    const rewritten = rewriteHhtqPlaylist(new TextDecoder().decode(buffer), target.href, new URL(request.url).origin);
    return new Response(rewritten, { status: 200, headers: corsHeaders({
      'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store',
    }) });
  }
  let transportOffset = -1;
  const scanLimit = Math.min(buffer.length - 376, 4096);
  for (let index = 0; index < scanLimit; index += 1) {
    if (buffer[index] === 0x47 && buffer[index + 188] === 0x47 && buffer[index + 376] === 0x47) {
      transportOffset = index;
      break;
    }
  }
  if (transportOffset < 0) throw new Error('HHTQ segment is not MPEG-TS');
  const body = buffer.slice(transportOffset);
  return storeResponse(cacheKey, new Response(body, { status: 200, headers: corsHeaders({
    'Content-Type': 'video/mp2t',
    'Cache-Control': 'public, max-age=86400',
    'Content-Length': String(body.byteLength),
    'X-HHTQ-Segment-Cache': 'MISS',
  }) }));
}

function postIdFromHeaders(headers) {
  const link = headers.get('link') || '';
  return link.match(/\/wp-json\/wp\/v2\/posts\/(\d+)/i)?.[1]
    || link.match(/[?&]p=(\d+)/i)?.[1]
    || null;
}

function postIdFromHtml(html) {
  return String(html || '').match(/\bpostid-(\d+)\b/i)?.[1]
    || String(html || '').match(/\bpost_id["']?\s*[:=]\s*["']?(\d+)/i)?.[1]
    || String(html || '').match(/\/wp-json\/wp\/v2\/posts\/(\d+)/i)?.[1]
    || null;
}

async function findPostId(origin, slug) {
  const cached = postIdCache.get(slug);
  if (cached) return cached;
  const detailUrl = `${origin}/${slug}/`;
  for (const url of [detailUrl, `${origin}/${slug}/embed/`]) {
    const response = await timedFetch(url, { headers: siteHeaders(origin) });
    if (!response.ok) continue;
    const id = postIdFromHeaders(response.headers) || postIdFromHtml(await response.text());
    if (id) {
      postIdCache.set(slug, id);
      return id;
    }
  }
  throw new Error(`Không tìm thấy mã phim HH3D cho ${slug}`);
}

function randomClientId() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
}

function splitSetCookie(value) {
  if (!value) return [];
  return value.split(/,(?=\s*[^;,=\s]+\s*=)/g).map(item => item.trim()).filter(Boolean);
}

function cookieHeader(headers) {
  const setCookies = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : splitSetCookie(headers.get('set-cookie'));
  return setCookies
    .map(item => item.split(';', 1)[0])
    .filter(item => item.includes('='))
    .join('; ');
}

function base64UrlBytes(value) {
  const normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

async function decryptPlayerPayload(encrypted, keyText) {
  const key = await crypto.subtle.importKey(
    'raw',
    base64UrlBytes(keyText),
    { name: 'AES-GCM' },
    false,
    ['decrypt'],
  );
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64UrlBytes(encrypted.iv), tagLength: 128 },
    key,
    base64UrlBytes(encrypted.payload),
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

async function getPlayerData(origin, slug, episode, postId) {
  // VIP 1 (server 1) currently returns "data not found" and does not play
  // even in a real browser; VIP 2 plays there. Try server 1 first (current
  // behaviour), then fall back to server 2. Referer uses the site's current
  // episode URL format (/xem-phim-{slug}/tap-{ep}-sv{N}.html) — the old
  // /{slug}/tap-{ep}/ URL is now a 404 page.
  let lastError;
  for (const serverId of [1, 2]) {
    const clientId = randomClientId();
    const referer = `${origin}/xem-phim-${slug}/tap-${episode}-sv${serverId}.html`;
    try {
      const playerUrl = new URL('/wp-content/themes/halimmovies/player.php', origin);
      playerUrl.searchParams.set('episode_slug', `tap-${episode}`);
      playerUrl.searchParams.set('server_id', String(serverId));
      playerUrl.searchParams.set('subsv_id', '');
      playerUrl.searchParams.set('post_id', postId);

      const playerResponse = await timedFetch(playerUrl, {
        headers: siteHeaders(origin, {
          'X-Requested-With': 'XMLHttpRequest',
          'X-Halim-Client': clientId,
          Referer: referer,
        }),
      });
      if (!playerResponse.ok) throw new Error(`HH3D player HTTP ${playerResponse.status}`);
      const encrypted = await playerResponse.json();
      if (!encrypted?._encrypted || !encrypted.kid || !encrypted.iv || !encrypted.payload) {
        throw new Error('HH3D player trả dữ liệu không hợp lệ');
      }

      const cookies = cookieHeader(playerResponse.headers);
      const keyResponse = await timedFetch(new URL('/wp-json/halim/v1/player-key', origin), {
        method: 'POST',
        headers: siteHeaders(origin, {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'X-Halim-Client': clientId,
          Cookie: cookies,
          Origin: origin,
          Referer: referer,
        }),
        body: JSON.stringify({ key_id: encrypted.kid }),
      });
      if (!keyResponse.ok) throw new Error(`HH3D key HTTP ${keyResponse.status}`);
      const keyData = await keyResponse.json();
      if (!keyData?.success || !keyData.key) throw new Error('HH3D không cấp khóa giải mã');
      return decryptPlayerPayload(encrypted, keyData.key);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error('HH3D player không khả dụng');
}

function allowedPlaylistUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (
      url.hostname === 'scontent.ibytedance.net'
      || url.hostname.endsWith('.ibytedance.net')
      || url.hostname.endsWith('.bytecdn.cn')
    );
  } catch (_) {
    return false;
  }
}

function validateEmbedUrl(value) {
  const url = new URL(String(value || ''));
  const legacyEmbedPath = /^\/p\/f2_[a-z0-9]+_[a-z0-9._-]{1,160}\/embed$/i.test(url.pathname);
  const uuidEmbedPath = /^\/p\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.[a-z0-9]{3,12}\/embed$/i
    .test(url.pathname);
  if (!allowedPlaylistUrl(url.href)
    || (!legacyEmbedPath && !uuidEmbedPath)) {
    throw new Error('HH3D embed URL is not allowed');
  }
  return url;
}

function decodeEmbedConfig(payload, mask) {
  const encrypted = base64UrlBytes(payload);
  const key = base64UrlBytes([...String(mask || '')].reverse().join(''));
  if (!encrypted.length || !key.length) throw new Error('HH3D embed data is invalid');
  const plain = new Uint8Array(encrypted.length);
  for (let index = 0; index < encrypted.length; index += 1) {
    plain[index] = encrypted[index] ^ key[index % key.length];
  }
  try {
    return JSON.parse(new TextDecoder().decode(plain));
  } catch (_) {
    throw new Error('HH3D embed config is invalid');
  }
}

function validateEmbedStreamUrl(value, embedUrl) {
  const url = new URL(String(value || ''), embedUrl);
  const basePath = embedUrl.pathname.replace(/\/embed$/, '');
  if (url.protocol !== 'https:' || url.origin !== embedUrl.origin
    || url.pathname !== `${basePath}/stream`
    || !/^[a-f0-9]{12,64}\.\d{8,12}$/i.test(url.searchParams.get('t') || '')) {
    throw new Error('HH3D embed stream URL is not allowed');
  }
  return url;
}

async function resolveEmbedPlaylist(value, origin, resolverOrigin) {
  const embedUrl = validateEmbedUrl(value);
  const embedResponse = await timedFetch(embedUrl, {
    headers: { 'User-Agent': UA, Referer: `${origin}/`, Accept: 'text/html,*/*' },
  });
  if (!embedResponse.ok) throw new Error(`HH3D embed HTTP ${embedResponse.status}`);
  const html = await embedResponse.text();
  const playerTag = html.match(/<div\b(?=[^>]*\bid=["']player["'])[^>]*>/i)?.[0];
  const payload = attribute(playerTag, 'data-p');
  const mask = attribute(playerTag, 'data-m');
  if (!payload || !mask) throw new Error('HH3D embed data not found');
  const config = decodeEmbedConfig(payload, mask);
  const streamUrl = validateEmbedStreamUrl(config?.s, embedUrl);
  const playlistResponse = await timedFetch(streamUrl, {
    headers: {
      'User-Agent': UA,
      Referer: embedUrl.href,
      Origin: embedUrl.origin,
      Accept: 'application/vnd.apple.mpegurl,*/*',
    },
  });
  if (!playlistResponse.ok) throw new Error(`HH3D embed playlist HTTP ${playlistResponse.status}`);
  const playlist = absolutizePlaylist(await playlistResponse.text(), streamUrl, resolverOrigin);
  if (!playlist.trimStart().startsWith('#EXTM3U')) throw new Error('HH3D embed data is not HLS');
  return playlist;
}

function isProxiedSegmentHost(hostname) {
  return PROXIED_SEGMENT_HOSTS.has(hostname) || EMBED_SEGMENT_HOST.test(hostname);
}

function playableMediaUrl(value, playlistUrl, resolverOrigin) {
  const absolute = new URL(value, playlistUrl);
  if (resolverOrigin && isProxiedSegmentHost(absolute.hostname)) {
    return `${resolverOrigin}/segment?url=${encodeURIComponent(absolute.href)}`;
  }
  return absolute.href;
}

function absolutizePlaylist(text, playlistUrl, resolverOrigin = '') {
  return String(text).split(/\r?\n/).map(line => {
    if (!line || line.startsWith('#')) {
      return line.replace(/URI="([^"]+)"/g, (_, value) => `URI="${playableMediaUrl(value, playlistUrl, resolverOrigin)}"`);
    }
    return playableMediaUrl(line, playlistUrl, resolverOrigin);
  }).join('\n');
}

function validateSegmentUrl(value) {
  const url = new URL(String(value || ''));
  if (url.protocol !== 'https:' || !isProxiedSegmentHost(url.hostname)) {
    throw new Error('Segment host is not allowed');
  }
  const oldPath = /^\/f2_[a-z0-9_-]{1,160}_\d{1,12}\/[a-z0-9_-]{1,160}\.png$/i.test(url.pathname);
  const embedPath = EMBED_SEGMENT_HOST.test(url.hostname)
    && (/^\/f2_[a-z0-9._-]{1,200}\/[a-z0-9_-]{1,160}\.png$/i.test(url.pathname)
      || /^\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\/[a-z0-9_-]{1,160}\.png$/i
        .test(url.pathname));
  if (url.pathname.length > 400 || (!oldPath && !embedPath)) {
    throw new Error('Invalid segment path');
  }
  return url;
}

async function proxySegment(request, origin) {
  const cacheKey = new Request(request.url, { method: 'GET' });
  const cached = await cachedResponse(cacheKey);
  if (cached) {
    const headers = new Headers(cached.headers);
    headers.set('X-HH3D-Segment-Cache', 'HIT');
    return new Response(cached.body, { status: cached.status, headers });
  }
  const inflightKey = cacheKey.url;
  let pending = segmentInflight.get(inflightKey);
  if (!pending) {
    pending = (async () => {
      const target = validateSegmentUrl(new URL(request.url).searchParams.get('url'));
      const headers = {
        'User-Agent': UA,
        Referer: EMBED_SEGMENT_HOST.test(target.hostname) ? 'https://scontent.ibytedance.net/' : `${origin}/`,
        Accept: '*/*',
      };
      if (EMBED_SEGMENT_HOST.test(target.hostname)) headers.Origin = 'https://scontent.ibytedance.net';
      const response = await timedFetch(target, { headers });
      const contentType = response.headers.get('content-type') || '';
      if (!response.ok || /text\/html/i.test(contentType)) {
        throw new Error(`HH3D segment HTTP ${response.status}`);
      }
      const source = new Uint8Array(await response.arrayBuffer());
      let transportOffset = -1;
      const scanLimit = Math.min(source.length - 376, 4096);
      for (let index = 0; index < scanLimit; index += 1) {
        if (source[index] === 0x47 && source[index + 188] === 0x47 && source[index + 376] === 0x47) {
          transportOffset = index;
          break;
        }
      }
      if (transportOffset < 0) throw new Error('HH3D segment is not MPEG-TS');
      const body = source.slice(transportOffset);
      const responseHeaders = corsHeaders({
        'Content-Type': 'video/mp2t',
        'Cache-Control': 'public, max-age=86400',
        'Content-Length': String(body.byteLength),
        'X-HH3D-Segment-Cache': 'MISS',
      });
      return storeResponse(cacheKey, new Response(body, { status: 200, headers: responseHeaders }));
    })();
    segmentInflight.set(inflightKey, pending);
    pending.finally(() => {
      if (segmentInflight.get(inflightKey) === pending) segmentInflight.delete(inflightKey);
    }).catch(() => {});
  }
  return (await pending).clone();
}

function initialSegmentUrls(playlist, resolverOrigin) {
  const prefix = `${resolverOrigin}/segment?`;
  return String(playlist).split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.startsWith(prefix))
    .slice(0, INITIAL_SEGMENTS_TO_PREWARM);
}

async function prewarmInitialSegments(playlist, resolverOrigin, origin) {
  const urls = initialSegmentUrls(playlist, resolverOrigin);
  await Promise.allSettled(urls.map(url => proxySegment(new Request(url), origin)));
}

function validateYanPlayerUrl(value) {
  const url = new URL(String(value || ''));
  const host = url.hostname.toLowerCase();
  const allowedHost = [...YAN_PLAYER_HOSTS].some(domain => host === domain || host.endsWith(`.${domain}`));
  if (url.protocol !== 'https:' || !allowedHost) {
    throw new Error('YanHH3D player host is not allowed');
  }
  if (!/^\/o[12]\/v\/t2\/f2\/m\d{1,6}\/[a-f0-9-]{36}\.m3u8$/i.test(url.pathname)) {
    throw new Error('Invalid YanHH3D player path');
  }
  return url;
}

function validateYanPlaylistUrl(value, playerUrl) {
  const url = new URL(String(value || ''));
  if (url.origin !== playerUrl.origin || url.pathname !== `${playerUrl.pathname}/stream-plain`
    || !/^[a-f0-9]+\.\d+$/i.test(url.searchParams.get('t') || '')) {
    throw new Error('Invalid YanHH3D playlist URL');
  }
  return url;
}

function validateYanSegmentUrl(value) {
  const url = new URL(String(value || ''));
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:') {
    throw new Error('YanHH3D segment host is not allowed');
  }

  const isDefifaSegment = YAN_SEGMENT_HOSTS.has(host)
    && /^\/file\/[a-f0-9-]{36}\/[a-z0-9_-]{1,200}\.png$/i.test(url.pathname);
  const isTikTokSegment = YAN_TIKTOK_SEGMENT_HOST.test(host)
    && /^\/ad-site-i18n-sg\/[a-z0-9]+~tplv-d5opwmad15-ttam-origin\.image$/i.test(url.pathname)
    && /^\d{8,12}$/.test(url.searchParams.get('x-expires') || '')
    && (url.searchParams.get('x-signature') || '').length >= 20;
  const isTikTokAdsSegment = YAN_TIKTOK_ADS_SEGMENT_HOST.test(host)
    && /^\/obj\/ad-site-i18n\/[a-f0-9]{32}$/i.test(url.pathname)
    && /^\d{8,12}$/.test(url.searchParams.get('x-expires') || '')
    && (url.searchParams.get('x-signature') || '').length >= 20;

  if (url.pathname.length > 500 || (!isDefifaSegment && !isTikTokSegment && !isTikTokAdsSegment)) {
    throw new Error('Invalid YanHH3D segment path');
  }
  return url;
}

async function resolveYanPlaylist(value, resolverOrigin) {
  const playerUrl = validateYanPlayerUrl(value);
  const playerResponse = await timedFetch(playerUrl, {
    headers: siteHeaders(YAN_SITE_ORIGIN),
  });
  if (!playerResponse.ok) throw new Error(`YanHH3D player HTTP ${playerResponse.status}`);
  const html = await playerResponse.text();
  // Playlist URL candidates, in order. The player page carries it in one of
  // three forms: data-obf (old rptcdn format, pU), data-stream (streamrpt2
  // format A: {playerUrl}/stream), data-stream-url (streamrpt2 format B:
  // direct /stream/m3u8/{uuid}.m3u8). Some streamrpt2 backends serve a
  // degraded player page with no data at all, so the two deterministic
  // derivations are tried last.
  const candidates = [];
  const encoded = html.match(/\bdata-obf=["']([^"']+)["']/i)?.[1];
  if (encoded) {
    let player;
    try { player = JSON.parse(atob(encoded)); } catch (_) { throw new Error('YanHH3D player data is invalid'); }
    candidates.push(validateYanPlaylistUrl(player?.pU, playerUrl));
  }
  const stream = html.match(/\bdata-stream=["']([^"']+)["']/i)?.[1];
  if (stream) {
    const streamUrl = new URL(stream, playerUrl);
    if (streamUrl.origin !== playerUrl.origin || streamUrl.pathname !== `${playerUrl.pathname}/stream`) {
      throw new Error('Invalid YanHH3D stream URL');
    }
    candidates.push(streamUrl);
  }
  const streamUrl2 = html.match(/\bdata-stream-url=["']([^"']+)["']/i)?.[1];
  if (streamUrl2) {
    const u = new URL(streamUrl2, playerUrl);
    if (u.origin !== playerUrl.origin || !/^\/stream\/m3u8\/[a-f0-9-]{36}\.m3u8$/i.test(u.pathname)) {
      throw new Error('Invalid YanHH3D stream URL');
    }
    candidates.push(u);
  }
  if (playerUrl.hostname === 'streamrpt2.site' || playerUrl.hostname.endsWith('.streamrpt2.site')) {
    candidates.push(new URL(`${playerUrl.pathname}/stream`, playerUrl.origin));
    const uuid = playerUrl.pathname.match(/([a-f0-9-]{36})\.m3u8$/i)?.[1];
    if (uuid) candidates.push(new URL(`/stream/m3u8/${uuid}.m3u8`, playerUrl.origin));
  }
  if (!candidates.length) throw new Error('YanHH3D player data not found');
  let lastError;
  for (const playlistUrl of candidates) {
    try {
      const playlistResponse = await timedFetch(playlistUrl, {
        headers: { 'User-Agent': UA, Referer: playerUrl.href, Origin: playerUrl.origin, Accept: '*/*' },
      });
      if (!playlistResponse.ok) throw new Error(`YanHH3D playlist HTTP ${playlistResponse.status}`);
      const text = await playlistResponse.text();
      if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('YanHH3D playlist is not HLS');
      return text.split(/\r?\n/).map(line => {
        const v = line.trim();
        if (!v || v.startsWith('#')) return line;
        const segment = validateYanSegmentUrl(v);
        return `${resolverOrigin}/yan/segment?url=${encodeURIComponent(segment.href)}`;
      }).join('\n');
    } catch (e) { lastError = e; }
  }
  throw lastError || new Error('YanHH3D player data not found');
}

async function proxyYanSegment(request) {
  const target = validateYanSegmentUrl(new URL(request.url).searchParams.get('url'));
  const headers = { 'User-Agent': UA, Referer: `${YAN_SITE_ORIGIN}/`, Accept: '*/*' };
  const response = await timedFetch(target, { headers });
  if (!response.ok) throw new Error(`YanHH3D segment HTTP ${response.status}`);
  const source = new Uint8Array(await response.arrayBuffer());
  let transportOffset = -1;
  const scanLimit = Math.min(source.length - 376, 4096);
  for (let index = 0; index < scanLimit; index += 1) {
    if (source[index] === 0x47 && source[index + 188] === 0x47 && source[index + 376] === 0x47) {
      transportOffset = index;
      break;
    }
  }
  if (transportOffset < 0) throw new Error('YanHH3D segment is not MPEG-TS');
  const body = source.slice(transportOffset);
  return new Response(body, { status: 200, headers: corsHeaders({
    'Content-Type': 'video/mp2t',
    'Cache-Control': 'public, max-age=86400',
    'Content-Length': String(body.byteLength),
  }) });
}

export async function resolvePlaylist(slugValue, episodeValue, resolverOrigin = '') {
  const slug = validateSlug(slugValue);
  const episode = validateEpisode(episodeValue);
  let lastError;
  for (const force of [false, true]) {
    for (const origin of await originCandidates(force)) {
      try {
        const postId = await findPostId(origin, slug);
        const player = await getPlayerData(origin, slug, episode, postId);
        if (!player?.status) throw new Error('HH3D player không khả dụng');
        if (player.type === 'embed' && player.embed_url) {
          const playlist = await resolveEmbedPlaylist(player.embed_url, origin, resolverOrigin);
          return { playlist, origin, label: player.label || '1080', skipTime: player.skip_time || 0 };
        }
        if (player.type !== 'hls' || !allowedPlaylistUrl(player.file)) {
          throw new Error('HH3D không trả về nguồn phát hợp lệ');
        }
        const playlistResponse = await timedFetch(player.file, {
          headers: { 'User-Agent': UA, Referer: `${origin}/`, Accept: '*/*' },
        });
        if (!playlistResponse.ok) throw new Error(`HH3D playlist HTTP ${playlistResponse.status}`);
        const playlist = absolutizePlaylist(await playlistResponse.text(), player.file, resolverOrigin);
        if (!playlist.trimStart().startsWith('#EXTM3U')) throw new Error('Dữ liệu nhận được không phải HLS');
        return { playlist, origin, label: player.label || '1080', skipTime: player.skip_time || 0 };
      } catch (error) {
        lastError = error;
        originCache.expiresAt = 0;
      }
    }
  }
  throw lastError || new Error('Không lấy được nguồn HH3D');
}


// ---- AnimeTVN (Hydrax/Abyss) MP4 segment proxy ----
const ATVN_SEGMENT_SIZE = 2097152;
const atvnSourceCache = new Map();

function md5Hex(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const S = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
  const K = [];
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296);
  const origLen = bytes.length;
  const paddedLen = (((origLen + 9 + 63) >> 6) << 6);
  const msg = new Uint8Array(paddedLen);
  msg.set(bytes);
  msg[origLen] = 0x80;
  const view = new DataView(msg.buffer);
  view.setUint32(paddedLen - 8, (origLen << 3) >>> 0, true);
  view.setUint32(paddedLen - 4, Math.floor(origLen / 536870912), true);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const rotl = (x, c) => ((x << c) | (x >>> (32 - c))) | 0;
  for (let off = 0; off < paddedLen; off += 64) {
    const M = [];
    for (let i = 0; i < 16; i++) M[i] = view.getInt32(off + i * 4, true);
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      F = (F + A + K[i] + M[g]) | 0;
      A = D; D = C; C = B;
      B = (B + rotl(F, S[i])) | 0;
    }
    a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
  }
  return [a0, b0, c0, d0].map((word) => {
    let hex = '';
    for (let i = 0; i < 4; i++) hex += ((word >>> (i * 8)) & 0xff).toString(16).padStart(2, '0');
    return hex;
  }).join('');
}

async function aesCtr(keyHex, dataBytes) {
  const keyBytes = new TextEncoder().encode(keyHex);
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CTR' }, false, ['encrypt', 'decrypt']);
  const out = await crypto.subtle.encrypt(
    { name: 'AES-CTR', counter: keyBytes.slice(0, 16), length: 128 }, key, dataBytes);
  return new Uint8Array(out);
}

async function atvnSources(slug) {
  const cached = atvnSourceCache.get(slug);
  if (cached && Date.now() - cached.time < 60 * 60 * 1000) return cached.info;
  const response = await timedFetch(`https://playhydrax.com/?v=${encodeURIComponent(slug)}`, {
    headers: { 'User-Agent': UA, Referer: 'https://animetvn.gay/' },
  });
  if (!response.ok) throw new Error(`Hydrax embed HTTP ${response.status}`);
  const html = await response.text();
  const match = html.match(/const datas = "([^"]+)"/);
  if (!match) throw new Error('Không tìm thấy datas Hydrax');
  const datas = JSON.parse(atob(match[1]).split('').map((c) => String.fromCharCode(c.charCodeAt(0))).join(''));
  const keyHex = md5Hex(`${datas.user_id}:${datas.slug}:${datas.md5_id}`);
  const cipherBytes = Uint8Array.from(datas.media, (c) => c.charCodeAt(0) & 0xff);
  const plain = await aesCtr(keyHex, cipherBytes);
  const media = JSON.parse(new TextDecoder().decode(plain));
  const sources = (media?.mp4?.sources || []).filter((s) => s && s.size && s.sub && s.res_id);
  if (!sources.length) throw new Error('Hydrax không có nguồn MP4');
  const domains = media?.mp4?.domains || [];
  for (const source of sources) {
    const domain = domains.find((d) => typeof d === 'string' && d.startsWith(`${source.sub}.`));
    source.host = domain || `${source.sub}.sssrr.org`;
    if (!/^[a-z0-9-]+\.[a-z0-9-]+\.[a-z]{2,}$/i.test(source.host)) throw new Error('Hydrax host không hợp lệ');
  }
  const info = { md5Id: datas.md5_id, sources };
  atvnSourceCache.set(slug, { time: Date.now(), info });
  return info;
}

async function atvnSegmentToken(md5Id, source, index) {
  const sizeDigits = Uint8Array.from(String(source.size), (c) => c.charCodeAt(0) - 48);
  const keyHex = md5Hex(sizeDigits);
  const path = `/mp4/${md5Id}/${source.res_id}/${source.size}/${ATVN_SEGMENT_SIZE}/${index}`;
  const encrypted = await aesCtr(keyHex, new TextEncoder().encode(path));
  const first = btoa(String.fromCharCode(...encrypted)).replace(/=/g, '');
  return btoa(first).replace(/=/g, '');
}

async function atvnFetchSegment(info, source, index) {
  const token = await atvnSegmentToken(info.md5Id, source, index);
  const url = `https://${source.host}/sora/${source.size}/${token}`;
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await timedFetch(url, {
        headers: { 'User-Agent': UA, Referer: 'https://abysscdn.com/' },
      }, 60000);
      if (!response.ok) throw new Error(`Segment HTTP ${response.status}`);
      return new Uint8Array(await response.arrayBuffer());
    } catch (error) { lastError = error; }
  }
  throw lastError || new Error('Không tải được segment AnimeTVN');
}

async function atvnPlay(request, url) {
  const slug = String(url.searchParams.get('v') || '');
  if (!/^[A-Za-z0-9_-]{6,24}$/.test(slug)) throw new Error('Invalid AnimeTVN slug');
  const quality = String(url.searchParams.get('q') || '');
  const info = await atvnSources(slug);
  const sorted = [...info.sources].sort((a, b) =>
    (parseInt(b.label, 10) || 0) - (parseInt(a.label, 10) || 0));
  const source = sorted.find((s) => s.label === quality) || sorted[0];
  const total = source.size;
  let start = 0, end = total - 1, partial = false;
  const range = request.headers.get('Range');
  const rangeMatch = range && range.match(/^bytes=(\d*)-(\d*)$/);
  if (rangeMatch && (rangeMatch[1] || rangeMatch[2])) {
    partial = true;
    if (!rangeMatch[1]) {
      const suffix = Number.parseInt(rangeMatch[2], 10);
      start = Math.max(0, total - suffix);
    } else {
      start = Number.parseInt(rangeMatch[1], 10);
      if (rangeMatch[2]) end = Math.min(total - 1, Number.parseInt(rangeMatch[2], 10));
    }
    if (start > end || start >= total) {
      return new Response(null, { status: 416, headers: corsHeaders({
        'Content-Range': `bytes */${total}`, 'Accept-Ranges': 'bytes',
      }) });
    }
  }
  const headers = corsHeaders({
    'Content-Type': 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Content-Length': String(end - start + 1),
    'Cache-Control': 'no-store',
    'X-ATVN-Quality': source.label || '',
    'X-ATVN-Version': BUILD_VERSION,
    ...(partial ? { 'Content-Range': `bytes ${start}-${end}/${total}` } : {}),
  });
  if (request.method === 'HEAD') return new Response(null, { status: partial ? 206 : 200, headers });
  let position = start;
  let segmentIndex = Math.floor(start / ATVN_SEGMENT_SIZE);
  let segmentPromise = atvnFetchSegment(info, source, segmentIndex);
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        if (position > end) { controller.close(); return; }
        const segment = await segmentPromise;
        const segStart = segmentIndex * ATVN_SEGMENT_SIZE;
        const from = position - segStart;
        const to = Math.min(segment.length, end - segStart + 1);
        if (from >= to) throw new Error('Segment AnimeTVN ngắn bất thường');
        controller.enqueue(segment.subarray(from, to));
        position = segStart + to;
        if (position <= end) {
          segmentIndex += 1;
          segmentPromise = atvnFetchSegment(info, source, segmentIndex);
        }
      } catch (error) {
        controller.error(error);
      }
    },
  });
  return new Response(stream, { status: partial ? 206 : 200, headers });
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders() });
    const url = new URL(request.url);
    if (url.pathname === '/health') {
      return json({ ok: true, service: 'hh3d-stream-resolver', version: BUILD_VERSION,
        origin: await discoverOrigin() }, 200, {
        'Cache-Control': 'no-store',
      });
    }
    if (url.pathname === '/catalog' && request.method === 'GET') {
      try {
        const cached = await cachedResponse(request);
        if (cached) return cached;
        const search = String(url.searchParams.get('search') || '').trim().slice(0, 120);
        const skip = Math.max(0, Number.parseInt(url.searchParams.get('skip') || '0', 10) || 0);
        const items = await catalogData(search, skip);
        const metas = items.map(item => ({ id: `hh3d:${item.slug}`, type: 'series', name: item.title,
          poster: item.poster || undefined, posterShape: 'poster' }));
        return storeResponse(request, json({ items, metas, cacheMaxAge: 3600 }, 200, {
          'Cache-Control': search ? 'public, max-age=900' : 'public, max-age=3600',
        }));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return json({ error: message, items: [] }, 502, { 'Cache-Control': 'no-store' });
      }
    }
    if (url.pathname === '/meta' && request.method === 'GET') {
      try {
        const cached = await cachedResponse(request);
        if (cached) return cached;
        const data = await metaData(url.searchParams.get('slug'));
        const id = `hh3d:${data.slug}`;
        const videos = data.episodes.map(episode => ({ id: `${id}:1:${episode}`, title: `Tập ${episode}`,
          season: Math.floor((episode - 1) / 50) + 1, episode: (episode - 1) % 50 + 1 }));
        return storeResponse(request, json({ ...data, meta: { id, type: 'series', name: data.title, poster: data.poster || undefined,
          background: data.poster || undefined, description: data.description, videos } }, 200, {
          'Cache-Control': 'public, max-age=3600',
        }));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return json({ error: message }, /Invalid/.test(message) ? 400 : 502, { 'Cache-Control': 'no-store' });
      }
    }
    if (request.method === 'HEAD' && url.pathname === '/resolve') {
      try {
        validateSlug(url.searchParams.get('slug'));
        validateEpisode(url.searchParams.get('ep'));
        return new Response(null, {
          status: 200,
          headers: corsHeaders({
            'Content-Type': 'application/vnd.apple.mpegurl',
            'Cache-Control': 'no-store',
          }),
        });
      } catch (error) {
        return new Response(null, { status: 400, headers: corsHeaders({ 'Cache-Control': 'no-store' }) });
      }
    }
    if (request.method === 'HEAD' && url.pathname === '/segment') {
      try {
        validateSegmentUrl(url.searchParams.get('url'));
        return new Response(null, {
          status: 200,
          headers: corsHeaders({
            'Content-Type': 'video/mp2t',
            'Cache-Control': 'public, max-age=86400',
          }),
        });
      } catch (error) {
        return new Response(null, { status: 400, headers: corsHeaders({ 'Cache-Control': 'no-store' }) });
      }
    }
    if (url.pathname === '/segment' && request.method === 'GET') {
      try {
        return await proxySegment(request, await discoverOrigin());
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return json({ error: message }, /not allowed|Invalid/i.test(message) ? 400 : 502, {
          'Cache-Control': 'no-store',
        });
      }
    }
    if (url.pathname === '/yan/resolve' && request.method === 'GET') {
      try {
        const playlist = await resolveYanPlaylist(url.searchParams.get('url'), url.origin);
        return new Response(playlist, { status: 200, headers: corsHeaders({
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Cache-Control': 'no-store',
        }) });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return json({ error: message }, /not allowed|Invalid/i.test(message) ? 400 : 502, {
          'Cache-Control': 'no-store',
        });
      }
    }
    if (url.pathname === '/yan/segment' && request.method === 'GET') {
      try {
        return await proxyYanSegment(request);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return json({ error: message }, /not allowed|Invalid/i.test(message) ? 400 : 502, {
          'Cache-Control': 'no-store',
        });
      }
    }
    if (url.pathname === '/hhtq/catalog' && request.method === 'GET') {
      try {
        const cached = await cachedResponse(request);
        if (cached) return cached;
        const skip = Math.max(0, Number.parseInt(url.searchParams.get('skip') || '0', 10) || 0);
        const items = await hhtqCatalogData(skip);
        const metas = items.map(item => ({ id: `hhtq:${item.id}`, type: 'series', name: item.title,
          poster: item.poster || undefined, posterShape: 'poster' }));
        return storeResponse(request, json({ items, metas, cacheMaxAge: 3600 }, 200, {
          'Cache-Control': 'public, max-age=3600',
        }));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return json({ error: message, items: [] }, 502, { 'Cache-Control': 'no-store' });
      }
    }
    if (url.pathname === '/hhtq/meta' && request.method === 'GET') {
      try {
        const cached = await cachedResponse(request);
        if (cached) return cached;
        const data = await hhtqMetaData(url.searchParams.get('id'));
        const id = `hhtq:${data.id}`;
        const videos = data.episodes.map(episode => ({ id: `${id}:1:${episode}`, title: `Tập ${episode}`,
          season: Math.floor((episode - 1) / 50) + 1, episode: (episode - 1) % 50 + 1 }));
        return storeResponse(request, json({ ...data, meta: { id, type: 'series', name: data.title, poster: data.poster || undefined,
          background: data.poster || undefined, description: data.description, videos } }, 200, {
          'Cache-Control': 'public, max-age=3600',
        }));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return json({ error: message }, /Invalid/.test(message) ? 400 : 502, { 'Cache-Control': 'no-store' });
      }
    }
    if (request.method === 'HEAD' && url.pathname === '/hhtq/resolve') {
      try {
        validateHhtqId(url.searchParams.get('id'));
        validateEpisode(url.searchParams.get('ep'));
        return new Response(null, {
          status: 200,
          headers: corsHeaders({
            'Content-Type': 'application/vnd.apple.mpegurl',
            'Cache-Control': 'no-store',
          }),
        });
      } catch (error) {
        return new Response(null, { status: 400, headers: corsHeaders({ 'Cache-Control': 'no-store' }) });
      }
    }
    if (request.method === 'HEAD' && url.pathname === '/hhtq/segment') {
      try {
        validateHhtqSegmentUrl(url.searchParams.get('url'));
        return new Response(null, {
          status: 200,
          headers: corsHeaders({
            'Content-Type': 'video/mp2t',
            'Cache-Control': 'public, max-age=86400',
          }),
        });
      } catch (error) {
        return new Response(null, { status: 400, headers: corsHeaders({ 'Cache-Control': 'no-store' }) });
      }
    }
    if (url.pathname === '/hhtq/segment' && request.method === 'GET') {
      try {
        return await proxyHhtqSegment(request);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return json({ error: message }, /not allowed|Invalid/i.test(message) ? 400 : 502, {
          'Cache-Control': 'no-store',
        });
      }
    }
    if (url.pathname === '/hhtq/resolve' && request.method === 'GET') {
      try {
        const result = await resolveHhtqPlaylist(url.searchParams.get('id'), url.searchParams.get('ep'), url.origin);
        if (result.redirect) {
          // Direct file source (e.g. Archive.org MP4): hand the player the file URL.
          return new Response(null, {
            status: 302,
            headers: corsHeaders({
              Location: result.redirect,
              'Cache-Control': 'no-store',
              'X-HHTQ-Origin': result.origin,
              'X-HHTQ-Quality': result.label,
              'X-HHTQ-Version': BUILD_VERSION,
            }),
          });
        }
        return new Response(result.playlist, {
          status: 200,
          headers: corsHeaders({
            'Content-Type': 'application/vnd.apple.mpegurl',
            'Cache-Control': 'no-store',
            'X-HHTQ-Origin': result.origin,
            'X-HHTQ-Quality': result.label,
            'X-HHTQ-Version': BUILD_VERSION,
          }),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const status = /Invalid/.test(message) ? 400 : 502;
        return json({ error: message }, status, { 'Cache-Control': 'no-store' });
      }
    }
    if (url.pathname === '/atvn/play' && (request.method === 'GET' || request.method === 'HEAD')) {
      try {
        return await atvnPlay(request, url);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return json({ error: message }, /Invalid/.test(message) ? 400 : 502, {
          'Cache-Control': 'no-store',
        });
      }
    }
    if (url.pathname !== '/resolve' || request.method !== 'GET') {
      return json({ error: 'Not found' }, 404);
    }
    try {
      const result = await resolvePlaylist(url.searchParams.get('slug'), url.searchParams.get('ep'), url.origin);
      if (ctx?.waitUntil) {
        ctx.waitUntil(prewarmInitialSegments(result.playlist, url.origin, result.origin));
      }
      return new Response(result.playlist, {
        status: 200,
        headers: corsHeaders({
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Cache-Control': 'no-store',
          'X-HH3D-Origin': result.origin,
          'X-HH3D-Quality': result.label,
          'X-HH3D-Version': BUILD_VERSION,
        }),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = /Invalid/.test(message) ? 400 : /không tìm thấy/i.test(message) ? 404 : 502;
      return json({ error: message }, status, { 'Cache-Control': 'no-store' });
    }
  },
};
