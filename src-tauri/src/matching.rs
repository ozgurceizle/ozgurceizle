//! Decides whether two site entries are the same film or series, and whether an
//! episode belongs to the series it is listed under.
//!
//! Search lists may be generous; playback may not. Everything that ends in a
//! stream goes through here: a title is equal or it is a different work, never
//! "similar". When the evidence is too thin the answer is no, and the source is
//! left out instead of playing something else.

use std::collections::{HashMap, HashSet};

use once_cell::sync::Lazy;
use regex::Regex;

use crate::models::{AlternateMatch, EpisodeItem, MediaItem, MediaType};

/// What sites append to a title. Only cut from the end: "Full Metal Jacket"
/// and "İzle ve Gör" keep their words.
const NOISE: &[&str] = &[
    "izle",
    "izleyin",
    "seyret",
    "hd",
    "fullhd",
    "full",
    "uhd",
    "4k",
    "1080p",
    "720p",
    "480p",
    "turkce",
    "dublaj",
    "dublajli",
    "altyazi",
    "altyazili",
    "tek",
    "parca",
    "film",
    "filmi",
    "dizi",
    "dizisi",
];

const PART_WORDS: &[&str] = &[
    "part", "chapter", "volume", "vol", "bolum", "kisim", "episode",
];

static SEASON_TEXT: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"\s(?:(\d{1,2}) (?:sezon|season)|(?:sezon|season) (\d{1,2}))(?: (?:\d{1,4} bolum|bolum \d{1,4}|episode \d{1,4}))?$",
    )
    .unwrap()
});
static BRACKET_YEAR: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"[\(\[]\s*((?:19|20)\d{2})\s*[\)\]]").unwrap());
static URL_YEAR: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?:^|[^0-9])((?:19|20)\d{2})(?:[^0-9]|$)").unwrap());
static TRAILING_YEAR: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(.+?) ((?:19|20)\d{2})$").unwrap());

/// `/sezon-1/bolum-2`, `-1-sezon-2-bolum`, `/season/1/episode/2`, `-s01e02`.
static SEASON_EPISODE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?i)[-/](?:(\d{1,2})[.-]*sezon[-/]+(\d{1,4})[.-]*bolum|sezon[-/](\d{1,2})[-/]+bolum[-/](\d{1,4})|season[-/](\d{1,2})[-/]+episode[-/](\d{1,4})|s(\d{1,2})[-.]?e(\d{1,4}))(?:[^0-9]|$)",
    )
    .unwrap()
});
/// `/bolum/x-12-bolum`, `/x/bolum-12`: an episode without its season.
static EPISODE_ONLY: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)[-/](?:\d{1,4}[.-]*bolum|bolum[-/]\d{1,4}|episode[-/]\d{1,4})(?:[^0-9]|$)")
        .unwrap()
});

fn fold_char(c: char) -> Option<&'static str> {
    Some(match c {
        'ı' | 'İ' | 'ì' | 'í' | 'î' | 'ï' | 'ī' | 'į' => "i",
        'ş' | 'ś' | 'š' | 'ș' => "s",
        'ğ' | 'ģ' => "g",
        'ç' | 'ć' | 'č' => "c",
        'ö' | 'ò' | 'ó' | 'ô' | 'õ' | 'ø' | 'ō' | 'ő' => "o",
        'ü' | 'ù' | 'ú' | 'û' | 'ū' | 'ů' | 'ű' => "u",
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' => "a",
        'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ė' | 'ę' | 'ě' => "e",
        'ñ' | 'ń' | 'ň' => "n",
        'ý' | 'ÿ' => "y",
        'ž' | 'ź' | 'ż' => "z",
        'ł' => "l",
        'ř' => "r",
        'ť' | 'ț' => "t",
        'ď' | 'đ' => "d",
        'æ' => "ae",
        'œ' => "oe",
        'ß' => "ss",
        _ => return None,
    })
}

/// Lower-case words without punctuation or accents.
fn words(raw: &str) -> Vec<String> {
    let mut out = String::with_capacity(raw.len());
    for c in raw.chars().flat_map(|c| {
        // `İ` lower-cases to "i" plus a combining dot.
        let c = if c == 'İ' { 'i' } else { c };
        c.to_lowercase()
    }) {
        match c {
            '\'' | '’' | '‘' | '`' | '´' | 'ʼ' | '\u{300}'..='\u{36f}' => {}
            '&' => out.push_str(" and "),
            _ => match fold_char(c) {
                Some(s) => out.push_str(s),
                None if c.is_alphanumeric() => out.push(c),
                None => out.push(' '),
            },
        }
    }
    out.split_whitespace().map(str::to_string).collect()
}

/// Sequel numerals only. "I" is a word, and so is a numeral that opens the title.
fn roman(word: &str) -> Option<&'static str> {
    Some(match word {
        "ii" => "2",
        "iii" => "3",
        "iv" => "4",
        "v" => "5",
        "vi" => "6",
        "vii" => "7",
        "viii" => "8",
        "ix" => "9",
        "x" => "10",
        "xi" => "11",
        "xii" => "12",
        "xiii" => "13",
        _ => return None,
    })
}

