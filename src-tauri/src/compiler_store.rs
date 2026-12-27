//! Shared Node/native compiler storage protocol. An occupied lock is always a
//! nonempty directory, published by rename with an immutable, unique owner file.
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub const COMPILER_SESSION_SCHEMA: &str = "prompt-vault-compiler-session/1";
pub const MAX_COMPILER_SESSION_FILE_BYTES: usize = 600 * 1024;

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CompilerEntry {
    id: String,
    text: String,
    #[serde(default = "enabled_default")]
    enabled: bool,
}
fn enabled_default() -> bool {
    true
}
fn mode_default() -> String {
    "blocks".into()
}
fn separator_default() -> String {
    "\n\n".into()
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CompilerSession {
    schema: String,
    id: String,
    entries: Vec<CompilerEntry>,
    capture_history: Vec<String>,
    #[serde(default = "mode_default")]
    mode: String,
    #[serde(default = "separator_default")]
    separator: String,
    #[serde(default)]
    deduplicate_exact: bool,
    revision: u64,
}

fn parse_session(content: &str) -> Result<CompilerSession, String> {
    if content.len() > MAX_COMPILER_SESSION_FILE_BYTES {
        return Err("Compiler session exceeds the native storage size limit.".into());
    }
    let session: CompilerSession = serde_json::from_str(content)
        .map_err(|_| "Compiler session failed validation.".to_string())?;
    let bounded_id = |value: &str| !value.is_empty() && value.encode_utf16().count() <= 128;
    if session.schema != COMPILER_SESSION_SCHEMA
        || !bounded_id(&session.id)
        || session.entries.len() > 200
        || session.capture_history.len() > 200
        || !matches!(session.mode.as_str(), "blocks" | "lines")
        || session.separator.encode_utf16().count() > 4000
        || session.revision > 9_007_199_254_740_991
        || session.capture_history.iter().any(|id| !bounded_id(id))
    {
        return Err("Compiler session failed validation.".into());
    }
    let mut ids = std::collections::HashSet::new();
    for entry in &session.entries {
        if !bounded_id(&entry.id)
            || entry.text.is_empty()
            || entry.text.encode_utf16().count() > 100 * 1024
            || !ids.insert(&entry.id)
        {
            return Err("Compiler session failed validation.".into());
        }
    }
    Ok(session)
}

pub fn validate_content(content: &str) -> Result<(), String> {
    parse_session(content).map(|_| ())
}

pub fn validate_transition(current: Option<&str>, incoming: &str) -> Result<(), String> {
    let incoming = parse_session(incoming)?;
    let Some(current) = current else {
        return if incoming.revision == 0 {
            Ok(())
        } else {
            Err("Compiler session no longer exists. Reload before mutating it.".into())
        };
    };
    let current = parse_session(current)?;
    if current == incoming {
        return Ok(());
    }
    if incoming.id != current.id || incoming.revision != current.revision + 1 {
        return Err(
            "Compiler session changed since it was read. Reload before applying another mutation."
                .into(),
        );
    }
    Ok(())
}

const FILE_NAME: &str = "clipboard-compiler-session.json";
const LOCK_NAME: &str = "clipboard-compiler-session.lock";
const LOCK_SCHEMA: &str = "prompt-vault-compiler-lock/1";
const BUSY: &str = "Compiler session is being changed by another caller. Reload and retry.";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Owner {
    schema: String,
    token: String,
    pid: u32,
    created_at_unix_ms: u64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

// Failure or permission denial is unknown, never evidence that a process died.
#[cfg(windows)]
fn owner_is_dead(pid: u32) -> bool {
    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut std::ffi::c_void;
        fn GetExitCodeProcess(handle: *mut std::ffi::c_void, code: *mut u32) -> i32;
        fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
        fn GetLastError() -> u32;
    }
    unsafe {
        let handle = OpenProcess(0x1000, 0, pid);
        if handle.is_null() {
            return GetLastError() == 87;
        }
        let mut code = 259;
        let queried = GetExitCodeProcess(handle, &mut code) != 0;
        CloseHandle(handle);
        queried && code != 259
    }
}

#[cfg(unix)]
fn owner_is_dead(pid: u32) -> bool {
    if pid > i32::MAX as u32 {
        return false;
    }
    extern "C" {
        fn kill(pid: i32, signal: i32) -> i32;
    }
    unsafe { kill(pid as i32, 0) != 0 && std::io::Error::last_os_error().raw_os_error() == Some(3) }
}

#[cfg(not(any(unix, windows)))]
fn owner_is_dead(_pid: u32) -> bool {
    false
}

fn recover_dead_owner(lock: &Path) -> bool {
    let Ok(metadata) = fs::symlink_metadata(lock) else {
        return false;
    };
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return false;
    }
    let Ok(entries) = fs::read_dir(lock) else {
        return false;
    };
    let entries: Result<Vec<_>, _> = entries.collect();
    let Ok(entries) = entries else {
        return false;
    };
    if entries.len() != 1 {
        return false;
    }
    let owner_path = entries[0].path();
    let Ok(metadata) = fs::symlink_metadata(&owner_path) else {
        return false;
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > 4096 {
        return false;
    }
    let Ok(content) = fs::read_to_string(&owner_path) else {
        return false;
    };
    let Ok(owner) = serde_json::from_str::<Owner>(&content) else {
        return false;
    };
    if owner.schema != LOCK_SCHEMA
        || Uuid::parse_str(&owner.token)
            .map(|token| token.to_string())
            .ok()
            .as_deref()
            != Some(&owner.token)
        || owner.pid == 0
        || owner.pid > i32::MAX as u32
        || owner_path.file_name().and_then(|name| name.to_str())
            != Some(&format!("{}.json", owner.token))
        || now_ms().saturating_sub(owner.created_at_unix_ms) <= 30_000
        || !owner_is_dead(owner.pid)
    {
        return false;
    }
    // Each reaper can remove only the owner it inspected. A newly published
    // owner has a different file, and its nonempty directory cannot be removed.
    if fs::read_to_string(&owner_path).ok().as_deref() != Some(&content) {
        return false;
    }
    let _ = fs::remove_file(&owner_path);
    let _ = fs::remove_dir(lock);
    true
}

pub struct MutationLock {
    path: PathBuf,
    owner_path: PathBuf,
    content: String,
}

impl MutationLock {
    pub fn acquire(directory: &Path) -> Result<Self, String> {
        fs::create_dir_all(directory)
            .map_err(|_| "Compiler session storage could not be prepared.")?;
        let token = Uuid::new_v4().to_string();
        let owner = Owner {
            schema: LOCK_SCHEMA.into(),
            token: token.clone(),
            pid: std::process::id(),
            created_at_unix_ms: now_ms(),
        };
        let content = serde_json::to_string(&owner)
            .map_err(|_| "Compiler session lock could not be serialized.")?;
        let stage = directory.join(format!(".{LOCK_NAME}.{token}.tmp"));
        let path = directory.join(LOCK_NAME);
        fs::create_dir(&stage)
            .map_err(|_| "Compiler session mutation lock could not be created.")?;
        let stage_owner = stage.join(format!("{token}.json"));
        let result = (|| {
            fs::write(&stage_owner, &content)
                .map_err(|_| "Compiler session mutation lock could not be created.")?;
            match fs::symlink_metadata(&path) {
                Ok(metadata) if !metadata.is_dir() || metadata.file_type().is_symlink() => {
                    return Err(BUSY.to_string())
                }
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                    return Err(BUSY.to_string())
                }
                _ => {}
            }
            if fs::rename(&stage, &path).is_err()
                && (!recover_dead_owner(&path) || fs::rename(&stage, &path).is_err())
            {
                return Err(BUSY.to_string());
            }
            Ok(Self {
                owner_path: path.join(format!("{token}.json")),
                path,
                content,
            })
        })();
        // Only this unpublished staging directory belongs to this acquisition.
        let _ = fs::remove_file(stage_owner);
        let _ = fs::remove_dir(stage);
        result
    }

    pub fn release(&self) {
        if fs::read_to_string(&self.owner_path).ok().as_deref() == Some(&self.content) {
            let _ = fs::remove_file(&self.owner_path);
            let _ = fs::remove_dir(&self.path);
        }
    }
}
impl Drop for MutationLock {
    fn drop(&mut self) {
        self.release();
    }
}

