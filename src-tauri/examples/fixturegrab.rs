//! Downloads the pages the provider parsers read and saves them, trimmed, as
//! offline test fixtures under `tests/fixtures/<provider>/`.
//!
//!   cargo run --example fixturegrab               (every provider)
//!   cargo run --example fixturegrab -- dizipal    (only the named ones)
//!
//! For each provider it saves the listing page(s) its popular parser reads and
//! one detail page (a series where the provider has series, otherwise a
//! film); providers that pick their servers on an episode or watch page also
//! get that page. Pages are fetched with the app's own HTTP client (browser
//! User-Agent, the site's referer). A page that turns out to be a bot check
//! (Cloudflare challenge, Turnstile, DDoS-Guard) is not saved and the provider is skipped;
//! this tool never tries to get past one.
//!
//! Trimming drops what no parser reads: inline `<style>`, comments, `<svg>`
//! and inline scripts, except scripts that carry data a parser reads (JSON-LD,
//! `JSON.parse(atob(…))`, `videoPlayerData`, Next.js payloads, …) and the
//! `<script src>` tags themselves.

use std::path::{Path, PathBuf};

use once_cell::sync::Lazy;
use regex::Regex;

use ozgurceizle_lib::models::{MediaItem, MediaType};
use ozgurceizle_lib::net;
use ozgurceizle_lib::providers::trait_def::MediaProvider;
use ozgurceizle_lib::providers::{
    cizgimax::CizgimaxProvider, dizifilmizle::DizifilmizleProvider, dizifon::DizifonProvider,
    dizilla::DizillaProvider, dizipal::DizipalProvider, dizipub::DizipubProvider,
    dizirella::DizirellaProvider, diziyou::DiziyouProvider, drfilm::DrfilmProvider,
    filmizle::FilmizleProvider, filmmodu::FilmmoduProvider, hdfilmvip::HdfilmVipProvider,
    izlemovie::IzleMovieProvider, jetfilm::JetfilmProvider, kultfilmler::KultfilmlerProvider,
};

static SCRIPT_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?is)<script\b([^>]*)>(.*?)</script\s*>").unwrap());
static STYLE_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?is)<style\b[^>]*>.*?</style\s*>").unwrap());
static SVG_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?is)<svg\b.*?</svg\s*>").unwrap());
static COMMENT_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)<!--(.*?)-->").unwrap());
static LEADING_WS_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?m)^[ \t]+").unwrap());
static BLANK_LINES_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\n{2,}").unwrap());
static DATA_URI_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"data:([a-zA-Z0-9/+.-]+);base64,[A-Za-z0-9+/=]{64,}").unwrap());
static CLASS_ATTR_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r#"\bclass="([^"]*)""#).unwrap());
/// Tailwind-style utility classes (`px-4`, `md:flex`, `text-sm`, …). No
/// parser selects on these, and on some sites they make up half of the page.
/// Spacing and size prefixes only count with a size after them, so site
/// classes such as `p-v12-ep-list` stay.
static UTILITY_CLASS_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"^-?(?:[a-z0-9-]+:.*|.*[\[\]/].*|(?:p[xytrbl]?|m[xytrbl]?|w|h|size|gap(?:-[xy])?|z|top|left|right|bottom|inset(?:-[xy])?|space-[xy]|opacity|duration|delay|order|basis|min-[wh]|max-[wh]|leading|tracking|scale|translate-[xy]|rotate|line-clamp|col-span|row-span|grid-cols|grid-rows)-(?:\d.*|px|auto|full|screen|min|max|fit|none|xs|sm|md|lg|xl|\dxl|tight|snug|normal|relaxed|loose|wide|wider|widest)|flex|grid|block|inline|hidden|contents|absolute|relative|fixed|sticky|static|isolate|truncate|uppercase|lowercase|capitalize|italic|underline|antialiased|transition|transform|sr-only|visible|invisible|grow|shrink|(?:inline|flex|items|justify|self|place|text|font|bg|border|rounded|shadow|overflow|transition|ease|object|aspect|cursor|select|pointer-events|divide|ring|outline|fill|stroke|drop-shadow|backdrop|blur|from|via|to|whitespace|break|decoration|will-change|auto-cols|auto-rows|tabular|grow|shrink)-.*)$",
    )
    .unwrap()
});
/// Parsers match these inside class names (`[class*='poster']` and the like),
/// so a class holding one is never dropped.
const CLASS_WORDS_READ: [&str; 9] = [
    "poster", "title", "imdb", "release", "story", "content", "synopsis", "rating", "trailer",
];

