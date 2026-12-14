use anyhow::{Context, Result};
use serde_json::{json, Value};
use std::{
    ffi::OsString,
    fs, io,
    path::{Component, Path, PathBuf, Prefix},
};
use winreg::{
    enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WOW64_64KEY},
    RegKey,
};

const LAUNCHER_KEY: &str = r"Software\Uneekor\Software\Launcher";

fn registered_directory() -> io::Result<OsString> {
    let user = RegKey::predef(HKEY_CURRENT_USER);
    user.open_subkey_with_flags(LAUNCHER_KEY, KEY_READ | KEY_WOW64_64KEY)?
        .get_value("Path")
}

fn inspect_directory(directory: &Path) -> io::Result<Value> {
    let local_drive = matches!(directory.components().next(), Some(Component::Prefix(prefix))
        if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)));
    if !local_drive || !directory.is_absolute() {
        return Ok(json!({ "status": "invalid_install_path" }));
    }
    let executable = directory.join("UneekorLauncher.exe");
    let is_file = match fs::metadata(&executable) {
        Ok(data) => data.is_file(),
        Err(err) if err.kind() == io::ErrorKind::NotFound => false,
        Err(err) => return Err(err),
    };
    let status = if is_file {
        "registered_executable_found"
    } else {
        "registered_executable_missing"
    };
    Ok(json!({ "status": status, "executable": executable }))
}

// Local diagnostic only. A registration is a path hint, not authorization to launch or elevate.
pub fn inspect() -> Result<()> {
    let result = match registered_directory() {
        Ok(directory) => inspect_directory(&PathBuf::from(directory))?,
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            json!({ "status": "install_path_not_registered" })
        }
        Err(err) => {
            return Err(err).context("cannot read the current user's launcher registration")
        }
    };
    println!("{}", serde_json::to_string_pretty(&result)?);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn relative_and_network_registrations_are_rejected_before_file_lookup() -> Result<()> {
        for directory in ["", "relative", r"C:relative", r"\\host\share\Launcher"] {
            assert_eq!(
                inspect_directory(Path::new(directory))?["status"],
                "invalid_install_path"
            );
        }
        Ok(())
    }
}
