//! Optional sender pictures for the desktop. Unlike account icons, these come from
//! addresses chosen by other people. Permission and cached thumbnails stay on this
//! device, shared with detached readers only while the choice remains in effect.

mod disk;

use gpui::{img, prelude::*, px, App, ChannelOrder, Img, RenderImage, SharedPixels};
use std::collections::{HashMap, HashSet};
use std::io::Cursor;
use std::sync::Arc;
use std::time::{Duration, Instant};
use waftmail_core::{models::MessageDetail, Core, SenderAvatar};

use super::WaftApp;
use crate::model::Thread;

const SETTING: &str = "senderAvatars";
const CAPACITY: usize = 256;
const CONCURRENT: usize = 4;
const RETRY: Duration = Duration::from_secs(15 * 60);
const LIFETIME: Duration = Duration::from_secs(30 * 24 * 60 * 60);

struct Entry {
    // Using the picture affects eviction order, never its expiry.
    used: Instant,
    expires: Instant,
    picture: Option<Arc<RenderImage>>,
}

impl Entry {
    fn new(now: Instant, picture: Option<Arc<RenderImage>>) -> Self {
        let ttl = if picture.is_some() { LIFETIME } else { RETRY };
        Self { used: now, expires: now + ttl, picture }
    }
}

#[derive(Default)]
struct Avatars {
    enabled: bool,
    blocked: bool,
    generation: u64,
    disk: Option<disk::Cache>,
    ready: HashMap<SenderAvatar, Entry>,
    pending: HashSet<SenderAvatar>,
}

impl gpui::Global for Avatars {}

pub(super) fn init(core: Option<&Core>, blocked: bool, cx: &mut App) {
    if !cx.has_global::<Avatars>() {
        let saved = core.and_then(|core| core.ui_value(SETTING).ok().flatten());
        let enabled = saved.as_deref() == Some("1");
        let disk = core.map(|core| disk::Cache::new(core.data_dir()));
        // Also remove leftovers if the previous process quit during an opt-out.
        let generation = u64::from(!enabled || blocked);
        if let Some(cache) = disk.clone() {
            cx.background_spawn(async move { cache.sweep(generation) }).detach();
        }
        cx.set_global(Avatars { enabled, blocked, generation, disk, ..Default::default() });
    }
}

pub(super) fn enabled(cx: &App) -> bool {
    cx.global::<Avatars>().enabled
}

pub(super) fn set_enabled(core: Option<&Core>, enabled: bool, cx: &mut App) {
    if let Some(core) = core {
        core.save_ui_value(SETTING, if enabled { "1" } else { "0" });
    }
    reset(enabled, cx.global::<Avatars>().blocked, cx);
}

pub(super) fn block_images(blocked: bool, cx: &mut App) {
    reset(enabled(cx), blocked, cx);
}

fn reset(enabled: bool, blocked: bool, cx: &mut App) {
    let old = cx.remove_global::<Avatars>();
    // Responses already in flight belong to the old choice, even after off → on.
    let generation = old.generation + 1;
    if let Some(cache) = old.disk.clone() {
        cx.background_spawn(async move { cache.sweep(generation) }).detach();
    }
    cx.set_global(Avatars { enabled, blocked, generation, disk: old.disk, ..Default::default() });
    for image in old.ready.into_values().filter_map(|e| e.picture) {
        cx.drop_image(image, None);
    }
    cx.refresh_windows();
}

enum Lookup {
    Show(Arc<RenderImage>, bool),
    Start(SenderAvatar),
    Initial,
}

impl Avatars {
    fn allows(&self, risk: Option<&str>) -> bool {
        self.enabled && !self.blocked && risk == Some("safe")
    }

    fn lookup(&mut self, email: &str, now: Instant) -> Lookup {
        for key in SenderAvatar::sources(email) {
            if let Some(entry) = self.ready.get_mut(&key).filter(|e| now < e.expires) {
                if let Some(image) = &entry.picture {
                    entry.used = now;
                    return Lookup::Show(image.clone(), key.is_site());
                }
                continue;
            }
            // No backlog for scrolled-away rows. Completion redraws visible rows, which
            // can then use the free slot. Never send a hash while the site lookup is pending.
            if self.pending.len() == CONCURRENT || !self.pending.insert(key.clone()) {
                return Lookup::Initial;
            }
            return Lookup::Start(key);
        }
        Lookup::Initial
    }

