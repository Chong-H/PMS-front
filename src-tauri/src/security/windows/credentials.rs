//! Windows-owned credential dialog and a fresh password check for the current token SID.
//! Secrets remain in zeroized native buffers, never IPC, files, telemetry, or application logs.
use super::identity::{AccountIdentity, Token};
use crate::security::{DeviceMethodCapability, SecurityError};
use ::windows::{
    core::{PCWSTR, PWSTR},
    Win32::{
        Foundation::{ERROR_CANCELLED, ERROR_INSUFFICIENT_BUFFER, HANDLE, HWND},
        Security::{
            Credentials::{
                CredPackAuthenticationBufferW, CredUIPromptForWindowsCredentialsW,
                CredUnPackAuthenticationBufferW, CREDUIWIN_ENUMERATE_CURRENT_USER,
                CREDUIWIN_IN_CRED_ONLY, CREDUIWIN_SECURE_PROMPT, CREDUI_INFOW, CRED_PACK_FLAGS,
                CRED_PACK_PROTECTED_CREDENTIALS,
            },
            LogonUserW, LookupAccountSidW, LOGON32_LOGON_INTERACTIVE, LOGON32_PROVIDER_DEFAULT,
            SID_NAME_USE,
        },
        System::Com::CoTaskMemFree,
    },
};
use zeroize::{Zeroize, Zeroizing};

struct AuthBuffer {
    ptr: *mut std::ffi::c_void,
    len: u32,
}
impl Drop for AuthBuffer {
    fn drop(&mut self) {
        if !self.ptr.is_null() {
            unsafe {
                std::slice::from_raw_parts_mut(self.ptr.cast::<u8>(), self.len as usize).zeroize();
                CoTaskMemFree(Some(self.ptr));
            }
        }
    }
}

fn current_name(identity: &AccountIdentity) -> Result<Zeroizing<Vec<u16>>, SecurityError> {
    let mut name_len = 0;
    let mut domain_len = 0;
    let mut kind = SID_NAME_USE::default();
    let _ = unsafe {
        LookupAccountSidW(
            PCWSTR::null(),
            identity.as_psid(),
            None,
            &mut name_len,
            None,
            &mut domain_len,
            &mut kind,
        )
    };
    if name_len == 0 || name_len > 32768 || domain_len > 32768 {
        return Err(SecurityError::new(
            "unavailable",
            "The Windows account name is unavailable",
        ));
    }
    let mut name = Zeroizing::new(vec![0u16; name_len as usize]);
    let mut domain = Zeroizing::new(vec![0u16; (domain_len as usize).max(1)]);
    unsafe {
        LookupAccountSidW(
            PCWSTR::null(),
            identity.as_psid(),
            Some(PWSTR(name.as_mut_ptr())),
            &mut name_len,
            Some(PWSTR(domain.as_mut_ptr())),
            &mut domain_len,
            &mut kind,
        )
    }
    .map_err(|_| SecurityError::new("unavailable", "The Windows account name is unavailable"))?;
    let name_end = name.iter().position(|c| *c == 0).unwrap_or(name.len());
    let domain_end = domain.iter().position(|c| *c == 0).unwrap_or(domain.len());
    name.truncate(name_end);
    domain.truncate(domain_end);
    let mut combined = Zeroizing::new(Vec::with_capacity(name.len() + domain.len() + 2));
    if !domain.is_empty() {
        combined.extend_from_slice(&domain);
        combined.push(b'\\' as u16);
    }
    combined.extend_from_slice(&name);
    combined.push(0);
    Ok(combined)
}

fn prefill(identity: &AccountIdentity) -> Result<Zeroizing<Vec<u8>>, SecurityError> {
    let name = current_name(identity)?;
    let mut len = 0;
    let result = unsafe {
        CredPackAuthenticationBufferW(
            CRED_PACK_FLAGS(0),
            PCWSTR(name.as_ptr()),
            PCWSTR([0u16].as_ptr()),
            None,
            &mut len,
        )
    };
    if result.is_ok()
        || result
            .as_ref()
            .is_err_and(|error| error.code() != ERROR_INSUFFICIENT_BUFFER.to_hresult())
        || len == 0
        || len > 65536
    {
        return Err(SecurityError::new(
            "unavailable",
            "Windows credential prefill is unavailable",
        ));
    }
    let mut buffer = Zeroizing::new(vec![0; len as usize]);
    unsafe {
        CredPackAuthenticationBufferW(
            CRED_PACK_FLAGS(0),
            PCWSTR(name.as_ptr()),
            PCWSTR([0u16].as_ptr()),
            Some(buffer.as_mut_ptr()),
            &mut len,
        )
    }
    .map_err(|_| SecurityError::new("unavailable", "Windows credential prefill is unavailable"))?;
    Ok(buffer)
}

pub(super) fn capability() -> DeviceMethodCapability {
    match AccountIdentity::current().and_then(|identity| prefill(&identity)) {
        Ok(_) => DeviceMethodCapability {
            state: "available".to_string(),
            can_authenticate: true,
            can_enroll: false,
            reason: String::new(),
        },
        Err(_) => {
            DeviceMethodCapability::unavailable("unavailable", "windows_credentials_unavailable")
        }
    }
}

fn unpack(
    buffer: &AuthBuffer,
) -> Result<
    (
        Zeroizing<Vec<u16>>,
        Zeroizing<Vec<u16>>,
        Zeroizing<Vec<u16>>,
    ),
    SecurityError,
