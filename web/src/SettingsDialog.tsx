import {Suspense, lazy, useEffect, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import styles from './settings.module.css';
import type {Icon as PhosphorIcon} from '@phosphor-icons/react';
import {Bell, CaretRight, GearSix, GlobeSimple, Info, LinkSimple, Palette, PlayCircle, Television, UserCircle, WifiHigh, Wrench, X} from '@phosphor-icons/react';
import {Icon} from '@astryxdesign/core/Icon';
import {IconButton} from '@astryxdesign/core/IconButton';
import {Dialog} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutHeader, LayoutPanel} from '@astryxdesign/core/Layout';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {Selector} from '@astryxdesign/core/Selector';
import {Switch} from '@astryxdesign/core/Switch';
import {CheckboxList, CheckboxListItem} from '@astryxdesign/core/CheckboxList';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Link} from '@astryxdesign/core/Link';
import {Banner} from '@astryxdesign/core/Banner';
import {Spinner} from '@astryxdesign/core/Spinner';
import {Divider} from '@astryxdesign/core/Divider';
import {List, ListItem} from '@astryxdesign/core/List';
import {useMediaQuery} from '@astryxdesign/core/hooks';

import type {MediaItem, ProviderInfo} from './api';
import {errorText} from './api';
import {invoke} from '@tauri-apps/api/core';
import {useT} from './i18n';
import type {TranslationKey} from './i18n';
import {isTauriRuntime} from './webApi';
import {alwaysAskProfile, setAlwaysAskProfile} from './profiles';
import {esitlemeVar} from './esitle/baslat';
import {Televizyonlar} from './Televizyonlar';
import {isIos} from './ios';
import {kopruModu, ozellikVar} from './kopruModu';
import YasalMetinler from './YasalMetinler';
import {HESAP_BOLUMU, LAST_TAB_KEY} from './settingsTab';
import {BOTTOM_NAV_ITEMS, updateSettings, useSettings} from './settings';
import {isLight, type Performance} from './hafif';
import {BRAND_LOOKS, BRAND_LOOK_NAMES, DEFAULT_BRAND_LOOK} from './brandLooks';
import {clearErrorLog, errorLogCount, saveErrorLog} from './errorLog';
import type {AudioChoice, BottomNavItemId, Density, Language, Look, ThemeChoice} from './settings';
import {
  disconnectTrakt,
  importTraktLibrary,
  pollDeviceToken,
  requestDeviceCode,
  setTraktClientId,
  setTraktClientSecret,
  useTraktState,
} from './trakt';
import type {TraktDeviceCode} from './trakt';
import {providerDisplayName} from './sourceNames';

const HesapBolumu = lazy(() => import('./HesapBolumu').then(m => ({default: m.HesapBolumu})));
const KopruBolumu = lazy(() => import('./KopruBolumu').then(m => ({default: m.KopruBolumu})));

function readLastTab(): string {
  try {
    return localStorage.getItem(LAST_TAB_KEY) || 'appearance';
  } catch {
    return 'appearance';
  }
}

const LANGUAGES: {value: Language; label: string}[] = [
  {value: 'tr', label: 'Türkçe'},
  {value: 'en', label: 'English'},
];

/** Genel ayarlar: görünüm, oynatma, bildirimler, profiller, Trakt ve gösterilecek siteler. */
export interface SettingsTool {
  id: string;
  label: string;
  icon?: ReactNode;
  endContent?: string;
  onClick: () => void;
}

interface ProviderHealth {
  id: string;
  score: number;
  tries: number;
  restingSecs: number;
}

