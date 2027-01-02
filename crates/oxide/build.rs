use std::fs;
use std::path::{Path, PathBuf};

fn hash_bytes(mut hash: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn collect_rs_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for path in entries.filter_map(Result::ok).map(|e| e.path()) {
        if path.is_dir() {
            println!("cargo::rerun-if-changed={}", path.display());
            collect_rs_files(&path, out);
        } else if path.extension().and_then(|e| e.to_str()) == Some("rs") {
            println!("cargo::rerun-if-changed={}", path.display());
            out.push(path);
        }
    }
}

fn main() {
    let mut files = vec![
        PathBuf::from("src/cursor.rs"),
        PathBuf::from("src/fast_skip.rs"),
        PathBuf::from("src/scanner/mod.rs"),
    ];
    println!("cargo::rerun-if-changed=build.rs");
    println!("cargo::rerun-if-changed=src/extractor");
    for f in &files {
        println!("cargo::rerun-if-changed={}", f.display());
    }
    collect_rs_files(Path::new("src/extractor"), &mut files);
    files.sort_by_key(|p| p.to_string_lossy().replace('\\', "/"));

    let mut hash = 0xcbf29ce484222325u64;
    for path in files {
        let rel = path.to_string_lossy().replace('\\', "/");
        hash = hash_bytes(hash, rel.as_bytes());
        hash = hash_bytes(hash, &[0]);
        if let Ok(content) = fs::read(&path) {
            for &b in &content {
                if b != b'\r' {
                    hash = hash_bytes(hash, &[b]);
                }
            }
        }
        hash = hash_bytes(hash, &[0xff]);
    }

    println!("cargo::rustc-env=OXIDE_EXTRACTOR_HASH={hash:016x}");
}
