import { useEffect, useState } from 'react';
import { authClient } from '../../lib/auth-client';
import { supabase } from '../../lib/services/supabaseClient';
import { Eye, EyeOff, CheckCircle2, Copy, Zap, AlertTriangle } from 'lucide-react';
import logoAsset from '../../assets/logo.webp';
import { usePreferences, LanguageToggle, ThemeToggle } from '../../lib/preferences';
import {
  usernameProblem, passwordProblem, cleanDisplayName, classifyAuthError,
  DISPLAY_NAME_MAX, PASSWORD_MAX, INVITE_CODE_MAX,
} from '../../lib/robust';

type Mode = 'signIn' | 'signUp' | 'recovery';

const inputClass =
  'w-full rounded-xl bg-base/60 border border-border-subtle/60 px-4 py-3 text-sm text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500/40 transition-all';
const labelClass = 'block text-[11px] font-medium uppercase tracking-wider text-zinc-400';

export function BetterAuthForm() {
  const { t } = usePreferences();
  const [mode, setMode] = useState<Mode>('signIn');
  const [showPassword, setShowPassword] = useState(false);
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [showGuestModal, setShowGuestModal] = useState(false);
  const [guestCredentials, setGuestCredentials] = useState({ username: '', password: '', id: '' });
  const [isGuestLoading, setIsGuestLoading] = useState(false);
  const isSignUp = mode === 'signUp';

  // A rejected Google sign-up returns here with an error in the URL.
  // Replace the provider message with instructions the user can act on.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const description =
      params.get('error_description') || hashParams.get('error_description') ||
      params.get('error') || hashParams.get('error') || '';
    if (!description) return;
    let decoded = description.replace(/\+/g, ' ');
    try { decoded = decodeURIComponent(decoded); } catch { /* keep raw text */ }
    // Never show the raw provider text (it can contain internal
    // wording); map it to a message the user can act on.
    setError(t(classifyAuthError(decoded) === 'inviteInvalid' ? 'googleRejected' : classifyAuthError(decoded)));
    window.history.replaceState(null, '', window.location.pathname);
    // Run once on mount; t is stable enough for this message.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const mapAuthError = (message: string): string => t(classifyAuthError(message));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return; // double tap / Enter spam: one request only
    // Validate everything before any network call: a sign-up that
    // fails after the invite check would burn the one-time code.
    if (mode !== 'signIn') {
      const uProblem = usernameProblem(username);
      if (uProblem) { setError(t(uProblem)); return; }
    } else if (!username.trim()) { setError(t('usernameTooShort')); return; }
    if (mode !== 'signIn') {
      const pProblem = passwordProblem(password);
      if (pProblem) { setError(t(pProblem)); return; }
    }
    if (isSignUp && !cleanDisplayName(name)) { setError(t('nameEmpty')); return; }
    if (isSignUp && !inviteCode.trim()) { setError(t('inviteInvalid')); return; }
    setLoading(true);
    setError('');
    setSuccess('');
    try {
      if (mode === 'recovery') {
        const rp = passwordProblem(password);
        if (rp) { setError(t(rp)); return; }
        if (password !== confirmPassword) { setError(t('passwordMismatch')); return; }
        const res = await fetch('/api/auth/recovery', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'reset',
            username: username.trim().toLowerCase(),
            code: recoveryCode.trim(),
            newPassword: password,
          }),
        });
        if (!res.ok) { setError(t('recoveryFailed')); return; }
        setMode('signIn');
        setPassword('');
        setConfirmPassword('');
        setRecoveryCode('');
        setSuccess(t('recoverySuccess'));
        return;
      }

      if (isSignUp) {
        const normalizedUsername = username.toLowerCase();
        const { data: available } = await supabase.rpc('username_available', { p_username: normalizedUsername });
        if (available === false) { setError(t('usernameTaken')); return; }
        localStorage.setItem('block_auto_login', 'true');
        const { error: signUpError } = await authClient.signUp.email({
          email: `${normalizedUsername}@lukman.cloud`,
          password,
          name: cleanDisplayName(name) || normalizedUsername,
          username: normalizedUsername,
          inviteCode: inviteCode.trim(),
        });
        if (signUpError) {
          localStorage.removeItem('block_auto_login');
          setError(mapAuthError(signUpError.message || ''));
          return;
        }
        await supabase.auth.signOut();
        localStorage.removeItem('block_auto_login');
        setSuccess(t('accountCreated'));
        setMode('signIn');
        setPassword('');
        return;
      }

      const { error: signInError } = await authClient.signIn.email({
        email: `${username.toLowerCase()}@lukman.cloud`,
        password,
      });
      if (signInError) setError(mapAuthError(signInError.message || ''));
    } catch (err: any) {
      setError(mapAuthError(err?.message || ''));
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setError('');
    setGoogleLoading(true);
    const { error: googleError } = await authClient.signIn.social({
      provider: 'google',
      callbackURL: window.location.origin,
    });
    if (googleError) {
      setError(mapAuthError(googleError.message || ''));
      setGoogleLoading(false);
    }
  };

  const handleGuestAccess = () => {
    const generatedUsername = `guest_lukman_${crypto.randomUUID()}`;
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
    const generatedPassword =
      Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => alphabet[b % alphabet.length]).join('') + '!9';
    setGuestCredentials({ username: generatedUsername, password: generatedPassword, id: `dev-guest-${Date.now()}` });
    setShowGuestModal(true);
  };

  const handleGuestConfirm = async () => {
    if (isGuestLoading) return;
    if (!inviteCode.trim()) { setError(t('inviteInvalid')); return; }
    setIsGuestLoading(true);
    setError('');
    try {
      const { error: guestError } = await authClient.signUp.email({
        email: `${guestCredentials.username}@lukman.cloud`,
        password: guestCredentials.password,
        name: 'Guest User',
        username: guestCredentials.username,
        inviteCode: inviteCode.trim(),
      });
      if (guestError) setError(mapAuthError(guestError.message || t('guestFailed')));
    } catch (err: any) {
      setError(mapAuthError(err?.message || t('guestFailed')));
    } finally {
      setIsGuestLoading(false);
    }
  };

  const copyToClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setSuccess(t('copied'));
    } catch {
      setError(t('copyFailed'));
    }
    setTimeout(() => setSuccess(''), 2000);
  };

  const downloadCredentials = () => {
    const text = `Luke Cloud\n${t('username')}: ${guestCredentials.username}\n${t('password')}: ${guestCredentials.password}\n\n${t('credentialsFileNote')}`;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'luke-cloud-account.txt';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const spinner = (
    <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
    </svg>
  );

  return (
    <div className="relative min-h-dvh bg-surface-1 text-zinc-300 flex items-center justify-center md:flex-row flex-col selection:bg-accent/30">
      <div className="hidden md:flex md:w-[60%] flex-col items-center justify-center p-12 text-center">
        <h2 className="text-display font-bold text-zinc-100 mb-6">Luke Cloud</h2>
        <p className="text-h2 text-zinc-400 max-w-xl">{t('tagline')}</p>
      </div>
      <div className="w-full md:w-[40%] flex items-center justify-center p-4">
        <div aria-hidden="true" className="pointer-events-none fixed inset-0 overflow-hidden">
          <div className="absolute -left-40 top-1/4 h-96 w-96 rounded-full bg-indigo-600/10 blur-3xl" />
          <div className="absolute right-0 bottom-0 h-[28rem] w-[28rem] rounded-full bg-indigo-900/20 blur-3xl" />
        </div>

        <div className="relative w-full max-w-[440px] animate-[fadeIn_0.4s_ease-out]">
          <div className="flex items-center justify-end gap-2 mb-4">
            <LanguageToggle compact />
            <ThemeToggle compact />
          </div>

          <div className="mb-8 text-center flex flex-col items-center">
            <img src={logoAsset} alt="Luke Cloud" className="w-16 h-16 object-contain mb-4 drop-shadow-lg" />
            <h1 className="text-2xl font-semibold text-zinc-100">
              {showGuestModal ? t('guestReady') : mode === 'recovery' ? t('recoveryTitle') : isSignUp ? t('createTitle') : t('signInTitle')}
            </h1>
            {!showGuestModal && mode !== 'recovery' && (
              <p className="mt-1.5 text-sm text-zinc-400">
                {isSignUp ? t('haveAccount') : t('noAccount')}{' '}
                <button
                  type="button"
                  onClick={() => { setMode(isSignUp ? 'signIn' : 'signUp'); setError(''); setSuccess(''); }}
                  className="text-indigo-400 hover:text-indigo-300 underline-offset-4 hover:underline transition-colors"
                >
                  {isSignUp ? t('signIn') : t('createAccount')}
                </button>
              </p>
            )}
          </div>

          <div className="rounded-3xl bg-surface-2 ring-1 ring-border-subtle backdrop-blur-xl border border-border-strong p-6 sm:p-7 space-y-5 w-full">
            {error && (
              <div role="alert" className="flex items-start gap-2 rounded-xl bg-red-500/10 border border-red-500/20 px-4 py-3 text-sm text-red-400 break-words">
                <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}
            {success && (
              <div className="flex items-start gap-2 rounded-xl bg-emerald-500/10 border border-emerald-500/20 px-4 py-3 text-sm text-emerald-400">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{success}</span>
              </div>
            )}

            {showGuestModal ? (
              <div className="space-y-5">
                <p className="text-sm text-zinc-300 leading-relaxed">{t('guestReadyHint')}</p>
                {([
                  [t('username'), guestCredentials.username, t('copyUsername')],
                  [t('password'), guestCredentials.password, t('copyPassword')],
                ] as const).map(([label, value, copyLabel]) => (
                  <div key={label} className="space-y-1.5">
                    <label className={labelClass}>{label}</label>
                    <div className="flex items-center gap-2">
                      <input type="text" readOnly value={value} className={`${inputClass} font-mono`} />
                      <button
                        type="button"
                        onClick={() => copyToClipboard(value)}
                        className="grid size-11 place-items-center rounded-xl bg-base/60 border border-border-subtle/60 text-zinc-400 hover:text-zinc-200 transition-colors shrink-0"
                        title={copyLabel}
                        aria-label={copyLabel}
                      >
                        <Copy className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
                <div className="space-y-1.5">
                  <label htmlFor="guest-invite" className={labelClass}>{t('inviteCode')}</label>
                  <input
                    id="guest-invite"
                    type="text"
                    value={inviteCode} maxLength={INVITE_CODE_MAX} autoComplete="one-time-code"
                    onChange={(e) => setInviteCode(e.target.value)}
                    className={inputClass}
                    placeholder={t('invitePlaceholder')}
                  />
                </div>
                <button
                  type="button"
                  onClick={handleGuestConfirm}
                  disabled={isGuestLoading}
                  className="w-full rounded-xl bg-indigo-600 hover:bg-indigo-500 transition-all py-3 text-sm font-medium text-white disabled:opacity-60 min-h-[44px]"
                >
                  {isGuestLoading ? t('activating') : t('continueDashboard')}
                </button>
                <button
                  type="button"
                  onClick={downloadCredentials}
                  className="w-full text-zinc-400 hover:text-zinc-200 text-xs font-medium underline underline-offset-4 transition-colors text-center min-h-[44px]"
                >
                  {t('downloadCredentials')}
                </button>
              </div>
            ) : (
              <>
                {mode === 'recovery' && <p className="text-sm text-zinc-400 leading-relaxed">{t('recoveryHint')}</p>}
                <form className="space-y-4" onSubmit={handleSubmit}>
                  {isSignUp && (
                    <div className="space-y-1.5">
                      <label htmlFor="name" className={labelClass}>{t('fullName')}</label>
                      <input id="name" type="text" required maxLength={DISPLAY_NAME_MAX} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} placeholder={t('yourName')} />
                    </div>
                  )}
                  <div className="space-y-1.5">
                    <label htmlFor="username" className={labelClass}>{t('username')}</label>
                    <input
                      id="username" type="text" autoComplete="username" required
                      title={t('usernamePattern')} maxLength={64}
                      value={username} onChange={(e) => setUsername(e.target.value.toLowerCase())}
                      className={inputClass} placeholder="username"
                    />
                  </div>
                  {mode === 'recovery' && (
                    <div className="space-y-1.5">
                      <label htmlFor="recovery-code" className={labelClass}>{t('recoveryCode')}</label>
                      <input
                        id="recovery-code" type="text" required autoComplete="off"
                        maxLength={40} value={recoveryCode} onChange={(e) => setRecoveryCode(e.target.value.toUpperCase())}
                        className={`${inputClass} font-mono`} placeholder="LUKE-XXXXX-XXXXX-XXXXX-XXXXX"
                      />
                    </div>
                  )}
                  <div className="space-y-1.5">
                    <label htmlFor="password" className={labelClass}>
                      {mode === 'recovery' ? t('newPassword') : t('password')}
                    </label>
                    <div className="relative">
                      <input
                        id="password"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete={mode === 'signIn' ? 'current-password' : 'new-password'}
                        required maxLength={PASSWORD_MAX} value={password} onChange={(e) => setPassword(e.target.value)}
                        className={`${inputClass} pr-11`} placeholder="••••••••"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        aria-label={showPassword ? t('hidePassword') : t('showPassword')}
                        className="absolute inset-y-0 right-0 grid w-11 place-items-center text-zinc-400 hover:text-zinc-300 transition-colors"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                  {mode === 'recovery' && (
                    <div className="space-y-1.5">
                      <label htmlFor="confirm-password" className={labelClass}>{t('confirmNewPassword')}</label>
                      <input
                        id="confirm-password" type="password" autoComplete="new-password" required maxLength={PASSWORD_MAX}
                        value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)}
                        className={inputClass} placeholder="••••••••"
                      />
                    </div>
                  )}
                  {isSignUp && (
                    <div className="space-y-1.5">
                      <label htmlFor="invite" className={labelClass}>{t('inviteCode')}</label>
                      <input
                        id="invite" type="text" required maxLength={INVITE_CODE_MAX} autoComplete="one-time-code" value={inviteCode}
                        onChange={(e) => setInviteCode(e.target.value)}
                        className={inputClass} placeholder={t('invitePlaceholder')}
                      />
                      <p className="text-xs text-zinc-400">{t('inviteRequired')}</p>
                    </div>
                  )}
                  <button
                    type="submit" disabled={loading}
                    className="w-full rounded-xl bg-indigo-600 hover:bg-indigo-500 transition-all py-3 text-sm font-medium text-white disabled:opacity-60 flex items-center justify-center gap-2 min-h-[44px]"
                  >
                    {loading ? spinner : mode === 'recovery' ? t('resetPassword') : isSignUp ? t('createAccount') : t('signIn')}
                  </button>
                </form>

                {mode === 'signIn' && (
                  <button
                    type="button"
                    onClick={() => { setMode('recovery'); setError(''); setSuccess(''); setPassword(''); }}
                    className="w-full text-sm text-indigo-400 hover:text-indigo-300 underline-offset-4 hover:underline min-h-[44px]"
                  >
                    {t('forgotPassword')}
                  </button>
                )}
                {mode === 'recovery' && (
                  <button
                    type="button"
                    onClick={() => { setMode('signIn'); setError(''); setPassword(''); }}
                    className="w-full text-sm text-indigo-400 hover:text-indigo-300 underline-offset-4 hover:underline min-h-[44px]"
                  >
                    {t('backToSignIn')}
                  </button>
                )}

                {mode !== 'recovery' && (
                  <>
                    <div className="relative py-1">
                      <div className="absolute inset-0 flex items-center">
                        <div className="w-full border-t border-border-subtle/40" />
                      </div>
                      <div className="relative flex justify-center">
                        <span className="bg-surface-2 px-3 text-[11px] uppercase tracking-widest text-zinc-400">{t('orContinueWith')}</span>
                      </div>
                    </div>
                    <div className="space-y-3">
                      <button
                        type="button" onClick={handleGoogleLogin} disabled={loading || googleLoading}
                        className="w-full rounded-xl bg-surface-2 hover:bg-surface-hover transition-colors py-3 text-sm font-medium text-zinc-200 border border-border-subtle/60 flex items-center justify-center gap-3 disabled:opacity-60 min-h-[44px]"
                      >
                        {googleLoading ? spinner : (
                          <svg className="size-4" viewBox="0 0 24 24" aria-hidden="true">
                            <path fill="#4285F4" d="M23 12.3c0-.8-.1-1.5-.2-2.2H12v4.3h6.2c-.3 1.4-1.1 2.6-2.3 3.4v2.8h3.7C21.8 18.5 23 15.7 23 12.3z" />
                            <path fill="#34A853" d="M12 23c3.1 0 5.7-1 7.6-2.8l-3.7-2.8c-1 .7-2.3 1.1-3.9 1.1-3 0-5.5-2-6.4-4.7H1.8v2.9C3.7 20.5 7.5 23 12 23z" />
                            <path fill="#FBBC05" d="M5.6 13.8c-.2-.7-.4-1.4-.4-2.2s.1-1.5.4-2.2V6.5H1.8C1 8.1.5 10 .5 11.6c0 1.7.4 3.5 1.3 5l3.8-2.8z" />
                            <path fill="#EA4335" d="M12 4.6c1.7 0 3.2.6 4.4 1.7l3.3-3.3C17.7 1.2 15.1 0 12 0 7.5 0 3.7 2.5 1.8 6.5l3.8 2.9C6.5 6.6 9 4.6 12 4.6z" />
                          </svg>
                        )}
                        {t('continueGoogle')}
                      </button>
                      <p className="text-xs text-zinc-400 leading-relaxed">{t('googleExistingOnly')}</p>
                      <button
                        type="button" onClick={handleGuestAccess} disabled={loading}
                        className="w-full rounded-xl bg-indigo-500/10 hover:bg-indigo-500/20 transition-colors py-3 text-sm font-medium text-indigo-300 border border-indigo-500/30 flex items-center justify-center gap-2 disabled:opacity-60 min-h-[44px]"
                      >
                        <Zap className="w-4 h-4" />
                        {t('continueGuest')}
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
          </div>

          <p className="mt-6 text-center text-[11px] text-zinc-400">{t('privateStorageNote')}</p>
        </div>
      </div>
    </div>
  );
}
