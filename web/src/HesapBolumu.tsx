import {useEffect, useState, useSyncExternalStore} from 'react';
import type {ReactNode} from 'react';
import {CaretRight, Desktop, DeviceMobile, Key, Plus, QrCode, Television, UserPlus} from '@phosphor-icons/react';
import {AlertDialog} from '@astryxdesign/core/AlertDialog';
import {Banner} from '@astryxdesign/core/Banner';
import {Button} from '@astryxdesign/core/Button';
import {Icon} from '@astryxdesign/core/Icon';
import {List, ListItem} from '@astryxdesign/core/List';
import {RadioList, RadioListItem} from '@astryxdesign/core/RadioList';
import {Spinner} from '@astryxdesign/core/Spinner';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {TextInput} from '@astryxdesign/core/TextInput';

import {bekleyenKod, kodKullanildi} from './esitle/baslat';
import {
  anlik, baglantiKodu, basla, cihazCikar, cihazEkle, dinle, esitle, gunMetni, hataMetni, hesabiSil, hesapAc,
  kapat, kurtar, neZaman, yeniKurtarmaKodu, type CihazBilgisi,
} from './esitle/esitleme';
import {yerelVeriVar} from './esitle/kopru';
import {QrCodeSvg} from './TransferDialog';

/** Ayarlar > Hesap: hesap açma, cihaz bağlama ve hesaptaki cihazlar. */
export function HesapBolumu() {
  const {durum, hata} = useSyncExternalStore(dinle, anlik);
  // Yalnız bir kez gösterilir; hesap açılmış olsa da kullanıcı "Yazdım" diyene dek ekranda kalır.
  const [kurtarmaKodu, setKurtarmaKodu] = useState('');
  useEffect(() => void basla(), []);

  if (kurtarmaKodu) return <KurtarmaKodu kod={kurtarmaKodu} onDone={() => setKurtarmaKodu('')} />;
  switch (durum) {
    case 'yukleniyor': return <Spinner label="Hesap açılıyor" />;
    case 'mesgul': return (
      <Banner status="info" title="Uygulama başka bir pencerede de açık" description="Hesap ayarları için öteki pencereyi kapatıp uygulamayı yeniden aç." />
    );
    case 'kapali': return hata != null ? (
      <Banner status="error" title="Hesap bilgisi bu cihazdan okunamadı" endContent={<Button label="Tekrar dene" size="sm" onClick={() => void basla()} />} />
    ) : <Baslangic onCode={setKurtarmaKodu} />;
    case 'cikarildi': return <Cikarilmis />;
    case 'acik': return <Hesap onCode={setKurtarmaKodu} />;
  }
}

/** Bir işlemin sürme ve hata hali; aynı anda ikinci kez başlamaz. */
function useIslem() {
  const [suruyor, setSuruyor] = useState(false);
  const [hata, setHata] = useState<unknown>(null);
  const calistir = async (yap: () => Promise<unknown>) => {
    if (suruyor) return;
    setSuruyor(true);
    setHata(null);
    try {
      await yap();
    } catch (e) {
      setHata(e);
    } finally {
      setSuruyor(false);
    }
  };
  return {suruyor, calistir, hataKutusu: hata != null && <Banner status="error" title={hataMetni(hata)} />};
}

function Adim({baslik, aciklama, onBack, children}: {baslik: string; aciklama?: string; onBack?: () => void; children: ReactNode}) {
  return (
    <VStack gap={4} hAlign="start">
      <VStack gap={1}>
        <Heading level={3}>{baslik}</Heading>
        {aciklama && <Text color="secondary">{aciklama}</Text>}
      </VStack>
      {children}
      {onBack && <Button label="Vazgeç" variant="ghost" onClick={onBack} />}
    </VStack>
  );
}

/* ------------------------------------------------------ hesap yokken */

