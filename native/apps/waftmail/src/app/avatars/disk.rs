//! The desktop's private thumbnail cache. All file work runs on the background
//! executor. A reader can share a hit with another window without extending its life.

use super::{render_picture, thumbnail, Entry, LIFETIME, RETRY};
use std::fs;
use std::future::Future;
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use waftmail_core::SenderAvatar;

const SWEEP_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);
// Even an uncompressed 80 × 80 RGBA thumbnail takes only 25 KiB.
const MAX_SIZE: u64 = 64 * 1024;

#[derive(Clone)]
pub(super) struct Cache(Arc<Mutex<Store>>);

struct Store {
    dir: PathBuf,
    generation: u64,
    swept: Option<Instant>,
}

impl Cache {
    pub(super) fn new(data_dir: &Path) -> Self {
        let dir = data_dir.join("sender-avatars").join("v1");
        Self(Arc::new(Mutex::new(Store { dir, generation: 0, swept: None })))
    }

    // Serialise opt-outs with file writes, never with a network request. When a
    // newer lookup runs before the clearing task, that lookup does the clearing.
    fn access(&self, generation: u64) -> Option<MutexGuard<'_, Store>> {
        let mut store = self.0.lock().ok()?;
        if generation < store.generation {
            return None;
        }
        let clear = generation > store.generation;
        if clear || store.swept.is_none_or(|last| last.elapsed() >= SWEEP_INTERVAL) {
            store.sweep(clear);
            store.generation = generation;
            store.swept = Some(Instant::now());
        }
        Some(store)
    }

    pub(super) fn sweep(&self, generation: u64) {
        drop(self.access(generation));
    }

    pub(super) async fn load(&self, generation: u64, source: SenderAvatar, fetch: impl Future<Output = Option<Vec<u8>>>) -> Entry {
        let key = source.cache_key();
        {
            let Some(store) = self.access(generation) else { return Entry::new(Instant::now(), None) };
            if let Some(entry) = store.read(&key) {
                return entry;
            }
        }
        let rgba = fetch.await.as_deref().and_then(thumbnail);
        // Keep a re-encoded first frame, never the sender's metadata or original payload.
        let mut png = Cursor::new(Vec::new());
        let encoded = rgba.as_ref().is_none_or(|pixels| pixels.write_to(&mut png, image::ImageFormat::Png).is_ok());
        if encoded {
            if let Some(store) = self.access(generation) {
                store.write(&key, png.get_ref());
            }
        }
        Entry::new(Instant::now(), rgba.and_then(render_picture))
    }
}

// A zero-length file represents a short-lived miss. A restart must not trigger
// another site lookup for each sender that just fell back to Gravatar.
fn remaining(metadata: &fs::Metadata) -> Option<Duration> {
    if !metadata.is_file() || metadata.len() > MAX_SIZE {
        return None;
    }
    let ttl = if metadata.len() == 0 { RETRY } else { LIFETIME };
    let age = metadata.modified().ok()?.elapsed().ok()?;
    ttl.checked_sub(age).filter(|d| !d.is_zero())
}

impl Store {
    fn read(&self, key: &str) -> Option<Entry> {
        let file = fs::File::open(self.dir.join(format!("{key}.avatar"))).ok()?;
        let ttl = remaining(&file.metadata().ok()?)?;
        let mut bytes = Vec::new();
        file.take(MAX_SIZE + 1).read_to_end(&mut bytes).ok()?;
        let picture = if bytes.is_empty() { None } else { Some(render_picture(thumbnail(&bytes)?)?) };
        let now = Instant::now();
        Some(Entry { used: now, expires: now + ttl, picture })
    }

    fn write(&self, key: &str, bytes: &[u8]) {
        if fs::create_dir_all(&self.dir).is_err() {
            return;
        }
        let temp = self.dir.join(format!("{key}.part"));
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let Ok(mut file) = options.open(&temp) else { return };
        let result = file.write_all(bytes);
        drop(file);
        if result.is_err() || fs::rename(&temp, self.dir.join(format!("{key}.avatar"))).is_err() {
            let _ = fs::remove_file(temp);
        }
    }

    fn sweep(&self, clear: bool) {
        let Ok(files) = fs::read_dir(&self.dir) else { return };
        for file in files.flatten() {
            let path = file.path();
            if !path.file_stem().and_then(|s| s.to_str()).is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())) {
                continue;
            }
            let ext = path.extension().and_then(|s| s.to_str());
            if ext == Some("part") || (ext == Some("avatar") && (clear || file.metadata().ok().as_ref().and_then(remaining).is_none())) {
                let _ = fs::remove_file(path);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::executor::block_on;
    use std::time::SystemTime;

    struct Fixture {
        root: PathBuf,
        file: PathBuf,
        source: SenderAvatar,
    }

    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("waft-avatars-{}", uuid::Uuid::new_v4()));
            let source = SenderAvatar::sources("a@sub.example.org").next().unwrap();
            let key = source.cache_key();
            assert!(key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit()));
            let file = root.join("sender-avatars/v1").join(format!("{key}.avatar"));
            Self { root, file, source }
        }

        fn age(&self, duration: Duration) {
            let file = fs::OpenOptions::new().write(true).open(&self.file).unwrap();
            file.set_modified(SystemTime::now() - duration).unwrap();
        }

        fn reopen(&self, fetch: impl Future<Output = Option<Vec<u8>>>) -> Entry {
            block_on(Cache::new(&self.root).load(0, self.source.clone(), fetch))
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn thirty_days_from_the_download_even_across_restarts_and_repeated_reads() {
        let f = Fixture::new();
        let original = crate::app::avatars::tests::png(256, 256, 255);
        assert!(f.reopen(async { Some(original) }).picture.is_some());
        let saved = image::load_from_memory(&fs::read(&f.file).unwrap()).unwrap();
        assert_eq!((saved.width(), saved.height()), (80, 80));
        f.age(LIFETIME - SWEEP_INTERVAL);
        let time = f.file.metadata().unwrap().modified().unwrap();
        let hit = f.reopen(async { panic!("an unexpired picture must not go online") });
        assert!(hit.picture.is_some());
        assert!(hit.expires - hit.used <= SWEEP_INTERVAL + Duration::from_secs(1));
        assert_eq!(time, f.file.metadata().unwrap().modified().unwrap());
        f.age(LIFETIME + SWEEP_INTERVAL);
        assert!(f.reopen(async { None }).picture.is_none());
    }

    #[test]
    fn misses_expire_quickly_and_a_corrupt_thumbnail_can_be_replaced() {
        let f = Fixture::new();
        assert!(f.reopen(async { None }).picture.is_none());
        assert!(f.reopen(async { panic!("cached miss") }).picture.is_none());
        f.age(RETRY + Duration::from_secs(1));
        let png = || crate::app::avatars::tests::png(32, 32, 255);
        assert!(f.reopen(async { Some(png()) }).picture.is_some());
        fs::write(&f.file, b"broken").unwrap();
        assert!(f.reopen(async { Some(png()) }).picture.is_some());
    }

    #[test]
    fn opting_out_clears_thumbnails_and_late_responses_cannot_restore_them() {
        let f = Fixture::new();
        let cache = Cache::new(&f.root);
        let source = f.source.clone();
        block_on(cache.load(0, source.clone(), async { Some(crate::app::avatars::tests::png(32, 32, 255)) }));
        assert!(f.file.is_file());
        cache.sweep(1);
        assert!(!f.file.exists());
        block_on(cache.load(2, source, async {
            cache.sweep(3);
            Some(crate::app::avatars::tests::png(32, 32, 255))
        }));
        assert!(!f.file.exists());
    }
}