pub fn load(directory: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(directory.join(FILE_NAME)) {
        Ok(content) => Ok(Some(content)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("Compiler session could not be read.".into()),
    }
}

fn replace_with(
    path: &Path,
    content: &str,
    replace: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
) -> Result<(), String> {
    let temporary = path.with_file_name(format!(".{FILE_NAME}.{}.tmp", Uuid::new_v4()));
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        file.write_all(content.as_bytes())?;
        file.sync_all()?;
        drop(file);
        // Never remove the last good destination. A failed replacement retains it.
        replace(&temporary, path)
    })();
    let _ = fs::remove_file(temporary);
    result.map_err(|_| "Compiler session could not be saved.".into())
}

pub fn save(
    directory: &Path,
    content: &str,
    validate: impl FnOnce(Option<&str>, &str) -> Result<(), String>,
) -> Result<(), String> {
    let _lock = MutationLock::acquire(directory)?;
    let current = load(directory)?;
    validate(current.as_deref(), content)?;
    replace_with(&directory.join(FILE_NAME), content, |from, to| {
        fs::rename(from, to)
    })
}

pub fn clear(directory: &Path) -> Result<(), String> {
    let _lock = MutationLock::acquire(directory)?;
    match fs::remove_file(directory.join(FILE_NAME)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("Compiler session could not be cleared.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn malformed_next_revision_cannot_replace_last_good_session() {
        let directory = tempfile::tempdir().unwrap();
        let base = serde_json::json!({"schema": COMPILER_SESSION_SCHEMA, "id": "validation", "revision": 0,
            "entries": [], "captureHistory": [], "mode": "blocks", "separator": "\n\n", "deduplicateExact": false});
        save(directory.path(), &base.to_string(), validate_transition).unwrap();
        let before = load(directory.path()).unwrap().unwrap();
        for invalid in [
            serde_json::json!({"schema": COMPILER_SESSION_SCHEMA, "id": "validation", "revision": 1}),
            serde_json::json!({"schema": COMPILER_SESSION_SCHEMA, "id": "validation", "revision": 1,
                "entries": [{"id":"entry", "text":"", "enabled":true}], "captureHistory":[]}),
            serde_json::json!({"schema": COMPILER_SESSION_SCHEMA, "id": "validation", "revision": 1,
                "entries": [{"id":"same", "text":"one"}, {"id":"same", "text":"two"}], "captureHistory":[]}),
            serde_json::json!({"schema": COMPILER_SESSION_SCHEMA, "id": "validation", "revision": 1,
                "entries":[], "captureHistory":[], "mode":"invalid"}),
        ] {
            assert!(save(directory.path(), &invalid.to_string(), validate_transition).is_err());
            assert_eq!(load(directory.path()).unwrap().unwrap(), before);
        }
    }

    #[test]
    fn failed_replacement_preserves_last_good_bytes() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join(FILE_NAME);
        fs::write(&file, "last-good").unwrap();
        assert!(
            replace_with(&file, "new-content", |_, _| Err(std::io::Error::other(
                "injected replacement failure"
            )))
            .is_err()
        );
        assert_eq!(fs::read_to_string(file).unwrap(), "last-good");
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }
    #[test]
    fn aged_live_owner_is_not_stolen_and_old_release_cannot_delete_new_owner() {
        let directory = tempfile::tempdir().unwrap();
        let old = MutationLock::acquire(directory.path()).unwrap();
        let mut owner: Owner = serde_json::from_str(&old.content).unwrap();
        owner.created_at_unix_ms = 1;
        fs::write(&old.owner_path, serde_json::to_string(&owner).unwrap()).unwrap();
        assert!(MutationLock::acquire(directory.path()).is_err());
        fs::write(&old.owner_path, &old.content).unwrap();
        old.release();
        let new = MutationLock::acquire(directory.path()).unwrap();
        old.release();
        assert!(new.owner_path.exists());
        assert!(MutationLock::acquire(directory.path()).is_err());
    }
}
