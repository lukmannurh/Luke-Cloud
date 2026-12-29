import { useEffect, useState, useRef, lazy, Suspense } from 'react';
import { flushSync } from 'react-dom';
import { uploadService } from './lib/services/upload.service';
import { downloadService } from './lib/services/download.service';
import { vfsService } from './lib/services/vfs.service';
import { ensureUserExistsInDB } from './lib/services/vfs.supabase.service';
import { LogOut, LayoutDashboard, Folder, HardDrive, Plus, User, Trash2, ShieldCheck } from 'lucide-react';
import logoAsset from './assets/logo.webp';

import { BetterAuthForm } from './components/auth/BetterAuthForm';
import { authClient } from './lib/auth-client';
import { supabase } from './lib/services/supabaseClient';
import { Button } from './components/ui/Button';
import { Breadcrumbs, BreadcrumbItem } from './components/dashboard/Breadcrumbs';
import type { TransferTask } from './components/dashboard/StorageNodes';

import { usePreferences } from './lib/preferences';
import type { VFSNode, TelegramRef } from './types';
import {
  calculateTotalStorage, filterNodes, fileTypeOf,
  FILE_TYPE_FILTERS, type FileTypeFilter,
} from './lib/file-categories';
import { SYNC_POLL_INTERVAL_MS, shouldSyncPoll, syncDue } from './lib/sync-poll';

import { encryptionOf } from './lib/crypto';
import { Lock } from 'lucide-react';
import { cleanNodeName, NODE_NAME_MAX, withTimeout, isNetworkError, friendlyError } from './lib/robust';

// Dashboard views load on demand so the sign-in screen stays small.
const FileExplorer = lazy(() => import('./components/dashboard/FileExplorer').then(m => ({ default: m.FileExplorer })));
const DashboardView = lazy(() => import('./components/dashboard/DashboardView').then(m => ({ default: m.DashboardView })));
const StorageNodes = lazy(() => import('./components/dashboard/StorageNodes').then(m => ({ default: m.StorageNodes })));
const ProfileView = lazy(() => import('./components/profile/ProfileView').then(m => ({ default: m.ProfileView })));
const TrashView = lazy(() => import('./components/trash/TrashView').then(m => ({ default: m.TrashView })));
const AnonymousShareView = lazy(() => import('./components/share/AnonymousShareView').then(m => ({ default: m.AnonymousShareView })));
const AdminView = lazy(() => import('./components/admin/AdminView').then(m => ({ default: m.AdminView })));
const ActivationScreen = lazy(() => import('./components/auth/ActivationScreen').then(m => ({ default: m.ActivationScreen })));
const WelcomeScreen = lazy(() => import('./components/auth/WelcomeScreen').then(m => ({ default: m.WelcomeScreen })));
import { welcomeAlreadyDone } from './components/auth/WelcomeScreen';

/** Instant skeleton while a lazy tab chunk loads (was blank). */
function ViewSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true">
      <div className="h-8 w-40 rounded-lg bg-surface-2 animate-pulse" />
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="h-[140px] rounded-xl bg-surface-2 animate-pulse" />
        ))}
      </div>
    </div>
  );
}
const InstallPrompt = lazy(() => import('./components/InstallPrompt').then(m => ({ default: m.InstallPrompt })));

type View = 'dashboard' | 'vfs' | 'nodes' | 'profile' | 'trash' | 'admin';

