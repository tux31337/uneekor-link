//! Software proposals are opt-in. No device, credentials, command sender or chat history
//! is available here. A rejected report or PC command is never retried with a model.
use super::{pc, read_any, strip_any, Intent, Interpretation, Missing, PromptArgs};
use futures_util::future::BoxFuture;
use link_protocol::{
    assistant::{SoftwareAction as Action, SoftwareProduct as Product},
    Action as Command,
};
use serde::Deserialize;
use std::time::Duration;

use Action::*;
use Product::*;

const PRODUCTS: &[(&str, Product)] = &[
    ("게임데이", Gameday),
    ("gameday", Gameday),
    ("뷰", View),
    ("view", View),
    ("리파인", Refine),
    ("refine", Refine),
    ("리파인+", RefinePlus),
    ("리파인플러스", RefinePlus),
    ("refine+", RefinePlus),
    ("refineplus", RefinePlus),
    ("에이미", Aimy),
    ("aimy", Aimy),
];

fn actions(product: Product) -> &'static [Action] {
    match product {
        Refine => &[Install, Download],
        RefinePlus => &[Install, Update, Download, Start, Stop],
        Gameday | View => &[Install, Download, Start, Stop],
        Aimy => &[Download, Start, Stop],
    }
}

fn ready(product: Product, action: Action) -> Interpretation {
    if !actions(product).contains(&action) {
        return Interpretation::Unsupported;
    }
    let command = match (product, action) {
        (Gameday, Start) => Command::GamedayStart,
        (Gameday, Stop) => Command::GamedayStop,
        (View, Start) => Command::ViewStart,
        (View, Stop) => Command::ViewStop,
        (RefinePlus, Start) => Command::RefinePlusStart,
        (RefinePlus, Stop) => Command::RefinePlusStop,
        (Aimy, Start) => Command::AimyStart,
        (Aimy, Stop) => Command::AimyStop,
        (_, Install | Update | Download) => {
            return Interpretation::Ready(Intent::ManageSoftware { product, action });
        }
        _ => return Interpretation::Unsupported,
    };
    Interpretation::Ready(Intent::PcCommand { action: command })
}

fn ask_action(product: Product, actions: &[Action]) -> Interpretation {
    Interpretation::Clarify {
        missing: [Missing::SoftwareAction],
        args: Some(PromptArgs::SoftwareProduct {
            product,
            actions: actions.to_vec(),
        }),
    }
}

fn single(product: Option<Product>, action: Action) -> Interpretation {
    match product {
        Some(product) => ready(product, action),
        None => Interpretation::Clarify {
            missing: [Missing::SoftwareProduct],
            args: Some(PromptArgs::SoftwareAction { action }),
        },
    }
}

/// Only normalized, allowlisted wording crosses this boundary, never arbitrary user text.
#[derive(Clone, Copy, Debug)]
pub struct ModelInput {
    pub phrase: &'static str,
    pub product: Product,
    pub actions: &'static [Action],
}

/// One selected provider. Errors and timeout go back to the same local question.
pub trait SoftwareInterpreter: Send + Sync {
    fn propose(&self, input: ModelInput) -> BoxFuture<'_, Result<String, ProviderError>>;
}

#[derive(Debug)]
pub struct ProviderError;

