import { usePreferences } from '../../lib/preferences';
import logoAsset from '../../assets/logo.webp';

export const WELCOME_KEY = 'luke-cloud-welcome-done';

/**
 * One-time welcome for a new user/device: language, theme and text
 * size in large, simple choices. Existing users who already chose
 * a language or theme on this device are never shown it.
 */
export function welcomeAlreadyDone(): boolean {
  try {
    if (localStorage.getItem(WELCOME_KEY)) return true;
    const hadPrefs =
      localStorage.getItem('luke-cloud-language') ||
      localStorage.getItem('luke-cloud-theme');
    if (hadPrefs) {
      localStorage.setItem(WELCOME_KEY, '1');
      return true;
    }
  } catch { /* storage unavailable: show once per session */ }
  return false;
}

export function markWelcomeDone() {
  try { localStorage.setItem(WELCOME_KEY, '1'); } catch { /* ignore */ }
}

export function WelcomeScreen({ onDone }: { onDone: () => void }) {
  const {
    t, language, setLanguage, themePreference, setThemePreference,
    textSize, setTextSize,
  } = usePreferences();

  const finish = () => { markWelcomeDone(); onDone(); };
  const skip = () => {
    setLanguage('id');
    setThemePreference('system');
    setTextSize('normal');
    finish();
  };

  const option = (active: boolean) =>
    `flex-1 min-h-[56px] rounded-2xl border px-3 py-3 text-base font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
      active
        ? 'bg-indigo-600 border-indigo-500 text-white'
        : 'bg-surface-2 border-border-subtle/60 text-zinc-200 hover:bg-surface-hover'
    }`;

  return (
    <div className="min-h-dvh bg-base flex items-center justify-center p-4">
      <main className="w-full max-w-md bg-surface-2 border border-border-subtle/60 rounded-3xl shadow-2xl p-6 sm:p-8">
        <div className="flex flex-col items-center text-center mb-6">
          <img src={logoAsset} alt="" className="w-16 h-16 object-contain mb-3" />
          <h1 className="text-2xl font-bold text-zinc-100">{t('welcomeTitle')}</h1>
          <p className="text-sm text-zinc-400 mt-1.5 leading-relaxed">{t('welcomeHint')}</p>
        </div>

        <div className="space-y-5">
          <div>
            <p className="text-sm font-semibold text-zinc-200 mb-2">{t('language')}</p>
            <div className="flex gap-2" role="group" aria-label={t('language')}>
              <button type="button" className={option(language === 'id')} aria-pressed={language === 'id'} onClick={() => setLanguage('id')}>
                Bahasa Indonesia
              </button>
              <button type="button" className={option(language === 'en')} aria-pressed={language === 'en'} onClick={() => setLanguage('en')}>
                English
              </button>
            </div>
          </div>

          <div>
            <p className="text-sm font-semibold text-zinc-200 mb-2">{t('theme')}</p>
            <div className="flex gap-2" role="group" aria-label={t('theme')}>
              <button type="button" className={option(themePreference === 'light')} aria-pressed={themePreference === 'light'} onClick={() => setThemePreference('light')}>
                {t('light')}
              </button>
              <button type="button" className={option(themePreference === 'dark')} aria-pressed={themePreference === 'dark'} onClick={() => setThemePreference('dark')}>
                {t('dark')}
              </button>
              <button type="button" className={option(themePreference === 'system')} aria-pressed={themePreference === 'system'} onClick={() => setThemePreference('system')}>
                {t('themePhone')}
              </button>
            </div>
          </div>

          <div>
            <p className="text-sm font-semibold text-zinc-200 mb-2">{t('textSize')}</p>
            <div className="flex gap-2" role="group" aria-label={t('textSize')}>
              <button type="button" className={option(textSize === 'normal')} aria-pressed={textSize === 'normal'} onClick={() => setTextSize('normal')}>
                {t('textNormal')}
              </button>
              <button type="button" className={option(textSize === 'large')} aria-pressed={textSize === 'large'} onClick={() => setTextSize('large')}>
                <span className="text-lg">{t('textLarge')}</span>
              </button>
            </div>
          </div>
        </div>

        <button
          type="button" onClick={finish}
          className="mt-7 w-full rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white text-base font-semibold px-4 py-3.5 min-h-[52px] transition-colors"
        >
          {t('welcomeStart')}
        </button>
        <button
          type="button" onClick={skip}
          className="mt-2 w-full rounded-2xl text-zinc-300 hover:text-zinc-100 text-sm font-medium px-4 py-3 min-h-[48px] transition-colors"
        >
          {t('welcomeSkip')}
        </button>
      </main>
    </div>
  );
}
