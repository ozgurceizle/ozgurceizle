//! Köprünün birim ve uçtan uca testleri; hepsi 127.0.0.1'de, seçilmemiş bir portta.

use std::sync::atomic::{AtomicUsize, Ordering};

use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::*;

struct Ev {
    kopru: Kopru,
    proxy: StreamProxy,
    cagrilar: Arc<Mutex<Vec<Cagri>>>,
    bildirim: Arc<AtomicUsize>,
}

fn kisa() -> Sinirlar {
    Sinirlar {
        adres: Ipv4Addr::LOCALHOST,
        port: 0,
        ..Default::default()
    }
}

const SAYFA: &str =
    "<html><script>\r\nalert(1)\r\n</script><script type=\"module\" src=\"/assets/a-1.js\"></script></html>";

/// Sahte ön yüz. Süzgeçten geçmemesi gereken bir ad gelirse sızıntı olarak görünür.
fn sahte_dosya(ad: &str) -> Option<Vec<u8>> {
    match ad {
        "index.html" => Some(SAYFA.into()),
        "assets/a-1.js" => Some("export{}".into()),
        "logo.svg" => Some("<svg/>".into()),
        "assets/yok.js" => None,
        _ => Some(format!("SIZINTI {ad}").into_bytes()),
    }
}

/// `yanit`: sahte uygulama. Gerçek kaynaklara hiç gidilmez.
async fn kur_ile(
    sinir: Sinirlar,
    klasor: Option<PathBuf>,
    yanit: impl Fn(&StreamProxy, &Cagri) -> Result<Value, String> + Send + Sync + 'static,
) -> Ev {
    let proxy = StreamProxy::start().await.unwrap();
    let cagrilar: Arc<Mutex<Vec<Cagri>>> = Arc::default();
    let bildirim = Arc::new(AtomicUsize::new(0));
    let (p, c, b) = (proxy.clone(), cagrilar.clone(), bildirim.clone());
    let kopru = Kopru::kur(
        proxy.clone(),
        klasor,
        Arc::new(move |cagri| {
            let sonuc = yanit(&p, &cagri);
            let yavas = matches!(&cagri, Cagri::Ara { query } if query == "yavaş");
            c.lock().unwrap().push(cagri);
            Box::pin(async move {
                if yavas {
                    tokio::time::sleep(Duration::from_secs(30)).await;
                }
                sonuc
            })
        }),
        Arc::new(move || {
            b.fetch_add(1, Ordering::SeqCst);
        }),
        Arc::new(sahte_dosya),
        sinir,
    );
    kopru.ekran(true);
    Ev {
        kopru,
        proxy,
        cagrilar,
        bildirim,
    }
}

async fn kur(sinir: Sinirlar) -> Ev {
    let ev = kur_ile(sinir, None, |_, _| Ok(json!([]))).await;
    ev.kopru.ayarla(true).await.unwrap();
    ev
}

fn istemci_kur() -> reqwest::Client {
    reqwest::Client::builder().no_proxy().build().unwrap()
}

impl Ev {
    async fn port(&self) -> u16 {
        self.kopru.0.kapi.lock().await.as_ref().unwrap().port
    }

    async fn post(&self, yol: &str, anahtar: &str, govde: Value) -> (u16, Value) {
        let url = format!("http://127.0.0.1:{}{yol}", self.port().await);
        let mut r = istemci_kur()
            .post(url)
            .header("User-Agent", "Mozilla/5.0 (SMART-TV; Linux; Tizen 5.5)")
            .json(&govde);
        if !anahtar.is_empty() {
            r = r.bearer_auth(anahtar);
        }
        let resp = r.send().await.unwrap();
        (resp.status().as_u16(), resp.json().await.unwrap())
    }

    fn kod(&self) -> String {
        self.kopru.durum().kod.expect("bekleyen kod").kod
    }

    /// Eşler; (anahtar, tvId).
    async fn esle(&self) -> (String, String) {
        let (_, b) = self.post("/ev/esle/basla", "", json!({})).await;
        let (s, v) = self
            .post(
                "/ev/esle/bitir",
                "",
                json!({"istek": b["istek"], "kod": self.kod()}),
            )
            .await;
        assert_eq!(s, 200, "{v}");
        (metin(&v["anahtar"]), metin(&v["tvId"]))
    }
}

fn metin(v: &Value) -> String {
    v.as_str().unwrap().to_string()
}

fn hata(v: &Value) -> &str {
    v["hata"]["kod"].as_str().unwrap_or("")
}

fn baska_kod(kod: &str) -> &'static str {
    if kod == "000000" {
        "111111"
    } else {
        "000000"
    }
}

/// Başlıkları elle yazılan istek; (durum satırı + başlıklar + gövde).
async fn ham(port: u16, istek: &str) -> String {
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .unwrap();
    s.write_all(istek.as_bytes()).await.unwrap();
    let mut out = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(5), s.read_to_end(&mut out)).await;
    String::from_utf8_lossy(&out).into_owned()
}

fn gecici_klasor(ad: &str) -> PathBuf {
    let k = std::env::temp_dir().join(format!(
        "ozgurceizle-kopru-{ad}-{}",
        hex::encode(rastgele::<6>().unwrap())
    ));
    std::fs::create_dir_all(&k).unwrap();
    k
}

/// Sahte yayın sunucusu: liste, parça ve bitmeyen bir dosya.
async fn yayin() -> String {
    let app = Router::new()
        .route(
            "/a.m3u8",
            get(|| async {
                "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"k.bin\"\n#EXTINF:4,\nb.ts\n"
            }),
        )
        .route("/b.ts", get(|| async { vec![0x47u8; 188] }))
        .route(
            "/sayfa",
            get(|| async { axum::response::Html("<html><body>banka</body></html>") }),
        )
        .route(
            "/disguise.ts",
            get(|| async {
                let tip = [(header::CONTENT_TYPE, "text/html")];
                (tip, [&[0x47u8, 0x40, 0, 0x10][..], &[0xffu8; 184]].concat())
            }),
        )
        .route(
            "/uzun.mp4",
            get(|| async {
                let s = futures::stream::unfold((), |()| async {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                    Some((Ok::<_, std::io::Error>(vec![1u8; 1024]), ()))
                });
                axum::body::Body::from_stream(s)
            }),
        );
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    crate::net::allow_test_host(&l);
    let port = l.local_addr().unwrap().port();
    tokio::spawn(async move { axum::serve(l, app).await });
    format!("http://127.0.0.1:{port}")
}

#[test]
fn ozet_ve_hmac_bilinen_degerleri_verir() {
    assert_eq!(
        hex::encode(sha256(&[b"ab", b"c"])),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    // RFC 4231, 2. örnek: "Jefe" sıfırla 32 bayta dolunca HMAC değişmez.
    let mut k = [0u8; 32];
    k[..4].copy_from_slice(b"Jefe");
    assert_eq!(
        hex::encode(hmac(&k, &[b"what do ya want ", b"for nothing?"])),
        "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
    );
}

#[test]
fn imza_alanlari_birbirine_karismaz() {
    let hedef = |u: &str, r: Option<&str>| ProxyTarget {
        route: "proxy".into(),
        url: u.into(),
        referer: r.map(Into::into),
        user_agent: None,
    };
    let k = [7u8; 32];
    assert_ne!(
        adres_imzasi(&k, &hedef("https://a.example/x", Some("y"))),
        adres_imzasi(&k, &hedef("https://a.example/", Some("xy")))
    );
}

#[test]
fn host_yalniz_yerel_ip_ve_kendi_portu() {
    let dene = |h: &str| {
        let mut m = HeaderMap::new();
        m.insert(header::HOST, h.parse().unwrap());
        host_uygun(&m, 47330).is_some()
    };
    assert!(dene("127.0.0.1:47330"));
    assert!(dene("192.168.1.5:47330"));
    assert!(dene("10.0.0.2:47330"));
    for kotu in [
        "192.168.1.5",
        "192.168.1.5:80",
        "localhost:47330",
        "evil.example:47330",
        "192.168.1.5.evil.example:47330",
        "8.8.8.8:47330",
        "[::1]:47330",
    ] {
        assert!(!dene(kotu), "{kotu}");
    }
    assert!(host_uygun(&HeaderMap::new(), 47330).is_none());
}

#[tokio::test]
async fn varsayilan_kapali_ve_kapaliyken_hicbir_sey_acik_degil() {
    // Önce boş bir port bul; köprü tam onu kullansın.
    let port = {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        l.local_addr().unwrap().port()
    };
    let ev = kur_ile(Sinirlar { port, ..kisa() }, None, |_, _| Ok(json!([]))).await;
    ev.kopru.baslat().await;
    let acik_mi = || async {
        tokio::time::timeout(
            Duration::from_secs(3),
            tokio::net::TcpStream::connect(("127.0.0.1", port)),
        )
        .await
        .is_ok_and(|r| r.is_ok())
    };
    let d = ev.kopru.durum();
    assert!(!d.acik && !d.calisiyor && d.adres.is_none());
    assert!(!acik_mi().await);

    ev.kopru.ayarla(true).await.unwrap();
    assert!(acik_mi().await);
    let (anahtar, _) = ev.esle().await;
    assert_eq!(ev.kopru.durum().tvler.len(), 1);

    ev.kopru.ayarla(false).await.unwrap();
    assert!(!acik_mi().await);
    // Yeniden açınca aynı port ve aynı TV çalışır.
    ev.kopru.ayarla(true).await.unwrap();
    let (s, _) = ev
        .post("/ev/cagir", &anahtar, json!({"komut": "get_providers"}))
        .await;
    assert_eq!(s, 200);
}

#[tokio::test]
async fn acik_baglanti_kapatmadan_sonra_ise_yaramaz() {
    let ev = kur(kisa()).await;
    let port = ev.port().await;
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .unwrap();
    // Yarım istek: sunucu bağlantıyı tutuyor.
    s.write_all(format!("GET /ev/kim HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n").as_bytes())
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    ev.kopru.ayarla(false).await.unwrap();
    let _ = s.write_all(b"\r\n").await;
    let mut out = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(3), s.read_to_end(&mut out)).await;
    assert!(!String::from_utf8_lossy(&out).contains("ozgurceizle"));
}

