<h1 align="center">oh-my-mem</h1>

<p align="center"><b>Claude Code가 같은 실수를 덜 되풀이하게 돕습니다.</b><br>
새 세션은 지난 세션에서 무엇이 잘못됐는지 잊어버립니다. oh-my-mem은 그것을 적어 두었다가 같은 일이 다시 나올 때 꺼내 줍니다.</p>

<p align="center"><a href="README.md">English</a> · <a href="#설치">설치</a> · <a href="docs/GUIDE.ko.md">사용 안내</a> · <a href="docs/DESIGN.md">시험한 방법(영어)</a> · <a href="CHANGELOG.ko.md">변경 기록</a></p>

<p align="center"><img src="https://raw.githubusercontent.com/hyunjae-labs/oh-my-mem/main/docs/demo/demo.gif" width="830" alt="세션 1에서 배포가 E417로 거절되고, Claude는 먼저 동기화해야 한다는 것을 알아냅니다. oh-my-mem이 메모를 적습니다. 새 대화인 세션 2에서 그 메모를 받은 Claude는 동기화부터 하고 배포합니다."></p>

<p align="center"><sub>실제로 돌린 장면에서 중요한 단계만 남겼습니다. <a href="docs/demo/README.md">찍은 방법과 다르게 나온 장면(영어)</a></sub></p>

## 설치

```bash
claude plugin install oh-my-mem --marketplace hyunjae-labs/clauder
```

새 세션을 열고 평소처럼 일하면 됩니다. 따로 적거나 찾아볼 것은 없습니다.

