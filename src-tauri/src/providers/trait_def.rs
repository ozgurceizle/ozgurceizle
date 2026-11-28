use crate::models::{MediaItem, StreamResult};

#[async_trait::async_trait]
pub trait MediaProvider: Send + Sync {
    fn id(&self) -> &'static str;
    fn name(&self) -> &'static str;
    fn priority(&self) -> u8;
    fn supports_series(&self) -> bool;

    async fn search(&self, query: &str) -> Vec<MediaItem>;
    async fn get_popular(&self) -> Vec<MediaItem>;
    async fn get_details(&self, url: &str) -> Option<MediaItem>;
    async fn extract_stream(&self, url: &str) -> Option<StreamResult>;
}