#[tokio::test]
async fn port_doluysa_hata_gorunur() {
    let dolu = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = dolu.local_addr().unwrap().port();
    let ev = kur_ile(Sinirlar { port, ..kisa() }, None, |_, _| Ok(json!([]))).await;
    assert!(ev.kopru.ayarla(true).await.is_err());
    let d = ev.kopru.durum();
    assert!(!d.acik && !d.calisiyor && d.hata.is_some());
}

#[tokio::test]
async fn kim_kisisel_bilgi_vermez() {
    let ev = kur(kisa()).await;
    let port = ev.port().await;
    let v: Value = istemci_kur()
        .get(format!("http://127.0.0.1:{port}/ev/kim"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        v,
        json!({"urun": "ozgurceizle", "surum": 1, "ad": "Bilgisayar"})
    );
}

#[tokio::test]
async fn esleme_anahtar_verir_ve_kod_bir_kez_gecer() {
    let ev = kur(kisa()).await;
    let (s, b) = ev.post("/ev/esle/basla", "", json!({})).await;
    assert_eq!(s, 200);
    assert_eq!((&b["hane"], &b["sureSn"]), (&json!(6), &json!(120)));
    let bekleyen = ev.kopru.durum().kod.unwrap();
    assert_eq!(bekleyen.ad, "Samsung TV");
    assert_eq!(bekleyen.kod.len(), 6);
    assert!(!b.to_string().contains(&bekleyen.kod), "kod TV'ye sızmaz");

    let istek = json!({"istek": b["istek"], "kod": bekleyen.kod});
    let (s, v) = ev.post("/ev/esle/bitir", "", istek.clone()).await;
    assert_eq!(s, 200);
    assert_eq!(v["anahtar"].as_str().unwrap().len(), 64);
    assert!(ev.kopru.durum().kod.is_none());
    assert!(ev.bildirim.load(Ordering::SeqCst) >= 3);

    let (s, v) = ev.post("/ev/esle/bitir", "", istek).await;
    assert_eq!((s, hata(&v)), (404, "esleme_yok"));
}

#[tokio::test]
async fn kodun_suresi_dolar() {
    let ev = kur(Sinirlar {
        kod_omru: Duration::from_millis(300),
        ..kisa()
    })
    .await;
    let (_, b) = ev.post("/ev/esle/basla", "", json!({})).await;
    let kod = ev.kod();
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert!(ev.kopru.durum().kod.is_none());
    let (s, v) = ev
        .post(
            "/ev/esle/bitir",
            "",
            json!({"istek": b["istek"], "kod": kod}),
        )
        .await;
    assert_eq!((s, hata(&v)), (410, "kod_suresi_doldu"));
}

#[tokio::test]
async fn bes_yanlis_kod_eslemeyi_kilitler() {
    let ev = kur(kisa()).await;
    let (_, b) = ev.post("/ev/esle/basla", "", json!({})).await;
    let kod = ev.kod();
    for kalan in [4, 3] {
        let (s, v) = ev
            .post(
                "/ev/esle/bitir",
                "",
                json!({"istek": b["istek"], "kod": baska_kod(&kod)}),
            )
            .await;
        assert_eq!((s, hata(&v)), (403, "kod_yanlis"));
        assert_eq!(v["hata"]["kalanDeneme"], kalan);
    }
    // İptal edip yeniden başlatmak hakkı tazelemez; iptal edilen kod da geçmez.
    ev.post("/ev/esle/iptal", "", json!({"istek": b["istek"]}))
        .await;
    assert!(ev.kopru.durum().kod.is_none());
    for deneme in [kod.as_str(), ""] {
        let (s, _) = ev
            .post(
                "/ev/esle/bitir",
                "",
                json!({"istek": b["istek"], "kod": deneme}),
            )
            .await;
        assert_eq!(s, 404);
    }
    let (_, b) = ev.post("/ev/esle/basla", "", json!({})).await;
    assert_eq!(b["kalanDeneme"], 3);
    let kod = ev.kod();
    let yanlis = json!({"istek": b["istek"], "kod": baska_kod(&kod)});
    ev.post("/ev/esle/bitir", "", yanlis.clone()).await;
    ev.post("/ev/esle/bitir", "", yanlis.clone()).await;
    let (s, v) = ev.post("/ev/esle/bitir", "", yanlis).await;
    assert_eq!((s, hata(&v)), (429, "deneme_bitti"));
    assert_eq!(v["hata"]["tekrarSn"], 60);
    // Doğru kod artık işe yaramaz, yeni eşleme de bekler.
    let (s, _) = ev
        .post(
            "/ev/esle/bitir",
            "",
            json!({"istek": b["istek"], "kod": kod}),
        )
        .await;
    assert_eq!(s, 404);
    let (s, v) = ev.post("/ev/esle/basla", "", json!({})).await;
    assert_eq!((s, hata(&v)), (429, "esleme_kilitli"));
    assert!(ev.kopru.durum().tvler.is_empty());
}

#[tokio::test]
async fn baska_cihaz_suren_eslemeye_karisamaz() {
    let ev = kur(kisa()).await;
    let (_, b) = ev.post("/ev/esle/basla", "", json!({})).await;
    let kosu = Kosu {
        ic: ev.kopru.0.clone(),
        son: CancellationToken::new(),
        port: 1,
    };
    let baska = Istemci {
        yerel: "127.0.0.1".parse().unwrap(),
        ip: "127.0.0.9".parse().unwrap(),
        host: "127.0.0.1:1".parse().unwrap(),
    };
    let sonuc = eslestir(
        &kosu,
        baska,
        None,
        &BitirIstegi {
            istek: metin(&b["istek"]),
            kod: ev.kod(),
        },
    );
    assert_eq!(sonuc.unwrap_err().kod, "esleme_yok");
    ev.kopru.0.kilitle().esleme.as_mut().unwrap().ip = baska.ip;
    let (s, v) = ev.post("/ev/esle/basla", "", json!({})).await;
    assert_eq!((s, hata(&v)), (409, "esleme_mesgul"));
}

#[tokio::test]
async fn anahtarsiz_ve_izin_disi_komut_calismaz() {
    let ev = kur(kisa()).await;
    let (anahtar, tv) = ev.esle().await;
    for kotu in ["", "00", tv.as_str()] {
        let (s, v) = ev
            .post("/ev/cagir", kotu, json!({"komut": "get_providers"}))
            .await;
        assert_eq!((s, hata(&v)), (401, "anahtar_gecersiz"));
    }
    for komut in [
        "save_backup",
        "set_debrid",
        "debrid_account",
        "transfer_receive_start",
        "set_panic_shortcut",
        "download_start",
        "iptv_load",
        "iptv_vod",
        "iptv_epg",
        "kopru_durum",
        "kopru_ayarla",
        "GET_POPULAR",
        "",
    ] {
        let (s, v) = ev
            .post("/ev/cagir", &anahtar, json!({"komut": komut, "veri": {}}))
            .await;
        assert_eq!((s, hata(&v)), (403, "izin_yok"), "{komut}");
    }
    assert!(ev.cagrilar.lock().unwrap().is_empty());
    for (komut, veri) in [
        ("get_providers", Value::Null),
        ("get_popular", json!({"forceRefresh": true})),
        ("search_media", json!({"query": " sintel "})),
        ("live_channels", json!({})),
        ("get_media_details", json!({"item": {"title": "x"}})),
        ("extract_movie_stream", json!({"item": {"title": "x"}})),
        (
            "extract_episode_stream",
            json!({"series": {"title": "x"}, "episode": {"season": 1, "episode": 2}}),
        ),
    ] {
        let (s, v) = ev
            .post("/ev/cagir", &anahtar, json!({"komut": komut, "veri": veri}))
            .await;
        assert_eq!((s, &v), (200, &json!({"sonuc": []})), "{komut}");
    }
    let c = ev.cagrilar.lock().unwrap();
    assert!(matches!(
        c[1],
        Cagri::Populer {
            force_refresh: true
        }
    ));
    assert!(matches!(&c[2], Cagri::Ara { query } if query == "sintel"));
}

#[tokio::test]
async fn yerel_ag_adresi_ve_iptv_ogesi_reddedilir() {
    let ev = kur(kisa()).await;
    let (anahtar, _) = ev.esle().await;
    for item in [
        json!({"url": "http://192.168.1.1/admin"}),
        json!({"url": "http://127.0.0.1:80/"}),
        json!({"url": "//10.0.0.1/x"}),
        json!({"url": "@10.0.0.1/x"}),
        json!({"url": "file:///etc/passwd"}),
        json!({"url": "https://a.example/", "episodes": [{"url": "http://10.0.0.1/"}]}),
        json!({"url": "https://a.example/", "alternateMatches": [{"url": "http://[::1]/"}]}),
    ] {
        let (s, v) = ev
            .post(
                "/ev/cagir",
                &anahtar,
                json!({"komut": "get_media_details", "veri": {"item": item}}),
            )
            .await;
        assert_eq!((s, hata(&v)), (403, "adres_yasak"), "{item}");
    }
    let (_, v) = ev
        .post(
            "/ev/cagir",
            &anahtar,
            json!({"komut": "extract_episode_stream", "veri":
                {"series": {}, "episode": {"url": "http://10.0.0.1/"}}}),
        )
        .await;
    assert_eq!(hata(&v), "adres_yasak");
    let (s, v) = ev
        .post(
            "/ev/cagir",
            &anahtar,
            json!({"komut": "extract_movie_stream", "veri":
                {"item": {"providerId": "iptv", "url": "https://a.example/"}}}),
        )
        .await;
    assert_eq!((s, hata(&v)), (422, "desteklenmiyor"));
    assert!(ev.cagrilar.lock().unwrap().is_empty());
}

#[tokio::test]
async fn adresler_kopruye_cevrilir_ve_yalniz_verilen_adres_acilir() {
    let yayin = yayin().await;
    let kaynak = yayin.clone();
    let ev = kur_ile(kisa(), None, move |p, c| {
        Ok(match c {
            Cagri::FilmAkisi { .. } => json!({
                "streamUrl": p.proxy_stream_url(&format!("{kaynak}/a.m3u8"), Some("https://ref.example/")),
                "subtitles": [{"file": p.proxy_subtitle_url(&format!("{kaynak}/s.srt"), None)}],
                "referer": "https://ref.example/",
                "baska": format!("http://127.0.0.1:{}/local?k=x&f=y", p.port()),
            }),
            _ => json!(null),
        })
    })
    .await;
    ev.kopru.ayarla(true).await.unwrap();
    let port = ev.port().await;
    let (anahtar, tv) = ev.esle().await;
    let (_, tv2) = ev.esle().await;
    let (s, v) = ev
        .post(
            "/ev/cagir",
            &anahtar,
            json!({"komut": "extract_movie_stream", "veri": {"item": {}}}),
        )
        .await;
    assert_eq!(s, 200);
    let r = &v["sonuc"];
    let akis = metin(&r["streamUrl"]);
    assert!(
        akis.starts_with(&format!("http://127.0.0.1:{port}/proxy?k={tv}.")),
        "{akis}"
    );
    assert!(metin(&r["subtitles"][0]["file"]).contains("/sub?k="));
    assert_eq!(r["referer"], "https://ref.example/");
    assert_eq!(r["baska"], "");
    let ic_port = format!("127.0.0.1:{}", ev.proxy.port());
    assert!(!v.to_string().contains(&ic_port));

    let http = istemci_kur();
    let al = |u: String| http.get(u).send();
    let resp = al(akis.clone()).await.unwrap();
    assert_eq!(resp.status(), 200);
    assert_eq!(resp.headers()["access-control-allow-origin"], "*");
    let liste = resp.text().await.unwrap();
    let parca = liste.lines().last().unwrap();
    assert!(parca.starts_with(&format!("/proxy?k={tv}.")), "{liste}");
    assert!(liste.contains("URI=\"/proxy?k="), "{liste}");
    let resp = al(format!("http://127.0.0.1:{port}{parca}")).await.unwrap();
    assert_eq!(resp.status(), 200);
    assert_eq!(resp.bytes().await.unwrap().len(), 188);

    // İmza başka adrese, başka yola, başka TV'ye taşınamaz; imzasız yol da yok.
    let imzasiz = akis.replace(&format!("k={tv}."), "k=.");
    for kotu in [
        akis.replace("a.m3u8", "b.ts"),
        akis.replace("ref.example", "x.example"),
        akis.replace("/proxy?", "/img?"),
        akis.replace(&tv, &tv2),
        format!("{akis}&ua=x"),
        imzasiz,
        format!("http://127.0.0.1:{port}/local?k=x&f=y"),
        format!("http://127.0.0.1:{port}/proxy?u=https%3A%2F%2Fa.example"),
    ] {
        assert_eq!(al(kotu.clone()).await.unwrap().status(), 403, "{kotu}");
    }
    // Uygulamanın kendi kapısı TV'nin imzasını tanımaz.
    let yerel = akis.replace(&format!(":{port}/"), &format!(":{}/", ev.proxy.port()));
    assert_eq!(al(yerel).await.unwrap().status(), 403);
}

#[tokio::test]
async fn gelen_afis_imza_makinesine_donusmez() {
    let ev = kur_ile(kisa(), None, |p, c| {
        Ok(match c {
            Cagri::Ara { .. } => {
                json!([{"poster": p.proxy_image_url("https://cdn.example/a.jpg", None)}])
            }
            // Gerçek ayrıntı da gelen afişi vekilden geçirip geri verir.
            Cagri::Ayrinti { item } => json!({
                "title": item.title,
                "poster": p.proxy_image_url(&item.poster, None),
            }),
            _ => json!(null),
        })
    })
    .await;
    ev.kopru.ayarla(true).await.unwrap();
    let (anahtar, _) = ev.esle().await;
    let (_, v) = ev
        .post(
            "/ev/cagir",
            &anahtar,
            json!({"komut": "search_media", "veri": {"query": "a"}}),
        )
        .await;
    let afis = metin(&v["sonuc"][0]["poster"]);
    let dene = |title: String, poster: String| {
        let ev = &ev;
        let anahtar = &anahtar;
        async move {
            let veri = json!({"item": {"title": title, "poster": poster}});
            let (_, v) = ev
                .post(
                    "/ev/cagir",
                    anahtar,
                    json!({"komut": "get_media_details", "veri": veri}),
                )
                .await;
            v["sonuc"].clone()
        }
    };
    // Kendi verdiğimiz afiş, köprünün IP'si değişse de geri tanınır.
    let eski_ip = afis.replace("127.0.0.1", "192.168.7.7");
    assert_eq!(dene(String::new(), eski_ip).await["poster"], afis);
    // Başkası imzalanmadan, olduğu gibi döner.
    for yabanci in [
        "https://evil.example/x",
        "http://127.0.0.1:1111/img?k=aa&u=x",
    ] {
        assert_eq!(dene(String::new(), yabanci.into()).await["poster"], yabanci);
    }
    // Metin alanına yazılan yerel adres de imzalanmaz.
    let sahte = format!(
        "http://127.0.0.1:{}/proxy?k=tahmin&u=https%3A%2F%2Fevil.example",
        ev.proxy.port()
    );
    assert_eq!(dene(sahte, String::new()).await["title"], "");
}

#[tokio::test]
async fn kaldirilan_tv_hemen_kesilir() {
    let yayin = yayin().await;
    let ev = kur_ile(kisa(), None, move |p, _| {
        Ok(json!({"streamUrl": p.proxy_stream_url(&format!("{yayin}/uzun.mp4"), None)}))
    })
    .await;
    ev.kopru.ayarla(true).await.unwrap();
    let (anahtar, tv) = ev.esle().await;
    let (kalan_anahtar, _) = ev.esle().await;
    let film = json!({"komut": "extract_movie_stream", "veri": {"item": {}}});
    let (_, v) = ev.post("/ev/cagir", &anahtar, film.clone()).await;
    let akis = metin(&v["sonuc"]["streamUrl"]);
    let mut resp = istemci_kur().get(&akis).send().await.unwrap();
    assert_eq!(resp.status(), 200);
    assert!(resp.chunk().await.unwrap().is_some());

    let bekleyen = ev.post(
        "/ev/cagir",
        &anahtar,
        json!({"komut": "search_media", "veri": {"query": "yavaş"}}),
    );
    let kaldir = async {
        tokio::time::sleep(Duration::from_millis(200)).await;
        ev.kopru.tv_kaldir(&tv).unwrap();
    };
    let ((s, v), ()) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(bekleyen, kaldir)
    })
    .await
    .expect("süren komut kesilmedi");
    assert_eq!((s, hata(&v)), (401, "anahtar_gecersiz"));

    tokio::time::timeout(Duration::from_secs(5), async {
        while let Ok(Some(_)) = resp.chunk().await {}
    })
    .await
    .expect("süren akış kesilmedi");
    assert_eq!(istemci_kur().get(&akis).send().await.unwrap().status(), 403);
    let (s, _) = ev.post("/ev/cagir", &anahtar, film.clone()).await;
    assert_eq!(s, 401);
    // Öbür TV etkilenmez.
    let (s, _) = ev.post("/ev/cagir", &kalan_anahtar, film).await;
    assert_eq!(s, 200);
}

