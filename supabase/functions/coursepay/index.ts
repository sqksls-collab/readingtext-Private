// 송지희 국어 – 온라인 강좌 수강 신청 + 교습비 결제 (페이앱)
// POST JSON {action:'products'}                                         → {products}
// POST JSON {action:'start', product_id, name, email, password, phone, method} → {payUrl, order_id, token}
// POST JSON {action:'status', order_id, token}                          → {status, email, title}
// POST form (페이앱 결제 통보 feedbackurl)                               → 'SUCCESS' / 'FAIL'
// 결제는 COURSE_PAYAPP_* 비밀값 4개가 모두 있어야 켜져요 (대전 학원 사업자 페이앱 계정).
import { createClient } from 'npm:@supabase/supabase-js@2';

const SB_URL = Deno.env.get('SUPABASE_URL')!;
const pick = (jsonEnv: string, legacy: string) => {
  try { const v = JSON.parse(Deno.env.get(jsonEnv) || '{}')['default']; if (v) return v; } catch (_) { /* ignore */ }
  return Deno.env.get(legacy)!;
};
const admin = createClient(SB_URL, pick('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
const PUBLISHABLE = pick('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY');
const P = {
  user: Deno.env.get('COURSE_PAYAPP_USER_ID') || '', linkKey: Deno.env.get('COURSE_PAYAPP_LINK_KEY') || '',
  linkVal: Deno.env.get('COURSE_PAYAPP_LINK_VALUE') || '', reqKey: Deno.env.get('COURSE_PAYAPP_REQUEST_KEY') || '',
};
const SITE = Deno.env.get('COURSE_SITE_URL') || 'https://readingtext.netlify.app';
const FEEDBACK = `${SB_URL}/functions/v1/coursepay`;
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const text = (t: string, s = 200) => new Response(t, { status: s, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } });
const sha256 = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
const same = (a: unknown, b: unknown) => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0;
};
const configured = () => Boolean(P.user && P.linkKey && P.linkVal && P.reqKey);
const kstStamp = () => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  return p.year + p.month + p.day + p.hour + p.minute + p.second;
};
const logPush = async (id: string, entry: Record<string, unknown>) => {
  const { data } = await admin.from('course_orders').select('log').eq('id', id).maybeSingle();
  const log = Array.isArray(data?.log) ? data!.log.slice(-30) : [];
  await admin.from('course_orders').update({ log: [...log, { at: new Date().toISOString(), ...entry }] }).eq('id', id);
};
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

async function payrequest(o: { orderId: string; token: string; name: string; amount: number; phone: string; paytypes: string }) {
  const requestdate = kstStamp();
  const res = await fetch('https://api.payapp.kr/oapi/v2', {
    method: 'POST',
    body: new URLSearchParams({
      cmd: 'payrequest', userid: P.user, requestdate, hash: await sha256(P.user + requestdate + P.reqKey),
      goodname: o.name.slice(0, 60), price: String(o.amount), recvphone: o.phone, reqaddr: '0',
      feedbackurl: FEEDBACK, var1: o.orderId, var2: o.token, smsuse: 'n', charset: 'utf-8', checkretry: 'y',
      returnurl: `${SITE}/apply.html#done`, openpaytype: o.paytypes,
    }),
    signal: AbortSignal.timeout(10000),
  });
  const d = new URLSearchParams((await res.text()).trim());
  const mul = d.get('mul_no');
  if (!res.ok || d.get('state') !== '1' || !/^\d{1,32}$/.test(mul ?? '')) throw new Error('payapp: ' + (d.get('errorMessage') || d.get('errno') || 'request failed'));
  const u = new URL(d.get('payurl') || '');
  if (!/(^|\.)payapp\.kr$/.test(u.hostname) || u.username || u.password) throw new Error('payapp: bad url');
  u.protocol = 'https:';
  return { mul: mul!, url: u.href };
}

async function products() {
  const { data } = await admin.from('course_products').select('id, title, summary, price_krw, months, total_minutes')
    .eq('active', true).not('class_id', 'is', null).order('sort');
  return json({ products: data || [], ready: configured() });
}

