/* Web Push (RFC 8291 / aes128gcm) + VAPID (RFC 8292) بدون أي مكتبات خارجية.
   يعمل على Cloudflare Workers وعلى Node 18+ (webcrypto). */

const te = new TextEncoder();

const b64u = buf => {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const b64uToBytes = s => {
  const p = '='.repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
};

async function hkdf(salt, ikm, info, len) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, len * 8);
  return new Uint8Array(bits);
}

/* جلب المفتاح الخاص VAPID من صيغة d (base64url) مع x و y */
async function importVapidPrivate(d, x, y) {
  return crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', d, x, y, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}

async function vapidHeader(endpoint, keys, subject) {
  const aud = new URL(endpoint).origin;
  const header = { typ: 'JWT', alg: 'ES256' };
  const payload = { aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject };
  const enc = o => b64u(te.encode(JSON.stringify(o)));
  const unsigned = enc(header) + '.' + enc(payload);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, te.encode(unsigned));
  return 'vapid t=' + unsigned + '.' + b64u(sig) + ', k=' + keys.publicKeyB64u;
}

/* تشفير الحمولة كما في RFC 8291 */
   يعمل على Cloudflare Workers وعلى Node 18+ (webcrypto). */

const te = new TextEncoder();

const b64u = buf => {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const b64uToBytes = s => {
  const p = '='.repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
};

async function hkdf(salt, ikm, info, len) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, len * 8);
  return new Uint8Array(bits);
}

/* جلب المفتاح الخاص VAPID من صيغة d (base64url) مع x و y */
async function importVapidPrivate(d, x, y) {
  return crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', d, x, y, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}

async function vapidHeader(endpoint, keys, subject) {
  const aud = new URL(endpoint).origin;
  const header = { typ: 'JWT', alg: 'ES256' };
  const payload = { aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject };
  const enc = o => b64u(te.encode(JSON.stringify(o)));
  const unsigned = enc(header) + '.' + enc(payload);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, te.encode(unsigned));
  return 'vapid t=' + unsigned + '.' + b64u(sig) + ', k=' + keys.publicKeyB64u;
}

/* تشفير الحمولة كما في RFC 8291 */
async function encryptPayload(payloadStr, p256dhB64u, authB64u) {
  const uaPublic = b64uToBytes(p256dhB64u);          // 65 بايت غير مضغوطة
  const authSecret = b64uToBytes(authB64u);          // 16 بايت
  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublicRaw = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, eph.privateKey, 256));

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prkKey = await hkdf(authSecret, ecdh, te.encode('WebPush: info\x00'), 32);
  const info = new Uint8Array([...te.encode('WebPush: info\x00'), ...uaPublic, ...asPublicRaw]);
  const ikm = await hkdf(authSecret, ecdh, info, 32);
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\x00'), 16);
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\x00'), 12);

  const plain = new Uint8Array([...te.encode(payloadStr), 0x02]);   // سجل أخير
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, key, plain));

  const rs = new Uint8Array(4); new DataView(rs.buffer).setUint32(0, 4096);
  const head = new Uint8Array([...salt, ...rs, 65, ...asPublicRaw]);
  const body = new Uint8Array([...head, ...ct]);
  return { body, prkKey };
}

export async function sendPush(sub, payloadObj, keys, subject) {
  const payload = JSON.stringify(payloadObj);
  const { body } = await encryptPayload(payload, sub.p256dh, sub.auth);
  const auth = await vapidHeader(sub.endpoint, keys, subject || 'mailto:admin@souq-plus.pages.dev');
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'aes128gcm',
      'TTL': '86400',
      'Urgency': 'high',
      'Authorization': auth
    },
    body
  });
  return { status: res.status, ok: res.ok, text: res.ok ? '' : (await res.text()).slice(0, 300) };
}

function b64ToBytes(s) {
  const raw = atob(String(s));
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}

export async function vapidKeysFromEnv(env) {
  const pk = env.VAPID_PRIVATE_PKCS8, pub = env.VAPID_PUBLIC_B64U;
  if (!pk || !pub) return null;
  const privateKey = await crypto.subtle.importKey('pkcs8', b64ToBytes(pk), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  return { privateKey, publicKeyB64u: pub };
}
