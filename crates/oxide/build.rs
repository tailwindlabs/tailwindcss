use std::fs;
use std::path::{Path, PathBuf};

const FNV_OFFSET_BASIS: u64 = 0xcbf29ce484222325;
const FNV_PRIME: u64 = 0x100000001b3;

fn hash_bytes(mut hash: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    hash
}

fn collect_rs_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.filter_map(Result::ok) {
        let path = entry.path();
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
    println!("cargo::rerun-if-changed=build.rs");
    println!("cargo::rerun-if-changed=src/extractor");
    println!("cargo::rerun-if-changed=src/cursor.rs");
    println!("cargo::rerun-if-changed=src/fast_skip.rs");
    println!("cargo::rerun-if-changed=src/scanner/mod.rs");

    let mut files = vec![
        PathBuf::from("src/cursor.rs"),
        PathBuf::from("src/fast_skip.rs"),
        PathBuf::from("src/scanner/mod.rs"),
    ];
    collect_rs_files(Path::new("src/extractor"), &mut files);

    files.sort_by(|a, b| {
        let a = a.to_string_lossy().replace('\\', "/");
        let b = b.to_string_lossy().replace('\\', "/");
        a.cmp(&b)
    });

    let mut hash = FNV_OFFSET_BASIS;
    for path in files {
        let rel = path.to_string_lossy().replace('\\', "/");
        hash = hash_bytes(hash, rel.as_bytes());
        hash = hash_bytes(hash, &[0]);

        if let Ok(content) = fs::read(&path) {
            for &b in &content {
                if b != b'\r' {
                    hash ^= b as u64;
                    hash = hash.wrapping_mul(FNV_PRIME);
                }
            }
        }
        hash = hash_bytes(hash, &[0xff]);
    }

    println!("cargo::rustc-env=OXIDE_EXTRACTOR_HASH={hash:016x}");
}