#[derive(Deserialize)]
#[serde(tag = "intent", rename_all = "snake_case", deny_unknown_fields)]
enum Answer {
    ManageSoftware { product: Product, action: Action },
    Clarify { product: Product, missing: Field },
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Field {
    SoftwareAction,
}

fn validate(input: ModelInput, raw: &str) -> Option<Interpretation> {
    if raw.len() > 512 {
        return None;
    }
    match serde_json::from_str(raw).ok()? {
        Answer::ManageSoftware { product, action }
            if product == input.product && input.actions.contains(&action) =>
        {
            Some(ready(product, action))
        }
        Answer::Clarify {
            product,
            missing: Field::SoftwareAction,
        } if product == input.product => Some(ask_action(product, input.actions)),
        _ => None,
    }
}

enum Rule {
    Known(Interpretation),
    Ambiguous(ModelInput),
    Blocked,
    Other,
}

fn verb(text: &str) -> Option<Action> {
    match text {
        "설치" | "설치해" | "설치좀해" | "신규설치" | "신규설치해" | "깔아" => {
            Some(Install)
        }
        "업데이트" | "업데이트해" | "업데이트좀해" | "업뎃" | "업뎃해" | "업그레이드"
        | "업그레이드해" => Some(Update),
        "실행" | "실행해" | "실행시켜" | "실행좀해" | "시작" | "시작해" | "켜" | "열어"
        | "틀어" => Some(Start),
        "종료" | "종료해" | "종료시켜" | "종료좀해" | "꺼" | "닫아" => Some(Stop),
        other => {
            let rest = strip_any(
                other,
                [
                    "파일만",
                    "파일을",
                    "파일",
                    "설치파일만",
                    "설치파일",
                    "업데이트파일만",
                    "업데이트파일",
                ],
            )
            .unwrap_or(other);
            matches!(
                rest,
                "다운로드"
                    | "다운로드해"
                    | "다운로드만해"
                    | "다운로드좀해"
                    | "다운"
                    | "다운받아"
                    | "받아"
                    | "내려받아"
                    | "다운만받아"
            )
            .then_some(Download)
        }
    }
}

fn rules(message: &str) -> Rule {
    if message.chars().nth(256).is_some() {
        return Rule::Blocked;
    }
    let sentence = pc::sentence(message);
    let text = sentence.strip_prefix("please ").unwrap_or(&sentence);
    let text = text.strip_suffix(" please").unwrap_or(text);
    for (word, action) in [
        ("install", Install),
        ("update", Update),
        ("download", Download),
        ("start", Start),
        ("launch", Start),
        ("run", Start),
        ("open", Start),
        ("play", Start),
        ("lance", Start),
        ("starte", Start),
        ("close", Stop),
        ("stop", Stop),
        ("exit", Stop),
        ("quit", Stop),
        ("turn off", Stop),
        ("ferme", Stop),
        ("beende", Stop),
    ] {
        if text == word || text.strip_suffix(" it") == Some(word) {
            return Rule::Known(single(None, action));
        }
        if let Some(target) = text.strip_prefix(word).and_then(|s| s.strip_prefix(' ')) {
            let target = if action == Download {
                target.strip_suffix(" only").unwrap_or(target)
            } else {
                target
            };
            if let Some((product, "")) = read_any(&target.replace(' ', ""), PRODUCTS) {
                return Rule::Known(ready(product, action));
            }
        }
    }
    let compact = sentence.replace(' ', "");
    // The legacy PC grammar treats bare Refine as Refine+. For opted-in clients
    // every game phrase must resolve against the separate product identifiers.
    if let Some((action, target)) = read_any(&compact, &[("启动", Start), ("关闭", Stop)]) {
        if let Some((product, "")) = read_any(target, PRODUCTS) {
            return Rule::Known(ready(product, action));
        }
    }
    let text = compact.strip_prefix("지금").unwrap_or(&compact);
    let text = text.strip_prefix("런처에서").unwrap_or(text);
    let (product, rest) = match read_any(text, PRODUCTS) {
        Some((product, "")) => return Rule::Known(ask_action(product, actions(product))),
        Some((product, tail)) => (
            Some(product),
            tail.strip_prefix(['을', '를']).unwrap_or(tail),
        ),
        None => (
            None,
            strip_any(text, ["그거", "그걸", "그제품", "그게임", "게임을", "게임"]).unwrap_or(text),
        ),
    };
    let rest = rest.strip_prefix("좀").unwrap_or(rest);
    let rest = rest
        .strip_suffix("주세요")
        .or_else(|| rest.strip_suffix("주실래요"))
        .or_else(|| rest.strip_suffix("줄래요"))
        .or_else(|| rest.strip_suffix("줄래"))
        .or_else(|| rest.strip_suffix("부탁해"))
        .or_else(|| rest.strip_suffix("줘요"))
        .or_else(|| rest.strip_suffix('줘'))
        .unwrap_or(rest);
    if let Some(action) = verb(rest) {
        return Rule::Known(single(product, action));
    }
    // This is a separate eligibility check, not a fallback for all unknown words.
    // A stray character, second action or cancellation must not reach the provider.
    if let Some(product) = product {
        let phrase = match rest {
            "최신걸로맞춰" | "최신것으로맞춰" | "최신버전으로맞춰" => {
                "최신 버전으로 맞춰줘"
            }
            "최신으로해" | "최신걸로해" | "최신버전으로해" | "최신버전으로" | "최신걸로" => {
                "최신 버전으로 해줘"
            }
            // Keep the original Japanese game phrases, without treating standalone Refine as Refine+.
            "を起動して" => return Rule::Known(ready(product, Start)),
            "を終了して" => return Rule::Known(ready(product, Stop)),
            _ => return Rule::Blocked,
        };
        let actions = match product {
            RefinePlus => &[Install, Update][..],
            View | Gameday | Refine => &[Install][..],
            Aimy => return Rule::Blocked,
        };
        return Rule::Ambiguous(ModelInput {
            product,
            phrase,
            actions,
        });
    }
    Rule::Other
}

pub async fn interpret(
    message: &str,
    provider: Option<&dyn SoftwareInterpreter>,
    legacy: fn(&str) -> Interpretation,
) -> Interpretation {
    let input = match rules(message) {
        Rule::Known(result) => return result,
        Rule::Blocked => return Interpretation::Unsupported,
        Rule::Other => return legacy(message),
        Rule::Ambiguous(input) => input,
    };
    if let Some(provider) = provider {
        if let Ok(Ok(raw)) =
            tokio::time::timeout(Duration::from_millis(750), provider.propose(input)).await
        {
            if let Some(result) = validate(input, &raw) {
                return result;
            }
        }
    }
    ask_action(input.product, input.actions)
}
