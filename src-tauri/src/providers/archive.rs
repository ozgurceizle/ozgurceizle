//! Internet Archive (archive.org) — public-domain and freely licensed films
//! (`feature_films`) and old TV shows (`classic_tv`). Uses only the official
//! public APIs:
//! - listing/search: `advancedsearch.php` with JSON output,
//! - details/streams: `metadata/{identifier}`, files served from
//!   `download/{identifier}/{file}` (plain MP4/WebM/OGV, no HLS).
//!
//! An item whose video files form several separate titles (a season box,
//! `S01E01…`) is exposed as a series; each episode URL is
//! `details/{identifier}/{file}` so `extract_stream` knows which file to play.

use std::collections::{BTreeMap, HashMap};
use std::time::Duration;

use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;

use crate::models::{
    EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant, SubtitleTrack,
};
use crate::net;
use crate::net::ProviderRequest;
use crate::providers::common::{build_result, enc};
use crate::providers::trait_def::MediaProvider;

pub struct ArchiveProvider;

const BASE: &str = "https://archive.org";
const NAME: &str = "Internet Archive";
const REFERER: &str = "https://archive.org/";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(12);
const MOVIE_COLLECTION: &str = "feature_films";
const TV_COLLECTION: &str = "classic_tv";
const FIELDS: &[&str] = &[
    "identifier",
    "title",
    "year",
    "date",
    "description",
    "collection",
];
/// Video files shorter than this (seconds) are trailers, samples or idents.
const MIN_LENGTH_SECS: f64 = 120.0;
/// Without a length, files smaller than this are previews.
const MIN_SIZE_BYTES: u64 = 3_000_000;

static HTML_TAG_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)<[^>]*>").unwrap());
/// Kapanan parantezden hemen önceki yıl: "(1964)", "( 1915)", "(Charles Chaplin-1915)".
static TITLE_YEAR_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"[(\s-]((?:18[89]\d|19\d{2}|20[0-2]\d))\s*\)").unwrap());
static SXXEYY_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)\bs(\d{1,2})\s*[._-]?\s*e(\d{1,3})").unwrap());

async fn get_json(url: &str) -> Option<Value> {
    let res = net::client()
        .get(url)
        .header("Referer", REFERER)
        .timeout(REQUEST_TIMEOUT)
        .send_site()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    res.json::<Value>()
        .await
        .inspect_err(crate::net::record_error)
        .ok()
}

fn search_url(query: &str, sort_by_downloads: bool, rows: u32) -> String {
    let mut url = format!("{BASE}/advancedsearch.php?q={}", enc(query));
    for f in FIELDS {
        url.push_str("&fl[]=");
        url.push_str(f);
    }
    if sort_by_downloads {
        url.push_str(&format!("&sort[]={}", enc("downloads desc")));
    }
    url.push_str(&format!("&rows={rows}&page=1&output=json"));
    url
}

