const DAY = 86400;
const TOKEN = /^[a-f0-9]{64}$/;
const REVISION = /^(0|[a-f0-9-]{36})$/;
const LIBRARY_LIMIT = 24 * 1024 * 1024;
const now = () => Math.floor(Date.now() / 1000);
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const random = size => hex(crypto.getRandomValues(new Uint8Array(size)));
const hash = async value => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-Match, If-None-Match, Accept',
  'Access-Control-Expose-Headers': 'ETag, X-Library-Revision, X-Library-Protocol',
  'Access-Control-Max-Age': '86400',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff'
};

const json = (value, status = 200) => Response.json(value, { status, headers });
const failure = (error, status) => json({ error }, status);
const empty = (status, etag) => new Response(null, { status, headers: etag ? { ...headers, ETag: etag, 'X-Library-Revision': etag } : headers });
const tag = revision => '"' + revision + '"';

class BodyTooLarge extends Error {}

async function readBody(request, limit) {
  if (Number(request.headers.get('Content-Length')) > limit) throw new BodyTooLarge();
  if (!request.body) return '';
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const parts = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new BodyTooLarge();
      }
      parts.push(decoder.decode(value, { stream: true }));
    }
    parts.push(decoder.decode());
    return parts.join('');
  } finally {
    reader.releaseLock();
  }
}

function hasHomeServer(row, env) {
  return !!(env.NAVIDROME && env.NAVIDROME_GATEWAY_KEY && row.id === env.OWNER_GITHUB_ID);
}

function publicAccount(row, env) {
  return { id: row.id, login: row.login, owner: row.id === env.OWNER_GITHUB_ID,
    ...(hasHomeServer(row, env) ? { navidrome: true } : {}) };
}

