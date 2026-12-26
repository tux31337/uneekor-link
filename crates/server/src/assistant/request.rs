//! Phrases that ask for the report. A stem and an ending are matched separately, and everything
//! read here counts as one request however many words it uses.
use super::strip_any;

// "보여" + "줘", "계산해" + "주실" + "수있나요"
const VERBS: &str = "만들어 작성해 생성해 보여 알려 말해 뽑아 띄워 찾아 구해 내 조회해 정리해 \
                     계산해 확인해 해";
const GIVE: &str = "줘 줘요 줘봐 주세요 주십시오 줄래 줄래요 주실래요 주시겠어요 주시겠습니까 \
                    줬으면해 줬으면해요 줬으면좋겠어 줬으면좋겠어요 주면좋겠어 주면좋겠어요 \
                    주시면좋겠어요 주시면감사하겠습니다";
// "볼" + "수있을까", "확인하" + "고싶어요"
const ABLE: &str = "볼 알 받을 받아볼 확인할 조회할";
const CAN: &str = "수있어 수있어요 수있나 수있나요 수있니 수있을까 수있을까요 수있습니까";
const WANT: &str = "보 알 받 받아보 확인하 조회하";
const WISH: &str = "고싶어 고싶어요 고싶습니다 고싶다 고싶네 고싶네요 고싶은데 고싶은데요";
// "궁금" + "해", "부탁" + "드려요"
const NEED: &str = "궁금 필요 부탁";
const DO: &str = "해 해요 합니다 하다 하네 하네요 한데 한데요 할게 할게요 드려요 드립니다 드릴게요";
const WHOLE: &str = "볼래 볼래요 볼게 볼게요 볼까 볼까요 보자 부탁 원해 원해요 원합니다";

// "얼마나" + "나가", "몇미터" + "나왔어", "어떻게" + "되나요"
const AMOUNT: &str =
    "얼마나 얼마나멀리 얼마 얼마정도 어느정도 몇 몇미터 몇미터나 몇미터정도 어떻게";
const VALUE: &str = "야 이야 예요 에요 이에요 지 이지 죠 인가 인가요 인지 일까 일까요 입니까 \
                     였어 였어요 였지 였는지 \
                     돼 돼요 되나 되나요 되니 되지 되죠 되는지 될까 될까요 됩니까 \
                     나가 나가요 나가나 나가나요 나가니 나가지 나가는지 \
                     나갔어 나갔어요 나갔나요 나갔지 나갔는지 \
                     나와 나와요 나오나 나오나요 나오니 나오지 나오는지 \
                     나왔어 나왔어요 나왔나요 나왔지 나왔는지 \
                     날아가 날아가요 날아가나요 날아가는지 날아갔어 날아갔어요 날아갔는지";
const HOW: &str = "어때 어때요 어떤가요 어떤지 어땠어 어땠어요 어땠나요 어땠지 어땠는지";

/// The longest reading of any stem followed by any ending.
fn join<'a>(text: &'a str, stems: &str, endings: &str) -> Option<&'a str> {
    stems
        .split(' ')
        .filter_map(|stem| strip_any(text.strip_prefix(stem)?, endings.split(' ')))
        .min_by_key(|rest| rest.len())
}

fn longest<const N: usize>(found: [Option<&str>; N]) -> Option<&str> {
    found.into_iter().flatten().min_by_key(|rest| rest.len())
}

fn ask(text: &str) -> Option<&str> {
    // The verb is optional: "리포트 주세요".
    let given = strip_any(text, VERBS.split(' ')).unwrap_or(text);
    longest([
        strip_any(given, GIVE.split(' ')),
        join(given, "줄 주실", CAN),
        join(text, ABLE, CAN),
        join(text, WANT, WISH),
        join(text, NEED, DO),
        strip_any(text, WHOLE.split(' ')),
    ])
}

fn question(text: &str) -> Option<&str> {
    longest([
        join(text, AMOUNT, VALUE),
        strip_any(text, HOW.split(' ')),
        // "평균 캐리 얼마?" may end without a predicate.
        strip_any(text, ["얼마", "몇미터"]).filter(|rest| rest.is_empty() || rest.starts_with(',')),
    ])
}

/// "좀", "한번" or "하나", once each and only right before the words they soften.
fn soften(text: &str) -> &str {
    // "하나만 보여줘", but "하나 만들어줘".
    let only = text.strip_prefix("하나만");
    let only = only.filter(|rest| !rest.starts_with('들'));
    let text = only.or(text.strip_prefix("하나")).unwrap_or(text);
    strip_any(text, ["좀", "한번"]).unwrap_or(text)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Request {
    Create,
    Distance,
    Other,
}

pub(super) fn read(text: &str) -> Option<(Request, &str)> {
    let text = soften(text);
    let Some(rest) = question(text) else {
        let rest = ask(text)?;
        let kind = if strip_any(text, ["만들어", "생성해", "작성해"]).is_some() {
            Request::Create
        } else {
            Request::Other
        };
        return Some((kind, rest));
    };
    let asked = &text[..text.len() - rest.len()];
    let distance = !asked.starts_with("어떻게")
        && ["나가", "나갔", "날아", "몇미터"]
            .iter()
            .any(|word| asked.contains(word));
    let kind = if distance {
        Request::Distance
    } else {
        Request::Other
    };
    if ["는지", "인지", "떤지"]
        .iter()
        .any(|end| asked.ends_with(end))
    {
        // "얼마나 되는지 알려줘" is a single request.
        return Some((kind, ask(soften(rest)).unwrap_or(rest)));
    }
    Some((kind, rest))
}