#[tokio::test]
async fn tv_kendini_kaldirabilir() {
    let ev = kur(kisa()).await;
    let (anahtar, tv) = ev.esle().await;
    let port = ev.port().await;
    let durum = || {
        istemci_kur()
            .get(format!("http://127.0.0.1:{port}/ev/durum"))
            .bearer_auth(&anahtar)
            .send()
    };
    let v: Value = durum().await.unwrap().json().await.unwrap();
    assert_eq!(
        v,
        json!({"tamam": true, "surum": 1, "tvId": tv, "ad": "Samsung TV"})
    );
    let (s, _) = ev.post("/ev/ayril", &anahtar, json!({})).await;
    assert_eq!(s, 200);
    assert_eq!(durum().await.unwrap().status(), 401);
    assert!(ev.kopru.durum().tvler.is_empty());
}

#[tokio::test]
async fn diske_anahtar_degil_ozeti_yazilir_ve_acilista_geri_gelir() {
    let klasor = gecici_klasor("kayit");
    let ev = kur_ile(kisa(), Some(klasor.clone()), |p, _| {
        Ok(json!([{"poster": p.proxy_image_url("https://cdn.example/a.jpg", None)}]))
    })
    .await;
    ev.kopru.ayarla(true).await.unwrap();
    let (anahtar, tv) = ev.esle().await;
    let populer = json!({"komut": "get_popular"});
    let (_, v) = ev.post("/ev/cagir", &anahtar, populer.clone()).await;
    let afis = metin(&v["sonuc"][0]["poster"]);
    let dosya = std::fs::read_to_string(klasor.join(DOSYA)).unwrap();
    assert!(!dosya.contains(&anahtar));
    assert!(dosya.contains(&hex::encode(sha256(&[anahtar.as_bytes()]))));

    let yeni = kur_ile(kisa(), Some(klasor.clone()), |p, _| {
        Ok(json!([{"poster": p.proxy_image_url("https://cdn.example/a.jpg", None)}]))
    })
    .await;
    yeni.kopru.baslat().await;
    let d = yeni.kopru.durum();
    assert!(d.acik && d.calisiyor);
    assert_eq!(d.tvler[0].id, tv);
    let (s, v) = yeni.post("/ev/cagir", &anahtar, populer).await;
    assert_eq!(s, 200);
    // Saklanan afiş adresinin imzası açılıştan sonra da aynıdır.
    let imza = |u: &str| ProxyTarget::from_url(u).unwrap().1;
    assert_eq!(imza(&metin(&v["sonuc"][0]["poster"])), imza(&afis));

    yeni.kopru.tv_kaldir(&tv).unwrap();
    yeni.kopru.ayarla(false).await.unwrap();
    let son = kur_ile(kisa(), Some(klasor.clone()), |_, _| Ok(json!([]))).await;
    let d = son.kopru.durum();
    assert!(!d.acik && d.tvler.is_empty());
    std::fs::write(klasor.join(DOSYA), b"bozuk").unwrap();
    let bozuk = kur_ile(kisa(), Some(klasor.clone()), |_, _| Ok(json!([]))).await;
    assert!(!bozuk.kopru.durum().acik);
    let _ = std::fs::remove_dir_all(klasor);
}

