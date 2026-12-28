//! No target selection or partial matches. An extra verb, a negation or a named PC
//! must never leave the app with a command for whichever PC happens to be selected.
use link_protocol::{assistant::Intent, Action};

pub(super) fn sentence(message: &str) -> String {
    message
        .trim()
        .trim_end_matches(['?', '!', '.', '？', '！', '。'])
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

pub(super) fn read(message: &str) -> Option<Intent> {
    let sentence = sentence(message);
    let joined = sentence.replace(' ', "");
    let compact = joined.as_str();
    let text = sentence.as_str();
    if matches!(
        text,
        "is anyone using the simulator"
            | "is anybody using the simulator"
            | "who is using the simulator"
            | "is the simulator in use"
            | "is the simulator free"
            | "is the simulator available"
            | "is the simulator occupied"
            | "quelqu’un utilise-t-il le simulateur"
            | "quelqu'un utilise-t-il le simulateur"
            | "nutzt gerade jemand den simulator"
            | "ist der simulator frei"
    ) || matches!(
        compact.strip_prefix("지금").unwrap_or(compact),
        "누가시뮬레이터를쓰고있어"
            | "누가시뮬레이터를사용하고있어"
            | "누가쓰고있어"
            | "누가사용중이야"
            | "시뮬레이터비어있어"
            | "시뮬레이터사용중이야"
            | "시뮬레이터누가쓰고있어"
            | "시뮬레이터사용여부"
            | "타석비어있어"
            | "타석사용중이야"
    ) || matches!(
        compact,
        "今だれかシミュレーターを使ってる"
            | "今誰かシミュレーターを使ってる"
            | "现在有人在用模拟器吗"
    ) {
        return Some(Intent::GetOccupancy {});
    }
    let action = command(text, compact)?;
    Some(Intent::PcCommand { action })
}

fn command(text: &str, compact: &str) -> Option<Action> {
    use Action::*;
    let text = text.strip_prefix("please ").unwrap_or(text);
    let text = text.strip_suffix(" please").unwrap_or(text);
    let text = text.replace(" the launcher", " launcher");
    match text.as_str() {
        "open launcher"
        | "show launcher"
        | "start launcher"
        | "launch launcher"
        | "run launcher"
        | "ouvre le lanceur"
        | "öffne den launcher" => return Some(LauncherOpen),
        "turn off launcher"
        | "close launcher"
        | "quit launcher"
        | "exit launcher"
        | "shut down launcher"
        | "ferme le lanceur"
        | "schließe den launcher" => return Some(LauncherExit),
        "minimize launcher" | "minimise launcher" | "minimize" | "minimise" => {
            return Some(LauncherMinimize)
        }
        "maximize launcher" | "maximise launcher" | "maximize" | "maximise" => {
            return Some(LauncherMaximize)
        }
        _ => (),
    }
    let korean = compact.strip_prefix("지금").unwrap_or(compact);
    let korean = korean
        .strip_suffix("주세요")
        .or_else(|| korean.strip_suffix("줘요"))
        .or_else(|| korean.strip_suffix('줘'))
        .unwrap_or(korean);
    let launcher = korean
        .strip_prefix("런처")
        .or_else(|| korean.strip_prefix("launcher"))
        .map(|rest| rest.strip_prefix('를').unwrap_or(rest));
    match launcher {
        Some("열어" | "보여" | "띄워" | "켜" | "실행" | "실행해" | "시작" | "시작해") => {
            return Some(LauncherOpen)
        }
        Some("꺼" | "닫아" | "종료" | "종료해") => return Some(LauncherExit),
        Some("최소화" | "최소화해") => return Some(LauncherMinimize),
        Some("최대화" | "최대화해") => return Some(LauncherMaximize),
        _ => (),
    }
    match compact {
        "ランチャーを開いて" | "打开启动器" => return Some(LauncherOpen),
        "ランチャーを終了して" | "关闭启动器" => return Some(LauncherExit),
        _ => (),
    }

    let products = [
        ("gameday", "게임데이", GamedayStart, GamedayStop),
        ("view", "뷰", ViewStart, ViewStop),
        ("refine+", "리파인플러스", RefinePlusStart, RefinePlusStop),
        ("refineplus", "리파인", RefinePlusStart, RefinePlusStop),
        ("refine", "리파인+", RefinePlusStart, RefinePlusStop),
        ("aimy", "에이미", AimyStart, AimyStop),
    ];
    let korean = korean.strip_prefix("런처에서").unwrap_or(korean);
    let text = text
        .replace("game day", "gameday")
        .replace("refine plus", "refineplus");
    for (name, local, start, stop) in products {
        if let Some(verb) = text.strip_suffix(name).and_then(|s| s.strip_suffix(' ')) {
            match verb {
                "start" | "open" | "run" | "launch" | "play" | "lance" | "starte" => {
                    return Some(start)
                }
                "stop" | "close" | "exit" | "quit" | "turn off" | "ferme" | "beende" => {
                    return Some(stop)
                }
                _ => (),
            }
        }
        if let Some(verb) = korean
            .strip_prefix(name)
            .or_else(|| korean.strip_prefix(local))
        {
            match verb.strip_prefix(['을', '를']).unwrap_or(verb) {
                "실행" | "실행해" | "시작" | "시작해" | "켜" | "열어" | "틀어" | "を起動して" => {
                    return Some(start)
                }
                "꺼" | "닫아" | "종료" | "종료해" | "を終了して" => return Some(stop),
                _ => (),
            }
        }
        if compact.strip_prefix("启动") == Some(name) {
            return Some(start);
        }
        if compact.strip_prefix("关闭") == Some(name) {
            return Some(stop);
        }
    }
    None
}