// Build a fresh request to the fixed, private gateway. Never forward a session,
// a client-selected upstream address, or arbitrary Subsonic commands.
async function homeMusic(request, env, account, operation) {
  if (!hasHomeServer(account, env)) return failure('not_found', 404);
  const input = new URLSearchParams(await readBody(request, 8192));
  const form = new URLSearchParams({ apiKey: env.NAVIDROME_GATEWAY_KEY });
  if (operation === 'search3') {
    form.set('query', (input.get('query') || '').slice(0, 300));
    form.set('songCount', '60');
    form.set('albumCount', '0');
    form.set('artistCount', '0');
  } else if (operation !== 'ping') {
    const id = input.get('id') || '';
    if (!/^[a-zA-Z0-9_-]{1,96}$/.test(id)) return failure('invalid_request', 400);
    form.set('id', id);
    if (operation === 'getCoverArt') form.set('size', '480');
    else form.set('format', 'raw');
  }
  const upstream = await env.NAVIDROME.fetch(new Request('http://localhost/rest/' + operation + '.view', {
    method: 'POST', body: form.toString(), redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
  }));
  if (upstream.status !== 200) {
    await upstream.body?.cancel();
    return failure('unavailable', 503);
  }
  const output = new Headers({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  for (const field of ['content-type', 'content-length']) {
    if (upstream.headers.has(field)) output.set(field, upstream.headers.get(field));
  }
  return new Response(upstream.body, { headers: output });
}

function session(db, tokenHash) {
  return db.prepare(`SELECT accounts.id, login, revision FROM sessions
    JOIN accounts ON accounts.id = sessions.account_id
    WHERE sessions.hash = ? AND sessions.expires_at > ?`).bind(tokenHash, now()).first();
}

async function githubPost(path, fields) {
  const response = await fetch('https://github.com' + path, {
    method: 'POST',
    headers: { Accept: 'application/json' },
    body: new URLSearchParams(fields),
    redirect: 'manual'
  });
  const result = await response.json();
  if (!response.ok && !result.error) throw new Error('GitHub sign-in failed');
  return result;
}

async function passwordSignIn(request, env, register) {
  let data;
  try { data = JSON.parse(await readBody(request, 1024)); }
  catch (error) {
    if (error instanceof BodyTooLarge) throw error;
    return failure('invalid_request', 400);
  }
  const login = data?.username;
  if (typeof login !== 'string' || !/^[a-z0-9_]{3,32}$/.test(login) ||
      typeof data.proof !== 'string' || !TOKEN.test(data.proof)) return failure('invalid_request', 400);
  const db = env.DB;
  const row = await db.prepare('SELECT * FROM credentials WHERE username = ?').bind(login).first();
  const id = register ? 'local:' + crypto.randomUUID() : row?.account_id;
  // The client performs the expensive first pass. Add a random, per-account
  // salt here so the submitted credential is never stored in D1.
  const salt = register || !row ? random(16) : row.salt;
  const bytes = value => new TextEncoder().encode(value);
  const key = await crypto.subtle.importKey('raw', bytes(data.proof), 'PBKDF2', false, ['deriveBits']);
  const verifier = hex(new Uint8Array(await crypto.subtle.deriveBits({
    name: 'PBKDF2', hash: 'SHA-256', salt: bytes(salt), iterations: 25000
  }, key, 256)));
  if (!register && (!row || !crypto.subtle.timingSafeEqual(bytes(row.verifier), bytes(verifier)))) {
    return failure('invalid_credentials', 401);
  }
  if (register && row) return failure('username_taken', 409);
  const token = random(32);
  const statements = [];
  if (register) {
    // Existing installations require a unique value in the retired invite column.
    statements.push(db.prepare('INSERT INTO accounts (id, login, invite_hash) VALUES (?, ?, ?)').bind(id, login, id),
      db.prepare('INSERT INTO credentials VALUES (?, ?, ?, ?)').bind(login, id, salt, verifier));
  }
  statements.push(db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').bind(await hash(token), id, now() + 90 * DAY));
  try { await db.batch(statements); }
  catch (error) {
    if (register && /UNIQUE constraint failed: credentials.username/.test(error.message)) return failure('username_taken', 409);
    throw error;
  }
  return json({ token, user: publicAccount({ id, login }, env) }, register ? 201 : 200);
}

async function startSignIn(env) {
  if (!env.GITHUB_CLIENT_ID) return failure('unavailable', 503);
  const grant = await githubPost('/login/device/code', { client_id: env.GITHUB_CLIENT_ID });
  if (!grant.device_code || !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(grant.user_code || '') ||
      !Number.isSafeInteger(grant.expires_in) || !Number.isSafeInteger(grant.interval)) return failure('unavailable', 503);
  const token = random(32);
  const created = now();
  const interval = Math.max(5, grant.interval);
  const expiresAt = created + Math.min(900, grant.expires_in);
  await env.DB.prepare('INSERT INTO sign_ins VALUES (?, ?, ?, ?, ?, ?)')
    .bind(await hash(token), grant.device_code, null, expiresAt, interval, created + interval).run();
  return json({ token, code: grant.user_code, interval, expiresAt });
}

async function pollSignIn(env, tokenHash) {
  const db = env.DB;
  const active = await session(db, tokenHash);
  if (active) return json(publicAccount(active, env));
  const time = now();
  const flow = await db.prepare('SELECT * FROM sign_ins WHERE hash = ? AND expires_at > ?').bind(tokenHash, time).first();
  if (!flow) return failure('sign_in_expired', 401);
  const pending = (interval) => json({ interval }, 202);
  if (flow.next_poll > time) return pending(flow.next_poll - time);
  const reserved = await db.prepare('UPDATE sign_ins SET next_poll = ? WHERE hash = ? AND next_poll = ?')
    .bind(time + flow.interval, tokenHash, flow.next_poll).run();
  if (!reserved.meta.changes) return pending(flow.interval);
  const grant = await githubPost('/login/oauth/access_token', {
    client_id: env.GITHUB_CLIENT_ID,
    device_code: flow.device_code,
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
  });
  if (grant.error === 'authorization_pending') return pending(flow.interval);
  if (grant.error === 'slow_down') {
    const interval = Math.max(flow.interval + 5, Number(grant.interval) || 0);
    await db.prepare('UPDATE sign_ins SET interval = ?, next_poll = ? WHERE hash = ?')
      .bind(interval, now() + interval, tokenHash).run();
    return pending(interval);
  }
  if (['access_denied', 'expired_token', 'incorrect_device_code'].includes(grant.error)) {
    await db.prepare('DELETE FROM sign_ins WHERE hash = ?').bind(tokenHash).run();
    return failure('sign_in_expired', 401);
  }
  if (!grant.access_token) return failure('unavailable', 503);
  const response = await fetch('https://api.github.com/user', {
    headers: { Authorization: 'Bearer ' + grant.access_token, Accept: 'application/vnd.github+json', 'User-Agent': 'Undertone Accounts' },
    redirect: 'manual'
  });
  if (!response.ok) return failure('unavailable', 503);
  const profile = await response.json();
  const id = String(profile.id);
  const login = profile.login;
  if (!/^[1-9]\d{0,19}$/.test(id) || !/^[a-zA-Z0-9-]{1,39}$/.test(login || '')) return failure('unavailable', 503);
  const verifiedAt = now();
  await db.batch([
    db.prepare(`INSERT INTO accounts (id, login, invite_hash) VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET login=excluded.login`).bind(id, login, 'github:' + id),
    db.prepare('INSERT OR IGNORE INTO sessions VALUES (?, ?, ?)').bind(tokenHash, id, verifiedAt + 90 * DAY),
    db.prepare('DELETE FROM sign_ins WHERE hash = ?').bind(tokenHash)
  ]);
  return json(publicAccount({ id, login }, env));
}

// A negative part is an ordered list of SHA-256 digests, not user JSON. Legacy
// snapshots use nonnegative parts and remain readable without a bulk migration.
const MANIFEST = 'application/vnd.undertone.blocks+json';
const BLOCK_LIMIT = 96 * 1024;
const MAX_BLOCKS = 1024;
const syncHeaders = { ...headers, 'X-Library-Protocol': 'blocks-v1' };
const conflict = () => empty(412);

async function libraryBlock(request, db, account, digest) {
  if (request.headers.get('If-Match') !== tag(account.revision)) return conflict();
  if (request.method === 'GET') {
    const row = await db.prepare('SELECT body FROM library_blocks WHERE account_id = ? AND digest = ? AND staged_at = 0')
      .bind(account.id, digest).first();
    return row ? new Response(row.body, { headers }) : conflict();
  }
  if (request.method !== 'PUT') return failure('not_found', 404);
  const body = await readBody(request, BLOCK_LIMIT);
  if (!body || await hash(body) !== digest) return failure('invalid_request', 400);
  const size = new TextEncoder().encode(body).length;
  // Cap abandoned uploads per account, including very small blocks. Never
  // replace an existing live block or move it back into staging.
  const result = await db.prepare(`INSERT OR IGNORE INTO library_blocks
    SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND revision = ?)
    AND (SELECT count(*) < ? AND coalesce(sum(bytes),0) + ? <= ? FROM library_blocks
         WHERE account_id = ? AND staged_at > 0)`)
    .bind(account.id, digest, body, size, now(), account.id, account.revision,
      MAX_BLOCKS * 2, size, LIBRARY_LIMIT * 2, account.id).run();
  if (!result.meta.changes) {
    const row = await db.prepare(`SELECT revision, EXISTS(SELECT 1 FROM library_blocks
      WHERE account_id = ? AND digest = ?) AS present FROM accounts WHERE id = ?`)
      .bind(account.id, digest, account.id).first();
    if (row.revision !== account.revision) return conflict();
    if (!row.present) return failure('too_large', 413);
  }
  return empty(204);
}

async function commitBlocks(request, db, account) {
  let ids;
  const text = await readBody(request, MAX_BLOCKS * 68);
  try { ids = JSON.parse(text); } catch { return failure('invalid_request', 400); }
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_BLOCKS ||
      !ids.every(id => typeof id === 'string' && TOKEN.test(id))) return failure('invalid_request', 400);
  const manifest = JSON.stringify(ids);
  const revision = crypto.randomUUID();
  // Check existence and total bytes (including repetitions) in the same
  // transaction as the compare-and-swap. No library bodies enter this isolate.
  const publish = `EXISTS (SELECT 1 FROM accounts WHERE id = ? AND revision = ?)`;
  const [updated] = await db.batch([
    db.prepare(`UPDATE accounts SET revision = ? WHERE id = ? AND revision = ? AND
      (SELECT count(*) = ? AND sum(b.bytes) <= ? FROM json_each(?) j
        JOIN library_blocks b ON b.account_id = ? AND b.digest = j.value)`)
      .bind(revision, account.id, account.revision, ids.length, LIBRARY_LIMIT, manifest, account.id),
    db.prepare(`INSERT INTO library_parts SELECT ?, ?, -1, ? WHERE ${publish}`)
      .bind(account.id, revision, manifest, account.id, revision),
    db.prepare(`DELETE FROM library_parts WHERE account_id = ? AND revision = ? AND ${publish}`)
      .bind(account.id, account.revision, account.id, revision),
    db.prepare(`UPDATE library_blocks SET staged_at = 0 WHERE account_id = ? AND staged_at > 0
      AND digest IN (SELECT value FROM json_each(?)) AND ${publish}`)
      .bind(account.id, manifest, account.id, revision),
    db.prepare(`DELETE FROM library_blocks WHERE account_id = ?
      AND digest NOT IN (SELECT value FROM json_each(?)) AND ${publish}`)
      .bind(account.id, manifest, account.id, revision)
  ]);
  if (updated.meta.changes) return empty(204, tag(revision));
  const { results } = await db.prepare(`SELECT j.value AS missing FROM json_each(?) j
    WHERE NOT EXISTS (SELECT 1 FROM library_blocks b WHERE b.account_id = ? AND b.digest = j.value)`)
    .bind(manifest, account.id).all();
  const current = await db.prepare('SELECT revision FROM accounts WHERE id = ?').bind(account.id).first();
  if (current.revision !== account.revision) return conflict();
  return results.length ? json({ missing: results.map(row => row.missing) }, 409) : failure('too_large', 413);
}

async function getLibrary(request, db, account) {
  const etag = tag(account.revision);
  if (request.headers.get('If-None-Match') === etag) {
    return new Response(null, { status: 304, headers: { ...syncHeaders, ETag: etag, 'X-Library-Revision': etag } });
  }
  if (request.headers.get('Accept') === MANIFEST && account.revision !== '0') {
    // Legacy libraries are already split into UTF-8-safe parts. Let an
    // upgraded client fetch those individually on its first sync.
    const row = await db.prepare(`SELECT part, CASE WHEN part = -1 THEN body END AS manifest
      FROM library_parts WHERE account_id = ? AND revision = ? ORDER BY part DESC LIMIT 1`)
      .bind(account.id, account.revision).first();
    if (!row) return conflict();
    return new Response(row.manifest ?? JSON.stringify({ legacyParts: row.part + 1 }), {
      headers: { ...syncHeaders, 'Content-Type': MANIFEST, ETag: etag, 'X-Library-Revision': etag }
    });
  }
  const { results } = await db.prepare(`SELECT accounts.revision, library_parts.part, library_parts.body
    FROM accounts LEFT JOIN library_parts ON library_parts.account_id = accounts.id AND library_parts.revision = accounts.revision
    WHERE accounts.id = ? ORDER BY library_parts.part`).bind(account.id).all();
  const revision = tag(results[0].revision);
  let body = results.map(part => part.body || '').join('');
  if (results[0].part === -1) {
    // Older clients still receive the same complete version-1 JSON.
    const rows = await db.prepare(`SELECT b.body FROM json_each(?) j LEFT JOIN library_blocks b
      ON b.account_id = ? AND b.digest = j.value ORDER BY j.key`).bind(body, account.id).all();
    if (rows.results.some(row => row.body == null)) return failure('unavailable', 503);
    body = rows.results.map(row => row.body).join('');
  }
  return new Response(body, { headers: { ...syncHeaders, 'Content-Type': 'text/plain; charset=utf-8', ETag: revision, 'X-Library-Revision': revision } });
}

async function putLibrary(request, db, account) {
  const etag = request.headers.get('If-Match') || '';
  if (!etag.startsWith('"') || !etag.endsWith('"') || !REVISION.test(etag.slice(1, -1))) return failure('invalid_request', 400);
  if (etag !== tag(account.revision)) return empty(412);
  if (request.headers.get('Content-Type') === MANIFEST) return commitBlocks(request, db, account);
  let body;
  try {
    const source = request.headers.get('Content-Type') === 'application/gzip' && request.body
      ? { headers: request.headers, body: request.body.pipeThrough(new DecompressionStream('gzip')) }
      : request;
    body = await readBody(source, LIBRARY_LIMIT);
  } catch (error) {
    if (error instanceof BodyTooLarge) throw error;
    return failure('invalid_request', 400);
  }
  if (!body) return failure('invalid_request', 400);
  const revision = crypto.randomUUID();
  const statements = [
    db.prepare('UPDATE accounts SET revision = ? WHERE id = ? AND revision = ?')
      .bind(revision, account.id, account.revision),
    db.prepare(`DELETE FROM library_parts WHERE account_id = ? AND revision = ?
      AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND revision = ?)`)
      .bind(account.id, account.revision, account.id, revision)
  ];
  // Each part stays comfortably below D1's per-row byte limit, including Unicode.
  for (let offset = 0, part = 0; offset < body.length; part++) {
    let end = Math.min(offset + 200000, body.length);
    const last = body.charCodeAt(end - 1);
    if (end < body.length && last >= 0xd800 && last <= 0xdbff) end--;
    statements.push(db.prepare(`INSERT INTO library_parts
      SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND revision = ?)`)
      .bind(account.id, revision, part, body.slice(offset, end), account.id, revision));
    offset = end;
  }
  statements.push(db.prepare(`DELETE FROM library_blocks WHERE account_id = ?
    AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND revision = ?)`)
    .bind(account.id, account.id, revision));
  const [updated] = await db.batch(statements);
  return updated.meta.changes ? empty(204, tag(revision)) : empty(412);
}

// Only authenticated searches reach Genius. The provider key stays in a Worker secret.
async function geniusSearch(request, env, account) {
  if (!env.GENIUS_ACCESS_TOKEN) return failure('unavailable', 503);
  if (env.GENIUS_LIMIT && !(await env.GENIUS_LIMIT.limit({ key: account.id })).success) return failure('try_later', 429);
  const query = (await readBody(request, 4096)).trim();
  if (!query || query.length > 1500) return failure('invalid_request', 400);
  const url = new URL('https://api.genius.com/search');
  url.searchParams.set('q', query);
  const response = await fetch(url, {
    headers: { Authorization: 'Bearer ' + env.GENIUS_ACCESS_TOKEN, Accept: 'application/json' },
    signal: AbortSignal.timeout(8000), redirect: 'manual'
  });
  if (!response.ok) return failure('unavailable', 502);
  const hits = (await response.json()).response?.hits || [];
  return json({ hits: hits.filter(hit => hit.type === 'song').slice(0, 10).map(({ result }) => ({
    type: 'song', result: { title: result.title, url: result.url, primary_artist: { name: result.primary_artist?.name } }
  })) });
}

async function route(request, env) {
  const path = new URL(request.url).pathname;
  const method = request.method;
  if (method === 'OPTIONS') return empty(204);
  if (method === 'GET' && path === '/health') return json({ service: 'undertone-accounts' });
  if (method === 'POST' && ['/v1/sign-in', '/v1/login', '/v1/register'].includes(path)) {
    const key = request.headers.get('CF-Connecting-IP') || 'local';
    if (env.SIGN_IN_LIMIT && !(await env.SIGN_IN_LIMIT.limit({ key })).success) return failure('try_later', 429);
    return path === '/v1/sign-in' ? startSignIn(env) : passwordSignIn(request, env, path === '/v1/register');
  }
  const music = method === 'POST' && /^\/v1\/navidrome\/(ping|stream|download|search3|getCoverArt)$/.exec(path);
  const block = /^\/v1\/library\/blocks\/([a-f0-9]{64})$/.exec(path);
  const legacy = method === 'GET' && /^\/v1\/library\/parts\/(\d{1,3})$/.exec(path);
  if (!legacy && !block && !music && !['/v1/sign-in/poll', '/v1/session', '/v1/library', '/v1/genius'].includes(path)) return failure('not_found', 404);
  const token = /^Bearer (\w+)$/.exec(request.headers.get('Authorization') || '')?.[1] || '';
  if (!TOKEN.test(token)) return failure('signed_out', 401);
  const tokenHash = await hash(token);
  if (method === 'POST' && path === '/v1/sign-in/poll') return pollSignIn(env, tokenHash);
  const account = await session(env.DB, tokenHash);
  if (!account) return failure('signed_out', 401);
  if (legacy) {
    if (request.headers.get('If-Match') !== tag(account.revision)) return conflict();
    const row = await env.DB.prepare('SELECT body FROM library_parts WHERE account_id = ? AND revision = ? AND part = ?')
      .bind(account.id, account.revision, Number(legacy[1])).first();
    return row ? new Response(row.body, { headers }) : conflict();
  }
  if (block) return libraryBlock(request, env.DB, account, block[1]);
  if (music) return homeMusic(request, env, account, music[1]);
  if (method === 'POST' && path === '/v1/genius') return geniusSearch(request, env, account);
  if (method === 'GET' && path === '/v1/session') return json(publicAccount(account, env));
  if (method === 'DELETE' && path === '/v1/session') {
    await env.DB.prepare('DELETE FROM sessions WHERE hash = ?').bind(tokenHash).run();
    return empty(204);
  }
  if (method === 'GET' && path === '/v1/library') return getLibrary(request, env.DB, account);
  if (method === 'PUT' && path === '/v1/library') return putLibrary(request, env.DB, account);
  return failure('not_found', 404);
}

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (error) {
      if (error instanceof BodyTooLarge) return failure('too_large', 413);
      console.error('Undertone accounts request failed', { type: error.name });
      return failure('unavailable', 503);
    }
  },
  async scheduled(_event, env) {
    const time = now();
    const db = env.DB;
    await db.batch([
      db.prepare('DELETE FROM library_blocks WHERE staged_at > 0 AND staged_at <= ?').bind(time - DAY),
      db.prepare('DELETE FROM invites WHERE expires_at <= ?').bind(time),
      db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(time),
      db.prepare('DELETE FROM sign_ins WHERE expires_at <= ?').bind(time)
    ]);
  }
};
