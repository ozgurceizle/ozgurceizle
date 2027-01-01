//! Ev köprüsü: Samsung (Tizen) ve LG (webOS) uygulamaları ile tarayıcısı olan her
//! cihaz kataloğu, aramayı ve akışı aynı ağdaki bu cihazdan alır. Tarayıcıya
//! uygulamanın ön yüzünü de köprü verir. Tel sözleşmesi: `docs/ev-koprusu.md`.
//!
//! Köprü varsayılan kapalıdır ve kapalıyken hiçbir port dinlemez. Açıkken tek sabit
//! portta `/ev/...` uçlarını ve vekilin imzalı akış yollarını sunar. Her TV, uygulamada
//! görünen tek kullanımlık kodla kendi anahtarını alır; akış adreslerinin her biri o
//! TV'ye özel imzalıdır, yani anahtar başka adres için vekil olarak kullanılamaz.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::extract::{ConnectInfo, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures::future::BoxFuture;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Semaphore;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::models::{EpisodeItem, MediaItem};
use crate::proxy::{is_public_http_url, same_secret, Access, ProxyTarget, StreamProxy, UrlSigner};

/// Telin sürümü (`/ev/kim`); uyumsuz değişiklikte artar.
const SURUM: u32 = 1;
/// TV'ler yalnız bu portu tarar; öbür yerel kapıların aralıklarının dışında.
pub const PORT: u16 = 47330;
const DOSYA: &str = "kopru.json";
const KOD_HANE: u32 = 6;
/// Ekran bu kadar süre ses vermezse kapanmış sayılır (arka planda sayaçlar yavaşlar).
const EKRAN_OMRU: Duration = Duration::from_secs(90);
/// Yanlış kod bu kadar süre sonra unutulur.
const YANLIS_OMRU: Duration = Duration::from_secs(60 * 60);
/// Bir saatte bütün cihazlardan en çok bu kadar yanlış kod; aşılınca kimse eşleşemez.
const EN_COK_TOPLAM_DENEME: usize = 30;
/// Başkası beklerken eşlemeyi bitirmeyen cihaz bu kadar süre sırasını verir.
const SIRA_VERME: Duration = Duration::from_secs(30);
/// Bir TV'nin aynı anda açık tutabileceği video/altyazı ve afiş istekleri.
const TV_AKIS: usize = 12;
const TV_AFIS: usize = 24;
const EN_COK_TV: usize = 10;
const EN_COK_DENEME: u32 = 5;
const DAKIKA: Duration = Duration::from_secs(60);
const KILIT_EN_COK: Duration = Duration::from_secs(15 * 60);
const KUCUK_GOVDE: usize = 4 * 1024;
const CAGRI_GOVDE: usize = 512 * 1024;
const EN_UZUN_SORGU: usize = 200;
const TOPLAM_CAGRI: usize = 12;
/// Tarayıcıda eşlenen cihaz bu kadar süre uğramazsa bağlantısı düşer.
const SAYFA_OMRU_MS: u64 = 60 * 24 * 60 * 60 * 1000;
/// Son görülme zamanı diske en çok bu sıklıkta yazılır.
const GORULME_YAZ_MS: u64 = 60 * 60 * 1000;

/// Süre ve hız sınırları; testler kısaltır.
#[derive(Clone)]
struct Sinirlar {
    adres: Ipv4Addr,
    port: u16,
    kod_omru: Duration,
    kilit: Duration,
    govde: Duration,
    baslik: Duration,
    sira: Duration,
    komut: Duration,
    akis_komutu: Duration,
    tv_cagri: u32,
    tv_eszamanli: usize,
    kim: u32,
    basla: u32,
    bitir: u32,
    yanlis_anahtar: u32,
    baglanti: usize,
    ip_baglanti: usize,
}

impl Default for Sinirlar {
    fn default() -> Self {
        Self {
            adres: Ipv4Addr::UNSPECIFIED,
            port: PORT,
            kod_omru: Duration::from_secs(120),
            kilit: DAKIKA,
            govde: Duration::from_secs(10),
            baslik: Duration::from_secs(15),
            sira: Duration::from_secs(10),
            komut: Duration::from_secs(45),
            akis_komutu: Duration::from_secs(90),
            tv_cagri: 120,
            tv_eszamanli: 6,
            kim: 120,
            basla: 6,
            bitir: 20,
            yanlis_anahtar: 20,
            baglanti: 128,
            ip_baglanti: 32,
        }
    }
}

/// TV'nin çağırabildiği komutların tamamı; hepsi salt okunur.
#[derive(Debug, Clone)]
pub enum Cagri {
    Saglayicilar,
    Populer {
        force_refresh: bool,
    },
    Ara {
        query: String,
    },
    Ayrinti {
        item: MediaItem,
    },
    FilmAkisi {
        item: MediaItem,
        force_refresh: bool,
    },
    BolumAkisi {
        series: MediaItem,
        episode: EpisodeItem,
        force_refresh: bool,
    },
    CanliKanallar {
        force_refresh: bool,
    },
}

pub type Calistir =
    Arc<dyn Fn(Cagri) -> BoxFuture<'static, Result<Value, String>> + Send + Sync + 'static>;
pub type Bildir = Arc<dyn Fn() + Send + Sync + 'static>;
/// Ön yüzün dosyası ("assets/x.js"); yoksa `None`, yerine başka dosya verilmez.
/// Yalnız [`dosya_adi`]nden geçen adlarla çağrılır.
pub type Dosyalar = Arc<dyn Fn(&str) -> Option<Vec<u8>> + Send + Sync + 'static>;

// ---------------------------------------------------------------------------
// Hatalar

#[derive(Debug)]
struct Hata {
    durum: StatusCode,
    kod: &'static str,
    mesaj: String,
    tekrar_sn: Option<u64>,
    kalan_deneme: Option<u32>,
}

impl Hata {
    fn new(durum: StatusCode, kod: &'static str, mesaj: impl Into<String>) -> Self {
        Self {
            durum,
            kod,
            mesaj: mesaj.into(),
            tekrar_sn: None,
            kalan_deneme: None,
        }
    }

    fn bekle(mut self, sure: Duration) -> Self {
        self.tekrar_sn = Some(yukari_sn(sure).max(1));
        self
    }

    fn gecersiz() -> Self {
        Self::new(
            StatusCode::BAD_REQUEST,
            "gecersiz_istek",
            "İstek anlaşılamadı.",
        )
    }

    fn cok_istek(sure: Duration) -> Self {
        Self::new(
            StatusCode::TOO_MANY_REQUESTS,
            "cok_istek",
            "Çok fazla istek geldi. Biraz bekle.",
        )
        .bekle(sure)
    }

    fn anahtar() -> Self {
        Self::new(
            StatusCode::UNAUTHORIZED,
            "anahtar_gecersiz",
            "Bu cihaz bağlı değil. Yeniden eşle.",
        )
    }

    fn esleme_yok() -> Self {
        Self::new(
            StatusCode::NOT_FOUND,
            "esleme_yok",
            "Eşleme bulunamadı. Yeniden başlat.",
        )
    }

    fn ic(mesaj: impl Into<String>) -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "ic_hata", mesaj)
    }

    fn kapali() -> Self {
        Self::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "kopru_kapali",
            "Köprü kapatıldı.",
        )
    }
}

impl IntoResponse for Hata {
    fn into_response(self) -> Response {
        let mut hata = json!({"kod": self.kod, "mesaj": self.mesaj});
        if let Some(sn) = self.tekrar_sn {
            hata["tekrarSn"] = sn.into();
        }
        if let Some(n) = self.kalan_deneme {
            hata["kalanDeneme"] = n.into();
        }
        let mut resp = (self.durum, Json(json!({ "hata": hata }))).into_response();
        if let Some(sn) = self.tekrar_sn {
            resp.headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from(sn));
        }
        gomulmez(resp)
    }
}

fn yukari_sn(sure: Duration) -> u64 {
    sure.as_secs() + u64::from(sure.subsec_nanos() > 0)
}

// ---------------------------------------------------------------------------
// Özet ve imza

type Ozet = [u8; 32];

/// SHA-256, uygulamanın TLS kitaplığındaki ring uygulamasıyla (ek bağımlılık yok).
fn sha256(parcalar: &[&[u8]]) -> Ozet {
    use tokio_rustls::rustls::crypto::ring::cipher_suite::TLS13_AES_128_GCM_SHA256;
    let mut h = TLS13_AES_128_GCM_SHA256
        .tls13()
        .expect("TLS 1.3 takımı")
        .common
        .hash_provider
        .start();
    for p in parcalar {
        h.update(p);
    }
    let mut ozet = [0u8; 32];
    ozet.copy_from_slice(h.finish().as_ref());
    ozet
}