const Sidebar = ({
  activeUser,
  isMobileMenuOpen,
  setIsMobileMenuOpen,
  isSidebarCollapsed,
  setIsSidebarCollapsed,
  currentView,
  setCurrentView,
  onNavigateView,
  setToastMessage,
  setIsUserAuthenticated,
  allFlattenedNodes = [],
  isAdmin = false
}: any) => {
  const { t, formatSize } = usePreferences();

  const [showLogoutModal, setShowLogoutModal] = useState(false);
  const totalBytes = calculateTotalStorage(allFlattenedNodes);

  return (
    <>
      {/* Mobile Backdrop */}
      {isMobileMenuOpen && (
        <div 
          className="fixed inset-0 bg-black/50 z-40 md:hidden" 
          onClick={() => setIsMobileMenuOpen(false)}
        />
      )}
      <div 
        className={`bg-base border-r border-border-subtle/40 flex flex-col justify-between h-dvh text-zinc-300 fixed left-0 top-0 z-50 transition-all duration-200 ease-in-out
        ${isMobileMenuOpen ? 'translate-x-0' : '-translate-x-full'} md:translate-x-0 pb-[env(safe-area-inset-bottom)]
        ${isSidebarCollapsed ? 'md:w-16' : 'md:w-[240px]'} w-[240px] max-w-[85vw]`}
      >
        <div className="p-4 border-b border-border-subtle/40 flex items-center justify-between h-20">
          <div className="flex items-center gap-2 overflow-hidden">
            <div className={`flex flex-col transition-opacity duration-200 min-w-0 ${isSidebarCollapsed ? 'md:opacity-0 md:w-0' : 'opacity-100'}`}>
              <div className="flex items-center gap-2 flex-shrink-0">
                <img src={logoAsset} alt="Logo" className="w-6 h-6 object-contain hidden md:block flex-shrink-0" />
                <span className="text-lg font-bold text-zinc-100 tracking-tight whitespace-nowrap block truncate">Luke Cloud</span>
              </div>
            </div>
          </div>

          <button 
            onClick={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
            className="hidden md:flex p-1 hover:bg-surface-3/60 rounded-md text-zinc-400 hover:text-zinc-200"
          >
            {isSidebarCollapsed ? (
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 5l7 7-7 7M5 5l7 7-7 7" />
              </svg>
            ) : (
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 19l-7-7 7-7m8 14l-7-7 7-7" />
              </svg>
            )}
          </button>
        </div>
        
        <nav className="flex-1 flex flex-col gap-2 p-3 relative">
          {/* Active Indicator Pill */}
          <div 
            className="absolute left-3 right-3 h-[44px] bg-surface-2 border border-overlay/5 rounded-lg transition-transform duration-200 ease-in-out pointer-events-none"
            style={{ 
              top: '12px',
              transform: currentView === 'dashboard' ? 'translateY(0px)' : 
                         currentView === 'vfs' ? 'translateY(52px)' : 
                         currentView === 'nodes' ? 'translateY(104px)' :
                         currentView === 'profile' ? 'translateY(156px)' :
                         currentView === 'trash' ? 'translateY(208px)' :
                         'translateY(104px)' // fallback
            }}
          />
          
          <button 
            onClick={() => { if (onNavigateView) { onNavigateView('dashboard'); } else { setCurrentView('dashboard'); } setIsMobileMenuOpen(false); }}
            className={`flex items-center gap-3 px-3 py-2.5 min-h-[44px] rounded-lg transition-colors font-medium overflow-hidden group relative z-10
              ${currentView === 'dashboard' ? 'text-indigo-400 border-l-2 border-indigo-500' : 'text-zinc-400 hover:text-zinc-100 hover:bg-surface-2/50 border-l-2 border-transparent'}`}
            title={t('dashboard')}
          >
            <svg className="w-5 h-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM14 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zM14 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z" />
            </svg>
            <span className={`text-sm whitespace-nowrap transition-opacity duration-200 ${isSidebarCollapsed ? 'md:opacity-0 md:w-0' : 'opacity-100'}`}>{t('dashboard')}</span>
          </button>
          
          <button 
            onClick={() => { if (onNavigateView) { onNavigateView('vfs'); } else { setCurrentView('vfs'); } setIsMobileMenuOpen(false); }}
            className={`flex items-center gap-3 px-3 py-2.5 min-h-[44px] rounded-lg transition-colors font-medium overflow-hidden group relative z-10
              ${currentView === 'vfs' ? 'text-indigo-400 border-l-2 border-indigo-500' : 'text-zinc-400 hover:text-zinc-100 hover:bg-surface-2/50 border-l-2 border-transparent'}`}
            title={t('files')}
          >
            <svg className="w-5 h-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
            </svg>
            <span className={`text-sm whitespace-nowrap transition-opacity duration-200 ${isSidebarCollapsed ? 'md:opacity-0 md:w-0' : 'opacity-100'}`}>{t('files')}</span>
          </button>
          
          <button 
            onClick={() => { if (onNavigateView) { onNavigateView('nodes'); } else { setCurrentView('nodes'); } setIsMobileMenuOpen(false); }}
            className={`flex items-center gap-3 px-3 py-2.5 min-h-[44px] rounded-lg transition-colors font-medium overflow-hidden group relative z-10
              ${currentView === 'nodes' ? 'text-indigo-400 border-l-2 border-indigo-500' : 'text-zinc-400 hover:text-zinc-100 hover:bg-surface-2/50 border-l-2 border-transparent'}`}
            title={t('storage')}
          >
            <svg className="w-5 h-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
            </svg>
            <span className={`text-sm whitespace-nowrap transition-opacity duration-200 ${isSidebarCollapsed ? 'md:opacity-0 md:w-0' : 'opacity-100'}`}>{t('storage')}</span>
          </button>
          
          <button
            onClick={() => { if (onNavigateView) { onNavigateView('profile'); } else { setCurrentView('profile'); } setIsMobileMenuOpen(false); }}
            className={`flex items-center gap-3 px-3 py-2.5 min-h-[44px] rounded-lg transition-colors font-medium overflow-hidden group relative z-10
              ${currentView === 'profile' ? 'text-indigo-400 border-l-2 border-indigo-500' : 'text-zinc-400 hover:text-zinc-100 hover:bg-surface-2/50 border-l-2 border-transparent'}`}
            title={t('profile')}
          >
            <User className="w-5 h-5 shrink-0" />
            <span className={`text-sm whitespace-nowrap transition-opacity duration-200 ${isSidebarCollapsed ? 'md:opacity-0 md:w-0' : 'opacity-100'}`}>{t('profile')}</span>
          </button>

          <button
            onClick={() => { if (onNavigateView) { onNavigateView('trash'); } else { setCurrentView('trash'); } setIsMobileMenuOpen(false); }}
            className={`flex items-center gap-3 px-3 py-2.5 min-h-[44px] rounded-lg transition-colors font-medium overflow-hidden group relative z-10
              ${currentView === 'trash' ? 'text-indigo-400 border-l-2 border-indigo-500' : 'text-zinc-400 hover:text-zinc-100 hover:bg-surface-2/50 border-l-2 border-transparent'}`}
            title={t('trash')}
          >
            <Trash2 className="w-5 h-5 shrink-0" />
            <span className={`text-sm whitespace-nowrap transition-opacity duration-200 ${isSidebarCollapsed ? 'md:opacity-0 md:w-0' : 'opacity-100'}`}>{t('trash')}</span>
          </button>

          {isAdmin && (
          <button
            onClick={() => { if (onNavigateView) { onNavigateView('admin'); } else { setCurrentView('admin'); } setIsMobileMenuOpen(false); }}
            className={`flex items-center gap-3 px-3 py-2.5 min-h-[44px] rounded-lg transition-colors font-medium overflow-hidden group relative z-10
              ${currentView === 'admin' ? 'text-indigo-400 border-l-2 border-indigo-500' : 'text-zinc-400 hover:text-zinc-100 hover:bg-surface-2/50 border-l-2 border-transparent'}`}
            title="Admin"
          >
            <ShieldCheck className="w-5 h-5 shrink-0" />
            <span className={`text-sm whitespace-nowrap transition-opacity duration-200 ${isSidebarCollapsed ? 'md:opacity-0 md:w-0' : 'opacity-100'}`}>Admin</span>
          </button>
          )}

        </nav>
        
        {/* Storage summary and account */}
        {!isSidebarCollapsed && (
          <div className="px-4 py-4 mt-auto border-t border-border-subtle/40 flex flex-col gap-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
            
            {/* User Profile Widget - Moved to bottom */}
            <div className="flex items-center gap-3 bg-surface-3/20 p-2.5 rounded-xl border border-border-subtle/40 shrink-0 relative group">
              {activeUser?.image ? (
                <div className="relative w-8 h-8 shrink-0 rounded-md overflow-hidden bg-slate-800 flex items-center justify-center">
                  <img 
                    src={activeUser.image} 
                    alt="Profile" 
                    className="w-full h-full object-cover"
                    onError={(e) => {
                      e.currentTarget.style.display = 'none';
                      if (e.currentTarget.parentElement) {
                        const fallback = e.currentTarget.parentElement.querySelector('.fallback-initial');
                        if (fallback) (fallback as HTMLElement).style.display = 'flex';
                      }
                    }}
                  />
                  <span className="fallback-initial hidden text-white font-bold text-sm">
                    {(activeUser?.name || activeUser?.email || 'L').charAt(0).toUpperCase()}
                  </span>
                </div>
              ) : (
                <div className="w-8 h-8 shrink-0 rounded-md bg-indigo-500 border border-indigo-400/30 text-white flex items-center justify-center font-bold text-sm">
                  {(activeUser?.name || activeUser?.email || 'L').charAt(0).toUpperCase()}
                </div>
              )}
              <button type="button" title={t('profile')} onClick={() => { if (onNavigateView) { onNavigateView('profile'); } else { setCurrentView('profile'); } setIsMobileMenuOpen(false); }} className="flex flex-col overflow-hidden flex-1 text-left">
                <span className="text-sm font-semibold text-zinc-200 truncate">{activeUser?.name || t('profile')}</span>
                <span className="text-[11px] text-zinc-400 truncate" title={activeUser?.email || ''}>{activeUser?.email || ''}</span>
              </button>
              <button 
                onClick={() => setShowLogoutModal(true)}
                className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-md text-zinc-400 hover:text-red-400 hover:bg-surface-hover transition-colors shrink-0 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                title={t('signOut')} aria-label={t('signOut')}
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs font-medium text-zinc-400">
                <div className="flex items-center gap-1.5">
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 15a4 4 0 004 4h9a5 5 0 10-.1-9.999 5.002 5.002 0 10-9.78 2.096A4.001 4.001 0 003 15z" />
                  </svg>
                  <span className="text-[11px] font-semibold uppercase tracking-widest">{t('storage')}</span>
                </div>
              </div>
              <div className="text-[11px] text-zinc-400 mt-0.5">
                {formatSize(totalBytes)} {t('used')}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Custom Logout Modal */}
      {showLogoutModal && (
        <div className="fixed inset-0 z-[99999] flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setShowLogoutModal(false)} />
          <div className="relative bg-base border border-border-subtle rounded-xl shadow-2xl p-6 w-full max-w-sm animate-[scaleIn_0.2s_ease-out]">
            <h2 className="text-xl font-semibold text-zinc-100 mb-2">{t('signOutTitle')}</h2>
            <p className="text-sm text-zinc-400 mb-6">{t('signOutQuestion')}</p>
            <div className="flex gap-3">
              <button
                onClick={() => setShowLogoutModal(false)}
                className="flex-1 px-4 py-2.5 min-h-[44px] text-sm font-medium text-zinc-300 hover:text-zinc-100 hover:bg-overlay/5 rounded-lg transition-colors"
              >
                {t('cancel')}
              </button>
              <button 
                onClick={async () => {
                  setShowLogoutModal(false);
                  try {
                    setToastMessage(null);
                    try {
                      await authClient.signOut();
                    } catch (e) {
                      console.warn('[SignOut] Network failed but proceeding locally:', e);
                    }
                  } catch (e) {
                    console.warn('[SignOut] Backend unreachable or sign out failed:', e);
                  } finally {
                    setIsUserAuthenticated(false);
                    setCurrentView('vfs');
                  }
                }}
                className="flex-1 px-4 py-2.5 min-h-[44px] text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg shadow-sm transition-colors"
              >
                {t('signOut')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default function App() {
  const { t, formatSize, setLanguage, setThemePreference } = usePreferences();
  const [isUserAuthenticated, setIsUserAuthenticated] = useState<boolean>(false);
  const [activeUser, setActiveUser] = useState<any>(null);
  const [sessionLoading, setSessionLoading] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);
  
  
  const [shareToken, setShareToken] = useState<string | null>(null);
  const [accountStatus, setAccountStatus] = useState<'active' | 'pending' | 'disabled' | null>(null);
  const [welcomeDone, setWelcomeDone] = useState<boolean>(() => welcomeAlreadyDone());
  const hasUpsertedRef = useRef(false);

  useEffect(() => {
    if (!isUserAuthenticated) { setIsAdmin(false); return; }
    supabase.rpc('is_admin').then(({ data }) => setIsAdmin(data === true));
  }, [isUserAuthenticated, activeUser?.id]);

  useEffect(() => {
    const path = window.location.pathname;
    if (path.startsWith('/share/')) {
      const token = decodeURIComponent(path.replace('/share/', '')).trim();
      if (token) setShareToken(token);
    }
  }, []);

  // Native Supabase Session Sync
  useEffect(() => {
    let mounted = true;

    // Supabase Keep-Alive Ping
    supabase.from('user').select('id').limit(1).then(() => {}, () => {});


    const processSession = async (session: any) => {
      if (!mounted) return;
      
      const currentUser = session?.user;

      if (currentUser) {
        // Pending Google accounts stop here: no profile claim, no
        // file loading. RLS + API enforce the same server-side.
        try {
          const { data: statusRows, error: statusErr } = await withTimeout(supabase.rpc('get_my_account_status'), 15_000) as any;
          const status = Array.isArray(statusRows) ? statusRows[0]?.status : null;
          if (statusErr || status !== 'active') {
            // Disabled is not pending: no invite form, ever.
            setAccountStatus(status === 'disabled' ? 'disabled' : 'pending');
            setActiveUser(currentUser);
            setIsUserAuthenticated(true);
            setSessionLoading(false);
            return;
          }
          setAccountStatus('active');
        } catch {
          setAccountStatus('pending');
          setActiveUser(currentUser);
          setIsUserAuthenticated(true);
          setSessionLoading(false);
          return;
        }
        currentUser.name = currentUser.user_metadata?.name;
        currentUser.username = currentUser.user_metadata?.username;
        currentUser.image = currentUser.user_metadata?.avatar_url;
        // Profile language/theme win over this device when present.
        const metaLanguage = currentUser.user_metadata?.language;
        if (metaLanguage === 'en' || metaLanguage === 'id') setLanguage(metaLanguage);
        const metaTheme = currentUser.user_metadata?.theme;
        if (metaTheme === 'system' || metaTheme === 'light' || metaTheme === 'dark') {
          setThemePreference(metaTheme);
        }

        if (!hasUpsertedRef.current) {
          hasUpsertedRef.current = true;
          try {
            const { data: existingUser } = await supabase.from('user').select('id').eq('id', currentUser.id).maybeSingle();
            if (!existingUser) {
              const prefix = currentUser.email ? currentUser.email.split('@')[0].replace(/[^a-zA-Z0-9]/g, '') : 'google';
              const randomSuffix = crypto.randomUUID().slice(0, 8);
              const generatedUsername = `${prefix}_${randomSuffix}`;

              const unifiedUserPayload: any = {
                id: currentUser.id,
                email: currentUser.email || `${currentUser.id}@guest.lukmancloud.local`,
                name: currentUser.name || currentUser.email?.split('@')[0] || 'Google User',
                emailVerified: true,
                username: currentUser.username || generatedUsername,
                image: currentUser.image || null,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
              };
              
              if (!currentUser.username) currentUser.username = unifiedUserPayload.username;

              const { error: insertErr } = await supabase.from('user').upsert(unifiedUserPayload, { onConflict: 'id' });
              if (insertErr) {
                console.error('[FATAL] Supabase user insert error:', insertErr);
                hasUpsertedRef.current = false;
              }
            }
          } catch (e) {
            console.error('[FATAL] Auto-link failed during user upsert:', e);
            hasUpsertedRef.current = false;
          }
        }

        // Purge any stale local storage VFS cache keys on user login so directory queries fetch fresh DB records
        try {
          const keysToRemove: string[] = [];
          for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && (key.startsWith('vfs_') || key.includes('cache'))) {
              keysToRemove.push(key);
            }
          }
          keysToRemove.forEach(k => localStorage.removeItem(k));
        } catch (e) {
          console.error('[App] Failed to purge VFS cache:', e);
        }

        if (!currentUser.username) {
           const prefix = currentUser.email ? currentUser.email.split('@')[0].replace(/[^a-zA-Z0-9]/g, '') : 'user';
           const randomSuffix = crypto.randomUUID().slice(0, 8);
           currentUser.username = `${prefix}_${randomSuffix}`;
        }
        
        setActiveUser(currentUser);
        setIsUserAuthenticated(true);
        setSessionLoading(false);
        // Keep the view from the URL (refresh on /profile or /dashboard
        // must not bounce to Files).
        const path = window.location.pathname.toLowerCase();
        setCurrentView(
          path.includes('profile') ? 'profile' :
          path.includes('trash') ? 'trash' :
          path.includes('dashboard') ? 'dashboard' :
          path.includes('admin') ? 'admin' :
          (path.includes('storage') || path.includes('nodes')) ? 'nodes' : 'vfs'
        );
      } else {
        setActiveUser(null);
        setAccountStatus(null);
        setIsUserAuthenticated(false);
        setSessionLoading(false);
      }
    };

    let sessionSettled = false;
    const slowTimer = setTimeout(() => {
      if (!sessionSettled && mounted) setSessionLoading(false);
    }, 12_000);
    supabase.auth.getSession().then(({ data: { session } }) => {
      sessionSettled = true;
      clearTimeout(slowTimer);
      processSession(session);
    }).catch(() => {
      sessionSettled = true;
      clearTimeout(slowTimer);
      if (mounted) setSessionLoading(false);
    });

    // 2. Listen to state changes to break the routing loop
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (_event, session) => {
      if (session && localStorage.getItem('block_auto_login') === 'true') {
        // Prevent processing session during registration flow
        return;
      }
      processSession(session);
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  const appState = isUserAuthenticated ? 'unlocked' : 'auth';

  // Core Services State

  // Defensive URL route helpers
  const getViewFromPath = (): View => {
    const path = window.location.pathname.toLowerCase();
    if (path.includes('dashboard')) return 'dashboard';
    if (path.includes('storage') || path.includes('nodes')) return 'nodes';
    if (path.includes('trash')) return 'trash';
    if (path.includes('profile')) return 'profile';
    if (path.includes('admin')) return 'admin';
    return 'vfs'; // Default fallback to My Drive / Files
  };

  const getFolderFromUrl = (): string => {
    const params = new URLSearchParams(window.location.search);
    return params.get('folder') || 'root';
  };

  // Navigation State initialized safely from URL
  const [currentView, setCurrentView] = useState<View>(getViewFromPath);
  const [currentFolderId, setCurrentFolderId] = useState<string>(getFolderFromUrl);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  // Safe navigation handler that updates view AND URL without triggering useEffect render loops
  const handleNavigateView = (view: View, folderId?: string) => {
    const targetFolder = folderId !== undefined ? folderId : (view === 'vfs' ? currentFolderId : 'root');
    setCurrentView(view);
    if (folderId !== undefined) {
      setCurrentFolderId(targetFolder);
    }

    const targetPath = view === 'vfs' ? '/files' : view === 'nodes' ? '/storage' : `/${view}`;
    const params = new URLSearchParams();
    if (view === 'vfs' && targetFolder && targetFolder !== 'root') {
      params.set('folder', targetFolder);
    }
    const newUrl = params.toString() ? `${targetPath}?${params.toString()}` : targetPath;
    if (window.location.pathname + window.location.search !== newUrl) {
      window.history.pushState(null, '', newUrl);
    }
  };

  useEffect(() => {
    document.title = currentView === 'vfs' ? `${t('myDrive')} - Luke Cloud`
      : currentView === 'dashboard' ? `${t('dashboard')} - Luke Cloud`
      : currentView === 'profile' ? `${t('profile')} - Luke Cloud`
      : currentView === 'trash' ? `${t('trash')} - Luke Cloud`
      : currentView === 'nodes' ? `${t('storage')} - Luke Cloud`
      : currentView === 'admin' ? 'Admin - Luke Cloud'
      : 'Luke Cloud';
  }, [currentView, t]);

  // VFS Explorer State
  const activeFolderIdRef = useRef<string>('root');
  
  useEffect(() => {
    activeFolderIdRef.current = currentFolderId;
  }, [currentFolderId]);

  // Listen to browser back/forward buttons (popstate) safely
  useEffect(() => {
    const handlePopState = () => {
      const view = getViewFromPath();
      const folder = getFolderFromUrl();
      setCurrentView(view);
      setCurrentFolderId(folder);
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const [vfsNodes, setVfsNodes] = useState<VFSNode[]>([]);
  const [loadingFolder, setLoadingFolder] = useState<boolean>(false);
  const [breadcrumbs, setBreadcrumbs] = useState<BreadcrumbItem[]>([{ id: 'root', name: 'My Drive' }]);

  // Quota & Transfers State
  const [activeTransfers, setActiveTransfers] = useState<TransferTask[]>([]);
  
  interface ActiveUpload {
    id: string;
    fileName: string;
    progress: number;
    status: 'queued' | 'uploading' | 'success' | 'error';
    errorMessage?: string;
  }
  const [activeUploadsTracker, setActiveUploadsTracker] = useState<Record<string, ActiveUpload>>({});
  const [isUploadMinimized, setIsUploadMinimized] = useState(false);

  interface DownloadProgressState {
    status: 'idle' | 'confirming' | 'decrypting' | 'success' | 'error';
    progress: number;
    fileName: string;
    errorMessage?: string;
    isMinimized?: boolean;
  }
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgressState>({ status: 'idle', progress: 0, fileName: '', isMinimized: false });

  // Modal States
  const [newFolderModalOpen, setNewFolderModalOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [deleteModalNode, setDeleteModalNode] = useState<VFSNode | null>(null);


  // Search and Sort States
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<VFSNode[]>([]);
  const [isSearchFocused, setIsSearchFocused] = useState(false);
  const [typeFilter, setTypeFilter] = useState<FileTypeFilter>('all');
  const [sortKey, setSortKey] = useState<'Alphabetical' | 'Last Modified' | 'File Size'>('Alphabetical');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');
  const [highlightedNodeId, setHighlightedNodeId] = useState<string | null>(null);

  const handleNavigateToFile = (parentId: string, fileId: string) => {
    setCurrentView('vfs');
    setCurrentFolderId(parentId);
    setHighlightedNodeId(fileId);
    setTimeout(() => setHighlightedNodeId(null), 3000);
  };

  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(-1);
  const [isGridView, setIsGridView] = useState(true);
  const [isNewMenuOpen, setIsNewMenuOpen] = useState(false);
  const [isFabMenuOpen, setIsFabMenuOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState<{title: string, message: string, type: 'success' | 'error' | 'info', actionLabel?: string, onAction?: () => void} | null>(null);
  
  const newMenuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  // Task 5: Inject active upload refresh disruption life guards
  useEffect(() => {
    const pendingUploads = Object.values(activeUploadsTracker).filter(u => u.status === 'uploading');
    const hasActiveUploads = pendingUploads.length > 0;
    
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (hasActiveUploads) {
        e.preventDefault();
        e.returnValue = t('uploadInProgressLeave');
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [activeUploadsTracker]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (newMenuRef.current && !newMenuRef.current.contains(event.target as Node)) {
        setIsNewMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Forcefully reset floating decryption modal telemetry on timeout exceptions
  useEffect(() => {
    const handlePreviewTimeout = () => {
      setDownloadProgress({ status: 'idle', progress: 0, fileName: '', isMinimized: false });
    };
    window.addEventListener('preview-timeout', handlePreviewTimeout);
    return () => window.removeEventListener('preview-timeout', handlePreviewTimeout);
  }, []);

  useEffect(() => {
    const handleDragOver = (e: DragEvent) => {
      e.preventDefault();
    };
    const handleDragLeave = (e: DragEvent) => { e.preventDefault(); };
    const handleDrop = (e: DragEvent) => {
      e.preventDefault();
      if (e.dataTransfer?.files && e.dataTransfer.files.length > 0 && currentView === 'vfs') {
        handleUploadFiles(Array.from(e.dataTransfer.files));
      }
    };
    
    document.addEventListener('dragover', handleDragOver);
    document.addEventListener('dragleave', handleDragLeave);
    document.addEventListener('drop', handleDrop);
    
    return () => {
      document.removeEventListener('dragover', handleDragOver);
      document.removeEventListener('dragleave', handleDragLeave);
      document.removeEventListener('drop', handleDrop);
    };
  }, [currentView, currentFolderId]);




  const [allFlattenedNodes, setAllFlattenedNodes] = useState<VFSNode[]>([]);


  // Load VFS Directory. The full registry is fetched once and
  // cached; folder/view navigation filters it locally (no query,
  // no spinner). Mutations and the refresh button pass force=true.
  const registryCacheRef = useRef<{ userId: string; nodes: VFSNode[] } | null>(null);
  const loadInFlightRef = useRef(false);
  const loadQueuedRef = useRef<{ folderId: string; silent: boolean } | null>(null);
  // silent=true is background sync (poll/focus/online): no spinner
  // over the grid and no error toast; the next tick retries. Loads
  // never overlap: a request during a load queues one rerun, so a
  // mutation refresh is never lost behind a poll that started earlier.
  const loadDirectory = async (folderId: string, force = false, silent = false) => {
    const cached = registryCacheRef.current;
    if (!force && cached && cached.userId === activeUser?.id) {
      setVfsNodes(cached.nodes.filter(n => n.parentId === folderId));
      return;
    }
    if (loadInFlightRef.current) {
      loadQueuedRef.current = { folderId, silent };
      return;
    }
    loadInFlightRef.current = true;
    if (!silent) setLoadingFolder(true);
    try {
      if (activeUser?.id) {
        await ensureUserExistsInDB(activeUser.id, activeUser.email, activeUser.name);
      }
      const globalRegistry = await vfsService.loadRegistry(undefined, activeUser?.id);
      registryCacheRef.current = { userId: activeUser?.id || '', nodes: globalRegistry };
      setAllFlattenedNodes(globalRegistry);
      setVfsNodes(globalRegistry.filter(n => n.parentId === folderId));
    } catch (err: any) {
      console.error('[App] Load directory error:', err);
      if (!silent) {
        // An empty list after a failed load looks like lost files;
        // say what happened and offer a retry.
        setToastMessage({
          title: t('loadFailed'),
          message: isNetworkError(err) ? t('networkError') : '',
          type: 'error',
          actionLabel: t('retry'),
          onAction: () => loadDirectory(folderId, true),
        });
        setTimeout(() => setToastMessage(null), 8000);
      }
    } finally {
      loadInFlightRef.current = false;
      if (!silent) setLoadingFolder(false);
      const queued = loadQueuedRef.current;
      loadQueuedRef.current = null;
      if (queued) loadDirectory(queued.folderId, true, queued.silent);
    }
  };

  useEffect(() => {
    if (appState === 'unlocked') {
      loadDirectory(currentFolderId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appState, currentFolderId, currentView]);

  const lastSyncRef = useRef(0);
  const uploadingRef = useRef(false);
  uploadingRef.current = Object.values(activeUploadsTracker)
    .some(u => u.status === 'uploading' || u.status === 'queued');
  useEffect(() => {
    if (appState !== 'unlocked') return;
    const sync = () => {
      const now = Date.now();
      if (!syncDue(lastSyncRef.current, now)) return;
      lastSyncRef.current = now;
      loadDirectory(currentFolderId, true, true);
    };
    // Light polling while visible: a change from another device
    // shows up within ~20 s. Pauses when hidden/offline/uploading
    // or in data-saver mode (see lib/sync-poll.ts).
    const poll = setInterval(() => {
      if (!shouldSyncPoll({
        visible: document.visibilityState === 'visible',
        online: navigator.onLine,
        uploading: uploadingRef.current,
        saveData: !!(navigator as any).connection?.saveData,
      })) return;
      sync();
    }, SYNC_POLL_INTERVAL_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') sync(); };
    const onOnline = () => {
      setToastMessage({ title: t('backOnline'), message: '', type: 'success' });
      setTimeout(() => setToastMessage(null), 3000);
      sync();
    };
    const onOffline = () => {
      setToastMessage({ title: t('offlineBanner'), message: '', type: 'error' });
      setTimeout(() => setToastMessage(null), 6000);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', sync);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', sync);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appState, currentFolderId]);

  // Prefetch the main tab chunks at idle so the first tap on a
  // mobile tab does not wait for a network fetch. Skipped when the
  // browser reports data-saver mode.
  useEffect(() => {
    if (appState !== 'unlocked') return;
    if ((navigator as any).connection?.saveData) return;
    const prefetch = () => {
      import('./components/dashboard/DashboardView').catch(() => {});
      import('./components/dashboard/FileExplorer').catch(() => {});
      import('./components/dashboard/StorageNodes').catch(() => {});
      import('./components/trash/TrashView').catch(() => {});
      import('./components/profile/ProfileView').catch(() => {});
    };
    const idle = (window as any).requestIdleCallback as
      ((cb: () => void, opts?: { timeout: number }) => number) | undefined;
    if (idle) {
      const handle = idle(prefetch, { timeout: 3000 });
      return () => (window as any).cancelIdleCallback?.(handle);
    }
    const timer = setTimeout(prefetch, 1200);
    return () => clearTimeout(timer);
  }, [appState]);

  // Keep the navigation cache in step with optimistic updates.
  useEffect(() => {
    if (activeUser?.id && allFlattenedNodes.length) {
      registryCacheRef.current = { userId: activeUser.id, nodes: allFlattenedNodes };
    }
  }, [allFlattenedNodes, activeUser?.id]);


  // Search Logic
  useEffect(() => {
    if (!searchQuery.trim()) {
      setSearchResults([]);
      return;
    }
    // Search and the type filter compose: with "Gambar" active,
    // search only suggests images.
    setSearchResults(filterNodes(allFlattenedNodes, typeFilter, searchQuery).slice(0, 50));
  }, [searchQuery, allFlattenedNodes, typeFilter]);

  // VFS Navigation
  const pushFolderUrl = (folderId: string) => {
    const url = folderId === 'root' ? '/files' : `/files?folder=${encodeURIComponent(folderId)}`;
    if (window.location.pathname + window.location.search !== url) {
      window.history.pushState(null, '', url);
    }
  };

  const handleNavigateFolder = (folderId: string) => {
    if (folderId === 'root') {
      setCurrentFolderId('root');
      setBreadcrumbs([{ id: 'root', name: 'My Drive' }]);
      pushFolderUrl('root');
      return;
    }
    const folderNode = allFlattenedNodes.find(n => n.id === folderId);
    if (folderNode && folderNode.type === 'folder') {
      setCurrentFolderId(folderId);
      
      // Compute full breadcrumb path
      const newBreadcrumbs: BreadcrumbItem[] = [];
      let current: any = folderNode;
      while (current && current.id !== 'root') {
        newBreadcrumbs.unshift({ id: current.id, name: current.name });
        current = allFlattenedNodes.find(n => n.id === current.parentId);
      }
      setBreadcrumbs([{ id: 'root', name: 'My Drive' }, ...newBreadcrumbs]);
      pushFolderUrl(folderId);
    }
  };

  const handleBreadcrumbNavigate = (id: string) => {
    setCurrentFolderId(id);
    pushFolderUrl(id);
    const index = breadcrumbs.findIndex(b => b.id === id);
    if (index !== -1) {
      setBreadcrumbs(breadcrumbs.slice(0, index + 1));
    }
  };

  // Upload: chunked to Telegram through the server API.
  const [pendingUpload, setPendingUpload] = useState<File[] | null>(null);
  const [downloadPassNode, setDownloadPassNode] = useState<VFSNode | null>(null);
  const [downloadPassphrase, setDownloadPassphrase] = useState('');
  const [downloadPassError, setDownloadPassError] = useState('');

  // Every upload goes through one compact dialog: file summary
  // and the 1.8 GB limit. Nothing else to decide.
  const handleUploadFiles = async (files: File[]) => {
    if (!files.length) return;
    setPendingUpload(files);
  };

  const doUploadFiles = async (files: File[]) => {

    // Folder-path cache seeded from the loaded registry: uploading
    // a folder tree used to re-query every folder for every path
    // segment of every file.
    const folderCache = new Map<string, string>();
    for (const n of allFlattenedNodes) {
      if (n.type === 'folder') folderCache.set(`${n.parentId}|${n.name}`, n.id);
    }
    const ensurePathExists = async (pathStr: string, rootFolderId: string): Promise<string> => {
      if (!pathStr || pathStr === '') return rootFolderId;
      const parts = pathStr.split('/');
      parts.pop();
      if (parts.length === 0) return rootFolderId;
      let currentId = rootFolderId;
      for (const part of parts) {
        const cacheKey = `${currentId}|${part}`;
        let folderId = folderCache.get(cacheKey);
        if (!folderId) {
          const created = await vfsService.createFolder(part, currentId);
          folderId = created.id;
          folderCache.set(cacheKey, folderId);
        }
        currentId = folderId;
      }
      return currentId;
    };

    const pendingTransfers = files.map(file => ({ file, txId: crypto.randomUUID() }));
    
    setActiveTransfers(prev => [
      ...prev,
      ...pendingTransfers.map(p => ({ id: p.txId, name: p.file.name, status: t('pending'), progress: 0 }))
    ]);
    setActiveUploadsTracker(prev => {
      const newTracker = { ...prev };
      pendingTransfers.forEach(p => {
        newTracker[p.txId] = { id: p.txId, fileName: p.file.name, progress: 0, status: 'uploading' };
      });
      return newTracker;
    });

    let queueIndex = 0;
    let successCount = 0;
    let failureCount = 0;
    const processNext = async (): Promise<void> => {
      if (queueIndex >= pendingTransfers.length) return;
      const currentIndex = queueIndex++;
      const { file, txId } = pendingTransfers[currentIndex];

      try {
        // ── PRIMARY: Telegram storage ─────────────────────────────
        setActiveTransfers(prev => prev.map(transfer =>
          transfer.id === txId ? { ...transfer, status: t('uploading') } : transfer
        ));

        const newNodeId = crypto.randomUUID();
        const tgRef = await uploadService.uploadToTelegram(
          file,
          (progress, speedText) => {
            const pct = Math.min(100, Math.max(0, progress * 100));
            const displayStatus = speedText ? `${pct.toFixed(0)}% • ${speedText}` : `${pct.toFixed(0)}%`;
            setActiveTransfers(prev => prev.map(transfer =>
              transfer.id === txId ? { ...transfer, status: displayStatus, progress: pct } : transfer
            ));
            setActiveUploadsTracker(prev => ({
              ...prev,
              [txId]: { ...prev[txId], progress: pct }
            }));
          },
          newNodeId,
        );

        const targetParentId = await ensurePathExists(file.webkitRelativePath, currentFolderId);

        const newFileNode = await vfsService.addFile({
          id: (tgRef as TelegramRef).nodeId || newNodeId,
          name: file.name,
          type: 'file',
          path: '',
          parentId: targetParentId,
          size: file.size,
          mimeType: file.type || 'application/octet-stream',
          createdAt: new Date().toISOString(),
          modifiedAt: new Date().toISOString(),
          rawRef: tgRef as TelegramRef,
          telegramChannelId: (tgRef as TelegramRef).channelId
        });

        if (newFileNode) {
          if (targetParentId === currentFolderId) {
            setVfsNodes(prev => [...prev.filter(n => n.id !== newFileNode.id), newFileNode]);
          }
          setAllFlattenedNodes(prev => [...prev.filter(n => n.id !== newFileNode.id), newFileNode]);
        }


        successCount += 1;
        setActiveTransfers(prev => prev.map(transfer =>
          transfer.id === txId ? { ...transfer, status: t('complete'), progress: 100 } : transfer
        ));
        setActiveUploadsTracker(prev => ({
          ...prev,
          [txId]: { ...prev[txId], status: 'success', progress: 100 }
        }));
        setTimeout(() => {
          setActiveUploadsTracker(prev => {
            const allSuccess = Object.values(prev).every(u => u.status === 'success');
            return allSuccess ? {} : prev;
          });
        }, 4000);
        setTimeout(() => setActiveTransfers(prev => prev.filter(t => t.id !== txId)), 3000);

      } catch (err: any) {
        failureCount += 1;
        console.error('[Upload] Telegram process failed:', err);
        const fe = friendlyError(err, t('uploadFailedGeneric'));
        const clearMessage = 'key' in fe ? t(fe.key) : fe.text;
        setActiveTransfers(prev => prev.map(transfer =>
          transfer.id === txId ? { ...transfer, status: `${t('uploadFailed')}: ${clearMessage}` } : transfer
        ));
        setActiveUploadsTracker(prev => ({
          ...prev,
          [txId]: { ...prev[txId], status: 'error', errorMessage: clearMessage }
        }));
        setToastMessage({
          title: t('uploadFailed'),
          message: `${file.name}: ${clearMessage}`,
          type: 'error',
          actionLabel: t('retry'),
          // Resume reuses stored chunks, so retry continues
          // where the failed upload stopped.
          onAction: () => doUploadFiles([file]),
        });
        setTimeout(() => setToastMessage(null), 10000);
      }
      
      await processNext();
    };

    const CONCURRENCY_LIMIT = 3;
    const uploadWorkers: Promise<void>[] = [];
    for (let i = 0; i < CONCURRENCY_LIMIT; i++) {
      uploadWorkers.push(processNext());
    }
    await Promise.all(uploadWorkers);
    if (successCount > 0 && failureCount === 0) {
      setToastMessage({
        title: t('uploadComplete'),
        message: successCount === 1 ? files[0].name : t('filesCount', { count: successCount }),
        type: 'success',
      });
      setTimeout(() => setToastMessage(null), 5000);
    }
    // One registry refresh for the whole batch (was one full
    // registry fetch per uploaded file).
    await loadDirectory(currentFolderId, true);
  };

  const resolveMimeType = (filename: string, existingMime?: string): string => {
    const ext = filename.split('.').pop()?.toLowerCase() || '';
    if (['jpg', 'jpeg'].includes(ext)) return 'image/jpeg';
    if (ext === 'png') return 'image/png';
    if (ext === 'webp') return 'image/webp';
    if (ext === 'gif') return 'image/gif';
    if (ext === 'svg') return 'image/svg+xml';
    if (ext === 'mp4') return 'video/mp4';
    if (ext === 'webm') return 'video/webm';
    if (ext === 'mov') return 'video/quicktime';
    if (ext === 'pdf') return 'application/pdf';
    return existingMime && existingMime !== 'application/octet-stream' ? existingMime : 'application/octet-stream';
  };

  // Download streams to disk when the browser supports it
  // (File System Access or StreamSaver), Blob otherwise.
  const handleDownloadFile = async (fileNode: VFSNode) => {
    if (encryptionOf(fileNode)) {
      setDownloadPassNode(fileNode);
      setDownloadPassphrase(''); setDownloadPassError('');
      return;
    }
    return doDownloadFile(fileNode);
  };

  const doDownloadFile = async (fileNode: VFSNode, passphrase?: string) => {
    const txId = crypto.randomUUID();
    setActiveTransfers(prev => [...prev, { id: txId, name: fileNode.name, status: t('downloading'), progress: 0 }]);
    setDownloadProgress({ status: 'decrypting', progress: 0, fileName: fileNode.name });
    try {
      const onDlProgress = (progress: number, speedText?: string) => {
        const pct = Math.min(100, Math.max(0, progress * 100));
        setActiveTransfers(prev => prev.map(transfer => transfer.id === txId ? { ...transfer, status: speedText || t('downloading'), progress: pct } : transfer));
        setDownloadProgress(prev => ({ ...prev, progress: pct }));
      };
      const result = passphrase
        ? await downloadService.downloadEncryptedToDevice(fileNode, passphrase, onDlProgress)
        : await downloadService.downloadNodeToDevice(
            fileNode.id, fileNode.size || 0, fileNode.name, onDlProgress,
            resolveMimeType(fileNode.name, fileNode.mimeType),
          );
      if (result === 'cancelled') {
        setDownloadProgress({ status: 'idle', progress: 0, fileName: '' });
        setActiveTransfers(prev => prev.filter(t => t.id !== txId));
        return;
      }
      setActiveTransfers(prev => prev.map(transfer => transfer.id === txId ? { ...transfer, status: t('complete'), progress: 100 } : transfer));
      setDownloadProgress(prev => ({ ...prev, status: 'success', progress: 100 }));
      setTimeout(() => setDownloadProgress(prev => prev.status === 'success' ? { status: 'idle', progress: 0, fileName: '' } : prev), 3000);
      setTimeout(() => setActiveTransfers(prev => prev.filter(t => t.id !== txId)), 3000);
    } catch (err: any) {
      const fe = friendlyError(err, t('downloadFailed'));
      const message = err.message === 'WRONG_PASSPHRASE'
        ? t('passphraseWrong')
        : ('key' in fe ? t(fe.key) : fe.text);
      setActiveTransfers(prev => prev.map(transfer => transfer.id === txId ? { ...transfer, status: `${t('downloadFailed')}: ${message}` } : transfer));
      setDownloadProgress(prev => ({ ...prev, status: 'error', errorMessage: message }));
      if (err.message === 'WRONG_PASSPHRASE') throw err;
    }
  };

  if (sessionLoading) {
    return (
      <div className="min-h-screen bg-base flex items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <div className="w-8 h-8 border-4 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
          <p className="text-slate-400 text-sm tracking-tight">{t('checkingSession')}</p>
        </div>
      </div>
    );
  }

  if (shareToken) {
    return (<Suspense fallback={null}><AnonymousShareView shareToken={shareToken} /></Suspense>);
  }

  if (isUserAuthenticated && (accountStatus === 'pending' || accountStatus === 'disabled')) {
    return (
      <Suspense fallback={null}>
        <ActivationScreen
          email={activeUser?.email}
          disabled={accountStatus === 'disabled'}
          onActivated={() => window.location.assign('/files')}
        />
      </Suspense>
    );
  }

  if (!isUserAuthenticated) {
    return <BetterAuthForm />;
  }

  if (!welcomeDone) {
    return (
      <Suspense fallback={null}>
        <WelcomeScreen onDone={() => setWelcomeDone(true)} />
      </Suspense>
    );
  }
  
  return (
    <div className="flex flex-col min-h-dvh bg-base font-sans">
      <Suspense fallback={null}><InstallPrompt /></Suspense>

      {/* Mobile Header Topbar */}
      <div className="md:hidden flex items-center h-14 bg-base border-b border-border-subtle/40 px-4 shrink-0">
        <button 
          onClick={() => setIsMobileMenuOpen(true)}
          className="p-2 min-w-[44px] min-h-[44px] flex items-center justify-center text-slate-400 hover:text-zinc-100 focus:outline-none" aria-label={t('openMenu')}
        >
          <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>
        <div className="ml-3 font-bold text-zinc-100 tracking-tight flex items-center gap-2 text-lg whitespace-nowrap truncate flex-shrink-0">
          <img src={logoAsset} alt="Logo" className="w-6 h-6 object-contain flex-shrink-0" />
          Luke Cloud
        </div>
      </div>

      {/* Hidden File Inputs Hoisted for Dashboard Quick Actions */}
      <input 
        type="file" 
        multiple 
        className="hidden" 
        ref={fileInputRef} 
        onChange={(e) => { if (e.target.files) handleUploadFiles(Array.from(e.target.files)); e.target.value = ''; }}
      />
      <input
        type="file"
        multiple
        {...({ webkitdirectory: "", directory: "" } as any)}
        className="hidden"
        ref={folderInputRef}
        onChange={(e) => { if (e.target.files) handleUploadFiles(Array.from(e.target.files)); e.target.value = ''; }}
      />

      <div className="flex flex-1 overflow-hidden relative">
        <Sidebar
          activeUser={activeUser}
          isMobileMenuOpen={isMobileMenuOpen}
          setIsMobileMenuOpen={setIsMobileMenuOpen}
          isSidebarCollapsed={isSidebarCollapsed}
          setIsSidebarCollapsed={setIsSidebarCollapsed}
          currentView={currentView}
          setCurrentView={setCurrentView}
          onNavigateView={handleNavigateView}
          setToastMessage={setToastMessage}
          setIsUserAuthenticated={setIsUserAuthenticated}
          allFlattenedNodes={allFlattenedNodes}
          isAdmin={isAdmin}
        />
        <main className={`flex-1 overflow-y-auto transition-all duration-200 ease-in-out ${isSidebarCollapsed ? 'md:ml-[68px]' : 'md:ml-64'} ml-0 bg-base flex flex-col pb-20 md:pb-6`}>
          <div className="w-full flex-1 min-w-0 pl-6 lg:pl-8 pr-6 lg:pr-8 py-4 md:py-6 space-y-6">
          {currentView === 'dashboard' && (
            <div className="flex flex-col gap-6 w-full ">
              <div className="w-full">
                <Suspense fallback={<ViewSkeleton />}>
                <DashboardView
                  activeTransfers={activeTransfers}
                  vfsNodes={allFlattenedNodes}
                  onUploadClick={() => fileInputRef.current?.click()}
                  onUploadFolderClick={() => folderInputRef.current?.click()}
                  onNewFolderClick={() => setNewFolderModalOpen(true)}
                  onSharedLinksClick={() => handleNavigateView('vfs')}
                  onNavigateToFile={handleNavigateToFile}
                />
                </Suspense>
              </div>
            </div>
          )}

          {currentView === 'vfs' && (
            <div className="flex flex-col gap-6">
              <h2 className="text-2xl font-semibold text-zinc-100 tracking-tight">
                {t('myDrive')}
              </h2>

              {/* The sorting logic block */}
              {(() => {
                const filteredNodes = filterNodes(vfsNodes, typeFilter);
                const sortedNodes = [...filteredNodes].sort((a, b) => {
                  let comparison = 0;
                  if (sortKey === 'Alphabetical') {
                    comparison = a.name.localeCompare(b.name);
                  } else if (sortKey === 'Last Modified') {
                    comparison = new Date(a.modifiedAt || '').getTime() - new Date(b.modifiedAt || '').getTime();
                  } else if (sortKey === 'File Size') {
                    comparison = (a.size || 0) - (b.size || 0);
                  }
                  return sortDirection === 'asc' ? comparison : -comparison;
                });

                return (
                    <div className="flex flex-col gap-6 w-full ">
                      <div className="flex flex-col lg:flex-row gap-2 lg:gap-3 w-full items-stretch lg:items-center flex-wrap">
                        {/* + New Button Dropdown */}
                        <div className="relative shrink-0" ref={newMenuRef}>
                          <button
                            onClick={() => setIsNewMenuOpen(prev => !prev)}
                            className="bg-indigo-600 hover:bg-indigo-500 active:scale-[.99] text-white pl-4 pr-5 py-2.5 min-h-[44px] rounded-full font-medium transition-all flex items-center gap-2 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                          >
                            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                            </svg>
                            {t('new')}
                          </button>
                          
                          {isNewMenuOpen && (
                            <div className="absolute top-full left-0 mt-2 w-56 bg-surface-2 rounded-xl shadow-2xl border border-border-subtle/60 overflow-hidden z-50 py-2 animate-[scaleIn_0.1s_ease-out]">
                              <button 
                                onClick={() => {
                                  setNewFolderName('');
                                  setNewFolderModalOpen(true);
                                  setIsNewMenuOpen(false);
                                }}
                                className="w-full px-4 py-2.5 text-left flex items-center gap-3 hover:bg-surface-3/40 transition-colors text-zinc-200 font-medium"
                              >
                                <svg className="w-5 h-5 text-indigo-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 13h6m-3-3v6m-9 1V7a2 2 0 012-2h6l2 2h6a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" />
                                </svg>
                                {t('newFolder')}
                              </button>
                              <div className="h-px bg-surface-3/40 my-1 w-full" />
                              <button 
                                onClick={() => {
                                  fileInputRef.current?.click();
                                  setIsNewMenuOpen(false);
                                }}
                                className="w-full px-4 py-2.5 text-left flex items-center gap-3 hover:bg-surface-3/40 transition-colors text-zinc-200 font-medium"
                              >
                                <svg className="w-5 h-5 text-indigo-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
                                </svg>
                                {t('uploadFiles')}
                              </button>
                              <button 
                                onClick={() => {
                                  folderInputRef.current?.click();
                                  setIsNewMenuOpen(false);
                                }}
                                className="w-full px-4 py-2.5 text-left flex items-center gap-3 hover:bg-surface-3/40 transition-colors text-zinc-200 font-medium"
                              >
                                <svg className="w-5 h-5 text-indigo-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
                                </svg>
                                {t('uploadFolder')}
                              </button>
                            </div>
                          )}
                        </div>

                        {/* Search Bar - Streamlined into Toolbar */}
                        <div className="flex-1 relative group min-w-[180px] w-full lg:w-auto">
                          <div className="absolute inset-y-0 left-0 flex items-center pl-4 pointer-events-none">
                            <svg className="w-5 h-5 text-slate-400 group-focus-within:text-blue-500 transition-colors" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                            </svg>
                          </div>
                          <input
                            type="text" aria-label={t('searchFiles')}
                            placeholder={t('searchFiles')} maxLength={200} 
                            value={searchQuery}
                            onChange={(e) => {
                              setSearchQuery(e.target.value);
                              setActiveSuggestionIndex(-1);
                            }}
                            onKeyDown={(e) => {
                              if (!isSearchFocused || searchResults.length === 0) return;
                              if (e.key === 'ArrowDown') {
                                e.preventDefault();
                                setActiveSuggestionIndex(prev => prev < searchResults.length - 1 ? prev + 1 : prev);
                              } else if (e.key === 'ArrowUp') {
                                e.preventDefault();
                                setActiveSuggestionIndex(prev => prev > 0 ? prev - 1 : 0);
                              } else if (e.key === 'Enter') {
                                e.preventDefault();
                                if (activeSuggestionIndex >= 0 && activeSuggestionIndex < searchResults.length) {
                                  const result = searchResults[activeSuggestionIndex];
                                  flushSync(() => {
                                    setSearchQuery('');
                                    const targetFolder = result.type === 'folder' ? result.id : (result.parentId || 'root');
                                    setCurrentFolderId(targetFolder);
                                    setCurrentView('vfs');
                                    if (result.type !== 'folder') {
                                      setHighlightedNodeId(result.id);
                                    }
                                    setIsSearchFocused(false);
                                    setActiveSuggestionIndex(-1);
                                  });
                                  if (result.type !== 'folder') {
                                    setTimeout(() => setHighlightedNodeId(null), 3000);
                                  }
                                }
                              }
                            }}
                            onFocus={() => setIsSearchFocused(true)}
                            onBlur={() => setTimeout(() => setIsSearchFocused(false), 200)}
                            className="w-full min-h-[44px] bg-base/60 hover:bg-surface-3/40 focus:bg-surface-2 text-zinc-100 placeholder-zinc-400 text-sm rounded-full focus:outline-none focus:ring-1 focus:ring-indigo-500 focus:border focus:border-indigo-500 border border-border-subtle/60 pl-11 pr-4 py-2.5 transition-all"
                          />
                          
                          {/* Search Results Dropdown */}
                          {isSearchFocused && searchQuery.trim() !== '' && (
                            <div className="absolute top-full left-0 right-0 mt-2 bg-surface-2 rounded-xl shadow-xl border border-border-subtle/40 overflow-hidden z-50 max-h-96 overflow-y-auto">
                              {searchResults.length === 0 ? (
                                <div className="p-4 text-center text-sm text-zinc-400 break-all">{t('search')}: "{searchQuery}"</div>
                              ) : (
                                <div className="py-2">
                                  {searchResults.map((result, index) => (
                                    <div 
                                      key={result.id} 
                                      className={`px-4 py-3 cursor-pointer flex items-center gap-3 transition-colors ${activeSuggestionIndex === index ? 'bg-indigo-500/10' : 'hover:bg-surface-3/40'}`}
                                      onClick={() => {
                                        flushSync(() => {
                                          setSearchQuery('');
                                          const targetFolder = result.type === 'folder' ? result.id : (result.parentId || 'root');
                                          setCurrentFolderId(targetFolder);
                                          setCurrentView('vfs');
                                          if (result.type !== 'folder') {
                                            setHighlightedNodeId(result.id);
                                          }
                                          setIsSearchFocused(false);
                                          setActiveSuggestionIndex(-1);
                                        });
                                        if (result.type !== 'folder') {
                                          setTimeout(() => setHighlightedNodeId(null), 3000);
                                        }
                                      }}
                                    >
                                      <div className="w-8 h-8 rounded bg-surface-3/40 flex items-center justify-center shrink-0">
                                        {result.type === 'folder' ? (
                                          <svg className="w-4 h-4 text-zinc-400" fill="currentColor" viewBox="0 0 20 20"><path d="M2 6a2 2 0 012-2h5l2 2h5a2 2 0 012 2v6a2 2 0 01-2 2H4a2 2 0 01-2-2V6z" /></svg>
                                        ) : (
                                          <svg className="w-4 h-4 text-zinc-400" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" /></svg>
                                        )}
                                      </div>
                                      <div className="flex flex-col min-w-0">
                                        <span className="text-sm font-medium text-zinc-200 truncate">{result.name}</span>
                                        <span className="text-[11px] text-zinc-400 truncate">
                                          {t('myDrive')} {result.path.replace(`/${result.name}`, '').replace(/\//g, ' > ')}
                                        </span>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>

                        {/* Filter & View Actions */}
                        <div className="flex items-center gap-2 flex-wrap">
                          <label className="sr-only" htmlFor="sort-select">{t('sort')}</label>
                          <select
                            id="sort-select"
                            value={sortKey}
                            onChange={(e) => setSortKey(e.target.value as any)}
                            className="min-w-[132px] min-h-[44px] bg-surface-2 border border-border-subtle/60 text-zinc-200 text-sm rounded-lg px-3 py-2.5 cursor-pointer focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                          >
                            <option value="Alphabetical">{t('alphabetical')}</option>
                            <option value="Last Modified">{t('lastModified')}</option>
                            <option value="File Size">{t('fileSize')}</option>
                          </select>
                          <button 
                            aria-label={sortDirection === 'asc' ? t('ascending') : t('descending')}
                            onClick={() => setSortDirection(d => d === 'asc' ? 'desc' : 'asc')}
                            className="min-w-[44px] min-h-[44px] flex items-center justify-center bg-base/60 border border-border-subtle/40 text-zinc-300 rounded-lg shadow-sm hover:bg-surface-3/40 transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500"
                          >
                            {sortDirection === 'asc' ? (
                              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" /></svg>
                            ) : (
                              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
                            )}
                          </button>
                          <div className="flex bg-base/60 border border-border-subtle/40 rounded-lg p-1 ml-2">
                            <button
                              aria-label={t('gridView')}
                              onClick={() => setIsGridView(true)}
                              aria-pressed={isGridView}
                              className={`min-w-[40px] min-h-[40px] flex items-center justify-center rounded transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 ${isGridView ? 'bg-surface-3/60 text-zinc-200 shadow-sm' : 'text-zinc-400 hover:text-zinc-300'}`}
                            >
                              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM14 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zM14 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z" /></svg>
                            </button>
                            <button
                              aria-label={t('listView')}
                              onClick={() => setIsGridView(false)}
                              aria-pressed={!isGridView}
                              className={`min-w-[40px] min-h-[40px] flex items-center justify-center rounded transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 ${!isGridView ? 'bg-surface-3/60 text-zinc-200 shadow-sm' : 'text-zinc-400 hover:text-zinc-300'}`}
                            >
                              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" /></svg>
                            </button>
                          </div>
                          
                          <button 
                            onClick={() => loadDirectory(currentFolderId, true)}
                            className="min-w-[44px] min-h-[44px] flex items-center justify-center ml-2 bg-base/60 border border-border-subtle/40 text-zinc-400 rounded-lg shadow-sm hover:bg-surface-3/40 hover:text-zinc-300 transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            title={t('refresh')} aria-label={t('refresh')}
                          >
                            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                            </svg>
                          </button>
                        </div>
                      </div>
                      
                      {/* Type filter: composes with search + sort. */}
                      <div className="flex flex-wrap gap-2" role="group" aria-label={t('filterByType')}>
                        {FILE_TYPE_FILTERS.map((f) => {
                          const label = t(({
                            all: 'filterAll', image: 'filterImage', video: 'filterVideo',
                            audio: 'filterAudio', document: 'filterDocument',
                            archive: 'filterArchive', other: 'filterOther',
                          } as const)[f]);
                          const count = f === 'all'
                            ? vfsNodes.length
                            : vfsNodes.filter(n => n.type === 'file' && fileTypeOf(n.name, n.mimeType) === f).length;
                          const active = typeFilter === f;
                          return (
                            <button
                              key={f} type="button" aria-pressed={active}
                              onClick={() => setTypeFilter(f)}
                              className={`min-h-[40px] px-3.5 py-2 rounded-full text-sm font-medium border transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 ${active ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-surface-2 border-border-subtle/60 text-zinc-300 hover:text-zinc-100 hover:bg-surface-hover'}`}
                            >
                              {label} <span className={active ? 'text-indigo-100' : 'text-zinc-400'}>({count})</span>
                            </button>
                          );
                        })}
                      </div>

                      <div className="w-full">
                        <Breadcrumbs 
                          path={breadcrumbs} 
                          onNavigate={handleBreadcrumbNavigate} 
                        />
                      </div>

                      <div className="bg-surface-2/30 border border-border-subtle/40 shadow-sm rounded-xl p-3 sm:p-6 min-h-[320px] sm:min-h-[500px]">
                      {!loadingFolder && typeFilter !== 'all' && sortedNodes.length === 0 && vfsNodes.length > 0 ? (
                        <div className="flex flex-col items-center justify-center gap-2 py-16 text-center px-4">
                          <p className="text-base font-semibold text-zinc-200">{t('noFilesOfType')}</p>
                          <p className="text-sm text-zinc-400">{t('noFilesOfTypeHint')}</p>
                          <button type="button" onClick={() => setTypeFilter('all')}
                            className="mt-2 min-h-[44px] px-4 py-2.5 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium focus:outline-none focus:ring-2 focus:ring-indigo-500">
                            {t('clearFilter')}
                          </button>
                        </div>
                      ) : (
                      <Suspense fallback={<ViewSkeleton />}>
                      <FileExplorer 
                        nodes={sortedNodes}
                        loading={loadingFolder}
                        isGridView={isGridView}
                        highlightedNodeId={highlightedNodeId}
                        onNavigateFolder={handleNavigateFolder}
                        onDownloadFile={handleDownloadFile}
                        onDeleteNode={(node) => setDeleteModalNode(node)}
                  onMoveNode={async (node, targetFolderId) => {
                    try {
                      await vfsService.moveNode(node.id, targetFolderId || 'root');
                      loadDirectory(currentFolderId, true);
                    } catch (e: any) {
                      setToastMessage({ title: t('actionFailed', { error: '' }).replace(': ', ''), message: isNetworkError(e) ? t('networkError') : '', type: 'error' });
                      setTimeout(() => setToastMessage(null), 4000);
                    }
                  }}
                  onCopyNode={async (node, targetFolderId) => {
                    try {
                      await vfsService.copyNode(node.id, targetFolderId || 'root');
                      loadDirectory(currentFolderId, true);
                    } catch (e: any) {
                      setToastMessage({ title: t('actionFailed', { error: '' }).replace(': ', ''), message: isNetworkError(e) ? t('networkError') : '', type: 'error' });
                      setTimeout(() => setToastMessage(null), 4000);
                    }
                  }}
                  onRenameNode={async (node, newName) => {
                    try {
                      setVfsNodes(prev => prev.map(n => n.id === node.id ? { ...n, name: newName } : n));
                      await vfsService.renameNode(node.id, newName);
                      await loadDirectory(currentFolderId, true);
                    } catch (e: any) {
                      setToastMessage({ title: t('actionFailed', { error: '' }).replace(': ', ''), message: isNetworkError(e) ? t('networkError') : '', type: 'error' });
                      setTimeout(() => setToastMessage(null), 4000);
                      loadDirectory(currentFolderId, true);
                    }
                  }}
                  onMoveToFolder={async (nodeId, targetFolderId) => {
                     try {
                       await vfsService.moveNode(nodeId, targetFolderId);
                       loadDirectory(currentFolderId, true);
                     } catch(e: any) {
                       setToastMessage({ title: t('actionFailed', { error: '' }).replace(': ', ''), message: isNetworkError(e) ? t('networkError') : '', type: 'error' });
                       setTimeout(() => setToastMessage(null), 4000);
                     }
                  }}
                      />
                      </Suspense>
                      )}
              </div>
            </div>
          );
        })()}
            </div>
          )}

          {currentView === 'nodes' && (
            <div className="flex flex-col gap-6">
              <div className="w-full">
                <Suspense fallback={<ViewSkeleton />}>
                  <StorageNodes
                    vfsNodes={allFlattenedNodes}
                    onNavigateToFile={handleNavigateToFile}
                    activeTransfers={activeTransfers}
                  />
                </Suspense>
              </div>
            </div>
          )}
          {currentView === 'trash' && (
            <Suspense fallback={<ViewSkeleton />}>
              <TrashView userId={activeUser?.id} onChanged={() => loadDirectory(currentFolderId, true)} />
            </Suspense>
          )}
          {currentView === 'admin' && isAdmin && (
            <Suspense fallback={<ViewSkeleton />}>
              <AdminView />
            </Suspense>
          )}
          {currentView === 'profile' && (
            <Suspense fallback={<ViewSkeleton />}>
              <ProfileView
                activeUser={activeUser}
                vfsNodes={allFlattenedNodes}
                isAdmin={isAdmin}
                onNameChange={(name) => setActiveUser((u: any) => (u ? { ...u, name } : u))}
                onAccountDeleted={async () => {
                  registryCacheRef.current = null;
                  setAllFlattenedNodes([]);
                  setVfsNodes([]);
                  setIsAdmin(false);
                  try { await authClient.signOut(); } catch { /* account already gone */ }
                  setIsUserAuthenticated(false);
                  setCurrentView('vfs');
                }}
              />
            </Suspense>
          )}
        </div>
      </main>


      {pendingUpload && (
        <div className="fixed inset-0 z-[70] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-surface-2 rounded-2xl w-full max-w-md border border-border-subtle/60 p-6 max-h-[90dvh] overflow-y-auto">
            <h3 className="text-lg font-semibold text-zinc-100 mb-1">{t('uploadFiles')}</h3>
            <p className="text-sm text-zinc-400 mb-3">
              {t('filesCount', { count: pendingUpload.length })} · {formatSize(pendingUpload.reduce((a, f) => a + f.size, 0))}
              <span className="block text-xs mt-0.5">{t('maxFileSize')}</span>
            </p>
            <ul className="mb-4 max-h-40 overflow-y-auto rounded-xl border border-border-subtle/40 divide-y divide-border-subtle/30">
              {pendingUpload.slice(0, 20).map((f, i) => (
                <li key={i} className="flex items-center gap-2 px-3 py-2 text-sm">
                  <span className="flex-1 min-w-0 truncate text-zinc-200" title={f.name}>{f.name}</span>
                  <span className="shrink-0 text-xs text-zinc-400">{formatSize(f.size)}</span>
                </li>
              ))}
              {pendingUpload.length > 20 && (
                <li className="px-3 py-2 text-xs text-zinc-400">+{pendingUpload.length - 20}</li>
              )}
            </ul>
            <div className="flex gap-3">
              <button type="button" onClick={() => setPendingUpload(null)}
                className="flex-1 rounded-lg px-4 py-2.5 text-zinc-300 hover:bg-overlay/5 min-h-[44px] border border-border-subtle/60">{t('cancel')}</button>
              <button type="button"
                onClick={() => {
                  const files = pendingUpload;
                  setPendingUpload(null);
                  doUploadFiles(files);
                }}
                className="flex-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white px-4 py-2.5 font-medium min-h-[44px]">
                {t('upload')}
              </button>
            </div>
          </div>
        </div>
      )}

      {downloadPassNode && (
        <div className="fixed inset-0 z-[90] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-surface-2 rounded-2xl w-full max-w-md border border-border-subtle/60 p-6">
            <h3 className="text-lg font-semibold text-zinc-100 mb-2 flex items-center gap-2">
              <Lock className="w-5 h-5 text-indigo-400" /> {t('encrypted')}
            </h3>
            <p className="text-sm text-zinc-400 mb-4 break-all">{downloadPassNode.name}</p>
            <label className="block">
              <span className="text-sm text-zinc-300">{t('passphrase')}</span>
              <input type="password" value={downloadPassphrase} autoComplete="current-password"
                onChange={(e) => setDownloadPassphrase(e.target.value)}
                onKeyDown={async (e) => {
                  if (e.key !== 'Enter' || !downloadPassphrase) return;
                  try { await doDownloadFile(downloadPassNode, downloadPassphrase); setDownloadPassNode(null); }
                  catch { setDownloadPassError(t('passphraseWrong')); }
                }}
                className="mt-1 w-full rounded-lg border border-border-subtle/60 bg-base px-3 py-2.5 text-zinc-100 min-h-[44px] focus:ring-2 focus:ring-indigo-500 focus:outline-none" />
            </label>
            {downloadPassError && <p className="text-sm text-rose-400 mt-3" role="alert">{downloadPassError}</p>}
            <div className="flex gap-3 mt-5">
              <button type="button" onClick={() => setDownloadPassNode(null)}
                className="flex-1 rounded-lg px-4 py-2.5 text-zinc-300 hover:bg-overlay/5 min-h-[44px]">{t('cancel')}</button>
              <button type="button" disabled={!downloadPassphrase}
                onClick={async () => {
                  try { await doDownloadFile(downloadPassNode, downloadPassphrase); setDownloadPassNode(null); }
                  catch { setDownloadPassError(t('passphraseWrong')); }
                }}
                className="flex-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white px-4 py-2.5 font-medium min-h-[44px]">
                {t('download')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile bottom navigation */}
      <nav aria-label={t('mobileNavigation')} className="md:hidden fixed bottom-0 left-0 right-0 bg-slate-900/95 border-t border-slate-800 flex justify-around items-stretch px-1 z-50 backdrop-blur-lg pb-[env(safe-area-inset-bottom)]">
        {([
          ['dashboard', LayoutDashboard, t('dashboardShort')],
          ['vfs', Folder, t('files')],
          ['nodes', HardDrive, t('storage')],
          ['trash', Trash2, t('trash')],
          ['profile', User, t('profile')],
          ...(isAdmin ? [['admin', ShieldCheck, 'Admin']] as const : []),
        ] as ReadonlyArray<readonly [View, typeof LayoutDashboard, string]>).map(([view, Icon, label]) => (
          <button
            key={view}
            type="button"
            onClick={() => handleNavigateView(view)}
            className={`flex flex-1 min-w-0 flex-col items-center gap-1 px-1 py-2.5 min-h-[52px] rounded-xl transition-all focus:ring-2 focus:ring-indigo-500 focus:outline-none ${currentView === view ? 'text-indigo-400 bg-indigo-500/10 font-semibold' : 'text-slate-400'}`}
          >
            <Icon className="w-5 h-5" />
            <span className="text-[11px] leading-tight truncate max-w-full">{label}</span>
          </button>
        ))}
      </nav>

      {currentView === 'vfs' && (
        <button
          type="button"
          onClick={() => setIsFabMenuOpen(true)}
          className="md:hidden fixed bottom-24 right-4 w-12 h-12 rounded-full bg-indigo-600 text-white shadow-lg flex items-center justify-center z-40"
          aria-label={t('new')}
          aria-haspopup="menu"
        >
          <Plus className="w-5 h-5" />
        </button>
      )}

      {isFabMenuOpen && (
        <div className="fixed inset-0 z-[70] bg-black/60 md:hidden" role="dialog" aria-modal="true"
          onClick={() => setIsFabMenuOpen(false)}>
          <div
            className="absolute bottom-0 left-0 right-0 bg-surface-2 rounded-t-3xl border-t border-border-subtle/60 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-overlay/20" />
            <button type="button"
              onClick={() => { setIsFabMenuOpen(false); fileInputRef.current?.click(); }}
              className="w-full flex items-center gap-3 px-3 py-3.5 min-h-[52px] rounded-xl text-left text-zinc-100 font-medium hover:bg-surface-hover">
              <svg className="w-5 h-5 text-indigo-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
              </svg>
              {t('uploadFiles')}
            </button>
            <button type="button"
              onClick={() => { setIsFabMenuOpen(false); folderInputRef.current?.click(); }}
              className="w-full flex items-center gap-3 px-3 py-3.5 min-h-[52px] rounded-xl text-left text-zinc-100 font-medium hover:bg-surface-hover">
              <svg className="w-5 h-5 text-indigo-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
              </svg>
              {t('uploadFolder')}
            </button>
            <button type="button"
              onClick={() => { setIsFabMenuOpen(false); setNewFolderName(''); setNewFolderModalOpen(true); }}
              className="w-full flex items-center gap-3 px-3 py-3.5 min-h-[52px] rounded-xl text-left text-zinc-100 font-medium hover:bg-surface-hover">
              <svg className="w-5 h-5 text-indigo-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 13h6m-3-3v6m-9 1V7a2 2 0 012-2h6l2 2h6a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" />
              </svg>
              {t('newFolder')}
            </button>
          </div>
        </div>
      )}

      {/* MODALS */}
      
      {/* New Folder Modal */}
      {newFolderModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-md p-4 animate-[fadeIn_0.15s_ease-out]">
          <div className="bg-slate-900/90 rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden border border-slate-800 text-slate-100 backdrop-blur-xl">
            <div className="p-6">
              <h3 className="text-lg font-bold text-slate-100 mb-4">{t('createFolder')}</h3>
              <label htmlFor="new-folder-input" className="sr-only">{t('folderName')}</label>
              <input 
                id="new-folder-input"
                type="text" 
                value={newFolderName} maxLength={NODE_NAME_MAX}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder={t('folderName')}
                aria-label={t('folderName')}
                className="w-full px-3.5 py-2.5 bg-slate-800/80 border border-slate-700 rounded-lg text-slate-100 placeholder-slate-400 focus:ring-2 focus:ring-indigo-500 focus:outline-none transition-all"
                autoFocus
                onKeyDown={async (e) => {
                  if (e.key === 'Enter' && cleanNodeName(newFolderName)) {
                    try {
                      const created = await vfsService.createFolder(cleanNodeName(newFolderName), currentFolderId);
                      if (created) {
                        setVfsNodes(prev => [...prev.filter(n => n.id !== created.id), created]);
                        setAllFlattenedNodes(prev => [...prev.filter(n => n.id !== created.id), created]);
                      }
                      await loadDirectory(currentFolderId, true);
                      setNewFolderModalOpen(false);
                      setNewFolderName('');
                    } catch (err: any) {
                      console.error('Folder creation failed:', err);
                      setToastMessage({ title: t('createFolder'), message: (() => { const fe = friendlyError(err, t('folderNameInvalid')); return 'key' in fe ? t(fe.key) : fe.text; })(), type: 'error' });
                      setTimeout(() => setToastMessage(null), 4000);
                    }
                  }
                }}
              />
            </div>
            <div className="px-6 py-4 bg-slate-900/50 border-t border-slate-800 flex gap-3">
              <button 
                type="button"
                onClick={() => setNewFolderModalOpen(false)}
                className="flex-1 px-4 py-2.5 min-h-[44px] text-sm font-medium text-slate-300 hover:bg-slate-800 rounded-lg transition-all focus:ring-2 focus:ring-slate-600 focus:outline-none"
              >
                {t('cancel')}
              </button>
              <button 
                type="button"
                disabled={!cleanNodeName(newFolderName)}
                className="flex-1 px-4 py-2.5 min-h-[44px] text-sm font-medium bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg transition-all shadow-md focus:ring-2 focus:ring-indigo-500 focus:outline-none disabled:opacity-50 disabled:cursor-not-allowed"
                onClick={async () => {
                  if (cleanNodeName(newFolderName)) {
                    try {
                      const created = await vfsService.createFolder(cleanNodeName(newFolderName), currentFolderId);
                      if (created) {
                        setVfsNodes(prev => [...prev.filter(n => n.id !== created.id), created]);
                        setAllFlattenedNodes(prev => [...prev.filter(n => n.id !== created.id), created]);
                      }
                      await loadDirectory(currentFolderId, true);
                      setNewFolderModalOpen(false);
                      setNewFolderName('');
                    } catch (err: any) {
                      console.error('Folder creation failed:', err);
                      setToastMessage({ title: t('createFolder'), message: (() => { const fe = friendlyError(err, t('folderNameInvalid')); return 'key' in fe ? t(fe.key) : fe.text; })(), type: 'error' });
                      setTimeout(() => setToastMessage(null), 4000);
                    }
                  }
                }}
              >
                {t('create')}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteModalNode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="bg-surface-2 rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden border border-border-subtle/60">
            <div className="p-6">
              <div className="w-12 h-12 rounded-full bg-rose-500/15 flex items-center justify-center mb-4">
                <Trash2 className="w-6 h-6 text-rose-500" />
              </div>
              <h3 className="text-lg font-semibold text-zinc-100 mb-2">
                {deleteModalNode.type === 'folder' ? t('deleteFolderTitle') : t('deleteFileTitle')}
              </h3>
              <p className="text-sm text-zinc-400 break-all">
                {t('deleteQuestion', { name: deleteModalNode.name })}
              </p>
            </div>
            <div className="px-6 py-4 bg-base/40 border-t border-border-subtle/40 flex gap-3">
              <Button variant="default" className="flex-1 min-h-[44px]" onClick={() => setDeleteModalNode(null)}>{t('cancel')}</Button>
              <Button
                variant="primary"
                className="flex-1 min-h-[44px] !bg-rose-600 hover:!bg-rose-700 focus:!ring-rose-500"
                onClick={async () => {
                  const node = deleteModalNode;
                  setDeleteModalNode(null);
                  try {
                    const { batch } = await vfsService.deleteNode(node.id);
                    await loadDirectory(currentFolderId, true);
                    setToastMessage({
                      title: t('movedToTrash', { name: node.name }),
                      message: t('trashHint'),
                      type: 'success',
                      actionLabel: t('undo'),
                      onAction: async () => {
                        try {
                          await vfsService.restoreBatch(batch);
                          await loadDirectory(currentFolderId, true);
                        } catch (err: any) {
                          setToastMessage({ title: t('restoreFailed'), message: isNetworkError(err) ? t('networkError') : '', type: 'error' });
                        }
                      },
                    });
                    setTimeout(() => setToastMessage(null), 8000);
                  } catch (err: any) {
                    setToastMessage({ title: t('deleteFailed'), message: isNetworkError(err) ? t('networkError') : '', type: 'error' });
                    setTimeout(() => setToastMessage(null), 5000);
                  }
                }}
              >
                {t('moveToTrash')}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Upload Progress Telemetry */}
      {Object.values(activeUploadsTracker).filter(u => u.status === 'uploading' || u.status === 'queued').length > 0 && (
        isUploadMinimized ? (
          <div className="fixed bottom-24 right-4 md:bottom-4 z-50 bg-slate-900 border border-indigo-500/30 p-2 rounded-full shadow-2xl animate-bounce flex items-center gap-3 pr-4 cursor-pointer hover:bg-slate-800 transition-colors"
               onClick={() => setIsUploadMinimized(false)}>
            <div className="w-8 h-8 rounded-full border-2 border-indigo-500 border-t-transparent animate-spin" />
            <span className="text-sm font-bold text-indigo-400">
              {t('uploadingItems', { count: Object.values(activeUploadsTracker).filter(u => u.status === 'uploading').length })}
            </span>
            <span className="text-xs text-slate-400 uppercase tracking-wider font-semibold">{t('maximize')}</span>
          </div>
        ) : (
          <div className="fixed left-4 right-4 bottom-24 md:left-auto md:right-4 md:bottom-4 md:w-80 z-50 bg-slate-900 border border-slate-800 rounded-xl shadow-2xl  overflow-hidden flex flex-col">
            <div className="bg-slate-800 px-4 py-3 flex justify-between items-center shrink-0">
              <h3 className="text-sm font-semibold text-zinc-100">
                {t('uploadingItems', { count: Object.values(activeUploadsTracker).filter(u => u.status === 'uploading').length })} · {Math.round(
                  Object.values(activeUploadsTracker).reduce((a, u) => a + u.progress, 0) /
                  Math.max(1, Object.values(activeUploadsTracker).length))}%
              </h3>
              <div className="flex items-center gap-1">
                <button 
                  onClick={() => setIsUploadMinimized(true)}
                  className="min-w-[40px] min-h-[40px] flex items-center justify-center text-slate-400 hover:text-zinc-100 rounded-full focus:outline-none focus:ring-2 focus:ring-indigo-500 hover:bg-slate-700 transition-colors"
                  title={t('minimize')} aria-label={t('minimize')}
                >
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 12H4" />
                  </svg>
                </button>
                {!Object.values(activeUploadsTracker).some(u => u.status === 'uploading') && (
                  <button 
                    onClick={() => setActiveUploadsTracker({})}
                    className="min-w-[40px] min-h-[40px] flex items-center justify-center text-slate-400 hover:text-zinc-100 rounded-full focus:outline-none focus:ring-2 focus:ring-indigo-500 hover:bg-slate-700 transition-colors"
                    title={t('close')} aria-label={t('close')}
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                )}
              </div>
            </div>
            
            <div className="p-4 flex flex-col gap-4 max-h-64 overflow-y-auto custom-scrollbar">
              {Object.values(activeUploadsTracker)
                .filter(u => u.status === 'uploading' || u.status === 'queued' || u.status === 'error')
                .map(upload => (
                <div key={upload.id} className="border-b border-slate-800/50 pb-3 last:border-0 last:pb-0">
                  <div className="flex justify-between items-start mb-2">
                    <div className="truncate pr-4 flex-1">
                      <div className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-1">
                        {upload.status === 'uploading' && t('activeUpload')}
                        {upload.status === 'success' && t('uploadComplete')}
                        {upload.status === 'error' && t('uploadFailed')}
                      </div>
                      <div className="text-sm font-semibold text-zinc-100 truncate" title={upload.fileName}>
                        {upload.fileName}
                      </div>
                    </div>
                    {upload.status === 'error' && (
                      <button 
                        onClick={() => setActiveUploadsTracker(prev => {
                          const next = { ...prev };
                          delete next[upload.id];
                          return next;
                        })}
                        className="text-slate-400 hover:text-zinc-100 shrink-0 p-1 bg-slate-800 rounded-full focus:outline-none"
                      >
                        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                      </button>
                    )}
                  </div>
                  
                  {upload.status === 'error' ? (
                    <div className="text-xs text-rose-400 bg-rose-500/10 p-2 rounded border border-rose-500/20 mt-2 break-all max-h-32 overflow-y-auto">
                      {upload.errorMessage}
                    </div>
                  ) : (
                    <div className="flex items-center gap-3 mt-3">
                      <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden shadow-inner">
                        <div 
                          className={`h-full transition-[width] duration-300 ease-linear ${upload.status === 'success' ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.5)]' : 'bg-indigo-500 shadow-[0_0_8px_rgba(99,102,241,0.5)]'}`}
                          style={{ width: `${Math.min(upload.progress, 100)}%` }}
                        />
                      </div>
                      <span className={`text-xs font-bold w-9 text-right ${upload.status === 'success' ? 'text-emerald-400' : 'text-indigo-400'}`}>
                        {Math.round(upload.progress)}%
                      </span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )
      )}

      {/* Floating Download Progress Telemetry (Top-Right) */}
      {downloadProgress.status !== 'idle' && (
        downloadProgress.isMinimized ? (
          <div className="fixed top-4 right-4 z-50 bg-slate-900 border border-indigo-500/30 p-2 rounded-full shadow-2xl animate-bounce flex items-center gap-3 pr-4 cursor-pointer hover:bg-slate-800 transition-colors"
               onClick={() => setDownloadProgress(prev => ({ ...prev, isMinimized: false }))}>
            <div className="w-8 h-8 rounded-full border-2 border-indigo-500 border-t-transparent animate-spin" />
            <span className="text-sm font-bold text-indigo-400">{Math.round(downloadProgress.progress)}%</span>
            <span className="text-xs text-slate-400 uppercase tracking-wider font-semibold">{t('maximize')}</span>
          </div>
        ) : (
          <div className="fixed left-4 right-4 top-4 md:left-auto md:right-4 md:w-80 z-50 bg-slate-900/95 border border-slate-800 p-4 rounded-xl shadow-2xl ">
            <div className="flex justify-between items-start mb-2">
              <div className="truncate pr-2 flex-1">
                <div className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-1">
                  {downloadProgress.status === 'decrypting' && t('downloading')}
                  {downloadProgress.status === 'success' && t('downloadComplete')}
                  {downloadProgress.status === 'error' && t('downloadFailed')}
                </div>
                <div className="text-sm font-semibold text-zinc-100 truncate" title={downloadProgress.fileName}>
                  {downloadProgress.fileName}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {downloadProgress.status !== 'error' && (
                  <button 
                    onClick={() => setDownloadProgress(prev => ({ ...prev, isMinimized: true }))}
                    className="min-w-[40px] min-h-[40px] flex items-center justify-center text-slate-400 hover:text-zinc-100 rounded-full focus:outline-none focus:ring-2 focus:ring-indigo-500 hover:bg-slate-800 transition-colors"
                    title={t('minimize')} aria-label={t('minimize')}
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 12H4" />
                    </svg>
                  </button>
                )}
                <button 
                  onClick={() => setDownloadProgress({ status: 'idle', progress: 0, fileName: '', isMinimized: false })}
                  className="min-w-[40px] min-h-[40px] flex items-center justify-center text-slate-400 hover:text-zinc-100 rounded-full focus:outline-none focus:ring-2 focus:ring-indigo-500 hover:bg-slate-800 transition-colors"
                  title={t('close')} aria-label={t('close')}
                >
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            </div>
            
            {downloadProgress.status === 'error' ? (
              <div className="text-xs text-rose-400 bg-rose-500/10 p-2 rounded border border-rose-500/20 mt-2 break-all max-h-32 overflow-y-auto">
                {downloadProgress.errorMessage}
              </div>
            ) : (
              <div className="flex items-center gap-3 mt-3">
                <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden shadow-inner">
                  <div 
                    className={`h-full transition-[width] duration-300 ease-linear ${downloadProgress.status === 'success' ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.5)]' : 'bg-indigo-500 shadow-[0_0_8px_rgba(99,102,241,0.5)]'}`}
                    style={{ width: `${Math.min(downloadProgress.progress, 100)}%` }}
                  />
                </div>
                <span className={`text-xs font-bold w-9 text-right ${downloadProgress.status === 'success' ? 'text-emerald-400' : 'text-indigo-400'}`}>
                  {Math.round(downloadProgress.progress)}%
                </span>
              </div>
            )}
          </div>
        )
      )}

      </div>

      {/* Floating Tailwind Toast Notification */}
      {toastMessage && (
        <div role="status" className="fixed left-4 right-4 bottom-24 md:left-auto md:right-6 md:bottom-6 md:w-full md:max-w-sm z-[100] animate-[slideUp_0.3s_ease-out]">
          <div className={`p-4 rounded-xl shadow-xl border flex items-start gap-3 w-full ${
            toastMessage.type === 'error' ? 'bg-surface-2 border-red-500/30 text-red-400' :
            toastMessage.type === 'success' ? 'bg-surface-2 border-emerald-500/30 text-emerald-400' :
            'bg-surface-2 border-indigo-500/30 text-indigo-400'
          }`}>
            <div className="shrink-0 mt-0.5">
              {toastMessage.type === 'error' && (
                <svg className="w-5 h-5 text-rose-500" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
              )}
              {toastMessage.type === 'success' && (
                <svg className="w-5 h-5 text-emerald-500" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>
              )}
              {toastMessage.type === 'info' && (
                <svg className="w-5 h-5 text-blue-500" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
              )}
            </div>
            <div className="flex-1 min-w-0">
              <h4 className="text-sm font-bold break-all">{toastMessage.title}</h4>
              {toastMessage.message && <p className="text-xs opacity-90 mt-0.5 break-all">{toastMessage.message}</p>}
              {toastMessage.actionLabel && toastMessage.onAction && (
                <button
                  type="button"
                  onClick={() => { toastMessage.onAction?.(); setToastMessage(null); }}
                  className="mt-2 inline-flex items-center min-h-[36px] px-3 rounded-lg border border-current/40 text-xs font-semibold"
                >
                  {toastMessage.actionLabel}
                </button>
              )}
            </div>
            <button
              type="button" aria-label={t('close')}
              onClick={() => setToastMessage(null)}
              className="shrink-0 grid size-10 place-items-center -m-1 text-current opacity-60 hover:opacity-100 transition-opacity focus:outline-none focus:ring-2 focus:ring-indigo-500 rounded-full"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
