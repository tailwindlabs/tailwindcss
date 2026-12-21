use crate::scanner::sources::{SourceEntry, Sources};
use fxhash::FxHashMap;
use std::borrow::Cow;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tracing::event;

const MAGIC: &[u8; 4] = b"TWOC";
const FORMAT_VERSION: u32 = 1;
const HEADER_LEN: usize = 24;
const MAX_CACHE_FILE_BYTES: usize = 256 * 1024 * 1024;
const MAX_RELATIVE_ANCESTOR_DEPTH: usize = 3;

/// Files modified within this window of scan start are not persisted so same-tick
/// modifications on coarse filesystems never serve stale candidates on a later scan.
const RACY_THRESHOLD: Duration = Duration::from_secs(2);

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

fn extractor_hash() -> u64 {
    u64::from_str_radix(env!("OXIDE_EXTRACTOR_HASH"), 16).unwrap_or(0)
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf29ce484222325u64, |h, &b| {
        (h ^ b as u64).wrapping_mul(0x100000001b3)
    })
}

fn system_time_to_unix(time: SystemTime) -> Option<(i64, u32)> {
    let d = time.duration_since(UNIX_EPOCH).ok()?;
    Some((i64::try_from(d.as_secs()).ok()?, d.subsec_nanos()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FileMeta {
    pub mtime_secs: i64,
    pub mtime_nanos: u32,
    pub size: u64,
}

impl FileMeta {
    pub(crate) fn from_metadata(meta: &fs::Metadata) -> Option<Self> {
        let (mtime_secs, mtime_nanos) = system_time_to_unix(meta.modified().ok()?)?;
        Some(Self {
            mtime_secs,
            mtime_nanos,
            size: meta.len(),
        })
    }

    pub(crate) fn is_safe_to_cache(&self, scan_start: SystemTime) -> bool {
        let Some(cutoff) = scan_start
            .checked_sub(RACY_THRESHOLD)
            .and_then(system_time_to_unix)
        else {
            return false;
        };
        (self.mtime_secs, self.mtime_nanos) < cutoff
    }
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct CachedFile {
    pub meta: FileMeta,
    pub start: u32,
    pub len: u32,
}

pub(crate) enum SaveEntry<'a> {
    Cached { start: u32, len: u32 },
    Fresh(&'a [String]),
}

pub(crate) struct LoadedCache {
    pub strings: Vec<String>,
    pub indices: Vec<u32>,
    pub files: FxHashMap<String, CachedFile>,
}

/// Canonicalize the longest existing ancestor of `dir` and re-attach the tail so
/// `path.starts_with(cache_dir)` matches walked canonical paths before `cache_dir` exists.
pub(crate) fn normalize_cache_dir(dir: &Path) -> PathBuf {
    if let Ok(canonical) = dunce::canonicalize(dir) {
        return canonical;
    }
    let mut tail = Vec::new();
    let mut cur = dir;
    while let Some(parent) = cur.parent() {
        if let Some(name) = cur.file_name() {
            tail.push(name.to_os_string());
        }
        if let Ok(mut canonical) = dunce::canonicalize(parent) {
            canonical.extend(tail.into_iter().rev());
            return canonical;
        }
        cur = parent;
    }
    dir.to_path_buf()
}

/// Pick a stable project anchor so cache keys stay valid across copied/relocated workspaces.
pub(crate) fn cache_anchor(sources: &Sources, cache_dir: &Path) -> PathBuf {
    sources
        .iter()
        .find_map(|s| match s {
            SourceEntry::Auto { base } => Some(base.clone()),
            _ => None,
        })
        .or_else(|| {
            sources.iter().find_map(|s| match s {
                SourceEntry::External { base } | SourceEntry::Pattern { base, .. } => {
                    Some(base.clone())
                }
                _ => None,
            })
        })
        .unwrap_or_else(|| cache_dir.to_path_buf())
}

fn normalize_sep(s: &str) -> Cow<'_, str> {
    #[cfg(windows)]
    if s.contains('\\') {
        return Cow::Owned(s.replace('\\', "/"));
    }
    Cow::Borrowed(s)
}

/// Convert `path` into a relocatable key relative to `anchor` (including sibling monorepo paths
/// up to `MAX_RELATIVE_ANCESTOR_DEPTH` parent levels), or fall back to the absolute path.
pub(crate) fn path_to_cache_key<'a>(path: &'a Path, anchor: &Path) -> Option<Cow<'a, str>> {
    if let Ok(rel) = path.strip_prefix(anchor) {
        let s = rel.to_str()?;
        return Some(if s.is_empty() {
            Cow::Borrowed(".")
        } else {
            normalize_sep(s)
        });
    }

    let mut ancestor = anchor;
    for depth in 1..=MAX_RELATIVE_ANCESTOR_DEPTH {
        let parent = ancestor.parent()?;
        if parent.components().count() <= 2 {
            break;
        }
        ancestor = parent;
        if let Ok(rel) = path.strip_prefix(ancestor) {
            let rel = normalize_sep(rel.to_str()?);
            return Some(Cow::Owned(format!("{}{rel}", "../".repeat(depth))));
        }
    }

    Some(normalize_sep(path.to_str()?))
}

pub(crate) fn cache_file_path(cache_dir: &Path, sources: &Sources, anchor: &Path) -> PathBuf {
    let mut buf = Vec::new();
    for source in sources.iter() {
        let (tag, base, pattern): (u8, &Path, Option<&str>) = match source {
            SourceEntry::Auto { base } => (1, base, None),
            SourceEntry::Pattern { base, pattern } => (2, base, Some(pattern)),
            SourceEntry::Ignored { base, pattern } => (3, base, Some(pattern)),
            SourceEntry::External { base } => (4, base, None),
        };
        buf.push(tag);
        if let Some(key) = path_to_cache_key(base, anchor) {
            buf.extend_from_slice(key.as_bytes());
        } else {
            buf.extend_from_slice(base.as_os_str().as_encoded_bytes());
        }
        if let Some(pattern) = pattern {
            buf.push(0);
            buf.extend_from_slice(pattern.as_bytes());
        }
        buf.push(0xff);
    }
    cache_dir.join(format!("scanner-{:016x}.bin", fnv1a_64(&buf)))
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, len: usize) -> Option<&'a [u8]> {
        let (head, tail) = self.0.split_at_checked(len)?;
        self.0 = tail;
        Some(head)
    }

    fn take_array<const N: usize>(&mut self) -> Option<[u8; N]> {
        self.take(N)?.try_into().ok()
    }

    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.take_array()?))
    }

    fn i64(&mut self) -> Option<i64> {
        Some(i64::from_le_bytes(self.take_array()?))
    }

    fn u64(&mut self) -> Option<u64> {
        Some(u64::from_le_bytes(self.take_array()?))
    }

    fn str(&mut self) -> Option<&'a str> {
        let len = self.u32()? as usize;
        std::str::from_utf8(self.take(len)?).ok()
    }
}

