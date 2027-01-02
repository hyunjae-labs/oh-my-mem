<h1 align="center">oh-my-mem</h1>

<h2 align="center">만들고 쓴 9개월, 못 찾은 기억이 하나도 없었습니다.</h2>

<p align="center"><sub>만든 사람 Hyunjae Lim, 첫 버전이 나온 2026년 3월부터 (그때 이름은 <a href="https://github.com/hyunjae-labs/lore">lore</a>)</sub></p>

<p align="center"><b>나는 잊어도, 내 Claude는 기억합니다.</b><br>
oh-my-mem은 Claude Code와 나눈 모든 대화를 기억합니다. 석 달 전에 지나가듯 한 말도 물어보면 찾아내고, 한 번에 안 나오면 말을 바꿔 다시 찾습니다.</p>

<p align="center"><a href="README.md">English</a> · <a href="#설치">설치</a> · <a href="docs/GUIDE.ko.md">사용 안내</a> · <a href="docs/DESIGN.md">시험한 방법(영어)</a> · <a href="CHANGELOG.ko.md">변경 기록</a></p>

<p align="center"><img src="https://raw.githubusercontent.com/hyunjae-labs/oh-my-mem/main/docs/demo/demo.gif" width="830" alt="세션 1에서 배포가 E417로 거절되고, Claude는 먼저 동기화해야 한다는 것을 알아냅니다. oh-my-mem이 메모를 적습니다. 새 대화인 세션 2에서 그 메모를 받은 Claude는 동기화부터 하고 배포합니다."></p>

<p align="center"><sub>실제로 돌린 장면에서 중요한 단계만 남겼습니다. <a href="docs/demo/README.md">찍은 방법과 다르게 나온 장면(영어)</a></sub></p>

## 설치

```bash
claude plugin install oh-my-mem --marketplace hyunjae-labs/clauder
```

새 세션을 열고 평소처럼 일하면 됩니다. 따로 적거나 손볼 파일은 없습니다.

