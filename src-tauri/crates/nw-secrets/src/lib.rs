use base64::{engine::general_purpose, Engine as _};
use thiserror::Error;

#[cfg(windows)]
use std::ffi::c_void;

#[cfg(not(windows))]
use rand::RngCore;

cfg_if::cfg_if! {
    if #[cfg(windows)] {
        use windows::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB};
        extern "system" {
            fn LocalFree(hmem: *mut c_void) -> *mut c_void;
        }
    }
}

#[derive(Debug, Error)]
pub enum SecretError {
    #[error("Secure secrets backend not supported on this platform")]
    Unsupported,
    #[error("Secure secrets backend operation failed: {0}")]
    Platform(String),
    #[error("Invalid base64 payload")]
    InvalidBase64,
    #[error("Invalid UTF-8 payload")]
    InvalidUtf8,
}

pub type Result<T> = std::result::Result<T, SecretError>;

#[cfg(not(windows))]
fn master_key(allow_creation: bool) -> Result<[u8; 32]> {
    // Preserve the original keychain identity across owner and dependency changes.
    let entry = keyring::Entry::new("nobodyworld", "nw-secrets-master-key")
        .map_err(|_| SecretError::Platform("keyring unavailable".into()))?;
    resolve_key(entry.get_password(), allow_creation, |value| {
        entry.set_password(value)
    })
}

#[cfg(not(windows))]
fn resolve_key(
    existing: keyring::Result<String>,
    allow_creation: bool,
    store: impl FnOnce(&str) -> keyring::Result<()>,
) -> Result<[u8; 32]> {
    match existing {
        Ok(encoded) => general_purpose::STANDARD
            .decode(encoded)
            .map_err(|_| SecretError::InvalidBase64)?
            .try_into()
            .map_err(|_| SecretError::Platform("stored master key has invalid length".into())),
        Err(keyring::Error::NoEntry) if allow_creation => {
            let mut key = [0u8; 32];
            rand::rngs::OsRng
                .try_fill_bytes(&mut key)
                .map_err(|_| SecretError::Platform("key generation failed".into()))?;
            store(&general_purpose::STANDARD.encode(key))
                .map_err(|_| SecretError::Platform("keyring write failed".into()))?;
            Ok(key)
        }
        // Never replace a key on a read error or create one while decrypting.
        Err(_) => Err(SecretError::Platform("keyring read failed".into())),
    }
}

pub fn encrypt_bytes(plaintext: &[u8]) -> Result<Vec<u8>> {
    cfg_if::cfg_if! {
        if #[cfg(windows)] {
            let blob = CRYPT_INTEGER_BLOB {
                cbData: plaintext.len() as u32,
                pbData: plaintext.as_ptr() as *mut u8,
            };
            let mut encrypted_blob = CRYPT_INTEGER_BLOB::default();
            unsafe {
                CryptProtectData(
                    &blob,
                    None,
                    None,
                    None,
                    None,
                    0,
                    &mut encrypted_blob,
                )
                .map_err(|error| SecretError::Platform(format!("{error:?}")))?;
            }
            let encrypted = unsafe {
                std::slice::from_raw_parts(
                    encrypted_blob.pbData,
                    encrypted_blob.cbData as usize,
                )
                .to_vec()
            };
            unsafe {
                let _ = LocalFree(encrypted_blob.pbData as *mut _);
            }
            Ok(encrypted)
        } else {
            use aes_gcm::aead::{Aead, Payload};
            use aes_gcm::{Aes256Gcm, KeyInit};

            let key = master_key(true)?;
            let cipher = Aes256Gcm::new_from_slice(&key)
                .map_err(|error| SecretError::Platform(format!("cipher init failed: {error}")))?;

            let mut nonce = [0u8; 12];
            rand::rngs::OsRng.fill_bytes(&mut nonce);

            let ciphertext = cipher
                .encrypt(
                    (&nonce).into(),
                    Payload {
                        msg: plaintext,
                        aad: b"nw-secrets:v1",
                    },
                )
                .map_err(|_| SecretError::Platform("encrypt failed".to_string()))?;

            let mut output = Vec::with_capacity(12 + ciphertext.len());
            output.extend_from_slice(&nonce);
            output.extend_from_slice(&ciphertext);
            Ok(output)
        }
    }
}

