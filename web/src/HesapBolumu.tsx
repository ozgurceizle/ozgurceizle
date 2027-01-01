import {useEffect, useState, useSyncExternalStore} from 'react';
import type {ReactNode} from 'react';
import {CaretRight, Desktop, DeviceMobile, Key, Plus, Television, UserPlus} from '@phosphor-icons/react';
import {AlertDialog} from '@astryxdesign/core/AlertDialog';
import {Banner} from '@astryxdesign/core/Banner';
import {Button} from '@astryxdesign/core/Button';
import {Icon} from '@astryxdesign/core/Icon';
import {List, ListItem} from '@astryxdesign/core/List';
import {Spinner} from '@astryxdesign/core/Spinner';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';

import {SunucuHatasi} from './esitle/ag';
import {
  anlik, basla, cihazCikar, dinle, esitle, gunMetni, hataMetni, hesabiSil, hesapAc, kapat, neZaman, yeniKurtarmaKodu,
  type CihazBilgisi,
} from './esitle/esitleme';
import {CihazEkle} from './CihazEkle';
import {Adim, BulutKodu, EKLEME_YOLU, Eslesme, Kurtar, KurtarmaKodu, Sahne, useBaglanti, useIslem, useOdakGelsin} from './HesapAkisi';
import styles from './hesap.module.css';

/** Ayarlar > Hesap: hesap açma, cihaz bağlama ve hesaptaki cihazlar. */
export function HesapBolumu() {
  const {durum, hata, bekleyenKod} = useSyncExternalStore(dinle, anlik);
  const [oneri, setOneri] = useState<Oneri>();
  const [sonra, setSonra] = useState(false);
  useEffect(() => void basla(), []);

  switch (durum) {
    case 'yukleniyor': return <Spinner label="Hesap açılıyor" />;
    case 'mesgul': return (
      <Banner status="info" title="Uygulama başka bir pencerede de açık" description="Hesap ayarları için öteki pencereyi kapatıp uygulamayı yeniden aç." />
    );
    case 'kapali': return hata != null ? (
      <Banner status="error" title="Hesap bilgisi bu cihazdan okunamadı" endContent={<Button label="Tekrar dene" size="sm" onClick={() => void basla()} />} />
    ) : <Baslangic onKurtarildi={() => setOneri('kurtarildi')} />;
    case 'cikarildi': return <Cikarilmis />;
    // Kod burada değil durumda durur: ayarlar ya da uygulama kapansa da "Yazdım" denene dek gösterilir.
    case 'acik': return bekleyenKod && !sonra
      ? <KurtarmaKodu kod={bekleyenKod} onSonra={() => setSonra(true)} />
      : <Hesap oneri={oneri} onOneri={setOneri} onKod={() => setSonra(false)} />;
  }
}

/** Listenin üstündeki güvenlik önerisi. */
type Oneri = 'kurtarildi' | 'cikarildi' | undefined;
const ONERILER = {
  kurtarildi: {title: 'Tanımadığın cihaz var mı?', description: 'Aşağıdaki listede tanımadığın ya da artık kullanmadığın bir cihaz varsa çıkar, ardından yeni kurtarma kodu al.'},
  cikarildi: {title: 'Çıkardığın cihaz kurtarma kodunu biliyor olabilir', description: 'Kod o cihazda gösterildiyse ya da cihaz başkasının elindeyse yeni kod al. Eskisi geçersiz olur.'},
};

/* ------------------------------------------------------ hesap yokken */

