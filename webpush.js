/* سوق بلس - إشعارات الويب (Web Push) في ملف واحد بدون أي imports.
   POST /api/push  { order_id } أو حمولة webhook من سوبابيس.
   GET  /api/push  تشخيص (وجود المتغيرات + اختبار توقيع).

   متغيرات البيئة المطلوبة على Cloudflare Pages:
     VAPID_PRIVATE_PKCS8  (base64 لمفتاح PKCS8)
     VAPID_PUBLIC_B64U    (65 بايت غير مضغوطة، base64url)
   اختياري: PUSH_SECRET (هيدر x-push-secret)
*/

const SB_URL = 'https://sgcelziqetuocrsuoggu.supabase.co';
const SB_ANON = 'sb_publishable_dnrVKciCiAc8iwuO9SiitA_e6ldCyaA';
const te = new TextEncoder();

const json = (o, s) => new Response(JSON.stringify(o), {
  status: s || 200,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
});

const b64u = buf => {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const b64ToBytes = s => {
  const raw = atob(String(s));
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
};

async function hkdf(salt, ikm, info, len) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, len * 8);
  return new Uint8Array(bits);
}

async function vapidKeys(env) {
  const pk = env.VAPID_PRIVATE_PKCS8, pub = env.VAPID_PUBLIC_B64U;
  if (!pk || !pub) return null;
  const privateKey = await crypto.subtle.importKey('pkcs8', b64ToBytes(pk), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  return { privateKey, publicKeyB64u: pub };
}

async function vapidHeader(endpoint, keys) {
  const aud = new URL(endpoint).origin;
  const enc = o => b64u(te.encode(JSON.stringify(o)));
  const unsigned = enc({ typ: 'JWT', alg: 'ES256' }) + '.' + enc({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:admin@souq-plus.pages.dev' });
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, te.encode(unsigned));
  return 'vapid t=' + unsigned + '.' + b64u(sig) + ', k=' + keys.publicKeyB64u;
}

async function encryptPayload(text, p256dhB64u, authB64u) {
  const uaPublic = b64ToBytes(p256dhB64u);
  const authSecret = b64ToBytes(authB64u);
  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublicRaw = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, eph.privateKey, 256));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const info = new Uint8Array([...te.encode('WebPush: info\x00'), ...uaPublic, ...asPublicRaw]);
  const ikm = await hkdf(authSecret, ecdh, info, 32);
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\x00'), 16);
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\x00'), 12);
  const plain = new Uint8Array([...te.encode(text), 0x02]);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, key, plain));
  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096);
  return new Uint8Array([...salt, ...rs, 65, ...asPublicRaw, ...ct]);
}

async function sendPush(sub, payloadObj, keys) {
  const body = await encryptPayload(JSON.stringify(payloadObj), sub.p256dh, sub.auth);
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'aes128gcm',
      'TTL': '86400',
      'Urgency': 'high',
      'Authorization': await vapidHeader(sub.endpoint, keys)
    },
    body
  });
  return { status: res.status, ok: res.ok, text: res.ok ? '' : (await res.text()).slice(0, 300) };
}

async function sbGet(path) {
  const r = await fetch(SB_URL + '/rest/v1/' + path, {
    headers: { apikey: SB_ANON, Authorization: 'Bearer ' + SB_ANON }
  });
  if (!r.ok) throw new Error('supabase ' + r.status + ' ' + (await r.text()).slice(0, 200));
  return r.json();
}

export async function onRequestGet({ env }) {
  const info = { ok: true, version: 3, info2: 'POST {order_id} here' };
  try {
    info.env = {
      private: !!env.VAPID_PRIVATE_PKCS8,
      privateLen: (env.VAPID_PRIVATE_PKCS8 || '').length,
      public: !!env.VAPID_PUBLIC_B64U,
      publicLen: (env.VAPID_PUBLIC_B64U || '').length
    };
    const keys = await vapidKeys(env);
    info.keys = keys ? 'ok' : 'null';
    if (keys) {
      const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, te.encode('diag'));
      info.signBytes = sig.byteLength;
    }
  } catch (e) { info.error = String((e && e.message) || e); }
  return json(info);
}

export async function onRequestPost({ request, env }) {
  try {
    if (env.PUSH_SECRET && request.headers.get('x-push-secret') !== env.PUSH_SECRET) return json({ ok: false, error: 'forbidden' }, 403);
    const keys = await vapidKeys(env);
    if (!keys) return json({ ok: false, error: 'vapid_keys_missing' }, 503);

    let body = {};
    try { body = await request.json(); } catch (e) { return json({ ok: false, error: 'bad_json' }, 400); }
    const rec = body.record || null;
    const orderId = body.order_id || (rec && rec.id);
    if (!orderId) return json({ ok: false, error: 'order_id_required' }, 400);

    let order = rec;
    if (!order || !order.seller_id) {
      const rows = await sbGet('orders?id=eq.' + encodeURIComponent(orderId) + '&select=*');
      order = rows && rows[0];
    }
    if (!order) return json({ ok: false, error: 'order_not_found' }, 404);

    const subs = await sbGet('push_subs?seller_id=eq.' + encodeURIComponent(order.seller_id) + '&select=endpoint,p256dh,auth');
    if (!subs || !subs.length) return json({ ok: true, sent: 0, reason: 'no_subscriptions' });

    const no = order.order_no ? '#' + order.order_no : '#' + String(order.id || '').slice(0, 6);
    const payload = {
      title: '🛎️ طلب جديد ' + no,
      body: (order.product_name || '') + ' ×' + (order.qty || 1) + ' — ' + (order.customer_name || ''),
      tag: 'order-' + order.id,
      url: '/?orders=1'
    };
    const results = [];
    for (const s of subs) {
      try { results.push(await sendPush(s, payload, keys)); }
      catch (e) { results.push({ ok: false, status: 0, text: String((e && e.message) || e) }); }
    }
    return json({ ok: true, sent: results.filter(r => r.ok).length, results });
  } catch (e) {
    return json({ ok: false, error: 'exception', message: String((e && e.message) || e) }, 500);
  }
}