/// HMAC-SHA256 (RFC 2104), 32 baytlık anahtarla.
fn hmac(anahtar: &Ozet, parcalar: &[&[u8]]) -> Ozet {
    let dolgu = |x: u8| {
        let mut blok = [x; 64];
        for (b, k) in blok.iter_mut().zip(anahtar) {
            *b ^= k;
        }
        blok
    };
    let (ic_dolgu, dis_dolgu) = (dolgu(0x36), dolgu(0x5c));
    let mut ic: Vec<&[u8]> = vec![&ic_dolgu];
    ic.extend_from_slice(parcalar);
    sha256(&[&dis_dolgu, &sha256(&ic)])
}

/// Adresin her alanı uzunluğuyla birlikte imzalanır: alanlar birbirine kaydırılamaz.
fn adres_imzasi(imza: &Ozet, a: &ProxyTarget) -> String {
    let alanlar = [
        a.route.as_str(),
        a.url.as_str(),
        a.referer.as_deref().unwrap_or(""),
        a.user_agent.as_deref().unwrap_or(""),
    ];
    let uzunluklar = alanlar.map(|x| (x.len() as u64).to_be_bytes());
    let mut parcalar: Vec<&[u8]> = Vec::with_capacity(8);
    for (x, n) in alanlar.iter().zip(&uzunluklar) {
        parcalar.push(n);
        parcalar.push(x.as_bytes());
    }
    hex::encode(&hmac(imza, &parcalar)[..16])
}

fn rastgele<const N: usize>() -> Result<[u8; N], String> {
    let mut b = [0u8; N];
    getrandom::getrandom(&mut b).map_err(|e| format!("rastgele sayı üretilemedi: {e}"))?;
    Ok(b)
}

/// Yansız 6 haneli kod.
fn yeni_kod() -> Result<String, String> {
    let sinir = 10u32.pow(KOD_HANE);
    loop {
        let n = u32::from_le_bytes(rastgele::<4>()?);
        if n < u32::MAX - u32::MAX % sinir {
            return Ok(format!("{:06}", n % sinir));
        }
    }
}

fn simdi_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_default()
}

// ---------------------------------------------------------------------------
// Durum

/// Diskteki TV kaydı: anahtarın kendisi değil özeti durur. `imza` yalnız akış
/// adreslerini imzalar, onunla komut çağrılamaz.
#[derive(Clone, Serialize, Deserialize)]
struct TvKaydi {
    id: String,
    ad: String,
    ozet: String,
    imza: String,
    eklendi: u64,
    son_gorulme: u64,
    /// Köprünün tarayıcı sayfasında eşlendiyse köprünün o andaki adresi; anahtar yalnız orada geçer.
    /// O adres sonradan başka bir cihaza verilirse tarayıcı kayıtlı anahtarı ona okutur.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sayfa: Option<IpAddr>,
}