#[tokio::test]
async fn host_denetimi_her_yolda() {
    let ev = kur(kisa()).await;
    let port = ev.port().await;
    for yol in ["/ev/kim", "/proxy?k=x&u=y", "/yok"] {
        for host in [
            format!("evil.example:{port}"),
            format!("localhost:{port}"),
            "127.0.0.1:1".into(),
        ] {
            let y = ham(
                port,
                &format!("GET {yol} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n"),
            )
            .await;
            assert!(y.starts_with("HTTP/1.1 403"), "{y}");
            assert!(y.contains("gecersiz_host"), "{y}");
            assert!(!y.to_lowercase().contains("access-control-allow-origin"));
        }
    }
}

#[tokio::test]
async fn null_kaynaktan_on_istek_gecer() {
    let ev = kur(kisa()).await;
    let port = ev.port().await;
    let y = ham(
        port,
        &format!(
            "OPTIONS /ev/cagir HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUser-Agent: Mozilla/5.0 (Web0S; Linux/SmartTV)\r\nOrigin: null\r\n\
             Access-Control-Request-Method: POST\r\n\
             Access-Control-Request-Headers: authorization,content-type\r\nConnection: close\r\n\r\n"
        ),
    )
    .await
    .to_lowercase();
    assert!(y.starts_with("http/1.1 204"), "{y}");
    assert!(y.contains("access-control-allow-origin: *"), "{y}");
    assert!(
        y.contains("access-control-allow-headers: authorization, content-type"),
        "{y}"
    );
    assert!(
        y.contains("access-control-allow-methods: get, post, options"),
        "{y}"
    );
    // Hata yanıtını da TV'nin betiği okuyabilmeli.
    let istek = format!(
        "GET /ev/cagir HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\
         User-Agent: Mozilla/5.0 (Web0S; Linux/SmartTV)\r\nOrigin: null\r\nConnection: close\r\n\r\n"
    );
    let y = ham(port, &istek).await.to_lowercase();
    assert!(y.contains("access-control-allow-origin: *"), "{y}");
}

#[tokio::test]
async fn govde_sinirlari() {
    let ev = kur(Sinirlar {
        govde: Duration::from_millis(300),
        ..kisa()
    })
    .await;
    let (anahtar, _) = ev.esle().await;
    let port = ev.port().await;
    let (s, v) = ev
        .post("/ev/esle/basla", "", json!({"x": "a".repeat(KUCUK_GOVDE)}))
        .await;
    assert_eq!((s, hata(&v)), (413, "govde_buyuk"));
    // Uzunluğu bildirilmeyen (parçalı) gövde de sınırda durur.
    let parcali =
        futures::stream::iter((0..3).map(|_| Ok::<_, std::io::Error>(vec![b' '; CAGRI_GOVDE / 2])));
    let r = istemci_kur()
        .post(format!("http://127.0.0.1:{port}/ev/cagir"))
        .bearer_auth(&anahtar)
        .header("Content-Type", "application/json")
        .body(reqwest::Body::wrap_stream(parcali))
        .send()
        .await;
    if let Ok(r) = r {
        assert_eq!(r.status(), 413);
    }
    assert!(ev.cagrilar.lock().unwrap().is_empty());
    let post = |tur: &str, boy: usize, govde: &str| {
        format!(
            "POST /ev/esle/basla HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: {tur}\r\n\
             Content-Length: {boy}\r\nConnection: close\r\n\r\n{govde}"
        )
    };
    let y = ham(port, &post("application/json", 50, "{")).await;
    assert!(y.contains("govde_zaman_asimi"), "{y}");
    let y = ham(port, &post("text/plain", 2, "{}")).await;
    assert!(y.contains("govde_turu"), "{y}");
    let y = ham(port, &post("application/json", 2, "{x")).await;
    assert!(y.contains("gecersiz_istek"), "{y}");
    let (_, v) = ev
        .post(
            "/ev/cagir",
            &anahtar,
            json!({"komut": "search_media", "veri": {"query": "a".repeat(201)}}),
        )
        .await;
    assert_eq!(hata(&v), "gecersiz_istek");
}

#[tokio::test]
async fn hiz_sure_ve_eszamanlilik_sinirlari() {
    let ev = kur_ile(
        Sinirlar {
            tv_cagri: 4,
            tv_eszamanli: 1,
            sira: Duration::from_millis(100),
            komut: Duration::from_millis(600),
            basla: 2,
            yanlis_anahtar: 2,
            ..kisa()
        },
        None,
        |_, c| match c {
            Cagri::Saglayicilar => Err("site yanıt vermedi".into()),
            _ => Ok(json!([])),
        },
    )
    .await;
    ev.kopru.ayarla(true).await.unwrap();
    let (anahtar, _) = ev.esle().await;
    let yavas = json!({"komut": "search_media", "veri": {"query": "yavaş"}});
    let ikinci = async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        ev.post("/ev/cagir", &anahtar, json!({"komut": "get_popular"}))
            .await
    };
    let ((s1, v1), (s2, v2)) = tokio::join!(ev.post("/ev/cagir", &anahtar, yavas), ikinci);
    assert_eq!((s1, hata(&v1)), (504, "zaman_asimi"));
    assert_eq!((s2, hata(&v2)), (429, "cok_istek"));
    let saglayici = json!({"komut": "get_providers"});
    let (s, v) = ev.post("/ev/cagir", &anahtar, saglayici.clone()).await;
    assert_eq!((s, hata(&v)), (502, "komut_hatasi"));
    assert_eq!(v["hata"]["mesaj"], "site yanıt vermedi");
    ev.post("/ev/cagir", &anahtar, saglayici.clone()).await;
    let (s, v) = ev.post("/ev/cagir", &anahtar, saglayici.clone()).await;
    assert_eq!((s, hata(&v)), (429, "cok_istek"));
    assert!(v["hata"]["tekrarSn"].as_u64().unwrap() > 0);

    ev.post("/ev/esle/basla", "", json!({})).await;
    let (s, v) = ev.post("/ev/esle/basla", "", json!({})).await;
    assert_eq!((s, hata(&v)), (429, "cok_istek"));
    for beklenen in [401, 401, 429] {
        let (s, _) = ev.post("/ev/cagir", "yanlis", saglayici.clone()).await;
        assert_eq!(s, beklenen);
    }
}

/// Yalnız `izinli` kapı "internette" sayılır; öbürü ev ağındaki bir cihazdır.
async fn sunucu(app: Router, internette: bool) -> String {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    if internette {
        crate::net::allow_test_host(&l);
    }
    let adres = format!("http://{}", l.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(l, app).await });
    adres
}

