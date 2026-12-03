// Supabase > Edge Functions > Deploy a new function > Via Editor. Nomi: tg-bot  (Verify JWT: O'CHIRILSIN)
// Secrets: TELEGRAM_BOT_TOKEN, TG_WEBHOOK_SECRET (o'zingiz o'ylagan uzun tasodifiy matn), SITE_URL (masalan https://sardorikromov17-cloud.github.io/kiddystaf)
// Webhook (brauzerda bir marta oching):
// https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<PROJECT>.supabase.co/functions/v1/tg-bot&secret_token=<TG_WEBHOOK_SECRET>
// Ishlashi: xodim botga /start yozadi -> "Raqamni yuborish" tugmasi -> bot FAQAT o'sha Telegram akkauntining o'z raqamini qabul qiladi
// -> raqam xodimning profilidagi telefon bilan mos kelsa, bir martalik kirish havolasi yuboriladi.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
Deno.serve(async (req) => {
  if (req.headers.get('x-telegram-bot-api-secret-token') !== Deno.env.get('TG_WEBHOOK_SECRET')) return new Response('forbidden', { status: 403 })
  const bot = Deno.env.get('TELEGRAM_BOT_TOKEN')!, site = (Deno.env.get('SITE_URL') || '').replace(/\/$/, '')
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const send = (chat: number, text: string, extra: Record<string, unknown> = {}) => fetch(`https://api.telegram.org/bot${bot}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text, ...extra }) })
  const ask = (chat: number, t = 'Kirish uchun telefon raqamingizni yuboring (pastdagi tugma).') => send(chat, t, { reply_markup: { keyboard: [[{ text: '📱 Raqamni yuborish', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true } })
  const last9 = (s: string) => String(s || '').replace(/\D/g, '').slice(-9)
  const link = async (chat: number, p: { id: string; full_name: string }) => {
    const { data: u } = await admin.auth.admin.getUserById(p.id)
    const email = u?.user?.email
    if (!email) return send(chat, 'Hisobingiz topilmadi. Admin bilan bog\'laning.')
    const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
    if (error || !data?.properties?.hashed_token) return send(chat, 'Havola yaratib bo\'lmadi, keyinroq urinib ko\'ring.')
    return send(chat, `Salom, ${p.full_name}! Kirish uchun tugmani bosing (havola 1 soat amal qiladi, faqat bir marta ishlaydi).`, { reply_markup: { inline_keyboard: [[{ text: '📲 Telegram ichida ochish', web_app: { url: site + '/' } }], [{ text: '🌐 Brauzerda ochish', url: `${site}/#otp=${data.properties.hashed_token}` }]] } })
  }
  try {
    const up = await req.json(), m = up.message
    if (!m || m.chat?.type !== 'private') return new Response('ok')
    const chat = m.chat.id as number
    const { data: people } = await admin.from('profiles').select('id,full_name,phone,telegram_id').eq('active', true)
    if (m.contact) {
      if (m.contact.user_id !== m.from?.id) return ask(chat, 'Faqat o\'zingizning raqamingizni yuborishingiz mumkin (tugma orqali).'), new Response('ok')
      const k = last9(m.contact.phone_number)
      const hit = (people || []).filter((p) => k.length === 9 && last9(p.phone) === k)
      if (hit.length !== 1) { await send(chat, 'Bu raqam xodimlar ro\'yxatida topilmadi. Admin sizning telefon raqamingizni xodim kartasiga kiritishi kerak.'); return new Response('ok') }
      const p = hit[0]
      if (p.telegram_id && String(p.telegram_id) !== String(m.from.id)) { await send(chat, 'Bu xodim boshqa Telegram akkauntga bog\'langan. Admin bilan bog\'laning.'); return new Response('ok') }
      if (!p.telegram_id) await admin.from('profiles').update({ telegram_id: String(m.from.id) }).eq('id', p.id)
      await link(chat, p); return new Response('ok')
    }
    // /start yoki /login: allaqachon bog'langan bo'lsa to'g'ridan-to'g'ri havola
    const mine = (people || []).find((p) => String(p.telegram_id) === String(m.from?.id))
    if (mine) await link(chat, mine); else await ask(chat)
  } catch (_e) { /* telegram qayta yubormasligi uchun doim ok */ }
  return new Response('ok')
})