pub fn decrypt_bytes(ciphertext: &[u8]) -> Result<Vec<u8>> {
    cfg_if::cfg_if! {
        if #[cfg(windows)] {
            let blob = CRYPT_INTEGER_BLOB {
                cbData: ciphertext.len() as u32,
                pbData: ciphertext.as_ptr() as *mut u8,
            };
            let mut decrypted_blob = CRYPT_INTEGER_BLOB::default();
            unsafe {
                CryptUnprotectData(
                    &blob,
                    None,
                    None,
                    None,
                    None,
                    0,
                    &mut decrypted_blob,
                )
                .map_err(|error| SecretError::Platform(format!("{error:?}")))?;
            }
            let decrypted = unsafe {
                std::slice::from_raw_parts(
                    decrypted_blob.pbData,
                    decrypted_blob.cbData as usize,
                )
                .to_vec()
            };
            unsafe {
                let _ = LocalFree(decrypted_blob.pbData as *mut _);
            }
            Ok(decrypted)
        } else {
            use aes_gcm::aead::{Aead, Payload};
            use aes_gcm::{Aes256Gcm, KeyInit};

            if ciphertext.len() < 12 {
                return Err(SecretError::Platform("ciphertext too short".to_string()));
            }
            let (nonce, body) = ciphertext.split_at(12);
            let key = master_key(false)?;
            let cipher = Aes256Gcm::new_from_slice(&key)
                .map_err(|error| SecretError::Platform(format!("cipher init failed: {error}")))?;

            cipher
                .decrypt(
                    nonce.into(),
                    Payload {
                        msg: body,
                        aad: b"nw-secrets:v1",
                    },
                )
                .map_err(|_| SecretError::Platform("decrypt failed".to_string()))
        }
    }
}

pub fn encrypt_to_base64(plaintext: &str) -> Result<String> {
    let ciphertext = encrypt_bytes(plaintext.as_bytes())?;
    Ok(general_purpose::STANDARD.encode(ciphertext))
}

pub fn decrypt_from_base64(ciphertext_b64: &str) -> Result<String> {
    let ciphertext = general_purpose::STANDARD
        .decode(ciphertext_b64)
        .map_err(|_| SecretError::InvalidBase64)?;
    let plaintext = decrypt_bytes(&ciphertext)?;
    String::from_utf8(plaintext).map_err(|_| SecretError::InvalidUtf8)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn roundtrip_encrypt_decrypt_bytes() {
        let original = b"my secret api key";
        let encrypted = encrypt_bytes(original).expect("encrypt failed");
        assert_ne!(encrypted, original);
        let decrypted = decrypt_bytes(&encrypted).expect("decrypt failed");
        assert_eq!(decrypted, original);
    }

    #[cfg(windows)]
    #[test]
    fn roundtrip_encrypt_decrypt_base64() {
        let original = "hello secrets";
        let ciphertext = encrypt_to_base64(original).expect("encrypt failed");
        assert_ne!(ciphertext, original);
        let decrypted = decrypt_from_base64(&ciphertext).expect("decrypt failed");
        assert_eq!(decrypted, original);
    }

    #[cfg(not(windows))]
    #[test]
    fn unreadable_entries_and_missing_decryption_keys_never_write() {
        for (read, create) in [
            (Err(keyring::Error::NoEntry), false),
            (Err(keyring::Error::NoDefaultStore), true),
            (Ok("not base64".to_string()), true),
            (Ok(general_purpose::STANDARD.encode([1; 31])), true),
        ] {
            assert!(resolve_key(read, create, |_| panic!("unexpected write")).is_err());
        }
    }

    #[cfg(not(windows))]
    #[test]
    fn key_creation_requires_a_confirmed_save_and_reuses_the_same_bytes() {
        let mut saved = String::new();
        let key = resolve_key(Err(keyring::Error::NoEntry), true, |encoded| {
            saved = encoded.to_owned();
            Ok(())
        })
        .unwrap();
        let loaded = resolve_key(Ok(saved), false, |_| panic!("unexpected write")).unwrap();
        assert!(key == loaded);
        let failed = resolve_key(Err(keyring::Error::NoEntry), true, |_| {
            Err(keyring::Error::NoDefaultStore)
        });
        assert!(failed.is_err());
    }

    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "requires a disposable Secret Service session with a seeded fixture"]
    fn reads_previous_secret_service_attributes() {
        // This test only reads a dedicated synthetic fixture.
        let fixture = keyring::Entry::new("vault-ci-fixture", "synthetic-user").unwrap();
        let key = resolve_key(fixture.get_password(), false, |_| {
            panic!("unexpected write")
        })
        .expect("fixture must be readable using the original service and username");
        assert!(key == [42u8; 32]);
    }
}
