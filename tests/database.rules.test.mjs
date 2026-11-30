// tests/database.rules.test.mjs
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from "@firebase/rules-unit-testing";
import { get, ref, serverTimestamp, set, update } from "firebase/database";

const PROJECT_ID = "hambaksanta-merrycri";
const OWNER_UID = "owner";
const WRITER_UID = "writer";
const STRANGER_UID = "stranger";

let testEnv;

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    database: {
      rules: readFileSync("database.rules.json", "utf8"),
    },
  });
});

beforeEach(async () => {
  await testEnv.clearDatabase();
  await seedBaseData(Date.now() + 60_000);
});

after(async () => {
  await testEnv.cleanup();
});

test("주인은 openAt 전 편지를 읽을 수 없다", async () => {
  const ownerDb = testEnv.authenticatedContext(OWNER_UID).database();
  await assertFails(get(ref(ownerDb, `letters/${OWNER_UID}`)));
});

test("주인은 openAt 이후 편지를 읽을 수 있다", async () => {
  await setOpenAt(Date.now() - 1_000);
  const ownerDb = testEnv.authenticatedContext(OWNER_UID).database();
  const snapshot = await assertSucceeds(get(ref(ownerDb, `letters/${OWNER_UID}`)));
  assert.equal(snapshot.child("letter-01").child("content").val(), "메리 크리스마스!");
});

test("작성자는 openAt 이후에도 주인의 편지를 읽을 수 없다", async () => {
  await setOpenAt(Date.now() - 1_000);
  const writerDb = testEnv.authenticatedContext(WRITER_UID).database();
  await assertFails(get(ref(writerDb, `letters/${OWNER_UID}`)));
});

test("6자리 친구 코드는 본인만 선점하고 중복 사용할 수 없다", async () => {
  const ownerDb = testEnv.authenticatedContext(OWNER_UID).database();
  const writerDb = testEnv.authenticatedContext(WRITER_UID).database();
  const codePath = "friendCodes/ABC123";

  await assertSucceeds(set(ref(ownerDb, codePath), OWNER_UID));
  await assertFails(set(ref(writerDb, codePath), WRITER_UID));
  await assertFails(set(ref(writerDb, "friendCodes/WRONG1"), OWNER_UID));
  await assertSucceeds(set(ref(ownerDb, codePath), null));
});

test("장식과 편지는 한 번에 저장되고 같은 발신자는 같은 날 두 번 쓸 수 없다", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const adminDb = context.database();
    await set(ref(adminDb, `ornaments/${OWNER_UID}/${WRITER_UID}`), null);
    await set(ref(adminDb, `letters/${OWNER_UID}`), null);
  });

  const writerDb = testEnv.authenticatedContext(WRITER_UID).database();
  await assertSucceeds(update(ref(writerDb), {
    [`ornaments/${OWNER_UID}/${WRITER_UID}`]: {
      type: "bauble",
      slot: 0,
      createdAt: serverTimestamp(),
    },
    [`letters/${OWNER_UID}/letter-new-01`]: {
      senderUid: WRITER_UID,
      senderNickname: "눈송이",
      content: "첫 편지",
      ornamentType: "bauble",
      createdAt: serverTimestamp(),
      opened: false,
    },
  }));

  await assertFails(set(ref(writerDb, `letters/${OWNER_UID}/letter-new-02`), {
    senderUid: WRITER_UID,
    senderNickname: "눈송이",
    content: "두 번째 편지",
    ornamentType: "star",
    createdAt: serverTimestamp(),
    opened: false,
  }));
});

test("편지에 쓴 사람이 고른 글씨체·엽서를 함께 저장할 수 있고, 정해진 값만 받는다", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const adminDb = context.database();
    await set(ref(adminDb, `ornaments/${OWNER_UID}/${WRITER_UID}`), null);
    await set(ref(adminDb, `letters/${OWNER_UID}`), null);
  });

  const writerDb = testEnv.authenticatedContext(WRITER_UID).database();
  const letter = (font, postcard) => ({
    [`ornaments/${OWNER_UID}/${WRITER_UID}`]: { type: "star", slot: 0, createdAt: serverTimestamp() },
    [`letters/${OWNER_UID}/letter-deco-01`]: {
      senderUid: WRITER_UID,
      senderNickname: "눈송이",
      content: "엽서 편지",
      ornamentType: "star",
      createdAt: serverTimestamp(),
      opened: false,
      font,
      postcard,
    },
  });

  await assertFails(update(ref(writerDb), letter("comic", "sky")));
  await assertFails(update(ref(writerDb), letter("dujun", "neon")));
  await assertSucceeds(update(ref(writerDb), letter("dujun", "sky")));
});

test("공개일 이후 수신자만 opened를 false에서 true로 바꿀 수 있다", async () => {
  await setOpenAt(Date.now() - 1_000);
  const ownerDb = testEnv.authenticatedContext(OWNER_UID).database();
  const writerDb = testEnv.authenticatedContext(WRITER_UID).database();
  const openedPath = `letters/${OWNER_UID}/letter-01/opened`;

  await assertFails(set(ref(writerDb, openedPath), true));
  await assertSucceeds(set(ref(ownerDb, openedPath), true));
  await assertFails(set(ref(ownerDb, openedPath), false));
});

