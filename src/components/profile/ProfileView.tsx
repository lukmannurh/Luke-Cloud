import { useMemo, useState } from 'react';
import { User, KeyRound, FolderOpen, HardDrive, CalendarDays, Mail, AtSign } from 'lucide-react';
import { supabase } from '../../lib/services/supabaseClient';
import type { VFSNode } from '../../types';

interface ProfileViewProps {
  activeUser: any;
  vfsNodes: VFSNode[];
  onNameChange?: (name: string) => void;
}

const formatSize = (bytes: number) => {
  if (!bytes) return '0 B';
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), sizes.length - 1);
  return `${parseFloat((bytes / Math.pow(1024, i)).toFixed(2))} ${sizes[i]}`;
};

const inputClass =
  'w-full rounded-lg bg-[#141432] border border-[#1e1e5a] px-3 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-indigo-500';

export const ProfileView = ({ activeUser, vfsNodes, onNameChange }: ProfileViewProps) => {
  const [displayName, setDisplayName] = useState<string>(activeUser?.name || '');
  const [nameBusy, setNameBusy] = useState(false);
  const [nameMsg, setNameMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwMsg, setPwMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const stats = useMemo(() => {
    const files = vfsNodes.filter((n) => n.type === 'file');
    const folders = vfsNodes.filter((n) => n.type === 'folder');
    const bytes = files.reduce((sum, n) => sum + (Number(n.size) || 0), 0);
    return { fileCount: files.length, folderCount: folders.length, bytes };
  }, [vfsNodes]);

  const username =
    activeUser?.username || activeUser?.user_metadata?.username || activeUser?.email?.split('@')[0] || '-';
  const email = activeUser?.email || '-';
  const joinedRaw = activeUser?.created_at || activeUser?.createdAt;
  const joined = joinedRaw
    ? new Date(joinedRaw).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' })
    : '-';
  const providers: string[] = (activeUser?.identities || []).map((i: any) => i.provider).filter(Boolean);
  const hasPasswordLogin = providers.length === 0 || providers.includes('email');

  const saveName = async () => {
    const name = displayName.trim();
    if (!name) {
      setNameMsg({ ok: false, text: 'Nama tampilan tidak boleh kosong.' });
      return;
    }
    setNameBusy(true);
    setNameMsg(null);
    try {
      const { error } = await supabase.auth.updateUser({ data: { name } });
      if (error) throw error;
      if (activeUser?.id) {
        await supabase.from('user').update({ name }).eq('id', activeUser.id);
      }
      onNameChange?.(name);
      setNameMsg({ ok: true, text: 'Nama tampilan berhasil disimpan.' });
    } catch (e: any) {
      setNameMsg({ ok: false, text: `Gagal menyimpan nama: ${e?.message || 'coba lagi.'}` });
    } finally {
      setNameBusy(false);
    }
  };

  const changePassword = async () => {
    setPwMsg(null);
    if (!oldPassword) {
      setPwMsg({ ok: false, text: 'Isi password lama dulu.' });
      return;
    }
    if (newPassword.length < 8) {
      setPwMsg({ ok: false, text: 'Password baru minimal 8 karakter.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwMsg({ ok: false, text: 'Konfirmasi password baru tidak sama.' });
      return;
    }
    if (newPassword === oldPassword) {
      setPwMsg({ ok: false, text: 'Password baru harus berbeda dari password lama.' });
      return;
    }
    setPwBusy(true);
    try {
      // Verify the current password before changing it.
      const { error: verifyError } = await supabase.auth.signInWithPassword({
        email,
        password: oldPassword,
      });
      if (verifyError) {
        setPwMsg({ ok: false, text: 'Password lama salah. Password tidak diubah.' });
        return;
      }
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) throw error;
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPwMsg({
        ok: true,
        text: 'Password berhasil diubah. Login berikutnya pakai password baru. Sesi ini tetap masuk.',
      });
    } catch (e: any) {
      setPwMsg({ ok: false, text: `Gagal mengubah password: ${e?.message || 'coba lagi.'}` });
    } finally {
      setPwBusy(false);
    }
  };

  const rows = [
    { icon: AtSign, label: 'Username', value: username },
    { icon: Mail, label: 'Email', value: email },
    { icon: CalendarDays, label: 'Bergabung', value: joined },
    {
      icon: FolderOpen,
      label: 'File / folder',
      value: `${stats.fileCount} file, ${stats.folderCount} folder`,
    },
    { icon: HardDrive, label: 'Ukuran terpakai', value: formatSize(stats.bytes) },
  ];

  return (
    <div className="flex flex-col gap-6 w-full max-w-2xl animate-[fadeIn_0.3s_ease-out]">
      <h2 className="text-2xl font-semibold text-zinc-100 tracking-tight flex items-center gap-2">
        <User className="w-6 h-6 text-indigo-400" /> Profile
      </h2>

      <section className="rounded-2xl border border-[#1e1e5a]/60 bg-[#0d0d24] p-5 flex flex-col gap-4">
        <div className="flex items-center gap-4">
          {activeUser?.image ? (
            <img src={activeUser.image} alt="Profile" className="w-14 h-14 rounded-xl object-cover" />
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
            <div key={label} className="rounded-lg bg-[#141432]/60 border border-white/5 px-3 py-2.5">
              <dt className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-widest text-zinc-500">
                <Icon className="w-3.5 h-3.5" /> {label}
              </dt>
              <dd className="text-sm text-zinc-200 mt-1 break-all">{value}</dd>
            </div>
          ))}
        </dl>

        <div className="flex flex-col gap-2">
          <label htmlFor="profile-display-name" className="text-sm font-medium text-zinc-300">
            Nama tampilan
          </label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              id="profile-display-name"
              className={inputClass}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Nama tampilan"
              maxLength={60}
            />
            <button
              type="button"
              onClick={saveName}
              disabled={nameBusy}
              className="shrink-0 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-sm font-medium px-4 py-2.5 transition-colors"
            >
              {nameBusy ? 'Menyimpan...' : 'Simpan nama'}
            </button>
          </div>
          {nameMsg && (
            <p className={`text-sm ${nameMsg.ok ? 'text-emerald-400' : 'text-red-400'}`}>{nameMsg.text}</p>
          )}
        </div>
      </section>

      <section className="rounded-2xl border border-[#1e1e5a]/60 bg-[#0d0d24] p-5 flex flex-col gap-4">
        <h3 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
          <KeyRound className="w-5 h-5 text-indigo-400" /> Ubah password
        </h3>
        {hasPasswordLogin ? (
          <>
            <div className="flex flex-col gap-2">
              <label htmlFor="profile-old-password" className="text-sm font-medium text-zinc-300">
                Password lama
              </label>
              <input
                id="profile-old-password"
                type="password"
                autoComplete="current-password"
                className={inputClass}
                value={oldPassword}
                onChange={(e) => setOldPassword(e.target.value)}
                placeholder="Password lama"
              />
            </div>
            <div className="flex flex-col gap-2">
              <label htmlFor="profile-new-password" className="text-sm font-medium text-zinc-300">
                Password baru (minimal 8 karakter)
              </label>
              <input
                id="profile-new-password"
                type="password"
                autoComplete="new-password"
                className={inputClass}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Password baru"
              />
            </div>
            <div className="flex flex-col gap-2">
              <label htmlFor="profile-confirm-password" className="text-sm font-medium text-zinc-300">
                Ulangi password baru
              </label>
              <input
                id="profile-confirm-password"
                type="password"
                autoComplete="new-password"
                className={inputClass}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Ulangi password baru"
              />
            </div>
            {pwMsg && (
              <p className={`text-sm ${pwMsg.ok ? 'text-emerald-400' : 'text-red-400'}`}>{pwMsg.text}</p>
            )}
            <button
              type="button"
              onClick={changePassword}
              disabled={pwBusy}
              className="self-start rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-sm font-medium px-4 py-2.5 transition-colors"
            >
              {pwBusy ? 'Mengubah...' : 'Ubah password'}
            </button>
          </>
        ) : (
          <p className="text-sm text-zinc-400">
            Akun ini masuk lewat Google, jadi tidak ada password Luke Cloud yang bisa diubah di sini.
            Ubah password lewat akun Google Anda.
          </p>
        )}
      </section>
    </div>
  );
};