Claude Code 2.1.292 이상, Python 3.8 이상, Node.js 22.16 이상이 필요하고 macOS와 Linux에서 됩니다. 검색 모델(약 400MB)은 뒤에서 한 번만 Hugging Face에서 내려받습니다. [clauder](https://github.com/hyunjae-labs/clauder)는 만든 사람의 플러그인 모음입니다.

<details><summary>세션 안에서 설치하거나 Claude Code가 더 오래된 버전일 때</summary>

```
/plugin marketplace add hyunjae-labs/clauder
/plugin install oh-my-mem@clauder
/reload-plugins
```

</details>

## 어떻게 되나

1. **메모를 적습니다.** 일이 끝나면 Sonnet이 뒤에서 대화를 읽고, 다음 세션이 다시 알아내야 할 것만 남깁니다. 함정, 방법, 결정, 취향을 이유와 함께 적습니다.
2. **필요한 순간을 찾습니다.** 메시지마다 내 컴퓨터 안의 검색이 맞는 기록을 다섯 줄까지 Claude에게 줍니다. 명령이 끝날 때마다 Claude가 지금 하는 일과 각 메모가 말하는 일도 견주고, 맞는 것이 있으면 지금 정말 필요한지 Sonnet에게 묻습니다.
3. **그때만 나섭니다.** 필요하다고 할 때만 메모가 다음 명령의 결과와 함께 Claude에게 갑니다. 명령 100번에 두 번쯤이고, 나머지 시간에는 조용합니다.

더 오래된 일을 물으면 지난 대화도 낱말과 뜻으로 찾습니다. Codex CLI와 Antigravity CLI의 대화도 찾습니다. 예를 들면 이렇게 묻습니다.

- "지난달 로그인 오류 어떻게 고쳤지?"
- "큐에 Redis를 안 쓰기로 한 이유가 뭐였지?"
- "지난주 화요일에 뭐 했지?"

## Claude Code에 이미 기억 기능이 있는데 왜 필요한가

| | Claude Code의 [자동 메모리](https://code.claude.com/docs/en/memory) | oh-my-mem |
| :- | :- | :- |
| **Claude가 메모를 보는 때** | 시작할 때 `MEMORY.md`의 앞 200줄 또는 25KB. 다른 파일은 Claude가 열어 보기로 할 때 | 메시지를 보낼 때, 그리고 그 메모와 관계있는 명령이 끝난 뒤 |
| **적는 쪽** | 일하던 Claude가 생각났을 때 | 대화가 끝난 뒤 모든 대화를 읽는 뒤쪽 일꾼 |
| **지난 대화** | 다루지 않음 | 낱말과 뜻으로 찾음 |
| **드는 것** | 준비할 것 없음, 기본으로 켜져 있음 | 내 요금제로 뒤에서 부르는 호출, 일하는 동안 메모리 1~2GB |

메모가 한 쪽에 다 들어간다면 자동 메모리로 충분합니다. 메모가 그보다 많아졌거나, 메모가 있는데도 Claude가 잘못된 길로 갈 때 쓰는 도구입니다. 둘은 함께 써도 됩니다.

## 정말 도움이 되나

중요한 메모의 본문을 그 순간에 받았을 때 Claude는 **27번 중 14번** 그 메모를 따랐습니다. 한 줄만 받았을 때는 11번, 없을 때는 **27번 중 6번**이었습니다.

한 사람의 지난 세션으로 재고 모델이 채점했으며, 2026년 12월의 시험판에서 나온 값입니다. 필요 없는 메모도 아직 나옵니다. 0.2.2에서는 271개 중 73개였습니다. 모든 숫자와 효과가 없던 시도는 [docs/DESIGN.md](docs/DESIGN.md)(영어)에 있습니다.

## 드는 비용과 밖으로 나가는 것

- **비용:** API 키도, 따로 내는 돈도 없습니다. 내 Claude 요금제를 씁니다. 짧은 Sonnet 호출이 명령 100번에 4~12번, 메시지 100번에 16번쯤(API 가격으로 한 번에 약 $0.01), 읽은 대화 12,000자마다 약 $0.07, 배울 것이 나오면 약 $0.10입니다. [전체 호출](docs/GUIDE.ko.md#드는-비용)
- **개인정보:** 메모와 검색 색인은 내 컴퓨터의 파일입니다. 대화와 메모의 일부는 평소 작업처럼 내 요금제의 Claude로 갑니다. 만든 사람에게 보내는 것은 없습니다. OpenRouter는 거기 있는 모델을 직접 골랐을 때만 씁니다.
- **내 파일:** 전역 `CLAUDE.md`는 고치지 않고, 프로젝트의 `CLAUDE.md`는 한 줄마다 먼저 물어봅니다. Claude Code의 프로젝트 메모리에는 스스로 덧붙입니다. [알아서 바꾸는 것](docs/GUIDE.ko.md#알아서-바꾸는-것)

## 알려진 한계

- 무언가를 바꿀 수 있는 명령 앞에서는, Sonnet이 8초 안에 이대로 실행하면 안 된다고 답할 때만 명령을 한 번 멈추고 Claude가 메모를 먼저 읽게 합니다. 아니면 명령은 그대로 실행되고, 메모가 그 뒤에 나올 수도 있습니다. MCP로 메시지를 보내는 것 같은 다른 도구는 멈추지 않습니다.
- macOS와 Linux에서 시험했습니다. Windows용 길은 있지만 아직 써 본 사람이 없습니다.
- 기준 숫자는 한국어와 영어 작업으로 정했습니다. 다른 언어도 같은 규칙으로 돌지만 재 보지는 않았습니다.
- 메모는 그 날짜에 맞았던 말입니다. 뒤에서 적는 일꾼은 코드와 맞춰 보지 않습니다.

## 더 보기

[사용 안내](docs/GUIDE.ko.md): 설정, 메모 고치기와 지우기, 팀과 함께 쓰기, [scribe](https://github.com/hyunjae-labs/scribe)와 [lore](https://github.com/hyunjae-labs/lore)에서 옮겨 오기 · [무엇을 어디에 저장하나(영어)](docs/DATA.md) · [참여하기(영어)](CONTRIBUTING.md)

함께 있는 도구: `npx repeat-offender`는 지난 대화에서 [Claude가 같은 실수를 몇 번 되풀이했는지 셉니다](repeat-offender/README.ko.md). 플러그인 없이도 돌아갑니다.

필요 없는 메모가 나왔거나 필요할 때 안 나왔다면 [알려 주세요](https://github.com/hyunjae-labs/oh-my-mem/issues/new?template=note.yml). 한국어로 써도 됩니다. 다른 사람의 작업이 있어야 나아지는 부분입니다.

[hyunjae-labs](https://github.com/hyunjae-labs)가 만듭니다. 이름이 비슷한 다른 프로젝트와는 관계가 없습니다. MIT 라이선스입니다.
