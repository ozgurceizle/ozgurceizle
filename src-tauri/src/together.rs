//! Birlikte İzle: uygulama içi oda yok; her şey birlikteizlee.com'da.
//!
//! Bu komut yalnız o siteyi sistem tarayıcısında açar. Adresi kendisi
//! kurar (başlık verilirse o adla yeni bir film odası), dışarıdan URL
//! almaz; böylece web görünümünden keyfi bir adres açtırılamaz.

use reqwest::Url;

pub const SITE: &str = "https://birlikteizlee.com/";

/// Açılacak adres: başlık varsa o adla yeni film odası
/// (`?oda=yeni&mod=film&baslik=…`, en çok 120 karakter), yoksa ana sayfa.
pub fn url_for(title: Option<&str>) -> Url {
    let base = Url::parse(SITE).expect("sabit adres");
    match title.map(str::trim).filter(|t| !t.is_empty()) {
        Some(t) => {
            let t: String = t.chars().take(120).collect();
            Url::parse_with_params(
                SITE,
                &[("oda", "yeni"), ("mod", "film"), ("baslik", t.as_str())],
            )
            .unwrap_or(base)
        }
        None => base,
    }
}

/// Adresi işletim sisteminin varsayılan tarayıcısında açar (kabuk kullanmadan).
pub fn open(title: Option<&str>) -> Result<(), String> {
    open_url(url_for(title).as_str())
}

/// Yeni site önerisi: depodaki "Öneri" formu, site adresi ve not dolu açılır.
pub fn site_suggestion_url(site: &str, note: &str) -> Url {
    let site = site.trim().chars().take(200).collect::<String>();
    let note = note.trim().chars().take(1000).collect::<String>();
    let mut url =
        Url::parse("https://github.com/ozgurceizle/ozgurceizle/issues/new").expect("sabit adres");
    url.query_pairs_mut()
        .append_pair("template", "oneri.yml")
        .append_pair("labels", "öneri")
        .append_pair("title", &format!("Yeni site: {site}"))
        .append_pair("site", &site)
        .append_pair(
            "oneri",
            if note.is_empty() {
                "Bu sitenin kaynak olarak eklenmesini öneriyorum."
            } else {
                &note
            },
        );
    url
}

/// Verilen adresi varsayılan tarayıcıda açar; çağıranlar adresi kendisi kurar.
pub fn open_url(url: &str) -> Result<(), String> {
    let url = url.to_string();
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("rundll32");
        c.args(["url.dll,FileProtocolHandler", &url]);
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(&url);
        c
    };
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(&url);
        c
    };
    #[cfg(target_os = "android")]
    {
        let _ = url;
        return Err("android: web görünümü açar".into());
    }
    #[cfg(not(target_os = "android"))]
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suggestion_stays_on_github_form() {
        let u = site_suggestion_url(" filmsitesi.com ", "");
        assert_eq!(u.host_str(), Some("github.com"));
        assert_eq!(u.path(), "/ozgurceizle/ozgurceizle/issues/new");
        assert!(u
            .query_pairs()
            .any(|(k, v)| k == "site" && v == "filmsitesi.com"));
        assert!(u
            .query_pairs()
            .any(|(k, v)| k == "template" && v == "oneri.yml"));
    }

    #[test]
    fn only_opens_the_site() {
        assert_eq!(url_for(None).as_str(), SITE);
        assert_eq!(url_for(Some("  ")).as_str(), SITE);
        let u = url_for(Some("Dune & Çöl"));
        assert_eq!(u.host_str(), Some("birlikteizlee.com"));
        assert_eq!(u.scheme(), "https");
        let pairs: Vec<_> = u
            .query_pairs()
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
        assert_eq!(
            pairs,
            [
                ("oda".into(), "yeni".into()),
                ("mod".into(), "film".into()),
                ("baslik".into(), "Dune & Çöl".to_string())
            ]
        );
    }

    #[test]
    fn query_is_capped() {
        let long = "a".repeat(500);
        let u = url_for(Some(&long));
        let title = u.query_pairs().find(|(k, _)| k == "baslik").unwrap().1;
        assert_eq!(title.chars().count(), 120);
    }
}