async fn film_adresi(ev: &Ev, anahtar: &str) -> String {
    let film = json!({"komut": "extract_movie_stream", "veri": {"item": {}}});
    let (s, v) = ev.post("/ev/cagir", anahtar, film).await;
    assert_eq!(s, 200, "{v}");
    metin(&v["sonuc"]["streamUrl"])
}

#[tokio::test]
async fn yonlendirme_ev_agina_goturmez() {
    let modem = sunucu(
        Router::new().route("/admin", get(|| async { "MODEM" })),
        false,
    )
    .await;
    let hedef = format!("{modem}/admin");
    let git = move || {
        let hedef = hedef.clone();
        async move { (StatusCode::FOUND, [(header::LOCATION, hedef)]) }
    };
    let site = sunucu(
        Router::new()
            .route("/x.mp4", get(git.clone()))
            .route("/x.jpg", get(git.clone()))
            .route("/x.srt", get(git)),
        true,
    )
    .await;
    let kaynak = site.clone();
    let ev = kur_ile(kisa(), None, move |p, _| {
        Ok(json!({
            "streamUrl": p.proxy_stream_url(&format!("{kaynak}/x.mp4"), None),
            "afis": p.proxy_image_url(&format!("{kaynak}/x.jpg"), None),
            "altyazi": p.proxy_subtitle_url(&format!("{kaynak}/x.srt"), None),
        }))
    })
    .await;
    ev.kopru.ayarla(true).await.unwrap();
    let (anahtar, _) = ev.esle().await;
    let film = json!({"komut": "extract_movie_stream", "veri": {"item": {}}});
    let (_, v) = ev.post("/ev/cagir", &anahtar, film).await;
    for alan in ["streamUrl", "afis", "altyazi"] {
        let r = istemci_kur()
            .get(metin(&v["sonuc"][alan]))
            .send()
            .await
            .unwrap();
        assert!(!r.status().is_success(), "{alan}: {}", r.status());
        assert!(!r.text().await.unwrap().contains("MODEM"), "{alan}");
    }
    // Sağlayıcıların sayfa istekleri de aynı kurala uyar.
    for adres in [format!("{site}/x.mp4"), format!("{modem}/admin")] {
        assert!(crate::net::get_html(&adres, None).await.is_none());
    }
}

#[tokio::test]
async fn web_sayfasi_akis_olarak_verilmez() {
    let yayin = yayin().await;
    for (yol, beklenen) in [("sayfa", 415), ("disguise.ts", 200)] {
        let adres = format!("{yayin}/{yol}");
        let ev = kur_ile(kisa(), None, move |p, _| {
            Ok(json!({"streamUrl": p.proxy_stream_url(&adres, None)}))
        })
        .await;
        ev.kopru.ayarla(true).await.unwrap();
        let (anahtar, _) = ev.esle().await;
        let akis = film_adresi(&ev, &anahtar).await;
        let r = istemci_kur().get(akis).send().await.unwrap();
        assert_eq!(r.status(), beklenen, "{yol}");
    }
}

#[tokio::test]
async fn ekran_kapaliyken_esleme_baslamaz() {
    let ev = kur(kisa()).await;
    ev.kopru.ekran(false);
    let (s, v) = ev.post("/ev/esle/basla", "", json!({})).await;
    assert_eq!((s, hata(&v)), (403, "esleme_kapali"));
    assert!(ev.kopru.durum().kod.is_none());
    ev.kopru.ekran(true);
    ev.esle().await;
}

#[tokio::test]
async fn yanlis_kodlar_eslemeler_arasinda_birikir() {
    let ev = kur(Sinirlar {
        kod_omru: Duration::from_millis(300),
        ..kisa()
    })
    .await;
    let dene = |istek: Value, kod: &'static str| {
        ev.post("/ev/esle/bitir", "", json!({"istek": istek, "kod": kod}))
    };
    let (_, b) = ev.post("/ev/esle/basla", "", json!({})).await;
    for _ in 0..4 {
        let (s, _) = dene(b["istek"].clone(), baska_kod(&ev.kod())).await;
        assert_eq!(s, 403);
    }
    tokio::time::sleep(Duration::from_millis(400)).await;
    let (_, b) = ev.post("/ev/esle/basla", "", json!({})).await;
    assert_eq!(b["kalanDeneme"], 1);
    let (s, v) = dene(b["istek"].clone(), baska_kod(&ev.kod())).await;
    assert_eq!((s, hata(&v)), (429, "deneme_bitti"));
    // Kilit o cihaza aittir, başka TV eşleşebilir.
    let mut d = ev.kopru.0.kilitle();
    let simdi = Instant::now();
    let baska: IpAddr = "10.0.0.9".parse().unwrap();
    assert!(d.hak("127.0.0.1".parse().unwrap(), simdi).is_err());
    assert_eq!(d.hak(baska, simdi), Ok(EN_COK_DENEME));
    // Adres değiştirerek denemek toplam sınırdan sonra dakikada bire iner, eşleme kapanmaz.
    for i in 0..EN_COK_TOPLAM_DENEME {
        let ip = IpAddr::from([10, 0, 1, i as u8]);
        let _ = d.yanlis_kod(ip, simdi, DAKIKA);
    }
    assert!(d.hak(baska, simdi).is_err());
    assert_eq!(d.hak(baska, simdi + DAKIKA), Ok(EN_COK_DENEME));
}

#[tokio::test]
async fn bir_cihaz_eslemeyi_rehin_tutamaz() {
    let ev = kur(Sinirlar {
        kod_omru: Duration::from_millis(600),
        ..kisa()
    })
    .await;
    let bitis = || ev.kopru.0.kilitle().esleme.as_ref().unwrap().bitis;
    ev.post("/ev/esle/basla", "", json!({})).await;
    let ilk = bitis();
    tokio::time::sleep(Duration::from_millis(50)).await;
    // Bekleyen yokken yeniden başlatmak süreyi tazeler.
    let (_, b) = ev.post("/ev/esle/basla", "", json!({})).await;
    let ikinci = bitis();
    assert!(ikinci > ilk);
    // Başka bir TV geri çevrildi.
    ev.kopru.0.kilitle().esleme.as_mut().unwrap().bekleyen = true;
    let (s, _) = ev.post("/ev/esle/basla", "", json!({})).await;
    assert_eq!((s, bitis()), (200, ikinci));
    tokio::time::sleep(Duration::from_millis(700)).await;
    let (s, v) = ev.post("/ev/esle/basla", "", json!({})).await;
    assert_eq!((s, hata(&v)), (409, "esleme_mesgul"));
    assert!(ev.kopru.0.kilitle().esleme.is_none(), "{b}");
    // Sıra başkasındadır: aynı uçtan gelen ikinci bir adres eşleşir.
    ev.kopru.0.kilitle().sira_veren.as_mut().unwrap().0 = "10.0.0.9".parse().unwrap();
    ev.esle().await;
}

#[tokio::test]
async fn yarim_baglanti_kapanir_ve_sayisi_sinirlidir() {
    let ev = kur(Sinirlar {
        baslik: Duration::from_millis(500),
        ip_baglanti: 4,
        ..kisa()
    })
    .await;
    let port = ev.port().await;
    let mut hepsi = Vec::new();
    for _ in 0..10 {
        let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        let _ = s.write_all(b"GET /ev/kim HTTP/1.1\r\nHost: 127").await;
        hepsi.push(s);
    }
    let kapandi = |mut s: tokio::net::TcpStream, ms: u64| async move {
        let mut b = Vec::new();
        tokio::time::timeout(Duration::from_millis(ms), s.read_to_end(&mut b))
            .await
            .is_ok()
    };
    // Sınırı aşanlar hemen, öbürleri başlık süresi dolunca kapanır.
    for s in hepsi.split_off(4) {
        assert!(kapandi(s, 300).await);
    }
    for s in hepsi {
        assert!(kapandi(s, 2000).await);
    }
    // Yer yeniden açıldı; boşta bekleyen bağlantı da kapanır.
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .unwrap();
    let istek = format!("GET /ev/kim HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n");
    s.write_all(istek.as_bytes()).await.unwrap();
    let mut b = Vec::new();
    tokio::time::timeout(Duration::from_secs(3), s.read_to_end(&mut b))
        .await
        .expect("boşta bekleyen bağlantı kapanmadı")
        .unwrap();
    assert!(String::from_utf8_lossy(&b).contains("ozgurceizle"));
}

#[tokio::test]
async fn bir_tv_sinirsiz_akis_acamaz() {
    let yayin = yayin().await;
    let ev = kur_ile(kisa(), None, move |p, _| {
        Ok(json!({"streamUrl": p.proxy_stream_url(&format!("{yayin}/uzun.mp4"), None)}))
    })
    .await;
    ev.kopru.ayarla(true).await.unwrap();
    let (anahtar, _) = ev.esle().await;
    let akis = film_adresi(&ev, &anahtar).await;
    let http = istemci_kur();
    let mut acik = Vec::new();
    for _ in 0..TV_AKIS {
        let r = http.get(&akis).send().await.unwrap();
        assert_eq!(r.status(), 200);
        acik.push(r);
    }
    assert_eq!(http.get(&akis).send().await.unwrap().status(), 429);
    acik.clear();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(http.get(&akis).send().await.unwrap().status(), 200);
}