fn number_word(word: &str) -> Option<&'static str> {
    Some(match word {
        "i" | "one" | "bir" => "1",
        "two" | "iki" => "2",
        "three" | "uc" => "3",
        "four" | "dort" => "4",
        "five" | "bes" => "5",
        _ => return None,
    })
}

/// The comparable form of a title: equal keys mean equal titles.
pub fn title_key(raw: &str) -> String {
    let without_year = BRACKET_YEAR.replace_all(raw, " ");
    let mut list = words(&without_year);
    if list.is_empty() {
        // The whole title is a bracketed year.
        list = words(raw);
    }
    let mut strip_noise = true;
    while strip_noise && list.len() > 1 {
        strip_noise = list.last().is_some_and(|w| NOISE.contains(&w.as_str()));
        if strip_noise {
            list.pop();
        }
    }
    if list.len() > 1 {
        list.retain(|w| !matches!(w.as_str(), "and" | "ve"));
    }
    for i in 1..list.len() {
        let after_part = PART_WORDS.contains(&list[i - 1].as_str());
        let number = roman(&list[i]).or_else(|| after_part.then(|| number_word(&list[i]))?);
        if let Some(n) = number {
            list[i] = n.to_string();
        }
    }
    // "2. Sezon" names a season of the work: kept as a marker, so a page that
    // holds one season never stands in for the whole series.
    let joined = list.join(" ");
    match SEASON_TEXT.captures(&joined) {
        Some(c) => {
            let n = c.get(1).or_else(|| c.get(2)).map_or("1", |m| m.as_str());
            let base = &joined[..c.get(0).map_or(joined.len(), |m| m.start())];
            match n.trim_start_matches('0') {
                "1" => base.to_string(),
                n => format!("{base} #s{n}"),
            }
        }
        None => joined,
    }
}

/// A key without the parts people and sites leave out: a leading article and
/// the "1" of a first film. Weak on its own, see `same_work`.
fn loose_key(key: &str) -> String {
    let mut list: Vec<&str> = key.split(' ').collect();
    if list.len() > 1 && matches!(list[0], "the" | "a" | "an") {
        list.remove(0);
    }
    let n = list.len();
    if n > 1 && list[n - 1] == "1" && !PART_WORDS.contains(&list[n - 2]) {
        list.pop();
    }
    list.join(" ")
}

/// Everything one site tells about a title.
#[derive(Debug, Clone, Default)]
pub struct Identity {
    kind: MediaType,
    year: Option<i32>,
    /// Complete names: the title and the original title.
    full: Vec<String>,
    /// Halves of a two-language title ("Başlangıç – Inception"). The text alone
    /// cannot tell them from "Avatar – The Way of Water", so they need a year.
    halves: Vec<String>,
}

fn parse_year(raw: &str) -> Option<i32> {
    let y = raw.trim().get(..4)?.parse::<i32>().ok()?;
    (1888..=2100).contains(&y).then_some(y)
}

fn push(list: &mut Vec<String>, key: String) {
    if !key.is_empty() && !list.contains(&key) {
        list.push(key);
    }
}

impl Identity {
    pub fn new(
        title: &str,
        original: Option<&str>,
        year: Option<&str>,
        url: &str,
        kind: MediaType,
    ) -> Self {
        let mut full = Vec::new();
        let mut halves = Vec::new();
        let names: Vec<&str> = std::iter::once(title)
            .chain(original)
            .filter(|n| !n.trim().is_empty())
            .collect();
        let known = year.and_then(parse_year).or_else(|| {
            names
                .iter()
                .find_map(|n| BRACKET_YEAR.captures(n).and_then(|c| parse_year(&c[1])))
        });
        for name in &names {
            let mut key = title_key(name);
            // "Dune 2021" names its year; "Wonder Woman 1984" does not.
            if let (Some(y), Some(c)) = (known, TRAILING_YEAR.captures(&key)) {
                if parse_year(&c[2]).is_some_and(|t| (t - y).abs() <= 1) {
                    key = c[1].to_string();
                }
            }
            push(&mut full, key);
            let parts: Vec<&str> = name
                .split(['–', '—', '|'])
                .flat_map(|p| p.split(" - "))
                .collect();
            if parts.len() > 1 {
                for p in parts {
                    let key = title_key(p);
                    let is_marker = key
                        .split(' ')
                        .all(|w| PART_WORDS.contains(&w) || w.parse::<u32>().is_ok());
                    if !is_marker && key.chars().count() >= 2 {
                        push(&mut halves, key);
                    }
                }
            }
        }
        halves.retain(|h| !full.contains(h));
        // A year in the address counts unless it is part of the name ("1917").
        let known = known.or_else(|| {
            let path = url::Url::parse(url).ok()?.path().to_string();
            URL_YEAR
                .captures_iter(&path)
                .filter_map(|c| parse_year(&c[1]))
                .find(|y| {
                    let y = y.to_string();
                    !full.iter().any(|k| k.split(' ').any(|w| w == y))
                })
        });
        Self {
            kind,
            year: known,
            full,
            halves,
        }
    }