function Baslangic({onKurtarildi}: {onKurtarildi: () => void}) {
  const [adim, setAdim] = useState<'' | 'bagla' | 'kurtar'>('');
  const {suruyor, calistir, hataKutusu} = useIslem();
  if (adim === 'bagla') return <Bagla onBack={() => setAdim('')} />;
  if (adim === 'kurtar') return <Kurtar onBack={() => setAdim('')} onDone={onKurtarildi} />;
  return (
    <VStack gap={5}>
      <VStack gap={1}>
        <Heading level={3}>Bir cihazda başla, ötekinde devam et</Heading>
        <Text color="secondary">
          Kaldığın yer, listelerin, takip ettiklerin ve profillerin cihazların arasında eşitlenir. E-posta ya da şifre
          istenmez. Kayıtların cihazından çıkmadan şifrelenir, sunucu içeriğini göremez.
        </Text>
      </VStack>
      {hataKutusu}
      <List hasDividers>
        <ListItem
          label="Yeni hesap aç"
          description="İlk cihazın buysa"
          startContent={<Icon icon={UserPlus} />}
          endContent={suruyor ? <Spinner size="sm" /> : <Icon icon={CaretRight} color="secondary" />}
          isDisabled={suruyor}
          onClick={() => void calistir(() => hesapAc())}
        />
        <ListItem
          label="Hesabıma bağlan"
          description="Öteki cihazın yanındaysa"
          startContent={<Icon icon={DeviceMobile} />}
          endContent={<Icon icon={CaretRight} color="secondary" />}
          isDisabled={suruyor}
          onClick={() => setAdim('bagla')}
        />
        <ListItem
          label="Kurtarma koduyla gir"
          description="Öteki cihazlara ulaşamıyorsan"
          startContent={<Icon icon={Key} />}
          endContent={<Icon icon={CaretRight} color="secondary" />}
          isDisabled={suruyor}
          onClick={() => setAdim('kurtar')}
        />
      </List>
    </VStack>
  );
}

/** Bulut koyu zemin ister: ayarların teması ne olursa olsun kendi panelinde durur. */
function Bagla({onBack}: {onBack: () => void}) {
  const baglanti = useBaglanti();
  return (
    <VStack gap={5}>
      {baglanti.hata == null && (
        <VStack gap={2} hAlign="center" className={`${styles.koyu} ${styles.panel}`}>
          <Sahne bulut={baglanti.oda?.bulut} bitti={!!baglanti.katilan} />
          <BulutKodu baglanti={baglanti} />
        </VStack>
      )}
      {baglanti.katilan || baglanti.hata != null ? <Eslesme key={baglanti.tur} baglanti={baglanti} onBack={onBack} /> : (
        <Adim
          baslik="Hesabına bağlan"
          aciklama={`Hesabının açık olduğu cihazda ${EKLEME_YOLU} aç. Kamerasını buluta tut ya da kodu yaz.`}
          onBack={onBack}
        />
      )}
    </VStack>
  );
}

/* ------------------------------------------------------- hesap açıkken */

const cihazSimgesi = (isim: string) => (isim.startsWith('TV') ? Television : isim.startsWith('Telefon') ? DeviceMobile : Desktop);

type Onay = 'yenile' | 'kapat' | 'sil' | CihazBilgisi;

