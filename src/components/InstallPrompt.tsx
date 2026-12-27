import { useEffect, useState } from 'react';
import { Download, X } from 'lucide-react';
import { usePreferences } from '../lib/preferences';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const DISMISS_KEY = 'luke-cloud-install-dismissed';

export const InstallPrompt = () => {
  const { t } = usePreferences();
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (localStorage.getItem(DISMISS_KEY)) return;
    if (window.matchMedia('(display-mode: standalone)').matches) return;
    const handler = (e: Event) => {
      e.preventDefault();
      setDeferred(e as BeforeInstallPromptEvent);
      setVisible(true);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  if (!visible || !deferred) return null;

  const dismiss = () => {
    localStorage.setItem(DISMISS_KEY, '1');
    setVisible(false);
  };

  const install = async () => {
    await deferred.prompt();
    const choice = await deferred.userChoice;
    if (choice.outcome === 'accepted') setVisible(false);
    else dismiss();
  };

  return (
    <div
      role="dialog"
      aria-label={t('installApp')}
      className="fixed left-4 right-4 bottom-24 md:left-auto md:right-6 md:bottom-6 z-50 md:max-w-sm rounded-2xl border border-border-subtle bg-surface-2 p-4 shadow-2xl"
    >
      <div className="flex items-start gap-3">
        <img src="/icons/icon-192.png" alt="" className="w-11 h-11 rounded-xl shrink-0" />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-zinc-100">{t('installApp')}</p>
          <p className="text-sm text-zinc-400 mt-0.5">
            {t('installHint')}
          </p>
          <div className="flex gap-2 mt-3">
            <button
              type="button"
              onClick={install}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium px-4 min-h-[44px] transition-colors"
            >
              <Download className="w-4 h-4" /> {t('install')}
            </button>
            <button
              type="button"
              onClick={dismiss}
              className="rounded-lg bg-overlay/5 hover:bg-overlay/10 text-zinc-300 text-sm font-medium px-4 min-h-[44px] transition-colors"
            >
              {t('dismiss')}
            </button>
          </div>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label={t('dismiss')}
          className="grid place-items-center w-11 h-11 -m-1 rounded-lg text-zinc-400 hover:text-zinc-200 shrink-0"
        >
          <X className="w-5 h-5" />
        </button>
      </div>
    </div>
  );
};