    fn finish(&mut self, generation: u64, key: SenderAvatar, entry: Entry) -> Option<Arc<RenderImage>> {
        if generation != self.generation || !self.pending.remove(&key) {
            return None;
        }
        let replaced = self.ready.insert(key, entry);
        if self.ready.len() <= CAPACITY {
            return replaced?.picture;
        }
        let oldest = self.ready.iter().min_by_key(|(_, e)| e.used)?.0.clone();
        self.ready.remove(&oldest)?.picture
    }
}

// Downsample off the UI thread. Decode one frame of an allowlisted raster format,
// never a document or the original bytes handed to a platform renderer.
fn thumbnail(bytes: &[u8]) -> Option<image::RgbaImage> {
    use image::{ImageFormat, ImageReader, Limits};
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format().ok()?;
    if !matches!(reader.format()?, ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::WebP) {
        return None;
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(512);
    limits.max_image_height = Some(512);
    limits.max_alloc = Some(4 * 1024 * 1024);
    reader.limits(limits);
    let image = reader.decode().ok()?;
    if image.width().min(image.height()) < 8 {
        return None;
    }
    let rgba = image.thumbnail(80, 80).into_rgba8();
    if rgba.pixels().all(|pixel| pixel[3] == 0) {
        return None;
    }
    Some(rgba)
}

fn render_picture(rgba: image::RgbaImage) -> Option<Arc<RenderImage>> {
    let pixels = SharedPixels::new(rgba.width(), rgba.height(), Arc::new(rgba.into_raw()), ChannelOrder::Rgba, false)?;
    Some(Arc::new(RenderImage::from_shared(pixels)))
}

impl WaftApp {
    pub(super) fn thread_picture(&self, th: &Thread, size: f32, cx: &mut App) -> Option<Img> {
        if th.is_draft || matches!(th.folder.as_str(), "spam" | "trash" | "drafts" | "sent") {
            return None;
        }
        self.sender_picture(&th.account_id, &th.sender_email, th.security_risk.as_deref(), size, cx)
    }

    pub(super) fn message_picture(&self, msg: &MessageDetail, size: f32, cx: &mut App) -> Option<Img> {
        if msg.is_spam || msg.is_sent || msg.is_draft || matches!(self.folder, "spam" | "trash") {
            return None;
        }
        if self.mailbox.detached.as_ref().is_some_and(|th| th.id == msg.thread_id && matches!(th.folder.as_str(), "spam" | "trash")) {
            return None;
        }
        let risk = self.security.sender_risk(msg);
        self.sender_picture(&msg.account_id, &msg.from.email, risk, size, cx)
    }

    fn sender_picture(&self, account: &str, email: &str, risk: Option<&str>, size: f32, cx: &mut App) -> Option<Img> {
        let cache = cx.global::<Avatars>();
        if !cache.allows(risk) || self.settings.values.block_remote_images || super::lock::locked(cx) {
            return None;
        }
        let core = self.mailbox.core.as_ref()?;
        if !core.mail_started()
            || self.mailbox.account(account)?.provider == "demo"
            || self.mailbox.accounts.iter().any(|a| a.email.eq_ignore_ascii_case(email))
        {
            return None;
        }
        let generation = cache.generation;
        match cx.global_mut::<Avatars>().lookup(email, Instant::now()) {
            Lookup::Initial => None,
            Lookup::Show(image, site) => {
                let side = if site { size * 0.72 } else { size };
                Some(img(image).size(px(side)).rounded(px(if site { side * 0.18 } else { side / 2. })))
            }
            Lookup::Start(key) => {
                let disk = cx.global::<Avatars>().disk.clone()?;
                let source = key.clone();
                let fetch = core.sender_avatar(key.clone());
                let decoded = cx.background_spawn(async move { disk.load(generation, source, fetch).await });
                cx.spawn(async move |cx| {
                    let entry = decoded.await;
                    cx.update(|cx| {
                        if let Some(old) = cx.global_mut::<Avatars>().finish(generation, key, entry) {
                            cx.drop_image(old, None);
                        }
                        cx.refresh_windows();
                    });
                })
                .detach();
                None
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FROM: &str = "sender@news.example.org";

    fn start(cache: &mut Avatars, email: &str, now: Instant) -> SenderAvatar {
        let Lookup::Start(key) = cache.lookup(email, now) else { panic!("expected one request") };
        key
    }

    #[test]
    fn only_enabled_unblocked_and_safe_senders_can_make_a_request() {
        let mut cache = Avatars::default();
        assert!(!cache.allows(Some("safe")));
        cache.enabled = true;
        for risk in [None, Some("unknown"), Some("caution"), Some("danger")] {
            assert!(!cache.allows(risk));
        }
        assert!(cache.allows(Some("safe")));
        cache.blocked = true;
        assert!(!cache.allows(Some("safe")));
    }

    #[test]
    fn site_must_miss_before_gravatar_then_initials_and_retry_site_first() {
        let mut cache = Avatars { enabled: true, ..Default::default() };
        let now = Instant::now();
        let site = start(&mut cache, FROM, now);
        assert!(site.is_site());
        assert!(matches!(cache.lookup("other@example.org", now), Lookup::Initial));
        assert_eq!(cache.pending.len(), 1);
        cache.finish(0, site, Entry::new(now, None));
        let profile = start(&mut cache, FROM, now);
        assert!(!profile.is_site());
        assert!(matches!(cache.lookup(FROM, now), Lookup::Initial));
        cache.finish(0, profile, Entry::new(now, None));
        assert!(matches!(cache.lookup(FROM, now), Lookup::Initial));
        assert!(start(&mut cache, FROM, now + RETRY).is_site());
    }

    #[test]
    fn a_site_miss_is_shared_but_a_gravatar_hit_belongs_to_one_address() {
        let mut cache = Avatars { enabled: true, ..Default::default() };
        let now = Instant::now();
        let site = start(&mut cache, FROM, now);
        cache.finish(0, site, Entry::new(now, None));
        let profile = start(&mut cache, FROM, now);
        let picture = thumbnail(&png(32, 32, 255)).and_then(render_picture).unwrap();
        cache.finish(0, profile, Entry::new(now, Some(picture.clone())));
        let Lookup::Show(hit, false) = cache.lookup(FROM, now) else { panic!("expected the sender's profile") };
        assert!(Arc::ptr_eq(&hit, &picture));
        assert!(!start(&mut cache, "other@example.org", now).is_site());
    }

    #[test]
    fn off_then_on_discards_old_work_and_visible_rows_share_the_new_icon() {
        let now = Instant::now();
        let mut cache = Avatars { enabled: true, generation: 2, ..Default::default() };
        let key = start(&mut cache, FROM, now);
        assert!(key.is_site());
        cache.finish(0, key.clone(), Entry::new(now, None));
        assert!(cache.ready.is_empty());
        assert!(cache.pending.contains(&key));
        let image = png(32, 32, 255);
        let picture = thumbnail(&image).and_then(render_picture).unwrap();
        cache.finish(2, key, Entry::new(now, Some(picture.clone())));
        let Lookup::Show(hit, true) = cache.lookup("other@example.org", now) else { panic!("expected the site icon") };
        assert!(Arc::ptr_eq(&picture, &hit));
        assert!(cache.pending.is_empty());
        assert!(matches!(cache.lookup(FROM, now + LIFETIME - Duration::from_secs(1)), Lookup::Show(_, true)));
        assert!(start(&mut cache, FROM, now + LIFETIME).is_site());
    }

    #[test]
    fn a_fast_scroll_bounds_in_flight_work_and_completed_entries() {
        let mut cache = Avatars { enabled: true, ..Default::default() };
        let now = Instant::now();
        for n in 0..CONCURRENT {
            start(&mut cache, &format!("one@site{n}.com"), now);
        }
        assert!(matches!(cache.lookup(FROM, now), Lookup::Initial));
        for n in 0..=CAPACITY {
            let key = cache.pending.iter().next().unwrap().clone();
            cache.finish(0, key, Entry::new(now, None));
            start(&mut cache, &format!("more@company{n}.org"), now);
        }
        assert_eq!(cache.ready.len(), CAPACITY);
        assert_eq!(cache.pending.len(), CONCURRENT);
    }

    pub(super) fn png(width: u32, height: u32, alpha: u8) -> Vec<u8> {
        let mut bytes = Cursor::new(Vec::new());
        let image = image::RgbaImage::from_pixel(width, height, image::Rgba([10, 80, 150, alpha]));
        image.write_to(&mut bytes, image::ImageFormat::Png).unwrap();
        bytes.into_inner()
    }

    #[test]
    fn a_broken_invisible_or_oversize_image_keeps_the_initials() {
        assert!(thumbnail(b"<svg/>").is_none());
        assert!(thumbnail(&png(1, 1, 255)).is_none());
        assert!(thumbnail(&png(32, 32, 0)).is_none());
        assert!(thumbnail(&png(513, 32, 255)).is_none());
        assert!(thumbnail(&png(64, 64, 255)).is_some());
    }
}
