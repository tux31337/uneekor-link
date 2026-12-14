#[cfg(windows)]
mod installation;

use anyhow::{ensure, Result};
use link_windows_agent::{launcher::SimulatedLauncher, run_simulator};
use std::env;

#[tokio::main]
async fn main() -> Result<()> {
    if env::args().skip(1).eq(["--inspect-install"]) {
        #[cfg(windows)]
        return installation::inspect();
        #[cfg(not(windows))]
        anyhow::bail!("installation inspection requires Windows");
    }
    ensure!(
        env::args().skip(1).eq(["--simulate"]),
        "usage: link-windows-agent --simulate | --inspect-install"
    );
    run_simulator(SimulatedLauncher::default()).await
}
