import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../lib/services/supabaseClient';
import { usePreferences } from '../../lib/preferences';
import { fetchWithTimeout } from '../../lib/robust';

const L = {
  id: {
    title: 'Admin', monitoring: 'Monitoring', users: 'Pengguna', active: 'Aktif', pending: 'Pending',
    disabled: 'Nonaktif', files: 'File', folders: 'Folder', storage: 'Storage', trash: 'Trash',
    chunks: 'Chunk', shares: 'Share aktif', bots: 'Bot pool', invites: 'Invite code',
    recentUploads: 'Upload terakhir', audit: 'Audit log', refresh: 'Muat ulang', loading: 'Memuat…',
    disable: 'Nonaktifkan', enable: 'Aktifkan', revokeSessions: 'Cabut sesi',
    newInvite: 'Buat invite', revoke: 'Cabut', label: 'Label invite', deleteFile: 'Hapus file',
    confirmDisable: 'Nonaktifkan pengguna ini? Sesi mereka dicabut.',
    confirmDelete: 'Hapus permanen file ini dari storage?',
    confirmRevokeSessions: 'Cabut semua sesi pengguna ini?',
    lastLogin: 'Login terakhir', never: 'belum pernah', apiOk: 'API + database OK',
    downloadsNote: 'Download tidak dicatat di server.',
    inviteOnce: 'Kode ini hanya tampil sekali. Berikan ke satu orang.',
    error: 'Gagal memuat data admin.', empty: 'Kosong.',
  },
  en: {
    title: 'Admin', monitoring: 'Monitoring', users: 'Users', active: 'Active', pending: 'Pending',
    disabled: 'Disabled', files: 'Files', folders: 'Folders', storage: 'Storage', trash: 'Trash',
    chunks: 'Chunks', shares: 'Active shares', bots: 'Bot pool', invites: 'Invite codes',
    recentUploads: 'Recent uploads', audit: 'Audit log', refresh: 'Refresh', loading: 'Loading…',
    disable: 'Disable', enable: 'Enable', revokeSessions: 'Revoke sessions',
    newInvite: 'Create invite', revoke: 'Revoke', label: 'Invite label', deleteFile: 'Delete file',
    confirmDisable: 'Disable this user? Their sessions will be revoked.',
    confirmDelete: 'Permanently delete this file from storage?',
    confirmRevokeSessions: 'Revoke all sessions for this user?',
    lastLogin: 'Last sign-in', never: 'never', apiOk: 'API + database OK',
    downloadsNote: 'Downloads are not logged on the server.',
    inviteOnce: 'This code is shown once. Give it to one person.',
    error: 'Failed to load admin data.', empty: 'Empty.',
  },
} as const;

async function adminFetch(method: string, body?: unknown) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  const r = await fetchWithTimeout('/api/admin', {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
  }, 30_000);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}