    pub fn of(item: &MediaItem) -> Self {
        Self::new(
            &item.title,
            item.original_title.as_deref(),
            item.year.as_deref(),
            &item.url,
            item.media_type,
        )
    }

    pub fn of_alternate(alt: &AlternateMatch) -> Self {
        Self::new(
            &alt.title,
            alt.original_title.as_deref(),
            alt.year.as_deref(),
            &alt.url,
            alt.media_type,
        )
    }

    pub fn year(&self) -> Option<i32> {
        self.year
    }

    /// Every key two entries of the same work can share (index lookups).
    pub fn lookup_keys(&self) -> Vec<String> {
        let mut out = Vec::new();
        for k in self.full.iter().chain(&self.halves) {
            push(&mut out, loose_key(k));
        }
        out
    }

    /// Names in the form addresses use, for reading episode links.
    fn names(&self) -> impl Iterator<Item = String> + '_ {
        self.full.iter().chain(&self.halves).map(|k| compact(k))
    }
}

/// Why two entries were taken as the same work.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Strength {
    /// One half of a two-language title, a dropped article or a dropped "1";
    /// both years known and equal (±1).
    WithYear,
    /// The complete names are equal.
    Exact,
}

fn title_strength(a: &Identity, b: &Identity) -> Option<Strength> {
    if a.full.iter().any(|k| b.full.contains(k)) {
        return Some(Strength::Exact);
    }
    // Both halves on both sides, in either order.
    if a.halves.len() >= 2
        && a.halves.len() == b.halves.len()
        && a.halves.iter().all(|h| b.halves.contains(h))
    {
        return Some(Strength::Exact);
    }
    // A half may only meet a complete name: "Harry Potter – X" and
    // "Harry Potter – Y" share a half and are two films.
    let loose = |keys: &[String]| keys.iter().map(|k| loose_key(k)).collect::<HashSet<_>>();
    let (fa, fb) = (loose(&a.full), loose(&b.full));
    let weak = !fa.is_disjoint(&fb)
        || !loose(&a.halves).is_disjoint(&fb)
        || !loose(&b.halves).is_disjoint(&fa);
    weak.then_some(Strength::WithYear)
}

/// `None` when either side does not know its year.
fn years_agree(a: &Identity, b: &Identity) -> Option<bool> {
    Some((a.year? - b.year?).abs() <= 1)
}

/// Same film or series? Used where nothing but the two entries is known.
/// An unknown year next to a known one is a no: "Dune" could be either film.
pub fn same_work(a: &Identity, b: &Identity) -> Option<Strength> {
    if a.kind != b.kind {
        return None;
    }
    let strength = title_strength(a, b)?;
    match (a.year, b.year) {
        (Some(_), Some(_)) => years_agree(a, b)?.then_some(strength),
        (None, None) => (strength == Strength::Exact).then_some(strength),
        _ => None,
    }
}

/// Could these be the same work? Complete names and type are equal and the
/// years do not contradict; unlike `same_work` one year may be missing. Enough
/// to compare two videos, not to play one for the other.
pub fn may_be_same(a: &Identity, b: &Identity) -> bool {
    a.kind == b.kind
        && title_strength(a, b) == Some(Strength::Exact)
        && years_agree(a, b) != Some(false)
}

/// Alternates that belong to `item`. They come back from the interface (lists
/// and history keep them for months), so they are checked again before use.
/// Sites know different names of a work, so an alternate may be linked through
/// another one ("Inception" ~ "Başlangıç – Inception" ~ "Başlangıç").
pub fn trusted_alternates(item: &MediaItem) -> Vec<AlternateMatch> {
    let own = Identity::of(item);
    let mut known = vec![own.clone()];
    let mut left: Vec<(usize, Identity)> = item
        .alternate_matches
        .iter()
        .enumerate()
        .filter(|(_, a)| a.media_type == item.media_type)
        .filter(|(_, a)| !matches!((item.tmdb_id, a.tmdb_id), (Some(x), Some(y)) if x != y))
        .map(|(i, a)| (i, Identity::of_alternate(a)))
        .collect();
    let mut keep = HashSet::new();
    loop {
        let before = left.len();
        left.retain(|(i, alt)| {
            // Entries saved by older versions carry no year; equal names of a
            // card that was merged once are enough for those.
            let same_id =
                item.tmdb_id.is_some() && item.alternate_matches[*i].tmdb_id == item.tmdb_id;
            let linked = same_id
                || years_agree(&own, alt) != Some(false)
                    && known.iter().any(|k| {
                        same_work(k, alt).is_some()
                            || (years_agree(k, alt).is_none()
                                && title_strength(k, alt) == Some(Strength::Exact))
                    });
            if linked {
                keep.insert(*i);
                known.push(alt.clone());
            }
            !linked
        });
        if left.len() == before {
            break;
        }
    }
    item.alternate_matches
        .iter()
        .enumerate()
        .filter(|(i, _)| keep.contains(i))
        .map(|(_, a)| a.clone())
        .collect()
}