#[tokio::test]
async fn web_sitesi_kopruyu_goremez() {
    let ev = kur(kisa()).await;
    let port = ev.port().await;
    // Sonuncusu korumalı iframe: kaynağı TV paketininki gibi görünür.
    for kaynak in ["https://kotu.example", "http://127.0.0.1:8080", "null"] {
        for (yontem, yol) in [
            ("OPTIONS", "/ev/esle/basla"),
            ("POST", "/ev/esle/basla"),
            ("GET", "/ev/kim"),
            ("GET", "/ev/yok"),
        ] {
            let istek = format!(
                "{yontem} {yol} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: {kaynak}\r\n\
                 Content-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}"
            );
            let y = ham(port, &istek).await.to_lowercase();
            let beklenen = if yol == "/ev/yok" { "404" } else { "403" };
            assert!(y.starts_with(&format!("http/1.1 {beklenen}")), "{y}");
            assert!(!y.contains("access-control-allow-origin"), "{y}");
        }
    }
    assert!(ev.kopru.durum().kod.is_none());
}

/// Başlık satırları (sonda `\r\n`) verilen `GET`; küçük harfe çevrilmez.
async fn getir(port: u16, yontem: &str, yol: &str, basliklar: &str) -> String {
    let istek = format!(
        "{yontem} {yol} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{basliklar}Connection: close\r\n\r\n"
    );
    ham(port, &istek).await
}

#[tokio::test]
async fn sayfa_guvenli_basliklarla_verilir() {
    let ev = kur(kisa()).await;
    let port = ev.port().await;
    for yol in ["/", "/?tv", "/index.html"] {
        let y = getir(port, "GET", yol, "").await;
        assert!(y.starts_with("HTTP/1.1 200"), "{y}");
        assert!(y.ends_with(SAYFA), "{y}");
        for b in [
            "content-type: text/html; charset=utf-8",
            "cache-control: no-cache",
            "x-content-type-options: nosniff",
            "referrer-policy: no-referrer",
            "cross-origin-resource-policy: same-origin",
            "frame-ancestors 'none'",
            "object-src 'none'",
            // "\nalert(1)\n" özeti: tarayıcı gibi, satır sonları çevrilerek.
            "script-src http://127.0.0.1:PORT/assets/ 'sha256-OZET';",
            "worker-src http://127.0.0.1:PORT/assets/ blob:;",
        ] {
            let b = b.replace("PORT", &port.to_string());
            let b = b.replace("OZET", &{
                use base64::Engine;
                base64::engine::general_purpose::STANDARD.encode(sha256(&[b"\nalert(1)\n"]))
            });
            assert!(y.contains(&b), "{b}\n{y}");
        }
        assert!(!y.contains("access-control-allow-origin"), "{y}");
    }
    let y = getir(port, "GET", "/assets/a-1.js", "").await;
    assert!(y.contains("content-type: text/javascript"), "{y}");
    assert!(y.contains("immutable") && y.contains("nosniff"), "{y}");
    let betik = format!("script-src http://127.0.0.1:{port}/assets/;");
    assert!(y.contains(&betik), "{y}");
    let y = getir(port, "HEAD", "/logo.svg", "").await;
    assert!(y.starts_with("HTTP/1.1 200"), "{y}");
    assert!(y.contains("image/svg+xml") && !y.contains("<svg"), "{y}");
    let y = getir(port, "POST", "/", "Content-Length: 0\r\n").await;
    assert!(y.starts_with("HTTP/1.1 405"), "{y}");
}

#[tokio::test]
async fn sayfa_yolu_disari_cikamaz() {
    let ev = kur(kisa()).await;
    let port = ev.port().await;
    for yol in [
        "/../kopru.json",
        "/assets/../../kopru.json",
        "/%2e%2e/kopru.json",
        "/..%2fkopru.json",
        "/assets/..%5c..%5ckopru.json",
        "/assets/..\\..\\kopru.json",
        "//etc/a.json",
        "/C:/a.json",
        "/c%3A/a.json",
        "/.vite/manifest.json",
        "/assets/.gizli.js",
        "/assets//a-1.js",
        "/assets/",
        "/assets",
        "/a%00.js",
        "/main.ts",
        "/kopru.json.yeni",
        "/assets/yok.js",
        "/ev/index.html",
        "/ev",
        "http://127.0.0.1/../kopru.json",
    ] {
        let y = getir(port, "GET", yol, "").await;
        assert!(!y.contains("SIZINTI"), "{yol}: {y}");
        assert!(
            y.starts_with("HTTP/1.1 404") || y.starts_with("HTTP/1.1 400"),
            "{yol}: {y}"
        );
    }
    assert!(dosya_adi("").is_none() && dosya_adi("*").is_none());
    assert_eq!(dosya_adi("/").unwrap().0, "index.html");
    assert!(dosya_adi(&format!("/{}.js", "a".repeat(300))).is_none());
}

#[tokio::test]
async fn kapali_kopru_sayfa_vermez() {
    let ev = kur(kisa()).await;
    let port = ev.port().await;
    assert!(getir(port, "GET", "/", "").await.contains("200 OK"));
    ev.kopru.ayarla(false).await.unwrap();
    let baglandi = tokio::time::timeout(
        Duration::from_secs(3),
        tokio::net::TcpStream::connect(("127.0.0.1", port)),
    )
    .await;
    assert!(!baglandi.is_ok_and(|r| r.is_ok()));
}

#[tokio::test]
async fn sayfasiz_derleme_nedenini_soyler() {
    let proxy = StreamProxy::start().await.unwrap();
    let kopru = Kopru::kur(
        proxy,
        None,
        Arc::new(|_| Box::pin(async { Ok(json!([])) })),
        Arc::new(|| {}),
        Arc::new(|_| None),
        kisa(),
    );
    kopru.ayarla(true).await.unwrap();
    let port = kopru.0.kapi.lock().await.as_ref().unwrap().port;
    let y = getir(port, "GET", "/", "").await;
    assert!(y.starts_with("HTTP/1.1 503"), "{y}");
    assert!(y.contains("npm run build"), "{y}");
}

#[tokio::test]
async fn yalniz_kendi_sayfamizin_kaynagi_gecer() {
    let ev = kur(kisa()).await;
    let port = ev.port().await;
    const IPHONE: &str =
        "User-Agent: Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Safari/604.1\r\n";
    const TIZEN: &str = "User-Agent: Mozilla/5.0 (SMART-TV; Linux; Tizen 5.5)\r\n";
    let post = "Content-Type: application/json\r\nContent-Length: 2\r\n";
    let bizim = format!("http://127.0.0.1:{port}");
    for ua in [IPHONE, TIZEN] {
        let kaynak = format!("Origin: {bizim}\r\n{ua}");
        let y = getir(port, "GET", "/ev/kim", &kaynak).await;
        assert!(y.starts_with("HTTP/1.1 200"), "{y}");
        let y = getir(port, "GET", "/assets/a-1.js", &kaynak).await;
        assert!(y.starts_with("HTTP/1.1 200"), "{y}");
        // Gövdesi eksik bırakılan eşleme: kaynak geçti, istek kendi kuralına takıldı.
        let y = getir(port, "POST", "/ev/esle/bitir", &format!("{kaynak}{post}")).await;
        assert!(!y.contains("kaynak_yasak"), "{y}");
    }
    let baska = [
        format!("http://127.0.0.1:{}", port ^ 1),
        "http://127.0.0.1".into(),
        format!("https://127.0.0.1:{port}"),
        format!("http://127.0.0.2:{port}"),
        format!("http://localhost:{port}"),
        format!("http://127.0.0.1:{port}.kotu.example"),
        format!("{bizim}/"),
        format!("{bizim} {bizim}"),
        "https://kotu.example".into(),
        "null".into(),
        String::new(),
    ];
    for kaynak in &baska {
        for yol in ["/ev/kim", "/ev/esle/basla", "/", "/assets/a-1.js"] {
            let yontem = if yol.ends_with("basla") {
                "POST"
            } else {
                "GET"
            };
            let b = format!("Origin: {kaynak}\r\n{IPHONE}");
            let y = getir(port, yontem, yol, &b).await;
            assert!(y.contains("kaynak_yasak"), "{kaynak} {yol}: {y}");
            assert!(!y.contains("access-control-allow-origin"), "{y}");
        }
    }
    // İki kaynak başlığından biri bizimki olsa da geçmez.
    let b = format!("Origin: {bizim}\r\nOrigin: https://kotu.example\r\n{TIZEN}");
    let y = getir(port, "GET", "/ev/kim", &b).await;
    assert!(y.contains("kaynak_yasak"), "{y}");
    assert!(ev.kopru.durum().kod.is_none());
}

#[tokio::test]
async fn sayfadan_eslenen_cihaz_komut_calistirir() {
    let ev = kur(kisa()).await;
    let port = ev.port().await;
    let bizim = format!("http://127.0.0.1:{port}");
    let yolla = |yol: &'static str, anahtar: String, govde: Value| {
        istemci_kur()
            .post(format!("{bizim}{yol}"))
            .header("Origin", &bizim)
            .header(
                "User-Agent",
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15",
            )
            .bearer_auth(anahtar)
            .json(&govde)
            .send()
    };
    let b: Value = yolla("/ev/esle/basla", String::new(), json!({"dokunmatik": true}))
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(ev.kopru.durum().kod.unwrap().ad, "iPad");
    let bitir = json!({"istek": b["istek"], "kod": ev.kod()});
    let v: Value = yolla("/ev/esle/bitir", String::new(), bitir)
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let komut = json!({"komut": "get_providers"});
    let r = yolla("/ev/cagir", metin(&v["anahtar"]), komut)
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
}

