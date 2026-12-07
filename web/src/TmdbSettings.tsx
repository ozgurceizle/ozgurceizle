import {useState} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {TextInput} from '@astryxdesign/core/TextInput';
import {useToast} from '@astryxdesign/core/Toast';

import {hasBuiltInTmdbKey, setTmdbKey, testTmdbKey} from './artwork';
import {openSubtitlesKey, setOpenSubtitlesKey, testOpenSubtitlesKey} from './opensubtitles';
import {isTauriRuntime} from './webApi';
import {setYoutubeKey, testYoutubeKey, youtubeKey} from './youtube';

function readStoredKey(): string {
  try {
    return localStorage.getItem('ozgurceizle:tmdb-key') ?? '';
  } catch {
    return '';
  }
}

/** API anahtarları: TMDB (görseller), YouTube (kanal listeleri), OpenSubtitles (altyazı). */
export function TmdbSettings({onClose}: {onClose: () => void}) {
  const showToast = useToast();
  const [key, setKey] = useState(readStoredKey);
  const [isChecking, setIsChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ytKey, setYtKey] = useState(youtubeKey);
  const [ytError, setYtError] = useState<string | null>(null);
  const [osKey, setOsKey] = useState(openSubtitlesKey);
  const [osError, setOsError] = useState<string | null>(null);

  const save = async () => {
    const trimmed = key.trim();
    // Değişmeyen anahtar yeniden sorulmaz: geçersizleşmiş bir TMDB anahtarı YouTube ayarını kilitlemesin.
    const isTmdbChanged = trimmed !== readStoredKey();
    if (trimmed && isTmdbChanged) {
      setIsChecking(true);
      const isValid = await testTmdbKey(trimmed);
      setIsChecking(false);
      if (!isValid) {
        setError('TMDB bu anahtarı kabul etmedi. v3 “API Key” ya da v4 “API Read Access Token” olmalı.');
        return;
      }
    }
    const ytTrimmed = ytKey.trim();
    if (ytTrimmed !== youtubeKey()) {
      if (ytTrimmed) {
        setIsChecking(true);
        const isValid = await testYoutubeKey(ytTrimmed);
        setIsChecking(false);
        if (!isValid) {
          setYtError('YouTube bu anahtarı kabul etmedi. Google Cloud’da “YouTube Data API v3” açık olmalı.');
          return;
        }
      }
      await setYoutubeKey(ytTrimmed);
      showToast({body: 'YouTube anahtarı kaydedildi; liste yenilenince geçerli olur', uniqueID: 'youtube-key'});
    }
    const osTrimmed = osKey.trim();
    if (osTrimmed !== openSubtitlesKey()) {
      if (osTrimmed) {
        setIsChecking(true);
        const problem = await testOpenSubtitlesKey(osTrimmed);
        setIsChecking(false);
        if (problem) {
          setOsError(problem);
          return;
        }
      }
      setOpenSubtitlesKey(osTrimmed);
      showToast({
        body: osTrimmed ? 'OpenSubtitles anahtarı kaydedildi' : 'OpenSubtitles anahtarı silindi',
        uniqueID: 'opensubtitles-key',
      });
    }
    if (!isTmdbChanged) {
      onClose();
      return;
    }
    setTmdbKey(trimmed);
    showToast({body: trimmed ? 'TMDB anahtarı kaydedildi' : 'Uygulamanın kendi anahtarına dönüldü', uniqueID: 'tmdb-key'});
    onClose();
  };

  return (
    <Dialog isOpen onOpenChange={open => !open && onClose()} width={520}>
      <Layout
        header={<DialogHeader title="API anahtarları" onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent>
            <VStack gap={4}>
              <Text color="secondary">
                Kartlardaki yatay görseller ve logolar TMDB’den gelir. themoviedb.org’da ücretsiz hesap açıp Ayarlar → API
                sayfasından anahtar alabilirsin.
                {hasBuiltInTmdbKey()
                  ? ' Uygulamanın kendi anahtarı var; burayı boş bırakırsan o kullanılır.'
                  : ' Anahtar girilmezse kartlarda afiş gösterilir.'}
              </Text>
              <TextInput
                label="TMDB API anahtarı"
                placeholder="v3 API Key ya da v4 Read Access Token"
                value={key}
                onChange={v => {
                  setKey(v);
                  setError(null);
                }}
                onEnter={() => void save()}
                hasClear
                status={error ? {type: 'error', message: error} : undefined}
              />
              <Text color="secondary">
                Resmî YouTube kanallarından (Arzu Film, TRT Arşiv…) anahtarsız yalnızca en çok izlenen ve en son yüklenen
                15’er video gelir. Google Cloud’dan alınan ücretsiz bir “YouTube Data API v3” anahtarıyla kanal başına
                yüzlerce video listelenir.
              </Text>
              <TextInput
                label="YouTube Data API anahtarı (isteğe bağlı)"
                placeholder="AIza…"
                value={ytKey}
                onChange={v => {
                  setYtKey(v);
                  setYtError(null);
                }}
                onEnter={() => void save()}
                hasClear
                status={ytError ? {type: 'error', message: ytError} : undefined}
              />
              {isTauriRuntime() && (
                <>
                  <Text color="secondary">
                    Oynatıcının altyazı menüsündeki “İnternetten bul” OpenSubtitles’tan altyazı indirir (önce Türkçe).
                    opensubtitles.com’da ücretsiz hesap açıp “API Consumers” sayfasından anahtar alabilirsin. Ücretsiz
                    anahtarla günde birkaç indirme yapılabilir.
                  </Text>
                  <TextInput
                    label="OpenSubtitles API anahtarı (isteğe bağlı)"
                    value={osKey}
                    onChange={v => {
                      setOsKey(v);
                      setOsError(null);
                    }}
                    onEnter={() => void save()}
                    hasClear
                    status={osError ? {type: 'error', message: osError} : undefined}
                  />
                </>
              )}
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              <Button label="Vazgeç" variant="ghost" onClick={onClose} />
              <Button label="Kaydet" variant="primary" isLoading={isChecking} onClick={() => void save()} />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