// ------------------------------------------------------------------- episodes

/// Season and episode written in an address.
pub fn numbers_in_url(url: &str) -> Option<(u32, u32)> {
    let c = SEASON_EPISODE.captures(url)?;
    let mut n = c
        .iter()
        .skip(1)
        .flatten()
        .filter_map(|m| m.as_str().parse().ok());
    Some((n.next()?, n.next()?))
}

/// An episode page, not a series page. Providers must not look for "the first
/// episode" there: the links on it lead to other episodes and other shows.
pub fn is_episode_url(url: &str) -> bool {
    let path = url::Url::parse(url).map_or_else(|_| url.to_string(), |u| u.path().to_string());
    SEASON_EPISODE.is_match(&path) || EPISODE_ONLY.is_match(&path)
}

fn compact(key: &str) -> String {
    key.chars().filter(|c| c.is_alphanumeric()).collect()
}

/// "breaking-bad-izle-6" → "breaking bad": sites number and decorate slugs.
fn slug_key(slug: &str) -> String {
    static TAIL: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"(?i)-(?:(?:izle|full|dizi|hd|x)(?:-?\d{1,3})?|hdf\d*)$").unwrap()
    });
    let mut s = slug.to_string();
    while let Some(m) = TAIL.find(&s) {
        if m.start() == 0 {
            break;
        }
        s.truncate(m.start());
    }
    title_key(&s)
}

/// The show an episode address names: "/dizi/dark/sezon-1/bolum-2" → "dark".
fn show_of_episode(url: &str) -> Option<String> {
    let path = url::Url::parse(url).ok()?.path().to_string();
    let at = SEASON_EPISODE
        .find(&path)
        .or_else(|| EPISODE_ONLY.find(&path))?
        .start();
    let slug = path[..at].rsplit('/').next()?;
    let key = compact(&slug_key(slug));
    // "/bolum/123": a number is an id, not a name.
    (key.chars().any(char::is_alphabetic)).then_some(key)
}

fn slug_of_page(url: &str) -> Option<String> {
    let path = url::Url::parse(url).ok()?.path().to_string();
    let slug = path.trim_end_matches('/').rsplit('/').next()?.to_string();
    let key = compact(&slug_key(&slug));
    key.chars().any(char::is_alphabetic).then_some(key)
}

/// "dexter3" is the site's third page called "dexter".
fn same_slug(page: &str, episode: &str) -> bool {
    page == episode
        || page
            .strip_prefix(episode)
            .is_some_and(|rest| rest.len() <= 2 && rest.bytes().all(|b| b.is_ascii_digit()))
}

/// Removes episodes of other shows from a series page. Pages also link to the
/// newest episodes of the site, and collectors that read every episode link
/// picked those up as this show's season and episode.
///
/// `names` is the series as the card knows it; the page's own title and address
/// count too. Addresses that name no show (ids) are left alone. When no address
/// names this series the list is kept only if it is clearly one show.
pub fn keep_own_episodes(page: &mut MediaItem, card: Option<&Identity>) {
    if page.episodes.is_empty() {
        return;
    }
    let shows: Vec<Option<String>> = page
        .episodes
        .iter()
        .map(|e| show_of_episode(&e.url))
        .collect();
    let mut counts: HashMap<&str, usize> = HashMap::new();
    for s in shows.iter().flatten() {
        *counts.entry(s).or_default() += 1;
    }
    let mut names: HashSet<String> = Identity::of(page).names().collect();
    if let Some(card) = card {
        names.extend(card.names());
    }
    let slug = slug_of_page(&page.url);
    let is_own = |show: &str| {
        names.contains(show) || slug.as_deref().is_some_and(|slug| same_slug(slug, show))
    };
    let own: HashSet<String> = if counts.keys().any(|s| is_own(s)) {
        counts
            .keys()
            .filter(|s| is_own(s))
            .map(|s| s.to_string())
            .collect()
    } else {
        let total: usize = counts.values().sum();
        counts
            .iter()
            .filter(|(_, n)| **n * 2 > total)
            .map(|(s, _)| s.to_string())
            .collect()
    };
    let mut keep = shows
        .iter()
        .map(|s| s.as_ref().is_none_or(|s| own.contains(s)))
        .collect::<Vec<_>>()
        .into_iter();
    page.episodes.retain(|_| keep.next().unwrap_or(true));
}

/// What a fetched page says about being the wanted work.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Page {
    Same,
    /// Its title says nothing useful and nothing speaks against it.
    Unclear,
    Other,
}