impl LoadedCache {
    #[tracing::instrument(skip_all)]
    pub(crate) fn load(path: &Path) -> Option<Self> {
        let len = fs::metadata(path).ok()?.len();
        if len < HEADER_LEN as u64 || len > MAX_CACHE_FILE_BYTES as u64 {
            return None;
        }
        Self::deserialize(&fs::read(path).ok()?)
    }

    fn deserialize(bytes: &[u8]) -> Option<Self> {
        let mut r = Reader(bytes);
        if r.take(4)? != MAGIC
            || r.u32()? != FORMAT_VERSION
            || r.u64()? != extractor_hash()
            || r.u64()? != fnv1a_64(bytes.get(HEADER_LEN..)?)
        {
            return None;
        }

        let string_count = r.u32()? as usize;
        if string_count.saturating_mul(4) > r.0.len() {
            return None;
        }
        let mut strings = Vec::with_capacity(string_count);
        for _ in 0..string_count {
            strings.push(r.str()?.to_owned());
        }

        let file_count = r.u32()? as usize;
        let total_indices = r.u32()? as usize;
        if file_count.saturating_mul(28) > r.0.len() || total_indices.saturating_mul(4) > r.0.len()
        {
            return None;
        }

        let mut indices = Vec::with_capacity(total_indices);
        let mut files = FxHashMap::with_capacity_and_hasher(file_count, Default::default());
        for _ in 0..file_count {
            let key = r.str()?.to_owned();
            let meta = FileMeta {
                mtime_secs: r.i64()?,
                mtime_nanos: r.u32()?,
                size: r.u64()?,
            };
            let len = r.u32()?;
            let start = u32::try_from(indices.len()).ok()?;
            if indices.len().checked_add(len as usize)? > total_indices {
                return None;
            }
            for _ in 0..len {
                let idx = r.u32()?;
                if (idx as usize) >= string_count {
                    return None;
                }
                indices.push(idx);
            }
            files.insert(key, CachedFile { meta, start, len });
        }

        (r.0.is_empty() && indices.len() == total_indices).then_some(Self {
            strings,
            indices,
            files,
        })
    }
}