/// Inline scripts holding any of these are kept: some parser reads them.
const KEEP_SCRIPT_MARKERS: [&str; 9] = [
    "application/ld+json",
    "JSON.parse(atob",
    "videoPlayerData",
    "__NEXT_DATA__",
    "self.__next_f",
    "__PLAYER__",
    "film_id",
    "movie_id",
    "video_id",
];

/// Markers of a bot-check page served instead of the real one. Cloudflare's
/// passive `/cdn-cgi/challenge-platform/…/jsd/main.js` beacon sits on normal
/// pages too, and neither is a Turnstile widget inside a sign-up form on a
/// page that was served normally.
const CHALLENGE_MARKERS: [&str; 6] = [
    "<title>just a moment",
    "<title>attention required",
    "<title>ddos-guard",
    "checking your browser",
    "_cf_chl_opt",
    "cf-chl-",
];

/// Listing pages above this are cut (before a tag) so fixtures stay small;
/// the cards near the top are plenty for the tests.
const LISTING_MAX: usize = 140 * 1024;

/// A kept script longer than this is cut down to the lines holding a marker
/// (Çizgimax buries its one `servers` line in 60 KB of player code).
const SCRIPT_LINES_ABOVE: usize = 8 * 1024;

/// Blocks no parser reads that make up most of some pages: the A–Z index of
/// every series in the site menu (DiziBOX, DiziYou).
const DROP_BLOCKS: [&str; 1] = [r#"<div class="alphabetical-category-wrapper">"#];

/// Removes the `<div …>` starting at each `DROP_BLOCKS` marker up to its
/// matching `</div>`.
fn drop_blocks(html: &str) -> String {
    let mut out = html.to_string();
    for marker in DROP_BLOCKS {
        while let Some(start) = out.find(marker) {
            let mut depth = 0usize;
            let mut i = start;
            let mut end = None;
            while i < out.len() {
                let rest = &out[i..];
                if rest.starts_with("<div") {
                    depth += 1;
                    i += 4;
                } else if rest.starts_with("</div>") {
                    depth -= 1;
                    i += 6;
                    if depth == 0 {
                        end = Some(i);
                        break;
                    }
                } else {
                    i += rest.chars().next().map_or(1, char::len_utf8);
                }
            }
            let Some(end) = end else { break };
            out.replace_range(start..end, "");
        }
    }
    out
}

/// Returns the bot-check marker found in the page, if any.
fn challenge_marker(html: &str) -> Option<&'static str> {
    let lower = html.to_ascii_lowercase();
    CHALLENGE_MARKERS
        .iter()
        .copied()
        .find(|m| lower.contains(m))
}

/// `keep_data_scripts` is false for listing pages: no listing parser reads a
/// script, so all inline script bodies go there.
fn trim_html(html: &str, keep_data_scripts: bool) -> String {
    let html = drop_blocks(html);
    let out = SCRIPT_RE.replace_all(&html, |c: &regex::Captures| {
        let attrs = &c[1];
        let body = &c[2];
        let has_marker = |s: &str| KEEP_SCRIPT_MARKERS.iter().any(|m| s.contains(m));
        let keep = keep_data_scripts && (has_marker(attrs) || has_marker(body));
        let whole_data = attrs.contains("ld+json") || body.contains("self.__next_f");
        if keep && body.len() > SCRIPT_LINES_ABOVE && !whole_data {
            let lines: Vec<&str> = body.lines().filter(|l| has_marker(l)).collect();
            format!("<script{attrs}>\n{}\n</script>", lines.join("\n"))
        } else if keep {
            c[0].to_string()
        } else {
            // `<script src>` tags stay (a parser may read the src); the body goes.
            format!("<script{attrs}></script>")
        }
    });
    let out = STYLE_RE.replace_all(&out, "");
    let out = SVG_RE.replace_all(&out, "<svg></svg>");
    // DRFilm labels its sources with `<!-- baslik: … -->` comments.
    let out = COMMENT_RE.replace_all(&out, |c: &regex::Captures| {
        if c[1].to_ascii_lowercase().contains("baslik") {
            c[0].to_string()
        } else {
            String::new()
        }
    });
    let out = DATA_URI_RE.replace_all(&out, "data:$1;base64,AA==");
    let out = CLASS_ATTR_RE.replace_all(&out, |c: &regex::Captures| {
        let kept: Vec<&str> = c[1]
            .split_whitespace()
            .filter(|t| {
                !UTILITY_CLASS_RE.is_match(t) || CLASS_WORDS_READ.iter().any(|w| t.contains(w))
            })
            .collect();
        format!("class=\"{}\"", kept.join(" "))
    });
    let out = LEADING_WS_RE.replace_all(&out, "");
    BLANK_LINES_RE.replace_all(&out, "\n").into_owned()
}