/// Keeps letters, digits and spaces so user input cannot break the Lucene query.
/// Lowercased: an upper-case `AND` / `OR` / `NOT` is an operator and a dangling
/// one ("TO BE OR NOT") makes the API answer with a syntax error.
fn sanitize_query(q: &str) -> String {
    q.chars()
        .flat_map(|c| {
            if c.is_alphanumeric() {
                // 'İ' lowercases to 'i' plus a combining dot; the dot is dropped.
                c.to_lowercase().filter(|l| l.is_alphanumeric()).collect()
            } else {
                vec![' ']
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// A metadata value may be a string, a number or a list of either.
fn first_str(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Array(a) => a.iter().find_map(first_str),
        _ => None,
    }
    .map(|s| s.trim().to_string())
    .filter(|s| !s.is_empty())
}

fn str_list(v: &Value) -> Vec<String> {
    match v {
        Value::String(s) => vec![s.clone()],
        Value::Array(a) => a
            .iter()
            .filter_map(|x| x.as_str().map(str::to_string))
            .collect(),
        _ => Vec::new(),
    }
}

fn clean_description(v: &Value) -> Option<String> {
    let raw = match v {
        Value::Array(a) => a
            .iter()
            .filter_map(|x| x.as_str())
            .collect::<Vec<_>>()
            .join("\n"),
        other => first_str(other)?,
    };
    let text = net::decode_entities(&HTML_TAG_RE.replace_all(&raw, " "));
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!text.is_empty()).then_some(text)
}

fn year_of(doc: &Value) -> Option<String> {
    first_str(&doc["year"])
        .and_then(|y| net::extract_year(&y).or(Some(y)))
        .or_else(|| first_str(&doc["date"]).and_then(|d| net::extract_year(&d)))
        .filter(|y| y.len() == 4 && y.chars().all(|c| c.is_ascii_digit()))
}

/// `year`/`date` alanı boşsa başlıktaki parantezli yıl.
fn year_or_title(doc: &Value) -> Option<String> {
    year_of(doc).or_else(|| {
        let title = first_str(&doc["title"])?;
        Some(TITLE_YEAR_RE.captures(&title)?[1].to_string())
    })
}

fn is_tv(collections: &[String]) -> bool {
    collections.iter().any(|c| c.starts_with(TV_COLLECTION))
}

fn item_from_doc(doc: &Value) -> Option<MediaItem> {
    let id = first_str(&doc["identifier"])?;
    let title = net::clean_title(&first_str(&doc["title"]).unwrap_or_else(|| id.clone()));
    // Adult / exploitation titles stay out of a family catalogue.
    let lower = title.to_lowercase();
    if [
        "sex",
        "nude",
        "nudis",
        "molest",
        "erotic",
        "xxx",
        "burlesque",
    ]
    .iter()
    .any(|w| lower.contains(w))
    {
        return None;
    }
    let media_type = if is_tv(&str_list(&doc["collection"])) {
        MediaType::Series
    } else {
        MediaType::Movie
    };
    Some(MediaItem {
        title: if title.is_empty() { id.clone() } else { title },
        url: format!("{BASE}/details/{id}"),
        poster: format!("{BASE}/services/img/{id}"),
        year: year_or_title(doc),
        description: clean_description(&doc["description"]),
        media_type,
        provider_name: NAME.into(),
        ..Default::default()
    })
}

/// Parses an `advancedsearch.php` JSON response into cards.
pub fn parse_search(json: &Value) -> Vec<MediaItem> {
    json["response"]["docs"]
        .as_array()
        .map(|docs| docs.iter().filter_map(item_from_doc).collect())
        .unwrap_or_default()
}

/// `(identifier, optional file name)` from a details or episode URL.
fn parse_item_url(url: &str) -> Option<(String, Option<String>)> {
    let parsed = url::Url::parse(url).ok()?;
    if !parsed.host_str()?.ends_with("archive.org") {
        return None;
    }
    let mut segs = parsed.path_segments()?.filter(|s| !s.is_empty());
    match segs.next()? {
        "details" | "download" | "embed" => {}
        _ => return None,
    }
    let id = segs.next()?.to_string();
    let rest: Vec<String> = segs
        .map(|s| {
            urlencoding::decode(s)
                .map(|c| c.into_owned())
                .unwrap_or_else(|_| s.to_string())
        })
        .collect();
    let file = (!rest.is_empty()).then(|| rest.join("/"));
    Some((id, file))
}

fn download_url(id: &str, file: &str) -> String {
    let path = file.split('/').map(enc).collect::<Vec<_>>().join("/");
    format!("{BASE}/download/{id}/{path}")
}

fn ext_of(name: &str) -> String {
    name.rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default()
}

/// File name without the video extension and IA's derivative suffixes, so an
/// original and its `.ia.mp4` / `_512kb.mp4` / `.ogv` copies share one key.
fn stem_of(name: &str) -> String {
    let base = name.rsplit_once('.').map(|(b, _)| b).unwrap_or(name);
    let lower = base.to_ascii_lowercase();
    for suffix in [".ia", "_512kb", "_edit"] {
        if lower.ends_with(suffix) {
            return base[..base.len() - suffix.len()].to_string();
        }
    }
    base.to_string()
}

#[derive(Debug, Clone)]
struct VideoFile {
    name: String,
    format: String,
    height: u32,
    length: f64,
    /// The original upload this file was derived from (itself for originals).
    root: String,
}

impl VideoFile {
    /// Lower is better: browser-safe H.264 MP4 first, WebM next, Ogg last.
    fn rank(&self) -> (u8, std::cmp::Reverse<u32>) {
        let ext = ext_of(&self.name);
        let fmt = self.format.to_ascii_lowercase();
        let tier = match ext.as_str() {
            "mp4" | "m4v" if fmt.contains("h.264") => 0,
            "mp4" | "m4v" => 1,
            "webm" => 2,
            _ => 3,
        };
        (tier, std::cmp::Reverse(self.height))
    }

    fn quality(&self) -> String {
        if self.height > 0 {
            format!("{}p", self.height)
        } else {
            match ext_of(&self.name).as_str() {
                "webm" => "WebM".into(),
                "ogv" => "Ogg".into(),
                _ => "MP4".into(),
            }
        }
    }

    fn label(&self) -> String {
        let kind = match ext_of(&self.name).as_str() {
            "webm" => "WebM",
            "ogv" => "Ogg",
            _ => "MP4",
        };
        if self.height > 0 {
            format!("{kind} {}p", self.height)
        } else {
            kind.to_string()
        }
    }
}

fn num(v: &Value) -> Option<f64> {
    first_str(v)?.parse::<f64>().ok()
}

/// Playable video files of a `metadata/{id}` response, with trailers, samples
/// and tiny previews dropped.
fn video_files(meta: &Value) -> Vec<VideoFile> {
    let files = meta["files"].as_array().cloned().unwrap_or_default();
    let originals: HashMap<String, String> = files
        .iter()
        .filter_map(|f| {
            Some((
                f["name"].as_str()?.to_string(),
                f["original"].as_str()?.to_string(),
            ))
        })
        .collect();
    files
        .iter()
        .filter_map(|f| {
            let name = f["name"].as_str()?.to_string();
            let ext = ext_of(&name);
            if !matches!(ext.as_str(), "mp4" | "m4v" | "webm" | "ogv") {
                return None;
            }
            let lower = name.to_ascii_lowercase();
            if lower.contains("sample") || lower.contains("trailer") || lower.starts_with("__ia_") {
                return None;
            }
            let length = num(&f["length"]).unwrap_or(0.0);
            let size = num(&f["size"]).unwrap_or(0.0) as u64;
            if (length > 0.0 && length < MIN_LENGTH_SECS)
                || (length <= 0.0 && size > 0 && size < MIN_SIZE_BYTES)
            {
                return None;
            }
            // Follow derivative → original links back to the uploaded video.
            let mut root = name.clone();
            for _ in 0..4 {
                match originals.get(&root) {
                    Some(o)
                        if matches!(
                            ext_of(o).as_str(),
                            "mp4"
                                | "m4v"
                                | "webm"
                                | "ogv"
                                | "mkv"
                                | "avi"
                                | "mpeg"
                                | "mpg"
                                | "mov"
                                | "wmv"
                                | "flv"
                        ) =>
                    {
                        root = o.clone();
                    }
                    _ => break,
                }
            }
            Some(VideoFile {
                name,
                format: f["format"].as_str().unwrap_or_default().to_string(),
                height: num(&f["height"]).unwrap_or(0.0) as u32,
                length,
                root: stem_of(&root),
            })
        })
        .collect()
}

/// Groups video files that are copies of the same title, each group sorted
/// best-first; groups keep the item's file order (sorted by name).
fn group_videos(files: Vec<VideoFile>) -> Vec<(String, Vec<VideoFile>)> {
    let mut groups: BTreeMap<String, Vec<VideoFile>> = BTreeMap::new();
    for f in files {
        groups.entry(f.root.clone()).or_default().push(f);
    }
    groups
        .into_iter()
        .map(|(k, mut v)| {
            v.sort_by_key(|f| f.rank());
            (k, v)
        })
        .collect()
}

/// Language code of a subtitle file from the part after its title, with
/// tokens like `.tr.srt`, `_turkish.vtt`.
fn subtitle_language(tail: &str) -> String {
    let tail = tail.to_lowercase();
    let tokens: Vec<&str> = tail
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| !t.is_empty())
        .collect();
    let has = |opts: &[&str]| tokens.iter().any(|t| opts.contains(t));
    if has(&["tr", "tur", "turkish", "türkçe", "turkce"]) {
        "tr".into()
    } else if has(&["de", "deu", "ger", "german", "deutsch"]) {
        "de".into()
    } else if has(&["fr", "fra", "fre", "french", "francais", "français"]) {
        "fr".into()
    } else if has(&["es", "spa", "spanish", "espanol", "español"]) {
        "es".into()
    } else if has(&["it", "ita", "italian", "italiano"]) {
        "it".into()
    } else if has(&["ru", "rus", "russian"]) {
        "ru".into()
    } else if has(&["ar", "ara", "arabic"]) {
        "ar".into()
    } else if has(&["pt", "por", "portuguese"]) {
        "pt".into()
    } else {
        // Untagged subtitles on archive.org are almost always English.
        "en".into()
    }
}

fn language_label(code: &str) -> String {
    match code {
        "tr" => "Türkçe".into(),
        "en" => "İngilizce".into(),
        "de" => "Almanca".into(),
        "fr" => "Fransızca".into(),
        "es" => "İspanyolca".into(),
        "it" => "İtalyanca".into(),
        "ru" => "Rusça".into(),
        "ar" => "Arapça".into(),
        other => other.to_uppercase(),
    }
}

/// The part of `name` after `stem` when `stem` prefixes it at a word
/// boundary (`S01E1` must not claim `S01E10.srt`).
fn tail_after<'a>(name: &'a str, stem: &str) -> Option<&'a str> {
    if stem.is_empty() || name.len() < stem.len() || !name.is_char_boundary(stem.len()) {
        return None;
    }
    let (head, rest) = name.split_at(stem.len());
    (head.eq_ignore_ascii_case(stem) && !rest.starts_with(|c: char| c.is_alphanumeric()))
        .then_some(rest)
}

