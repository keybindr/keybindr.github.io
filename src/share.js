const B64_PREFIX = 'b64:';
const GZ_PREFIX  = 'gz:';
const THRESHOLD  = 2000;

function toB64url(str) {
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(str) {
  return atob(str.replace(/-/g, '+').replace(/_/g, '/'));
}

function bytesToBinary(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return bin;
}

function binaryToBytes(bin) {
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// btoa() only accepts Latin-1, so text is UTF-8 encoded first — otherwise any
// Cyrillic, CJK, or symbol character in a layout makes it throw.
function utf8ToB64url(str) {
  return toB64url(bytesToBinary(new TextEncoder().encode(str)));
}

function b64urlToUtf8(str) {
  const bin = fromB64url(str);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(binaryToBytes(bin));
  } catch {
    // Links created before UTF-8 encoding was added hold raw Latin-1.
    return bin;
  }
}

async function gzipB64(str) {
  const bytes = new TextEncoder().encode(str);
  const cs = new CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const buf = await new Response(cs.readable).arrayBuffer();
  return toB64url(bytesToBinary(new Uint8Array(buf)));
}

async function gunzipB64(str) {
  const b = binaryToBytes(fromB64url(str));
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  writer.write(b);
  writer.close();
  const buf = await new Response(ds.readable).arrayBuffer();
  return new TextDecoder().decode(buf);
}

/**
 * Encodes the current layout into a shareable URL fragment.
 * Payloads under THRESHOLD bytes are base64-encoded; larger payloads are
 * gzip-compressed first (when CompressionStream is available).
 * @param {Array}  formats    - Array of format objects
 * @param {string} layoutName - Top-level layout name
 * @param {Object} settings   - { physicalLayout, language, mouseModel, hotasModel }
 * @returns {Promise<string>} Full URL with #layout=... hash
 */
export async function encodeShareUrl(formats, layoutName, settings = {}) {
  const payload = JSON.stringify({
    layoutName,
    physicalLayout: settings.physicalLayout ?? 'ansi-104',
    language:       settings.language       ?? 'en-US',
    mouseModel:     settings.mouseModel     ?? 'custom',
    hotasModel:     settings.hotasModel     ?? 'custom',
    formats,
  });
  let hash;
  if (payload.length > THRESHOLD && typeof CompressionStream !== 'undefined') {
    const encoded = await gzipB64(payload);
    hash = GZ_PREFIX + encoded;
  } else {
    hash = B64_PREFIX + utf8ToB64url(payload);
  }
  const url = new URL(window.location.href);
  url.hash = 'layout=' + hash;
  return url.toString();
}

/**
 * Decodes a share-link hash into its raw JSON payload. The result is
 * untrusted — pass it through sanitizeSharedLayout() before using it.
 * Returns null when the hash is not a share link or cannot be decoded.
 */
export async function decodeShareHash(hash) {
  if (!hash) return null;
  const match = hash.match(/^#?layout=(.+)$/);
  if (!match) return null;
  const raw = match[1];
  try {
    let json;
    if (raw.startsWith(GZ_PREFIX)) {
      json = await gunzipB64(raw.slice(GZ_PREFIX.length));
    } else if (raw.startsWith(B64_PREFIX)) {
      json = b64urlToUtf8(raw.slice(B64_PREFIX.length));
    } else {
      return null;
    }
    return JSON.parse(json);
  } catch {
    return null;
  }
}
