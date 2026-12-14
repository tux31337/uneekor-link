use link_protocol::{now_ms, AgentResult};

/// A Windows adapter will own process discovery, occupancy checks and main-window observation.
/// The source of evidence is explicit in every successful result.
pub trait Launcher {
    fn ensure_visible(&mut self) -> AgentResult;
}

#[derive(Default)]
pub struct SimulatedLauncher {
    visible: bool,
}

impl Launcher for SimulatedLauncher {
    fn ensure_visible(&mut self) -> AgentResult {
        if !self.visible {
            self.visible = true;
        }
        AgentResult::SimulatedWindowVisible {
            observed_at_ms: now_ms(),
        }
    }
}
