// The pieces concatenate to ordinary version-1 JSON. They are never audio files.
export const manifestType = 'application/vnd.undertone.blocks+json';
const limit = 24 * 1024 * 1024;
const minimum = 32 * 1024;
const maximum = 96 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

async function digest(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

// A boundary depends on the preceding bytes, not its absolute offset. Inserting
// a new song near the start can therefore reuse later blocks. Prefer ASCII
// boundaries and fall back to a code point boundary in long non-ASCII runs.
function* pieces(bytes) {
  let start = 0;
  let rolling = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (i - start >= minimum && bytes[i] < 128 && ((rolling & 32767) === 0 || i - start >= maximum - 4)) {
      yield bytes.subarray(start, i);
      start = i;
    } else if (i - start === maximum) {
      let cut = i;
      while ((bytes[cut] & 192) === 128) cut--;
      yield bytes.subarray(start, cut);
      start = cut;
    }
    rolling = (rolling << 1) + Math.imul(bytes[i] ^ 0x5b, 0x9e3779b1);
  }
  if (start < bytes.length) yield bytes.subarray(start);
}

export async function libraryBlocks(snapshot) {
  const ids = [], blocks = new Map();
  let size = 0;
  async function add(text) {
    const bytes = encoder.encode(text);
    size += bytes.length;
    if (size > limit) throw new Error('too_large');
    for (const piece of pieces(bytes)) {
      const id = await digest(piece);
      ids.push(id);
      blocks.set(id, decoder.decode(piece));
    }
  }
  const fields = Object.entries(snapshot);
  for (const [i, [key, value]] of fields.entries()) {
    const prefix = (i ? ',' : '{') + JSON.stringify(key) + ':';
    const suffix = i === fields.length - 1 ? '}' : '';
    if (key === 'playlists' && value.length && value.length <= 128) {
      for (const [index, list] of value.entries()) {
        await add((index ? ',' : prefix + '[') + JSON.stringify(list) + (index === value.length - 1 ? ']' + suffix : ''));
      }
    } else await add(prefix + JSON.stringify(value) + suffix);
  }
  return { ids, blocks };
}

async function transfer(ids, run) {
  const pending = [...new Set(ids)];
  async function next() {
    while (pending.length) {
      try { await run(pending.shift()); }
      catch (error) { pending.length = 0; throw error; }
    }
  }
  const results = await Promise.allSettled(Array.from({ length: Math.min(3, pending.length) }, next));
  const failure = results.find(item => item.status === 'rejected');
  if (failure) throw failure.reason;
}

function check(reply) {
  if (reply.ok) return;
  if (reply.status === 412) throw new Error('conflict');
  if (reply.status === 401) throw new Error('signed_out');
  if (reply.status === 413) throw new Error('too_large');
  throw new Error('offline');
}

export async function pushBlocks(snapshot, send) {
  const { ids, blocks } = await libraryBlocks(snapshot);
  const manifest = JSON.stringify(ids);
  const commit = () => send('library', { method: 'PUT', body: manifest, type: manifestType });
  let reply = await commit();
  if (reply.status !== 409) return reply;
  const { missing } = JSON.parse(reply.text);
  if (!Array.isArray(missing) || !missing.length || !missing.every(id => blocks.has(id))) throw new Error('invalid_library');
  await transfer(missing, async id => check(await send('library/blocks/' + id, { method: 'PUT', body: blocks.get(id) })));
  return commit();
}

export async function pullBlocks(text, base, send) {
  const ids = JSON.parse(text);
  if (Number.isInteger(ids?.legacyParts) && ids.legacyParts > 0 && ids.legacyParts <= 128) {
    const parts = new Array(ids.legacyParts);
    await transfer([...parts.keys()], async index => {
      const reply = await send('library/parts/' + index, { method: 'GET' });
      check(reply);
      parts[index] = reply.text;
    });
    return parts.join('');
  }
  if (!Array.isArray(ids) || !ids.length || ids.length > 1024 || !ids.every(id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id))) {
    throw new Error('invalid_library');
  }
  const { blocks } = await libraryBlocks(base);
  await transfer(ids.filter(id => !blocks.has(id)), async id => {
    const reply = await send('library/blocks/' + id, { method: 'GET' });
    check(reply);
    if (await digest(encoder.encode(reply.text)) !== id) throw new Error('offline');
    blocks.set(id, reply.text);
  });
  return ids.map(id => blocks.get(id)).join('');
}