struct Grab {
    dir: PathBuf,
    sources: Vec<String>,
    saved: usize,
    blocked: bool,
}

impl Grab {
    fn new(root: &Path, id: &str) -> Self {
        Self {
            dir: root.join(id),
            sources: Vec::new(),
            saved: 0,
            blocked: false,
        }
    }

    async fn page(&mut self, name: &str, url: &str, referer: Option<&str>, listing: bool) -> bool {
        if self.blocked {
            return false;
        }
        let Some(html) = net::get_html(url, referer).await else {
            println!("  {name}: fetch failed {url}");
            return false;
        };
        if let Some(marker) = challenge_marker(&html) {
            println!("  {name}: bot check ({marker}) served at {url}; skipping provider");
            self.blocked = true;
            return false;
        }
        let mut trimmed = trim_html(&html, !listing);
        if listing && trimmed.len() > LISTING_MAX {
            let mut cut = LISTING_MAX;
            while !trimmed.is_char_boundary(cut) {
                cut -= 1;
            }
            let cut = trimmed[..cut].rfind('<').unwrap_or(cut);
            trimmed.truncate(cut);
            trimmed.push_str("\n</body></html>\n");
        }
        std::fs::create_dir_all(&self.dir).expect("create fixture dir");
        std::fs::write(self.dir.join(format!("{name}.html")), &trimmed).expect("write fixture");
        self.sources.push(format!("{name}.html {url}"));
        self.saved += 1;
        println!(
            "  {name}: {} KB -> {} KB  {url}",
            html.len() / 1024,
            trimmed.len() / 1024
        );
        true
    }

    fn finish(self) {
        if self.saved > 0 && !self.blocked {
            let mut list = self.sources.join("\n");
            list.push('\n');
            std::fs::write(self.dir.join("sources.txt"), list).expect("write sources.txt");
        }
    }
}

/// Picks the card to save as the detail page: a series where possible.
fn pick(items: &[MediaItem], series: bool) -> Option<MediaItem> {
    let want = if series {
        MediaType::Series
    } else {
        MediaType::Movie
    };
    items
        .iter()
        .find(|i| i.media_type == want)
        .or_else(|| items.first())
        .cloned()
}

fn pick_movie(items: &[MediaItem]) -> Option<MediaItem> {
    items
        .iter()
        .find(|i| i.media_type == MediaType::Movie)
        .cloned()
}

