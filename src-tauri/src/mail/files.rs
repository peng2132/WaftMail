use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, BufWriter, Read, Write},
    path::{Path, PathBuf},
};

pub fn cache_key(id: &str) -> String {
    format!("{:x}", Sha256::digest(id.as_bytes()))
}

pub fn write_cached_blob(
    attachments_dir: &Path,
    account_id: &str,
    raw_filename: &str,
    data: &[u8],
) -> Result<PathBuf, String> {
    let hash = format!("{:x}", Sha256::digest(data));
    let safe = filename(raw_filename);
    let dir = attachments_dir
        .join(cache_key(account_id))
        .join("blobs")
        .join(&hash[..2])
        .join(&hash);
    let dest = dir.join(&safe);
    if dest.is_file()
        && dest
            .metadata()
            .is_ok_and(|meta| meta.len() == data.len() as u64)
    {
        return Ok(dest);
    }
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!(".waft-part-{}", uuid::Uuid::new_v4()));
    if let Err(e) = fs::write(&tmp, data).and_then(|_| fs::rename(&tmp, &dest)) {
        let _ = fs::remove_file(&tmp);
        if dest.is_file()
            && dest
                .metadata()
                .is_ok_and(|meta| meta.len() == data.len() as u64)
        {
            return Ok(dest);
        }
        return Err(e.to_string());
    }
    Ok(dest)
}

pub fn prune_empty_ancestors(mut dir: Option<&Path>, stop_at: &Path) {
    while let Some(current) = dir {
        if current == stop_at || !current.starts_with(stop_at) {
            break;
        }
        if fs::remove_dir(current).is_err() {
            break;
        }
        dir = current.parent();
    }
}

pub fn filename(raw: &str) -> String {
    let leaf = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let mut name = String::new();
    for c in leaf.trim().trim_matches('.').chars() {
        if name.len() + c.len_utf8() > 180 {
            break;
        }
        name.push(
            if c.is_control() || matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                c
            },
        );
    }
    if name.trim().is_empty() {
        "attachment".into()
    } else {
        name
    }
}

// create_new also refuses existing symlinks. On a failed copy, remove only the file we created.
pub fn write_new(dir: &Path, name: &str, mut source: impl Read) -> io::Result<PathBuf> {
    fs::create_dir_all(dir)?;
    let safe = filename(name);
    let base = Path::new(&safe);
    let stem = base
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("attachment");
    let ext = base
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| format!(".{s}"))
        .unwrap_or_default();
    for seq in 0_u32.. {
        let target = dir.join(if seq == 0 {
            safe.clone()
        } else {
            format!("{stem} ({seq}){ext}")
        });
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
        {
            Ok(mut f) => {
                if let Err(e) = io::copy(&mut source, &mut f).and_then(|_| f.sync_all()) {
                    drop(f);
                    let _ = fs::remove_file(&target);
                    return Err(e);
                }
                return Ok(target);
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::other("无法生成唯一文件名"))
}

/// Writes an attachment stream into a temporary `.waft-part-*` file under `dir` and
/// atomically promotes it to a collision-free final filename on [`Self::finalize`].
/// If dropped without calling [`Self::finalize`], the temporary file is deleted.
pub struct StreamingNewFile {
    dir: PathBuf,
    temp_path: PathBuf,
    writer: Option<BufWriter<File>>,
    finalized: bool,
}

impl StreamingNewFile {
    pub fn create(dir: &Path) -> io::Result<Self> {
        fs::create_dir_all(dir)?;
        let token = uuid::Uuid::new_v4().as_hyphenated().to_string();
        let temp_path = dir.join(format!(".waft-part-{token}"));
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)?;
        Ok(Self {
            dir: dir.to_path_buf(),
            temp_path,
            writer: Some(BufWriter::with_capacity(64 * 1024, file)),
            finalized: false,
        })
    }

    pub fn write_all(&mut self, bytes: &[u8]) -> io::Result<()> {
        let writer = self
            .writer
            .as_mut()
            .ok_or_else(|| io::Error::other("附件临时写入器已关闭"))?;
        writer.write_all(bytes)
    }

    pub fn finalize(mut self, name: &str) -> io::Result<PathBuf> {
        let mut writer = self
            .writer
            .take()
            .ok_or_else(|| io::Error::other("附件临时写入器已关闭"))?;
        writer.flush()?;
        let file = writer.into_inner().map_err(|e| e.into_error())?;
        file.sync_all()?;
        drop(file);

        let safe = filename(name);
        let base = Path::new(&safe);
        let stem = base
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("attachment");
        let ext = base
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| format!(".{s}"))
            .unwrap_or_default();

        for seq in 0_u32.. {
            let target = self.dir.join(if seq == 0 {
                safe.clone()
            } else {
                format!("{stem} ({seq}){ext}")
            });
            match fs::hard_link(&self.temp_path, &target) {
                Ok(()) => {
                    let _ = fs::remove_file(&self.temp_path);
                    self.finalized = true;
                    return Ok(target);
                }
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) if e.kind() == io::ErrorKind::Unsupported => {
                    // Fallback for filesystems without hard links: copy into a newly created file.
                    let dest = OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(&target);
                    match dest {
                        Ok(mut out) => {
                            let mut src = File::open(&self.temp_path)?;
                            if let Err(err) = io::copy(&mut src, &mut out).and_then(|_| out.sync_all()) {
                                drop(out);
                                let _ = fs::remove_file(&target);
                                return Err(err);
                            }
                            let _ = fs::remove_file(&self.temp_path);
                            self.finalized = true;
                            return Ok(target);
                        }
                        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
                        Err(err) => return Err(err),
                    }
                }
                Err(e) => return Err(e),
            }
        }
        Err(io::Error::other("无法生成唯一文件名"))
    }
}

