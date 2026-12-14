use link_protocol::{now_ms, AgentResult};
use link_windows_agent::{launcher::Launcher, run_simulator};

struct EmbeddedLauncher(extern "C" fn() -> i32);

impl Launcher for EmbeddedLauncher {
    fn ensure_visible(&mut self) -> AgentResult {
        if (self.0)() == 1 {
            AgentResult::SimulatedWindowVisible {
                observed_at_ms: now_ms(),
            }
        } else {
            AgentResult::Interrupted
        }
    }
}

// The .NET console host owns this thread and keeps the callback alive for the entire call.
#[no_mangle]
pub extern "C" fn link_run_simulator(show: extern "C" fn() -> i32) -> i32 {
    if std::env::var_os("LINK_ORIGIN").is_some() {
        eprintln!("The embedded example only supports the local development server");
        return 1;
    }
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("{error}");
            return 1;
        }
    };
    match runtime.block_on(run_simulator(EmbeddedLauncher(show))) {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("{error}");
            1
        }
    }
}
