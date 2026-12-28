//! Wording that must stop a request even when the rest of the sentence is a valid report.

// Checked against the sentence without spaces, so "만들지 마" and "만들지마" are the same.
// An entry must never appear inside an accepted sentence, not even across two words: "2주 말고"
// contains "주말", and "혹시 작성해 줘" contains "시작".
const PHRASES: &[&str] = &[
    // Negation, cancellation and withdrawal.
    "취소 그만 중단 중지 멈춰 멈추 관둬 관두 됐 없 못 싫 아냐 말아 마세요 마라 cancel stop \
     지마 지는마 지도마 지좀마 지말고 지말아 지말라 지말자 지는말 지도말 지않 지는않 지도않 진마 진말 진않 질않",
    // Another action, a file, or a message to someone.
    "켜 꺼줘 꺼주 끄고 끄기 실행 종료 시작하 시작해 연결 설치 업데이트 예약 결제 런처 게임 장비 컴퓨터 \
     공유 저장 전송 보내 올려 올리 업로드 다운 지워 지우 삭제 초기화 바꿔 바꾸 변경 설정 등록 \
     로그인 로그아웃 엑셀 pdf 파일 메일 카톡 카카오 단톡 문자 인쇄 프린트 캡처 복사 알림 \
     매일 매주 매달 매번 다음에 그다음 한다음",
    // Another person's records.
    "계정 회원 사용자 유저 다른 타인 남의 친구 동생 코치 프로님 남편 아내 아들 아빠 엄마 아버지 \
     어머니 오빠 언니 누나 가족 고객 손님 선수 account user",
    // Addresses and code.
    ":// http www. .com .net .kr @ = * ; < > select",
];

// Extra limits of the original report grammar. Shared safety checks also apply to shot queries.
const REPORT_ONLY: &[&str] = &[
    "스피드 스핀 발사각 탄도 퍼터 퍼팅 퍼트 스코어 타수 구질 편차 최고 최대 최소 최저 최장 \
     중앙값 중간값 합계 합산 총합 누적 개수 횟수 몇개 몇번 비교 차이 대비 보다 추이 추세 변화 \
     제외 빼고 빼줘",
    // Calendar periods and ranges. "십일" is heard as both 10일 and 11.
    "그제 그저께 지난달 지난주 이번 저번 작년 올해 부터 이후 십일",
];

// "안" is a syllable of "동안", so it needs a verb after it.
const NEGATED: &str = "보 봐 볼 알 만들 뽑 해 하 할 돼 되 될 궁금 필요 줘 주 줄 원 친 쳤 나";

fn negated(text: &str) -> bool {
    text.match_indices('안').any(|(at, word)| {
        let verb = &text[at + word.len()..];
        !text[..at].ends_with('동') && NEGATED.split(' ').any(|stem| verb.starts_with(stem))
    })
}

/// `message` keeps its spaces; `text` is the normalized form without them.
pub(super) fn stops(message: &str, text: &str, shots: Option<super::shots::Version>) -> bool {
    // Too short or too common to look for without the spaces around them.
    let word = |word: &str| {
        let word = word.trim_matches(|c: char| !c.is_alphanumeric());
        matches!(word, "안" | "마" | "노")
            || (word.starts_with("어제") && shots != Some(super::shots::Version::Extended))
            || word.ends_with("까지")
            || word.to_ascii_lowercase().starts_with("pc")
    };
    // "웨지 말고" is a change of club, not the "-지 말고" of "만들지 말고".
    let text = &text.replace("웨지", "웨");
    let extra = if shots.is_some() {
        &[][..]
    } else {
        REPORT_ONLY
    };
    let mut phrases = PHRASES
        .iter()
        .chain(extra)
        .flat_map(|group| group.split(' '));
    // "아니고" and "아니라" may introduce a change. Every other "아니" is a withdrawal.
    let mut denials = text.match_indices("아니");
    phrases.any(|phrase| text.contains(phrase))
        || denials.any(|(at, no)| !text[at + no.len()..].starts_with(['고', '라']))
        || negated(text)
        || message.split_whitespace().any(word)
}