async function start(body: any) {
  if (!configured()) return json({ error: '결제 준비 중이에요. 곧 열릴 예정이니 조금만 기다려 주세요.' }, 503);
  const name = String(body.name || '').trim();
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  const phone = String(body.phone || '').replace(/[^0-9]/g, '');
  const method = body.method === 'rbank' ? 'rbank' : 'card';
  const pid = String(body.product_id || '');
  if (name.length < 1 || name.length > 30) return json({ error: '학생 이름을 확인해 주세요.' }, 400);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) return json({ error: '이메일을 확인해 주세요.' }, 400);
  if (password.length < 6 || password.length > 72) return json({ error: '비밀번호는 6자 이상으로 정해 주세요.' }, 400);
  if (!/^01[016789]\d{7,8}$/.test(phone)) return json({ error: '학부모 휴대폰 번호를 확인해 주세요.' }, 400);
  if (!isUuid(pid)) return json({ error: '강좌를 다시 골라 주세요.' }, 400);
  const { data: prod } = await admin.from('course_products').select('id, title, price_krw, class_id, active, class:class_id(join_code)').eq('id', pid).maybeSingle();
  if (!prod || !prod.active || !prod.class_id) return json({ error: '지금은 신청할 수 없는 강좌예요.' }, 404);

  // 계정: 처음이면 새로 만들고(승인 대기), 결제 안 한 기존 신청이면 비밀번호 확인 후 이어서 결제
  let userId: string | null = null;
  const { data: ex } = await admin.from('profiles').select('id, status, role').eq('email', email).maybeSingle();
  if (ex) {
    if (ex.role !== 'student') return json({ error: '이 이메일은 학생 계정이 아니에요. 다른 이메일을 써 주세요.' }, 409);
    if (ex.status === 'approved') return json({ error: '이미 수강 중인 계정이에요. 연장·추가 수강은 카카오톡 채널 \'송지희 국어\'로 문의해 주세요.' }, 409);
    const anon = createClient(SB_URL, PUBLISHABLE, { auth: { persistSession: false } });
    const { data: si, error: se } = await anon.auth.signInWithPassword({ email, password });
    if (se || si.user?.id !== ex.id) return json({ error: '이미 신청한 이메일이에요. 처음에 정한 비밀번호를 입력해 주세요.' }, 401);
    userId = ex.id;
  } else {
    const { data: cu, error: ce } = await admin.auth.admin.createUser({
      email, password, email_confirm: true,
      user_metadata: { full_name: name, phone: '', class_code: (prod as any).class?.join_code || '' },
    });
    if (ce || !cu.user) return json({ error: /registered|exists/i.test(ce?.message || '') ? '이미 가입된 이메일이에요. 처음에 정한 비밀번호를 입력해 주세요.' : '계정을 만들지 못했어요. 잠시 뒤 다시 시도해 주세요.' }, 409);
    userId = cu.user.id;
  }

  // 같은 사람의 이전 미결제 신청은 정리
  await admin.from('course_orders').update({ status: 'cancelled' }).eq('user_id', userId).eq('status', 'pending');
  const token = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
  const { data: ord, error: oe } = await admin.from('course_orders').insert({
    product_id: prod.id, user_id: userId, student_name: name, student_email: email, parent_phone: phone,
    amount: prod.price_krw, pay_method: method, token_hash: await sha256(token),
  }).select('id').single();
  if (oe || !ord) return json({ error: '신청을 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.' }, 500);
  try {
    const r = await payrequest({ orderId: ord.id, token, name: `${prod.title} (${name})`, amount: prod.price_krw, phone, paytypes: method });
    await admin.from('course_orders').update({ mul_no: r.mul, pay_url: r.url }).eq('id', ord.id);
    await logPush(ord.id, { ev: 'start', mul_no: r.mul, method });
    return json({ payUrl: r.url, order_id: ord.id, token });
  } catch (e) {
    await admin.from('course_orders').update({ status: 'cancelled' }).eq('id', ord.id);
    await logPush(ord.id, { ev: 'start_failed', err: String((e as Error)?.message || e).slice(0, 200) });
    return json({ error: '결제창을 열지 못했어요. 잠시 뒤 다시 시도해 주세요.' }, 502);
  }
}

