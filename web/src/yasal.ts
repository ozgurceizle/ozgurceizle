/**
 * Yasal metinler: uygulama (Ayarlar → Hakkında) ve site (yasal.html) aynı kaynağı gösterir.
 * Uygulamanın bağlandığı hizmetler ya da sunucunun sakladıkları değişirse burası da değişir.
 */
export interface YasalMetin {
  id: 'kosullar' | 'gizlilik' | 'icerik' | 'lisanslar';
  baslik: string;
  bolumler: Array<{baslik: string; metin: string[]}>;
}

export const YASAL_TARIH = '1 Ocak 2027';
export const YASAL_ADRES = 'https://ozgurceizle.github.io/ozgurceizle/yasal.html';
export const BILDIRIM_ADRES = 'https://github.com/ozgurceizle/ozgurceizle/issues/new/choose';

export const YASAL: YasalMetin[] = [
  {
    id: 'kosullar',
    baslik: 'Kullanım koşulları',
    bolumler: [
      {
        baslik: 'Uygulama nedir',
        metin: [
          'Özgürce İzle, herkese açık web sayfalarını senin cihazında okuyup oynatan ücretsiz ve açık kaynaklı bir istemcidir. Film, dizi ya da yayın satmaz, barındırmaz ve yayınlamaz.',
          'Uygulamayı kullanarak bu koşulları kabul etmiş olursun. Kabul etmiyorsan uygulamayı kullanma.',
        ],
      },
      {
        baslik: 'Senin sorumluluğun',
        metin: [
          'Uygulamayı bulunduğun ülkenin yasalarına uygun kullan. Bir içeriği izleme ya da indirme hakkın olup olmadığını kontrol etmek sana aittir.',
          'İndirdiklerini yalnız hakkın olan ölçüde kullan; çoğaltma, satma ve yeniden yayınlama için hak sahibinden izin gerekir.',
          'Real-Debrid, Trakt ve OpenSubtitles gibi kendi hesabınla bağladığın hizmetlerde o hizmetlerin koşulları geçerlidir.',
        ],
      },
      {
        baslik: 'Çocuklar',
        metin: ['Yaş sınırı ve PIN yardımcı araçlardır; her uygunsuz içeriği engelleyeceği garanti edilmez. Çocukların kullanımını bir yetişkin gözetmelidir.'],
      },
      {
        baslik: 'Garanti yoktur',
        metin: [
          'Uygulama ve eşitleme hizmeti olduğu gibi, garanti verilmeden sunulur. Kaynaklar değişebilir, yavaşlayabilir ya da kapanabilir; eşitleme kesilebilir veya sona erebilir.',
          'Yasanın izin verdiği ölçüde, geliştiriciler ve katkıda bulunanlar uygulamanın kullanımından doğan zararlardan sorumlu değildir. Yasanın sınırlanmasına izin vermediği haklar saklıdır.',
        ],
      },
      {
        baslik: 'Değişiklikler',
        metin: ['Bu metinler güncellenebilir. Son hali uygulamada ve sitede, tarihiyle birlikte yer alır.'],
      },
    ],
  },
  {
    id: 'gizlilik',
    baslik: 'Gizlilik',
    bolumler: [
      {
        baslik: 'Cihazında kalanlar',
        metin: [
          'İzleme geçmişin, listelerin, profillerin, ayarların ve girdiğin API anahtarları cihazında saklanır. Uygulamada reklam, kullanım istatistiği ya da takip aracı yoktur.',
          'Hata günlüğü cihazında tutulur; sen kaydedip paylaşmadıkça bir yere gitmez.',
        ],
      },
      {
        baslik: 'Bağlandığın hizmetler',
        metin: [
          'İnternetteki her hizmet gibi aşağıdakiler de bağlandığında IP adresini ve isteğini görür; her birinin kendi gizlilik koşulları vardır.',
          'Kaynak siteler ve video sunucuları: aradığın, açtığın ve oynattığın içerikler.',
          'TMDB, TVmaze, AniList ve AniSkip: afişler, bilgiler ve jenerik süreleri. YouTube: fragman ve YouTube videoları.',
          'Cloudflare ve Google’ın DNS hizmetleri: site adreslerini çözmek için. GitHub: güncelleme denetimi ve adres listesi.',
          'Yalnız sen açarsan: OpenSubtitles, Trakt, Real-Debrid, AllDebrid, Premiumize, Discord durumu ve eklediğin IPTV listeleri.',
        ],
      },
      {
        baslik: 'Hesap ve eşitleme',
        metin: [
          'Hesap isteğe bağlıdır; ad, e-posta, telefon ya da şifre istenmez. Hesap açmazsan eşitleme sunucusuna hiçbir kayıt gönderilmez.',
          'Hesap açarsan geçmişin, listelerin, takip ettiklerin ve profillerin cihazında şifrelenir ve sunucuya öyle gider. Anahtar cihazlarında ve kurtarma kodundadır; sunucu ne izlediğini okuyamaz.',
          'Sunucu şunları görür: rastgele hesap ve cihaz kimlikleri, cihazların açık anahtarları, cihaz ekleme ve çıkarma zamanları, şifreli kayıtların sayısı, boyutu ve sırası ile hesabın en son kullanıldığı gün.',
          'IP adresin kötüye kullanımı sınırlamak için kısa süre bellekte işlenir, veritabanına yazılmaz. Sunucunun web erişim günlüğü kapalıdır.',
        ],
      },
      {
        baslik: 'Saklama ve silme',
        metin: [
          'Hesabını Ayarlar > Hesap > Hesabı sil ile istediğin an silebilirsin. Kayıtlar sunucudan hemen silinir; yedeklerden en geç yaklaşık 14 gün içinde çıkar. Silinen hesabın geri gelmemesi için yalnız kimliğinin özeti tutulur.',
          'Bir yıl kullanılmayan hesap kendiliğinden silinir. Cihazındaki kayıtlar, sen silene ya da uygulamayı kaldırana kadar kalır.',
          'Kurtarma kodunu gören herkes hesabına girebilir. Kodu kaybeder ve bütün cihazlarına erişimini yitirirsen kayıtlarını kimse açamaz.',
        ],
      },
      {
        baslik: 'İzinler',
        metin: [
          'Kamera yalnız başka bir cihazı eklerken, sen o ekranı açınca kullanılır. Görüntü cihazında işlenir; kaydedilmez ve gönderilmez.',
          'Sesli arama cihazının konuşma tanıma hizmetini kullanır; sesin o hizmetin koşullarına göre işlenir.',
        ],
      },
      {
        baslik: 'Hakların',
        metin: ['Kişisel verilerinle ilgili bilgi alma, düzeltme ve silme haklarına sahipsin. Sorular için GitHub’daki bildirim sayfasını kullanabilirsin. Orası herkese açıktır: kurtarma kodunu ve kişisel bilgilerini yazma.'],
      },
    ],
  },
  {
    id: 'icerik',
    baslik: 'İçerik ve telif bildirimi',
    bolumler: [
      {
        baslik: 'İçerikler kime ait',
        metin: [
          'Filmler, diziler, yayınlar, afişler ve markalar hak sahiplerine aittir. Uygulama hiçbir videoyu kendi sunucusunda tutmaz ve bu sitelerle ortaklığı yoktur.',
          'Bir sitenin kaynak listesinde olması, oradaki içeriğin izinli olduğu ya da onaylandığı anlamına gelmez.',
        ],
      },
      {
        baslik: 'Hak sahipleri için',
        metin: [
          'Videonun kaldırılması için onu barındıran siteye başvurmak gerekir; uygulamada silinecek bir kopya yoktur.',
          'Uygulamadaki bir kaynağın ya da görselin hakkını ihlal ettiğini düşünüyorsan GitHub üzerinden bildir: hangi eser, hangi kaynak ya da dosya ve hak sahipliğini gösteren bilgi. Bildirimler incelenir, haklı bulunan kaynak ya da görsel uygulamadan çıkarılır. Sayfa herkese açıktır; özel belge ekleme.',
        ],
      },
      {
        baslik: 'TMDB',
        metin: ['Bu ürün TMDB API’sini kullanır ancak TMDB tarafından onaylanmamış ya da sertifikalandırılmamıştır.'],
      },
    ],
  },
  {
    id: 'lisanslar',
    baslik: 'Açık kaynak lisansı',
    bolumler: [
      {
        baslik: 'Özgürce İzle',
        metin: ['Kaynak kodu MIT lisansıyla yayınlanır: kodu kullanabilir, değiştirebilir ve dağıtabilirsin; telif ve lisans bildirimi korunmalıdır. Lisansın tam metni kod deposundadır.'],
      },
      {
        baslik: 'Kullanılan projeler',
        metin: ['Uygulama Tauri, React, SolidJS, hls.js, Astryx ve başka açık kaynak projelerle yapıldı. Her biri kendi lisansına tabidir; tam liste kod deposundaki bağımlılık dosyalarındadır.'],
      },
    ],
  },
];