#[tracing::instrument(skip_all)]
pub(crate) fn save(
    cache_dir: &Path,
    cache_file: &Path,
    anchor: &Path,
    old_cache: Option<&LoadedCache>,
    entries: &[(&Path, FileMeta, SaveEntry<'_>)],
) {
    if entries.is_empty() {
        if old_cache.is_some() {
            let _ = fs::remove_file(cache_file);
        }
        return;
    }

    let Some(bytes) = serialize(anchor, old_cache, entries) else {
        return;
    };

    if let Err(err) = write_atomic(cache_dir, cache_file, &bytes) {
        event!(
            tracing::Level::DEBUG,
            "Failed to write scanner cache {:?}: {:?}",
            cache_file,
            err
        );
    }
}

fn serialize<'a>(
    anchor: &Path,
    old_cache: Option<&'a LoadedCache>,
    entries: &[(&'a Path, FileMeta, SaveEntry<'a>)],
) -> Option<Vec<u8>> {
    let mut strings: Vec<&'a str> = Vec::new();
    let mut string_to_id: FxHashMap<&'a str, u32> = FxHashMap::default();
    let mut records: Vec<(Cow<'a, str>, FileMeta, u32, u32)> = Vec::with_capacity(entries.len());
    let mut flat_indices: Vec<u32> = Vec::new();

    for &(path, meta, ref entry) in entries {
        let Some(key) = path_to_cache_key(path, anchor) else {
            continue;
        };
        let start = u32::try_from(flat_indices.len()).ok()?;
        let mut push = |s: &'a str| -> Option<()> {
            let id = match string_to_id.get(s) {
                Some(&id) => id,
                None => {
                    let id = u32::try_from(strings.len()).ok()?;
                    strings.push(s);
                    string_to_id.insert(s, id);
                    id
                }
            };
            flat_indices.push(id);
            Some(())
        };

        match entry {
            SaveEntry::Cached { start: s, len: l } => {
                let old = old_cache?;
                for &old_idx in &old.indices[*s as usize..(*s + *l) as usize] {
                    push(&old.strings[old_idx as usize])?;
                }
            }
            SaveEntry::Fresh(candidates) => {
                for candidate in *candidates {
                    push(candidate)?;
                }
            }
        }

        let len = u32::try_from(flat_indices.len() - start as usize).ok()?;
        records.push((key, meta, start, len));
    }

    let mut buf = Vec::with_capacity(
        HEADER_LEN + 12 + strings.len() * 16 + records.len() * 64 + flat_indices.len() * 4,
    );
    buf.extend_from_slice(&[0u8; HEADER_LEN]);

    buf.extend_from_slice(&u32::try_from(strings.len()).ok()?.to_le_bytes());
    for s in &strings {
        buf.extend_from_slice(&u32::try_from(s.len()).ok()?.to_le_bytes());
        buf.extend_from_slice(s.as_bytes());
    }

    buf.extend_from_slice(&u32::try_from(records.len()).ok()?.to_le_bytes());
    buf.extend_from_slice(&u32::try_from(flat_indices.len()).ok()?.to_le_bytes());
    for (key, meta, start, len) in records {
        buf.extend_from_slice(&u32::try_from(key.len()).ok()?.to_le_bytes());
        buf.extend_from_slice(key.as_bytes());
        buf.extend_from_slice(&meta.mtime_secs.to_le_bytes());
        buf.extend_from_slice(&meta.mtime_nanos.to_le_bytes());
        buf.extend_from_slice(&meta.size.to_le_bytes());
        buf.extend_from_slice(&len.to_le_bytes());
        for &idx in &flat_indices[start as usize..(start + len) as usize] {
            buf.extend_from_slice(&idx.to_le_bytes());
        }
    }

    let checksum = fnv1a_64(&buf[HEADER_LEN..]);
    buf[0..4].copy_from_slice(MAGIC);
    buf[4..8].copy_from_slice(&FORMAT_VERSION.to_le_bytes());
    buf[8..16].copy_from_slice(&extractor_hash().to_le_bytes());
    buf[16..24].copy_from_slice(&checksum.to_le_bytes());
    Some(buf)
}

fn write_atomic(cache_dir: &Path, cache_file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    fs::create_dir_all(cache_dir)?;
    let gitignore = cache_dir.join(".gitignore");
    if !gitignore.exists() {
        let _ = fs::write(&gitignore, "*\n");
    }

    let name = cache_file
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("scanner");
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp = cache_dir.join(format!("{name}.{}.{seq}.tmp", std::process::id()));

    if let Err(err) = fs::write(&tmp, bytes) {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp, cache_file) {
        #[cfg(windows)]
        {
            let _ = fs::remove_file(cache_file);
            if fs::rename(&tmp, cache_file).is_ok() {
                return Ok(());
            }
        }
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn round_trip_corruption_and_racy_guard() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("scanner-test.bin");
        let anchor = Path::new("/workspace/repo/apps/web");
        let meta = |s, n, sz| FileMeta {
            mtime_secs: s,
            mtime_nanos: n,
            size: sz,
        };
        let (meta_a, meta_b) = (meta(1_700_000_000, 123, 42), meta(1_700_000_001, 0, 99));
        let cands_a = vec!["flex".into(), "p-4".into()];
        let cands_b = vec!["p-4".into(), "text-sm".into()];

        save(
            dir.path(),
            &file,
            anchor,
            None,
            &[
                (
                    Path::new("/workspace/repo/apps/web/src/a.tsx"),
                    meta_a,
                    SaveEntry::Fresh(&cands_a),
                ),
                (
                    Path::new("/workspace/repo/packages/ui/b.tsx"),
                    meta_b,
                    SaveEntry::Fresh(&cands_b),
                ),
            ],
        );

        let loaded = LoadedCache::load(&file).expect("cache should load");
        let a = loaded.files.get("src/a.tsx").unwrap();
        let a_cands: Vec<&str> = loaded.indices[a.start as usize..(a.start + a.len) as usize]
            .iter()
            .map(|&i| loaded.strings[i as usize].as_str())
            .collect();
        assert_eq!((a.meta, a_cands), (meta_a, vec!["flex", "p-4"]));
        assert_eq!(
            loaded.files.get("../../packages/ui/b.tsx").unwrap().meta,
            meta_b
        );

        let mut corrupted = fs::read(&file).unwrap();
        *corrupted.last_mut().unwrap() ^= 0xff;
        assert!(LoadedCache::deserialize(&corrupted).is_none());
        assert!(LoadedCache::deserialize(&corrupted[..HEADER_LEN]).is_none());

        let mut wrong_hash = fs::read(&file).unwrap();
        wrong_hash[8] ^= 0x01;
        assert!(LoadedCache::deserialize(&wrong_hash).is_none());

        let now = UNIX_EPOCH + Duration::from_secs(1_700_000_100);
        assert!(meta(1_700_000_090, 0, 10).is_safe_to_cache(now));
        assert!(!meta(1_700_000_099, 0, 10).is_safe_to_cache(now));
        assert!(!meta(1_700_000_200, 0, 10).is_safe_to_cache(now));
    }
}