/// Tarayıcı sayfasında eşler; (anahtar, tvId).
async fn sayfadan_esle(ev: &Ev) -> (String, String) {
    let port = ev.port().await;
    let bizim = format!("http://127.0.0.1:{port}");
    let yolla = |yol: &'static str, govde: Value| {
        istemci_kur()
            .post(format!("{bizim}{yol}"))
            .header("Origin", &bizim)
            .json(&govde)
            .send()
    };
    let b: Value = yolla("/ev/esle/basla", json!({}))
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let bitir = json!({"istek": b["istek"], "kod": ev.kod()});
    let v: Value = yolla("/ev/esle/bitir", bitir)
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    (metin(&v["anahtar"]), metin(&v["tvId"]))
}

/// Köprünün adresi değişmiş gibi: kayıt başka bir adreste yapılmış olur.
fn eski_adreste(ev: &Ev, id: &str) {
    let mut d = ev.kopru.0.kilitle();
    let t = d.tvler.iter_mut().find(|t| t.kayit.id == id).unwrap();
    assert_eq!(t.kayit.sayfa, Some("127.0.0.1".parse().unwrap()));
    t.kayit.sayfa = Some("127.0.0.9".parse().unwrap());
}

#[tokio::test]
async fn sayfanin_anahtari_kopru_adres_degistirince_gecmez() {
    let klasor = gecici_klasor("sayfa");
    let ev = kur_ile(kisa(), Some(klasor.clone()), |_, _| Ok(json!([]))).await;
    ev.kopru.ayarla(true).await.unwrap();
    let (paket, _) = ev.esle().await;
    let (anahtar, id) = sayfadan_esle(&ev).await;
    let komut = || json!({"komut": "get_providers"});
    let sayi = json!({"tvId": id, "sayi": "00".repeat(16)});
    assert_eq!(ev.post("/ev/cagir", &anahtar, komut()).await.0, 200);
    assert_eq!(ev.post("/ev/tani", "", sayi.clone()).await.0, 200);
    let yazilan = std::fs::read_to_string(klasor.join(DOSYA)).unwrap();
    assert_eq!(yazilan.matches("\"sayfa\":\"127.0.0.1\"").count(), 1);

    eski_adreste(&ev, &id);
    let (s, v) = ev.post("/ev/cagir", &anahtar, komut()).await;
    assert_eq!((s, hata(&v)), (401, "anahtar_gecersiz"));
    assert_eq!(ev.post("/ev/tani", "", sayi).await.0, 401);
    // `Host` istemcinin yazdığıdır; eski adresi yazmak yetmez.
    let istek = format!(
        "GET /ev/durum HTTP/1.1\r\nHost: 127.0.0.9:{}\r\nAuthorization: Bearer {anahtar}\r\n\
         Connection: close\r\n\r\n",
        ev.port().await
    );
    let y = ham(ev.port().await, &istek).await;
    assert!(y.starts_with("HTTP/1.1 401"), "{y}");
    // TV paketinin kaydı taşınır: sayfası köprüden gelmez, kaynağı adrese bağlı değildir.
    assert_eq!(ev.post("/ev/cagir", &paket, komut()).await.0, 200);
    let _ = std::fs::remove_dir_all(klasor);
}

#[tokio::test]
async fn uzun_sure_ugramayan_tarayici_duser() {
    let ev = kur(kisa()).await;
    let (paket, paket_id) = ev.esle().await;
    let (anahtar, id) = sayfadan_esle(&ev).await;
    let yaslandir = |ms: u64| {
        for t in &mut ev.kopru.0.kilitle().tvler {
            t.kayit.son_gorulme = simdi_ms() - ms;
        }
    };
    let komut = || json!({"komut": "get_providers"});
    yaslandir(SAYFA_OMRU_MS - 60_000);
    assert_eq!(ev.post("/ev/cagir", &anahtar, komut()).await.0, 200);
    yaslandir(SAYFA_OMRU_MS + 1);
    assert_eq!(ev.post("/ev/cagir", &anahtar, komut()).await.0, 401);
    assert_eq!(ev.post("/ev/cagir", &paket, komut()).await.0, 200);
    let kalan: Vec<String> = ev.kopru.durum().tvler.into_iter().map(|t| t.id).collect();
    assert!(!kalan.contains(&id) && kalan == [paket_id]);
}

#[tokio::test]
async fn baska_site_kopruyu_sezemez_ve_sayfayi_kilitleyemez() {
    let ev = kur(kisa()).await;
    let port = ev.port().await;
    let (_, id) = ev.esle().await;
    const CORP: &str = "cross-origin-resource-policy: same-origin";
    for yol in [
        "/",
        "/logo.svg",
        "/yok.js",
        "/ev/kim",
        "/ev/yok",
        "/ev/durum",
        "/ev/tani",
        "/img?k=x.y&u=https%3A%2F%2Fa.example",
        "/proxy?k=x.y&u=https%3A%2F%2Fa.example",
    ] {
        let y = getir(port, "GET", yol, "").await;
        assert!(y.contains(CORP), "{yol}: {y}");
    }
    let y = ham(
        port,
        "GET / HTTP/1.1\r\nHost: a.example\r\nConnection: close\r\n\r\n",
    )
    .await;
    assert!(y.contains("gecersiz_host") && y.contains(CORP), "{y}");
    // Samsung ve LG paketi afişi ve videoyu kendi kaynağına gömer.
    let tizen = "User-Agent: Mozilla/5.0 (SMART-TV; Linux; Tizen 5.5)\r\n";
    let y = getir(port, "GET", "/img?k=x.y&u=https%3A%2F%2Fa.example", tizen).await;
    assert!(!y.contains(CORP), "{y}");

    // `no-cors` istek `Origin` taşımaz ve geri çevrilemez; yalnız kendi sayacını doldurur.
    let mut son = String::new();
    for _ in 0..130 {
        son = getir(port, "GET", "/ev/kim", "").await;
    }
    assert!(son.starts_with("HTTP/1.1 429"), "{son}");
    let bizim = format!("Origin: http://127.0.0.1:{port}\r\nContent-Length: 0\r\n");
    let y = getir(port, "POST", "/ev/kim", &bizim).await;
    assert!(y.starts_with("HTTP/1.1 200"), "{y}");
    let y = getir(port, "GET", "/ev/kim", &format!("Origin: null\r\n{tizen}")).await;
    assert!(y.starts_with("HTTP/1.1 200"), "{y}");
    let sayi = json!({"tvId": id, "sayi": "00".repeat(16)});
    assert_eq!(ev.post("/ev/tani", "", sayi).await.0, 200);
}

#[tokio::test]
async fn aktarilan_dosya_sayfa_kaynaginda_betik_calistiramaz() {
    let ev = kur(kisa()).await;
    let y = getir(
        ev.port().await,
        "GET",
        "/img?k=x.y&u=https%3A%2F%2Fa.example",
        "",
    )
    .await;
    assert!(y.starts_with("HTTP/1.1 403"), "{y}");
    assert!(
        y.contains("content-security-policy: default-src 'none'; sandbox"),
        "{y}"
    );
}

#[test]
fn cihaz_adi_sabit_listeden() {
    let mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15";
    assert_eq!(cihaz_adi(mac, false), "Mac");
    assert_eq!(cihaz_adi(mac, true), "iPad");
    for (ua, ad) in [
        (
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) CriOS/126 Mobile/15E148",
            "iPhone",
        ),
        (
            "Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) Mobile/15E148",
            "iPad",
        ),
        (
            "Mozilla/5.0 (SMART-TV; Linux; Tizen 5.5) AppleWebKit/537.36",
            "Samsung TV",
        ),
        (
            "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 Chrome/79",
            "LG TV",
        ),
        (
            "Mozilla/5.0 (Linux; Android 9; Hisense) AppleWebKit/537.36 VIDAA/6.0",
            "Hisense TV",
        ),
        (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64; Xbox; Xbox Series X) Edg/126",
            "Xbox",
        ),
        (
            "Mozilla/5.0 (PlayStation; PlayStation 5/9.00) AppleWebKit/605.1.15",
            "PlayStation",
        ),
        (
            "Mozilla/5.0 (Linux; Android 9; AFTMM) AppleWebKit/537.36 Silk/120",
            "Fire TV",
        ),
        (
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Silk/120 Safari/537.36",
            "Amazon cihazı",
        ),
        (
            "Mozilla/5.0 (Linux; Android 12; BRAVIA 4K) AppleWebKit/537.36",
            "Android TV",
        ),
        (
            "Mozilla/5.0 (Linux; Android 14; K) Chrome/126 Mobile Safari/537.36",
            "Android telefon",
        ),
        (
            "Mozilla/5.0 (Linux; Android 14; K) Chrome/126 Safari/537.36",
            "Android cihaz",
        ),
        (
            "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) Chrome/126",
            "Chromebook",
        ),
        (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126",
            "Windows bilgisayar",
        ),
        (
            "Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0",
            "Linux bilgisayar",
        ),
        ("<b>kotu</b>", "Tarayıcı"),
        ("", "Tarayıcı"),
    ] {
        assert_eq!(cihaz_adi(ua, false), ad, "{ua}");
    }
}

