use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaType {
    #[default]
    Movie,
    Series,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeItem {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub season: u32,
    #[serde(default)]
    pub episode: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleTrack {
    #[serde(default)]
    pub file: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub language: String,
    #[serde(default)]
    pub default: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamVariant {
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub stream_url: String,
    #[serde(default)]
    pub referer: String,
    #[serde(default)]
    pub quality: String,
    #[serde(default)]
    pub is_hls: bool,
    #[serde(default)]
    pub subtitles: Vec<SubtitleTrack>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamResult {
    #[serde(default)]
    pub stream_url: String,
    #[serde(default)]
    pub referer: String,
    #[serde(default)]
    pub quality: String,
    #[serde(default)]
    pub is_hls: bool,
    #[serde(default)]
    pub subtitles: Vec<SubtitleTrack>,
    #[serde(default)]
    pub sources: Vec<StreamVariant>,
}

impl StreamResult {
    /// Ensures `sources` contains at least the primary stream, or promotes the
    /// first source into top-level fields if `stream_url` is empty.
    pub fn ensure_primary_source(&mut self, fallback_label: &str) {
        if self.sources.is_empty() && !self.stream_url.is_empty() {
            let label = if self.quality.trim().is_empty() {
                fallback_label.to_string()
            } else {
                self.quality.clone()
            };
            self.sources.push(StreamVariant {
                label,
                stream_url: self.stream_url.clone(),
                referer: self.referer.clone(),
                quality: self.quality.clone(),
                is_hls: self.is_hls,
                subtitles: self.subtitles.clone(),
            });
        } else if !self.sources.is_empty() && self.stream_url.is_empty() {
            let first = &self.sources[0];
            self.stream_url = first.stream_url.clone();
            self.referer = first.referer.clone();
            self.quality = first.quality.clone();
            self.is_hls = first.is_hls;
            if self.subtitles.is_empty() && !first.subtitles.is_empty() {
                self.subtitles = first.subtitles.clone();
            }
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlternateMatch {
    #[serde(default)]
    pub provider_id: String,
    #[serde(default)]
    pub provider_name: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub media_type: MediaType,
    /// Kept so the match can be checked again before playback.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub year: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tmdb_id: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaItem {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub original_title: Option<String>,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub poster: String,
    #[serde(default)]
    pub year: Option<String>,
    #[serde(default)]
    pub rating: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub media_type: MediaType,
    #[serde(default)]
    pub provider_id: String,
    #[serde(default)]
    pub provider_name: String,
    #[serde(default)]
    pub episodes: Vec<EpisodeItem>,
    #[serde(default)]
    pub alternate_matches: Vec<AlternateMatch>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tmdb_id: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInfo {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub supports_series: bool,
}
