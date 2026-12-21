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
const HEADER_LEN: usize = 4 + 4 + 8 + 8;
const MAX_CACHE_FILE_BYTES: usize = 256 * 1024 * 1024;
const MAX_RELATIVE_ANCESTOR_DEPTH: usize = 3;

/// Files modified within this window of scan start are not persisted to disk so
/// same-tick modifications on coarse filesystems (e.g. 1-2s mtime granularity)
/// or rapid back-to-back edits never serve stale candidates on a later scan.
const RACY_THRESHOLD: Duration = Duration::from_secs(2);

const FNV_OFFSET_BASIS: u64 = 0xcbf29ce484222325;
const FNV_PRIME: u64 = 0x100000001b3;

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

fn extractor_hash() -> u64 {
    u64::from_str_radix(env!("OXIDE_EXTRACTOR_HASH"), 16).unwrap_or(0)
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash = FNV_OFFSET_BASIS;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    hash
}

fn system_time_to_unix(time: SystemTime) -> Option<(i64, u32)> {
    let duration = time.duration_since(UNIX_EPOCH).ok()?;
    let secs = i64::try_from(duration.as_secs()).ok()?;
    Some((secs, duration.subsec_nanos()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FileMeta {
    pub mtime_secs: i64,
    pub mtime_nanos: u32,
    pub size: u64,
}

impl FileMeta {
    pub(crate) fn from_metadata(meta: &fs::Metadata) -> Option<Self> {
        let modified = meta.modified().ok()?;
        let (mtime_secs, mtime_nanos) = system_time_to_unix(modified)?;

        Some(Self {
            mtime_secs,
            mtime_nanos,
            size: meta.len(),
        })
    }

    /// Returns true if the file's mtime is safely in the past relative to `scan_start`
    /// (excluding both files modified within the racy window and files with future mtimes).
    pub(crate) fn is_safe_to_cache(&self, scan_start: SystemTime) -> bool {
        let Some(cutoff) = scan_start.checked_sub(RACY_THRESHOLD) else {
            return false;
        };
        let Some((cutoff_secs, cutoff_nanos)) = system_time_to_unix(cutoff) else {
            return false;
        };
        (self.mtime_secs, self.mtime_nanos) < (cutoff_secs, cutoff_nanos)
    }
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct CachedFile {
    pub meta: FileMeta,
    pub start: u32,
    pub len: u32,
}

pub(crate) struct LoadedCache {
    /// Interned unique candidate strings (each stored once, sorted lexicographically).
    pub strings: Vec<String>,
    /// Flat list of indices into `strings`, shared across all cached files.
    pub indices: Vec<u32>,
    /// Map from anchor-relative (or external absolute) cache key to metadata and slice range.
    pub files: FxHashMap<String, CachedFile>,
}

/// Canonicalize the longest existing ancestor of `dir` and re-attach the remaining tail.
/// This ensures `path.starts_with(cache_dir)` matches walked canonical paths even before
/// `cache_dir` has been created on disk (e.g. `/var` -> `/private/var` on macOS).
pub(crate) fn normalize_cache_dir(dir: &Path) -> PathBuf {
    if let Ok(canonical) = dunce::canonicalize(dir) {
        return canonical;
    }

    let mut tail = Vec::new();
    let mut current = dir;
    while let Some(parent) = current.parent() {
        if let Some(name) = current.file_name() {
            tail.push(name.to_os_string());
        }
        if let Ok(mut canonical) = dunce::canonicalize(parent) {
            for component in tail.into_iter().rev() {
                canonical.push(component);
            }
            return canonical;
        }
        current = parent;
    }

    dir.to_path_buf()
}

/// Choose a stable anchor directory for expressing project paths relatively so the cache remains
/// valid across copied workspaces (e.g. CoW clones), renamed folders, and relocated CI checkouts.
pub(crate) fn cache_anchor(sources: &Sources, cache_dir: &Path) -> PathBuf {
    for source in sources.iter() {
        if let SourceEntry::Auto { base } = source {
            return base.clone();
        }
    }
    for source in sources.iter() {
        match source {
            SourceEntry::External { base } | SourceEntry::Pattern { base, .. } => {
                return base.clone();
            }
            SourceEntry::Auto { .. } | SourceEntry::Ignored { .. } => {}
        }
    }
    cache_dir.to_path_buf()
}

fn normalize_sep(s: &str) -> Cow<'_, str> {
    #[cfg(windows)]
    {
        if s.contains('\\') {
            return Cow::Owned(s.replace('\\', "/"));
        }
    }
    Cow::Borrowed(s)
}

/// Convert `path` into a relocatable cache key relative to `anchor` (for files inside `anchor` or
/// sibling packages up to `MAX_RELATIVE_ANCESTOR_DEPTH` parent directories above `anchor`), or keep
/// the absolute path for external locations (e.g. a shared package-manager store).
pub(crate) fn path_to_cache_key<'a>(path: &'a Path, anchor: &Path) -> Option<Cow<'a, str>> {
    if let Ok(rel) = path.strip_prefix(anchor) {
        let s = rel.to_str()?;
        return if s.is_empty() {
            Some(Cow::Borrowed("."))
        } else {
            Some(normalize_sep(s))
        };
    }

    let mut ancestor = anchor;
    for depth in 1..=MAX_RELATIVE_ANCESTOR_DEPTH {
        let Some(parent) = ancestor.parent() else {
            break;
        };
        // Avoid anchoring at filesystem roots or top-level system dirs like `/Users` or `/tmp`.
        if parent.components().count() <= 2 {
            break;
        }
        ancestor = parent;
        if let Ok(rel) = path.strip_prefix(ancestor) {
            let rel_str = normalize_sep(rel.to_str()?);
            let mut key = String::with_capacity(depth * 3 + rel_str.len());
            for _ in 0..depth {
                key.push_str("../");
            }
            key.push_str(&rel_str);
            return Some(Cow::Owned(key));
        }
    }

    Some(normalize_sep(path.to_str()?))
}

pub(crate) fn cache_file_path(cache_dir: &Path, sources: &Sources, anchor: &Path) -> PathBuf {
    let mut hash = FNV_OFFSET_BASIS;
    let mut write = |bytes: &[u8]| {
        for &b in bytes {
            hash ^= b as u64;
            hash = hash.wrapping_mul(FNV_PRIME);
        }
    };

    for source in sources.iter() {
        let write_base = |base: &Path, write: &mut dyn FnMut(&[u8])| {
            if let Some(key) = path_to_cache_key(base, anchor) {
                write(key.as_bytes());
            } else {
                write(base.as_os_str().as_encoded_bytes());
            }
        };
        match source {
            SourceEntry::Auto { base } => {
                write(&[1]);
                write_base(base, &mut write);
            }
            SourceEntry::Pattern { base, pattern } => {
                write(&[2]);
                write_base(base, &mut write);
                write(&[0]);
                write(pattern.as_bytes());
            }
            SourceEntry::Ignored { base, pattern } => {
                write(&[3]);
                write_base(base, &mut write);
                write(&[0]);
                write(pattern.as_bytes());
            }
            SourceEntry::External { base } => {
                write(&[4]);
                write_base(base, &mut write);
            }
        }
        write(&[0xff]);
    }

    cache_dir.join(format!("scanner-{hash:016x}.bin"))
}

struct Reader<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, pos: 0 }
    }

    fn remaining(&self) -> usize {
        self.bytes.len().saturating_sub(self.pos)
    }

    fn read_bytes(&mut self, len: usize) -> Option<&'a [u8]> {
        let end = self.pos.checked_add(len)?;
        if end > self.bytes.len() {
            return None;
        }
        let slice = &self.bytes[self.pos..end];
        self.pos = end;
        Some(slice)
    }

    fn read_u32(&mut self) -> Option<u32> {
        let bytes: [u8; 4] = self.read_bytes(4)?.try_into().ok()?;
        Some(u32::from_le_bytes(bytes))
    }

    fn read_i64(&mut self) -> Option<i64> {
        let bytes: [u8; 8] = self.read_bytes(8)?.try_into().ok()?;
        Some(i64::from_le_bytes(bytes))
    }

    fn read_u64(&mut self) -> Option<u64> {
        let bytes: [u8; 8] = self.read_bytes(8)?.try_into().ok()?;
        Some(u64::from_le_bytes(bytes))
    }

    fn read_str(&mut self) -> Option<&'a str> {
        let len = self.read_u32()? as usize;
        let bytes = self.read_bytes(len)?;
        std::str::from_utf8(bytes).ok()
    }
}