/// `.srt` / `.vtt` files belonging to one of `stems`; with `take_all`, every
/// subtitle in the item (single-title items often name them differently).
fn subtitles_for(meta: &Value, id: &str, stems: &[&str], take_all: bool) -> Vec<SubtitleTrack> {
    let tracks: Vec<SubtitleTrack> = meta["files"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|f| f["name"].as_str())
        .filter(|n| matches!(ext_of(n).as_str(), "srt" | "vtt"))
        .filter_map(|n| {
            let matched = stems.iter().find_map(|st| tail_after(n, st));
            // Unmatched names: only the part after the title says the language
            // ("It.Happened.One.Night.srt" is not Italian).
            let tail = match matched {
                Some(t) => t,
                None if take_all => n.find('.').map(|i| &n[i..]).unwrap_or(""),
                None => return None,
            };
            let lang = subtitle_language(tail);
            Some(SubtitleTrack {
                file: download_url(id, n),
                label: language_label(&lang),
                language: lang,
                default: false,
            })
        })
        .collect();
    net::normalize_subtitles(tracks)
}

fn episode_numbers(stem: &str, index: usize) -> (u32, u32) {
    if let Some(c) = SXXEYY_RE.captures(stem) {
        let s = c[1].parse::<u32>().unwrap_or(1).max(1);
        let e = c[2].parse::<u32>().unwrap_or(1).max(1);
        return (s, e);
    }
    match net::parse_episode_numbers(stem, "") {
        (1, 1) => (1, index as u32 + 1),
        se => se,
    }
}

