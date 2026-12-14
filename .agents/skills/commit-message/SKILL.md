---
name: commit-message
description: Uneekor Link 변경에 맞는 영어 Conventional Commits 메시지를 작성한다. 메시지 제안이나 실제 커밋을 요청받았을 때 사용한다.
---

# 커밋 메시지

## 변경 범위와 메시지

- Git 작업 트리에서는 `git status --short`, `git diff --cached`, `git diff`로 변경 범위를 확인한다. 포함할 미추적 파일은 직접 읽는다. 파일이나 변경 설명만 주어진 경우에도 확인 가능한 내용으로 메시지를 제안할 수 있다.
- 제목은 `type(scope): subject` 형식의 영어 명령형으로 쓰고 마침표를 생략한다. 제목은 72자 이내로 쓴다. `feat`, `fix`, `refactor`, `test`, `docs`, `build`, `chore` 등 실제 변경을 설명하는 type을 고른다.
- 한 영역에 집중된 변경은 `protocol`, `server`, `agent`, `mobile-client` 같은 scope를 쓴다. 여러 영역을 함께 설명할 때는 scope를 생략할 수 있다. 예를 들어 실행기의 재연결 수정은 `fix(agent): retain pending results across reconnects`처럼 쓴다.
- 제목만으로 이유나 영향이 드러나기 어려울 때 영어 본문을 덧붙인다. 호환성이 깨지는 경우에는 `!`와 `BREAKING CHANGE:`로 영향을 밝힌다.

## 커밋 요청 처리

메시지 제안 요청에는 메시지를 코드 블록으로 전달한다. 실제 커밋을 요청받으면 현재 Git 작업 트리에서 다음 순서를 따른다.

1. 사용자가 지정한 범위를 우선한다. 범위를 생략했으면 기존 스테이징을 기준으로 삼고, 비어 있으면 해당 작업의 파일이나 변경 부분만 선택한다. 다른 작업의 스테이징을 보존한다.
2. `git diff --cached`로 최종 내용과 메시지가 일치하는지 확인한다. 이 프로젝트의 `target/`, `state/`, 개발 자격이 든 `.env`는 로컬 파일이다.
3. 커밋 후 `git log -1 --oneline`과 `git status --short`로 확인한 해시·제목과 남은 변경을 한국어로 알린다.
