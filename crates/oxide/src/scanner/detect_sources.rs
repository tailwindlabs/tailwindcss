use crate::scanner::auto_source_detection::IGNORED_CONTENT_DIRS;
use crate::GlobEntry;
use fxhash::{FxHashMap, FxHashSet};
use std::path::{Path, PathBuf};
use std::sync;

static KNOWN_EXTENSIONS: sync::LazyLock<Vec<&'static str>> = sync::LazyLock::new(|| {
    include_str!("fixtures/template-extensions.txt")
        .trim()
        .lines()
        // Drop commented lines
        .filter(|x| !x.starts_with('#'))
        // Drop empty lines
        .filter(|x| !x.is_empty())
        .collect()
});

#[tracing::instrument(skip_all)]
pub fn resolve_globs(
    base: PathBuf,
    dirs: &FxHashSet<PathBuf>,
    symlink_dirs: &FxHashSet<PathBuf>,
    skipped_dirs: &[PathBuf],
    extensions: &FxHashSet<String>,
) -> Vec<GlobEntry> {
    // A list of known extensions + a list of extensions we found in the project.
    let mut found_extensions: FxHashSet<String> =
        FxHashSet::from_iter(KNOWN_EXTENSIONS.iter().map(|x| x.to_string()));
    found_extensions.extend(extensions.iter().cloned());

    // A list of directory names where we can't use globs, but we should track each file
    // individually instead. This is because these directories are often used for both source and
    // destination files.
    let forced_static_directories: FxHashSet<PathBuf> =
        FxHashSet::from_iter(vec![base.join("public")]);

    // All directories where we can only use shallow globs to watch all direct files but not
    // folders because a descendant directory is ignored.
    // E.g.: `./src/*/*.{html,js}`
    let mut shallow_globable_directories: FxHashSet<PathBuf> = Default::default();

    for skipped in skipped_dirs {
        // If another source explicitly included this directory, it is not ignored.
        if dirs.contains(skipped) || !skipped.starts_with(&base) {
            continue;
        }

        let Some(parent) = skipped.parent() else {
            continue;
        };
        if parent == base {
            continue;
        }

        // Only consider directories reachable from `base` without following symlinks or crossing
        // another skipped directory. A nested source root can skip directories inside a parent that
        // `base` itself ignores, and those must not turn that parent into a shallow glob.
        let mut reachable = true;
        let mut cur = parent;
        while cur != base {
            if symlink_dirs.contains(cur) || !dirs.contains(cur) {
                reachable = false;
                break;
            }
            let Some(p) = cur.parent() else {
                break;
            };
            cur = p;
        }
        if !reachable {
            continue;
        }

        let mut cur = parent;
        while cur != base {
            if !shallow_globable_directories.insert(cur.to_path_buf()) {
                break;
            }
            let Some(p) = cur.parent() else {
                break;
            };
            cur = p;
        }
    }

    // Build parent -> child directory adjacency purely in memory from the already-walked `dirs`.
    let mut children_map: FxHashMap<&Path, Vec<&Path>> = FxHashMap::default();
    for dir in dirs {
        if dir == &base || !dir.starts_with(&base) {
            continue;
        }
        if let Some(parent) = dir.parent() {
            children_map.entry(parent).or_default().push(dir.as_path());
        }
    }

    // All directories where we can safely use deeply nested globs to watch all files.
    // E.g.: `./src/**/*.{html,js}`
    let mut deep_globable_directories: FxHashSet<PathBuf> = Default::default();
    let mut stack: Vec<&Path> = children_map.remove(base.as_path()).unwrap_or_default();

    while let Some(path) = stack.pop() {
        if IGNORED_CONTENT_DIRS
            .iter()
            .any(|dir| path.file_name().is_some_and(|name| name == *dir))
        {
            continue;
        }

        // Already marked as a shallow globable directory.
        if shallow_globable_directories.contains(path) {
            if !symlink_dirs.contains(path) {
                if let Some(children) = children_map.remove(path) {
                    stack.extend(children);
                }
            }
            continue;
        }

        if forced_static_directories.contains(path) {
            continue;
        }

        // Track deep globable directories.
        deep_globable_directories.insert(path.to_path_buf());
    }

    let mut extension_list = found_extensions.into_iter().collect::<Vec<_>>();

    extension_list.sort();

    let extension_list = extension_list.join(",");

    // Build the globs for all globable directories.
    let shallow_globs = shallow_globable_directories.iter().map(|path| GlobEntry {
        base: path.display().to_string(),
        pattern: format!("*/*.{{{}}}", extension_list),
    });

    let deep_globs = deep_globable_directories.iter().map(|path| GlobEntry {
        base: path.display().to_string(),
        pattern: format!("**/*.{{{}}}", extension_list),
    });

    shallow_globs
        .chain(deep_globs)
        // Insert a glob for the base path, so we can see new files/folders in the directory
        // itself
        .chain(vec![GlobEntry {
            base: base.to_string_lossy().into(),
            pattern: "*".into(),
        }])
        .collect::<Vec<_>>()
}
