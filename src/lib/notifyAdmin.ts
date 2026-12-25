/**
 * Admin notification via the authenticated server proxy (/api/notify).
 * No Telegram credentials in the browser. Never throws.
 */
import { supabase } from './services/supabaseClient';

export const ADMIN_CHANNEL_ID = '-1004405764561';

export async function notifyAdmin(
  message: string,
  chatId: string = ADMIN_CHANNEL_ID,
): Promise<void> {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) return;
    await fetch('/api/notify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ chatId, message: message.slice(0, 1000) }),
    });
  } catch {
    // Notifications must never crash the auth UI.
  }
}