impl TvKaydi {
    /// `yerel`: bağlantının bizdeki gerçek adresi; `Host`u istemci istediği gibi yazabilir.
    fn burada_gecer(&self, yerel: IpAddr) -> bool {
        self.sayfa.is_none_or(|ip| ip == yerel)
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Kayit {
    #[serde(default)]
    acik: bool,
    #[serde(default)]
    tvler: Vec<TvKaydi>,
}

struct Tv {
    kayit: TvKaydi,
    ozet: Ozet,
    imza: Ozet,
    /// TV kaldırılınca ya da köprü kapanınca süren istek ve akışları keser.
    son: CancellationToken,
    yer: Arc<Semaphore>,
    akis: Arc<Semaphore>,
    afis: Arc<Semaphore>,
    hiz: Sayac,
}

impl Tv {
    fn new(kayit: TvKaydi, sinir: &Sinirlar) -> Option<Self> {
        let coz = |s: &str| hex::decode(s).ok().and_then(|b| Ozet::try_from(b).ok());
        Some(Self {
            ozet: coz(&kayit.ozet)?,
            imza: coz(&kayit.imza)?,
            kayit,
            son: CancellationToken::new(),
            yer: Arc::new(Semaphore::new(sinir.tv_eszamanli)),
            akis: Arc::new(Semaphore::new(TV_AKIS)),
            afis: Arc::new(Semaphore::new(TV_AFIS)),
            hiz: Sayac::default(),
        })
    }
}

struct Esleme {
    istek: String,
    kod: String,
    ad: String,
    ip: IpAddr,
    bitis: Instant,
    /// Bu sürerken başka bir TV geri çevrildi.
    bekleyen: bool,
}

/// Bir cihazın yanlış kodları. Eşleme bitse, iptal edilse ya da yeniden başlasa da durur.
#[derive(Default)]
struct Yanlis {
    /// Son kilitten bu yana.
    adet: u32,
    zamanlar: Vec<Instant>,
    kilit_bitis: Option<Instant>,
    /// Kaç kez kilitlendi; süre bununla katlanır.
    kilit_sayisi: u32,
}

/// Bir dakikalık pencerede sayaç.
#[derive(Default)]
struct Sayac {
    bas: Option<Instant>,
    adet: u32,
}

impl Sayac {
    /// Sınır aşıldıysa pencerenin bitmesine kalan süre.
    fn say(&mut self, sinir: u32) -> Result<(), Duration> {
        let gecen = self.bas.map(|b| b.elapsed()).filter(|g| *g < DAKIKA);
        let Some(gecen) = gecen else {
            self.bas = Some(Instant::now());
            self.adet = 1;
            return Ok(());
        };
        if self.adet >= sinir {
            return Err(DAKIKA - gecen);
        }
        self.adet += 1;
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Is {
    Kim,
    /// `Origin` taşımayan `kim`: başka bir sitenin sayfası da `no-cors` ile yollayabilir.
    KimKaynaksiz,
    Tani,
    Basla,
    Bitir,
    YanlisAnahtar,
}

#[derive(Default)]
struct Durum {
    acik: bool,
    tvler: Vec<Tv>,
    esleme: Option<Esleme>,
    /// Televizyonlar ekranı bu ana kadar açık sayılır; yalnız o sırada eşleşilir.
    ekran_bitis: Option<Instant>,
    yanlislar: HashMap<IpAddr, Yanlis>,
    /// Eşlemeyi bitirmeden uzatan cihaz ve ne zamana kadar bekleyeceği.
    sira_veren: Option<(IpAddr, Instant)>,
    sayaclar: HashMap<(IpAddr, Is), Sayac>,
    hata: Option<String>,
    calisiyor: bool,
}

impl Durum {
    fn say(&mut self, ip: IpAddr, is: Is, sinir: u32) -> Result<(), Hata> {
        if self.sayaclar.len() > 512 {
            self.sayaclar
                .retain(|_, s| s.bas.is_some_and(|b| b.elapsed() < DAKIKA));
        }
        self.sayaclar
            .entry((ip, is))
            .or_default()
            .say(sinir)
            .map_err(Hata::cok_istek)
    }

    fn bayatlari_at(&mut self) {
        let simdi = simdi_ms();
        self.tvler.retain(|t| {
            t.kayit.sayfa.is_none() || simdi.saturating_sub(t.kayit.son_gorulme) < SAYFA_OMRU_MS
        });
    }

    /// Kalan deneme hakkı; kilitliyse ne kadar süreceği.
    fn hak(&mut self, ip: IpAddr, simdi: Instant) -> Result<u32, Duration> {
        let taze = |t: &Instant| simdi.saturating_duration_since(*t) < YANLIS_OMRU;
        self.yanlislar.retain(|_, y| {
            y.zamanlar.retain(taze);
            !y.zamanlar.is_empty() || y.kilit_bitis.is_some_and(|b| b > simdi)
        });
        let hepsi: Vec<Instant> = self
            .yanlislar
            .values()
            .flat_map(|y| y.zamanlar.iter().copied())
            .collect();
        if hepsi.len() >= EN_COK_TOPLAM_DENEME {
            // Kapanmaz, yavaşlar: tek cihaz çok adresle eşlemeyi herkese kapatamasın.
            let acilis = hepsi.iter().max().map_or(simdi, |son| *son + DAKIKA);
            if acilis > simdi {
                return Err(acilis - simdi);
            }
        }
        let Some(y) = self.yanlislar.get(&ip) else {
            return Ok(EN_COK_DENEME);
        };
        match y.kilit_bitis.filter(|b| *b > simdi) {
            Some(b) => Err(b - simdi),
            None => Ok(EN_COK_DENEME.saturating_sub(y.adet)),
        }
    }

    /// Yanlış kodu yazar. Hak bittiyse kilitler ve süresini verir.
    fn yanlis_kod(&mut self, ip: IpAddr, simdi: Instant, kilit: Duration) -> Result<u32, Duration> {
        let y = self.yanlislar.entry(ip).or_default();
        y.zamanlar.push(simdi);
        y.adet += 1;
        if y.adet >= EN_COK_DENEME {
            let sure = (kilit * 2u32.pow(y.kilit_sayisi.min(8))).min(KILIT_EN_COK);
            y.adet = 0;
            y.kilit_sayisi += 1;
            y.kilit_bitis = Some(simdi + sure);
        }
        self.hak(ip, simdi)
    }

    /// Eşleme sonuçsuz kalktı; bekleyen varsa sıra ona geçer.
    fn eslemeyi_birak(&mut self, simdi: Instant) {
        if let Some(e) = self.esleme.take().filter(|e| e.bekleyen) {
            self.sira_veren = Some((e.ip, simdi.min(e.bitis) + SIRA_VERME));
        }
    }
}

/// Dinleyen sunucu.
struct Kapi {
    son: CancellationToken,
    is: JoinHandle<()>,
    port: u16,
}

struct Ic {
    sinir: Sinirlar,
    dosya: Option<PathBuf>,
    proxy: StreamProxy,
    calistir: Calistir,
    bildir: Bildir,
    dosyalar: Dosyalar,
    durum: Mutex<Durum>,
    kapi: tokio::sync::Mutex<Option<Kapi>>,
    toplam_yer: Semaphore,
}

#[derive(Clone)]
pub struct Kopru(Arc<Ic>);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BekleyenKod {
    pub kod: String,
    pub ad: String,
    pub kalan_sn: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BagliTv {
    pub id: String,
    pub ad: String,
    pub eklendi: u64,
    pub son_gorulme: u64,
}

/// Ayarlar ekranının gördüğü.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KopruDurumu {
    pub acik: bool,
    pub calisiyor: bool,
    pub adres: Option<String>,
    pub kod: Option<BekleyenKod>,
    pub tvler: Vec<BagliTv>,
    pub hata: Option<String>,
}

impl Ic {
    fn kilitle(&self) -> MutexGuard<'_, Durum> {
        self.durum.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Yarım dosya kalmasın diye önce yanına yazılır.
    fn kaydet(&self, d: &Durum) -> Result<(), String> {
        let Some(dosya) = &self.dosya else {
            return Ok(());
        };
        let kayit = Kayit {
            acik: d.acik,
            tvler: d.tvler.iter().map(|t| t.kayit.clone()).collect(),
        };
        let yaz = || -> std::io::Result<()> {
            if let Some(klasor) = dosya.parent() {
                std::fs::create_dir_all(klasor)?;
            }
            let gecici = dosya.with_extension("json.yeni");
            std::fs::write(&gecici, serde_json::to_vec(&kayit)?)?;
            std::fs::rename(&gecici, dosya)
        };
        yaz().map_err(|e| format!("Köprü ayarı kaydedilemedi: {e}"))
    }
}

impl Kopru {
    pub fn new(
        proxy: StreamProxy,
        klasor: Option<PathBuf>,
        calistir: Calistir,
        bildir: Bildir,
        dosyalar: Dosyalar,
    ) -> Self {
        let sinir = Sinirlar::default();
        Self::kur(proxy, klasor, calistir, bildir, dosyalar, sinir)
    }

    fn kur(
        proxy: StreamProxy,
        klasor: Option<PathBuf>,
        calistir: Calistir,
        bildir: Bildir,
        dosyalar: Dosyalar,
        sinir: Sinirlar,
    ) -> Self {
        let dosya = klasor.map(|k| k.join(DOSYA));
        // Okunamayan dosya "kapalı, TV yok" sayılır.
        let kayit: Kayit = dosya
            .as_ref()
            .and_then(|d| std::fs::read(d).ok())
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let durum = Durum {
            acik: kayit.acik,
            tvler: kayit
                .tvler
                .into_iter()
                .filter_map(|t| Tv::new(t, &sinir))
                .collect(),
            ..Default::default()
        };
        Self(Arc::new(Ic {
            sinir,
            dosya,
            proxy,
            calistir,
            bildir,
            dosyalar,
            durum: Mutex::new(durum),
            kapi: Default::default(),
            toplam_yer: Semaphore::new(TOPLAM_CAGRI),
        }))
    }

    /// Uygulama açılışı: kullanıcı köprüyü açık bıraktıysa dinlemeye başlar.
    pub async fn baslat(&self) {
        let mut kapi = self.0.kapi.lock().await;
        if self.0.kilitle().acik && kapi.is_none() {
            let _ = self.ac(&mut kapi).await;
            (self.0.bildir)();
        }
    }

    pub async fn ayarla(&self, acik: bool) -> Result<(), String> {
        let mut kapi = self.0.kapi.lock().await;
        let sonuc = if acik {
            if kapi.is_none() {
                self.ac(&mut kapi).await?;
            }
            let kayit = {
                let mut d = self.0.kilitle();
                d.acik = true;
                self.0.kaydet(&d)
            };
            if kayit.is_err() {
                self.kapat(&mut kapi).await;
                self.0.kilitle().acik = false;
            }
            kayit
        } else {
            self.kapat(&mut kapi).await;
            let mut d = self.0.kilitle();
            d.acik = false;
            d.hata = None;
            self.0.kaydet(&d)
        };
        (self.0.bildir)();
        sonuc
    }

    async fn ac(&self, kapi: &mut Option<Kapi>) -> Result<(), String> {
        let dinle = async {
            let dinleyici =
                tokio::net::TcpListener::bind((self.0.sinir.adres, self.0.sinir.port)).await?;
            let port = dinleyici.local_addr()?.port();
            Ok::<_, std::io::Error>((dinleyici, port))
        };
        let (dinleyici, port) = match dinle.await {
            Ok(v) => v,
            Err(e) => {
                let mesaj = if e.kind() == std::io::ErrorKind::AddrInUse {
                    format!(
                        "{} numaralı port başka bir uygulamada açık.",
                        self.0.sinir.port
                    )
                } else {
                    format!("Köprü açılamadı: {e}")
                };
                self.0.kilitle().hata = Some(mesaj.clone());
                return Err(mesaj);
            }
        };
        let son = CancellationToken::new();
        let app = yollar(Kosu {
            ic: Arc::clone(&self.0),
            son: son.clone(),
            port,
        });
        let is = tokio::spawn(kabul_et(dinleyici, app, son.clone(), self.0.sinir.clone()));
        *kapi = Some(Kapi { son, is, port });
        let mut d = self.0.kilitle();
        d.calisiyor = true;
        d.hata = None;
        Ok(())
    }

    async fn kapat(&self, kapi: &mut Option<Kapi>) {
        {
            let mut d = self.0.kilitle();
            d.calisiyor = false;
            d.esleme = None;
            d.yanlislar.clear();
            d.sira_veren = None;
            d.sayaclar.clear();
            for tv in &mut d.tvler {
                std::mem::take(&mut tv.son).cancel();
            }
        }
        if let Some(k) = kapi.take() {
            k.son.cancel();
            // Dinleyici hemen kapanır; takılı bir bağlantı kapatmayı bekletmesin.
            let _ = tokio::time::timeout(Duration::from_secs(2), k.is).await;
        }
    }

    pub fn durum(&self) -> KopruDurumu {
        let port = match self.0.kapi.try_lock() {
            Ok(k) => k.as_ref().map(|k| k.port),
            Err(_) => None,
        }
        .unwrap_or(self.0.sinir.port);
        let d = self.0.kilitle();
        let adres = d
            .calisiyor
            .then(|| crate::transfer::lan_ipv4().ok())
            .flatten()
            .map(|ip| format!("{ip}:{port}"));
        KopruDurumu {
            acik: d.acik,
            calisiyor: d.calisiyor,
            adres,
            kod: d.esleme.as_ref().and_then(|e| {
                let kalan = e.bitis.saturating_duration_since(Instant::now());
                (!kalan.is_zero()).then(|| BekleyenKod {
                    kod: e.kod.clone(),
                    ad: e.ad.clone(),
                    kalan_sn: yukari_sn(kalan),
                })
            }),
            tvler: d
                .tvler
                .iter()
                .map(|t| BagliTv {
                    id: t.kayit.id.clone(),
                    ad: t.kayit.ad.clone(),
                    eklendi: t.kayit.eklendi,
                    son_gorulme: t.kayit.son_gorulme,
                })
                .collect(),
            hata: d.hata.clone(),
        }
    }

    /// Televizyonlar ekranı açık mı? Açıkken [`EKRAN_OMRU`] dolmadan yinelenmelidir.
    pub fn ekran(&self, acik: bool) {
        self.0.kilitle().ekran_bitis = acik.then(|| Instant::now() + EKRAN_OMRU);
    }

    pub fn kod_iptal(&self) {
        self.0.kilitle().eslemeyi_birak(Instant::now());
        (self.0.bildir)();
    }

    /// TV'nin anahtarı ve adresleri hemen ölür, süren akışı kesilir.
    pub fn tv_kaldir(&self, id: &str) -> Result<(), String> {
        let sonuc = {
            let mut d = self.0.kilitle();
            let Some(i) = d.tvler.iter().position(|t| t.kayit.id == id) else {
                return Ok(());
            };
            d.tvler.remove(i).son.cancel();
            self.0.kaydet(&d)
        };
        (self.0.bildir)();
        sonuc
    }
}

impl UrlSigner for Ic {
    fn sign(&self, tv: &str, target: &ProxyTarget) -> String {
        let imza = self
            .kilitle()
            .tvler
            .iter()
            .find(|t| t.kayit.id == tv)
            .map(|t| t.imza);
        imza.map(|i| format!("{tv}.{}", adres_imzasi(&i, target)))
            .unwrap_or_default()
    }

    fn verify(&self, key: &str, target: &ProxyTarget) -> Option<Access> {
        let (tv, imza) = key.split_once('.')?;
        let (anahtar, erisim) = {
            let d = self.kilitle();
            let t = d.tvler.iter().find(|t| t.kayit.id == tv)?;
            let yer = if target.route == "img" {
                &t.afis
            } else {
                &t.akis
            };
            let erisim = Access {
                ended: t.son.clone(),
                slots: yer.clone(),
            };
            (t.imza, erisim)
        };
        same_secret(imza.as_bytes(), adres_imzasi(&anahtar, target).as_bytes()).then_some(erisim)
    }
}

// ---------------------------------------------------------------------------
// HTTP

/// Köprünün bir açılışı; kapatılınca `son` iptal olur.
#[derive(Clone)]
struct Kosu {
    ic: Arc<Ic>,
    son: CancellationToken,
    port: u16,
}

/// Bağlantının bizdeki ucu; TV'nin gerçekten bağlandığı adres.
#[derive(Clone, Copy)]
struct YerelUc(SocketAddr);

/// Yarım ya da boşta bekleyen bağlantı açık kalmaz, sayıları sınırlıdır
/// (`axum::serve` bunların ikisini de yapamıyor). Başka ağdan gelen hiç dinlenmez.
async fn kabul_et(
    dinleyici: tokio::net::TcpListener,
    app: Router,
    son: CancellationToken,
    sinir: Sinirlar,
) {
    use hyper_util::rt::{TokioIo, TokioTimer};
    let toplam = Arc::new(Semaphore::new(sinir.baglanti));
    let mut cihazlar: HashMap<IpAddr, Arc<Semaphore>> = HashMap::new();
    let mut isler = tokio::task::JoinSet::new();
    loop {
        let (baglanti, uzak) = tokio::select! {
            _ = son.cancelled() => break,
            // Biten bağlantıların kaydı birikmesin.
            Some(_) = isler.join_next() => continue,
            gelen = dinleyici.accept() => match gelen {
                Ok(v) => v,
                Err(_) => {
                    // Dosya sınırı gibi geçici bir hata döngüyü boşa çevirmesin.
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    continue;
                }
            },
        };
        let Ok(yerel) = baglanti.local_addr() else {
            continue;
        };
        if !ayni_ag(yerel.ip(), uzak.ip()) {
            continue;
        }
        cihazlar.retain(|_, s| s.available_permits() < sinir.ip_baglanti);
        let cihaz = cihazlar
            .entry(uzak.ip())
            .or_insert_with(|| Arc::new(Semaphore::new(sinir.ip_baglanti)));
        let (Ok(a), Ok(b)) = (
            cihaz.clone().try_acquire_owned(),
            toplam.clone().try_acquire_owned(),
        ) else {
            continue;
        };
        let servis = app
            .clone()
            .layer(axum::Extension(ConnectInfo(uzak)))
            .layer(axum::Extension(YerelUc(yerel)));
        let (bitis, sure) = (son.clone(), sinir.baslik);
        isler.spawn(async move {
            let _yer = (a, b);
            let calis = hyper::server::conn::http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(sure)
                .serve_connection(
                    TokioIo::new(baglanti),
                    hyper_util::service::TowerToHyperService::new(servis),
                );
            tokio::pin!(calis);
            tokio::select! {
                _ = calis.as_mut() => return,
                _ = bitis.cancelled() => calis.as_mut().graceful_shutdown(),
            }
            let _ = calis.await;
        });
    }
    drop(dinleyici);
    while isler.join_next().await.is_some() {}
}

/// Bağlanan, bağlandığı ağ arayüzünün alt ağında mı? Mobil hattın operatör ağı da
/// 10.x olabilir; adresin "yerel" görünmesi yetmez.
fn ayni_ag(yerel: IpAddr, uzak: IpAddr) -> bool {
    let (IpAddr::V4(yerel), IpAddr::V4(uzak)) = (yerel, uzak) else {
        return false;
    };
    if yerel.is_loopback() || yerel == uzak {
        return true;
    }
    let maske = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .find_map(|a| match a.addr {
            if_addrs::IfAddr::V4(v) if v.ip == yerel => Some(v.netmask),
            _ => None,
        })
        .unwrap_or(Ipv4Addr::new(255, 255, 255, 0));
    alt_agda(yerel, uzak, maske)
}

fn alt_agda(yerel: Ipv4Addr, uzak: Ipv4Addr, maske: Ipv4Addr) -> bool {
    let m = u32::from(maske);
    yerel_ip(yerel) && yerel_ip(uzak) && u32::from(yerel) & m == u32::from(uzak) & m
}

fn yollar(kosu: Kosu) -> Router {
    let imzalayan: Arc<dyn UrlSigner> = kosu.ic.clone();
    let akis = kosu
        .ic
        .proxy
        .signed_router(imzalayan)
        .layer(axum::middleware::from_fn(betiksiz));
    let ev = Router::new()
        .route("/ev/kim", get(kim).post(kim))
        .route("/ev/tani", post(tani))
        .route("/ev/esle/basla", post(esle_basla))
        .route("/ev/esle/bitir", post(esle_bitir))
        .route("/ev/esle/iptal", post(esle_iptal))
        .route("/ev/durum", get(baglanti))
        .route("/ev/ayril", post(ayril))
        .route("/ev/cagir", post(cagir))
        .method_not_allowed_fallback(|| async {
            Hata::new(
                StatusCode::METHOD_NOT_ALLOWED,
                "yontem_yanlis",
                "Bu uç bu yöntemi kabul etmiyor.",
            )
        })
        .layer(axum::middleware::from_fn(ev_cors))
        .with_state(kosu.clone());
    ev.merge(akis)
        .fallback_service(axum::routing::any(sayfa).with_state(kosu.clone()))
        .layer(axum::middleware::from_fn_with_state(kosu, kapi_denetimi))
}

/// 10.x, 172.16.x, 192.168.x, 169.254.x ve bu cihazın kendisi.
fn yerel_ip(ip: Ipv4Addr) -> bool {
    ip.is_private() || ip.is_loopback() || ip.is_link_local()
}

/// `Host` yerel bir IPv4 adresi ve bizim portumuz mu? Alan adı hiç kabul edilmez:
/// DNS rebinding bir sayfayı ancak kendi alan adıyla buraya getirebilir.
fn host_uygun(headers: &HeaderMap, port: u16) -> Option<SocketAddr> {
    let mut hepsi = headers.get_all(header::HOST).iter();
    let host: SocketAddr = hepsi.next()?.to_str().ok()?.parse().ok()?;
    let yerel = matches!(host.ip(), IpAddr::V4(ip) if yerel_ip(ip));
    (hepsi.next().is_none() && yerel && host.port() == port).then_some(host)
}

/// Her istekte ilk çalışan: köprü açık mı, istek yerel ağdan mı, Host doğru mu.
async fn kapi_denetimi(State(kosu): State<Kosu>, mut req: Request, next: Next) -> Response {
    let uzak = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|c| c.0.ip());
    let Some(ip) = uzak.filter(|ip| matches!(ip, IpAddr::V4(v4) if yerel_ip(*v4))) else {
        return Hata::new(
            StatusCode::FORBIDDEN,
            "ag_disi",
            "Köprü yalnız yerel ağdan kullanılır.",
        )
        .into_response();
    };
    let Some(host) = host_uygun(req.headers(), kosu.port) else {
        return Hata::new(
            StatusCode::FORBIDDEN,
            "gecersiz_host",
            "Köprüye IP adresiyle bağlan.",
        )
        .into_response();
    };
    let yerel = req
        .extensions()
        .get::<YerelUc>()
        .map_or(host.ip(), |u| u.0.ip());
    req.extensions_mut().insert(Istemci { ip, host, yerel });
    tokio::select! {
        biased;
        _ = kosu.son.cancelled() => izinli_kaynak(Hata::kapali().into_response()),
        resp = next.run(req) => resp,
    }
}

#[derive(Clone, Copy)]
struct Istemci {
    ip: IpAddr,
    host: SocketAddr,
    /// Bağlantının bizdeki gerçek adresi.
    yerel: IpAddr,
}

/// Başka bir site yanıtı `<img>` ya da `no-cors` ile okuyup evde köprü olduğunu anlayamasın.
/// CORS ile sorulan isteği (TV paketi) etkilemez.
fn gomulmez(mut resp: Response) -> Response {
    resp.headers_mut().insert(
        header::HeaderName::from_static("cross-origin-resource-policy"),
        HeaderValue::from_static("same-origin"),
    );
    resp
}

fn izinli_kaynak(mut resp: Response) -> Response {
    let h = resp.headers_mut();
    h.insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("*"),
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    gomulmez(resp)
}

/// İstek köprünün kendi verdiği sayfadan mı? `host`, [`host_uygun`]un kabul ettiği
/// yerel IP ve bizim portumuzdur; kaynak ona harfi harfine eşit olmalıdır.
fn kendi_sayfamiz(h: &HeaderMap, host: SocketAddr) -> bool {
    let mut kaynak = h.get_all(header::ORIGIN).iter();
    kaynak
        .next()
        .is_some_and(|o| o.as_bytes() == format!("http://{host}").as_bytes())
        && kaynak.next().is_none()
}

/// Samsung ya da LG TV mi? Tarayıcıdaki bir sayfa User-Agent'ı değiştiremez.
fn samsung_lg(h: &HeaderMap) -> bool {
    h.get(header::USER_AGENT)
        .and_then(|u| u.to_str().ok())
        .is_some_and(|u| ["Tizen", "Web0S", "webOS"].iter().any(|ad| u.contains(ad)))
}

/// TV paketinin kaynağı `null` ya da `file://` olur; yetki kaynağa değil anahtara bakar.
/// Başka bir web sitesinin sayfası ise köprüyü göremesin, eşleme başlatamasın.
fn web_sayfasi(h: &HeaderMap, host: SocketAddr) -> bool {
    let mut kaynak = h.get_all(header::ORIGIN).iter().peekable();
    if kaynak.peek().is_none() || kendi_sayfamiz(h, host) {
        return false;
    }
    // Korumalı iframe'deki sayfa da `null` gönderir.
    !samsung_lg(h)
        || kaynak.any(|o| {
            let o = o.as_bytes().to_ascii_lowercase();
            o.starts_with(b"http://") || o.starts_with(b"https://")
        })
}

fn kaynak_yasak() -> Hata {
    Hata::new(
        StatusCode::FORBIDDEN,
        "kaynak_yasak",
        "Köprü başka web sayfalarından kullanılamaz.",
    )
}

async fn ev_cors(req: Request, next: Next) -> Response {
    match istemci(&req) {
        Ok(ist) if web_sayfasi(req.headers(), ist.host) => return kaynak_yasak().into_response(),
        Ok(_) => {}
        Err(e) => return e.into_response(),
    }
    if req.method() != Method::OPTIONS {
        return izinli_kaynak(next.run(req).await);
    }
    let mut resp = izinli_kaynak(StatusCode::NO_CONTENT.into_response());
    let h = resp.headers_mut();
    h.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, POST, OPTIONS"),
    );
    // `*`, Authorization'ı kapsamaz.
    h.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("Authorization, Content-Type"),
    );
    h.insert(
        header::ACCESS_CONTROL_MAX_AGE,
        HeaderValue::from_static("600"),
    );
    resp
}

fn istemci(req: &Request) -> Result<Istemci, Hata> {
    req.extensions()
        .get::<Istemci>()
        .copied()
        .ok_or_else(Hata::gecersiz)
}

/// JSON gövdesini boyut ve süre sınırıyla okur.
async fn govde<T: DeserializeOwned>(req: Request, sinir: usize, sure: Duration) -> Result<T, Hata> {
    let json_mu = req
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("application/json"));
    if !json_mu {
        return Err(Hata::new(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "govde_turu",
            "Gövde JSON olmalı.",
        ));
    }
    let buyuk = || {
        Hata::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "govde_buyuk",
            "İstek çok büyük.",
        )
    };
    let bildirilen = req
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    if bildirilen.is_some_and(|n| n > sinir as u64) {
        return Err(buyuk());
    }
    let oku = async {
        use futures::StreamExt;
        let mut akis = req.into_body().into_data_stream();
        let mut hepsi = Vec::new();
        while let Some(parca) = akis.next().await {
            let parca = parca.map_err(|_| Hata::gecersiz())?;
            if hepsi.len() + parca.len() > sinir {
                return Err(buyuk());
            }
            hepsi.extend_from_slice(&parca);
        }
        Ok(hepsi)
    };
    let bayt = tokio::time::timeout(sure, oku).await.map_err(|_| {
        Hata::new(
            StatusCode::REQUEST_TIMEOUT,
            "govde_zaman_asimi",
            "İstek yarım kaldı.",
        )
    })??;
    serde_json::from_slice(&bayt).map_err(|_| Hata::gecersiz())
}

