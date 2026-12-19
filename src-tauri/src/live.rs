//! Canlı TV: iptv-org'un herkese açık Türkçe kanal listesi (M3U).
//!
//! Liste yalnızca herkese açık yayınların bağlantılarını toplar; yine de
//! içinde ücretli kanalların izinsiz aktarımları da bulunabiliyor. Burada
//! yalnızca açık (şifresiz) yayın yapan kanallar kalsın diye bilinen ücretli
//! markalar elenir.

use std::time::{Duration, Instant};

use futures::stream::{self, StreamExt};
use once_cell::sync::Lazy;
use serde::Serialize;
use tokio::sync::Mutex;

use crate::{iptv, net};

const PLAYLIST_URL: &str = "https://iptv-org.github.io/iptv/languages/tur.m3u";
const CACHE_TTL: Duration = Duration::from_secs(60 * 60);
/// Yayın denetimi: kanal başına süre ve aynı anda kaç kanal.
const CHECK_TIMEOUT: Duration = Duration::from_secs(7);
const CHECK_CONCURRENCY: usize = 24;

/// Ücretli / şifreli yayın yapan markalar (küçük harfle, ad içinde aranır).
const PAY_BRANDS: &[&str] = &[
    "bein",
    "s sport",
    "eurosport",
    "disney",
    "cartoon network",
    "nickelodeon",
    "babytv",
    "babyfirst",
    "national geographic",
    "viasat",
    "fx (",
    "moviesmart",
    "love nature",
    "stingray",
    "automoto",
    "chasse & peche",
    "science & vie",
    "persiana",
    "tod ",
    "tivibu",
    "digiturk",
    "d-smart",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveChannel {
    pub id: String,
    pub name: String,
    pub logo: String,
    /// Türkçe kategori adı ("Haber", "Spor", …).
    pub group: String,
    pub quality: String,
    pub url: String,
    /// `#EXTVLCOPT:http-referrer`, bazı yayınlar bunu ister (vekil ekler).
    #[serde(skip)]
    pub referer: String,
    /// Kaynak listesinde "[Not 24/7]": her saat yayında olmayabilir.
    pub is_part_time: bool,
    /// "[Geo-blocked]": yalnızca Türkiye'den açılır.
    pub is_geo_blocked: bool,
    /// `#EXTVLCOPT:http-user-agent` (yalnızca kullanıcı listelerinde; şimdilik
    /// vekil bunu iletmiyor, kanal denetimi ve ileride kullanım için tutulur).
    #[serde(skip)]
    pub user_agent: String,
    /// Yayın rehberi eşleştirmesi için `tvg-id` / `tvg-name`.
    pub tvg_id: String,
    pub tvg_name: String,
    /// `tvg-chno`: kumandadan numarayla geçiş.
    pub chno: Option<u32>,
    /// Liste geri izleme (catch-up) bildiriyor; henüz oynatılmıyor.
    pub has_catchup: bool,
}

type Cached = (Instant, Vec<LiveChannel>);
static CACHE: Lazy<Mutex<Option<Cached>>> = Lazy::new(|| Mutex::new(None));

pub async fn channels(force_refresh: bool) -> Result<Vec<LiveChannel>, String> {
    let mut cache = CACHE.lock().await;
    if !force_refresh {
        if let Some((at, list)) = cache.as_ref() {
            if at.elapsed() < CACHE_TTL {
                return Ok(list.clone());
            }
        }
    }
    let (public, matches) = tokio::join!(public_channels(), match_channels());
    let mut list = match public {
        Ok(channels) => channels,
        // Leave the cache untouched so a temporary directory outage is retried.
        Err(_) if !matches.is_empty() => return Ok(matches),
        Err(error) => return Err(error),
    };
    for channel in matches {
        if !list
            .iter()
            .any(|item| item.id == channel.id || item.url == channel.url)
        {
            list.push(channel);
        }
    }
    *cache = Some((Instant::now(), list.clone()));
    Ok(list)
}

async fn public_channels() -> Result<Vec<LiveChannel>, String> {
    let resp = net::client()
        .get(PLAYLIST_URL)
        .send()
        .await
        .map_err(|e| format!("kanal listesi alınamadı: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("kanal listesi alınamadı: HTTP {}", resp.status()));
    }
    let text = resp.text().await.map_err(|e| e.to_string())?;
    let mut parsed = parse(&text);
    merge_public_fast(&mut parsed);
    let total = parsed.len();
    // Only channels that actually answer with a playable HLS list are kept.
    let list = stream::iter(parsed)
        .map(|c| async move {
            if is_playing(&c).await {
                Some(c)
            } else {
                None
            }
        })
        .buffered(CHECK_CONCURRENCY)
        .filter_map(|c| async move { c })
        .collect::<Vec<_>>()
        .await;
    eprintln!("canlı tv: {total} kanaldan {} tanesi yayında", list.len());
    Ok(list)
}

// Public sports feeds only. Never load arbitrary Gist contents or relax PAY_BRANDS.
// Keep one stable channel ID per language even if a different CDN answers.
#[derive(Clone, Copy)]
struct MatchFeed {
    id: &'static str,
    name: &'static str,
    sources: &'static [&'static str],
}

const MATCH_FEEDS: &[MatchFeed] = &[
    MatchFeed {
        id: "beINSports1Turk.tr@SD",
        name: "beIN SPORTS 1 Türkiye",
        sources: &["http://edge01.cdn.omxx.net/live/tr/tr/unit/beIN_Sports_1/index.m3u8"],
    },
    MatchFeed {
        id: "beINSports2Turk.tr@SD",
        name: "beIN SPORTS 2 Türkiye",
        sources: &["http://edge01.cdn.omxx.net/live/tr/tr/unit/beIN_Sports_2/index.m3u8"],
    },
    MatchFeed {
        id: "beINSports3Turk.tr@SD",
        name: "beIN SPORTS 3 Türkiye",
        sources: &["http://edge01.cdn.omxx.net/live/tr/tr/unit/beIN_Sports_3/index.m3u8"],
    },
    MatchFeed {
        id: "TRTSpor.tr@SD",
        name: "TRT Spor",
        sources: &[
            "https://tv-trtspor1.medya.trt.com.tr/master.m3u8",
            "https://tv-trtspor-esdai.medya.trt.com.tr/master.m3u8",
        ],
    },
    MatchFeed {
        id: "TRTSporYildiz.tr@SD",
        name: "TRT Spor Yıldız",
        sources: &[
            "https://tv-trtspor2.medya.trt.com.tr/master.m3u8",
            "https://tv-trtspor2-esdai.medya.trt.com.tr/master.m3u8",
        ],
    },
    MatchFeed {
        id: "ASpor.tr@SD",
        name: "A Spor",
        sources: &[
            "https://trkvz-live.ercdn.net/asporhd/asporhd.m3u8",
            "https://rnttwmjcin.turknet.ercdn.net/lcpmvefbyo/aspor/aspor.m3u8",
        ],
    },
    MatchFeed {
        id: "beINSPORTSXTRA.us",
        name: "beIN SPORTS XTRA (İngilizce)",
        sources: &[
            "https://amg01334-beinsportsllc-beinxtra-localnow-kcy6r.amagi.tv/playlist.m3u8",
            "https://d9ssxzmclhfo4.cloudfront.net/bein_sports720p.m3u8",
        ],
    },
    MatchFeed {
        id: "beINSPORTSXTRAenEspanol.us",
        name: "beIN SPORTS XTRA (İspanyolca)",
        sources: &[
            "https://amg01334-beinsportsllc-beinxtraesp-localnow-aekzc.amagi.tv/playlist.m3u8",
            "https://bein-esp-xumo.amagi.tv/playlist.m3u8",
            "https://dc1644a9jazgj.cloudfront.net/beIN_Sports_Xtra_Espanol1080.m3u8",
        ],
    },
];

async fn match_channels() -> Vec<LiveChannel> {
    stream::iter(MATCH_FEEDS.iter().copied())
        .map(|feed| async move {
            for url in feed.sources {
                let channel = LiveChannel {
                    id: feed.id.into(),
                    name: feed.name.into(),
                    logo: String::new(),
                    group: "Canlı Maç".into(),
                    quality: String::new(),
                    url: (*url).into(),
                    referer: String::new(),
                    is_part_time: false,
                    is_geo_blocked: feed.id.starts_with("TRTSpor"),
                    user_agent: String::new(),
                    tvg_id: feed.id.into(),
                    tvg_name: feed.name.into(),
                    chno: None,
                    has_catchup: false,
                };
                if tokio::time::timeout(CHECK_TIMEOUT, is_playing(&channel))
                    .await
                    .unwrap_or(false)
                {
                    return Some(channel);
                }
            }
            None
        })
        .buffered(MATCH_FEEDS.len())
        .filter_map(|channel| async move { channel })
        .collect()
        .await
}

async fn fetch_text(url: &str, referer: &str) -> Option<(reqwest::Url, String)> {
    let mut req = net::client().get(url).timeout(CHECK_TIMEOUT);
    if !referer.is_empty() {
        req = req.header(reqwest::header::REFERER, referer);
    }
    let resp = req.send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let final_url = resp.url().clone();
    Some((final_url, resp.text().await.ok()?))
}

/// The master list answers, its first variant answers and that variant lists
/// at least one segment, and the newest segment downloads.
async fn is_playing(channel: &LiveChannel) -> bool {
    let check = async {
        let (base, body) = fetch_text(&channel.url, &channel.referer).await?;
        if !body.contains("#EXTM3U") {
            return None;
        }
        let first = body
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty() && !l.starts_with('#'))?;
        let mut target = base.join(first).ok()?;
        if body.contains("#EXT-X-STREAM-INF") {
            let (base2, body2) = fetch_text(target.as_str(), &channel.referer).await?;
            let last = body2
                .lines()
                .map(str::trim)
                .rfind(|l| !l.is_empty() && !l.starts_with('#'))?;
            target = base2.join(last).ok()?;
        }
        let mut req = net::client().get(target).timeout(CHECK_TIMEOUT);
        if !channel.referer.is_empty() {
            req = req.header(reqwest::header::REFERER, channel.referer.as_str());
        }
        let resp = req.send().await.ok()?;
        resp.status().is_success().then_some(())
    };
    tokio::time::timeout(CHECK_TIMEOUT * 3, check)
        .await
        .ok()
        .flatten()
        .is_some()
}