/// TV collections are always episodic; elsewhere several files only make a
/// series when they are named like episodes (film items often hold several
/// encodes or cuts of the same movie).
fn is_series(groups: &[(String, Vec<VideoFile>)], collections: &[String]) -> bool {
    !groups.is_empty()
        && (is_tv(collections)
            || groups
                .iter()
                .filter(|(stem, _)| SXXEYY_RE.is_match(stem))
                .count()
                >= 2)
}

fn max_length(files: &[VideoFile]) -> f64 {
    files.iter().map(|v| v.length).fold(0.0, f64::max)
}

/// Builds the detail card (with episodes for multi-title items) from a
/// `metadata/{id}` response.
pub fn parse_details(id: &str, meta: &Value) -> Option<MediaItem> {
    let md = &meta["metadata"];
    if md.is_null() {
        return None;
    }
    let groups = group_videos(video_files(meta));
    let series = is_series(&groups, &str_list(&md["collection"]));
    let episodes = if series {
        groups
            .iter()
            .enumerate()
            .map(|(i, (stem, files))| {
                let (season, episode) = episode_numbers(stem, i);
                let title = stem.rsplit('/').next().unwrap_or(stem).replace('_', " ");
                EpisodeItem {
                    title: net::clean_title(&title),
                    url: format!(
                        "{BASE}/details/{id}/{}",
                        files[0]
                            .name
                            .split('/')
                            .map(enc)
                            .collect::<Vec<_>>()
                            .join("/")
                    ),
                    season,
                    episode,
                }
            })
            .collect()
    } else {
        Vec::new()
    };
    let title = net::clean_title(&first_str(&md["title"]).unwrap_or_else(|| id.to_string()));
    Some(MediaItem {
        title: if title.is_empty() {
            id.to_string()
        } else {
            title
        },
        url: format!("{BASE}/details/{id}"),
        poster: format!("{BASE}/services/img/{id}"),
        year: year_or_title(md),
        description: clean_description(&md["description"]),
        media_type: if series {
            MediaType::Series
        } else {
            MediaType::Movie
        },
        provider_name: NAME.into(),
        episodes,
        ..Default::default()
    })
}

