import {useState, useSyncExternalStore} from 'react';
import {AlertDialog} from '@astryxdesign/core/AlertDialog';
import {Button} from '@astryxdesign/core/Button';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {StatusDot} from '@astryxdesign/core/StatusDot';
import {Heading, Text} from '@astryxdesign/core/Text';

import {ayril, kopruDurumu, kopruKaydi, kopruyuDinle} from './evKoprusu';
import {isIos} from './ios';
import {arayuzSec} from './kopruModu';

const EKLER = {Telefon: ['telefon', 'telefondan'], Bilgisayar: ['bilgisayar', 'bilgisayardan']} as const;

/** Ana ekrandan açılan sayfada adres çubuğu yoktur. */
const anaEkrandan = () => (navigator as {standalone?: boolean}).standalone === true;

/** Ayarlar > Bağlantı: yalnız köprünün verdiği sayfada. */
export function KopruBolumu() {
  const durum = useSyncExternalStore(kopruyuDinle, kopruDurumu);
  const [soruluyor, setSoruluyor] = useState(false);
  const [suruyor, setSuruyor] = useState(false);
  const [ad, addan] = EKLER[kopruKaydi()?.ad ?? 'Bilgisayar'];
  const bagli = durum === 'bagli';

  return (
    <VStack gap={6}>
      <VStack gap={3} hAlign="start">
        <Heading level={3}>Bağlantı</Heading>
        <HStack gap={2} vAlign="center">
          <StatusDot variant={bagli ? 'success' : 'warning'} label={bagli ? 'Bağlı' : 'Bağlantı yok'} />
          <Text>{bagli ? `Film ve diziler ${addan} geliyor.` : `Şu an ${ad} yanıt vermiyor.`}</Text>
        </HStack>
        <Text color="secondary">
          İzlerken {ad} açık ve aynı ağda kalmalı. Adresi ({window.location.host}) değişirse yeni adresi açıp bir kez daha eşlersin.
        </Text>
        <Button label="Bağlantıyı kaldır" variant="secondary" size="sm" onClick={() => setSoruluyor(true)} />
      </VStack>

      {isIos && !anaEkrandan() && (
        <VStack gap={2}>
          <Heading level={4}>Ana ekrana ekle</Heading>
          <Text color="secondary">
            Paylaş menüsünden “Ana Ekrana Ekle”yi seçersen adres çubuğu olmadan açılır. İlk açılışta bir kez daha kod ister.
          </Text>
        </VStack>
      )}

      <VStack gap={3} hAlign="start">
        <Heading level={4}>Kumandayla kullanım</Heading>
        <Text color="secondary">Televizyon ya da oyun konsolunun tarayıcısındaysan büyük yazılı, yön tuşlarıyla gezilen görünüme geç.</Text>
        <Button label="Televizyon görünümünü aç" variant="secondary" size="sm" onClick={() => arayuzSec('tv')} />
      </VStack>

      {soruluyor && (
        <AlertDialog
          isOpen
          onOpenChange={acik => !acik && !suruyor && setSoruluyor(false)}
          title="Bağlantı kaldırılsın mı?"
          description="İzleme geçmişin ve listelerin bu tarayıcıda kalır. Yeniden izlemek için yeni kod gerekir."
          actionLabel="Kaldır"
          cancelLabel="Vazgeç"
          isActionLoading={suruyor}
          onAction={() => {
            setSuruyor(true);
            void ayril();
          }}
        />
      )}
    </VStack>
  );
}
