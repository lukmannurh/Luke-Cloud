import { createClient } from '@supabase/supabase-js';

const getEnv = (nodeKey: string, viteKey: string): string => {
  if (typeof process !== 'undefined' && process.env) {
    if (process.env[nodeKey]) return process.env[nodeKey] as string;
    if (process.env[viteKey]) return process.env[viteKey] as string;
  }
  return "";
};

const formatBotChatId = (id: string): string => {
  if (id.startsWith('-') && !id.startsWith('-100')) {
    return `-100${id.slice(1)}`;
  }
  return id;
};

export default async function handler(req: any, res: any) {
  if (req.method !== 'GET') {
    res.statusCode = 405;
    return res.end('Method Not Allowed');
  }

  const authHeader = req.headers['authorization'];
  if (
    authHeader !== `Bearer ${process.env.CRON_SECRET}` &&
    authHeader !== `Bearer ${process.env.VERCEL_CRON_SECRET}`
  ) {
    res.statusCode = 401;
    return res.end('Unauthorized');
  }

  const supabaseUrl = getEnv('SUPABASE_URL', 'VITE_SUPABASE_URL');
  const supabaseAnonKey = getEnv('SUPABASE_ANON_KEY', 'VITE_SUPABASE_ANON_KEY');
  const botToken = process.env.VITE_TELEGRAM_BOT_TOKEN_P 
                || process.env.VITE_TELEGRAM_BOT_TOKEN_W1 
                || process.env.VERCEL_TELEGRAM_BOT_TOKEN 
                || process.env.TELEGRAM_BOT_TOKEN;
  const targetChannelId = "-4405764561";

  if (!supabaseUrl || !supabaseAnonKey) {
    res.statusCode = 500;
    return res.end('Missing Supabase credentials');
  }

  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false }
  });

  const startTime = Date.now();
  let success = false;
  let errorMsg = '';

  try {
    const { error } = await supabase.from('vfs_nodes').select('id').limit(1);
    if (error) throw error;
    success = true;
  } catch (err: any) {
    errorMsg = err.message || String(err);
  }

  const duration = Date.now() - startTime;

  const wibTime = new Date().toLocaleString('en-US', { timeZone: 'Asia/Jakarta' });
  let text: string;

  if (success) {
    text = `🟢 [LukmanCloud] Supabase Keep-Alive Cron Success\n------------------------------------------------\n📅 Timestamp: ${wibTime} WIB\n⚡ Response Time: ${duration}ms\n📊 Database Status: ACTIVE\n🤖 Worker Status: OK`;
  } else {
    text = `🔴 [LukmanCloud] Supabase Keep-Alive Cron FAILED\n------------------------------------------------\n📅 Timestamp: ${wibTime} WIB\n⚠️ Error Details: ${errorMsg}\n🚨 Action Required: Check Supabase DB Status`;
  }

  let telegramResult: any = null;

  if (botToken) {
    try {
      let chatId = targetChannelId; // Try original first
      let resTG = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: text })
      });
      telegramResult = await resTG.json();

      // Fallback to -100 format if chat not found
      if (!telegramResult.ok && telegramResult.description?.includes('chat not found')) {
        chatId = formatBotChatId(targetChannelId);
        resTG = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, text: text })
        });
        telegramResult = await resTG.json();
      }
    } catch (e: any) {
      console.error('Failed to send Telegram notification', e);
      telegramResult = { ok: false, error: e.message || String(e) };
    }
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json');
  return res.end(JSON.stringify({ success, duration, error: errorMsg || null, telegramResult }));
}
