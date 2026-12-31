# repeat-offender

[English](README.md)

**내 Claude는 같은 실수를 몇 번이나 또 했을까?**

```
npx repeat-offender
```

명령 한 줄이면 됩니다. 컴퓨터에 이미 있는 Claude Code 대화를 읽고 횟수와 목록, 그리고 아래 같은 그림 한 장을 보여 줍니다.

![주황색 죄수복을 입은 컴퓨터가 되풀이한 실수의 횟수가 적힌 팻말을 들고 있고, 옆에 실수 목록이 있음](https://raw.githubusercontent.com/hyunjae-labs/oh-my-mem/main/repeat-offender/example.png)

<sub>위 그림은 지어낸 대화로 만들었습니다.</sub>

**컴퓨터 밖으로 나가는 것이 없습니다.** 업로드도, AI 호출도, 딸려 오는 패키지도 없습니다. 그림에는 숫자와 날짜, `sed`처럼 널리 알려진 프로그램 이름, [charges.mjs](lib/charges.mjs)에 정해 둔 문장만 들어갑니다. 명령과 경로, 프로젝트 이름은 내 터미널에만 보입니다.

## 세는 기준

**이 대화를 시작하기 전에 다른 대화에서 이미 한 실수**를 또 했을 때만 셉니다.

- 처음 한 번은 세지 않습니다.
- 한 대화에서 열 번 되풀이해도 한 번으로 셉니다.
- 똑같아야 셉니다. 없는 같은 명령, 같은 프로그램에 지어낸 같은 옵션, 없는 같은 경로처럼요.
- [목록](lib/charges.mjs)에 있는 종류만 셉니다.

시험·빌드·타입 검사 실패, 쓰고 있는 코드의 버그, 파일이 있는지 보는 `ls`, 사용자나 권한 규칙이 막은 것, 이어 가거나 갈라진 대화에 복사된 옛 메시지는 세지 않습니다. 명령이 숨긴 오류(`|| true`, `| tail`)는 보이지 않으므로 실제 횟수는 이보다 많을 가능성이 큽니다.

센 것을 날짜와 명령까지 하나씩 보려면:

```
npx repeat-offender --why
```

다른 옵션은 `npx repeat-offender --help`에 있습니다. Node.js 18 이상이 필요합니다. Claude Code는 설정(`cleanupPeriodDays`)을 바꾸지 않으면 30일이 지난 대화를 지우므로, 대개는 최근 한 달의 횟수입니다.

## 왜 되풀이할까

새 대화는 늘 처음부터 시작합니다. [oh-my-mem](https://github.com/hyunjae-labs/oh-my-mem)은 Claude Code의 기억입니다. 대화에서 알게 된 것을 적어 두었다가, 일하는 중에 맞는 메모를 Claude에게 보여 줍니다.

MIT 라이선스. [hyunjae-labs](https://github.com/hyunjae-labs)가 만들었고 Anthropic과는 관계없습니다.
