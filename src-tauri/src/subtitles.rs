//! İnternetten altyazı (OpenSubtitles).
//!
//! Kullanıcı ayarlarda kendi OpenSubtitles API anahtarını girer; anahtar her
//! istekle gelir, burada saklanmaz. Arama IMDb kimliğiyle (yoksa adla) yapılır,
//! seçilen dosya indirilip metin olarak döner; oynatıcı onu yerel altyazı gibi
//! ekler. OpenSubtitles tarayıcıdan gelen istekleri kabul etmediği için iş
//! burada yapılır.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::net;

const API: &str = "https://api.opensubtitles.com/api/v1";
const USER_AGENT: &str = concat!("ozgurceizle v", env!("CARGO_PKG_VERSION"));
const TIMEOUT: Duration = Duration::from_secs(12);
/// Bir altyazı dosyası bundan büyük olamaz.
const MAX_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleQuery {
    pub imdb_id: Option<String>,
    #[serde(default)]
    pub title: String,
    pub year: Option<String>,
    pub season: Option<u32>,
    pub episode: Option<u32>,
    /// "tr,en" gibi.
    #[serde(default)]
    pub languages: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleHit {
    pub file_id: u64,
    pub language: String,
    pub release: String,
    pub downloads: u64,
    pub hearing_impaired: bool,
}

fn imdb_number(raw: &str) -> Option<String> {
    let digits = raw.trim().trim_start_matches("tt").trim_start_matches('0');
    (!digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit())).then(|| digits.to_string())
}

/// The search's query string, parameters sorted by name as the API asks.
pub fn search_params(q: &SubtitleQuery) -> Vec<(&'static str, String)> {
    let mut params: Vec<(&'static str, String)> = Vec::new();
    let is_episode = q.season.is_some() && q.episode.is_some();
    if let Some(ep) = q.episode.filter(|_| is_episode) {
        params.push(("episode_number", ep.to_string()));
    }
    let imdb = q.imdb_id.as_deref().and_then(imdb_number);
    match (&imdb, is_episode) {
        (Some(id), true) => params.push(("parent_imdb_id", id.clone())),
        (Some(id), false) => params.push(("imdb_id", id.clone())),
        (None, _) => {}
    }
    let languages: Vec<String> = q
        .languages
        .split(',')
        .map(|l| l.trim().to_ascii_lowercase())
        .filter(|l| l.len() == 2 && l.chars().all(|c| c.is_ascii_lowercase()))
        .collect();
    params.push((
        "languages",
        if languages.is_empty() {
            "tr".to_string()
        } else {
            languages.join(",")
        },
    ));
    if imdb.is_none() {
        params.push(("query", q.title.trim().to_lowercase()));
    }
    if let Some(s) = q.season.filter(|_| is_episode) {
        params.push(("season_number", s.to_string()));
    }
    if imdb.is_none() && !is_episode {
        if let Some(y) = q.year.as_deref().map(str::trim).filter(|y| y.len() == 4) {
            params.push(("year", y.to_string()));
        }
    }
    params.sort_by_key(|(k, _)| *k);
    params
}

/// Hits of a search answer, the wanted languages in order, then by downloads.
pub fn parse_hits(body: &Value, languages: &str) -> Vec<SubtitleHit> {
    let order: Vec<String> = languages
        .split(',')
        .map(|l| l.trim().to_ascii_lowercase())
        .collect();
    let rank = |lang: &str| order.iter().position(|l| l == lang).unwrap_or(order.len());
    let mut hits: Vec<SubtitleHit> = body["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|d| {
            let a = &d["attributes"];
            Some(SubtitleHit {
                file_id: a["files"].as_array()?.first()?["file_id"].as_u64()?,
                language: a["language"].as_str().unwrap_or("").to_string(),
                release: a["release"].as_str().unwrap_or("").trim().to_string(),
                downloads: a["download_count"].as_u64().unwrap_or(0),
                hearing_impaired: a["hearing_impaired"].as_bool().unwrap_or(false),
            })
        })
        .collect();
    hits.sort_by(|a, b| {
        rank(&a.language)
            .cmp(&rank(&b.language))
            .then(a.hearing_impaired.cmp(&b.hearing_impaired))
            .then(b.downloads.cmp(&a.downloads))
    });
    hits.dedup_by_key(|h| h.file_id);
    hits.truncate(20);
    hits
}

fn request(method: reqwest::Method, url: &str, key: &str) -> reqwest::RequestBuilder {
    net::client()
        .request(method, url)
        .header("Api-Key", key)
        .header("User-Agent", USER_AGENT)
        .header("Accept", "application/json")
        .timeout(TIMEOUT)
}

