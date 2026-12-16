//! The `marg` command that `curl … | sh` installs: a thin starter, like Laravel's `laravel`.
//!
//! - `marg new my-app` creates an app with the `marg` package of this same version.
//! - Inside an app, every other command goes to the app's own `marg` (`node_modules/marg`), so
//!   each app keeps its own Marg version.
//! - `marg self-update` runs the installer again.

use std::env;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};

const VERSION: &str = env!("CARGO_PKG_VERSION");
const REPO: &str = "https://github.com/dalpat/marg-framework";
const NODE_MAJOR: u32 = 24;

fn main() -> ExitCode {
    let args: Vec<OsString> = env::args_os().skip(1).collect();
    let first = args.first().and_then(|arg| arg.to_str()).unwrap_or("");
    let result = match first {
        "new" => new_app(&args),
        "self-update" => self_update(),
        _ => match find_app(&env::current_dir().unwrap_or_default()) {
            Some(app) => hand_over(&app, &args),
            None => outside_an_app(first),
        },
    };
    match result {
        Ok(code) => code,
        Err(message) => {
            eprintln!("\n  {message}\n");
            ExitCode::FAILURE
        }
    }
}

/// `marg new …`: runs `marg new` of the marg package with this version, through npx.
fn new_app(args: &[OsString]) -> Result<ExitCode, String> {
    check_node()?;
    let package = package_spec();
    let mut command = Command::new(tool("npx"));
    if package.starts_with("https://") || package.starts_with("http://") {
        // npm 12 installs from a URL only when asked to (`allow-remote`).
        command.env("npm_config_allow_remote", "all");
    }
    let status = command
        .arg("--yes")
        .arg(format!("--package={package}"))
        .arg("--")
        .arg("marg")
        .args(args)
        // The new app's package.json gets marg from the same place.
        .env("MARG_PACKAGE_SPEC", &package)
        .env("npm_config_update_notifier", "false")
        .status()
        .map_err(|error| format!("Could not run npx ({error}). It comes with Node.js: reinstall Node.js {NODE_MAJOR} or newer."))?;
    Ok(exit_code(status.code()))
}

/// Where `marg new` gets the marg package. Until marg is on npm: the file in this version's
/// GitHub release. `MARG_PACKAGE_SPEC` overrides it (a URL or a path to a packed file).
fn package_spec() -> String {
    match env::var("MARG_PACKAGE_SPEC") {
        Ok(spec) if !spec.is_empty() => spec,
        _ => format!("{REPO}/releases/download/v{VERSION}/marg-{VERSION}.tgz"),
    }
}

/// Marg needs Node.js; say how to get it instead of failing later.
fn check_node() -> Result<(), String> {
    let help = format!(
        "Marg needs Node.js {NODE_MAJOR} or newer. Install it from https://nodejs.org \
         (or with nvm: nvm install {NODE_MAJOR}), then run this again."
    );
    let output = Command::new(tool("node"))
        .arg("--version")
        .output()
        .map_err(|_| format!("Node.js was not found. {help}"))?;
    let version = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let major: u32 = version
        .trim_start_matches('v')
        .split('.')
        .next()
        .and_then(|part| part.parse().ok())
        .unwrap_or(0);
    if major < NODE_MAJOR {
        return Err(format!("This is Node.js {version}. {help}"));
    }
    Ok(())
}

/// The nearest folder (going up) whose package.json depends on marg.
fn find_app(start: &Path) -> Option<PathBuf> {
    start.ancestors().find_map(|folder| {
        let text = fs::read_to_string(folder.join("package.json")).ok()?;
        let json: serde_json::Value = serde_json::from_str(&text).ok()?;
        let depends = ["dependencies", "devDependencies"]
            .iter()
            .any(|key| json[key].get("marg").is_some());
        (depends && json["name"] != "marg").then(|| folder.to_path_buf())
    })
}