/// Stream variants for one title of the item: the group containing `file`
/// (an episode), or for a film every encode of its main feature.
pub fn parse_stream(id: &str, meta: &Value, file: Option<&str>) -> Option<StreamResult> {
    let groups = group_videos(video_files(meta));
    let (files, subtitles): (Vec<VideoFile>, Vec<SubtitleTrack>) = match file {
        Some(f) => {
            let (stem, files) = groups
                .iter()
                .find(|(stem, files)| stem == f || files.iter().any(|v| v.name == f))?;
            (
                files.clone(),
                subtitles_for(meta, id, &[stem.as_str()], groups.len() == 1),
            )
        }
        None => {
            // Several uploads of the same film (DVD rip, HD, iPod …) run within a
            // few percent of the longest one; extras and shorts don't.
            let longest = groups
                .iter()
                .map(|(_, g)| max_length(g))
                .fold(0.0, f64::max);
            let mut files: Vec<VideoFile> = groups
                .iter()
                .filter(|(_, g)| longest <= 0.0 || max_length(g) >= longest * 0.97)
                .flat_map(|(_, g)| g.iter().cloned())
                .collect();
            if longest <= 0.0 {
                files.truncate(groups.first().map(|(_, g)| g.len()).unwrap_or(0));
            }
            files.sort_by_key(|f| f.rank());
            files.truncate(6);
            let stems: Vec<&str> = groups.iter().map(|(stem, _)| stem.as_str()).collect();
            (files, subtitles_for(meta, id, &stems, true))
        }
    };
    let variants: Vec<StreamVariant> = files
        .iter()
        .map(|v| StreamVariant {
            label: v.label(),
            stream_url: download_url(id, &v.name),
            referer: REFERER.into(),
            quality: v.quality(),
            is_hls: false,
            subtitles: subtitles.clone(),
        })
        .collect();
    build_result(variants)
}