/// Compares a fetched page with the card it was opened for: removed titles
/// redirect to the front page or to another title.
pub fn check_page(wanted: &[Identity], page: &MediaItem) -> Page {
    let found = Identity::of(page);
    let years_differ = |w: &Identity| years_agree(w, &found) == Some(false);
    let strongest = wanted
        .iter()
        .filter_map(|w| title_strength(w, &found).map(|s| (s, !years_differ(w))))
        .max();
    match strongest {
        // The year was compared when the site listed it. Detail pages mention
        // others ("Chernobyl, 1986 yılında…").
        Some((Strength::Exact, _)) | Some((_, true)) => return Page::Same,
        Some(_) => return Page::Other,
        None => {}
    }
    let shows: HashSet<String> = page
        .episodes
        .iter()
        .filter_map(|e| show_of_episode(&e.url))
        .collect();
    if shows.is_empty() {
        return if wanted.iter().any(years_differ) {
            Page::Other
        } else {
            Page::Unclear
        };
    }
    let named = |s: &String| wanted.iter().any(|w| w.names().any(|n| n == *s));
    // The page is the one the card points at, whatever language it is in.
    let slug = slug_of_page(&page.url);
    let at_home = |s: &String| slug.as_deref().is_some_and(|slug| same_slug(slug, s));
    if shows.iter().any(|s| named(s) || at_home(s)) {
        Page::Same
    } else {
        Page::Other
    }
}

/// The one address for a season and episode, or nothing: a list where the
/// number is missing, contradicts its own address or is used for several
/// episodes cannot be trusted to play the right one.
pub fn pick_episode(list: &[EpisodeItem], season: u32, episode: u32) -> Option<&EpisodeItem> {
    let hits: Vec<&EpisodeItem> = list
        .iter()
        .filter(|e| e.season == season && e.episode == episode)
        .filter(|e| numbers_in_url(&e.url).is_none_or(|n| n == (season, episode)))
        .collect();
    let distinct: HashSet<&str> = hits.iter().map(|e| e.url.as_str()).collect();
    // Two addresses are a dubbed and a subtitled page; more is a numbering error.
    (distinct.len() <= 2).then(|| hits.first().copied())?
}

/// Cache key of a resolved stream: only the same title, kind, year, provider
/// page and (for series) season and episode share an entry.
pub fn stream_key(item: &MediaItem, episode: Option<&EpisodeItem>) -> String {
    let id = Identity::of(item);
    let kind = match item.media_type {
        MediaType::Movie => "movie",
        MediaType::Series => "series",
    };
    let year = id.year.map_or_else(String::new, |y| y.to_string());
    let mut key = format!(
        "{kind}|{}|{}|{}|{year}",
        item.provider_id.to_lowercase(),
        item.url,
        title_key(&item.title)
    );
    if let Some(e) = episode {
        key.push_str(&format!("|s{}e{}|{}", e.season, e.episode, e.url));
    }
    key
}

#[cfg(test)]
mod tests {
    use super::*;
    use MediaType::{Movie, Series};

    type Entry = (
        &'static str,
        Option<&'static str>,
        Option<&'static str>,
        MediaType,
    );

    fn id((title, original, year, kind): Entry) -> Identity {
        Identity::new(title, original, year, "https://a.example/x", kind)
    }

    fn e(title: &'static str, year: Option<&'static str>, kind: MediaType) -> Entry {
        (title, None, year, kind)
    }

    #[test]
    fn same_titles_match() {
        let pairs = [
            (
                e("Mr. Robot", Some("2015"), Series),
                e("Mr Robot izle", Some("2015"), Series),
            ),
            (e("Mr. Robot", None, Series), e("MR. ROBOT", None, Series)),
            (
                e("Kuruluş Osman", None, Series),
                e("KURULUŞ OSMAN izle", None, Series),
            ),
            (
                e("Işıklar İçinde", None, Movie),
                e("ışıklar içinde", None, Movie),
            ),
            (
                e("Love, Death & Robots", Some("2019"), Series),
                e("Love Death and Robots", Some("2019"), Series),
            ),
            (
                e("Suç ve Ceza", None, Series),
                e("Suç & Ceza", None, Series),
            ),
            (
                e("Gladiator II", Some("2024"), Movie),
                e("Gladiator 2 Türkçe Dublaj izle", Some("2024"), Movie),
            ),
            (
                e("Dune: Part Two", Some("2024"), Movie),
                e("Dune Part 2 (2024) 1080p", None, Movie),
            ),
            (
                e("The Office", Some("2005"), Series),
                e("Office", Some("2005"), Series),
            ),
            (
                e("Attack on Titan Final Season", None, Series),
                e("Attack on Titan: Final Season", None, Series),
            ),
            (
                e("Attack on Titan Season 2", None, Series),
                e("Attack on Titan 2. Sezon izle", None, Series),
            ),
            (
                ("Başlangıç", Some("Inception"), Some("2010"), Movie),
                e("Inception", Some("2010"), Movie),
            ),
            (
                e("Başlangıç – Inception", Some("2010"), Movie),
                e("Inception", Some("2010"), Movie),
            ),
            (
                e("Inception - Başlangıç", None, Movie),
                e("Başlangıç – Inception", None, Movie),
            ),
            (
                e("Dune 2021", Some("2021"), Movie),
                e("Dune", Some("2021"), Movie),
            ),
            (
                e("1917", Some("2019"), Movie),
                e("1917 izle", Some("2019"), Movie),
            ),
            (
                e("Amélie", Some("2001"), Movie),
                e("Amelie", Some("2001"), Movie),
            ),
            (e("進撃の巨人", None, Series), e("進撃の巨人", None, Series)),
        ];
        for (a, b) in pairs {
            assert!(same_work(&id(a), &id(b)).is_some(), "{a:?} ~ {b:?}");
            assert!(same_work(&id(b), &id(a)).is_some(), "{b:?} ~ {a:?}");
        }
    }