/// Runs the app's own `marg` (from node_modules) with the same arguments.
fn hand_over(app: &Path, args: &[OsString]) -> Result<ExitCode, String> {
    let marg = app.join("node_modules").join("marg");
    let manifest = fs::read_to_string(marg.join("package.json")).map_err(|_| {
        format!(
            "The app in {} has no node_modules/marg yet. Install its packages first: pnpm install (or npm install).",
            app.display()
        )
    })?;
    let json: serde_json::Value = serde_json::from_str(&manifest).unwrap_or_default();
    let bin = json["bin"]
        .as_str()
        .or_else(|| json["bin"]["marg"].as_str())
        .ok_or("node_modules/marg has no marg command. Reinstall the app's packages.")?;
    check_node()?;
    let mut command = Command::new(tool("node"));
    command.arg(marg.join(bin)).args(args);
    run_in_place(command)
}

/// Outside an app: `--version`, help, or a clear message.
fn outside_an_app(first: &str) -> Result<ExitCode, String> {
    match first {
        "-V" | "--version" | "-v" | "version" => {
            println!("marg {VERSION}");
            Ok(ExitCode::SUCCESS)
        }
        "" | "-h" | "--help" | "help" | "list" => {
            println!(
                "marg {VERSION}\n\n\
                 Usage:\n  \
                 marg new <name>     create a Marg app (--database=, --auth=, --frontend=, --git)\n  \
                 marg self-update    install the newest marg command\n  \
                 marg --version\n\n\
                 Inside an app, every other command (dev, migrate, make:model, …) runs the app's own marg."
            );
            Ok(ExitCode::SUCCESS)
        }
        command => Err(format!(
            "`marg {command}` runs inside a Marg app, and this folder is not in one. \
             Go to your app's folder, or create an app: marg new my-app"
        )),
    }
}

/// `marg self-update`: runs the installer of the newest release again.
fn self_update() -> Result<ExitCode, String> {
    let base = format!("{REPO}/releases/latest/download");
    let mut command = if cfg!(windows) {
        let mut command = Command::new("powershell");
        command.args(["-ExecutionPolicy", "Bypass", "-c"]);
        command.arg(format!("irm {base}/install.ps1 | iex"));
        command
    } else {
        let mut command = Command::new("sh");
        command.arg("-c").arg(format!(
            "curl --proto '=https' --tlsv1.2 -fsSL {base}/install.sh | sh"
        ));
        command
    };
    let status = command
        .status()
        .map_err(|error| format!("Could not run the installer ({error})."))?;
    Ok(exit_code(status.code()))
}

/// On Unix the app's marg takes over this process (Ctrl+C and exit codes work as if it were
/// started directly). On Windows it runs as a child.
fn run_in_place(mut command: Command) -> Result<ExitCode, String> {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        let error = command.exec();
        Err(format!("Could not start Node.js ({error})."))
    }
    #[cfg(not(unix))]
    {
        let status = command
            .status()
            .map_err(|error| format!("Could not start Node.js ({error})."))?;
        Ok(exit_code(status.code()))
    }
}

/// npx and npm are `.cmd` files on Windows.
fn tool(name: &str) -> String {
    if cfg!(windows) && name != "node" {
        format!("{name}.cmd")
    } else {
        name.to_string()
    }
}

fn exit_code(code: Option<i32>) -> ExitCode {
    ExitCode::from(code.unwrap_or(1).clamp(0, 255) as u8)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_app_folder_from_a_subfolder() {
        let root = env::temp_dir().join(format!("marg-launcher-test-{}", std::process::id()));
        let inner = root.join("src").join("models");
        fs::create_dir_all(&inner).unwrap();
        fs::write(
            root.join("package.json"),
            r#"{"name":"blog","dependencies":{"marg":"^0.1.0"}}"#,
        )
        .unwrap();
        assert_eq!(find_app(&inner), Some(root.clone()));
        fs::write(
            root.join("package.json"),
            r#"{"name":"marg","dependencies":{"marg":"^0.1.0"}}"#,
        )
        .unwrap();
        assert_eq!(find_app(&inner), None);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn the_package_comes_from_this_versions_release() {
        // SAFETY: tests in this module don't read MARG_PACKAGE_SPEC at the same time.
        unsafe { env::remove_var("MARG_PACKAGE_SPEC") };
        assert_eq!(
            package_spec(),
            format!("{REPO}/releases/download/v{VERSION}/marg-{VERSION}.tgz")
        );
    }
}