function Hesap({oneri, onOneri, onKod}: {oneri: Oneri; onOneri: (yeni: Oneri) => void; onKod: () => void}) {
  const {cihazlar, son, hata, calisiyor, bekleyenKod} = useSyncExternalStore(dinle, anlik);
  const [ekliyor, setEkliyor] = useState(false);
  const [onay, setOnay] = useState<Onay>();
  const {suruyor, calistir, hataKutusu} = useIslem();
  if (ekliyor) return <CihazEkle onDone={() => setEkliyor(false)} />;

  const sor = onay && (typeof onay === 'object' ? {
    title: `${onay.isim} çıkarılsın mı?`,
    description: 'Bu cihaz artık yeni kayıtları göremez. Üzerinde daha önce eşitlenmiş olanlar kalır.',
    actionLabel: 'Çıkar', yap: async () => {
      await cihazCikar(onay.ad);
      onOneri('cikarildi');
    },
  } : {
    yenile: {
      title: 'Yeni kurtarma kodu alınsın mı?', description: 'Eski kod hemen geçersiz olur.',
      actionLabel: 'Yeni kod al', yap: async () => {
        onKod();
        await yeniKurtarmaKodu();
        onOneri(undefined);
      },
    },
    kapat: {
      title: 'Hesap bu cihazda kapatılsın mı?',
      description: cihazlar.length > 1
        ? 'İzlediklerin ve listelerin bu cihazda kalır ama artık eşitlenmez. Öteki cihazların etkilenmez.'
        : 'Hesaptaki tek cihaz bu. Kapatınca hesaba yalnız kurtarma koduyla dönebilirsin. İzlediklerin bu cihazda kalır.',
      actionLabel: 'Kapat', yap: kapat,
    },
    sil: {
      title: 'Hesap tamamen silinsin mi?',
      description: 'Sunucudaki bütün kayıtların silinir ve geri getirilemez. İzlediklerin her cihazın kendisinde kalır ama artık eşitlenmez.',
      actionLabel: 'Hesabı sil', yap: hesabiSil,
    },
  }[onay]);

  return (
    <VStack gap={6}>
      {hata != null && !calisiyor ? (
        <Banner status="warning" title={hataMetni(hata)} description={hata instanceof SunucuHatasi && hata.kod === 'ag' ? 'Değişikliklerin bu cihazda duruyor, bağlantı gelince gönderilir.' : undefined} endContent={<Button label="Yeniden dene" size="sm" onClick={() => void esitle()} />} />
      ) : (
        <HStack gap={3} vAlign="center" justify="between" wrap="wrap">
          <Text color="secondary" role="status">
            {son ? `Eşitlendi: ${neZaman(son)}` : 'Eşitleniyor…'}
          </Text>
          <Button label="Şimdi eşitle" size="sm" isLoading={calisiyor} onClick={() => void esitle()} />
        </HStack>
      )}
      {hataKutusu}
      {bekleyenKod && (
        <Banner
          status="warning"
          title="Kurtarma kodunu henüz yazmadın"
          endContent={<Button label="Kodu göster" size="sm" onClick={onKod} />}
        />
      )}
      {oneri && (
        <Banner
          key={oneri}
          status="warning"
          title={ONERILER[oneri].title}
          description={ONERILER[oneri].description}
          endContent={<Button label="Yeni kod al" size="sm" isDisabled={suruyor} onClick={() => setOnay('yenile')} />}
          isDismissable
          dismissLabel="Kapat"
          onDismiss={() => onOneri(undefined)}
        />
      )}
      <Cihazlar>
        <Heading level={3}>Cihazların</Heading>
        <List hasDividers>
          {cihazlar.map(c => (
            <ListItem
              key={c.ad}
              label={c.isim}
              description={c.buCihaz ? 'Bu cihaz' : gunMetni(c.gun)}
              startContent={<Icon icon={cihazSimgesi(c.isim)} />}
              endContent={c.buCihaz ? undefined : (
                <Button label="Çıkar" aria-label={`${c.isim} cihazını çıkar`} variant="ghost" size="sm" isDisabled={suruyor} onClick={() => setOnay(c)} />
              )}
            />
          ))}
          <ListItem label="Cihaz ekle" startContent={<Icon icon={Plus} />} onClick={() => setEkliyor(true)} />
        </List>
      </Cihazlar>
      <VStack gap={2}>
        <Heading level={3}>Hesap</Heading>
        <List hasDividers>
          <ListItem label="Yeni kurtarma kodu al" description="Eskisini kaybettiysen ya da biri gördüyse" isDisabled={suruyor} onClick={() => setOnay('yenile')} />
          <ListItem label="Bu cihazda kapat" description="İzlediklerin burada kalır" isDisabled={suruyor} onClick={() => setOnay('kapat')} />
          <ListItem label="Hesabı sil" description="Sunucudaki bütün kayıtlar silinir" isDisabled={suruyor} onClick={() => setOnay('sil')} />
        </List>
      </VStack>
      {sor && (
        <AlertDialog
          isOpen
          onOpenChange={acik => !acik && !suruyor && setOnay(undefined)}
          title={sor.title}
          description={sor.description}
          actionLabel={sor.actionLabel}
          cancelLabel="Vazgeç"
          actionVariant={onay === 'yenile' ? 'primary' : 'destructive'}
          isActionLoading={suruyor}
          onAction={() => void calistir(sor.yap).then(() => setOnay(undefined))}
        />
      )}
    </VStack>
  );
}

/** Cihaz ekleme ekranından dönünce odak buraya gelir. */
function Cihazlar({children}: {children: ReactNode}) {
  return <VStack {...useOdakGelsin()} gap={2}>{children}</VStack>;
}

function Cikarilmis() {
  const {suruyor, calistir, hataKutusu} = useIslem();
  return (
    <Adim baslik="Bu cihaz artık hesapta değil" aciklama="Hesaptan çıkarılmış ya da hesap silinmiş. İzlediklerin ve listelerin bu cihazda duruyor.">
      {hataKutusu}
      <Button label="Tamam" variant="primary" isLoading={suruyor} onClick={() => void calistir(kapat)} />
    </Adim>
  );
}
