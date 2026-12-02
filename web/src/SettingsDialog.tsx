import {useEffect, useState} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {Selector} from '@astryxdesign/core/Selector';
import {Switch} from '@astryxdesign/core/Switch';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Divider} from '@astryxdesign/core/Divider';
import {Link} from '@astryxdesign/core/Link';
import {Banner} from '@astryxdesign/core/Banner';

import type {MediaItem, ProviderInfo} from './api';
import {errorText} from './api';
import {useT} from './i18n';
import {alwaysAskProfile, setAlwaysAskProfile} from './profiles';
import {updateSettings, useSettings} from './settings';
import {clearErrorLog, errorLogCount, saveErrorLog} from './errorLog';
import type {AudioChoice, Density, Language, ThemeChoice} from './settings';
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

const LANGUAGES: {value: Language; label: string}[] = [
  {value: 'tr', label: 'Türkçe'},
  {value: 'en', label: 'English'},
];

/** Genel ayarlar: görünüm, oynatma, bildirimler, profiller, Trakt ve gösterilecek siteler. */
export function SettingsDialog({
  providers,
  catalog = [],
  onClose,
}: {
  providers: ProviderInfo[];
  catalog?: MediaItem[];
  onClose: () => void;
}) {
  const settings = useSettings();
  const t = useT();
  const [askProfile, setAskProfile] = useState(alwaysAskProfile);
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

  return (
    <Dialog isOpen onOpenChange={open => !open && onClose()} width={560}>
      <Layout
        header={<DialogHeader title={t('settings.title')} onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent>
            <VStack gap={5}>
              <VStack gap={3}>
                <Heading level={3}>{t('settings.appearance')}</Heading>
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
              </VStack>
              <Divider />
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
                  label={t('settings.normalizeVolume')}
                  description={t('settings.normalizeVolumeDesc')}
                  value={settings.normalizeVolume}
                  onChange={v => updateSettings({normalizeVolume: v})}
                />
              </VStack>
              <Divider />
              <VStack gap={3}>
                <Heading level={3}>{t('settings.notificationsProfiles')}</Heading>
                <Switch
                  label={t('settings.notifyNewEpisodes')}
                  description={t('settings.notifyNewEpisodesDesc')}
                  value={settings.notifyNewEpisodes}
                  onChange={v => updateSettings({notifyNewEpisodes: v})}
                />
                <Switch
                  label={t('settings.discordPresence')}
                  description={t('settings.discordPresenceDesc')}
                  value={settings.discordPresence}
                  onChange={v => updateSettings({discordPresence: v})}
                />
                {settings.discordPresence && (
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
              <Divider />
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
              <Divider />
              <VStack gap={3}>
                <Heading level={3}>{t('settings.sites')}</Heading>
                <Text type="supporting" color="secondary">
                  {t('settings.sitesDesc')}
                </Text>
                {providers.map(p => (
                  <Switch
                    key={p.id}
                    label={p.name}
                    value={!settings.hiddenProviders.includes(p.id)}
                    onChange={v => toggleProvider(p.id, v)}
                  />
                ))}
              </VStack>
              <Divider />
              <VStack gap={3}>
                <Heading level={3}>{t('settings.about')}</Heading>
                <Text>
                  {t('settings.aboutTagline')}
                </Text>
                <Text type="supporting" color="secondary">
                  {t('settings.developer')} <Link href="https://zers.dev" target="_blank">delphierohikmet</Link>
                </Text>
                <Text type="supporting" color="secondary">
                  {t('settings.discoverWatchTogether')}
                </Text>
                <Link href="https://birlikteizlee.com" target="_blank">
                  birlikteizlee.com
                </Link>
                <Link href="https://github.com/zersjs/ozgurceizle" target="_blank">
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
              </VStack>
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack hAlign="end">
              <Button label={t('action.close')} variant="secondary" onClick={onClose} />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