impl LoadedCache {
    #[tracing::instrument(skip_all)]
    pub(crate) fn load(path: &Path) -> Option<Self> {
        let meta = fs::metadata(path).ok()?;
        if meta.len() > MAX_CACHE_FILE_BYTES as u64 || meta.len() < HEADER_LEN as u64 {
            return None;
        }

        let bytes = fs::read(path).ok()?;
        Self::deserialize(&bytes)
    }

    fn deserialize(bytes: &[u8]) -> Option<Self> {
        if bytes.len() < HEADER_LEN {
            return None;
        }

        let mut reader = Reader::new(bytes);
        if reader.read_bytes(4)? != MAGIC {
            return None;
        }
        if reader.read_u32()? != FORMAT_VERSION {
            return None;
        }
        if reader.read_u64()? != extractor_hash() {
            return None;
        }
        let expected_checksum = reader.read_u64()?;
        let actual_checksum = fnv1a_64(&bytes[HEADER_LEN..]);
        if actual_checksum != expected_checksum {
            return None;
        }

        let string_count = reader.read_u32()? as usize;
        if string_count.saturating_mul(4) > reader.remaining() {
            return None;
        }
        let mut strings = Vec::with_capacity(string_count);
        for _ in 0..string_count {
            strings.push(reader.read_str()?.to_owned());
        }

        let file_count = reader.read_u32()? as usize;
        let total_indices = reader.read_u32()? as usize;
        // Each file entry is at least 28 bytes (path_len + mtime_secs + mtime_nanos + size + cand_count)
        if file_count.saturating_mul(28) > reader.remaining()
            || total_indices.saturating_mul(4) > reader.remaining()
        {
            return None;
        }

        let mut indices = Vec::with_capacity(total_indices);
        let mut files = FxHashMap::with_capacity_and_hasher(file_count, Default::default());

        for _ in 0..file_count {
            let key = reader.read_str()?.to_owned();
            let mtime_secs = reader.read_i64()?;
            let mtime_nanos = reader.read_u32()?;
            let size = reader.read_u64()?;
            let cand_count = reader.read_u32()? as usize;

            let start = u32::try_from(indices.len()).ok()?;
            if indices.len().checked_add(cand_count)? > total_indices {
                return None;
            }
            for _ in 0..cand_count {
                let idx = reader.read_u32()?;
                if (idx as usize) >= string_count {
                    return None;
                }
                indices.push(idx);
            }

            files.insert(
                key,
                CachedFile {
                    meta: FileMeta {
                        mtime_secs,
                        mtime_nanos,
                        size,
                    },
                    start,
                    len: cand_count as u32,
                },
            );
        }

        if reader.remaining() != 0 || indices.len() != total_indices {
            return None;
        }

        Some(Self {
            strings,
            indices,
            files,
        })
    }
}

