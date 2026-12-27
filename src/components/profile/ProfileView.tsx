import { useEffect, useMemo, useState } from 'react';
import { User, KeyRound, FolderOpen, HardDrive, CalendarDays, Mail, AtSign, ShieldCheck, Copy, Languages, Palette, Lock } from 'lucide-react';
import { supabase } from '../../lib/services/supabaseClient';
import type { VFSNode } from '../../types';
import { usePreferences, LanguageToggle, ThemeToggle } from '../../lib/preferences';

interface ProfileViewProps {
  activeUser: any;
  vfsNodes: VFSNode[];
  onNameChange?: (name: string) => void;
}

const inputClass =
  'w-full rounded-lg bg-surface-2 border border-border-subtle px-3 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-indigo-500 min-h-[44px]';

export const ProfileView = ({ activeUser, vfsNodes, onNameChange }: ProfileViewProps) => {
  const { t, formatSize, formatDate, language, themePreference } = usePreferences();
  const [displayName, setDisplayName] = useState<string>(activeUser?.name || '');
  const [nameBusy, setNameBusy] = useState(false);
  const [nameMsg, setNameMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwMsg, setPwMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [recoveryStatus, setRecoveryStatus] = useState<{ hasCode: boolean; createdAt: string | null } | null>(null);
  const [recoveryCode, setRecoveryCode] = useState('');
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [recoveryMsg, setRecoveryMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [encryptDefault, setEncryptDefault] = useState<boolean>(() => {
    if (activeUser?.id) {
      const stored = localStorage.getItem(`luke-cloud-encrypt-default:${activeUser.id}`);
      if (stored !== null) return stored === 'true';
    }
    return activeUser?.user_metadata?.encrypt_default === true;
  });
  const saveEncryptDefault = (value: boolean) => {
    setEncryptDefault(value);
    if (activeUser?.id) {
      localStorage.setItem(`luke-cloud-encrypt-default:${activeUser.id}`, String(value));
    }
    // Per-user, cross-device copy in auth metadata (like language/theme).
    supabase.auth.updateUser({ data: { encrypt_default: value } }).catch(() => {});
  };

  const stats = useMemo(() => {
    const files = vfsNodes.filter((n) => n.type === 'file');
    const folders = vfsNodes.filter((n) => n.type === 'folder');
    const bytes = files.reduce((sum, n) => sum + (Number(n.size) || 0), 0);
    return { fileCount: files.length, folderCount: folders.length, bytes };
  }, [vfsNodes]);

  const username =
    activeUser?.username || activeUser?.user_metadata?.username || activeUser?.email?.split('@')[0] || '-';
  const email = activeUser?.email || '-';
  const joined = formatDate(activeUser?.created_at || activeUser?.createdAt);
  const providers: string[] = (activeUser?.identities || []).map((i: any) => i.provider).filter(Boolean);
  const hasPasswordLogin = providers.length === 0 || providers.includes('email');

  // Save language/theme choices to the profile as well as this device.
  useEffect(() => {
    supabase.auth.updateUser({ data: { language, theme: themePreference } }).catch(() => {});
  }, [language, themePreference]);

  useEffect(() => {
    if (!hasPasswordLogin) return;
    supabase.rpc('get_recovery_status').then(({ data, error }) => {
      if (error || !data) return;
      const row = Array.isArray(data) ? data[0] : data;
      setRecoveryStatus({ hasCode: !!row?.has_code, createdAt: row?.created_at || null });
    });
  }, [hasPasswordLogin]);

  const saveName = async () => {
    const name = displayName.trim();
    if (!name) { setNameMsg({ ok: false, text: t('nameEmpty') }); return; }
    setNameBusy(true);
    setNameMsg(null);
    try {
      const { error } = await supabase.auth.updateUser({ data: { name } });
      if (error) throw error;
      if (activeUser?.id) await supabase.from('user').update({ name }).eq('id', activeUser.id);
      onNameChange?.(name);
      setNameMsg({ ok: true, text: t('nameSaved') });
    } catch {
      setNameMsg({ ok: false, text: t('nameSaveFailed') });
    } finally {
      setNameBusy(false);
    }
  };

  const changePassword = async () => {
    setPwMsg(null);
    if (!oldPassword) { setPwMsg({ ok: false, text: t('enterCurrentPassword') }); return; }
    if (newPassword.length < 8) { setPwMsg({ ok: false, text: t('passwordTooShort') }); return; }
    if (newPassword !== confirmPassword) { setPwMsg({ ok: false, text: t('passwordMismatch') }); return; }
    if (newPassword === oldPassword) { setPwMsg({ ok: false, text: t('passwordMustDiffer') }); return; }
    setPwBusy(true);
    try {
      const { error: verifyError } = await supabase.auth.signInWithPassword({ email, password: oldPassword });
      if (verifyError) { setPwMsg({ ok: false, text: t('currentPasswordWrong') }); return; }
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) throw error;
      setOldPassword(''); setNewPassword(''); setConfirmPassword('');
      setPwMsg({ ok: true, text: t('passwordChanged') });
    } catch {
      setPwMsg({ ok: false, text: t('passwordChangeFailed') });
    } finally {
      setPwBusy(false);
    }
  };

  const generateRecovery = async () => {
    setRecoveryBusy(true);
    setRecoveryMsg(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch('/api/auth/recovery', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
        },
        body: JSON.stringify({ action: 'generate' }),
      });
      const data = await res.json().catch(() => ({} as any));
      if (!res.ok || !data.code) throw new Error('generate failed');
      setRecoveryCode(data.code);
      setRecoveryStatus({ hasCode: true, createdAt: new Date().toISOString() });
    } catch {
      setRecoveryMsg({ ok: false, text: t('recoveryGenerateFailed') });
    } finally {
      setRecoveryBusy(false);
    }
  };

  const revokeRecovery = async () => {
    setRecoveryBusy(true);
    setRecoveryMsg(null);
    try {
      const { error } = await supabase.rpc('revoke_recovery_code');
      if (error) throw error;
      setRecoveryCode('');
      setRecoveryStatus({ hasCode: false, createdAt: null });
      setRecoveryMsg({ ok: true, text: t('recoveryRevoked') });
    } catch {
      setRecoveryMsg({ ok: false, text: t('recoveryRevokeFailed') });
    } finally {
      setRecoveryBusy(false);
    }
  };

  const rows = [
    { icon: AtSign, label: t('username'), value: username },
    { icon: Mail, label: t('email'), value: email },
    { icon: CalendarDays, label: t('joined'), value: joined },
    { icon: FolderOpen, label: `${t('file')} / ${t('folder')}`, value: t('fileFolderCount', { files: stats.fileCount, folders: stats.folderCount }) },
    { icon: HardDrive, label: t('storageUsed'), value: formatSize(stats.bytes) },
  ];

  return (
    <div className="flex flex-col gap-6 w-full max-w-2xl animate-[fadeIn_0.3s_ease-out]">
      <h2 className="text-2xl font-semibold text-zinc-100 tracking-tight flex items-center gap-2">
        <User className="w-6 h-6 text-indigo-400" /> {t('profile')}
      </h2>

      <section className="rounded-2xl border border-border-subtle/60 bg-surface-2 p-5 flex flex-col gap-4">
        <div className="flex items-center gap-4">
          {activeUser?.image ? (
            <img src={activeUser.image} alt="" className="w-14 h-14 rounded-xl object-cover" />
          ) : (
            <div className="w-14 h-14 rounded-xl bg-indigo-500 text-white flex items-center justify-center font-bold text-xl shrink-0">
              {(displayName || username || 'L').charAt(0).toUpperCase()}
            </div>
          )}
          <div className="min-w-0">
            <p className="text-lg font-semibold text-zinc-100 truncate">{displayName || username}</p>
            <p className="text-sm text-zinc-400 truncate">{email}</p>
          </div>
        </div>

        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {rows.map(({ icon: Icon, label, value }) => (
            <div key={label} className="rounded-lg bg-surface-2/60 border border-overlay/5 px-3 py-2.5">
              <dt className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-widest text-zinc-500">
                <Icon className="w-3.5 h-3.5" /> {label}
              </dt>
              <dd className="text-sm text-zinc-200 mt-1 break-all">{value}</dd>
            </div>
          ))}
        </dl>

        <div className="flex flex-col gap-2">
          <label htmlFor="profile-display-name" className="text-sm font-medium text-zinc-300">{t('displayName')}</label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              id="profile-display-name" className={inputClass} value={displayName}
              onChange={(e) => setDisplayName(e.target.value)} placeholder={t('displayName')} maxLength={60}
            />
            <button
              type="button" onClick={saveName} disabled={nameBusy}
              className="shrink-0 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-sm font-medium px-4 py-2.5 transition-colors min-h-[44px]"
            >
              {nameBusy ? t('saving') : t('saveName')}
            </button>
          </div>
          {nameMsg && <p className={`text-sm ${nameMsg.ok ? 'text-emerald-400' : 'text-red-400'}`}>{nameMsg.text}</p>}
        </div>
      </section>

      <section className="rounded-2xl border border-border-subtle/60 bg-surface-2 p-5 flex flex-col gap-4">
        <h3 className="text-base font-semibold text-zinc-100">{t('preferences')}</h3>
        <p className="text-sm text-zinc-400 -mt-2">{t('preferencesHint')}</p>
        <div className="flex flex-col gap-2">
          <span className="flex items-center gap-2 text-sm font-medium text-zinc-300">
            <Languages className="w-4 h-4 text-indigo-400" /> {t('language')}
          </span>
          <LanguageToggle />
        </div>
        <div className="flex flex-col gap-2">
          <span className="flex items-center gap-2 text-sm font-medium text-zinc-300">
            <Palette className="w-4 h-4 text-indigo-400" /> {t('theme')}
          </span>
          <ThemeToggle />
        </div>
        <label className="flex items-start justify-between gap-3 cursor-pointer">
          <span>
            <span className="flex items-center gap-2 text-sm font-medium text-zinc-300">
              <Lock className="w-4 h-4 text-indigo-400" /> {t('encryptDefault')}
            </span>
            <span className="block text-xs text-zinc-400 mt-1 leading-relaxed">{t('encryptDefaultHint')}</span>
          </span>
          <input
            type="checkbox" checked={encryptDefault}
            onChange={(e) => saveEncryptDefault(e.target.checked)}
            className="mt-0.5 size-5 accent-indigo-600 shrink-0"
            aria-label={t('encryptDefault')}
          />
        </label>
      </section>

      <section className="rounded-2xl border border-border-subtle/60 bg-surface-2 p-5 flex flex-col gap-4">
        <h3 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
          <KeyRound className="w-5 h-5 text-indigo-400" /> {t('changePassword')}
        </h3>
        {hasPasswordLogin ? (
          <>
            <div className="flex flex-col gap-2">
              <label htmlFor="profile-old-password" className="text-sm font-medium text-zinc-300">{t('currentPassword')}</label>
              <input id="profile-old-password" type="password" autoComplete="current-password" className={inputClass}
                value={oldPassword} onChange={(e) => setOldPassword(e.target.value)} placeholder={t('currentPassword')} />
            </div>
            <div className="flex flex-col gap-2">
              <label htmlFor="profile-new-password" className="text-sm font-medium text-zinc-300">{t('passwordMin')}</label>
              <input id="profile-new-password" type="password" autoComplete="new-password" className={inputClass}
                value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder={t('newPassword')} />
            </div>
            <div className="flex flex-col gap-2">
              <label htmlFor="profile-confirm-password" className="text-sm font-medium text-zinc-300">{t('repeatNewPassword')}</label>
              <input id="profile-confirm-password" type="password" autoComplete="new-password" className={inputClass}
                value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder={t('repeatNewPassword')} />
            </div>
            {pwMsg && <p className={`text-sm ${pwMsg.ok ? 'text-emerald-400' : 'text-red-400'}`}>{pwMsg.text}</p>}
            <button
              type="button" onClick={changePassword} disabled={pwBusy}
              className="self-start rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-sm font-medium px-4 py-2.5 transition-colors min-h-[44px]"
            >
              {pwBusy ? t('changing') : t('changePassword')}
            </button>
          </>
        ) : (
          <p className="text-sm text-zinc-400">{t('googlePasswordNote')}</p>
        )}
      </section>

      {hasPasswordLogin && (
        <section className="rounded-2xl border border-border-subtle/60 bg-surface-2 p-5 flex flex-col gap-4">
          <h3 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-indigo-400" /> {t('recoverySection')}
          </h3>
          <p className="text-sm text-zinc-400">{t('recoveryExplain')}</p>
          <p className="text-sm text-zinc-300">
            {recoveryStatus?.hasCode
              ? t('recoveryActive', { date: formatDate(recoveryStatus.createdAt) })
              : t('recoveryNone')}
          </p>
          {recoveryCode && (
            <div className="rounded-xl border border-indigo-500/40 bg-indigo-500/10 p-4 flex flex-col gap-3">
              <p className="text-sm text-zinc-200">{t('recoveryGenerated')}</p>
              <div className="flex flex-col sm:flex-row gap-2">
                <code className="flex-1 rounded-lg bg-base/60 border border-border-subtle px-3 py-2.5 text-sm sm:text-base font-mono text-zinc-100 break-all">
                  {recoveryCode}
                </code>
                <button
                  type="button"
                  onClick={() => navigator.clipboard.writeText(recoveryCode).catch(() => {})}
                  className="shrink-0 inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium px-4 py-2.5 min-h-[44px]"
                >
                  <Copy className="w-4 h-4" /> {t('copyCode')}
                </button>
              </div>
            </div>
          )}
          {recoveryMsg && (
            <p className={`text-sm ${recoveryMsg.ok ? 'text-emerald-400' : 'text-red-400'}`}>{recoveryMsg.text}</p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button" onClick={generateRecovery} disabled={recoveryBusy}
              className="rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-sm font-medium px-4 py-2.5 min-h-[44px]"
            >
              {recoveryBusy ? t('generating') : recoveryStatus?.hasCode ? t('regenerateRecovery') : t('generateRecovery')}
            </button>
            {recoveryStatus?.hasCode && (
              <button
                type="button" onClick={revokeRecovery} disabled={recoveryBusy}
                className="rounded-lg border border-red-500/40 text-red-400 hover:bg-red-500/10 disabled:opacity-50 text-sm font-medium px-4 py-2.5 min-h-[44px]"
              >
                {recoveryBusy ? t('revoking') : t('revokeRecovery')}
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  );
};
