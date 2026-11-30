import {useState} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {TextInput} from '@astryxdesign/core/TextInput';
import {useToast} from '@astryxdesign/core/Toast';

import {hasBuiltInTmdbKey, setTmdbKey, testTmdbKey} from './artwork';

function readStoredKey(): string {
  try {
    return localStorage.getItem('ozgurceizle:tmdb-key') ?? '';
  } catch {
    return '';
  }
}

/** TMDB anahtarı: kartlardaki arka plan görselleri ve logolar için. */
export function TmdbSettings({onClose}: {onClose: () => void}) {
  const showToast = useToast();
  const [key, setKey] = useState(readStoredKey);
  const [isChecking, setIsChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const trimmed = key.trim();
    if (trimmed) {
      setIsChecking(true);
      const isValid = await testTmdbKey(trimmed);
      setIsChecking(false);
      if (!isValid) {
        setError('TMDB bu anahtarı kabul etmedi. v3 “API Key” ya da v4 “API Read Access Token” olmalı.');
        return;
      }
    }
    setTmdbKey(trimmed);
    showToast({body: trimmed ? 'TMDB anahtarı kaydedildi' : 'Uygulamanın kendi anahtarına dönüldü', uniqueID: 'tmdb-key'});
    onClose();
  };

  return (
    <Dialog isOpen onOpenChange={open => !open && onClose()} width={520}>
      <Layout
        header={<DialogHeader title="Görseller (TMDB)" onOpenChange={open => !open && onClose()} />}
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
