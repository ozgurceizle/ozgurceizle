import {useState} from 'react';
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

import type {ProviderInfo} from './api';
import {useT} from './i18n';
import {alwaysAskProfile, setAlwaysAskProfile} from './profiles';
import {updateSettings, useSettings} from './settings';
import {clearErrorLog, errorLogCount, saveErrorLog} from './errorLog';
import type {AudioChoice, Density, Language, ThemeChoice} from './settings';

const LANGUAGES: {value: Language; label: string}[] = [
  {value: 'tr', label: 'Türkçe'},
  {value: 'en', label: 'English'},
];

/** Genel ayarlar: görünüm, oynatma, bildirimler, profiller ve gösterilecek siteler. */
export function SettingsDialog({providers, onClose}: {providers: ProviderInfo[]; onClose: () => void}) {
  const settings = useSettings();
  const t = useT();
  const [askProfile, setAskProfile] = useState(alwaysAskProfile);
  const [logNote, setLogNote] = useState<string | null>(null);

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