impl Drop for StreamingNewFile {
    fn drop(&mut self) {
        if !self.finalized {
            self.writer.take();
            let _ = fs::remove_file(&self.temp_path);
        }
    }
}

// ---- Staged compose attachments -------------------------------------------------------
//
// A file picked in the compose window is written here once and referred to by a token from
// then on. Before this, every draft autosave carried all attachments as base64 through IPC
// and rewrote them into the database.

static STAGING_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

pub fn set_staging_dir(dir: PathBuf) {
    let _ = STAGING_DIR.set(dir);
}

fn staged_path(id: &str) -> Result<PathBuf, String> {
    // The token comes back from the window; accept nothing that is not one of our UUIDs.
    let id = uuid::Uuid::parse_str(id).map_err(|_| "附件标识无效".to_string())?;
    let dir = STAGING_DIR.get().ok_or("附件暂存目录尚未就绪")?;
    Ok(dir.join(id.as_hyphenated().to_string()))
}

/// Stores the bytes and returns the token that stands for them.
pub fn stage(bytes: &[u8]) -> Result<String, String> {
    Ok(stage_reader(bytes)?.staged_id)
}

pub fn stage_reader(mut source: impl Read) -> Result<crate::models::StagedAttachment, String> {
    let id = uuid::Uuid::new_v4().as_hyphenated().to_string();
    let dest = staged_path(&id)?;
    let dir = dest.parent().ok_or("附件暂存目录无效")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!(".{id}.part"));
    let written = (|| -> io::Result<u64> {
        let mut file = fs::File::create_new(&tmp)?;
        let size = io::copy(&mut source, &mut file)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, dest)?;
        Ok(size)
    })()
    .map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("暂存附件失败: {e}")
    })?;
    Ok(crate::models::StagedAttachment {
        staged_id: id,
        size: written as i64,
    })
}

pub(crate) fn staged_matches(id: &str, cached: &Path, size: u64) -> bool {
    let Ok(path) = staged_path(id) else { return false };
    let Ok(mut left) = File::open(path) else { return false };
    let Ok(mut right) = OpenOptions::new().read(true).write(true).open(cached) else { return false };
    if !left.metadata().is_ok_and(|m| m.len() == size) || !right.metadata().is_ok_and(|m| m.len() == size) {
        return false;
    }
    let (mut a, mut b) = ([0u8; 16384], [0u8; 16384]);
    let mut remaining = size;
    while remaining > 0 {
        let n = remaining.min(a.len() as u64) as usize;
        if left.read_exact(&mut a[..n]).is_err() || right.read_exact(&mut b[..n]).is_err() || a[..n] != b[..n] {
            return false;
        }
        remaining -= n as u64;
    }
    right.sync_all().is_ok()
}

