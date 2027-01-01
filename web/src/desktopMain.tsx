import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import './tv.css';
import './touch.css';
import './motion.css';
import './hafif.css';

import {StrictMode, Suspense, lazy, useEffect, useMemo, useState} from 'react';
import type {ReactNode} from 'react';
import {createRoot} from 'react-dom/client';
import {Theme} from '@astryxdesign/core/theme';
import {ErrorBoundary} from './ErrorBoundary';
import {HomeSkeleton} from './HomeSkeleton';
import {DEFAULT_THEME, loadLook, loadedLook} from './looks';
import {UpdateNotice} from './UpdateNotice';
import {DownloadsPanel} from './DownloadsPanel';
import {ProfileGate} from './ProfileGate';
import {installTvNavigation, isTvForced} from './tv';
import {LIGHT_EVENT, watchFrames} from './hafif';
import {getSettings, reloadSettings, useSettings, useThemeMode} from './settings';
import {installErrorLog} from './errorLog';
import {kopruModu} from './kopruModu';
import {installPhoneRemoteKeys} from './remoteControl';
import {esitlemeyiBaslat} from './esitle/baslat';
import {hesapSorulsun} from './hesapSor';
import {activeProfile, entryPin, getProfiles, guardian, switchProfile} from './profiles';

installErrorLog();
// Klasik TV arayüzü Android TV ana ekranına yazmaz; yeni arayüzden kalan "Devam et" kartları kaldırılır.
(window as {OzgurceizleHome?: {sync(json: string): void}}).OzgurceizleHome?.sync('[]');

// Uygulama modülleri (geçmiş, listeler…) yüklenirken localStorage'dan okur.
// Bu yüzden profil seçilmeden içe aktarılmazlar: önce "Kim izliyor?".
const App = lazy(() => import('./App').then(m => ({default: m.App})));
const TvApp = lazy(() => import('./TvApp').then(m => ({default: m.TvApp})));
const IlkAcilis = lazy(() => import('./IlkAcilis').then(m => ({default: m.IlkAcilis})));

// Yalnız ev köprüsünün verdiği sayfada iner (bkz. kopruModu.ts).
const KopruKapisi = lazy(() => import('./KopruKapisi').then(m => ({default: m.KopruKapisi})));

installTvNavigation();
window.addEventListener(LIGHT_EVENT, reloadSettings);
watchFrames();
// Telefon kumandasının yön tuşları, OK ve Geri'si (yerel ağ kumanda sunucusu açıkken).
installPhoneRemoteKeys();

// TVs get the remote-driven layout, phones and desktops the regular one;
// `?tv` previews the TV layout on desktop, and a setting turns it on anywhere.
if (isTvForced || getSettings().tvLayout) document.documentElement.dataset.tv = '';

// Seçili görünüm ilk çizimden önce hazır olsun; yoksa açılışta varsayılan tema bir an görünür.
// (Üst düzey await yok: Chrome 88 ve öncesi bu dosyayı hiç okuyamaz.)
const lookReady = loadLook(getSettings().look);

/** Ayarlardaki görünümü ve temayı (açık / koyu / sistem) uygular. */
function TicketSpinner() {
  return <img src={`${import.meta.env.BASE_URL}ticket-loading.svg`} alt="" aria-hidden="true"
    style={{width: '100%', height: '100%', objectFit: 'contain'}} />;
}

function ThemedRoot({children}: {children: ReactNode}) {
  const mode = useThemeMode();
  const {look, tvLayout} = useSettings();
  const [theme, setTheme] = useState(() => loadedLook(look) ?? DEFAULT_THEME);
  const branded = useMemo(() => ({
    ...theme,
    indicators: {...theme.indicators, spinner: TicketSpinner},
  }), [theme]);
  useEffect(() => {
    let isCurrent = true;
    void loadLook(look).then(next => {
      if (isCurrent) setTheme(next);
    });
    return () => {
      isCurrent = false;
    };
  }, [look]);
  const useTvLayout = isTvForced || tvLayout;
  useEffect(() => {
    if (useTvLayout) document.documentElement.dataset.tv = '';
    else delete document.documentElement.dataset.tv;
  }, [useTvLayout]);
  return (
    <Theme theme={branded} mode={mode}>
      {children}
    </Theme>
  );
}

/** TV düzeni ya da olağan düzen; ayar değişince anında geçer. */
function Screen() {
  const {tvLayout} = useSettings();
  useEffect(esitlemeyiBaslat, []);
  return isTvForced || tvLayout ? <TvApp /> : <App />;
}

/**
 * "Kim izliyor?" ve uygulama; ilk açılışta önlerinde hesap sorusu. Ebeveyn PIN'i olan cihazda soru PIN'den
 * sonra gelir: PIN'i bilmeyen, cihazdaki kayıtları kendi hesabına bağlayamasın.
 */
function Opening() {
  const [asks, setAsks] = useState(hesapSorulsun);
  const [isGuarded] = useState(() => !!guardian());
  const finish = (joined: boolean) => {
    // Tek profille kendiliğinden açılan cihaza hesabın profilleri (belki PIN'i) geldi: "Kim izliyor?" sorulsun.
    const active = activeProfile();
    if (joined && active && (getProfiles().length > 1 || entryPin(active))) switchProfile();
    else setAsks(false);
  };
  const question = (
    <ErrorBoundary onError={() => setAsks(false)}>
      <Suspense fallback={null}>
        <IlkAcilis onDone={finish} />
      </Suspense>
    </ErrorBoundary>
  );
  if (asks && !isGuarded) return question;
  return (
    <ProfileGate>
      {() =>
        asks && !activeProfile()?.maxAge ? question : (
          <Suspense fallback={<HomeSkeleton />}>
            <Screen />
          </Suspense>
        )
      }
    </ProfileGate>
  );
}

/** Köprünün sayfasında önce eşleme gelir; başka yerde doğrudan uygulama. */
function Giris() {
  if (!kopruModu()) return <Opening />;
  return (
    <Suspense fallback={null}>
      <KopruKapisi>{() => <Opening />}</KopruKapisi>
    </Suspense>
  );
}

const root = document.getElementById('root');
// Menü çubuğu indirme paneli (tray.rs): profil ve uygulama yüklenmez.
const isDownloadsPanel = new URLSearchParams(window.location.search).get('panel') === 'downloads';
void lookReady.then(() => {
  if (root && isDownloadsPanel) {
    // Açılış logosu yalnızca ana pencere için; panelde hemen kalkar.
    document.getElementById('boot-splash')?.remove();
    // Pencere saydam (tray.rs): arka planı macOS'un bulanık panel yüzeyi verir.
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    createRoot(root).render(
      <StrictMode>
        <ThemedRoot>
          <DownloadsPanel />
        </ThemedRoot>
      </StrictMode>,
    );
  } else if (root) {
    createRoot(root).render(
      <StrictMode>
        <ThemedRoot>
          <ErrorBoundary isWhole>
            <Giris />
          </ErrorBoundary>
          {/* Ayrı durur: uygulama çökse de düzeltmeyi getiren güncelleme inebilsin. */}
          <ErrorBoundary onError={() => undefined}>
            <UpdateNotice />
          </ErrorBoundary>
        </ThemedRoot>
      </StrictMode>,
    );
  }
});