pub(crate) struct CacheHitEntry<'a> {
    pub path: &'a Path,
    pub meta: FileMeta,
    pub start: u32,
    pub len: u32,
}

pub(crate) struct FreshFileEntry<'a> {
    pub path: &'a Path,
    pub meta: FileMeta,
    pub candidates: &'a [String],
}

#[tracing::instrument(skip_all)]
pub(crate) fn save(
    cache_dir: &Path,
    cache_file: &Path,
    anchor: &Path,
    old_cache: Option<&LoadedCache>,
    kept_hits: &[CacheHitEntry<'_>],
    fresh_files: &[FreshFileEntry<'_>],
) {
    let total_files = kept_hits.len() + fresh_files.len();
    if total_files == 0 {
        if old_cache.is_some() {
            let _ = fs::remove_file(cache_file);
        }
        return;
    }

    let Some(bytes) = serialize(anchor, old_cache, kept_hits, fresh_files) else {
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

fn serialize(
    anchor: &Path,
    old_cache: Option<&LoadedCache>,
    kept_hits: &[CacheHitEntry<'_>],
    fresh_files: &[FreshFileEntry<'_>],
) -> Option<Vec<u8>> {
    let mut new_strings: Vec<&str> = Vec::new();
    let mut string_to_id: FxHashMap<&str, u32> = FxHashMap::default();
    let mut old_to_new: Vec<Option<u32>> = old_cache
        .map(|c| vec![None; c.strings.len()])
        .unwrap_or_default();

    let mut file_records: Vec<(Cow<'_, str>, FileMeta, u32, u32)> =
        Vec::with_capacity(kept_hits.len() + fresh_files.len());
    let mut flat_indices: Vec<u32> = Vec::new();

    if let Some(old) = old_cache {
        for hit in kept_hits {
            let Some(key) = path_to_cache_key(hit.path, anchor) else {
                continue;
            };
            let start = u32::try_from(flat_indices.len()).ok()?;
            let slice = &old.indices[hit.start as usize..(hit.start + hit.len) as usize];
            for &old_idx in slice {
                let new_id = if let Some(id) = old_to_new[old_idx as usize] {
                    id
                } else {
                    let s = old.strings[old_idx as usize].as_str();
                    let id = u32::try_from(new_strings.len()).ok()?;
                    new_strings.push(s);
                    string_to_id.insert(s, id);
                    old_to_new[old_idx as usize] = Some(id);
                    id
                };
                flat_indices.push(new_id);
            }
            let len = u32::try_from(flat_indices.len() - start as usize).ok()?;
            file_records.push((key, hit.meta, start, len));
        }
    }

    for fresh in fresh_files {
        let Some(key) = path_to_cache_key(fresh.path, anchor) else {
            continue;
        };
        let start = u32::try_from(flat_indices.len()).ok()?;
        for candidate in fresh.candidates {
            let s = candidate.as_str();
            let id = match string_to_id.get(s) {
                Some(&id) => id,
                None => {
                    let id = u32::try_from(new_strings.len()).ok()?;
                    new_strings.push(s);
                    string_to_id.insert(s, id);
                    id
                }
            };
            flat_indices.push(id);
        }
        let len = u32::try_from(flat_indices.len() - start as usize).ok()?;
        file_records.push((key, fresh.meta, start, len));
    }

    // Sort the string table once on write so warm cache hits produce sorted candidates
    // without re-sorting on startup.
    let mut order: Vec<usize> = (0..new_strings.len()).collect();
    order.sort_unstable_by(|&a, &b| new_strings[a].cmp(new_strings[b]));
    let mut remap: Vec<u32> = vec![0; new_strings.len()];
    let mut sorted_strings: Vec<&str> = Vec::with_capacity(new_strings.len());
    for (new_idx, old_idx) in order.into_iter().enumerate() {
        remap[old_idx] = new_idx as u32;
        sorted_strings.push(new_strings[old_idx]);
    }
    for idx in &mut flat_indices {
        *idx = remap[*idx as usize];
    }

    let mut buf = Vec::with_capacity(
        HEADER_LEN
            + 12
            + sorted_strings.len() * 16
            + file_records.len() * 64
            + flat_indices.len() * 4,
    );

    // Reserve header (filled in once payload checksum is computed)
    buf.extend_from_slice(&[0u8; HEADER_LEN]);

    // String table
    buf.extend_from_slice(&u32::try_from(sorted_strings.len()).ok()?.to_le_bytes());
    for s in &sorted_strings {
        buf.extend_from_slice(&u32::try_from(s.len()).ok()?.to_le_bytes());
        buf.extend_from_slice(s.as_bytes());
    }

    // File table
    buf.extend_from_slice(&u32::try_from(file_records.len()).ok()?.to_le_bytes());
    buf.extend_from_slice(&u32::try_from(flat_indices.len()).ok()?.to_le_bytes());
    for (key, meta, start, len) in file_records {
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

    let pid = std::process::id();
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_path = cache_dir.join(format!(
        "{}.{pid}.{seq}.tmp",
        cache_file
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("scanner")
    ));

    if let Err(err) = fs::write(&tmp_path, bytes) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, cache_file) {
        // On Windows, `fs::rename` can fail if the target file already exists.
        #[cfg(windows)]
        {
            let _ = fs::remove_file(cache_file);
            if fs::rename(&tmp_path, cache_file).is_ok() {
                return Ok(());
            }
        }
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn round_trip_serialization_and_corruption_rejection() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("scanner-test.bin");
        let anchor = Path::new("/workspace/repo/apps/web");

        let meta_a = FileMeta {
            mtime_secs: 1_700_000_000,
            mtime_nanos: 123_456_789,
            size: 42,
        };
        let meta_b = FileMeta {
            mtime_secs: 1_700_000_001,
            mtime_nanos: 0,
            size: 99,
        };

        let cands_a = vec!["flex".to_string(), "p-4".to_string()];
        let cands_b = vec!["p-4".to_string(), "text-sm".to_string()];
        let fresh = vec![
            FreshFileEntry {
                path: Path::new("/workspace/repo/apps/web/src/a.tsx"),
                meta: meta_a,
                candidates: &cands_a,
            },
            FreshFileEntry {
                path: Path::new("/workspace/repo/packages/ui/b.tsx"),
                meta: meta_b,
                candidates: &cands_b,
            },
        ];

        save(dir.path(), &file, anchor, None, &[], &fresh);

        let loaded = LoadedCache::load(&file).expect("cache should load");
        assert_eq!(loaded.strings, vec!["flex", "p-4", "text-sm"]);
        assert_eq!(loaded.files.len(), 2);

        let a = loaded.files.get("src/a.tsx").unwrap();
        assert_eq!(a.meta, meta_a);
        let a_strings: Vec<&str> = loaded.indices[a.start as usize..(a.start + a.len) as usize]
            .iter()
            .map(|&i| loaded.strings[i as usize].as_str())
            .collect();
        assert_eq!(a_strings, vec!["flex", "p-4"]);

        let b = loaded.files.get("../../packages/ui/b.tsx").unwrap();
        assert_eq!(b.meta, meta_b);

        // Corrupted checksum should return None
        let mut corrupted = fs::read(&file).unwrap();
        let last = corrupted.len() - 1;
        corrupted[last] ^= 0xff;
        assert!(LoadedCache::deserialize(&corrupted).is_none());

        // Truncated buffer should return None
        assert!(LoadedCache::deserialize(&corrupted[..HEADER_LEN]).is_none());

        // Wrong extractor hash should return None
        let mut wrong_hash = fs::read(&file).unwrap();
        wrong_hash[8] ^= 0x01;
        assert!(LoadedCache::deserialize(&wrong_hash).is_none());
    }

    #[test]
    fn racy_guard_rejects_recent_and_future_mtimes() {
        let now = UNIX_EPOCH + Duration::from_secs(1_700_000_100);
        let old = FileMeta {
            mtime_secs: 1_700_000_090,
            mtime_nanos: 0,
            size: 10,
        };
        let recent = FileMeta {
            mtime_secs: 1_700_000_099,
            mtime_nanos: 0,
            size: 10,
        };
        let future = FileMeta {
            mtime_secs: 1_700_000_200,
            mtime_nanos: 0,
            size: 10,
        };

        assert!(old.is_safe_to_cache(now));
        assert!(!recent.is_safe_to_cache(now));
        assert!(!future.is_safe_to_cache(now));
    }
}