/// What to fetch for one provider.
struct Plan {
    /// `(fixture name, url, referer)` of the listing pages.
    listings: Vec<(&'static str, String, Option<String>)>,
    /// Referer for detail and episode pages.
    referer: String,
    /// Also save a film page next to the series page (film-only parsers).
    movie_too: bool,
    /// Also save the first episode page of the series.
    episode: bool,
}

fn plan_for(id: &str) -> Option<Plan> {
    let p = |listings: Vec<(&'static str, &str, Option<&str>)>,
             referer: &str,
             movie_too: bool,
             episode: bool| Plan {
        listings: listings
            .into_iter()
            .map(|(n, u, r)| (n, u.to_string(), r.map(str::to_string)))
            .collect(),
        referer: referer.to_string(),
        movie_too,
        episode,
    };
    Some(match id {
        "kultfilmler" => p(
            vec![("home", "https://kultfilmler.net/", None)],
            "https://kultfilmler.net",
            false,
            false,
        ),
        "jetfilm" => p(
            vec![("home", "https://jetfilmizle.app/", None)],
            "https://jetfilmizle.app",
            false,
            false,
        ),
        "filmmodu" => p(
            vec![
                ("home", "https://filmmodu.cc/", None),
                (
                    "series_list",
                    "https://filmmodu.cc/yabanci-dizi-izle-hd",
                    Some("https://filmmodu.cc/"),
                ),
            ],
            "https://filmmodu.cc/",
            true,
            false,
        ),
        "hdfilmvip" => p(
            vec![
                (
                    "home",
                    "https://hdfilmcehennemi.vip/",
                    Some("https://hdfilmcehennemi.vip/"),
                ),
                (
                    "series_list",
                    "https://hdfilmcehennemi.vip/diziler/",
                    Some("https://hdfilmcehennemi.vip/"),
                ),
            ],
            "https://hdfilmcehennemi.vip/",
            true,
            false,
        ),
        "drfilm" => p(
            vec![("home", "https://drfilmizle.com/", None)],
            "https://drfilmizle.com/",
            false,
            false,
        ),
        "diziyou" => p(
            vec![("home", "https://www.diziyou.love/", None)],
            "https://www.diziyou.love",
            false,
            true,
        ),
        "filmizle" => p(
            vec![
                ("home", "https://filmizle.ink/", None),
                (
                    "series_list",
                    "https://filmizle.ink/Kategori/dizi-izle/",
                    Some("https://filmizle.ink/"),
                ),
            ],
            "https://filmizle.ink/",
            true,
            false,
        ),
        "dizifon" => p(
            vec![(
                "home",
                "https://www.dizifon.cc/",
                Some("https://www.dizifon.cc/"),
            )],
            "https://www.dizifon.cc/",
            false,
            true,
        ),
        "dizipub" => p(
            vec![("home", "https://www.dizibox.live/", None)],
            "https://www.dizibox.live/",
            false,
            true,
        ),
        "dizilla" => p(
            vec![(
                "home",
                "https://www.dizigom.news/",
                Some("https://www.dizigom.news/"),
            )],
            "https://www.dizigom.news/",
            false,
            true,
        ),
        "dizipal" => p(
            vec![("home", "https://dizipal3010.com/", None)],
            "https://dizipal3010.com",
            false,
            true,
        ),
        "dizifilmizle" => p(
            vec![("home", "https://dizifilmizle.to/", None)],
            "https://dizifilmizle.to",
            true,
            true,
        ),
        "izlemovie" => p(
            vec![
                ("home", "https://izle.movie/", None),
                (
                    "trend",
                    "https://izle.movie/trend",
                    Some("https://izle.movie"),
                ),
            ],
            "https://izle.movie",
            false,
            false,
        ),
        "dizirella" => p(
            vec![(
                "archive",
                "https://dizirella.one/dizi-arsivi/",
                Some("https://dizirella.one"),
            )],
            "https://dizirella.one",
            false,
            true,
        ),
        "cizgimax" => p(
            vec![("home", "https://cizgimax.online/", None)],
            "https://cizgimax.online",
            false,
            true,
        ),
        _ => return None,
    })
}

async fn grab(provider: &dyn MediaProvider, root: &Path) {
    let id = provider.id();
    println!("[{id}]");
    let Some(plan) = plan_for(id) else {
        println!("  no plan");
        return;
    };
    let mut g = Grab::new(root, id);
    for (name, url, referer) in &plan.listings {
        g.page(name, url, referer.as_deref(), true).await;
    }
    if g.blocked || g.saved == 0 {
        g.finish();
        return;
    }

    let popular = provider.get_popular().await;
    let Some(item) = pick(&popular, provider.supports_series()) else {
        println!("  popular list is empty; no detail page");
        g.finish();
        return;
    };
    let detail_name = if item.media_type == MediaType::Series {
        "series"
    } else {
        "movie"
    };
    g.page(detail_name, &item.url, Some(&plan.referer), false)
        .await;

    if plan.movie_too && item.media_type == MediaType::Series {
        if let Some(movie) = pick_movie(&popular) {
            g.page("movie", &movie.url, Some(&plan.referer), false)
                .await;
        }
    }

    if id == "izlemovie" {
        // Servers are listed on the watch page, `/izle/<slug>`.
        if let Some(slug) = item.url.trim_end_matches('/').rsplit('/').next() {
            let watch = format!("https://izle.movie/izle/{slug}");
            g.page("watch", &watch, Some(&item.url), false).await;
        }
    }

    if plan.episode && item.media_type == MediaType::Series {
        match provider.get_details(&item.url).await {
            Some(d) => match d.episodes.first() {
                Some(ep) => {
                    g.page("episode", &ep.url, Some(&item.url), false).await;
                }
                None => println!("  details have no episodes; no episode page"),
            },
            None => println!("  details failed; no episode page"),
        }
    }
    g.finish();
}

#[tokio::main]
async fn main() {
    let only: Vec<String> = std::env::args().skip(1).collect();
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures");
    let providers: Vec<Box<dyn MediaProvider>> = vec![
        Box::new(KultfilmlerProvider),
        Box::new(JetfilmProvider),
        Box::new(FilmmoduProvider),
        Box::new(HdfilmVipProvider),
        Box::new(DrfilmProvider),
        Box::new(DiziyouProvider),
        Box::new(FilmizleProvider),
        Box::new(DizifonProvider),
        Box::new(DizipubProvider),
        Box::new(DizillaProvider),
        Box::new(DizipalProvider),
        Box::new(DizifilmizleProvider),
        Box::new(IzleMovieProvider),
        Box::new(DizirellaProvider),
        Box::new(CizgimaxProvider),
    ];
    for p in &providers {
        if only.is_empty() || only.iter().any(|o| o == p.id()) {
            grab(p.as_ref(), &root).await;
        }
    }
}