export function AdminView() {
  const { language: lang, formatSize, formatDate } = usePreferences() as any;
  const t = L[lang === 'en' ? 'en' : 'id'];
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  const [label, setLabel] = useState('');
  const [newCode, setNewCode] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setData(await adminFetch('GET')); setError(''); }
    catch { setError(t.error); }
  }, [t.error]);

  useEffect(() => { load(); }, [load]);

  const act = async (action: string, target?: string, detail?: any, confirmMsg?: string) => {
    if (busy) return;
    if (confirmMsg && !window.confirm(confirmMsg)) return;
    setBusy(true);
    try {
      const r = await adminFetch('POST', { action, target, detail });
      if (r.code) setNewCode(r.code);
      await load();
    } catch { setError(t.error); } finally { setBusy(false); }
  };

  if (!data && !error) return <p className="text-zinc-400">{t.loading}</p>;
  const o = data?.overview || {};
  const cards: Array<[string, any]> = [
    [t.users, o.users_total], [t.active, o.users_active], [t.pending, o.users_pending],
    [t.disabled, o.users_disabled], [t.files, o.files_total], [t.folders, o.folders_total],
    [t.storage, formatSize(Number(o.storage_bytes || 0))], [t.trash, o.trash_total],
    [t.chunks, o.chunks_total], [t.shares, o.share_active],
  ];
  const card = 'rounded-xl border border-border-subtle bg-surface-2/40 p-4';
  const btn = 'rounded-lg border border-border-subtle px-3 min-h-[40px] text-xs hover:bg-surface-2 disabled:opacity-50';

  return (
    <div className="flex flex-col gap-6 w-full">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h2 className="text-2xl font-semibold tracking-tight">{t.title} · {t.monitoring}</h2>
        <button type="button" disabled={busy} className={btn} onClick={load}>{t.refresh}</button>
      </div>
      {error && <p className="text-red-400 text-sm break-all">{error}</p>}
      <p className="text-sm text-zinc-400">{t.apiOk} · {o.generated_at ? formatDate(o.generated_at) : ''} · {t.downloadsNote}</p>

      <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {cards.map(([k, v]) => (
          <div key={k} className={card}>
            <div className="text-xs text-zinc-400">{k}</div>
            <div className="text-xl font-semibold mt-1">{v ?? '—'}</div>
          </div>
        ))}
      </section>

      <section className={card}>
        <h3 className="font-semibold mb-3">{t.bots}</h3>
        <div className="flex flex-wrap gap-2">
          {(data?.bots || []).map((b: any) => (
            <span key={b.index} className={`rounded-full px-3 py-1 text-xs ${b.ok ? 'bg-emerald-500/15 text-emerald-400' : 'bg-red-500/15 text-red-400'}`}>
              #{b.index + 1} {b.username ? `@${b.username}` : ''} {b.ok ? 'OK' : 'DOWN'}
            </span>
          ))}
        </div>
      </section>

      <section className={card}>
        <h3 className="font-semibold mb-3">{t.users}</h3>
        <div className="flex flex-col gap-3">
          {(o.users || []).map((u: any) => (
            <div key={u.id} className="flex flex-wrap items-center gap-2 border-b border-border-subtle/50 pb-3">
              <div className="min-w-0 flex-1">
                <div className="font-medium truncate">{u.username} {u.role === 'admin' && <span className="text-indigo-400 text-xs">ADMIN</span>}</div>
                <div className="text-xs text-zinc-400 truncate">
                  {u.email} · {u.status} · {u.files} {t.files} · {formatSize(Number(u.storage_bytes || 0))}
                  {' · '}{t.lastLogin}: {u.last_sign_in_at ? formatDate(u.last_sign_in_at) : t.never}
                </div>
              </div>
              {u.role !== 'admin' && (u.status === 'disabled'
                ? <button type="button" disabled={busy} className={btn} onClick={() => act('set_status', u.id, { status: 'active' })}>{t.enable}</button>
                : <button type="button" disabled={busy} className={btn} onClick={() => act('set_status', u.id, { status: 'disabled' }, t.confirmDisable)}>{t.disable}</button>)}
              <button type="button" disabled={busy} className={btn} onClick={() => act('revoke_sessions', u.id, {}, t.confirmRevokeSessions)}>{t.revokeSessions}</button>
            </div>
          ))}
        </div>
      </section>

      <section className={card}>
        <h3 className="font-semibold mb-3">{t.invites}</h3>
        <div className="flex flex-wrap gap-2 mb-3">
          <input value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} placeholder={t.label}
            className="rounded-lg border border-border-subtle bg-surface-2 px-3 py-1.5 text-sm" />
          <button type="button" disabled={busy} className={btn} onClick={() => act('invite_create', undefined, { label: label || 'admin', days: 7 })}>{t.newInvite}</button>
        </div>
        {newCode && <p className="text-sm mb-3"><code className="font-mono break-all">{newCode}</code><br /><span className="text-zinc-400">{t.inviteOnce}</span></p>}
        <div className="flex flex-col gap-2 text-sm">
          {(o.invite_list || []).map((i: any) => (
            <div key={i.id} className="flex flex-wrap items-center gap-2">
              <span className="flex-1 min-w-0 truncate">{i.label} · {i.status} · {formatDate(i.expires_at)}</span>
              {i.status === 'unused' && (
                <button type="button" disabled={busy} className={btn} onClick={() => act('invite_revoke', i.id)}>{t.revoke}</button>
              )}
            </div>
          ))}
          {!(o.invite_list || []).length && <span className="text-zinc-400">{t.empty}</span>}
        </div>
      </section>

      <section className={card}>
        <h3 className="font-semibold mb-3">{t.recentUploads}</h3>
        <div className="flex flex-col gap-2 text-sm">
          {(o.recent_uploads || []).map((f: any) => (
            <div key={f.node_id} className="flex flex-wrap items-center gap-2">
              <span className="flex-1 min-w-0 truncate">{f.name} · {f.owner} · {formatSize(Number(f.size || 0))} · {formatDate(f.created_at)}</span>
              <button type="button" disabled={busy} className={btn} onClick={() => act('delete_node', f.node_id, {}, t.confirmDelete)}>{t.deleteFile}</button>
            </div>
          ))}
          {!(o.recent_uploads || []).length && <span className="text-zinc-400">{t.empty}</span>}
        </div>
      </section>

      <section className={card}>
        <h3 className="font-semibold mb-3">{t.audit}</h3>
        <div className="flex flex-col gap-1 text-sm text-zinc-400">
          {(o.audit || []).map((a: any, i: number) => (
            <div key={i} className="break-all">{formatDate(a.created_at)} · {a.action} · {a.target || ''}</div>
          ))}
          {!(o.audit || []).length && <span>{t.empty}</span>}
        </div>
      </section>
    </div>
  );
}