> {
    let mut name_len = 0;
    let mut domain_len = 0;
    let mut password_len = 0;
    let result = unsafe {
        CredUnPackAuthenticationBufferW(
            CRED_PACK_PROTECTED_CREDENTIALS,
            buffer.ptr,
            buffer.len,
            None,
            &mut name_len,
            None,
            Some(&mut domain_len),
            None,
            &mut password_len,
        )
    };
    if result
        .as_ref()
        .is_err_and(|error| error.code() != ERROR_INSUFFICIENT_BUFFER.to_hresult())
        || name_len == 0
        || password_len == 0
        || [name_len, domain_len, password_len]
            .iter()
            .any(|len| *len > 32768)
    {
        return Err(SecurityError::new(
            "unsupported_credential",
            "Select the current Windows account password, not a PIN or another credential type",
        ));
    }
    let mut name = Zeroizing::new(vec![0u16; name_len as usize]);
    let mut domain = Zeroizing::new(vec![0u16; (domain_len as usize).max(1)]);
    let mut password = Zeroizing::new(vec![0u16; password_len as usize]);
    unsafe {
        CredUnPackAuthenticationBufferW(
            CRED_PACK_PROTECTED_CREDENTIALS,
            buffer.ptr,
            buffer.len,
            Some(PWSTR(name.as_mut_ptr())),
            &mut name_len,
            Some(PWSTR(domain.as_mut_ptr())),
            Some(&mut domain_len),
            Some(PWSTR(password.as_mut_ptr())),
            &mut password_len,
        )
    }
    .map_err(|_| {
        SecurityError::new(
            "unsupported_credential",
            "The Windows provider did not supply a supported password credential",
        )
    })?;
    Ok((name, domain, password))
}

pub(super) fn verify(hwnd: HWND, language: &str) -> Result<(), SecurityError> {
    let identity = AccountIdentity::current()?;
    let input = prefill(&identity)?;
    let caption: Vec<u16> = "PassEPEE".encode_utf16().chain(Some(0)).collect();
    let message: Vec<u16> = (if language == "en" {
        "Enter the password of the currently signed-in Windows account. It is checked locally and is not saved."
    } else { "请输入当前 Windows 登录账户的密码。密码仅用于本机系统验证，不会保存。" }).encode_utf16().chain(Some(0)).collect();
    let info = CREDUI_INFOW {
        cbSize: std::mem::size_of::<CREDUI_INFOW>() as u32,
        hwndParent: hwnd,
        pszMessageText: PCWSTR(message.as_ptr()),
        pszCaptionText: PCWSTR(caption.as_ptr()),
        ..Default::default()
    };
    let mut package = 0;
    let mut output = AuthBuffer {
        ptr: std::ptr::null_mut(),
        len: 0,
    };
    // Windows owns the dialog on its secure desktop. No save checkbox is requested.
    // Password-shaped incoming credentials restrict providers; nonpassword output is never accepted as success.
    let status = unsafe {
        CredUIPromptForWindowsCredentialsW(
            Some(&info),
            0,
            &mut package,
            Some(input.as_ptr().cast()),
            input.len() as u32,
            &mut output.ptr,
            &mut output.len,
            None,
            CREDUIWIN_IN_CRED_ONLY | CREDUIWIN_ENUMERATE_CURRENT_USER | CREDUIWIN_SECURE_PROMPT,
        )
    };
    if status == ERROR_CANCELLED.0 {
        return Err(SecurityError::new(
            "cancelled",
            "Windows password verification was cancelled",
        ));
    }
    if status != 0 || output.ptr.is_null() || output.len == 0 {
        return Err(SecurityError::new(
            "unavailable",
            "The Windows credential dialog is unavailable under this device policy",
        ));
    }
    let (name, domain, mut password) = unpack(&output)?;
    // An empty Windows account password does not establish user presence.
    if password.first().copied().unwrap_or(0) == 0 {
        return Err(SecurityError::new(
            "unsupported_credential",
            "This Windows account must have a password to use password verification",
        ));
    }
    let mut verified = Token(HANDLE::default());
    let result = unsafe {
        LogonUserW(
            PCWSTR(name.as_ptr()),
            if domain[0] == 0 {
                PCWSTR::null()
            } else {
                PCWSTR(domain.as_ptr())
            },
            PCWSTR(password.as_ptr()),
            LOGON32_LOGON_INTERACTIVE,
            LOGON32_PROVIDER_DEFAULT,
            &mut verified.0,
        )
    };
    password.zeroize();
    // Clear the provider blob as soon as LogonUser no longer needs it, including failure paths.
    drop(output);
    result.map_err(|_| SecurityError::new("windows_password_rejected", "The password could not verify the current Windows account; passwordless, Microsoft, or enterprise account policies may restrict this method"))?;
    let verified_identity = AccountIdentity::for_token(verified.0)?;
    if !identity.same_as(&verified_identity) {
        return Err(SecurityError::new(
            "no_match",
            "Only the account currently signed in to Windows may unlock this vault",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn current_account_can_be_prefilled_without_reading_a_password_or_showing_a_dialog() {
        let identity = AccountIdentity::current().unwrap();
        let encoded = prefill(&identity).unwrap();
        assert!(!encoded.is_empty());
        let buffer = std::mem::ManuallyDrop::new(AuthBuffer {
            ptr: encoded.as_ptr().cast_mut().cast(),
            len: encoded.len() as u32,
        });
        let unpacked = unpack(&buffer);
        // `encoded` owns this test input; ManuallyDrop avoids CoTaskMemFree on a Rust allocation.
        let (name, _, password) = unpacked.unwrap();
        assert!(!name.is_empty());
        assert_eq!(password[0], 0);
    }
}