fn api_error(status: reqwest::StatusCode, body: &Value) -> String {
    let msg = body["message"]
        .as_str()
        .or_else(|| body["errors"].as_array()?.first()?.as_str())
        .unwrap_or("");
    match status.as_u16() {
        401 | 403 => "OpenSubtitles anahtarı geçersiz".into(),
        406 | 429 => format!("OpenSubtitles indirme sınırı doldu {msg}")
            .trim()
            .to_string(),
        _ => format!("OpenSubtitles yanıt vermedi ({status})"),
    }
}

pub async fn search(key: &str, q: &SubtitleQuery) -> Result<Vec<SubtitleHit>, String> {
    let key = key.trim();
    if key.is_empty() {
        return Err("OpenSubtitles anahtarı yok".into());
    }
    if q.imdb_id.as_deref().and_then(imdb_number).is_none() && q.title.trim().is_empty() {
        return Err("aranacak ad yok".into());
    }
    let resp = request(reqwest::Method::GET, &format!("{API}/subtitles"), key)
        .query(&search_params(q))
        .send()
        .await
        .map_err(|_| "OpenSubtitles'a ulaşılamadı".to_string())?;
    let status = resp.status();
    let body: Value = resp.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        return Err(api_error(status, &body));
    }
    Ok(parse_hits(&body, &q.languages))
}

/// The subtitle file's text (SRT or VTT).
pub async fn download(key: &str, file_id: u64) -> Result<String, String> {
    let key = key.trim();
    if key.is_empty() {
        return Err("OpenSubtitles anahtarı yok".into());
    }
    let resp = request(reqwest::Method::POST, &format!("{API}/download"), key)
        .json(&json!({ "file_id": file_id }))
        .send()
        .await
        .map_err(|_| "OpenSubtitles'a ulaşılamadı".to_string())?;
    let status = resp.status();
    let body: Value = resp.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        return Err(api_error(status, &body));
    }
    let link = body["link"]
        .as_str()
        .filter(|l| l.starts_with("https://"))
        .ok_or("indirme adresi gelmedi")?;
    let resp = net::client()
        .get(link)
        .timeout(TIMEOUT)
        .send()
        .await
        .map_err(|_| "altyazı indirilemedi".to_string())?;
    if !resp.status().is_success() {
        return Err("altyazı indirilemedi".into());
    }
    let bytes = resp.bytes().await.map_err(|_| "altyazı indirilemedi")?;
    if bytes.len() > MAX_BYTES {
        return Err("altyazı dosyası çok büyük".into());
    }
    Ok(decode_text(&bytes))
}

/// UTF-8 when valid, otherwise Windows-1254 (old Turkish subtitles).
pub fn decode_text(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => encoding_rs::WINDOWS_1254.decode(bytes).0.into_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn episode_search_uses_parent_id_and_sorted_params() {
        let q = SubtitleQuery {
            imdb_id: Some("tt0903747".into()),
            title: "Breaking Bad".into(),
            season: Some(2),
            episode: Some(3),
            languages: "tr, en".into(),
            ..Default::default()
        };
        let p = search_params(&q);
        assert_eq!(
            p,
            vec![
                ("episode_number", "3".to_string()),
                ("languages", "tr,en".to_string()),
                ("parent_imdb_id", "903747".to_string()),
                ("season_number", "2".to_string()),
            ]
        );
    }

    #[test]
    fn movie_without_imdb_searches_by_title_and_year() {
        let q = SubtitleQuery {
            title: "Esaretin Bedeli".into(),
            year: Some("1994".into()),
            languages: "x1,tr".into(),
            ..Default::default()
        };
        let p = search_params(&q);
        assert_eq!(
            p,
            vec![
                ("languages", "tr".to_string()),
                ("query", "esaretin bedeli".to_string()),
                ("year", "1994".to_string()),
            ]
        );
    }

    #[test]
    fn hits_prefer_language_then_downloads() {
        let body = json!({"data": [
            {"attributes": {"language": "en", "download_count": 900, "release": "A", "files": [{"file_id": 1}]}},
            {"attributes": {"language": "tr", "download_count": 10, "release": "B", "files": [{"file_id": 2}]}},
            {"attributes": {"language": "tr", "download_count": 50, "release": "C", "hearing_impaired": true, "files": [{"file_id": 3}]}},
            {"attributes": {"language": "tr", "download_count": 40, "release": "D", "files": [{"file_id": 4}]}},
            {"attributes": {"language": "tr", "files": []}}
        ]});
        let ids: Vec<u64> = parse_hits(&body, "tr,en")
            .iter()
            .map(|h| h.file_id)
            .collect();
        assert_eq!(ids, vec![4, 2, 3, 1]);
    }

    #[test]
    fn old_turkish_encoding() {
        // "Şişli" in Windows-1254.
        assert_eq!(decode_text(&[0xDE, 0x69, 0xFE, 0x6C, 0x69]), "Şişli");
        assert_eq!(decode_text("çay".as_bytes()), "çay");
    }
}