function Baslangic({onCode}: {onCode: (kod: string) => void}) {
  const [adim, setAdim] = useState<'' | 'bagla' | 'kurtar'>('');
  // Karekod okutulup gelinmişse kullanıcı öteki cihazı bağlamak istiyor; hesap burada açılmalı.
  const bekleyen = !!bekleyenKod();
  const {suruyor, calistir, hataKutusu} = useIslem();
  if (adim) return <Katil kurtarma={adim === 'kurtar'} onBack={() => setAdim('')} />;
  return (
    <VStack gap={5}>
      <VStack gap={1}>
        <Heading level={3}>Bir cihazda başla, ötekinde devam et</Heading>
        <Text color="secondary">
          Kaldığın yer, listelerin, takip ettiklerin ve profillerin cihazların arasında eşitlenir. E-posta ya da şifre
          istenmez. Kayıtların cihazından çıkmadan şifrelenir, sunucu içeriğini göremez.
        </Text>
      </VStack>
      {bekleyen && (
        <Banner status="info" title="Okuttuğun cihazı bağlamak için önce hesap aç" description="Kod hazır bekliyor. Hesabın başka bir cihazdaysa karekodu o cihazla okut." />
      )}
      {hataKutusu}
      <List hasDividers>
        <ListItem
          label="Yeni hesap aç"
          description="İlk cihazın buysa"
          startContent={<Icon icon={UserPlus} />}
          endContent={suruyor ? <Spinner size="sm" /> : <Icon icon={CaretRight} color="secondary" />}
          isDisabled={suruyor}
          onClick={() => void calistir(async () => onCode(await hesapAc()))}
        />
        <ListItem
          label="Hesabıma bağlan"
          description="Öteki cihazın yanındaysa"
          startContent={<Icon icon={QrCode} />}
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

function Katil({kurtarma, onBack}: {kurtarma: boolean; onBack: () => void}) {
  const [secim, setSecim] = useState('birlestir');
  const [hazir, setHazir] = useState(() => !yerelVeriVar());
  if (hazir) return kurtarma ? <Kurtar ayri={secim === 'ayri'} onBack={onBack} /> : <Bagla ayri={secim === 'ayri'} onBack={onBack} />;
  return (
    <Adim baslik="Bu cihazda izlediklerin ne olsun?" onBack={onBack}>
      <RadioList label="Bu cihazdaki kayıtlar" isLabelHidden value={secim} onChange={setSecim}>
        <RadioListItem value="birlestir" label="Hesapla birleştir" description="Bu cihazı da sen kullanıyorsan" />
        <RadioListItem value="ayri" label="Ayrı profil olarak ekle" description="Bu cihazı başkası kullanıyorsa kayıtlar karışmaz" />
      </RadioList>
      <Button label="Devam" variant="primary" onClick={() => setHazir(true)} />
    </Adim>
  );
}

function Bagla({ayri, onBack}: {ayri: boolean; onBack: () => void}) {
  const [deneme, setDeneme] = useState(0);
  const [oda, setOda] = useState<{kod: string; karekod: string}>();
  const [katilan, setKatilan] = useState<{sayi: string; onayla(ayri: boolean): Promise<void>}>();
  const [hata, setHata] = useState<unknown>(null);
  const {suruyor, calistir, hataKutusu} = useIslem();
  useEffect(() => {
    const iptal = new AbortController();
    setHata(null);
    setOda(undefined);
    setKatilan(undefined);
    void (async () => {
      try {
        const yeni = await baglantiKodu(iptal.signal);
        if (iptal.signal.aborted) return;
        setOda(yeni);
        const gelen = await yeni.katilim();
        if (!iptal.signal.aborted) setKatilan(gelen);
      } catch (e) {
        if (!iptal.signal.aborted) setHata(e);
      }
    })();
    return () => iptal.abort();
  }, [deneme]);

  if (hata != null) return (
    <Adim baslik="Bağlanamadı" onBack={onBack}>
      <Banner status="error" title={hataMetni(hata)} />
      <Button label="Yeni kod al" variant="primary" onClick={() => setDeneme(n => n + 1)} />
    </Adim>
  );
  if (katilan) return (
    <Adim baslik="İki ekranda da aynı sayı mı?" aciklama="Farklıysa vazgeç: araya başka bir cihaz girmiş olabilir." onBack={onBack}>
      <Sayi>{katilan.sayi}</Sayi>
      {hataKutusu}
      {suruyor && <Text color="secondary">Öteki cihazda da onayla.</Text>}
      <Button label="Sayılar aynı" variant="primary" isLoading={suruyor} onClick={() => void calistir(() => katilan.onayla(ayri))} />
    </Adim>
  );
  return (
    <Adim
      baslik="Hesabının olduğu cihazda aç"
      aciklama="Orada Ayarlar > Hesap > Cihaz ekle bölümüne bu kodu yaz. Telefonsa kamerasıyla karekodu da okutabilirsin."
      onBack={onBack}>
      {oda ? (
        <HStack gap={6} vAlign="center" wrap="wrap">
          <QrCodeSvg value={oda.karekod} label="Bağlantı karekodu" />
          <VStack gap={2}>
            <Sayi>{oda.kod}</Sayi>
            <HStack gap={2} vAlign="center">
              <Spinner size="sm" />
              <Text type="supporting" color="secondary">Öteki cihaz bekleniyor. Kod 5 dakika geçerli.</Text>
            </HStack>
          </VStack>
        </HStack>
      ) : <Spinner label="Kod hazırlanıyor" />}
    </Adim>
  );
}

/** Başka bir ekrandakiyle karşılaştırılacak ya da oraya yazılacak metin. */
function Sayi({children}: {children: string}) {
  return <Text type="display-3" hasTabularNumbers>{children}</Text>;
}

function Kurtar({ayri, onBack}: {ayri: boolean; onBack: () => void}) {
  const [kod, setKod] = useState('');
  const [yanlis, setYanlis] = useState(false);
  const {suruyor, calistir, hataKutusu} = useIslem();
  const gonder = () => void calistir(async () => setYanlis(!await kurtar(kod, ayri)));
  return (
    <Adim baslik="Kurtarma kodunu yaz" aciklama="Hesabı açarken not aldığın 28 karakterlik kod." onBack={onBack}>
      <TextInput
        label="Kurtarma kodu"
        value={kod}
        onChange={yeni => {
          setKod(yeni.toLocaleUpperCase('en'));
          setYanlis(false);
        }}
        onEnter={gonder}
        placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
        status={yanlis ? {type: 'error', message: 'Bu kodla bir hesap bulunamadı. Harfleri tek tek karşılaştır.'} : undefined}
        width="100%"
      />
      {hataKutusu}
      <Button label="Hesaba gir" variant="primary" isLoading={suruyor} isDisabled={!kod.trim()} onClick={gonder} />
    </Adim>
  );
}

/* ------------------------------------------------------- hesap açıkken */

function KurtarmaKodu({kod, onDone}: {kod: string; onDone: () => void}) {
  const [kopyalandi, setKopyalandi] = useState(false);
  return (
    <Adim
      baslik="Kurtarma kodunu yaz ve sakla"
      aciklama="Bütün cihazlarını kaybedersen hesaba yalnız bu kodla girebilirsin. Bir daha gösterilmez, bizde de kopyası yok.">
      <Heading level={2}>{kod}</Heading>
      <Banner status="warning" title="Bu kodu gören herkes hesabına girebilir" description="Kimseye gönderme. Destek adına isteyen olursa verme." />
      <HStack gap={2}>
        <Button label="Yazdım, devam et" variant="primary" onClick={onDone} />
        <Button
          label={kopyalandi ? 'Kopyalandı' : 'Kopyala'}
          onClick={() => void navigator.clipboard?.writeText(kod).then(() => setKopyalandi(true), () => undefined)}
        />
      </HStack>
    </Adim>
  );
}

const cihazSimgesi = (isim: string) => (isim.startsWith('TV') ? Television : isim.startsWith('Telefon') ? DeviceMobile : Desktop);

type Onay = 'yenile' | 'kapat' | 'sil' | CihazBilgisi;

function Hesap({onCode}: {onCode: (kod: string) => void}) {
  const {cihazlar, son, hata, calisiyor} = useSyncExternalStore(dinle, anlik);
  const [ekliyor, setEkliyor] = useState(() => !!bekleyenKod());
  const [onay, setOnay] = useState<Onay>();
  const {suruyor, calistir, hataKutusu} = useIslem();
  if (ekliyor) return <Ekle onDone={() => setEkliyor(false)} />;

  const sor = onay && (typeof onay === 'object' ? {
    title: `${onay.isim} çıkarılsın mı?`,
    description: 'Bu cihaz artık yeni kayıtları göremez. Üzerinde daha önce eşitlenmiş olanlar kalır. Kurtarma kodunu da görmüş olabilecek birinin elindeyse ardından yeni kod al.',
    actionLabel: 'Çıkar', yap: () => cihazCikar(onay.ad),
  } : {
    yenile: {
      title: 'Yeni kurtarma kodu alınsın mı?', description: 'Eski kod hemen geçersiz olur.',
      actionLabel: 'Yeni kod al', yap: async () => onCode(await yeniKurtarmaKodu()),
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
        <Banner status="warning" title={hataMetni(hata)} description="Değişikliklerin bu cihazda duruyor, bağlantı gelince gönderilir." endContent={<Button label="Yeniden dene" size="sm" onClick={() => void esitle()} />} />
      ) : (
        <HStack gap={3} vAlign="center" justify="between" wrap="wrap">
          <Text color="secondary" role="status">
            {son ? `Eşitlendi: ${neZaman(son)}` : 'Eşitleniyor…'}
          </Text>
          <Button label="Şimdi eşitle" size="sm" isLoading={calisiyor} onClick={() => void esitle()} />
        </HStack>
      )}
      {hataKutusu}
      <VStack gap={2}>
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
      </VStack>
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

function Ekle({onDone}: {onDone: () => void}) {
  const [kod, setKod] = useState(bekleyenKod);
  const [katilan, setKatilan] = useState<{sayi: string; onayla(): Promise<void>}>();
  const [iptal] = useState(() => ({simdiki: new AbortController()}));
  const {suruyor, calistir, hataKutusu} = useIslem();
  useEffect(() => {
    // Geliştirme modunda etki iki kez çalışır; iptal edilmiş olan yeniden kullanılmasın.
    if (iptal.simdiki.signal.aborted) iptal.simdiki = new AbortController();
    kodKullanildi();
    return () => iptal.simdiki.abort();
  }, [iptal]);
  const gonder = () => void calistir(async () => setKatilan(await cihazEkle(kod, iptal.simdiki.signal)));

  if (katilan) return (
    <Adim baslik="İki ekranda da aynı sayı mı?" aciklama="Farklıysa vazgeç: araya başka bir cihaz girmiş olabilir." onBack={onDone}>
      <Sayi>{katilan.sayi}</Sayi>
      {hataKutusu}
      <Button label="Sayılar aynı, cihazı ekle" variant="primary" isLoading={suruyor} onClick={() => void calistir(async () => {
        await katilan.onayla();
        onDone();
      })} />
    </Adim>
  );
  return (
    <Adim
      baslik="Cihaz ekle"
      aciklama="Eklenecek cihazda Ayarlar > Hesap > Hesabıma bağlan’ı seç, ekrandaki kodu buraya yaz. Yalnız yanındaki cihazı ekle: eklenen cihaz bütün kayıtlarını görür."
      onBack={onDone}>
      {kod.includes(':') ? (
        <Text>Karekod okundu.</Text>
      ) : (
        <TextInput label="8 karakterlik kod" value={kod} onChange={yeni => setKod(yeni.toLocaleUpperCase('en'))} onEnter={gonder} placeholder="XXXX-XXXX" hasAutoFocus />
      )}
      {hataKutusu}
      <Button label="Devam" variant="primary" isLoading={suruyor} isDisabled={!kod.trim()} onClick={gonder} />
    </Adim>
  );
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
