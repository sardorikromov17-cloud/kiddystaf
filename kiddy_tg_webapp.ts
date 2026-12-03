// Supabase > Edge Functions > nomi: tg-webapp (Verify JWT: O'CHIRILSIN). Secrets: TELEGRAM_BOT_TOKEN (bor).
// Telegram Mini App ichida ochilganda initData ni tekshirib, bog'langan xodimga kirish tokenini beradi.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' }
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } })
const enc = new TextEncoder()
const hmac = async (key: ArrayBuffer | Uint8Array, msg: string) => {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg)))
}
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors })
  try {
    const { initData } = await req.json()
    const bot = Deno.env.get('TELEGRAM_BOT_TOKEN')!
    const p = new URLSearchParams(String(initData || '')), hash = p.get('hash') || ''
    p.delete('hash')
    const check = [...p.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n')
    const secret = await hmac(enc.encode('WebAppData'), bot)
    if (hex(await hmac(secret, check)) !== hash) return json({ error: 'bad hash' }, 403)
    if (Date.now() / 1000 - Number(p.get('auth_date') || 0) > 86400) return json({ error: 'expired' }, 403)
    const uid = String(JSON.parse(p.get('user') || '{}').id || '')
    if (!uid) return json({ error: 'no user' }, 403)
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const { data: prof } = await admin.from('profiles').select('id').eq('telegram_id', uid).eq('active', true).limit(2)
    if (!prof || prof.length !== 1) return json({ need: 'phone' })
    const { data: u } = await admin.auth.admin.getUserById(prof[0].id)
    const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email: u!.user!.email! })
    if (error || !data?.properties?.hashed_token) return json({ error: 'link' }, 500)
    return json({ token: data.properties.hashed_token })
  } catch (_e) { return json({ error: 'bad request' }, 400) }
})
