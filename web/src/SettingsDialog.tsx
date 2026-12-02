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
import {alwaysAskProfile, setAlwaysAskProfile} from './profiles';
import {updateSettings, useSettings} from './settings';
import {clearErrorLog, errorLogCount, saveErrorLog} from './errorLog';
import type {AudioChoice, Density, ThemeChoice} from './settings';

const THEMES: {value: ThemeChoice; label: string}[] = [
  {value: 'dark', label: 'Koyu'},
  {value: 'light', label: 'Açık'},
  {value: 'system', label: 'Sistemle aynı'},
];

const AUDIO: {value: AudioChoice; label: string}[] = [
  {value: 'any', label: 'Fark etmez'},
  {value: 'dub', label: 'Önce dublaj'},
  {value: 'sub', label: 'Önce altyazılı'},
];

/** Genel ayarlar: görünüm, oynatma, bildirimler, profiller ve gösterilecek siteler. */
export function SettingsDialog({providers, onClose}: {providers: ProviderInfo[]; onClose: () => void}) {
  const settings = useSettings();
  const [askProfile, setAskProfile] = useState(alwaysAskProfile);
  const [logNote, setLogNote] = useState<string | null>(null);

  const toggleProvider = (id: string, visible: boolean) => {
    const hidden = new Set(settings.hiddenProviders);
    if (visible) hidden.delete(id);
    else hidden.add(id);
    updateSettings({hiddenProviders: [...hidden]});
  };

  return (
    <Dialog isOpen onOpenChange={open => !open && onClose()} width={560}>
      <Layout
        header={<DialogHeader title="Ayarlar" onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent>
            <VStack gap={5}>
              <VStack gap={3}>
                <Heading level={3}>Görünüm</Heading>
                <Selector
                  label="Tema"
                  options={THEMES}
                  value={settings.theme}
                  onChange={v => updateSettings({theme: (v as ThemeChoice | null) ?? 'dark'})}
                />
                <Selector
                  label="Kart boyutu"
                  description="Sıkı: küçük ekranda daha çok içerik. Geniş: uzaktan bakılan ekranlar için."
                  options={[
                    {value: 'compact', label: 'Sıkı'},
                    {value: 'normal', label: 'Normal'},
                    {value: 'roomy', label: 'Geniş'},
                  ]}
                  value={settings.density}
                  onChange={v => updateSettings({density: (v as Density | null) ?? 'normal'})}
                />
              </VStack>
              <Divider />
              <VStack gap={3}>
                <Heading level={3}>Oynatma</Heading>
                <Selector
                  label="Dublaj / altyazı"
                  description="Kaynak listesinde önce gelen. Bir dizide seçtiğin tür o dizinin sonraki bölümlerinde hatırlanır."
                  options={AUDIO}
                  value={settings.audio}
                  onChange={v => updateSettings({audio: (v as AudioChoice | null) ?? 'any'})}
                />
                <Switch
                  label="Ses seviyesini dengele"
                  description="Kaynaklar arasında ses çok farklıysa yumuşatır (bilgisayardaki oynatıcı)."
                  value={settings.normalizeVolume}
                  onChange={v => updateSettings({normalizeVolume: v})}
                />
              </VStack>
              <Divider />
              <VStack gap={3}>
                <Heading level={3}>Bildirimler ve profiller</Heading>
                <Switch
                  label="Yeni bölüm bildirimi"
                  description="Takip ettiğin diziye yeni bölüm gelince sistem bildirimi."
                  value={settings.notifyNewEpisodes}
                  onChange={v => updateSettings({notifyNewEpisodes: v})}
                />
                <Switch
                  label="Discord Rich Presence"
                  description="Masaüstünde izlediğin film, dizi veya canlı kanalı Discord profilinde gösterir."
                  value={settings.discordPresence}
                  onChange={v => updateSettings({discordPresence: v})}
                />
                {settings.discordPresence && (
                  <TextInput
                    label="Discord Application ID (isteğe bağlı)"
                    placeholder="Örn. 1234567890123456789"
                    value={settings.discordClientId}
                    onChange={v => updateSettings({discordClientId: v.replace(/[^0-9]/g, '')})}
                  />
                )}
                <Switch
                  label="Açılışta her zaman “Kim izliyor?” sor"
                  description="Kapalıyken tek profil varsa doğrudan açılır."
                  value={askProfile}
                  onChange={v => {
                    setAlwaysAskProfile(v);
                    setAskProfile(v);
                  }}
                />
              </VStack>
              <Divider />
              <VStack gap={3}>
                <Heading level={3}>Siteler</Heading>
                <Text type="supporting" color="secondary">
                  Kapattığın sitelerin içerikleri listelerde görünmez, kaynak aranırken de atlanır.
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
                <Heading level={3}>Hakkında / Geliştirici</Heading>
                <Text>
                  Özgürce İzle — açık kaynak film ve dizi istemcisi
                </Text>
                <Text type="supporting" color="secondary">
                  Geliştirici: <Link href="https://zers.dev" target="_blank">delphierohikmet</Link>
                </Text>
                <Text type="supporting" color="secondary">
                  Birlikte İzlee’yi keşfet:
                </Text>
                <Link href="https://birlikteizlee.com" target="_blank">
                  birlikteizlee.com
                </Link>
                <Link href="https://github.com/zersjs/ozgurceizle" target="_blank">
                  GitHub deposu
                </Link>
                <HStack gap={2} vAlign="center" wrap="wrap">
                  <Button
                    label="Hata günlüğünü kaydet"
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      void saveErrorLog().then(
                        ({path}) => setLogNote(path ? `Kaydedildi: ${path}` : 'Panoya kopyalandı'),
                        () => setLogNote('Kaydedilemedi'),
                      )
                    }
                  />
                  <Button
                    label="Günlüğü temizle"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      clearErrorLog();
                      setLogNote('Günlük temizlendi');
                    }}
                  />
                  <Text type="supporting" color="secondary">
                    {logNote ?? `${errorLogCount()} kayıt • sorun bildirirken ekleyebilirsin; kişisel veri içermez`}
                  </Text>
                </HStack>
              </VStack>
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack hAlign="end">
              <Button label="Kapat" variant="secondary" onClick={onClose} />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
