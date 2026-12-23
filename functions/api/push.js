import { sendPush, vapidKeysFromEnv } from './_webpush.js';

/* POST /api/push
   body: { order_id: "<uuid>" }  أو حمولة webhook من سوبابيس { type:'INSERT', record:{...} }
   محتاج متغيرات البيئة على Cloudflare Pages:
     VAPID_PRIVATE_D, VAPID_PUBLIC_X, VAPID_PUBLIC_Y, SB_SERVICE_KEY
   اختياري: PUSH_SECRET (لو موجود لازم يتبعت في هيدر x-push-secret)
*/

const SB_URL = 'https://sgcelziqetuocrsuoggu.supabase.co';
const SB_ANON = 'sb_publishable_dnrVKciCiAc8iwuO9SiitA_e6ldCyaA';

const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json' } });

async function sbGet(env, path) {
  const r = await fetch(SB_URL + '/rest/v1/' + path, {
    headers: {
      apikey: SB_ANON,
      Authorization: 'Bearer ' + SB_ANON
    }
  });
  if (!r.ok) throw new Error('supabase ' + r.status + ' ' + (await r.text()).slice(0, 200));
  return r.json();
}

export async function onRequestPost({ request, env }) {
  try { return await handle(request, env); }
  catch (e) { return json({ ok: false, error: 'exception', message: String((e && e.message) || e) }, 500); }
}

async function handle(request, env) {
  if (env.PUSH_SECRET && request.headers.get('x-push-secret') !== env.PUSH_SECRET) return json({ ok: false, error: 'forbidden' }, 403);

  const keys = await vapidKeysFromEnv(env);
  if (!keys) return json({ ok: false, error: 'vapid_keys_missing' }, 503);

  let body = {};
  try { body = await request.json(); } catch (e) { return json({ ok: false, error: 'bad_json' }, 400); }

  const rec = body.record || null;
  const orderId = body.order_id || (rec && rec.id);
  if (!orderId) return json({ ok: false, error: 'order_id_required' }, 400);

  let order = rec;
  if (!order || !order.seller_id) {
    const rows = await sbGet(env, 'orders?id=eq.' + encodeURIComponent(orderId) + '&select=*');
    order = rows && rows[0];
  }
  if (!order) return json({ ok: false, error: 'order_not_found' }, 404);

  const subs = await sbGet(env, 'push_subs?seller_id=eq.' + encodeURIComponent(order.seller_id) + '&select=endpoint,p256dh,auth');
  if (!subs || !subs.length) return json({ ok: true, sent: 0, reason: 'no_subscriptions' });

  const no = order.order_no ? '#' + order.order_no : '#' + String(order.id || '').slice(0, 6);
  const payload = {
    title: '🛎️ طلب جديد ' + no,
    body: (order.product_name || '') + ' ×' + (order.qty || 1) + ' — ' + (order.customer_name || '') + (order.total ? ' — ' + Number(order.total) + ' ج.م' : ''),
    tag: 'order-' + order.id,
    url: '/?orders=1'
  };

  const results = [];
  for (const s of subs) {
    try { results.push(await sendPush(s, payload, keys)); }
    catch (e) { results.push({ ok: false, status: 0, text: String(e && e.message || e) }); }
  }
  return json({ ok: true, sent: results.filter(r => r.ok).length, results });
}

export async function onRequestGet({ env }) {
  const info = { ok: true, info: 'POST {order_id} here' };
  try {
    info.env = {
      private: !!env.VAPID_PRIVATE_PKCS8,
      privateLen: (env.VAPID_PRIVATE_PKCS8 || '').length,
      public: !!env.VAPID_PUBLIC_B64U,
      publicLen: (env.VAPID_PUBLIC_B64U || '').length
    };
    const keys = await vapidKeysFromEnv(env);
    info.keys = keys ? 'ok' : 'null';
    if (keys) {
      const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode('diag'));
      info.sign = sig.byteLength;
    }
  } catch (e) { info.error = String((e && e.message) || e); }
  return json(info);
}
