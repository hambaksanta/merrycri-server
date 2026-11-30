# 함박산타 - 프로젝트 메리크리 · v2 Firebase 데이터 구조

- 기준: 클라이언트 저장소 `docs/AI_PROMPT.md`의 v2 Realtime Database 구조
- 보안 규칙: [`database.rules.json`](../database.rules.json)
- 예시 데이터: [`seed/seed.json`](../seed/seed.json)
- 클라이언트 모델을 바꿀 때는 이 문서와 `data/model/`을 세 명이 합의한 뒤 함께 수정한다.

서버는 Firebase Authentication의 익명 로그인과 Realtime Database만 사용한다. Cloud Functions와 FCM은 사용하지 않는다.
시간 값은 밀리초이며 쓰기는 `ServerValue.TIMESTAMP`, 읽기는 `.info/serverTimeOffset`으로 보정한다.

## 전체 구조

```json
{
  "users": {
    "{uid}": {
      "nickname": "눈송이",
      "friendCode": "MERRY1",
      "createdAt": 0
    }
  },
  "friendCodes": {
    "MERRY1": "{uid}"
  },
  "friends": {
    "{uid}": {
      "{friendUid}": 0
    }
  },
  "ornaments": {
    "{ownerUid}": {
      "{writerUid}": {
        "type": "bauble",
        "slot": 0,
        "createdAt": 0
      }
    }
  },
  "letters": {
    "{recipientUid}": {
      "{letterId}": {
        "senderUid": "{uid}",
        "senderNickname": "눈송이",
        "content": "메리 크리스마스!",
        "ornamentType": "bauble",
        "createdAt": 0,
        "opened": false
      }
    }
  },
  "scores": {
    "{ownerUid}": {
      "{writerUid}": {
        "nickname": "눈송이",
        "best": 120,
        "updatedAt": 0
      }
    }
  },
  "config": {
    "openAt": 1798124400000
  }
}
```

`config/openAt`의 예시 값 `1798124400000`은 2026-12-25 00:00 KST다.

## 경로별 규칙

| 경로 | 용도 | 읽기 | 쓰기 |
| --- | --- | --- | --- |
| `users/{uid}` | 닉네임·친구 코드 | 로그인 사용자 | 본인만. `friendCode`, `createdAt`은 생성 후 변경 불가 |
| `friendCodes/{code}` | 6자리 코드로 uid 찾기 | 로그인 사용자 | 빈 코드는 본인이 선점, 생성 실패 시 본인 예약만 삭제 |
| `friends/{uid}/{friendUid}` | 친구가 된 서버 시각 | 본인의 친구 목록만 | 두 사용자 중 한 명이 최초 1회 |
| `ornaments/{ownerUid}/{writerUid}` | 트리에 달린 장식 | 로그인 사용자 | 친구인 작성자 본인이 1회 |
| `ornamentLog/{ownerUid}/{letterId}` | 편지 한 통마다 장식 하나 (`writerUid`, `type`, `createdAt`). 트리 단계·단계별 앨범 | 로그인 사용자 | 새 편지와 같은 업데이트에서 보낸 사람 본인이 1회. 장식 종류는 편지의 `ornamentType`과 같아야 함 |
| `letters/{recipientUid}/{letterId}` | 비공개 편지 | 수신자이며 `now >= config/openAt`일 때만 | 친구인 발신자 본인이 1회, 1~300자. 공개 후 수신자는 `opened`만 변경 |
| `scores/{ownerUid}/{writerUid}` | 해당 트리의 벽돌깨기 최고점 | 로그인 사용자 | 자신의 점수만. 내 트리는 편지 조건 없이, 친구 트리는 편지를 보낸 경우에만. 기존 최고점보다 높을 때 갱신 |
| `config/openAt` | 편지 공개 시각 | 로그인 사용자 | 앱에서는 쓰기 불가. 발표 시 Firebase 콘솔에서 변경 |

트리 삭제(설정 화면)일 때만 위 표와 별도로 삭제가 허용된다. 같은 다중 경로 업데이트에서 `users/{내 uid}`도 함께 지울 때만
`ornaments/{내 uid}`, `letters/{내 uid}`, `scores/{내 uid}`, `friends/{내 uid}`, `friends/{친구 uid}/{내 uid}`를 지울 수 있다.
점수만 따로 지워 최고점을 낮추는 식의 삭제는 여전히 막힌다.

## 클라이언트 구현 약속

### 회원 생성과 친구 코드

