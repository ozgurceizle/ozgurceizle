//! Sistem tarayıcısında adres açma ve site önerisi formu.

use reqwest::Url;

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
}