Claude Code 2.1.292 이상, Python 3.8 이상, Node.js 22.16 이상이 필요하고 macOS와 Linux에서 됩니다. 검색 모델(약 400MB)은 뒤에서 한 번만 Hugging Face에서 내려받습니다. [clauder](https://github.com/hyunjae-labs/clauder)는 만든 사람의 플러그인 모음입니다.

<details><summary>세션 안에서 설치하거나 Claude Code가 더 오래된 버전일 때</summary>

```
/plugin marketplace add hyunjae-labs/clauder
/plugin install oh-my-mem@clauder
/reload-plugins
```

</details>

## 무엇이 달라지나

> **월요일.** 배포가 자꾸 실패합니다. Claude와 한참 찾아보니 먼저 동기화를 해야 했습니다. 해결하고 창을 닫습니다.
>
> **창을 닫은 뒤.** 그날 알아낸 것이 "여기는 배포 전에 동기화부터"라는 기억으로 남습니다.
>
> **3주 뒤, 새 대화.** "배포해 줘" 한마디만 합니다. 나는 잊었어도 Claude는 그때 일을 기억하고, 동기화부터 챙깁니다.

이 장면은 예시이고, 실제로 돌린 장면은 위의 영상에 있습니다. 이런 것이 좋아집니다.

- **지난 대화를 한마디로 찾습니다.** 생각나는 대로 물으면 몇 달 전 대화도, 다른 프로젝트의 대화도 낱말과 뜻으로 찾습니다. Codex CLI와 Antigravity CLI에서 나눈 대화도 찾습니다.
- **시간이 지나도 사라지지 않습니다.** 터미널의 Claude Code는 설정을 바꾸지 않으면 [30일이 지난 대화를 지웁니다](https://code.claude.com/docs/en/settings-reference#cleanupperioddays). oh-my-mem은 남겨 둡니다.
- **함께 알아낸 것이 쌓입니다.** 결정한 이유, 겪은 함정, 해결한 방법, 내 취향이 남습니다.
- **멈춘 곳에서 바로 이어집니다.** 예전에 겪은 일과 이어지는 작업이면 Claude가 그 기억을 바탕으로 일합니다. 다시 설명하지 않아도 됩니다.
- **기억은 내 것입니다.** 메모와 검색 색인은 내 컴퓨터의 파일입니다.

이렇게 물으면 됩니다.

- "지난달 로그인 오류 어떻게 고쳤지?"
- "큐에 Redis를 안 쓰기로 한 이유가 뭐였지?"
- "지난주 화요일에 뭐 했지?"

## 정말 도움이 되나

AI의 장기 기억력을 재는 공개 시험 [LongMemEval](https://github.com/xiaowu0162/LongMemEval)에서 **100점 만점에 94점**을 받았습니다.

<sub>초기 버전(0.1.0 시제품)으로 잰 값입니다. <a href="docs/DESIGN.md#results">시험 조건과 전체 결과(영어)</a></sub>

## 어떻게 되나

1. **메모를 적습니다.** 일이 끝나면 Sonnet이 뒤에서 대화를 읽고, 다음 세션이 다시 알아내야 할 것만 남깁니다. 함정, 방법, 결정, 취향을 이유와 함께 적습니다.
2. **필요한 순간을 찾습니다.** 메시지마다 내 컴퓨터 안의 검색이 맞는 기록을 다섯 줄까지 Claude에게 줍니다. 명령이 끝날 때마다 Claude가 지금 하는 일과 각 메모가 말하는 일도 견주고, 맞는 것이 있으면 지금 정말 필요한지 Sonnet에게 묻습니다.
3. **그때만 나섭니다.** 필요하다고 할 때만 메모가 다음 명령의 결과와 함께 Claude에게 갑니다. 명령 100번에 두 번쯤이고, 나머지 시간에는 조용합니다.

## Claude Code에 이미 기억 기능이 있는데 왜 필요한가

| | Claude Code의 [자동 메모리](https://code.claude.com/docs/en/memory) | oh-my-mem |
| :- | :- | :- |
| **지난 대화** | 다루지 않음 | 전부 남기고 낱말과 뜻으로 찾음 |
| **적는 쪽** | 일하던 Claude가 생각났을 때 | 대화가 끝난 뒤 모든 대화를 읽는 백그라운드 작업 |
| **Claude가 메모를 보는 때** | 시작할 때 `MEMORY.md`의 앞 200줄 또는 25KB. 다른 파일은 Claude가 열어 보기로 할 때 | 메시지를 보낼 때, 그리고 그 메모와 관계있는 명령이 끝난 뒤 |
| **드는 것** | 준비할 것 없음, 기본으로 켜져 있음 | 내 요금제로 뒤에서 부르는 호출, 일하는 동안 메모리 1~2GB |

둘은 함께 써도 됩니다.

## 드는 비용과 밖으로 나가는 것

- **비용:** API 키도, 따로 내는 돈도 없습니다. 내 Claude 요금제를 씁니다. 짧은 Sonnet 호출이 명령 100번에 4~12번, 메시지 100번에 16번쯤(API 가격으로 한 번에 약 $0.01), 읽은 대화 12,000자마다 약 $0.07, 배울 것이 나오면 약 $0.10입니다. [전체 호출](docs/GUIDE.ko.md#드는-비용)
- **개인정보:** 메모와 검색 색인은 내 컴퓨터의 파일입니다. 대화와 메모의 일부는 평소 작업처럼 내 요금제의 Claude로 갑니다. 만든 사람에게 보내는 것은 없습니다. OpenRouter는 거기 있는 모델을 직접 골랐을 때만 씁니다.
- **내 파일:** 전역 `CLAUDE.md`는 고치지 않고, 프로젝트의 `CLAUDE.md`는 한 줄마다 먼저 물어봅니다. Claude Code의 프로젝트 메모리에는 스스로 덧붙입니다. [알아서 바꾸는 것](docs/GUIDE.ko.md#알아서-바꾸는-것)

## 더 보기

[사용 안내](docs/GUIDE.ko.md): 설정, [알려진 한계](docs/GUIDE.ko.md#알려진-한계), 메모 고치기와 지우기, 팀과 함께 쓰기, [scribe](https://github.com/hyunjae-labs/scribe)와 [lore](https://github.com/hyunjae-labs/lore)에서 옮겨 오기 · [무엇을 어디에 저장하나(영어)](docs/DATA.md) · [참여하기(영어)](CONTRIBUTING.md)

함께 있는 도구: `npx repeat-offender`는 지난 대화에서 [Claude가 같은 실수를 몇 번 되풀이했는지 셉니다](repeat-offender/README.ko.md). 플러그인 없이도 돌아갑니다.

필요 없는 메모가 나왔거나 필요할 때 안 나왔다면 [알려 주세요](https://github.com/hyunjae-labs/oh-my-mem/issues/new?template=note.yml). 한국어로 써도 됩니다. 다른 사람의 작업이 있어야 나아지는 부분입니다.

[hyunjae-labs](https://github.com/hyunjae-labs)가 만듭니다. 이름이 비슷한 다른 프로젝트와는 관계가 없습니다. MIT 라이선스입니다.