pub fn discard_staged(id: &str) {
    if let Ok(path) = staged_path(id) {
        let _ = fs::remove_file(path);
    }
}

/// The attachment's bytes as base64, whether it is inline or staged.
pub fn attachment_base64(att: &crate::models::ComposeAttachment) -> Result<String, String> {
    use base64::Engine;
    match att.staged_id.as_deref() {
        Some(id) if att.data_base64.is_empty() => {
            let bytes = fs::read(staged_path(id)?)
                .map_err(|e| format!("附件「{}」的文件已无法读取: {e}", att.filename))?;
            Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
        }
        _ => Ok(att.data_base64.clone()),
    }
}

/// Returns the raw decoded bytes of an attachment directly from staged disk storage or inline base64.
pub(crate) fn attachment_bytes(att: &crate::models::ComposeAttachment) -> Result<Vec<u8>, String> {
    use base64::Engine;
    match att.staged_id.as_deref() {
        Some(id) if att.data_base64.is_empty() => fs::read(staged_path(id)?)
            .map_err(|e| format!("附件「{}」的文件已无法读取: {e}", att.filename)),
        _ => base64::engine::general_purpose::STANDARD
            .decode(&att.data_base64)
            .map_err(|_| format!("无法读取附件 {}", att.filename)),
    }
}

pub(crate) fn attachment_size(att: &crate::models::ComposeAttachment) -> Result<u64, String> {
    if let Some(id) = att.staged_id.as_deref().filter(|_| att.data_base64.is_empty()) {
        return fs::metadata(staged_path(id)?)
            .map(|meta| meta.len())
            .map_err(|e| format!("附件「{}」的文件已无法读取: {e}", att.filename));
    }
    Ok((att.data_base64.trim_end_matches('=').len() as u64 * 3) / 4)
}

/// The request with every staged attachment loaded, ready to hand to SMTP or a provider API.
/// Borrows the original when there is nothing to load.
pub fn hydrated(
    req: &crate::models::ComposeRequest,
) -> Result<std::borrow::Cow<'_, crate::models::ComposeRequest>, String> {
    if !req
        .attachments
        .iter()
        .any(|a| a.staged_id.is_some() && a.data_base64.is_empty())
    {
        return Ok(std::borrow::Cow::Borrowed(req));
    }
    let mut full = req.clone();
    for att in &mut full.attachments {
        att.data_base64 = attachment_base64(att)?;
    }
    Ok(std::borrow::Cow::Owned(full))
}

/// Removes staged files that no stored message refers to any more. Files younger than a day
/// are kept: they may belong to a compose window that has not saved yet.
pub fn sweep_staged(referenced: &std::collections::HashSet<String>) {
    let Some(dir) = STAGING_DIR.get() else { return };
    let Ok(entries) = fs::read_dir(dir) else { return };
    let day = std::time::Duration::from_secs(24 * 3600);
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age > day);
        if old && !referenced.contains(&name) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn streaming_new_file_handles_collisions_and_cleans_up_on_drop() {
        let dir = std::env::temp_dir().join(format!("waftmail-files-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();

        // Successful write + collision numbering.
        let mut s1 = StreamingNewFile::create(&dir).unwrap();
        s1.write_all(b"first-content").unwrap();
        let p1 = s1.finalize("report.pdf").unwrap();
        assert_eq!(p1.file_name().unwrap(), "report.pdf");
        assert_eq!(fs::read(&p1).unwrap(), b"first-content");

        let mut s2 = StreamingNewFile::create(&dir).unwrap();
        s2.write_all(b"second-content").unwrap();
        let p2 = s2.finalize("report.pdf").unwrap();
        assert_eq!(p2.file_name().unwrap(), "report (1).pdf");
        assert_eq!(fs::read(&p2).unwrap(), b"second-content");

        // Dropped unfinalized stream leaves no leftover `.waft-part-*` file.
        {
            let mut abandoned = StreamingNewFile::create(&dir).unwrap();
            abandoned.write_all(b"partial").unwrap();
        }
        let entries: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert!(!entries.iter().any(|name| name.starts_with(".waft-part-")));

        let _ = fs::remove_dir_all(&dir);
    }
}
