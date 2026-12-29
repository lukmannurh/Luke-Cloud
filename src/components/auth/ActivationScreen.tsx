import { useState } from 'react';
import { KeyRound, LogOut, Loader2 } from 'lucide-react';
import { supabase } from '../../lib/services/supabaseClient';
import { usePreferences, LanguageToggle, ThemeToggle } from '../../lib/preferences';
import logoAsset from '../../assets/logo.webp';
import { fetchWithTimeout, isNetworkError, INVITE_CODE_MAX } from '../../lib/robust';

/**
 * Shown after Google sign-in while the account is pending.
 * No file, profile, share, or download access exists in this state
 * (RLS + API enforce it); the only way forward is a one-time
 * invite code, or signing out to switch accounts.
 */
export function ActivationScreen({
  email, onActivated, disabled = false,
}: { email?: string; onActivated: () => void; disabled?: boolean }) {
  const { t } = usePreferences();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [nowDisabled, setNowDisabled] = useState(disabled);

  const activate = async () => {
    if (busy || !code.trim()) return;
    try {
      setBusy(true); setError('');
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error('no session');
      const res = await fetchWithTimeout('/api/auth/activate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ code: code.trim() }),
      }, 30_000);
      const data = await res.json().catch(() => ({}));
      if (data.status === 'active') { onActivated(); return; }
      if (data.status === 'disabled') { setNowDisabled(true); return; }
      setError(
        data.status === 'locked' ? t('activationLocked')
        : data.status === 'expired' ? t('activationExpired')
        : data.status === 'unverified' ? t('activationUnverified')
        : t('activationInvalid'),
      );
    } catch (err) {
      // A dropped connection must not look like a bad code.
      setError(isNetworkError(err) ? t('activationNetwork') : t('activationInvalid'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-dvh bg-base flex items-center justify-center p-4">
      <div className="fixed top-4 right-4 flex items-center gap-2">
        <LanguageToggle compact />
        <ThemeToggle compact />
      </div>
      <main className="w-full max-w-md bg-surface-2 border border-border-subtle/60 rounded-2xl shadow-2xl p-6 sm:p-8">
        <div className="flex items-center gap-3 mb-5 min-w-0">
          <img src={logoAsset} alt="" className="w-10 h-10 object-contain" />
          <div>
            <h1 className="text-xl font-bold text-zinc-100">{t('activationTitle')}</h1>
            {email && <p className="text-sm text-zinc-400 break-all">{email}</p>}
          </div>
        </div>
        {nowDisabled ? (
          <>
            <h2 className="text-lg font-semibold text-zinc-100 mb-2">{t('accountDisabledTitle')}</h2>
            <p className="text-sm text-zinc-300 leading-relaxed mb-5" role="alert">{t('accountDisabledHint')}</p>
          </>
        ) : (
          <>
        <p className="text-sm text-zinc-300 leading-relaxed mb-5">{t('activationHint')}</p>
        <label className="block">
          <span className="text-sm font-medium text-zinc-200">{t('inviteCode')}</span>
          <input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && code.trim()) activate(); }}
            placeholder={t('invitePlaceholder')}
            autoComplete="one-time-code" maxLength={INVITE_CODE_MAX}
            className="mt-1.5 w-full rounded-lg border border-border-subtle/60 bg-base px-3 py-2.5 text-zinc-100 min-h-[44px] focus:ring-2 focus:ring-indigo-500 focus:outline-none"
          />
        </label>
        {error && <p className="text-sm text-rose-400 mt-3" role="alert">{error}</p>}
        <button
          type="button" onClick={activate} disabled={busy || !code.trim()}
          className="mt-5 w-full bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold rounded-xl px-4 py-3 min-h-[44px] flex items-center justify-center gap-2"
        >
          {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <KeyRound className="w-5 h-5" />}
          {busy ? t('activationWorking') : t('activationButton')}
        </button>
          </>
        )}
        <button
          type="button"
          onClick={async () => { await supabase.auth.signOut(); window.location.assign('/'); }}
          className="mt-3 w-full text-zinc-300 hover:text-zinc-100 font-medium rounded-xl px-4 py-3 min-h-[44px] flex items-center justify-center gap-2 border border-border-subtle/60"
        >
          <LogOut className="w-4 h-4" /> {t('signOutSwitchAccount')}
        </button>
      </main>
    </div>
  );
}