#[tokio::test]
async fn kopru_anahtari_bildigini_kanitlar() {
    let ev = kur(kisa()).await;
    let (anahtar, tv) = ev.esle().await;
    let sayi = "00112233445566778899aabbccddeeff";
    let (s, v) = ev
        .post("/ev/tani", "", json!({"tvId": tv, "sayi": sayi}))
        .await;
    assert_eq!(s, 200);
    let ozet = sha256(&[anahtar.as_bytes()]);
    assert_eq!(v["kanit"], kanit(&ozet, sayi, "127.0.0.1".parse().unwrap()));
    // web/src/evKoprusu.test.ts aynı örneği doğrular.
    assert_eq!(
        kanit(
            &sha256(&["a".repeat(64).as_bytes()]),
            sayi,
            "10.0.0.5".parse().unwrap()
        ),
        "ffee4d1484cf825d831f7be4893a428a79a152a8d9785a91729d1e7f398578f4"
    );
    let (s, v) = ev
        .post("/ev/tani", "", json!({"tvId": "yok", "sayi": sayi}))
        .await;
    assert_eq!((s, hata(&v)), (401, "anahtar_gecersiz"));
    let (s, _) = ev
        .post("/ev/tani", "", json!({"tvId": tv, "sayi": "kisa"}))
        .await;
    assert_eq!(s, 400);
}

#[test]
fn yalniz_ayni_alt_ag() {
    let dene = |a: &str, b: &str, m: &str| {
        alt_agda(a.parse().unwrap(), b.parse().unwrap(), m.parse().unwrap())
    };
    assert!(dene("192.168.1.5", "192.168.1.9", "255.255.255.0"));
    assert!(dene("10.0.0.5", "10.0.200.9", "255.255.0.0"));
    // Operatörün ağındaki başka bir abone.
    assert!(!dene("10.44.3.2", "10.44.9.7", "255.255.255.252"));
    assert!(!dene("192.168.1.5", "192.168.2.9", "255.255.255.0"));
    assert!(!dene("100.64.0.2", "100.64.0.3", "255.255.255.0"));
    assert!(!dene("192.168.1.5", "8.8.8.8", "0.0.0.0"));
    assert!(ayni_ag(
        "127.0.0.1".parse().unwrap(),
        "127.0.0.1".parse().unwrap()
    ));
}

/// Uçtan uca sınama için yerel bir kaynak: dizini ve akışı yalnız bu bilgisayardadır.
struct YerelKaynak {
    taban: String,
}

impl YerelKaynak {
    fn hepsi(&self) -> Vec<MediaItem> {
        let adlar = [
            "Ejderin Kızı",
            "Köprüdeki Yabancı",
            "Çayırın Kralı",
            "Pazar Yeri",
            "Yeşil Hat",
            "Su Kenarı",
            "Kızıl Kanatlar",
            "Son Nöbet",
            "Sisli Tepe",
            "Uzak Liman",
        ];
        let dizi = |i: usize| i % 3 == 1;
        adlar
            .iter()
            .enumerate()
            .map(|(i, ad)| MediaItem {
                title: ad.to_string(),
                url: format!("https://yerel.example/icerik/{i}"),
                poster: format!("{}/afis/{i}", self.taban),
                year: Some((2010 + i).to_string()),
                description: Some(format!("{ad} için kısa bir örnek açıklama.")),
                media_type: if dizi(i) {
                    crate::models::MediaType::Series
                } else {
                    crate::models::MediaType::Movie
                },
                ..Default::default()
            })
            .collect()
    }
}

#[async_trait::async_trait]
impl crate::providers::trait_def::MediaProvider for YerelKaynak {
    fn id(&self) -> &'static str {
        "yerel"
    }
    fn name(&self) -> &'static str {
        "Yerel"
    }
    fn priority(&self) -> u8 {
        1
    }
    fn supports_series(&self) -> bool {
        true
    }
    async fn search(&self, q: &str) -> Vec<MediaItem> {
        let q = crate::net::normalize_title(q);
        let mut l = self.hepsi();
        l.retain(|i| crate::net::normalize_title(&i.title).contains(&q));
        l
    }
    async fn get_popular(&self) -> Vec<MediaItem> {
        self.hepsi()
    }
    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let mut i = self.hepsi().into_iter().find(|i| i.url == url)?;
        if i.media_type == crate::models::MediaType::Series {
            i.episodes = (1..=4)
                .map(|n| EpisodeItem {
                    title: format!("{n}. Bölüm"),
                    url: format!("{url}/bolum-{n}"),
                    season: 1,
                    episode: n,
                })
                .collect();
        }
        Some(i)
    }
    async fn extract_stream(&self, url: &str) -> Option<crate::models::StreamResult> {
        url.starts_with("https://yerel.example/icerik/")
            .then(|| crate::models::StreamResult {
                stream_url: format!("{}/hls/v.m3u8", self.taban),
                referer: "https://yerel.example/".into(),
                quality: "1080p".into(),
                is_hls: true,
                subtitles: vec![crate::models::SubtitleTrack {
                    file: format!("{}/altyazi.srt", self.taban),
                    label: "Türkçe".into(),
                    language: "tr".into(),
                    default: true,
                }],
                ..Default::default()
            })
    }
}

/// Paketteki TV sayfasının gerçek köprüyle sınanması için: gerçek komut yolu, yerel kaynak.
/// `KOPRU_HLS` HLS klasörü, `KOPRU_KLASOR` kayıt klasörü. 127.0.0.1:47331 yönetim kapısıdır
/// (`/kod`, `/ac`, `/kapat`, `/ekran`, `/kaldir`, `/durum`, `/bitir`).
#[tokio::test(flavor = "multi_thread")]
#[ignore = "elle: tarayıcıyla uçtan uca sınama sunucusu"]
async fn uctan_uca_sunucu() {
    use axum::extract::Path;
    let hls = PathBuf::from(std::env::var("KOPRU_HLS").unwrap());
    let klasor = PathBuf::from(std::env::var("KOPRU_KLASOR").unwrap());
    // Derlenmiş ön yüz: http://127.0.0.1:47330/ adresinden açılır. Her istekte diskten okunur.
    let dist = std::env::var_os("KOPRU_DIST").map(PathBuf::from);
    let taban = sunucu(
        Router::new()
            .route(
                "/hls/:dosya",
                get(move |Path(ad): Path<String>| {
                    let yol = hls.join(ad);
                    async move { std::fs::read(yol).map_err(|_| StatusCode::NOT_FOUND) }
                }),
            )
            .route(
                "/altyazi.srt",
                get(|| async { "1\n00:00:00,000 --> 00:10:00,000\nTürkçe altyazı örneği\n" }),
            )
            .route(
                "/afis/:no",
                get(|Path(no): Path<u32>| async move {
                    let renk = no * 47 % 360;
                    let svg = format!(
                        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"342\" height=\"513\">\
                         <rect width=\"342\" height=\"513\" fill=\"hsl({renk},45%,30%)\"/>\
                         <circle cx=\"171\" cy=\"210\" r=\"110\" fill=\"hsl({renk},60%,55%)\"/></svg>"
                    );
                    ([(header::CONTENT_TYPE, "image/svg+xml")], svg)
                }),
            ),
        true,
    )
    .await;
    let state = Arc::new(crate::AppState {
        aggregator: Arc::new(crate::aggregator::Aggregator::with_providers(vec![
            Arc::new(YerelKaynak { taban }),
        ])),
        proxy: StreamProxy::start().await.unwrap(),
    });
    let calisan = state.clone();
    let kopru = Kopru::kur(
        state.proxy.clone(),
        Some(klasor),
        Arc::new(move |cagri| {
            let state = calisan.clone();
            Box::pin(async move {
                // Canlı kanal listesi internetten gelir; burada yok.
                if matches!(cagri, Cagri::CanliKanallar { .. }) {
                    return Ok(json!([]));
                }
                crate::kopru_cagir(&state, cagri).await
            })
        }),
        Arc::new(|| {}),
        Arc::new(move |ad| std::fs::read(dist.as_ref()?.join(ad)).ok()),
        Sinirlar {
            adres: Ipv4Addr::LOCALHOST,
            ..Default::default()
        },
    );
    kopru.baslat().await;
    let bitti = CancellationToken::new();
    let son = bitti.clone();
    let yonetim = Router::new().route(
        "/:is",
        get(move |Path(is): Path<String>| {
            let (k, son) = (kopru.clone(), son.clone());
            async move {
                match is.as_str() {
                    "ac" => k.ayarla(true).await.unwrap(),
                    "kapat" => k.ayarla(false).await.unwrap(),
                    "ekran" => k.ekran(true),
                    "kaldir" => {
                        for tv in k.durum().tvler {
                            k.tv_kaldir(&tv.id).unwrap();
                        }
                    }
                    "bitir" => son.cancel(),
                    _ => {}
                }
                Json(k.durum())
            }
        }),
    );
    let l = tokio::net::TcpListener::bind("127.0.0.1:47331")
        .await
        .unwrap();
    axum::serve(l, yonetim)
        .with_graceful_shutdown(bitti.cancelled_owned())
        .await
        .unwrap();
}