    #[test]
    fn different_titles_never_match() {
        let pairs = [
            (
                e("Mr. Robot", Some("2015"), Series),
                e("Robot", Some("2015"), Series),
            ),
            (
                e("Mr. Robot", None, Series),
                e("Mr. Robot Aldattığı", None, Series),
            ),
            (
                e("You", Some("2018"), Series),
                e("You Me Her", Some("2018"), Series),
            ),
            (e("You", None, Series), e("Young Sheldon", None, Series)),
            (e("Dark", None, Series), e("Dark Matter", None, Series)),
            (
                e("Dark", Some("2017"), Series),
                e("Dark Winds", Some("2017"), Series),
            ),
            (e("Lost", None, Series), e("Lost Ollie", None, Series)),
            (e("Lost", None, Series), e("Lost in Space", None, Series)),
            (e("From", None, Series), e("From Darkness", None, Series)),
            (e("See", None, Series), e("See No Evil", None, Series)),
            (
                e("It", Some("2017"), Movie),
                e("It Follows", Some("2017"), Movie),
            ),
            (
                e("It", Some("2017"), Movie),
                e("It Chapter Two", Some("2019"), Movie),
            ),
            (e("Her", None, Movie), e("Here", None, Movie)),
            (e("Up", None, Movie), e("Up in the Air", None, Movie)),
            (e("Us", None, Movie), e("Us and Them", None, Movie)),
            (
                e("The Boys", Some("2019"), Series),
                e("The Boys Presents: Diabolical", Some("2022"), Series),
            ),
            (
                e("The Boys", None, Series),
                e("The Boys Presents - Diabolical", None, Series),
            ),
            (
                e("House", Some("2004"), Series),
                e("House of the Dragon", Some("2022"), Series),
            ),
            (
                e("House of Cards", None, Series),
                e("House of the Dragon", None, Series),
            ),
            (
                e("Joker", Some("2019"), Movie),
                e("Joker: Folie à Deux", Some("2024"), Movie),
            ),
            (
                e("Joker", Some("2019"), Movie),
                e("Joker – Folie à Deux", Some("2024"), Movie),
            ),
            (
                e("Joker", None, Movie),
                e("Joker - Folie à Deux", None, Movie),
            ),
            (
                e("Dune", Some("1984"), Movie),
                e("Dune", Some("2021"), Movie),
            ),
            (e("Dune", None, Movie), e("Dune", Some("2021"), Movie)),
            (
                e("Dune", Some("2021"), Movie),
                e("Dune: Part Two", Some("2024"), Movie),
            ),
            (
                e("Avatar", Some("2009"), Movie),
                e("Avatar: The Last Airbender", Some("2024"), Series),
            ),
            (
                e("Avatar", None, Series),
                e("Avatar: The Last Airbender", None, Series),
            ),
            (
                e("Avatar", Some("2009"), Movie),
                e("Avatar - The Way of Water", Some("2022"), Movie),
            ),
            (
                e("Gladiator", Some("2000"), Movie),
                e("Gladiator II", Some("2024"), Movie),
            ),
            (e("Gladiator", None, Movie), e("Gladiator 2", None, Movie)),
            (
                e("Fargo", Some("1996"), Movie),
                e("Fargo", Some("1996"), Series),
            ),
            (
                e("The Office", Some("2005"), Series),
                e("The Office", Some("2001"), Series),
            ),
            (
                e("The Office", Some("2005"), Series),
                e("The Office", None, Series),
            ),
            (
                e("Attack on Titan", None, Series),
                e("Attack on Titan Final Season", None, Series),
            ),
            (
                e("Attack on Titan", None, Series),
                e("Attack on Titan 2. Sezon", None, Series),
            ),
            (
                e("Harry Potter – Ölüm Yadigârları 1", Some("2010"), Movie),
                e("Harry Potter – Ölüm Yadigârları 2", Some("2011"), Movie),
            ),
            (
                ("Aşk", Some("Amour"), Some("2012"), Movie),
                ("Aşk", Some("Love"), Some("2015"), Movie),
            ),
            (e("The Darkness", None, Series), e("Darkness", None, Series)),
            (e("進撃の巨人", None, Series), e("鬼滅の刃", None, Series)),
        ];
        for (a, b) in pairs {
            assert_eq!(same_work(&id(a), &id(b)), None, "{a:?} != {b:?}");
            assert_eq!(same_work(&id(b), &id(a)), None, "{b:?} != {a:?}");
        }
    }