test("어제 편지를 쓴 친구는 오늘 장식과 함께 한 통 더 쓸 수 있고, 장식 없이 편지만은 안 된다", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await set(ref(context.database(), `ornaments/${OWNER_UID}/${WRITER_UID}/createdAt`), Date.now() - 86_400_000);
  });

  const writerDb = testEnv.authenticatedContext(WRITER_UID).database();
  const letter = () => ({
    senderUid: WRITER_UID,
    senderNickname: "눈송이",
    content: "둘째 날 편지",
    ornamentType: "star",
    createdAt: serverTimestamp(),
    opened: false,
  });

  await assertFails(set(ref(writerDb, `letters/${OWNER_UID}/letter-day2-alone`), letter()));
  await assertSucceeds(update(ref(writerDb), {
    [`ornaments/${OWNER_UID}/${WRITER_UID}`]: { type: "star", slot: 0, createdAt: serverTimestamp() },
    [`letters/${OWNER_UID}/letter-day2`]: letter(),
  }));
  await assertFails(update(ref(writerDb), {
    [`ornaments/${OWNER_UID}/${WRITER_UID}`]: { type: "gift", slot: 0, createdAt: serverTimestamp() },
    [`letters/${OWNER_UID}/letter-day2-again`]: letter(),
  }));
});

test("내 트리에서는 편지 없이도 내 최고점을 저장할 수 있다", async () => {
  const ownerDb = testEnv.authenticatedContext(OWNER_UID).database();
  const writerDb = testEnv.authenticatedContext(WRITER_UID).database();
  const scorePath = `scores/${OWNER_UID}/${OWNER_UID}`;
  const score = (best) => ({ nickname: "트리 주인", best, updatedAt: serverTimestamp() });

  await assertSucceeds(set(ref(ownerDb, scorePath), score(100)));
  await assertFails(set(ref(ownerDb, scorePath), score(90)));
  await assertFails(set(ref(ownerDb, scorePath), score(100)));
  await assertSucceeds(set(ref(ownerDb, scorePath), score(120)));
  await assertFails(set(ref(ownerDb, scorePath), null));
  await assertFails(set(ref(writerDb, scorePath), score(150)));
  const saved = await assertSucceeds(get(ref(ownerDb, scorePath)));
  assert.equal(saved.child("best").val(), 120);
});

test("친구 트리에서는 편지 작성자만 더 높은 최고점을 저장할 수 있다", async () => {
  const writerDb = testEnv.authenticatedContext(WRITER_UID).database();
  const strangerDb = testEnv.authenticatedContext(STRANGER_UID).database();
  const scorePath = `scores/${OWNER_UID}/${WRITER_UID}`;

  await assertSucceeds(set(ref(writerDb, scorePath), {
    nickname: "눈송이",
    best: 100,
    updatedAt: serverTimestamp(),
  }));
  await assertFails(set(ref(writerDb, scorePath), {
    nickname: "눈송이",
    best: 90,
    updatedAt: serverTimestamp(),
  }));
  await assertFails(set(ref(strangerDb, `scores/${OWNER_UID}/${STRANGER_UID}`), {
    nickname: "모르는 사람",
    best: 200,
    updatedAt: serverTimestamp(),
  }));
  await assertSucceeds(set(ref(writerDb, scorePath), {
    nickname: "눈송이",
    best: 150,
    updatedAt: serverTimestamp(),
  }));
});

test("트리 삭제: 내 프로필과 함께 지울 때만 내 트리·편지·점수·친구를 한 번에 지울 수 있다", async () => {
  const ownerDb = testEnv.authenticatedContext(OWNER_UID).database();
  const writerDb = testEnv.authenticatedContext(WRITER_UID).database();
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const adminDb = context.database();
    await set(ref(adminDb, "friendCodes/OWNER1"), OWNER_UID);
    await set(ref(adminDb, `scores/${OWNER_UID}/${WRITER_UID}`), { nickname: "눈송이", best: 80, updatedAt: Date.now() });
  });
  const wipe = {
    [`users/${OWNER_UID}`]: null,
    "friendCodes/OWNER1": null,
    [`ornaments/${OWNER_UID}`]: null,
    [`letters/${OWNER_UID}`]: null,
    [`scores/${OWNER_UID}`]: null,
    [`friends/${OWNER_UID}`]: null,
    [`friends/${WRITER_UID}/${OWNER_UID}`]: null,
  };

  // 프로필은 그대로 두고 일부만 지우는 건 안 된다 (점수·장식만 몰래 지우기 방지)
  await assertFails(set(ref(ownerDb, `scores/${OWNER_UID}`), null));
  await assertFails(set(ref(ownerDb, `ornaments/${OWNER_UID}`), null));
  await assertFails(set(ref(ownerDb, `friends/${WRITER_UID}/${OWNER_UID}`), null));
  // 남의 트리는 지울 수 없다
  await assertFails(update(ref(writerDb), wipe));

  await assertSucceeds(update(ref(ownerDb), wipe));
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const snapshot = await get(ref(context.database()));
    assert.equal(snapshot.child(`users/${OWNER_UID}`).exists(), false);
    assert.equal(snapshot.child(`ornaments/${OWNER_UID}`).exists(), false);
    assert.equal(snapshot.child(`letters/${OWNER_UID}`).exists(), false);
    assert.equal(snapshot.child(`friends/${WRITER_UID}/${OWNER_UID}`).exists(), false);
    assert.equal(snapshot.child(`users/${WRITER_UID}`).exists(), true);
  });
});

