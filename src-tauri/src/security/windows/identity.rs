//! Read-only Windows token identity checks; no account names or SIDs are logged.
use crate::security::SecurityError;
use ::windows::Win32::{
    Foundation::{CloseHandle, HANDLE},
    Security::{
        CopySid, EqualSid, GetLengthSid, GetTokenInformation, IsValidSid, TokenUser, PSID,
        TOKEN_QUERY, TOKEN_USER,
    },
    System::Threading::{GetCurrentProcess, OpenProcessToken},
};

pub(super) struct Token(pub(super) HANDLE);
impl Drop for Token {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

pub(super) struct AccountIdentity {
    data: [u32; 17],
    pub(super) len: u32,
}
impl AccountIdentity {
    pub(super) fn as_psid(&self) -> PSID {
        PSID(self.data.as_ptr().cast_mut().cast())
    }
    pub(super) fn same_as(&self, other: &Self) -> bool {
        unsafe { EqualSid(self.as_psid(), other.as_psid()).is_ok() }
    }

    pub(super) fn for_token(token: HANDLE) -> Result<Self, SecurityError> {
        let mut buffer = [0u64; 128];
        let mut returned = 0;
        let mut identity = Self {
            data: [0; 17],
            len: 0,
        };
        unsafe {
            GetTokenInformation(
                token,
                TokenUser,
                Some(buffer.as_mut_ptr().cast()),
                std::mem::size_of_val(&buffer) as u32,
                &mut returned,
            )
            .map_err(|_| {
                SecurityError::new("unavailable", "Could not identify the Windows session")
            })?;
            let user = &*buffer.as_ptr().cast::<TOKEN_USER>();
            if !IsValidSid(user.User.Sid).as_bool() {
                return Err(SecurityError::new(
                    "unavailable",
                    "Invalid Windows session identity",
                ));
            }
            let length = GetLengthSid(user.User.Sid);
            if length == 0 || length > 68 {
                return Err(SecurityError::new(
                    "unavailable",
                    "Invalid Windows session identity",
                ));
            }
            CopySid(68, identity.as_psid(), user.User.Sid).map_err(|_| {
                SecurityError::new("unavailable", "Could not identify the Windows session")
            })?;
            identity.len = length;
        }
        Ok(identity)
    }

    pub(super) fn current() -> Result<Self, SecurityError> {
        let mut token = Token(HANDLE::default());
        unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token.0) }.map_err(
            |_| SecurityError::new("unavailable", "Could not identify the Windows session"),
        )?;
        Self::for_token(token.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn identity_is_the_current_valid_token_sid_without_a_credential_prompt() {
        let first = AccountIdentity::current().unwrap();
        let second = AccountIdentity::current().unwrap();
        assert!(first.same_as(&second));
        assert!(unsafe { IsValidSid(first.as_psid()) }.as_bool());
        assert!(AccountIdentity::for_token(HANDLE::default()).is_err());
    }
}