    #[test]
    fn years_come_from_the_title_or_address_but_not_from_the_name() {
        let year = |t: &str, y: Option<&str>, url: &str| Identity::new(t, None, y, url, Movie).year;
        assert_eq!(year("Dune (1984)", None, "https://a/x"), Some(1984));
        assert_eq!(year("Dune", None, "https://a/dune-2021-izle/"), Some(2021));
        assert_eq!(year("1917", None, "https://a/1917-izle/"), None);
        assert_eq!(
            year("Wonder Woman 1984", None, "https://a/wonder-woman-1984"),
            None
        );
        assert_eq!(year("2012", Some("2009"), "https://a/2012"), Some(2009));
        assert_eq!(title_key("2012"), "2012");
        assert_ne!(title_key("1917"), title_key("2012"));
    }

    fn series(title: &str, url: &str, episodes: &[(u32, u32, &str)]) -> MediaItem {
        MediaItem {
            title: title.into(),
            url: url.into(),
            media_type: Series,
            episodes: episodes
                .iter()
                .map(|(season, episode, url)| EpisodeItem {
                    title: String::new(),
                    url: url.to_string(),
                    season: *season,
                    episode: *episode,
                })
                .collect(),
            ..Default::default()
        }
    }

    /// The Mr. Robot report: links to other shows on the series page were
    /// listed as Mr. Robot's own season 1 episode 1.
    #[test]
    fn links_to_other_shows_are_not_this_shows_episodes() {
        let site = "https://www.hdfilmcehennemi.is/dizi";
        let urls = [
            format!("{site}/the-bear-izle-3/sezon-1/bolum-1-hd2/"),
            format!("{site}/mr-robot-izle-6/sezon-1/bolum-1-hd18/"),
            format!("{site}/mr-robot-izle-6/sezon-1/bolum-2-hd12/"),
            format!("{site}/dark-izle-7/sezon-1/bolum-2/"),
        ];
        let mut page = series(
            "Mr. Robot",
            &format!("{site}/mr-robot-izle-4/"),
            &[
                (1, 1, &urls[0]),
                (1, 1, &urls[1]),
                (1, 2, &urls[2]),
                (1, 2, &urls[3]),
            ],
        );
        keep_own_episodes(&mut page, None);
        let left: Vec<&str> = page.episodes.iter().map(|e| e.url.as_str()).collect();
        assert_eq!(left, [urls[1].as_str(), urls[2].as_str()]);
    }

    #[test]
    fn decorated_slugs_still_belong_to_their_show() {
        let cases = [
            (
                "Dexter",
                "https://www.diziyou.love/dexter3/",
                "https://www.diziyou.love/dexter-1-sezon-1-bolum/",
            ),
            (
                "Mr. Robot",
                "https://dizirella.one/dizi/mr-robot-wlev-3978/",
                "https://dizirella.one/mr-robot-1-sezon-1-bolum-qybw-47484/",
            ),
            (
                "Karanlık Madde",
                "https://a.example/dizi/dark-matter/",
                "https://a.example/dizi/dark-matter/sezon-1/bolum-1",
            ),
            (
                "The Uncanny Counter",
                "https://koreanturk.tv/dizi/the-uncanny-counter/",
                "https://koreanturk.tv/bolum/the-uncanny-counter-1-bolum/",
            ),
            (
                "Avatar",
                "https://www.ddizi.tel/diziler/142/avatar",
                "https://www.ddizi.tel/izle/18443/avatar-the-last-airbender-1-bolum.htm",
            ),
        ];
        for (title, url, episode) in cases {
            let mut page = series(title, url, &[(1, 1, episode)]);
            keep_own_episodes(&mut page, None);
            assert_eq!(page.episodes.len(), 1, "{title}");
        }
    }

    #[test]
    fn a_front_page_has_no_episodes_of_the_series() {
        let mut page = series(
            "Son Bölümler",
            "https://a.example/dizi/eski-dizi/",
            &[
                (1, 1, "https://a.example/dizi/dark/sezon-1/bolum-1"),
                (2, 4, "https://a.example/dizi/silo/sezon-2/bolum-4"),
                (3, 2, "https://a.example/dizi/from/sezon-3/bolum-2"),
            ],
        );
        let wanted = [id(e("Eski Dizi", None, Series))];
        assert_eq!(check_page(&wanted, &page), Page::Other);
        keep_own_episodes(&mut page, wanted.first());
        assert!(page.episodes.is_empty());
    }

    #[test]
    fn pages_are_checked_against_the_card() {
        let card = [id(e("Mr. Robot", Some("2015"), Series))];
        let page = |title: &str, year: Option<&str>| MediaItem {
            title: title.into(),
            year: year.map(str::to_string),
            url: "https://a.example/dizi/x/".into(),
            media_type: Series,
            ..Default::default()
        };
        assert_eq!(check_page(&card, &page("Mr. Robot", None)), Page::Same);
        assert_eq!(
            check_page(&card, &page("Mr. Robot", Some("2016"))),
            Page::Same
        );
        assert_eq!(
            check_page(&card, &page("Mr. Robot", Some("1999"))),
            Page::Same
        );
        assert_eq!(check_page(&card, &page("Dark", Some("2017"))), Page::Other);
        assert_eq!(check_page(&card, &page("Dizi", None)), Page::Unclear);
    }