test("편지 한 통마다 장식 기록(ornamentLog)은 새 편지와 한 번에, 보낸 사람 본인만 남길 수 있다", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const adminDb = context.database();
    await set(ref(adminDb, `ornaments/${OWNER_UID}/${WRITER_UID}`), null);
  });
  const writerDb = testEnv.authenticatedContext(WRITER_UID).database();
  const strangerDb = testEnv.authenticatedContext(STRANGER_UID).database();
  const newLetter = (id, type = "star") => ({
    [`ornaments/${OWNER_UID}/${WRITER_UID}`]: { type, slot: 0, createdAt: serverTimestamp() },
    [`letters/${OWNER_UID}/${id}`]: {
      senderUid: WRITER_UID,
      senderNickname: "눈송이",
      content: "오늘의 편지",
      ornamentType: type,
      createdAt: serverTimestamp(),
      opened: false,
    },
  });
  const log = (type = "star", writerUid = WRITER_UID) => ({ writerUid, type, createdAt: serverTimestamp() });

  // 편지 없이 기록만, 남의 이름으로, 편지와 다른 장식으로는 안 된다
  await assertFails(set(ref(writerDb, `ornamentLog/${OWNER_UID}/lonely`), log()));
  await assertFails(update(ref(writerDb), { ...newLetter("letter-log-x"), [`ornamentLog/${OWNER_UID}/letter-log-x`]: log("star", STRANGER_UID) }));
  await assertFails(update(ref(writerDb), { ...newLetter("letter-log-y"), [`ornamentLog/${OWNER_UID}/letter-log-y`]: log("bell") }));
  // 이미 있는 편지(letter-01)에 뒤늦게 기록을 붙일 수도 없다
  await assertFails(set(ref(writerDb, `ornamentLog/${OWNER_UID}/letter-01`), log("bauble")));

  // 새 편지와 함께면 된다. 로그인한 누구나 읽을 수 있다(편지 내용은 없음)
  await assertSucceeds(update(ref(writerDb), { ...newLetter("letter-log-1"), [`ornamentLog/${OWNER_UID}/letter-log-1`]: log() }));
  const saved = await assertSucceeds(get(ref(strangerDb, `ornamentLog/${OWNER_UID}`)));
  assert.equal(saved.child("letter-log-1").child("type").val(), "star");
  // 한 번 남긴 기록은 바꿀 수 없다
  await assertFails(set(ref(writerDb, `ornamentLog/${OWNER_UID}/letter-log-1`), log("star")));
});

test("트리 삭제 때 편지별 장식 기록도 프로필과 함께만 지울 수 있다", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await set(ref(context.database(), `ornamentLog/${OWNER_UID}/letter-01`), { writerUid: WRITER_UID, type: "bauble", createdAt: Date.now() });
  });
  const ownerDb = testEnv.authenticatedContext(OWNER_UID).database();
  await assertFails(set(ref(ownerDb, `ornamentLog/${OWNER_UID}`), null));
  await assertSucceeds(update(ref(ownerDb), {
    [`users/${OWNER_UID}`]: null,
    [`ornamentLog/${OWNER_UID}`]: null,
  }));
});

async function seedBaseData(openAt) {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await set(ref(context.database()), {
      users: {
        [OWNER_UID]: {
          nickname: "트리 주인",
          friendCode: "OWNER1",
          createdAt: Date.now(),
        },
        [WRITER_UID]: {
          nickname: "눈송이",
          friendCode: "WRITE1",
          createdAt: Date.now(),
        },
        [STRANGER_UID]: {
          nickname: "모르는 사람",
          friendCode: "STRAN1",
          createdAt: Date.now(),
        },
      },
      friends: {
        [OWNER_UID]: { [WRITER_UID]: Date.now() },
        [WRITER_UID]: { [OWNER_UID]: Date.now() },
      },
      ornaments: {
        [OWNER_UID]: {
          [WRITER_UID]: {
            type: "bauble",
            slot: 0,
            createdAt: Date.now(),
          },
        },
      },
      letters: {
        [OWNER_UID]: {
          "letter-01": {
            senderUid: WRITER_UID,
            senderNickname: "눈송이",
            content: "메리 크리스마스!",
            ornamentType: "bauble",
            createdAt: Date.now(),
            opened: false,
          },
        },
      },
      config: { openAt },
    });
  });
}

async function setOpenAt(openAt) {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await set(ref(context.database(), "config/openAt"), openAt);
  });
}
