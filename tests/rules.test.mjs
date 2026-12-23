// DB 규칙 시험. 실제 DB가 아니라 로컬 에뮬레이터(127.0.0.1:9000)에서만 돈다.
// 실행: npx firebase-tools emulators:exec --only database --project demo-vote "node tests/rules.test.mjs"
const NS = process.env.VOTE_NS || "demo-vote-default-rtdb";
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const token = (uid, provider) => `${b64({ alg: "none", typ: "JWT" })}.${b64({
  sub: uid, user_id: uid, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600,
  aud: "demo-vote", iss: "https://securetoken.google.com/demo-vote", firebase: { sign_in_provider: provider, identities: {} },
})}.`;
const T = token("teacher1", "google.com"), T2 = token("teacher2", "google.com");
const S = token("stu1", "anonymous"), S2 = token("stu2", "anonymous");
const call = async (method, path, tok, body, q = "") => {
  const res = await fetch(`http://127.0.0.1:9000/${path}.json?ns=${NS}${tok ? `&auth=${tok}` : ""}${q}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  return { ok: res.ok, data: await res.json().catch(() => null) };
};
let failed = 0, n = 0;
const check = (name, got, want) => { n++; if (got !== want) { failed++; console.log(`FAIL ${name}: ${got} (기대 ${want})`); } };
const allow = async (name, p) => check(name, (await p).ok, true);
const deny = async (name, p) => check(name, (await p).ok, false);

const base = (extra = {}) => ({
  ownerUid: "teacher1", title: "t", desc: "d", voteLimit: 1, options: { o1: { label: "A", order: 0 }, o2: { label: "B", order: 1 } },
  anonymous: false, visibilityMode: "always", authMode: "open", expectedVoters: 0, manualClosed: false, createdAt: 1, updatedAt: 1, ...extra,
});
let seq = 0;
const room = async (extra) => {
  const pid = `room${Date.now().toString(36)}${seq++}`;
  await allow("방 만들기", call("PUT", `polls/${pid}`, T, base(extra)));
  return pid;
};
const now = { ".sv": "timestamp" }, inc = (k) => ({ ".sv": { increment: k } });
const ballotBody = (pid, { key, name, a = "o1", b, bid = `bid-${Date.now()}-${seq++}`, link = true }) => ({
  [`tx/${pid}`]: { bid, key },
  [`ballots/${pid}/${bid}`]: b ? { a, b } : { a },
  [`voters/${pid}/${key}`]: { at: now, ...(name ? { name } : {}), ...(link ? { bid } : {}) },
  [`counts/${pid}`]: inc(1),
});
const vote = (pid, tok, o) => call("PATCH", "", tok, ballotBody(pid, o));

async function ownership() {
  const pid = await room();
  await deny("익명 사용자의 방 만들기", call("PUT", "polls/hack1", S, base({ ownerUid: "stu1" })));
  await deny("남의 이름으로 방 만들기", call("PUT", "polls/hack2", T2, base()));
  for (const [who, tok] of [["비로그인", ""], ["학생", S], ["다른 교사", T2]]) {
    await deny(`${who} 제목 수정`, call("PATCH", `polls/${pid}`, tok, { title: "x" }));
    await deny(`${who} 방 삭제`, call("DELETE", `polls/${pid}`, tok));
    await deny(`${who} 주인 바꾸기`, call("PUT", `polls/${pid}/ownerUid`, tok, "stu1"));
    await deny(`${who} 전체 목록`, call("GET", "polls", tok));
    await deny(`${who} 전체 DB`, call("GET", "", tok));
    await deny(`${who} 명단 읽기`, call("GET", `rosters/${pid}`, tok));
    await deny(`${who} 투표자 읽기`, call("GET", `voters/${pid}`, tok));
    await deny(`${who} 투표 비우기`, call("DELETE", `ballots/${pid}`, tok));
    await deny(`${who} 인원수 조작`, call("PUT", `counts/${pid}`, tok, 99));
    await deny(`${who} 인원수 +1`, call("PUT", `counts/${pid}`, tok, 1));
    await deny(`${who} tx 읽기`, call("GET", `tx/${pid}`, tok));
  }
  await deny("주인도 tx는 못 읽음", call("GET", `tx/${pid}`, T));
  await allow("학생이 방 설정 읽기", call("GET", `polls/${pid}`, S));
  await allow("주인 목록 조회", call("GET", "polls", T, undefined, `&orderBy="ownerUid"&equalTo="teacher1"`));
  await deny("남의 목록 조회", call("GET", "polls", T2, undefined, `&orderBy="ownerUid"&equalTo="teacher1"`));
  await allow("주인 제목 수정", call("PATCH", `polls/${pid}`, T, { title: "새 제목" }));
  await deny("모르는 항목 저장", call("PATCH", `polls/${pid}`, T, { evil: 1 }));
}
async function named() {
  const pid = await room();
  await allow("이름 투표", vote(pid, S, { key: "n_kim", name: "kim" }));
  await deny("같은 이름 재투표", vote(pid, S2, { key: "n_kim", name: "kim" }));
  await allow("같은 기기 다른 학생", vote(pid, S, { key: "n_lee", name: "lee", a: "o2" }));
  await deny("없는 보기", vote(pid, S, { key: "n_a", name: "a", a: "zzz" }));
  await deny("1표인데 2개 선택", vote(pid, S, { key: "n_a", name: "a", b: "o2" }));
  await deny("이름 없음", vote(pid, S, { key: "n_a" }));
  await deny("표 연결 누락", vote(pid, S, { key: "n_a", name: "a", link: false }));
  await deny("로그인 없이 투표", vote(pid, "", { key: "n_a", name: "a" }));
  const two = ballotBody(pid, { key: "n_b", name: "b" });
  await deny("한 번에 두 표", call("PATCH", "", S, { ...two, [`ballots/${pid}/extra-bid-1`]: { a: "o1" } }));
  await deny("인원수 2 증가", call("PATCH", "", S, { ...two, [`counts/${pid}`]: inc(2) }));
  const noCount = { ...two }; delete noCount[`counts/${pid}`];
  await deny("인원수 빼고 투표", call("PATCH", "", S, noCount));
  const noVoter = { ...two }; delete noVoter[`voters/${pid}/n_b`];
  await deny("투표자 빼고 투표", call("PATCH", "", S, noVoter));
  await deny("시각 조작", call("PATCH", "", S, { ...two, [`voters/${pid}/n_b`]: { at: 5, name: "b", bid: two[`tx/${pid}`].bid } }));
  const v = (await call("GET", `voters/${pid}`, T)).data;
  await deny("남의 표 고치기", call("PUT", `ballots/${pid}/${v.n_kim.bid}`, S, { a: "o2" }));
  await deny("남의 표 지우기", call("DELETE", `ballots/${pid}/${v.n_kim.bid}`, S));
  await deny("투표 여부로 표 추적", call("GET", `voters/${pid}/n_kim`, S));
  check("투표자 수", (await call("GET", `counts/${pid}`, S)).data, 2);
  await allow("주인이 한 명 삭제", call("PATCH", "", T, { [`voters/${pid}/n_kim`]: null, [`ballots/${pid}/${v.n_kim.bid}`]: null, [`counts/${pid}`]: inc(-1) }));
  await allow("삭제 뒤 재투표", vote(pid, S, { key: "n_kim", name: "kim" }));
  await allow("투표 비우기", call("PATCH", "", T, { [`voters/${pid}`]: null, [`ballots/${pid}`]: null, [`counts/${pid}`]: null, [`tx/${pid}`]: null }));
  const same = await Promise.all([S, S2, S, S2].map((t) => vote(pid, t, { key: "n_race", name: "race" })));
  check("동시 중복 투표는 하나만", same.filter((x) => x.ok).length, 1);
  const many = await Promise.all(Array.from({ length: 30 }, (_, i) => vote(pid, S, { key: `n_s${i}`, name: `s${i}` })));
  check("30명 동시 투표", many.filter((x) => x.ok).length, 30);
  check("30명 뒤 인원수", (await call("GET", `counts/${pid}`, S)).data, 31);
  check("표 수 = 인원수", Object.keys((await call("GET", `ballots/${pid}`, S)).data).length, 31);
  await allow("방 전체 삭제", call("PATCH", "", T, { [`polls/${pid}`]: null, [`rosters/${pid}`]: null, [`voters/${pid}`]: null, [`ballots/${pid}`]: null, [`counts/${pid}`]: null, [`tx/${pid}`]: null }));
  await deny("없는 방에 투표", vote(pid, S, { key: "n_z", name: "z" }));
}
async function anonymousAndRoster() {
  const open = await room({ anonymous: true, voteLimit: 2 });
  await deny("익명: 남의 기기 키", vote(open, S, { key: "u_stu2", link: false }));
  await deny("익명: 이름 키", vote(open, S, { key: "n_x", link: false }));
  await deny("익명: 표 연결 저장", vote(open, S, { key: "u_stu1" }));
  await deny("같은 보기 두 번", vote(open, S, { key: "u_stu1", link: false, b: "o1" }));
  await allow("익명 2표", vote(open, S, { key: "u_stu1", link: false, b: "o2" }));
  await deny("익명 같은 기기 재투표", vote(open, S, { key: "u_stu1", link: false }));
  const pid = await room({ anonymous: true, authMode: "roster" });
  await allow("명단 저장", call("PUT", `rosters/${pid}`, T, { n_kim: { name: "kim", order: 0 } }));
  await deny("학생의 명단 추가", call("PUT", `rosters/${pid}/n_me`, S, { name: "me", order: 1 }));
  await deny("명단에 없는 이름", vote(pid, S, { key: "n_me", name: "me", link: false }));
  await deny("명단과 다른 이름", vote(pid, S, { key: "n_kim", name: "other", link: false }));
  await allow("익명+명단 투표", vote(pid, S, { key: "n_kim", name: "kim", link: false }));
  const v = (await call("GET", `voters/${pid}`, T)).data;
  check("익명: 교사에게도 표 연결 없음", "bid" in v.n_kim, false);
}
async function closing() {
  const manual = await room({ manualClosed: true });
  await deny("수동 마감 뒤 투표", vote(manual, S, { key: "n_a", name: "a" }));
  const past = await room({ visibilityMode: "deadline", deadlineAt: Date.now() - 1000 });
  await deny("시각 지난 뒤 투표", vote(past, S, { key: "n_a", name: "a" }));
  await allow("시각 지난 뒤 결과 공개", call("GET", `ballots/${past}`, S));
  const future = await room({ visibilityMode: "deadline", deadlineAt: Date.now() + 3600000 });
  await allow("시각 전 투표", vote(future, S, { key: "n_a", name: "a" }));
  await deny("시각 전 결과 비공개", call("GET", `ballots/${future}`, S));
  await allow("주인은 읽기 가능", call("GET", `ballots/${future}`, T));
  await allow("수동 마감", call("PATCH", `polls/${future}`, T, { manualClosed: true }));
  await allow("수동 마감 뒤 결과 공개", call("GET", `ballots/${future}`, S));
  const hidden = await room({ visibilityMode: "hidden", manualClosed: true });
  await deny("항상 숨김", call("GET", `ballots/${hidden}`, S));
  const show = await room({ visibilityMode: "announced" });
  await allow("발표 방식: 투표", vote(show, S, { key: "n_a", name: "a" }));
  await deny("발표 방식: 투표 중 비공개", call("GET", `ballots/${show}`, S));
  await allow("발표 방식: 마감", call("PATCH", `polls/${show}`, T, { manualClosed: true }));
  await deny("발표 방식: 마감했지만 발표 전", call("GET", `ballots/${show}`, S));
  await deny("학생이 발표 처리", call("PATCH", `polls/${show}`, S, { announced: true }));
  await allow("발표 처리", call("PATCH", `polls/${show}`, T, { announced: true }));
  await allow("발표 뒤 공개", call("GET", `ballots/${show}`, S));
  await allow("다시 열기", call("PATCH", `polls/${show}`, T, { manualClosed: false }));
  await deny("다시 열면 비공개", call("GET", `ballots/${show}`, S));
  const limit = await room({ expectedVoters: 2 });
  const r = await Promise.all(["a", "b", "c", "d"].map((x) => vote(limit, S, { key: `n_${x}`, name: x })));
  check("2명 자동마감", r.filter((x) => x.ok).length, 2);
}
await Promise.all([ownership(), named(), anonymousAndRoster(), closing()]);
console.log(failed ? `${failed}/${n} 실패` : `규칙 시험 ${n}개 모두 통과`);
process.exit(failed ? 1 : 0);