1. 익명 로그인으로 `uid`를 얻는다.
2. 중복되지 않은 6자리 코드를 만든다.
3. `friendCodes/{code}`를 트랜잭션으로 선점한다. 이미 존재하면 다른 코드를 생성한다.
4. 선점에 성공하면 `users/{uid}`를 저장한다. 사용자 저장이 실패하면 본인이 선점한 코드를 삭제한다.

### 친구 추가

코드로 `friendUid`를 찾은 뒤 다음 두 경로를 `updateChildren()`으로 한 번에 저장한다.

```text
friends/{uid}/{friendUid}: ServerValue.TIMESTAMP
friends/{friendUid}/{uid}: ServerValue.TIMESTAMP
```

### 편지별 장식 기록과 트리 단계

- `ornaments/{ownerUid}/{writerUid}`는 친구당 하나(마지막 편지)라서, 같은 친구가 매일 써도 장식이 늘지 않는다.
  그래서 편지 한 통마다 `ornamentLog/{ownerUid}/{letterId}`를 편지·장식과 같은 `updateChildren()`으로 함께 저장한다.
- 트리 단계와 단계별 앨범은 `ornamentLog`의 개수·도착 순서로 정한다. 단계마다 달리는 편지 수: Lv1 3 · Lv2 5 · Lv3 8 · Lv4 12 · Lv5 15
  (단계 시작 0 / 3 / 8 / 16 / 28통). 지금 트리가 꽉 차면 다음 단계로 자라고, 지난 단계 트리는 그때 달린 편지 그대로 남는다.
- 이 경로가 생기기 전에 보낸 편지는 `ornaments`에 친구당 마지막 한 통만 남아 있으므로, 앱은 `ornamentLog`에 없는 `ornaments`를 한 통으로 더해 센다.
- 편지 내용은 여전히 `letters`에만 있고 12/25 전에는 주인도 못 읽는다. `ornamentLog`에는 장식 종류·보낸 사람·시각만 있다.
- 트리 삭제 때는 `ornamentLog/{내 uid}`도 같은 방식(프로필과 함께)으로 지운다.

### 트리 삭제

설정 화면의 트리 삭제는 다음 경로를 `updateChildren()` 한 번에 `null`로 만든다. 친구 트리에 남긴 내 장식·편지·점수는 그대로 둔다.

```text
users/{uid}, friendCodes/{내 코드}
ornaments/{uid}, letters/{uid}, scores/{uid}, ornamentLog/{uid}
friends/{uid}, friends/{각 친구 uid}/{uid}
```

### 장식과 편지

- 장식 타입: `bauble`, `star`, `cane`, `snow`, `gift`, `bell`
- 장식 슬롯: `0..14`
- 편지는 `push()`로 만든 `letterId`를 키로 저장한다.
- 편지에는 `senderUid`, `senderNickname`, `content`, `ornamentType`, `createdAt`, `opened`를 저장한다.
- 편지와 `ornaments/{recipientUid}/{senderUid}`를 다중 경로 업데이트로 함께 저장한다.
- `ornaments`는 작성자 uid가 키라서 친구당 하나(마지막 편지)만 남는다. 하루 한 통 제한과 게임 자격에 쓴다. 편지 한 통마다의 장식은 `ornamentLog`.
- 받은 편지 수는 `ornamentLog/{ownerUid}`의 자식 개수다 (예전 편지는 아래 '편지별 장식 기록' 참고).
- 트리 단계 기준은 클라이언트 상수 한 곳(TreeArt.CAPACITY)에서 관리한다: 단계 시작 `0`, `3`, `8`, `16`, `28`통.

### 편지 열람

- 주인 외 사용자는 날짜와 관계없이 편지 내용을 읽을 수 없다.
- 주인도 서버 시간 `now`가 `config/openAt`보다 빠르면 읽을 수 없다.
- 앱의 디버그 시연은 `config/openAt`을 Firebase 콘솔에서 현재보다 과거로 바꿔 확인한다.

### 점수

- 내 트리에서는 `scores/{내 uid}/{내 uid}`에 연습 점수를 저장할 수 있다.
- 친구 트리에서는 `ornaments/{ownerUid}/{writerUid}`가 있는 작성자만 자신의 점수를 저장할 수 있다.
- `best`가 기존 값보다 클 때만 갱신된다.
- 리더보드는 `scores/{ownerUid}`를 `orderByChild("best")`로 조회한다.

## 공개 함수 변경 시 주의

클라이언트 `MerryRepository`의 공개 함수와 `data/model/` 타입은 A·C가 함께 사용한다. 이름이나 반환형을 바꾸기 전에 팀에 변경점을 공유한다.