    #[test]
    fn episodes_map_to_the_same_number_or_to_nothing() {
        let s = series(
            "Dark",
            "https://a.example/dizi/dark",
            &[
                (1, 1, "https://a.example/dizi/dark/sezon-1/bolum-1"),
                (1, 2, "https://a.example/dizi/dark/sezon-1/bolum-2"),
                // The collector read the wrong number.
                (1, 3, "https://a.example/dizi/dark/sezon-2/bolum-3"),
                // Numbers that could not be read all became episode 4.
                (1, 4, "https://a.example/v/1"),
                (1, 4, "https://a.example/v/2"),
                (1, 4, "https://a.example/v/3"),
            ],
        );
        let pick = |s_no, e_no| pick_episode(&s.episodes, s_no, e_no).map(|e| e.url.as_str());
        assert_eq!(
            pick(1, 2),
            Some("https://a.example/dizi/dark/sezon-1/bolum-2")
        );
        assert_eq!(pick(1, 3), None);
        assert_eq!(pick(1, 4), None);
        assert_eq!(pick(2, 1), None);
        assert_eq!(pick(1, 9), None);
    }

    #[test]
    fn episode_addresses() {
        for url in [
            "https://a.example/dizi/x/sezon-1/bolum-2",
            "https://a.example/mr-robot-4-sezon-13-bolum/",
            "https://koreanturk.tv/bolum/dream-to-you-12-bolum/",
            "https://animecix.tv/titles/1/x/season/1/episode/2",
        ] {
            assert!(is_episode_url(url), "{url}");
        }
        for url in [
            "https://a.example/dizi/x",
            "https://www.diziyou.love/mr-robot/",
            "https://a.example/diziler/mr-robot-izle/",
        ] {
            assert!(!is_episode_url(url), "{url}");
        }
        assert_eq!(
            numbers_in_url("https://a.example/mr-robot-4-sezon-13-bolum/"),
            Some((4, 13))
        );
        assert_eq!(numbers_in_url("https://a.example/x-12-bolum/"), None);
    }

    fn alternate(title: &str, year: Option<&str>, kind: MediaType) -> AlternateMatch {
        AlternateMatch {
            provider_id: title.into(),
            provider_name: title.into(),
            url: format!("https://{}.example/x", title.len()),
            title: title.into(),
            media_type: kind,
            year: year.map(str::to_string),
            original_title: None,
            tmdb_id: None,
        }
    }

    #[test]
    fn saved_alternates_are_checked_again() {
        let mut card = MediaItem {
            title: "Inception".into(),
            year: Some("2010".into()),
            url: "https://a.example/inception".into(),
            alternate_matches: vec![
                // Linked only through the entry after it.
                alternate("Başlangıç", Some("2010"), Movie),
                alternate("Başlangıç – Inception", Some("2010"), Movie),
                alternate("Inception", None, Movie),
                alternate("Inception", Some("1998"), Movie),
                alternate("Inception", Some("2010"), Series),
                alternate("Interstellar", Some("2010"), Movie),
            ],
            ..Default::default()
        };
        let titles: Vec<String> = trusted_alternates(&card)
            .into_iter()
            .map(|a| a.title)
            .collect();
        assert_eq!(titles, ["Başlangıç", "Başlangıç – Inception", "Inception"]);
        card.title = "Mr. Robot".into();
        card.media_type = Series;
        card.alternate_matches = vec![alternate("Robot", None, Series)];
        assert!(trusted_alternates(&card).is_empty());
    }

    #[test]
    fn stream_keys_do_not_collide() {
        let item = |title: &str, year: Option<&str>, provider: &str, kind| MediaItem {
            title: title.into(),
            year: year.map(str::to_string),
            provider_id: provider.into(),
            media_type: kind,
            url: "https://a.example/x".into(),
            ..Default::default()
        };
        let ep = |season, episode| EpisodeItem {
            season,
            episode,
            url: "https://a.example/v".into(),
            ..Default::default()
        };
        let base = item("Dune", Some("2021"), "a", Movie);
        let key = stream_key(&base, None);
        assert_eq!(key, stream_key(&base.clone(), None));
        for other in [
            item("Dune", Some("1984"), "a", Movie),
            item("Dune", Some("2021"), "b", Movie),
            item("Dune", Some("2021"), "a", Series),
            item("Dune Part Two", Some("2021"), "a", Movie),
        ] {
            assert_ne!(key, stream_key(&other, None));
        }
        let show = item("Dark", None, "a", Series);
        let s1e1 = stream_key(&show, Some(&ep(1, 1)));
        assert_ne!(s1e1, stream_key(&show, Some(&ep(1, 2))));
        assert_ne!(s1e1, stream_key(&show, Some(&ep(2, 1))));
        assert_ne!(
            s1e1,
            stream_key(&item("Lost", None, "a", Series), Some(&ep(1, 1)))
        );
    }
}