/** Sitelerin sağlık durumu (arka uçtaki health.rs); tarayıcı sürümünde boş. */
function useProviderHealth(): Record<string, ProviderHealth> {
  const [map, setMap] = useState<Record<string, ProviderHealth>>({});
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    void invoke<ProviderHealth[]>('provider_health')
      .then(list => {
        if (!cancelled) setMap(Object.fromEntries(list.map(h => [h.id, h])));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  return map;
}

function healthText(h: ProviderHealth | undefined, t: (key: TranslationKey) => string): string | undefined {
  if (!h || h.tries === 0) return undefined;
  if (h.restingSecs > 0) return t('settings.siteResting').replace('{min}', String(Math.ceil(h.restingSecs / 60)));
  return t('settings.siteScore').replace('{score}', String(Math.round(h.score * 100))).replace('{tries}', String(h.tries));
}

export function SettingsDialog({
  providers,
  catalog = [],
  tools = [],
  onClose,
}: {
  providers: ProviderInfo[];
  catalog?: MediaItem[];
  /** Eskiden dişli menüsündeki araçlar: ayarlar sayfasında "Araçlar" kategorisi. */
  tools?: SettingsTool[];
  /** Birlikte İzle tanıtımındaki "başla" düğmesi: ayarları kapatıp odayı açar. */
  onClose: () => void;
}) {
  const [activeId, setActiveId] = useState(readLastTab);
  // Kategori süzgeci: kalabalık gelişmiş modda ayarı adıyla bul.
  const [filter, setFilter] = useState('');
  const [suggestedSite, setSuggestedSite] = useState('');
  const [suggestNote, setSuggestNote] = useState<string | null>(null);
  /** Yeni site önerisi: GitHub'daki Öneri formu site adresi dolu açılır. */
  const suggestSite = () => {
    const site = suggestedSite.trim();
    if (!site) return;
    const fallback = () => {
      const url = new URL('https://github.com/ozgurceizle/ozgurceizle/issues/new');
      url.search = new URLSearchParams({template: 'oneri.yml', labels: 'öneri', title: `Yeni site: ${site}`, site, oneri: 'Bu sitenin kaynak olarak eklenmesini öneriyorum.'}).toString();
      window.open(url.toString(), '_blank', 'noopener,noreferrer');
    };
    // Köprünün sayfasında pencere hemen açılmalı: dokunuştan sonra beklenirse Safari engeller.
    (kopruModu() ? Promise.resolve(fallback()) : invoke('suggest_site', {site}).catch(fallback))
      .finally(() => {
        setSuggestedSite('');
        setSuggestNote('Öneri formu tarayıcıda açıldı. Göndermek için GitHub hesabınla “Submit” de.');
      });
  };
  const contentRef = useRef<HTMLDivElement>(null);
  const mobileTabsRef = useRef<HTMLDivElement>(null);
  const isCompact = useMediaQuery('(max-width: 720px)', false);
  const settings = useSettings();
  const t = useT();
  const [askProfile, setAskProfile] = useState(alwaysAskProfile);
  const health = useProviderHealth();
  const [logNote, setLogNote] = useState<string | null>(null);
  const trakt = useTraktState();
  const [traktBusy, setTraktBusy] = useState(false);
  const [traktImporting, setTraktImporting] = useState(false);
  const [deviceCode, setDeviceCode] = useState<TraktDeviceCode | null>(null);
  const [traktNote, setTraktNote] = useState<string | null>(null);
  const [traktError, setTraktError] = useState<string | null>(null);

  useEffect(() => {
    if (!deviceCode) return undefined;
    let cancelled = false;
    let delayMs = deviceCode.interval * 1000;
    let timer: number | undefined;

    const tick = async () => {
      if (cancelled) return;
      try {
        const res = await pollDeviceToken(deviceCode.deviceCode);
        if (cancelled) return;
        if (res.status === 'authorized') {
          setDeviceCode(null);
          setTraktError(null);
          setTraktNote('Trakt hesabı başarıyla bağlandı.');
          return;
        }
        if (res.status === 'expired') {
          setDeviceCode(null);
          setTraktError('Doğrulama kodunun süresi doldu. Tekrar dene.');
          return;
        }
        if (res.status === 'denied') {
          setDeviceCode(null);
          setTraktError('Trakt bağlantısı reddedildi.');
          return;
        }
        if (res.status === 'error') {
          setDeviceCode(null);
          setTraktError(res.message);
          return;
        }
        if (res.status === 'slow_down') delayMs += 2000;
      } catch (err) {
        if (cancelled) return;
        setDeviceCode(null);
        setTraktError(errorText(err));
        return;
      }
      timer = window.setTimeout(() => void tick(), delayMs);
    };

    timer = window.setTimeout(() => void tick(), delayMs);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [deviceCode]);

  const startTraktConnect = async () => {
    setTraktError(null);
    setTraktNote(null);
    setTraktBusy(true);
    try {
      const code = await requestDeviceCode(trakt.clientId);
      setDeviceCode(code);
    } catch (err) {
      setTraktError(errorText(err));
    } finally {
      setTraktBusy(false);
    }
  };

  const runTraktImport = async () => {
    setTraktError(null);
    setTraktNote(null);
    setTraktImporting(true);
    try {
      const res = await importTraktLibrary(catalog);
      setTraktNote(
        `İçe aktarıldı: ${res.watchedMatched}/${res.watchedTotal} izlenen, ${res.watchlistMatched}/${res.watchlistTotal} izleme listesi öğesi eşleşti.`,
      );
    } catch (err) {
      setTraktError(errorText(err));
    } finally {
      setTraktImporting(false);
    }
  };

  const themes: {value: ThemeChoice; label: string}[] = [
    {value: 'dark', label: t('settings.themeDark')},
    {value: 'light', label: t('settings.themeLight')},
    {value: 'system', label: t('settings.themeSystem')},
  ];

  const looks: {value: Look; label: string}[] = [
    ...BRAND_LOOKS.map(look => ({value: look, label: BRAND_LOOK_NAMES[look][settings.language]})),
    {value: 'neutral', label: t('settings.lookNeutral')},
    {value: 'butter', label: t('settings.lookButter')},
    {value: 'stone', label: t('settings.lookStone')},
    {value: 'gothic', label: t('settings.lookGothic')},
    {value: 'y2k', label: t('settings.lookY2k')},
    {value: 'matcha', label: t('settings.lookMatcha')},
  ];

  const audioOptions: {value: AudioChoice; label: string}[] = [
    {value: 'any', label: t('settings.audioAny')},
    {value: 'dub', label: t('settings.audioDub')},
    {value: 'sub', label: t('settings.audioSub')},
  ];

  const toggleProvider = (id: string, visible: boolean) => {
    const hidden = new Set(settings.hiddenProviders);
    if (visible) hidden.delete(id);
    else hidden.add(id);
    updateSettings({hiddenProviders: [...hidden]});
  };

  const navItems = BOTTOM_NAV_ITEMS.filter(id => (id !== 'downloads' || isTauriRuntime()) && (id !== 'iptv' || ozellikVar('iptv')));
  const bottomNavLabels: Record<BottomNavItemId, string> = {
    anime: 'Anime',
    docs: 'Belgesel & NASA',
    downloads: 'İndirilenler',
    live: t('nav.live'),
    iptv: 'IPTV Arşivi',
    all: t('nav.allTitles'),
    random: t('action.random'),
  };

  const section_appearance = (
        <VStack gap={3}>
          <Heading level={3}>{t('settings.appearance')}</Heading>
          <Switch
            label={t('settings.advancedMode')}
            description={ozellikVar('indirme') ? t('settings.advancedModeDesc') : t('settings.advancedModeDesc').replace(/ indirilenler,| downloads,/, '')}
            value={settings.advancedMode}
            onChange={v => updateSettings({advancedMode: v})}
          />
          <Selector
            label={t('settings.language')}
            description={t('settings.languageDesc')}
            options={LANGUAGES}
            value={settings.language}
            onChange={v => updateSettings({language: (v as Language | null) ?? 'tr'})}
          />
          <Selector
            label={t('settings.theme')}
            options={themes}
            value={settings.theme}
            onChange={v => updateSettings({theme: (v as ThemeChoice | null) ?? 'dark'})}
          />
          <Selector
            label={t('settings.performance')}
            description={t(settings.performance === 'auto' && isLight() ? 'settings.performanceLightNow' : 'settings.performanceDesc')}
            options={[
              {value: 'auto', label: t('settings.performanceAuto')},
              {value: 'full', label: t('settings.performanceFull')},
              {value: 'light', label: t('settings.performanceLight')},
            ]}
            value={settings.performance}
            onChange={v => updateSettings({performance: (v as Performance | null) ?? 'auto'})}
          />
          {settings.advancedMode && (
          <>
          <Selector
            label={t('settings.look')}
            description={t('settings.lookDesc')}
            options={looks}
            value={settings.look}
            onChange={v => updateSettings({look: (v as Look | null) ?? DEFAULT_BRAND_LOOK, lookPicked: true})}
          />
          <Selector
            label={t('settings.density')}
            description={t('settings.densityDesc')}
            options={[
              {value: 'compact', label: t('settings.densityCompact')},
              {value: 'normal', label: t('settings.densityNormal')},
              {value: 'roomy', label: t('settings.densityRoomy')},
            ]}
            value={settings.density}
            onChange={v => updateSettings({density: (v as Density | null) ?? 'normal'})}
          />
          {ozellikVar('tvDuzeni') && (
          <Switch
            label={t('settings.tvLayout')}
            description={t('settings.tvLayoutDesc')}
            value={settings.tvLayout}
            onChange={v => updateSettings({tvLayout: v})}
          />
          )}
          <CheckboxList
            label="Yan menüdeki düğmeler"
            description="Bilgisayarda solda duran menüde görünür. Ana sayfa, Diziler, Filmler ve listelerin hep yerinde kalır."
            value={navItems.filter(id => !settings.bottomNavHidden.includes(id))}
            onChange={visible => updateSettings({bottomNavHidden: BOTTOM_NAV_ITEMS.filter(id => navItems.includes(id) ? !visible.includes(id) : settings.bottomNavHidden.includes(id))})}>
            {navItems.map(id => (
              <CheckboxListItem key={id} value={id} label={bottomNavLabels[id]} />
            ))}
          </CheckboxList>
          </>
          )}
        </VStack>
  );
  const section_playback = (
        <VStack gap={3}>
          <Heading level={3}>{t('settings.playback')}</Heading>
          <Selector
            label={t('settings.audio')}
            description={t('settings.audioDesc')}
            options={audioOptions}
            value={settings.audio}
            onChange={v => updateSettings({audio: (v as AudioChoice | null) ?? 'any'})}
          />
          <Switch
            label="Oynatmadan önce kaynak sor"
            description="Kapalıyken Oynat’a basınca en iyi kaynak doğrudan başlar; kaynak seçici detay sayfasından yine açılabilir."
            value={settings.askSourceBeforePlay}
            onChange={v => updateSettings({askSourceBeforePlay: v})}
          />
          {settings.advancedMode && !isIos && (
          <Switch
            label={t('settings.normalizeVolume')}
            description={t('settings.normalizeVolumeDesc')}
            value={settings.normalizeVolume}
            onChange={v => updateSettings({normalizeVolume: v})}
          />
          )}
        </VStack>
  );
  const notifyTitle = ozellikVar('bildirim') ? t('settings.notificationsProfiles') : 'Profiller';
  const section_notify = (
        <VStack gap={3}>
          <Heading level={3}>{notifyTitle}</Heading>
          {ozellikVar('bildirim') && (
          <Switch
            label={t('settings.notifyNewEpisodes')}
            description={t('settings.notifyNewEpisodesDesc')}
            value={settings.notifyNewEpisodes}
            onChange={v => updateSettings({notifyNewEpisodes: v})}
          />
          )}
          {ozellikVar('discord') && (
          <Switch
            label={t('settings.discordPresence')}
            description={t('settings.discordPresenceDesc')}
            value={settings.discordPresence}
            onChange={v => updateSettings({discordPresence: v})}
          />
          )}
          {ozellikVar('discord') && settings.discordPresence && (
            <TextInput
              label={t('settings.discordClientId')}
              placeholder="Örn. 1234567890123456789"
              value={settings.discordClientId}
              onChange={v => updateSettings({discordClientId: v.replace(/[^0-9]/g, '')})}
            />
          )}
          <Switch
            label={t('settings.askProfile')}
            description={t('settings.askProfileDesc')}
            value={askProfile}
            onChange={v => {
              setAlwaysAskProfile(v);
              setAskProfile(v);
            }}
          />
        </VStack>
  );
  const section_trakt = (
        <VStack gap={3}>
          <Heading level={3}>Trakt</Heading>
          <Text type="supporting" color="secondary">
            Trakt hesabını bağlayarak izlediklerini ve izleme listeni içe aktarabilirsin.
          </Text>
          <TextInput
            label="Trakt Client ID"
            placeholder="Trakt uygulamanızın Client ID değeri"
            value={trakt.clientId}
            onChange={setTraktClientId}
          />
          <TextInput
            label="Trakt Client Secret (isteğe bağlı)"
            placeholder="Uygulama gerektiriyorsa Client Secret"
            type="password"
            value={trakt.clientSecret}
            onChange={setTraktClientSecret}
          />
          {deviceCode && (
            <Banner
              status="info"
              title={`Doğrulama kodu: ${deviceCode.userCode}`}
              description={`Aşağıdaki bağlantıyı açıp bu kodu gir. Onayladığında bağlantı otomatik tamamlanır.`}
              collapsible={false}
            />
          )}
          {deviceCode && (
            <HStack gap={2} vAlign="center" wrap="wrap">
              <Link href={deviceCode.verificationUrl} target="_blank" isExternalLink>
                {deviceCode.verificationUrl}
              </Link>
              <Button label="İptal" variant="ghost" size="sm" onClick={() => setDeviceCode(null)} />
            </HStack>
          )}
          {traktError && <Banner status="error" title="Trakt hatası" description={traktError} collapsible={false} />}
          {traktNote && <Banner status="success" title="Trakt" description={traktNote} collapsible={false} />}
          {trakt.connected ? (
            <HStack gap={2} vAlign="center" wrap="wrap">
              <Button
                label="Geçmişi içe aktar"
                variant="primary"
                size="sm"
                isLoading={traktImporting}
                onClick={() => void runTraktImport()}
              />
              <Button
                label="Bağlantıyı kes"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setDeviceCode(null);
                  setTraktError(null);
                  setTraktNote('Trakt bağlantısı kesildi.');
                  disconnectTrakt();
                }}
              />
            </HStack>
          ) : (
            <HStack gap={2} vAlign="center" wrap="wrap">
              <Button
                label="Trakt ile bağlan"
                variant="secondary"
                size="sm"
                isLoading={traktBusy}
                isDisabled={!trakt.clientId.trim() || Boolean(deviceCode)}
                onClick={() => void startTraktConnect()}
              />
            </HStack>
          )}
        </VStack>
  );
  const section_sites = (
        <VStack gap={3}>
          <Heading level={3}>{t('settings.sites')}</Heading>
          <Text type="supporting" color="secondary">
            {t('settings.sitesDesc')}
          </Text>
          <Switch
            label={t('settings.showSiteNames')}
            description={t('settings.showSiteNamesDesc')}
            value={settings.showSiteNames}
            onChange={v => updateSettings({showSiteNames: v})}
          />
          <VStack gap={2}>
            <Heading level={4}>Yeni site öner</Heading>
            <Text type="supporting" color="secondary">
              Her site için ayrı okuma kodu gerekir; önerdiğin site incelenip sonraki bir sürümde eklenir.
            </Text>
            <HStack gap={2} vAlign="center">
              <StackItem size="fill">
              <TextInput
                label="Site adresi"
                isLabelHidden
                placeholder="ornekfilmsitesi.com"
                value={suggestedSite}
                onChange={value => {
                  setSuggestedSite(value);
                  setSuggestNote(null);
                }}
                onEnter={suggestSite}
                width="100%"
              />
              </StackItem>
              <Button label="Öner" variant="primary" isDisabled={!suggestedSite.trim()} onClick={suggestSite} />
            </HStack>
            {suggestNote && <Text type="supporting" color="secondary">{suggestNote}</Text>}
          </VStack>
          <Divider />
          {providers.map(p => (
            <Switch
              key={p.id}
              label={providerDisplayName(p, settings.showSiteNames)}
              description={healthText(health[p.id], t)}
              value={!settings.hiddenProviders.includes(p.id)}
              onChange={v => toggleProvider(p.id, v)}
            />
          ))}
        </VStack>
  );
  const section_about = (
        <VStack gap={3}>
          <Heading level={3}>{t('settings.about')}</Heading>
          <Text>
            {t('settings.aboutTagline')}
          </Text>
          <Link href="https://github.com/ozgurceizle/ozgurceizle" target="_blank">
            {t('settings.githubRepo')}
          </Link>
          <HStack gap={2} vAlign="center" wrap="wrap">
            <Button
              label={t('settings.saveErrorLog')}
              variant="secondary"
              size="sm"
              onClick={() =>
                void saveErrorLog().then(
                  ({path}) => setLogNote(path ? `${t('settings.logSaved')} ${path}` : t('settings.logCopied')),
                  () => setLogNote(t('settings.logFailed')),
                )
              }
            />
            <Button
              label={t('settings.clearErrorLog')}
              variant="ghost"
              size="sm"
              onClick={() => {
                clearErrorLog();
                setLogNote(t('settings.logCleared'));
              }}
            />
            <Text type="supporting" color="secondary">
              {logNote ?? `${errorLogCount()} ${t('settings.logHint')}`}
            </Text>
          </HStack>
          <Divider />
          <YasalMetinler />
        </VStack>
  );

  const sections: Array<{id: string; label: string; icon: PhosphorIcon; description?: string; /** Aramada etiketin yanında eşleşen sözcükler. */ ara?: string; node: ReactNode}> = [
    {id: 'appearance', label: t('settings.appearance'), icon: Palette, node: section_appearance},
    {id: 'playback', label: t('settings.playback'), icon: PlayCircle, node: section_playback},
    ...(esitlemeVar ? [{id: HESAP_BOLUMU, label: 'Hesap', icon: UserCircle, node: <Suspense fallback={<Spinner label="Hesap açılıyor" />}><HesapBolumu /></Suspense>}] : []),
    ...(isTauriRuntime() ? [{id: 'tvs', label: 'Televizyonlar', icon: Television, ara: 'tv samsung lg köprü iphone ipad xbox playstation konsol cihaz bilgisayar tarayıcı karekod', node: <Televizyonlar />}] : []),
    ...(kopruModu() ? [{id: 'kopru', label: 'Bağlantı', icon: WifiHigh, ara: 'bilgisayar telefon köprü eşle adres', node: <Suspense fallback={<Spinner label="Bağlantı açılıyor" />}><KopruBolumu /></Suspense>}] : []),
    // Sade modda yalnız yukarıdakiler ve Hakkında; ötekiler Gelişmiş modda.
    ...(settings.advancedMode
      ? [
          {id: 'notify', label: notifyTitle, icon: ozellikVar('bildirim') ? Bell : UserCircle, node: section_notify},
          ...(ozellikVar('trakt') ? [{id: 'trakt', label: 'Trakt', icon: LinkSimple, node: section_trakt}] : []),
          {id: 'sites', label: t('settings.sites'), icon: GlobeSimple, node: section_sites},
        ]
      : []),
    ...(settings.advancedMode && tools.length
      ? [
          {
            id: 'tools',
            label: 'Araçlar',
            icon: Wrench,
            description: kopruModu() ? 'Takvim, istatistikler, içe aktarma ve diğerleri.' : 'İndirilenler, kalite, panik tuşu, cihazlar arası taşıma ve diğerleri.',
            node: (
              <List hasDividers>
                {tools.map(tool => (
                  <ListItem
                    key={tool.id}
                    label={tool.label}
                    startContent={tool.icon}
                    endContent={
                      <HStack gap={2} vAlign="center">
                        {tool.endContent && <Text type="supporting" color="secondary">{tool.endContent}</Text>}
                        <Icon icon={CaretRight} color="secondary" />
                      </HStack>
                    }
                    onClick={tool.onClick}
                  />
                ))}
              </List>
            ),
          },
        ]
      : []),
    {id: 'about', label: t('settings.about'), icon: Info, node: section_about},
  ];
  const needle = filter.trim().toLocaleLowerCase('tr-TR');
  const shownSections = needle
    ? sections.filter(section => `${section.label} ${section.description ?? ''} ${section.ara ?? ''}`.toLocaleLowerCase('tr-TR').includes(needle))
    : sections;
  const active = shownSections.find(section => section.id === activeId) ?? shownSections[0] ?? sections[0]!;

  // Kategori değişince içerik baştan okunsun: kaydırma konumu sıfırlanır.
  useEffect(() => {
    let el: HTMLElement | null = contentRef.current?.parentElement ?? null;
    while (el) {
      if (el.scrollHeight > el.clientHeight + 1) {
        el.scrollTo({top: 0});
        break;
      }
      el = el.parentElement;
    }
  }, [active.id]);

  // Son kategori hatırlanır; telefonda / TV'de seçili sekme şeritte görünür kalır.
  useEffect(() => {
    try {
      localStorage.setItem(LAST_TAB_KEY, active.id);
    } catch {
      // Depolama kapalıysa hatırlamadan devam.
    }
    const tab = mobileTabsRef.current?.querySelector<HTMLElement>('[aria-current="true"]');
    tab?.scrollIntoView({block: 'nearest', inline: 'nearest'});
  }, [active.id]);

  // Aramada Enter: ilk eşleşen kategoriye geç.
  const pickFirstMatch = () => {
    const first = shownSections[0];
    if (first) setActiveId(first.id);
  };

  // Masaüstünde tam ekran yerine büyük bir pencere; telefonda tam ekran kalır.
  return (
    <Dialog
      isOpen
      variant={isCompact ? 'fullscreen' : undefined}
      width={isCompact ? undefined : 1120}
      maxHeight={isCompact ? undefined : '90dvh'}
      padding={0}
      aria-label={t('settings.title')}
      onOpenChange={open => !open && onClose()}>
      <div className={styles.page} data-compact={isCompact ? '' : undefined}>
      <Layout
        header={
          <LayoutHeader hasDivider padding={isCompact ? 3 : 4}>
            <HStack gap={3} vAlign="center" justify="between">
              <HStack gap={3} vAlign="center">
                <Icon icon={GearSix} size="lg" />
                <Heading level={isCompact ? 2 : 1}>{t('settings.title')}</Heading>
              </HStack>
              <IconButton label={t('action.close')} tooltip={`${t('action.close')} (Esc)`} variant="ghost" icon={<Icon icon={X} />} onClick={onClose} />
            </HStack>
            {isCompact && (
              <VStack gap={3} paddingBlockStart={3}>
                <TextInput
                  label="Ayar ara"
                  isLabelHidden
                  placeholder="Ayar ara…"
                  value={filter}
                  onChange={setFilter}
                  onEnter={pickFirstMatch}
                  startIcon="search"
                  hasClear
                  width="100%"
                />
                {shownSections.length > 0 ? (
                  <div ref={mobileTabsRef} className={styles.mobileTabs} role="group" aria-label="Ayar kategorileri">
                    {shownSections.map(section => (
                      <Button
                        key={section.id}
                        label={section.label}
                        size="sm"
                        variant={section.id === active.id ? 'primary' : 'secondary'}
                        icon={<Icon icon={section.icon} />}
                        aria-current={section.id === active.id ? 'true' : undefined}
                        onClick={() => setActiveId(section.id)}
                      />
                    ))}
                  </div>
                ) : (
                  <Text type="supporting" color="secondary">
                    Eşleşen ayar yok.
                  </Text>
                )}
              </VStack>
            )}
          </LayoutHeader>
        }
        start={
          isCompact ? undefined : (
            <LayoutPanel hasDivider width={260} padding={3} label="Ayar kategorileri">
              <VStack gap={1}>
                <TextInput
                  label="Ayar ara"
                  isLabelHidden
                  placeholder="Ayar ara…"
                  value={filter}
                  onChange={setFilter}
                  onEnter={pickFirstMatch}
                  startIcon="search"
                  hasClear
                  width="100%"
                />
                <List density="compact">
                  {shownSections.map(section => (
                    <ListItem
                      key={section.id}
                      label={section.label}
                      startContent={<Icon icon={section.icon} />}
                      isSelected={section.id === active.id}
                      onClick={() => setActiveId(section.id)}
                    />
                  ))}
                </List>
                {shownSections.length === 0 && (
                  <Text type="supporting" color="secondary">
                    Eşleşen ayar yok.
                  </Text>
                )}
              </VStack>
            </LayoutPanel>
          )
        }
        content={
          <LayoutContent padding={isCompact ? 4 : 8}>
            <VStack ref={contentRef} gap={5} maxWidth={720}>
              {active.description && (
                <Text color="secondary">{active.description}</Text>
              )}
              {active.node}
            </VStack>
          </LayoutContent>
        }
      />
      </div>
    </Dialog>
  );
}