#[async_trait::async_trait]
impl MediaProvider for ArchiveProvider {
    fn id(&self) -> &'static str {
        "archive"
    }
    fn name(&self) -> &'static str {
        NAME
    }
    fn priority(&self) -> u8 {
        4
    }
    fn supports_series(&self) -> bool {
        true
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let q = sanitize_query(query);
        if q.is_empty() {
            return Vec::new();
        }
        let lucene = format!(
            "title:({q}) AND mediatype:movies AND collection:({MOVIE_COLLECTION} OR {TV_COLLECTION})"
        );
        get_json(&search_url(&lucene, true, 40))
            .await
            .map(|j| parse_search(&j))
            .unwrap_or_default()
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let films = search_url(
            &format!("collection:{MOVIE_COLLECTION} AND mediatype:movies"),
            true,
            30,
        );
        let tv = search_url(
            &format!("collection:{TV_COLLECTION} AND mediatype:movies"),
            true,
            12,
        );
        let (films, tv) = tokio::join!(get_json(&films), get_json(&tv));
        let mut items = films.map(|j| parse_search(&j)).unwrap_or_default();
        items.extend(tv.map(|j| parse_search(&j)).unwrap_or_default());
        items
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let (id, _) = parse_item_url(url)?;
        let meta = get_json(&format!("{BASE}/metadata/{}", enc(&id))).await?;
        parse_details(&id, &meta)
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let (id, file) = parse_item_url(url)?;
        let meta = get_json(&format!("{BASE}/metadata/{}", enc(&id))).await?;
        parse_stream(&id, &meta, file.as_deref())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_search_docs() {
        let j = json!({"response": {"numFound": 2, "docs": [
            {"identifier": "night_of_the_living_dead", "title": "Night of the Living Dead",
             "year": 1968, "description": "<p>Classic &amp; scary</p>", "collection": ["feature_films", "moviesandfilms"]},
            {"identifier": "get-smart", "title": "Get Smart", "date": "1965-09-18T00:00:00Z",
             "description": ["Line one", "Line two"], "collection": "classic_tv_1960s"}
        ]}});
        let items = parse_search(&j);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].title, "Night of the Living Dead");
        assert_eq!(items[0].year.as_deref(), Some("1968"));
        assert_eq!(items[0].description.as_deref(), Some("Classic & scary"));
        assert_eq!(
            items[0].url,
            "https://archive.org/details/night_of_the_living_dead"
        );
        assert_eq!(
            items[0].poster,
            "https://archive.org/services/img/night_of_the_living_dead"
        );
        assert_eq!(items[0].media_type, MediaType::Movie);
        assert_eq!(items[1].media_type, MediaType::Series);
        assert_eq!(items[1].year.as_deref(), Some("1965"));
        assert_eq!(items[1].description.as_deref(), Some("Line one Line two"));
    }

    /// Canlı popüler listeden: yılı yalnız başlıkta olanlar ve aile dışı adlar.
    #[test]
    fn title_year_and_family_filter() {
        let j = json!({"response": {"docs": [
            {"identifier": "HisNewJobCharlesChaplin-1915", "title": "CUKESIM's New Job! ( Charles Chaplin-1915)",
             "collection": ["feature_films"]},
            {"identifier": "THETRAMP1915", "title": "THE TRAMP ( 1915) Charlie Chaplin, Edna Purviance", "collection": ["feature_films"]},
            {"identifier": "NightOfTheLivingDead720p1968", "title": "Night Of The Living Dead 720p 1968", "collection": ["feature_films"]},
            {"identifier": "TheStranger_0", "title": "The Stranger (remastered)", "year": "1946", "collection": ["feature_films"]},
            {"identifier": "DiaryofaNudist", "title": "Diary of a Nudist", "year": "1961", "collection": ["feature_films"]},
            {"identifier": "CHILD", "title": "The Child Molester (1964)", "collection": ["feature_films"]},
            {"identifier": "sex_madness", "title": "Sex Madness", "year": "1938", "collection": ["feature_films"]}
        ]}});
        let items = parse_search(&j);
        let got: Vec<(&str, Option<&str>)> = items
            .iter()
            .map(|i| (i.url.rsplit('/').next().unwrap_or(""), i.year.as_deref()))
            .collect();
        assert_eq!(
            got,
            [
                ("HisNewJobCharlesChaplin-1915", Some("1915")),
                ("THETRAMP1915", Some("1915")),
                ("NightOfTheLivingDead720p1968", None),
                ("TheStranger_0", Some("1946")),
            ]
        );
    }

    #[test]
    fn sanitizes_query() {
        assert_eq!(
            sanitize_query("  Nosferatu: (1922) AND* "),
            "nosferatu 1922 and"
        );
        assert_eq!(sanitize_query("TO BE OR NOT"), "to be or not");
        assert_eq!(sanitize_query("İstanbul'da"), "istanbul da");
        assert_eq!(sanitize_query("!!"), "");
    }

    fn movie_meta() -> Value {
        json!({"metadata": {"identifier": "nosferatu", "title": "Nosferatu", "year": "1922",
                            "collection": ["feature_films"]},
               "files": [
            {"name": "Nosferatu.avi", "format": "Cinepack", "source": "original", "length": "5640", "size": "900000000"},
            {"name": "Nosferatu.ia.mp4", "format": "h.264 IA", "source": "derivative", "original": "Nosferatu.avi", "height": "480", "length": "5640"},
            {"name": "Nosferatu_512kb.mp4", "format": "512Kb MPEG4", "source": "derivative", "original": "Nosferatu.avi", "height": "240", "length": "5640"},
            {"name": "Nosferatu.ogv", "format": "Ogg Video", "source": "derivative", "original": "Nosferatu.avi", "height": "400", "length": "5640"},
            {"name": "Nosferatu_trailer.mp4", "format": "h.264", "source": "original", "length": "90"},
            {"name": "Nosferatu.thumbs/Nosferatu_000001.jpg", "format": "Thumbnail", "source": "derivative"},
            {"name": "Nosferatu.en.srt", "format": "SubRip", "source": "original"},
            {"name": "Nosferatu Türkçe.srt", "format": "SubRip", "source": "original"}
        ]})
    }

    #[test]
    fn movie_details_and_stream() {
        let meta = movie_meta();
        let d = parse_details("nosferatu", &meta).unwrap();
        assert_eq!(d.media_type, MediaType::Movie);
        assert!(d.episodes.is_empty());
        assert_eq!(d.year.as_deref(), Some("1922"));

        let s = parse_stream("nosferatu", &meta, None).unwrap();
        assert_eq!(
            s.stream_url,
            "https://archive.org/download/nosferatu/Nosferatu.ia.mp4"
        );
        assert_eq!(s.quality, "480p");
        assert!(!s.is_hls);
        let urls: Vec<&str> = s.sources.iter().map(|v| v.stream_url.as_str()).collect();
        assert_eq!(urls.len(), 3, "{urls:?}");
        assert!(urls[2].ends_with("Nosferatu.ogv"));
        assert!(!urls.iter().any(|u| u.contains("trailer")));
        assert_eq!(s.subtitles.len(), 2);
        assert_eq!(s.subtitles[0].language, "tr");
        assert!(s.subtitles[0].default);
        assert_eq!(
            s.subtitles[0].file,
            "https://archive.org/download/nosferatu/Nosferatu%20T%C3%BCrk%C3%A7e.srt"
        );
        assert_eq!(s.subtitles[1].language, "en");
    }

    fn series_meta() -> Value {
        json!({"metadata": {"identifier": "get-smart", "title": "Get Smart", "collection": ["classic_tv_1960s", "classic_tv"]},
               "files": [
            {"name": "Get Smart S01E02 (Diplomat's Daughter).ia.mp4", "format": "h.264 IA", "source": "derivative",
             "original": "Get Smart S01E02 (Diplomat's Daughter).mp4", "height": "432", "length": "1521.1"},
            {"name": "Get Smart S01E02 (Diplomat's Daughter).mp4", "format": "MPEG4", "source": "original",
             "original": "Get Smart.torrent", "height": "432", "length": "1521.06"},
            {"name": "Get Smart S01E01 (Mr. Big).ia.mp4", "format": "h.264 IA", "source": "derivative",
             "original": "Get Smart S01E01 (Mr. Big).mp4", "height": "432", "length": "1535.49"},
            {"name": "Get Smart S01E01 (Mr. Big).mp4", "format": "MPEG4", "source": "original",
             "original": "Get Smart.torrent", "height": "432", "length": "1535.45"},
            {"name": "Get Smart S01E01 (Mr. Big).srt", "format": "SubRip", "source": "original"}
        ]})
    }

    #[test]
    fn series_episodes_and_stream() {
        let meta = series_meta();
        let d = parse_details("get-smart", &meta).unwrap();
        assert_eq!(d.media_type, MediaType::Series);
        assert_eq!(d.episodes.len(), 2);
        assert_eq!((d.episodes[0].season, d.episodes[0].episode), (1, 1));
        assert_eq!((d.episodes[1].season, d.episodes[1].episode), (1, 2));
        assert_eq!(
            d.episodes[0].url,
            "https://archive.org/details/get-smart/Get%20Smart%20S01E01%20%28Mr.%20Big%29.ia.mp4"
        );

        let (id, file) = parse_item_url(&d.episodes[0].url).unwrap();
        assert_eq!(id, "get-smart");
        assert_eq!(file.as_deref(), Some("Get Smart S01E01 (Mr. Big).ia.mp4"));
        let s = parse_stream(&id, &meta, file.as_deref()).unwrap();
        assert!(
            s.stream_url
                .ends_with("Get%20Smart%20S01E01%20%28Mr.%20Big%29.ia.mp4"),
            "{}",
            s.stream_url
        );
        assert_eq!(s.sources.len(), 2);
        assert_eq!(s.subtitles.len(), 1);
        assert_eq!(s.subtitles[0].language, "en");

        let s2 = parse_stream(
            "get-smart",
            &meta,
            Some("Get Smart S01E02 (Diplomat's Daughter).ia.mp4"),
        )
        .unwrap();
        assert!(s2.stream_url.contains("S01E02"));
        assert!(s2.subtitles.is_empty());
    }

    #[test]
    fn film_with_several_encodes_stays_a_movie() {
        let meta = json!({"metadata": {"title": "Night of the Living Dead", "collection": ["feature_films"]},
               "files": [
            {"name": "Night_DVD.mp4", "format": "h.264", "original": "Night_DVD.mpg", "height": "480", "length": "5752.2"},
            {"name": "Night_DVD.ogv", "format": "Ogg Video", "original": "Night_DVD.mpg", "height": "304", "length": "5751.7"},
            {"name": "Night_PS3.mp4", "format": "h.264 MPEG4", "height": "1080", "length": "5752.8"},
            {"name": "Night_Extras.mp4", "format": "h.264", "height": "480", "length": "600"},
            {"name": "Night_DVD.asr.srt", "format": "SubRip"},
            {"name": "It.Happened.One.Night.srt", "format": "SubRip"}
        ]});
        let d = parse_details("notld", &meta).unwrap();
        assert_eq!(d.media_type, MediaType::Movie);
        assert!(d.episodes.is_empty());
        let s = parse_stream("notld", &meta, None).unwrap();
        assert_eq!(
            s.stream_url,
            "https://archive.org/download/notld/Night_PS3.mp4"
        );
        assert_eq!(s.quality, "1080p");
        assert_eq!(s.sources.len(), 3);
        assert!(!s.sources.iter().any(|v| v.stream_url.contains("Extras")));
        assert_eq!(s.subtitles.len(), 2);
        assert!(
            s.subtitles.iter().all(|t| t.language == "en"),
            "{:?}",
            s.subtitles
        );
    }

    #[test]
    fn dark_item_yields_nothing() {
        let meta = json!({"is_dark": true});
        assert!(parse_details("x", &meta).is_none());
        assert!(parse_stream("x", &meta, None).is_none());
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_archive() {
        let p = ArchiveProvider;
        let started = std::time::Instant::now();
        let popular = p.get_popular().await;
        println!("popüler: {} ({:?})", popular.len(), started.elapsed());
        assert!(popular.len() >= 30, "popüler az: {}", popular.len());
        assert!(popular.iter().any(|i| i.media_type == MediaType::Series));
        let with_year = popular.iter().filter(|i| i.year.is_some()).count();
        println!("yıllı: {with_year}/{}", popular.len());

        assert!(!p.search("ROMEO AND").await.is_empty());
        let found = p.search("Nosferatu").await;
        println!("arama: {}", found.len());
        let film = found.first().expect("arama boş");
        assert!(film.title.to_lowercase().contains("nosferatu"));
        let detail = p.get_details(&film.url).await.expect("detay yok");
        assert_eq!(detail.media_type, MediaType::Movie);
        let stream = p.extract_stream(&film.url).await.expect("film akışı yok");

        let series = p
            .get_details("https://archive.org/details/get-smart")
            .await
            .expect("dizi detayı yok");
        println!("Get Smart: {} bölüm", series.episodes.len());
        assert!(series.episodes.len() > 100);
        let episode = p
            .extract_stream(&series.episodes[0].url)
            .await
            .expect("bölüm akışı yok");

        for s in [stream, episode] {
            for v in &s.sources {
                println!("  {} | {} | {}", v.label, v.quality, v.stream_url);
            }
            let res = net::client()
                .get(&s.stream_url)
                .header("Referer", &s.referer)
                .header("Range", "bytes=0-31")
                .timeout(Duration::from_secs(20))
                .send_site()
                .await
                .expect("akış isteği");
            assert_eq!(res.status().as_u16(), 206, "{}", s.stream_url);
            let head = res.bytes().await.expect("akış gövdesi");
            assert_eq!(head.get(4..8), Some(b"ftyp".as_slice()));
        }
    }

    #[test]
    fn parses_item_urls() {
        assert_eq!(
            parse_item_url("https://archive.org/details/nosferatu"),
            Some(("nosferatu".into(), None))
        );
        assert_eq!(parse_item_url("https://example.com/details/x"), None);
    }
}