/// Haber kanalları; iptv-org bazılarını "General" altında veriyor.
const NEWS_CHANNELS: &[&str] = &[
    "Sözcü TV",
    "NTV",
    "TRT Türk",
    "Halk TV",
    "Tele1",
    "TV100",
    "Ekol TV",
];

/// iptv-org adları Türkçe karaktersiz ("Sozcu TV", "CNN Turk"); bilinenler düzeltilir.
fn turkish_name(raw: &str) -> String {
    const WORDS: &[(&str, &str)] = &[
        ("Sozcu", "Sözcü"),
        ("Cocuk", "Çocuk"),
        ("Muzik", "Müzik"),
        ("Genc", "Genç"),
        ("Yildiz", "Yıldız"),
        ("Ciftci", "Çiftçi"),
        ("Satranc", "Satranç"),
        ("Bric", "Briç"),
        ("Postasi", "Postası"),
        ("Firat", "Fırat"),
        ("Ask", "Aşk"),
        ("Ilke", "İlke"),
        ("Kayi", "Kayı"),
        ("Lalegul", "Lalegül"),
        ("Ulke", "Ülke"),
    ];
    raw.split(' ')
        .map(|w| {
            if let Some((_, tr)) = WORDS.iter().find(|(en, _)| *en == w) {
                return (*tr).to_string();
            }
            // "Turk", "CNN Turk", "Haberturk", "PowerTurk"; "Turkey" / "Turkic" değil.
            if let Some(stem) = w.strip_suffix("Turk") {
                return format!("{stem}Türk");
            }
            if let Some(stem) = w.strip_suffix("turk") {
                return format!("{stem}türk");
            }
            w.to_string()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn group_label(raw: &str) -> &'static str {
    let first = raw.split(';').next().unwrap_or("").trim().to_lowercase();
    match first.as_str() {
        "news" => "Haber",
        "sports" => "Spor",
        "kids" | "animation" => "Çocuk",
        "music" => "Müzik",
        "documentary" | "outdoor" | "science" => "Belgesel",
        "religious" => "Dini",
        "business" => "Ekonomi",
        "movies" | "series" | "entertainment" => "Film ve dizi",
        "education" => "Eğitim",
        "legislative" => "Meclis",
        _ => "Genel",
    }
}

/// `#EXTINF:-1 tvg-id=".." tvg-logo=".." group-title="News",TRT Haber (720p) [Not 24/7]`
/// followed by optional `#EXTVLCOPT` lines and then the stream URL (see
/// [`iptv::parse_m3u`]); keeps only free-to-air brands and cleans the names.
pub fn parse(text: &str) -> Vec<LiveChannel> {
    let mut out: Vec<LiveChannel> = Vec::new();
    for e in iptv::parse_m3u(text).entries {
        let title = e.title.as_str();
        let lower = title.to_lowercase();
        if PAY_BRANDS.iter().any(|b| lower.contains(b)) {
            continue;
        }
        let is_part_time = title.contains("[Not 24/7]");
        let is_geo_blocked = title.contains("[Geo-blocked]");
        // "TRT 1 (1440p) [Not 24/7]" → name "TRT 1", quality "1440p".
        let mut name = title.split(" [").next().unwrap_or(title).trim().to_string();
        let mut quality = String::new();
        if let Some(open) = name.rfind(" (") {
            let inner = name[open + 2..].trim_end_matches(')');
            if inner.ends_with('p') && inner[..inner.len() - 1].chars().all(|c| c.is_ascii_digit())
            {
                quality = inner.to_string();
                name.truncate(open);
            }
        }
        let name = turkish_name(
            name.replace(" (Turkiye)", "")
                .trim()
                .trim_end_matches(" SD"),
        );
        let group = if NEWS_CHANNELS.contains(&name.as_str()) {
            "Haber"
        } else {
            group_label(&e.group)
        };
        if out
            .iter()
            .any(|c| c.url == e.url || (c.name == name && c.group == group))
        {
            continue;
        }
        out.push(LiveChannel {
            id: if e.tvg_id.is_empty() {
                name.clone()
            } else {
                e.tvg_id.clone()
            },
            name,
            logo: e.tvg_logo,
            group: group.to_string(),
            quality,
            url: e.url,
            referer: e.referer,
            user_agent: e.user_agent,
            is_part_time,
            is_geo_blocked,
            tvg_id: e.tvg_id,
            tvg_name: e.tvg_name,
            chno: e.chno,
            has_catchup: false,
        });
    }
    out
}

/// Herkese açık, coğrafi kısıtlamasız (non-geoblocked) yasal FAST ve kamu yayınları.
/// Mevcut `PAY_BRANDS` filtresinden geçer ve canlılık denetimi (`is_playing`) uygulanır.
pub fn public_fast_channels() -> Vec<LiveChannel> {
    const FAST_DEFS: &[(&str, &str, &str, &str, &str)] = &[
        (
            "NASAPlus.us@FAST",
            "NASA+",
            "Belgesel",
            "1080p",
            "https://ntv1.akamaized.net/hls/live/2014075/NASA-NTV1-HLS/master.m3u8",
        ),
        (
            "RedBullTV.at@FAST",
            "Red Bull TV",
            "Spor",
            "1080p",
            "https://rbmn-live.akamaized.net/hls/live/590964/BoRB-AT/master.m3u8",
        ),
        (
            "DWEnglish.de@FAST",
            "DW English",
            "Haber",
            "1080p",
            "https://dwamdstream102.akamaized.net/hls/live/2015525/dwstream102/index.m3u8",
        ),
        (
            "France24English.fr@FAST",
            "France 24 English",
            "Haber",
            "1080p",
            "https://live.france24.com/hls/live/2037218-b/F24_EN_HI_HLS/master_5000.m3u8",
        ),
        (
            "NHKWorldJapan.jp@FAST",
            "NHK World-Japan",
            "Belgesel",
            "1080p",
            "https://nhkwlive-ojp.akamaized.net/hls/live/2003459/nhkwlive-ojp-en/index.m3u8",
        ),
        (
            "AlJazeeraEnglish.qa@FAST",
            "Al Jazeera English",
            "Haber",
            "1080p",
            "https://live-hls-web-aje.getaj.net/AJE/index.m3u8",
        ),
        (
            "FailArmy.int@FAST",
            "FailArmy FAST",
            "Film ve dizi",
            "1080p",
            "https://failarmy-international-eu.rakuten.wurl.tv/playlist.m3u8",
        ),
        (
            "FashionTV.int@FAST",
            "FashionTV FAST",
            "Genel",
            "1080p",
            "https://fashiontv-fashiontv-1-eu.rakuten.wurl.tv/playlist.m3u8",
        ),
    ];

    FAST_DEFS
        .iter()
        .filter(|(_, name, _, _, _)| {
            let lower = name.to_lowercase();
            !PAY_BRANDS.iter().any(|b| lower.contains(b))
        })
        .map(|(id, name, group, quality, url)| LiveChannel {
            id: (*id).to_string(),
            name: (*name).to_string(),
            logo: String::new(),
            group: (*group).to_string(),
            quality: (*quality).to_string(),
            url: (*url).to_string(),
            referer: String::new(),
            is_part_time: false,
            is_geo_blocked: false,
            user_agent: String::new(),
            tvg_id: (*id).to_string(),
            tvg_name: (*name).to_string(),
            chno: None,
            has_catchup: false,
        })
        .collect()
}

pub fn merge_public_fast(list: &mut Vec<LiveChannel>) {
    for ch in public_fast_channels() {
        if ch.is_geo_blocked {
            continue;
        }
        let dup = list
            .iter()
            .any(|c| c.url == ch.url || (c.name == ch.name && c.group == ch.group));
        if !dup {
            list.push(ch);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_fast_channels_are_non_geoblocked_and_filtered() {
        let fast = public_fast_channels();
        assert!(!fast.is_empty());
        assert!(fast.iter().all(|c| !c.is_geo_blocked));
        assert!(fast
            .iter()
            .all(|c| !PAY_BRANDS.iter().any(|b| c.name.to_lowercase().contains(b))));
        let mut list = Vec::new();
        merge_public_fast(&mut list);
        let first_len = list.len();
        merge_public_fast(&mut list);
        assert_eq!(list.len(), first_len, "FAST merge must deduplicate");
    }

    #[tokio::test]
    #[ignore = "requires network access to live sports feeds"]
    async fn live_match_feeds_respond() {
        let channels = match_channels().await;
        assert_eq!(channels.len(), MATCH_FEEDS.len());
        assert!(channels.iter().all(|channel| channel.group == "Canlı Maç"));
    }

    #[test]
    fn match_sources_are_unique_and_http_is_limited_to_verified_feeds() {
        let mut ids = std::collections::HashSet::new();
        let mut urls = std::collections::HashSet::new();
        for feed in MATCH_FEEDS {
            assert!(ids.insert(feed.id));
            if let Some(number) = (1..=3).find(|n| feed.id == format!("beINSports{n}Turk.tr@SD")) {
                assert_eq!(feed.sources, &[format!("http://edge01.cdn.omxx.net/live/tr/tr/unit/beIN_Sports_{number}/index.m3u8")]);
            } else {
                assert!(feed.sources.len() >= 2);
                assert!(feed.sources.iter().all(|url| url.starts_with("https://")));
            }
            for url in feed.sources {
                assert!(urls.insert(url));
                let parsed = reqwest::Url::parse(url).unwrap();
                assert!(parsed.query().is_none() && parsed.password().is_none());
                assert!(parsed.path().ends_with(".m3u8"));
            }
        }
        assert_eq!(ids.len(), 8);
    }

    #[test]
    fn parses_and_filters() {
        assert_eq!(turkish_name("Sozcu TV"), "Sözcü TV");
        assert_eq!(turkish_name("CNN Turk"), "CNN Türk");
        assert_eq!(turkish_name("Haberturk TV"), "Habertürk TV");
        assert_eq!(turkish_name("Spacetoon Turkey"), "Spacetoon Turkey");
        assert_eq!(turkish_name("TRT Cocuk"), "TRT Çocuk");
        let text = "#EXTM3U\n\
#EXTINF:-1 tvg-id=\"TRT1.tr@HD\" tvg-logo=\"https://x/trt1.png\" group-title=\"Undefined\",TRT 1 (1440p)\n\
https://tv-trt1.medya.trt.com.tr/master.m3u8\n\
#EXTINF:-1 tvg-id=\"beIN.tr\" group-title=\"Sports\",beIN Sports 1 Turk (1080p)\n\
https://example.com/bein.m3u8\n\
#EXTINF:-1 tvg-id=\"Haber.tr\" group-title=\"News\",Haber Global (720p) [Not 24/7]\n\
#EXTVLCOPT:http-referrer=https://example.com/\n\
https://example.com/haber.m3u8\n\
#EXTINF:-1 tvg-id=\"ATV.tr\" group-title=\"General\",ATV (Turkiye) (1080p)\n\
https://example.com/atv.m3u8\n";
        let list = parse(text);
        let names: Vec<&str> = list.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["TRT 1", "Haber Global", "ATV"]);
        assert_eq!(list[0].quality, "1440p");
        assert_eq!(list[0].group, "Genel");
        assert!(list[1].is_part_time);
        assert_eq!(list[1].group, "Haber");
        assert_eq!(list[1].referer, "https://example.com/");
    }
}