async function status(body: any) {
  const id = String(body.order_id || ''), token = String(body.token || '');
  if (!isUuid(id) || token.length < 32) return json({ error: 'bad request' }, 400);
  const { data: o } = await admin.from('course_orders').select('status, student_email, token_hash, product:product_id(title)').eq('id', id).maybeSingle();
  if (!o || !same(await sha256(token), o.token_hash)) return json({ error: 'not found' }, 404);
  return json({ status: o.status, email: o.student_email, title: (o as any).product?.title || '' });
}

async function grantAccess(o: any) {
  const { data: prod } = await admin.from('course_products').select('class_id').eq('id', o.product_id).maybeSingle();
  if (!prod?.class_id || !o.user_id) return;
  await admin.from('profiles').update({ status: 'approved', class_id: prod.class_id }).eq('id', o.user_id);
  const { data: ro } = await admin.from('roster').select('id').eq('profile_id', o.user_id).maybeSingle();
  if (ro) await admin.from('roster').update({ status: '재원', class_id: prod.class_id }).eq('id', ro.id);
  else await admin.from('roster').insert({ class_id: prod.class_id, name: o.student_name, parent_phone: o.parent_phone, mode: '인강', profile_id: o.user_id, status: '재원', memo: '온라인 신청' });
}

async function revokeAccess(o: any) {
  if (!o.user_id) return;
  const { count } = await admin.from('course_orders').select('id', { count: 'exact', head: true }).eq('user_id', o.user_id).eq('status', 'paid');
  if (count) return; // 다른 결제가 남아 있으면 그대로
  await admin.from('profiles').update({ status: 'rejected' }).eq('id', o.user_id);
  await admin.from('roster').update({ status: '퇴원' }).eq('profile_id', o.user_id);
}

async function feedback(f: FormData) {
  if (!configured()) return text('FAIL', 503);
  const date = String(f.get('responsedate') || '');
  const hashOk = /^\d{14}$/.test(date) ? same(String(f.get('hash') || '').toLowerCase(), await sha256(P.user + date + P.reqKey)) : false;
  if (!same(f.get('userid'), P.user) || !same(f.get('linkkey'), P.linkKey) || !same(f.get('linkval'), P.linkVal) || (f.get('hash') && !hashOk)) return text('FAIL', 403);
  const id = String(f.get('var1') || ''), token = String(f.get('var2') || ''), mul = String(f.get('mul_no') || ''), st = String(f.get('pay_state') || '');
  if (!isUuid(id)) return text('FAIL', 400);
  const { data: o } = await admin.from('course_orders').select('*').eq('id', id).maybeSingle();
  if (!o || !o.token_hash || !same(await sha256(token), o.token_hash) || (o.mul_no && o.mul_no !== mul)) return text('FAIL', 403);
  await logPush(id, { ev: 'feedback', pay_state: st, price: f.get('price'), pay_type: f.get('pay_type') });
  if (st === '1' || st === '10') return text('SUCCESS');
  if (st === '4') {
    if (String(f.get('price')) !== String(o.amount)) return text('FAIL', 409);
    const { data: up } = await admin.from('course_orders').update({ status: 'paid', paid_at: new Date().toISOString(), mul_no: mul })
      .eq('id', id).in('status', ['pending', 'cancelled']).select('*');
    if (up?.length) await grantAccess(up[0]);
  } else if (['8', '16', '31', '32'].includes(st)) {
    await admin.from('course_orders').update({ status: 'cancelled' }).eq('id', id).eq('status', 'pending');
  } else if (['9', '64'].includes(st)) {
    const { data: up } = await admin.from('course_orders').update({ status: 'refunded' }).eq('id', id).in('status', ['pending', 'paid']).select('*');
    if (up?.length) await revokeAccess(up[0]);
  }
  return text('SUCCESS');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return text('FAIL', 405);
  try {
    const ct = (req.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('application/json')) {
      const body = await req.json().catch(() => ({}));
      if (body.action === 'products') return await products();
      if (body.action === 'start') return await start(body);
      if (body.action === 'status') return await status(body);
      return json({ error: 'unknown action' }, 400);
    }
    return await feedback(await req.formData());
  } catch (e) {
    console.error(e);
    return json({ error: '잠시 뒤 다시 시도해 주세요.' }, 500);
  }
});
