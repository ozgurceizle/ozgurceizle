//! İndirme uçtan uca denemesi: cargo run --example dltest -- <master.m3u8> <çıkış klasörü>
use ozgurceizle_lib::download::{DownloadManager, DownloadStatus};
use ozgurceizle_lib::hlsdl::{self, DownloadChoice, TrackChoice};

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    let (url, out) = (args[1].clone(), std::path::PathBuf::from(&args[2]));
    let opts = hlsdl::options(&url::Url::parse(&url).unwrap(), "")
        .await
        .unwrap();
    println!(
        "seçenekler: kaliteler={:?} ses={:?}",
        opts.variants.iter().map(|v| &v.label).collect::<Vec<_>>(),
        opts.audio
            .iter()
            .map(|a| (&a.name, &a.language))
            .collect::<Vec<_>>()
    );
    let choice = DownloadChoice {
        variant_url: Some(opts.variants[0].url.clone()),
        quality: Some(opts.variants[0].label.clone()),
        audio: opts
            .audio
            .iter()
            .map(|a| TrackChoice {
                url: a.url.clone(),
                name: a.name.clone(),
                language: a.language.clone(),
            })
            .collect(),
        subtitles: vec![],
    };
    let mgr = DownloadManager::default();
    mgr.start_download(
        out.clone(),
        "test".into(),
        "Deneme".into(),
        url,
        String::new(),
        None,
        None,
        false,
        choice,
    )
    .await
    .unwrap();
    loop {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        let item = mgr
            .list(Some(out.clone()))
            .await
            .into_iter()
            .find(|i| i.id == "test")
            .unwrap();
        if matches!(
            item.status,
            DownloadStatus::Completed | DownloadStatus::Failed | DownloadStatus::Cancelled
        ) {
            println!("{item:#?}");
            break;
        }
    }
}