async fn kim(State(k): State<Kosu>, req: Request) -> Result<Json<Value>, Hata> {
    let ist = istemci(&req)?;
    // Başka bir site kaynaksız istekleri tüketse de köprünün sayfası (POST) ve TV paketi sorabilsin.
    let is = if req.headers().contains_key(header::ORIGIN) {
        Is::Kim
    } else {
        Is::KimKaynaksiz
    };
    k.ic.kilitle().say(ist.ip, is, k.ic.sinir.kim)?;
    let ad = if cfg!(mobile) {
        "Telefon"
    } else {
        "Bilgisayar"
    };
    Ok(Json(
        json!({"urun": "ozgurceizle", "surum": SURUM, "ad": ad}),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TaniIstegi {
    tv_id: String,
    sayi: String,
}

/// Köprü, TV'nin anahtarını bildiğini anahtarı görmeden kanıtlar; TV anahtarını ancak
/// bundan sonra yollar. Kanıta bağlantının bizdeki adresi girer: araya giren bir cihaz
/// soruyu gerçek köprüye iletse de gelen kanıt kendi adresini tutmaz.
async fn tani(State(k): State<Kosu>, req: Request) -> Result<Json<Value>, Hata> {
    let ist = istemci(&req)?;
    k.ic.kilitle().say(ist.ip, Is::Tani, k.ic.sinir.kim)?;
    let b: TaniIstegi = govde(req, KUCUK_GOVDE, k.ic.sinir.govde).await?;
    let gecerli = b.sayi.len() == 32 && b.sayi.bytes().all(|c| c.is_ascii_hexdigit());
    if !gecerli {
        return Err(Hata::gecersiz());
    }
    let ozet = {
        let d = k.ic.kilitle();
        d.tvler
            .iter()
            .find(|t| t.kayit.id == b.tv_id && t.kayit.burada_gecer(ist.yerel))
            .map(|t| t.ozet)
    }
    .ok_or_else(Hata::anahtar)?;
    Ok(Json(json!({"kanit": kanit(&ozet, &b.sayi, ist.yerel)})))
}

fn kanit(ozet: &Ozet, sayi: &str, yerel: IpAddr) -> String {
    let metin = format!("ozgurceizle-kopru|{sayi}|{yerel}");
    hex::encode(hmac(ozet, &[metin.as_bytes()]))
}

/// Bağlı cihazlar listesindeki ad. Yalnız buradaki sabit adlar çıkar; User-Agent'ın
/// metni ekrana hiç yazılmaz. iPadOS kendini Mac diye tanıtır, onu dokunmatik ele verir.
fn cihaz_adi(ua: &str, dokunmatik: bool) -> &'static str {
    let var = |adlar: &[&str]| adlar.iter().any(|a| ua.contains(a));
    // Sıra önemli: konsol ve TV tarayıcıları Windows, Linux ya da Android de yazar.
    if var(&["Tizen"]) || (var(&["SMART-TV"]) && var(&["Samsung", "SAMSUNG"])) {
        "Samsung TV"
    } else if var(&["Web0S", "webOS"]) {
        "LG TV"
    } else if var(&["VIDAA", "Hisense"]) {
        "Hisense TV"
    } else if var(&["Xbox"]) {
        "Xbox"
    } else if var(&["PlayStation"]) {
        "PlayStation"
    } else if var(&["Nintendo"]) {
        "Nintendo"
    } else if var(&["; AFT", " AFT"]) {
        "Fire TV"
    } else if var(&["Silk/", "Silk-"]) {
        "Amazon cihazı"
    } else if var(&["iPhone", "iPod"]) {
        "iPhone"
    } else if var(&["iPad"]) || (dokunmatik && var(&["Macintosh"])) {
        "iPad"
    } else if var(&["CrKey"]) {
        "Akıllı ekran"
    } else if var(&["Android"]) {
        if var(&[
            "Android TV",
            "GoogleTV",
            "Google TV",
            "BRAVIA",
            "SmartTV",
            "SMART-TV",
        ]) {
            "Android TV"
        } else if var(&["Mobile"]) {
            "Android telefon"
        } else {
            "Android cihaz"
        }
    } else if var(&["SMART-TV", "SmartTV", "Smart-TV", "HbbTV"]) {
        "Televizyon"
    } else if var(&["CrOS"]) {
        "Chromebook"
    } else if var(&["Windows NT"]) {
        "Windows bilgisayar"
    } else if var(&["Macintosh"]) {
        "Mac"
    } else if var(&["Linux"]) {
        "Linux bilgisayar"
    } else {
        "Tarayıcı"
    }
}

fn tv_siniri() -> Hata {
    Hata::new(
        StatusCode::CONFLICT,
        "tv_siniri",
        "Bağlı cihaz sayısı dolu. Uygulamadan birini kaldır.",
    )
}

async fn esle_basla(State(k): State<Kosu>, req: Request) -> Result<Json<Value>, Hata> {
    let ist = istemci(&req)?;
    let ua = req
        .headers()
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    k.ic.kilitle().say(ist.ip, Is::Basla, k.ic.sinir.basla)?;
    let b: Value = govde(req, KUCUK_GOVDE, k.ic.sinir.govde).await?;
    let ad = cihaz_adi(&ua, b["dokunmatik"] == true).to_string();
    let (istek, kod) = (
        hex::encode(rastgele::<16>().map_err(Hata::ic)?),
        yeni_kod().map_err(Hata::ic)?,
    );
    let (kalan, sure) = {
        let mut d = k.ic.kilitle();
        // Köprü bu arada kapandıysa yeni kod kalmasın.
        if k.son.is_cancelled() {
            return Err(Hata::kapali());
        }
        let simdi = Instant::now();
        // Kodu görecek kimse yokken eşleme başlamaz, kod da denenemez.
        if d.ekran_bitis.is_none_or(|b| b <= simdi) {
            return Err(Hata::new(
                StatusCode::FORBIDDEN,
                "esleme_kapali",
                "Öteki cihazda Ayarlar > Televizyonlar’ı aç, sonra yeniden dene.",
            ));
        }
        let kalan = d.hak(ist.ip, simdi).map_err(|sure| {
            Hata::new(
                StatusCode::TOO_MANY_REQUESTS,
                "esleme_kilitli",
                "Çok fazla yanlış kod girildi. Biraz bekle.",
            )
            .bekle(sure)
        })?;
        d.bayatlari_at();
        if d.tvler.len() >= EN_COK_TV {
            return Err(tv_siniri());
        }
        let mesgul = |sure| {
            Hata::new(
                StatusCode::CONFLICT,
                "esleme_mesgul",
                "Başka bir cihaz eşleşiyor.",
            )
            .bekle(sure)
        };
        if d.esleme.as_ref().is_some_and(|e| e.bitis <= simdi) {
            d.eslemeyi_birak(simdi);
        }
        if let Some((_, b)) = d.sira_veren.filter(|(ip, b)| *ip == ist.ip && *b > simdi) {
            return Err(mesgul(b - simdi));
        }
        let mut bitis = simdi + k.ic.sinir.kod_omru;
        let mut bekleyen = false;
        if let Some(e) = d.esleme.as_mut() {
            if e.ip != ist.ip {
                e.bekleyen = true;
                return Err(mesgul(e.bitis - simdi));
            }
            // Başkası beklerken yeniden başlatmak süreyi uzatmaz.
            if e.bekleyen {
                (bitis, bekleyen) = (e.bitis, true);
            }
        }
        d.esleme = Some(Esleme {
            istek: istek.clone(),
            kod,
            ad,
            ip: ist.ip,
            bitis,
            bekleyen,
        });
        (kalan, bitis - simdi)
    };
    (k.ic.bildir)();
    Ok(Json(json!({
        "istek": istek,
        "hane": KOD_HANE,
        "sureSn": yukari_sn(sure),
        "kalanDeneme": kalan,
    })))
}

#[derive(Deserialize)]
struct BitirIstegi {
    istek: String,
    kod: String,
}

async fn esle_bitir(State(k): State<Kosu>, req: Request) -> Result<Json<Value>, Hata> {
    let ist = istemci(&req)?;
    k.ic.kilitle().say(ist.ip, Is::Bitir, k.ic.sinir.bitir)?;
    let sayfa = kendi_sayfamiz(req.headers(), ist.host).then_some(ist.yerel);
    let b: BitirIstegi = govde(req, KUCUK_GOVDE, k.ic.sinir.govde).await?;
    let sonuc = eslestir(&k, ist, sayfa, &b);
    (k.ic.bildir)();
    sonuc.map(Json)
}

fn eslestir(k: &Kosu, ist: Istemci, sayfa: Option<IpAddr>, b: &BitirIstegi) -> Result<Value, Hata> {
    let mut d = k.ic.kilitle();
    if k.son.is_cancelled() {
        return Err(Hata::kapali());
    }
    let simdi = Instant::now();
    let e = d
        .esleme
        .as_ref()
        .filter(|e| e.ip == ist.ip && same_secret(e.istek.as_bytes(), b.istek.as_bytes()))
        .ok_or_else(Hata::esleme_yok)?;
    if e.bitis <= simdi {
        d.eslemeyi_birak(simdi);
        return Err(Hata::new(
            StatusCode::GONE,
            "kod_suresi_doldu",
            "Kodun süresi doldu. Yeniden başlat.",
        ));
    }
    if !same_secret(e.kod.as_bytes(), b.kod.trim().as_bytes()) {
        return Err(match d.yanlis_kod(ist.ip, simdi, k.ic.sinir.kilit) {
            Ok(kalan) => {
                let mut h = Hata::new(StatusCode::FORBIDDEN, "kod_yanlis", "Kod yanlış.");
                h.kalan_deneme = Some(kalan);
                h
            }
            Err(sure) => {
                d.eslemeyi_birak(simdi);
                Hata::new(
                    StatusCode::TOO_MANY_REQUESTS,
                    "deneme_bitti",
                    "Çok fazla yanlış kod girildi. Biraz bekle.",
                )
                .bekle(sure)
            }
        });
    }
    let ad = e.ad.clone();
    // Kod tek kullanımlık: bundan sonra ne olursa olsun yeniden geçmez.
    d.esleme = None;
    if d.tvler.len() >= EN_COK_TV {
        return Err(tv_siniri());
    }
    let anahtar = hex::encode(rastgele::<32>().map_err(Hata::ic)?);
    let kayit = TvKaydi {
        id: hex::encode(rastgele::<8>().map_err(Hata::ic)?),
        ad: ad.clone(),
        ozet: hex::encode(sha256(&[anahtar.as_bytes()])),
        imza: hex::encode(rastgele::<32>().map_err(Hata::ic)?),
        eklendi: simdi_ms(),
        son_gorulme: simdi_ms(),
        sayfa,
    };
    let id = kayit.id.clone();
    let tv = Tv::new(kayit, &k.ic.sinir).ok_or_else(|| Hata::ic("TV kaydı oluşturulamadı."))?;
    d.tvler.push(tv);
    if let Err(e) = k.ic.kaydet(&d) {
        d.tvler.pop();
        return Err(Hata::ic(e));
    }
    d.yanlislar.remove(&ist.ip);
    Ok(json!({"anahtar": anahtar, "tvId": id, "ad": ad}))
}

#[derive(Deserialize)]
struct IptalIstegi {
    istek: String,
}

async fn esle_iptal(State(k): State<Kosu>, req: Request) -> Result<Json<Value>, Hata> {
    let ist = istemci(&req)?;
    let b: IptalIstegi = govde(req, KUCUK_GOVDE, k.ic.sinir.govde).await?;
    let silindi = {
        let mut d = k.ic.kilitle();
        let bizim = d
            .esleme
            .as_ref()
            .is_some_and(|e| e.ip == ist.ip && same_secret(e.istek.as_bytes(), b.istek.as_bytes()));
        if bizim {
            d.eslemeyi_birak(Instant::now());
        }
        bizim
    };
    if silindi {
        (k.ic.bildir)();
    }
    Ok(Json(json!({"tamam": true})))
}

/// Anahtarı doğrulanan TV.
struct Yetki {
    id: String,
    ad: String,
    son: CancellationToken,
    yer: Arc<Semaphore>,
}

fn yetki(k: &Kosu, ist: Istemci, headers: &HeaderMap) -> Result<Yetki, Hata> {
    let verilen = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|a| sha256(&[a.trim().as_bytes()]));
    let mut d = k.ic.kilitle();
    d.bayatlari_at();
    let i = verilen.and_then(|o| {
        d.tvler
            .iter()
            .position(|t| same_secret(&t.ozet, &o) && t.kayit.burada_gecer(ist.yerel))
    });
    let Some(i) = i else {
        d.say(ist.ip, Is::YanlisAnahtar, k.ic.sinir.yanlis_anahtar)?;
        return Err(Hata::anahtar());
    };
    let simdi = simdi_ms();
    let eski = std::mem::replace(&mut d.tvler[i].kayit.son_gorulme, simdi);
    if simdi.saturating_sub(eski) > GORULME_YAZ_MS {
        // Yalnız bilgi amaçlı; yazılamazsa istek bozulmaz.
        let _ = k.ic.kaydet(&d);
    }
    let t = &d.tvler[i];
    Ok(Yetki {
        id: t.kayit.id.clone(),
        ad: t.kayit.ad.clone(),
        son: t.son.clone(),
        yer: t.yer.clone(),
    })
}

async fn baglanti(State(k): State<Kosu>, req: Request) -> Result<Json<Value>, Hata> {
    let y = yetki(&k, istemci(&req)?, req.headers())?;
    Ok(Json(
        json!({"tamam": true, "surum": SURUM, "tvId": y.id, "ad": y.ad}),
    ))
}

async fn ayril(State(k): State<Kosu>, req: Request) -> Result<Json<Value>, Hata> {
    let y = yetki(&k, istemci(&req)?, req.headers())?;
    Kopru(Arc::clone(&k.ic))
        .tv_kaldir(&y.id)
        .map_err(Hata::ic)?;
    Ok(Json(json!({"tamam": true})))
}

#[derive(Deserialize)]
struct CagirIstegi {
    komut: String,
    #[serde(default)]
    veri: Value,
}

async fn cagir(State(k): State<Kosu>, req: Request) -> Result<Json<Value>, Hata> {
    let ist = istemci(&req)?;
    let y = yetki(&k, ist, req.headers())?;
    {
        let mut d = k.ic.kilitle();
        if let Some(t) = d.tvler.iter_mut().find(|t| t.kayit.id == y.id) {
            t.hiz.say(k.ic.sinir.tv_cagri).map_err(Hata::cok_istek)?;
        }
    }
    let b: CagirIstegi = govde(req, CAGRI_GOVDE, k.ic.sinir.govde).await?;
    let (cagri, eski_afis) = cagri_coz(&k.ic, &y.id, &b.komut, b.veri)?;
    let sure = match cagri {
        Cagri::FilmAkisi { .. } | Cagri::BolumAkisi { .. } => k.ic.sinir.akis_komutu,
        _ => k.ic.sinir.komut,
    };
    let calis = async {
        let sira = async { (y.yer.acquire().await, k.ic.toplam_yer.acquire().await) };
        let _yer = tokio::time::timeout(k.ic.sinir.sira, sira)
            .await
            .map_err(|_| Hata::cok_istek(Duration::from_secs(2)))?;
        tokio::time::timeout(sure, (k.ic.calistir)(cagri))
            .await
            .map_err(|_| {
                Hata::new(
                    StatusCode::GATEWAY_TIMEOUT,
                    "zaman_asimi",
                    "Yanıt zamanında gelmedi. Yeniden dene.",
                )
            })?
            .map_err(|e| Hata::new(StatusCode::BAD_GATEWAY, "komut_hatasi", e))
    };
    let mut sonuc = tokio::select! {
        biased;
        _ = y.son.cancelled() => return Err(Hata::anahtar()),
        r = calis => r?,
    };
    adresleri_cevir(&k.ic, &y.id, &format!("http://{}", ist.host), &mut sonuc);
    if let (Some(eski), Some(nesne)) = (eski_afis, sonuc.as_object_mut()) {
        if nesne
            .get("poster")
            .and_then(Value::as_str)
            .is_none_or(str::is_empty)
        {
            nesne.insert("poster".into(), eski.into());
        }
    }
    Ok(Json(json!({ "sonuc": sonuc })))
}

// ---------------------------------------------------------------------------
// Komut çözme ve adresler

/// İzin listesi burasıdır: aşağıda adı geçmeyen komut çalışmaz. İkinci değer, TV'nin
/// gönderdiği ama bizim imzalamadığımız afiş adresidir.
fn cagri_coz(ic: &Ic, tv: &str, komut: &str, veri: Value) -> Result<(Cagri, Option<String>), Hata> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Yenile {
        force_refresh: Option<bool>,
    }
    #[derive(Deserialize)]
    struct Sorgu {
        query: String,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Oge {
        item: MediaItem,
        force_refresh: Option<bool>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Bolum {
        series: MediaItem,
        episode: EpisodeItem,
        force_refresh: Option<bool>,
    }
    fn coz<T: DeserializeOwned>(veri: Value) -> Result<T, Hata> {
        let veri = if veri.is_null() { json!({}) } else { veri };
        serde_json::from_value(veri).map_err(|_| Hata::gecersiz())
    }
    let yenile = |v: Option<bool>| v.unwrap_or(false);

    Ok(match komut {
        "get_providers" => (Cagri::Saglayicilar, None),
        "get_popular" => {
            let v: Yenile = coz(veri)?;
            let force_refresh = yenile(v.force_refresh);
            (Cagri::Populer { force_refresh }, None)
        }
        "live_channels" => {
            let v: Yenile = coz(veri)?;
            let force_refresh = yenile(v.force_refresh);
            (Cagri::CanliKanallar { force_refresh }, None)
        }
        "search_media" => {
            let Sorgu { query } = coz(veri)?;
            let query = query.trim().to_string();
            if query.is_empty() || query.chars().count() > EN_UZUN_SORGU {
                return Err(Hata::gecersiz());
            }
            (Cagri::Ara { query }, None)
        }
        "get_media_details" => {
            let mut v: Oge = coz(veri)?;
            let eski = gelen_oge(ic, tv, &mut v.item)?;
            (Cagri::Ayrinti { item: v.item }, eski)
        }
        "extract_movie_stream" => {
            let mut v: Oge = coz(veri)?;
            gelen_oge(ic, tv, &mut v.item)?;
            let force_refresh = yenile(v.force_refresh);
            (
                Cagri::FilmAkisi {
                    item: v.item,
                    force_refresh,
                },
                None,
            )
        }
        "extract_episode_stream" => {
            let mut v: Bolum = coz(veri)?;
            gelen_oge(ic, tv, &mut v.series)?;
            gelen_adres(&v.episode.url)?;
            let force_refresh = yenile(v.force_refresh);
            (
                Cagri::BolumAkisi {
                    series: v.series,
                    episode: v.episode,
                    force_refresh,
                },
                None,
            )
        }
        _ => {
            return Err(Hata::new(
                StatusCode::FORBIDDEN,
                "izin_yok",
                "Bu işlem bu cihazdan yapılamaz.",
            ))
        }
    })
}

/// Kaynak siteler bu adresi açar; TV onunla ev ağındaki bir cihaza ulaşamasın.
fn gelen_adres(adres: &str) -> Result<(), Hata> {
    if adres.is_empty() || is_public_http_url(adres) {
        return Ok(());
    }
    Err(Hata::new(
        StatusCode::FORBIDDEN,
        "adres_yasak",
        "Bu içerik adresi açılamaz.",
    ))
}

/// TV'den gelen öğeyi denetler. Bizim bu TV'ye verdiğimiz afiş yerel vekil adresine döner;
/// başka her afiş çağrıdan çıkarılıp geri verilir (yanıtta imzalanıp açık vekile dönüşmesin).
fn gelen_oge(ic: &Ic, tv: &str, oge: &mut MediaItem) -> Result<Option<String>, Hata> {
    if crate::iptv::is_iptv_provider(&oge.provider_id) {
        return Err(Hata::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "desteklenmiyor",
            "IPTV listendeki içerik bu cihazdan açılamaz.",
        ));
    }
    gelen_adres(&oge.url)?;
    for b in &oge.episodes {
        gelen_adres(&b.url)?;
    }
    for a in &oge.alternate_matches {
        gelen_adres(&a.url)?;
    }
    let afis = std::mem::take(&mut oge.poster);
    let bizim = ProxyTarget::from_url(&afis).filter(|(hedef, k)| {
        k.split('.').next() == Some(tv) && hedef.route == "img" && ic.verify(k, hedef).is_some()
    });
    if let Some((hedef, _)) = bizim {
        oge.poster = ic.proxy.local_url(&hedef);
        return Ok(None);
    }
    Ok(Some(afis).filter(|a| !a.is_empty()))
}

/// Yanıttaki yerel vekil adreslerini TV'nin açabileceği imzalı adreslere çevirir.
/// Çevrilemeyen yerel adres boşaltılır: uygulamanın kendi anahtarı dışarı çıkmaz.
fn adresleri_cevir(ic: &Ic, tv: &str, taban: &str, v: &mut Value) {
    match v {
        Value::String(s) if ic.proxy.is_local_url(s) => {
            *s = match ic.proxy.local_target(s) {
                Some(hedef) => hedef.to_url(taban, &ic.sign(tv, &hedef)),
                None => String::new(),
            };
        }
        Value::Array(l) => l.iter_mut().for_each(|x| adresleri_cevir(ic, tv, taban, x)),
        Value::Object(o) => o
            .values_mut()
            .for_each(|x| adresleri_cevir(ic, tv, taban, x)),
        _ => {}
    }
}

// ---------------------------------------------------------------------------
// Ön yüz dosyaları

/// Adres yolundan dosya adı ve türü. Yalnız düz ASCII adlar, bilinen uzantılar: `..`,
/// gizli dosya, `%`, `\` ve sürücü harfi buradan geçemez.
fn dosya_adi(yol: &str) -> Option<(&str, &'static str)> {
    let ad = match yol.strip_prefix('/')? {
        "" => "index.html",
        ad => ad,
    };
    let duz = |p: &str| {
        !p.is_empty()
            && !p.starts_with('.')
            && p.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
    };
    if ad.len() > EN_UZUN_SORGU || !ad.split('/').all(duz) {
        return None;
    }
    let tur = match ad.rsplit_once('.')?.1 {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "webmanifest" => "application/manifest+json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "mp3" => "audio/mpeg",
        "mp4" => "video/mp4",
        _ => return None,
    };
    Some((ad, tur))
}

/// Sayfanın satır içi betikleri (açılamadı uyarısı) özetleriyle izinlidir; araya giren
/// başka betik çalışmaz. Tarayıcı özeti satır sonlarını `\n` yaptıktan sonra hesaplar.
/// Betik yalnız `assets/`ten gelir: `/proxy` ile aktarılan dosya da bizim kaynağımızdadır.
fn sayfa_csp(host: SocketAddr, html: Option<&str>) -> String {
    use base64::Engine;
    let html = html.unwrap_or("").replace("\r\n", "\n");
    let parcalar = format!("http://{host}/assets/");
    let mut betik = parcalar.clone();
    for parca in html.split("<script>").skip(1) {
        let Some((ic, _)) = parca.split_once("</script>") else {
            continue;
        };
        let ozet = base64::engine::general_purpose::STANDARD.encode(sha256(&[ic.as_bytes()]));
        betik.push_str(&format!(" 'sha256-{ozet}'"));
    }
    // `child-src`: `worker-src`u tanımayan eski Safari'de hls.js'in işçisi için.
    format!(
        "default-src 'self'; script-src {betik}; style-src 'self' 'unsafe-inline'; \
         img-src 'self' http: https: data: blob:; media-src 'self' https: data: blob:; \
         font-src 'self' data:; connect-src 'self' https: data: blob:; \
         worker-src {parcalar} blob:; child-src {parcalar} blob:; \
         frame-src https://www.youtube.com https://www.youtube-nocookie.com; \
         object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    )
}

/// Kaynak siteden aktarılan dosya (ör. SVG afiş) doğrudan açılırsa köprü sayfasının
/// kaynağında betik çalıştırıp kayıtlı anahtarı okuyamasın. `<img>` ve `<video>` etkilenmez.
/// Samsung ve LG paketinin kaynağı bizimki değildir, afişi ve videoyu gömebilmelidir.
async fn betiksiz(req: Request, next: Next) -> Response {
    let paket = samsung_lg(req.headers());
    let mut resp = next.run(req).await;
    if !paket {
        resp = gomulmez(resp);
    }
    resp.headers_mut().insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; sandbox"),
    );
    resp
}

/// Bilinen uçların dışındaki her yol: uygulamanın ön yüzü.
async fn sayfa(State(k): State<Kosu>, req: Request) -> Result<Response, Hata> {
    let yok = || Hata::new(StatusCode::NOT_FOUND, "bulunamadi", "Böyle bir uç yok.");
    let ist = istemci(&req)?;
    let yol = req.uri().path();
    if yol == "/ev" || yol.starts_with("/ev/") {
        return Err(yok());
    }
    if req.headers().contains_key(header::ORIGIN) && !kendi_sayfamiz(req.headers(), ist.host) {
        return Err(kaynak_yasak());
    }
    let (ad, tur) = dosya_adi(yol).ok_or_else(yok)?;
    if !matches!(*req.method(), Method::GET | Method::HEAD) {
        return Err(Hata::new(
            StatusCode::METHOD_NOT_ALLOWED,
            "yontem_yanlis",
            "Bu uç bu yöntemi kabul etmiyor.",
        ));
    }
    let (ad, dosyalar) = (ad.to_string(), k.ic.dosyalar.clone());
    // Gömülü dosya sıkıştırılmıştır, açılması bekletebilir.
    let (ad, icerik) = tokio::task::spawn_blocking(move || {
        let icerik = dosyalar(&ad);
        (ad, icerik)
    })
    .await
    .map_err(|_| Hata::ic("Dosya okunamadı."))?;
    let Some(icerik) = icerik else {
        if ad != "index.html" {
            return Err(yok());
        }
        let mesaj = "Özgürce İzle'nin sayfası bu derlemede yok. \
                     Geliştirme sürümündeysen önce \"npm run build\" çalıştır.";
        return Ok(gomulmez(
            (StatusCode::SERVICE_UNAVAILABLE, mesaj).into_response(),
        ));
    };
    let csp = sayfa_csp(
        ist.host,
        ad.ends_with(".html")
            .then(|| std::str::from_utf8(&icerik).unwrap_or("")),
    );
    // `assets/` adları içeriğin özetini taşır; öbürleri güncellemeden sonra hemen yenilenir.
    let saklama = if ad.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    let basliklar = [
        (header::CONTENT_TYPE, tur),
        (header::CACHE_CONTROL, saklama),
        (header::CONTENT_SECURITY_POLICY, csp.as_str()),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::REFERRER_POLICY, "no-referrer"),
    ];
    Ok(gomulmez((basliklar, icerik).into_response()))
}

#[cfg(test)]
#[path = "kopru_test.rs"]
mod tests;
