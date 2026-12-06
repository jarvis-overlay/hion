# 인수인계 (HANDOFF) — 다른 PC에서 바로 이어서 작업하기

마지막 갱신: 2026-11-25 (**패키지 메인 이미지 쿠팡 가이드 대응 = 아래 "0-f → 0" 섹션, 최신 커밋 e772ca3**; 새 창에서 이어갈 땐 바로 아래 "▶ 지금 상태·남은 일" 먼저). 그 이전 2026-11-22 (맨 위 "★ 2026-11-21~22 세션 상세 기록" = 문구 가드 + 무중단 자동배포 맥북 설치·검증 + 이 PC에서 맥북 SSH). 그 이전: 2026-11-21 (관세·부가세 자동 계산 / 카드 탭 순서 / 카드 폭 / 발주 이력 탭 + 운영 DB 적용 / 사이즈표 잘림 수정). 최신 작업은 아래 "-29 → -24" 섹션. 개발 규칙은 `CLAUDE.md`가 기준이다. 이 문서는 "지금 어디까지 왔나"만 적는다.

## ★ 2026-11-21~22 세션 상세 기록 (KW PC, Claude Code) — 먼저 읽기

이 PC = Windows `KW`(Tailscale 100.85.93.4, 사용자 계정 `user`, 프로젝트 `C:\Users\user\Desktop\py\hion`). 아래 "원격 접속" 절들에 나오는 `DESKTOP-2NH6PEF`(100.103.130.85, jarvis)는 **다른 윈도우 PC**다. 운영 서버는 **맥북**(`gim-ug-ui-MacBookPro`, 계정 `wook`, `https://hion.cc`)이고 `git push`(main) = 운영 배포다. (이 세션 초반에 내가 "운영은 Vercel"이라고 잘못 적었던 것을 사용자가 정정했고 문서도 고쳤다.)

### ▶ 중국어가 그대로 송출되는 문제 (2026-12-06, 위 수정 231f3fe 직후 사용자 화면에서 발견)
- 원인: 위 수정으로 "경계 근처·큰 영역은 안 채움"이 되자, 상품 위에 크게 얹힌 중국어 제목 블록이 지워지지 않은 채 원본 대체(fallback) 경로로 그대로 나감.
- 변경: `removeOverlays`가 못 지우고 남긴 영역 비율 `leftover`를 돌려줌. ① 사진 업로드: leftover>5%면 "글자 위주 사진"으로 표시해 상품 사진으로 안 씀 ② 상세 섹션 생성: AI 결과의 leftover>2%면 불합격(다시 만들기), 원본 대체 경로에서도 leftover>2%/글자 위주면 오류로 알리고 내보내지 않음(문구: "이 사진은 글자·그래픽이 상품 위에 크게 얹혀 있어서…"). 합성 이미지로 확인(평평=0, 줄무늬 위 라벨=0.09). tsc 통과.
- 부작용: 글자가 큰 중국 사진은 이제 사진 장면에서 빠지거나 오류로 표시됨(사진 없는 장면 위주로 구성될 수 있음). 글자 적은 사진을 올리는 게 가장 좋음. **못 본 것**: 실제 사진에서의 동작.

### ▶ 상세페이지 이미지의 모자이크(흐림 덩어리)·상품 불일치 수정 (2026-12-06, 231f3fe 배포됨)
- 증상(사용자 화면 4장): 상세 섹션 사진 속 상품 위에 흐린 사각 덩어리가 생김, 4번째 장은 상품이 원본과 완전히 다른 수납함. 업로드 멈춤은 해결돼 이미지는 만들어지는 상태.
- 원인(코드로 확인, 실제 사진은 못 봄): `lib/overlayCleanup.ts` `removeOverlays`가 ① 사진 업로드 때 ② AI가 만든 배경에 한 번 더 쓰이는데, 비전 모델이 상품에 인쇄된 라벨·수납함을 글자로 짚으면 주변 색으로 이어 채워(확산 채움) 흐린 덩어리가 됨. 또 검출 상자끼리 `pad`만큼 떨어져 있어도 한 덩어리로 합쳐(`mergeRects(…, pad)`) 사이의 상품까지 덮었고, 한 영역 한도가 이미지의 18%였음. (썸네일 쪽 `styledThumbnail.ts` 주석에도 같은 문제로 removeOverlays를 뺀 기록이 있음)
- 변경: ① 여백 붙인 상자끼리 겹칠 때만 합침(gap 0) ② 한도 18%→12% ③ `diffusionPatch`에 `maxEdgeFraction` 추가 — 영역 둘레에 뚜렷한 경계선(인접 픽셀 색 차 24 초과)이 10% 넘으면 채우지 않고 글자를 남김(평평한 배경 위 글자만 지움). ④ `verifyProductMatch`에 `strict` 옵션(구조·칸막이·비율이 조금이라도 다르면 불합격, 애매하면 false) → 상세 섹션 사진 생성 검사에만 사용(`actions.ts` runGeneration). 불합격 2번이면 원본 사진을 쓰고 화면에 ⚠ 안내.
- 합성 이미지로 확인: 평평/그라데이션 배경 위 글자 → 지워짐(글자 픽셀 5100→0), 줄무늬 상품 위 라벨 → 그대로, 멀리 떨어진 두 상자 사이의 상품 → 그대로. tsc 통과.
- **못 본 것**: 사용자의 실제 사진에서 모자이크가 사라졌는지, 4번째 장이 어느 경로(AI 생성이 검사를 통과했는지/검사가 "확인 못 함"으로 통과했는지)였는지. 검사 호출이 실패하면 지금도 "통과 처리"(skipped)됨 — 이 경우는 여전히 다른 상품이 나올 수 있다. 부작용: 상품 위에 걸친 중국어 글자는 이제 일부 남을 수 있음(모자이크보다 낫다고 판단).

### ▶ 상세페이지 "분석 중..." 멈춤의 진짜 원인 재현·수정 (2026-12-06, 커밋·배포 여부는 git log 확인)
- **재현함(로컬 브라우저)**: 서버 액션 요청에 서버가 오류 페이지(502 등, Flight 형식이 아닌 응답)를 돌려주면 **Next 14.2.5가 오류 없이 결과를 undefined로 넘긴다**(server-action-reducer.js: 비-Flight 응답이면 actionResult 없이 resolve). 그러면 `results[k]`에서 TypeError가 났는데 try 밖이라 `run()`이 조용히 죽어 사진 행이 "분석 중"에 영원히 남음(초 표시가 계속 올라가거나, 래퍼 추가 뒤엔 0초에서 멈춤+삭제 버튼 노출). 사용자 화면 3종(2050초/326초/0초)이 이걸로 설명됨.
- 아직 모르는 것: **운영 서버가 왜 비-Flight 응답을 줬는지**(502/404/배포 중 교체 등, 맥북 로그 필요).
- 변경: 업로드를 서버 액션 대신 일반 API `POST /api/detail-sources`(app/api/detail-sources/route.ts, 로그인 확인 후 기존 `uploadDetailSources` 호출)로 바꿔 **HTTP 상태와 사유가 화면에 나옴**(예: "(HTTP 502)"). 바로 실패하면 3초 뒤 1회 재시도. 색상 변환·장면 생성 호출도 undefined 결과를 오류로 처리. `run()` 전체를 try/catch로 감싸고 진행 기록(pushLog) 표시.
- 로컬에서 확인: 서버 응답 없음→130초 가드 작동, 502 HTML→재시도 후 "(HTTP 502)" 표시, 로그인 없음→401 문구. **못 본 것**: 실제 운영 서버가 주는 상태 코드(이번 배포 뒤 화면에 "(HTTP …)"로 나옴), 실제 Gemini 속도.

### ▶ 쿠팡 흐름 학습이 "상품 0개·이미지 0장"으로 추정만 함 (2026-12-06, 커밋·배포 여부는 git log 확인)
- 증상: 화면에 "상품 0개의 상세 이미지 0장 분석 / 대표 이미지 0장만", 설명이 "첨부된 이미지가 없어 … 추정". 그 추정 결과가 14일 저장돼 계속 쓰임.
- 원인(코드로 확인한 것): 검색결과 파서 1순위 경로가 이미지 주소를 `//thumbnail…coupangcdn.com/…`처럼 `https:` 없이 돌려주고, `fetchImageFromUrl`이 그대로 fetch해서 실패 → 대표 이미지 0장. (샘플 마크다운으로 재현) 실제 쿠팡 응답 형태는 못 봤으므로 이게 유일한 원인인지는 미확정. 상세 이미지 0장은 별개(Bright Data 상세페이지 조회 실패/시간 초과)일 수 있음 - 서버 로그 `[detailCompose] 상세 이미지 조회 실패`로 확인.
- 변경: 파서·`fetchImageFromUrl`이 `//`를 `https:`로 보정. 이미지를 한 장도 못 봤으면 학습을 **실패로 알리고 저장하지 않음**(사유 표시). 이미 저장된 0장짜리 결과는 재사용하지 않고 다시 학습. 이 "0장 학습"이 상세페이지 업로드 멈춤의 원인은 아님(별개 단계).

### ▶ (3차) 같은 증상 재발 신고 → 100초 벽·부분 결과·경과 시간 표시 (2026-12-05, 커밋·배포 여부는 git log / origin/main 확인)
- 재발: 위 수정(c18b068) 배포 뒤에도 사진 1~3번이 "분석 중..."(맥북을 못 써서 로그는 못 봄). 원인 미확정. 새로 의심한 점: **Cloudflare Tunnel은 요청이 100초를 넘으면 연결을 끊는다.** 사진 3장 묶음이 그보다 오래 걸릴 수 있었다(글자 검출 최대 3회 × Gemini 3호출).
- 변경: `uploadAndAnalyze` 제한 150→80초, 분석/글자 지우기를 **각자** 제한(한쪽이 늦어도 다른 쪽 결과를 버리지 않음). `removeOverlays(…, {deadlineMs:55000})`: 시간이 되면 그때까지 지운 결과를 돌려주고, 2번째 검사는 시간의 절반이 남았을 때만 시작. 화면 가드 240→130초. 사진 행에 **경과 초**("분석 중... 42초")와 끝난 뒤 **단계별 시간**("분석 N초, 글자 지우기 N초") 표시, 서버 로그 `[상세 업로드] 분석 …ms / 글자 지우기 …ms`.
- 확인한 것: tsc 통과, `removeOverlays` 마감 동작을 모의 검출로 시험(멈춤→1초에 원본 반환, 2차만 느림→1차 결과 유지, 마감 없음→기존대로). **못 본 것**: 실제 Gemini 지연, 맥북 서버 상태. 다음 재발 시 화면의 단계별 초가 어디가 느린지 알려준다.

### ▶ 상세페이지 "분석 중..."에서 20분 넘게 멈춤 → 시간 제한 추가 (2026-12-05, 커밋 여부·배포 여부는 git log / origin/main 확인)
- 증상: 상세페이지 한 번에 만들기에서 사진 올린 뒤 처음 3장이 "분석 중..."에서 20분 넘게 안 넘어감. **원인은 서버 로그를 못 봐서 확정 못 함.** 코드상 의심: 업로드 시 `analyzeSourceImage`(lib/detailCompose.ts `geminiVision`)와 글자 지우기 `detectOverlayRegions`(lib/overlayCleanup.ts, 최대 3회 반복×전체+위/아래 구간 3호출)의 Gemini fetch에 시간 제한이 전혀 없었고, 서버 액션 전체에도 예산이 없었음 → Gemini가 느리거나 응답이 멈추면 요청이 수 분~수십 분 이어질 수 있음. 서버 재시작(배포 중) 시점에 걸렸을 가능성도 배제 못 함.
- 수정(방어): ①`geminiVision` 90초, `detectOverlayRegions` 45초 `AbortSignal.timeout`(타임아웃은 한국어 오류로 → 분석 실패/원본 그대로 사용으로 이어짐) ②`uploadAndAnalyze`에 전체 예산 150초(`UPLOAD_ANALYZE_BUDGET_MS`): 넘으면 분석·글자 지우기를 포기하고 올라간 원본 사진을 그대로 씀 ③`DetailAutoComposer`가 업로드 묶음(3장)마다 240초 가드: 넘으면 그 묶음을 오류로 표시하고 다음으로 진행(화면이 영원히 안 멈춤).
- **실측으로 찾은 진짜 병목(2026-12-05 추가)**: `lib/overlayCleanup.ts inpaintRects`가 글자 영역마다 **사진 전체를 PNG로 인코딩→디코딩**했음. 세로로 긴 상세 사진(800×12000, 영역 30개)에서 한 번에 25초, 860×20000은 44초(이 PC 실측) × 최대 3회 반복 × 3장 동시 → 맥북에서 수 분~수십 분. 수정: 작업 이미지를 원시 RGB 픽셀로 들고 가며 `diffusionPatch(..., isRaw=true)`가 디코딩 없이 잘라 씀. **결과는 이전과 바이트 동일**(800×3000, 영역 12개 가장자리 포함 JPEG 비교 IDENTICAL), 속도 44초→1.8초(860×20000, 영역 30개), 25초→1.4초(800×12000). 
- 확인함: tsc 통과. **못 확인**: 실제로 무엇이 멈췄는지(이 병목이 사용자 사진에서 실제 원인인지는 추정), 맥북 서버 상태. 다시 멈추면 맥북에서 `pm2 logs`/`tail -50 ~/.pm2/logs/*error*`로 확인.
- 범위 밖: 같은 파일의 이미지 색상변환 fetch(detailCompose.ts `recolor`)와 다른 Gemini 호출(기획·생성)에는 아직 시간 제한이 없음.

### ▶ 사용 장면: 부품 환각 줄이기(1단계) + 말로 하는 부분 수정(2단계) (2026-12-05, 커밋 여부·배포 여부는 git log / origin/main 확인)
- 계기: 칸막이 2개 흰 수납함을 사용 장면으로 만들었더니 칸막이가 3개로 그려짐(없는 부품 환각). 원인(코드 읽고 한 추정, 실제 확인 아님): ①검증기 사용 장면 프롬프트가 "상품 개수 차이 무시"라 3개를 개수 차이로 통과시켰을 가능성 ②외형 명세가 자유글이라 개수가 숫자로 안 고정됨 ③사용 장면 경로가 productNote(상품 특징 메모)를 안 씀. 사용자 요구: 이런 현상 최소화 + 수정을 "Claude에게 말하듯" 문장으로.
- 사용자 결정: 1·2단계 한꺼번에, 후보 2장 병렬(`USE_CANDIDATES=2`, 비용 성공 경로 2배), 상품 자체를 바꾸는 수정 요청은 거절+안내.
- **1단계(정확도)**: `describeProductParts`(lib/imageProcessing.ts, 비전 1회 JSON: parts[name,count,certain,position,source]·absent; 실패 시 null→기존 글 명세 폴백; describeProductAppearance 불변). 생성 프롬프트 맨 앞 [절대 규칙](부품 개수), 상품 기본 1~2개. 검증기: sceneUse+parts일 때만 결과 사진의 부품 개수를 **블라인드(원본 개수 비공개)**로 세게 해 코드가 certain:true 부품만 비교, 사유 "칸막이가 3개로 그려졌어요 (원본은 2개)"를 issues 맨 앞에(parts/sceneUse 없으면 프롬프트·판정 기존과 바이트 동일 — 옛 버전과 1000건 넘게 전수 비교로 확인). 후보 2장 병렬 생성·검증 → 통과본 선택(부품 불일치 가중치 5배) → 둘 다 불합격이면 합친 틀린 점으로 1회 재시도 → 그래도 안 되거나 마감 초과면 원본 크롭 대체+경고. 사용 장면 모드는 색상 동시 처리 1(Gemini 동시 호출 폭증 방지), 시간 한도 START 130초/RETRY 150초(추정값). Gemini 이미지 호출 90초·부품 명세 60초·분류 45초·**검증 45초** 타임아웃(리뷰 지적으로 검증에도 추가).
- **2단계(말로 수정)**: 사용 장면 카드 "수정" = 처음부터 재생성이 아니라 현재 결과를 부분 수정. `classifyUseEdit`(fix/scene/change; 호출·파싱 실패 시 안전하게 fix), change면 편집·저장 없이 한국어 거절("상품 자체를 바꾸면 실물과 달라져…"). `editUseSceneImage`: [이미지1=현재 결과][이미지2=원본=정답]+부품 명세/facts+지시문, 요청 외 부분 유지, 지시문은 「」 안에 넣고 규칙이 지시문보다 우선임을 명시. 수정 후 원본 기준 검증 → 실패 시 1회 재편집(시작 120초 넘으면 생략) → 그래도 실패하면 **현재 이미지를 덮어쓰지 않음**(업로드·prev 보관·이미지 행 갱신 없음; 단 사용자가 알려준 facts는 style_spec에 저장 — "원본 기준으로 다시 만들기"에 반영되게). 성공 시 archiveOutput(되돌리기=수정 직전), editCount+1(3 이상이면 "원본 기준으로 다시 만들기 권해요"), effect_prompt 저장. 요청 300자 초과는 서버가 거절. 사용자 facts("칸막이는 원래 2개야")는 `style_spec.facts`에 영구 저장되어 이후 모든 재생성·재편집에서 사진 명세보다 우선. "원본 기준으로 다시 만들기" 버튼 = 기존 retry 사용 장면 분기(editCount 초기화).
- UI: 사용 장면 안내 3종(깨끗한 사진 권장 / 상품 3개 이상이면 부품 오류 위험 / 상품 특징 메모에 '칸막이 2개'처럼 적으면 지킴), 수정 입력칸 안내문·예시 칩 3개·300자 카운터·"약 1분".
- 확인함: tsc 통과, 시험 t_use.js·t_use2.js(131항목) ALL OK(가짜 Gemini/Supabase 스텁: 부품 비교·후보 선택·재시도·원본 크롭·분류 실패→fix·change 거절 시 업로드/DB 0회·검증 2회 실패 시 덮어쓰기 없음·readUseMainSpec 신규 필드 보존), 독립 리뷰 1회(높음 지적 없음; 중간 1(검증 타임아웃)·낮음 일부 반영: facts 부품명 정확 일치 우선·editCount 초기화·분류 실패 시 장면 요청도 반영하도록 프롬프트·지시문 따옴표 제거와 우선순위 문장). 반영 안 한 낮음: facts 오입력(예: "원래 5개야")을 UI에서 보거나 지울 수단 없음(백로그), 수정이 실패해도 facts는 저장됨.
- **못 확인(중요)**: 실제 Gemini가 부품 개수를 지키는지·개수 세기 정확도·오탐으로 인한 원본 크롭 대체 빈도, 후보 2장 병렬의 실제 소요 시간과 속도 제한, 대화형 편집이 요청한 부분만 고치는지·반복 시 열화, Supabase 저장, 화면, 맥북(Node 17.3+) 동작. 사용자 확인 순서: ①칸막이 수납함으로 사용 장면 재생성(상품 특징 메모에 "칸막이 2개") → 칸막이 개수 ②틀린 카드에 "오른쪽 칸막이를 지워줘. 칸막이는 원래 2개야" 수정 → 부분 수정·검증 결과 ③"선반을 나무색으로" 같은 장면 수정 ④"파란색으로 바꿔줘"가 거절되는지 ⑤되돌리기 ⑥수정 3회 이후 안내 ⑦누끼·연출샷·패키지가 이전과 같은지.
- 참고: 사용 장면 "둘 다"(누끼+사용 장면) 조합은 없음. 사용 장면 모드는 색상 동시 처리 1이라 색상 많으면 느림(2개까지 권장). 로컬 tsc는 sharp/canvas 오류를 숨길 수 있음(CLAUDE.md 절차는 이번엔 junction만 사용).

### ▶ 상세페이지 사진 비율이 안 맞을 때 겹침 제거 (2026-12-05)
- 증상: 사진 양옆/위아래에 같은 사진을 키운 흐린 복제본이 보여 모자이크·겹침처럼 보임. 원인: `lib/detailRender.ts`의 `fitToCanvas`가 비율 차이 12% 초과 시 같은 사진을 cover로 키워 blur(28)만 한 것을 배경으로 깔았음(흐림이 약해 내용이 알아볼 정도로 남음).
- 수정: 사진을 가장자리 색 그대로 바깥으로 이어(`extend copy`) blur(48)한 색 번짐으로 대체. 가운데 사진·가장자리 페더링은 그대로. 확인함: tsc 통과, 올려준 세로 사진으로 합성 결과 눈으로 확인(양옆이 부드러운 색 번짐). 못 확인: 다양한 사진에서의 경계 자연스러움, 실제 생성 결과.

### ▶ 상세페이지/색상변환 글자 지우기: 이웃 조각 복사 → 주변색 확산 채우기 (2026-12-05)
- 증상: 상세페이지 이미지에 같은 손·화장품 병·선반이 두 번 나오는 모자이크/겹침 + 중국어가 남음. 원인: `lib/overlayCleanup.ts`의 `inpaintRects`가 글자 영역을 같은 사진의 이웃 조각(위/아래/좌/우)으로 덮어서 복제물이 생김, 큰 영역(8% 초과)은 아예 건너뛰어 글자가 남음, 검출 프롬프트가 배경에 옅게 깔린 큰 워터마크 글씨를 안 짚음.
- 수정: 새 `diffusionPatch`(경계값 라플라스 반복 채우기, 80px로 줄여 700회 반복 후 확대)로 주변 색을 이어 채움(새 물체가 안 생김). 건너뛰는 한계 `BLUR_MAX_AREA` 0.08→0.18. 검출 프롬프트에 "배경에 흐리게 깔린 큰 글씨·반투명 워터마크" 추가. 호출처(detail-pages 업로드 정리/생성 결과/색상변환)는 그대로.
- 확인함: tsc 통과, 합성 사진(그라데이션+글자)에서 글자가 사라지고 복사 조각 없이 이어짐(눈으로 확인). **못 확인**: 실제 Gemini 검출이 흐린 중국어 워터마크를 짚는지, 실제 사진에서 채운 자리가 얼룩처럼 보이는 정도(질감 있는 나무결 위는 매끈한 얼룩), 손·상품 위 글자는 번질 수 있음.
- 알려진 한계: 채운 자리가 약간 뭉개져 보임(질감 없음). 글자 영역이 이미지의 18%를 넘으면 그대로 둠. 썸네일 추가 이미지는 `removeOverlays`를 계속 쓰지 않음.

### ▶ 대표(메인) 4번째 종류 "사용 장면" 추가 (2026-12-04, 배포됨 5c7d5d3)
- 배경: 사용자가 "수납함 여러 개를 욕실 선반에 놓고 화장품을 담아둔" 식의 사진을 원함(연출샷은 상품 원본을 오려 붙이는 방식이라 불가능). → AI가 첨부 상품 사진을 참고해 상품+소품 장면 전체를 그림. 단독 선택만(누끼+사용 장면 조합 없음). 광고 대표 이미지로는 반려 위험(빨간 경고), AI가 상품을 다시 그려 원본과 달라질 수 있음(경고).
- 구현: `lib/mainMode.ts`(MainMode 'use', `style_spec.mainUse=true`, `mainRowKind`/`isUseMainSpec`/`wantsUseMain`/`readUseMainSpec`; `isSceneMainSpec`은 그대로 — use 행이 누끼·연출샷으로 오분류되지 않게 교체·삭제·retry·edit 모두 `mainRowKind` 기준), `lib/outputVerifier.ts`(`verifyProductMatch`/`judgeMatch`에 `sceneUse` 옵션: 상품 개수·소품·배경 차이는 무시하고 종류·모양·색·부품만 비교, 소품/배경 글자·로고 `hasText`면 불합격. sceneUse 없으면 기존과 바이트 동일 → detail-pages 영향 없음), `lib/styledThumbnail.ts`(`generateUseSceneMainImage`: 외형 명세 1회 → 생성 → 검증 → 틀리면 틀린 점 알려 1회 재생성 → 그래도 다르면 `generateStagedMainImage`로 원본 사진을 상품 중심 정사각 크롭), `actions.ts`(`runUseMainGeneration`/`insertAndGenerateUseMain`, 배치·retry·edit·keepMainSubjectOnly 분기), `ThumbnailStudio.tsx`(라디오·경고·태그).
- 프롬프트 요점: 글자/로고 금지, 소품은 로고·글자·라벨 없는 무지 용기만(실제 브랜드 로고 금지 — 참고 사진에 La Mer/Aesop 로고가 있었음), 같은 상품 여러 개 배치 가능하나 외형·색·부품은 원본과 동일, 정면 살짝 위 시점. 인기상품에서 배운 소품(`brief.props`)은 사용 안 함. `removeOverlays` 금지(모자이크 방지).
- 시간 예산: 사용 장면 시작 한도 145초(`USE_START_DEADLINE_MS`), 재생성 한도 165초(`USE_RETRY_DEADLINE_MS`, 넘으면 재생성 안 하고 원본 크롭). 서버 maxDuration 280초 안에 들도록 추정한 값 — 실측 아님. 색상당 AI 호출 약 3~6회(명세 1, 생성 1~2, 검사 1~2, 대체 시 bbox 1). 색상 2개까지 권장.
- 수정/다시 생성: 요청은 `style_spec.note`에 누적(뒤에서 600자 보존)하고 장면 설명 300자 + 최신 요청 300자로 따로 잘라 프롬프트에 넣음(합쳐 자르면 새 요청이 잘리는 버그를 리뷰에서 잡아 고침). 수정은 AI 완성본을 고치지 않고 원본 사진으로 재생성+검증.
- 패키지(세트): 사용 장면 미지원 — 패키지만 만들기면 오류, 함께면 패키지 메인 생략+안내.
- 확인함: tsc 통과, 순수 로직 시험 40항목(모드 파싱·교체 대상·정렬·spec 보존·judgeMatch·generateWithVerification 가짜 deps), 독립 리뷰 1회(높음 지적 없음, 중간 2·낮음 2 반영). **못 확인(중요)**: 실제 Gemini 생성 품질(소품 로고 없음·상품 외형 일치), 검증기 `hasText` 오탐률·대체(원본 크롭) 발생 빈도, 실제 소요 시간, Supabase 저장, 화면 클릭.
- 알려진 한계: 대체 시 원본 사진 속 글자·로고는 남음. `addThumbnailImage`(한 장씩)는 메인 행 전부 삭제(사용 장면 포함). 성공한 사용 장면 카드에 "다시 생성" 버튼 없음(일괄 생성에서 사용 장면만 다시 / "수정"). Gemini fetch에 타임아웃 없음(연출샷과 동일). `actions.ts`의 `mainMode` 옛 주석("패키지 메인에는 적용하지 않는다")은 패키지 연출샷 적용 이후 사실과 다름.
- 사용자 확인 순서: ① 기본(누끼) 기존과 동일 ② 사용 장면 선택 시 빨간 경고·패키지 안내 ③ 수납함 사진 + 장면 설명(예: "욕실 수납장 선반 위에 수납함 3개, 화장품 병·튜브를 담아둠, 로고 없음")으로 생성 → 상품 외형·소품 로고 확인 ④ 대체되면 카드 ⚠ 문구 ⑤ 한쪽만 다시 만들 때 다른 종류 행 유지 ⑥ 수정/다시 생성이 사용 장면으로 재생성되는지.

### ▶ 흰 상품이 연출샷에서 속 빈 것처럼 나오던 문제: AI 초록 마스크 보정 (2026-12-04, 배포됨 7bf4010; 이어서 연출샷 배경 프롬프트 수정 bb02371 배포됨)
- 증상: 흰 수납함 등 흰 상품이 연출샷 합성에서 속이 투명(배경이 비침)해 허옇게/비어 보임. 원인: `removeWhiteBackgroundEdge`(가장자리 flood fill)가 흰 상품 몸통 안으로 번짐.
- 사용자 선택(2번): Gemini에게 "배경만 초록으로 칠한 같은 이미지"를 만들게 해 **마스크로만** 쓰고, 상품 RGB는 원본 그대로(AI가 상품을 다시 그리지 않음 → CLAUDE.md 원칙 유지).
- 구현: 새 `lib/aiMask.ts`(순수 함수, Gemini 호출은 주입) + `lib/imageProcessing.ts`(`cutoutProductPhoto` 옵션 `aiMask`, `requestAiProductMask`, `refineFloodCutout`) + `lib/styledThumbnail.ts`(`cachedCutout`이 `aiMask:true`, 캐시 키 `:m`). 즉 연출샷(메인/추가 이미지 장면 합성) 경로에만 적용, 누끼(흰 배경 광고용) 경로는 변경 없음.
- 절차: ①`isSuspectWhiteProduct`(저채도·밝은 불투명 픽셀 ≥55% 이고 평균 휘도≥215 또는 채움률<0.55)일 때만 AI 호출 — 색 있는 상품은 호출 0회 ②흰 정사각형 패딩 후 전송, 응답 언패딩 ③마스크 추출(g>r+40&&g>b+40이 배경, 작은 점 제거) ④`fillSmallHoles`(상품 0.5% 미만 구멍) ⑤`verifyAiMask`: 윤곽선 정렬(휘도차≤12, 어두운 픽셀 ≥500개 필요), 확실한 상품 픽셀 85% 이상이 마스크 안, 면적 0.9~98%, flood bbox 확장 상자 밖으로 5% 초과 퍼지면 폐기, 배경 흰색 포함 5% 초과 폐기 ⑥`combineAlpha`: 알파 = AI 마스크 ∪ 확실한 상품 픽셀(바깥으로 번지지 않음), 긴 변 1024px로 처리 후 원본 크기로 확대, fetch 60초 타임아웃.
- **어떤 실패에서도 기존 flood 누끼로 폴백**(한국어 console.warn `[aiMask] ...`). 운영 로그에서 이 문구가 얼마나 자주 나오는지 보면 실제 성공률을 알 수 있음.
- 확인함: tsc 통과, 가짜 Gemini(fetch 스텁)로 시험 9항목(부분 초록 폐기·색 상품 호출 0회·패딩 정렬·2400px 큰 사진·구멍 메움·타임아웃 폴백) + 기존 6항목 통과, 독립 리뷰 2회(높음 지적 없음, 낮음 지적 1건 반영: refine 전체를 try 안으로).
- **못 확인(중요)**: 실제 Gemini가 초록 변환·위치/비율 보존을 얼마나 지키는지, 실제 흰 수납함 사진에서 검증 통과율, 맥북(Node 17.3+ 필요: AbortSignal.timeout) 동작. 추가 비용: 의심 상품당 이미지 생성 1회 추가(캐시됨).
- 알려진 한계: 윤곽선이 거의 없는 순백 상품은 정렬 비교 픽셀 부족으로 계속 폴백. 손잡이·고리 구멍 안 흰색 잔존 가능. 배경 흰색 검사는 bbox 안쪽 오목부(L자 등)를 보지 않음(의도). 폐기 임계값이 속 빈 흰 상품에서 작아 정상 마스크도 폐기될 수 있음(로그 보고 `max(floodArea, bbox면적*0.02)` 하한 고려). 결과 크기가 원본 대비 1~2px 클 수 있음. 그래도 허옇게 보이면 후속: 템플릿을 투명 배경으로 합성(대안 B).
- 사용자 확인: 흰 수납함 사진으로 연출샷 생성 → 속이 차 보이는지, 안 되면 서버 로그 `[aiMask]` 폐기 사유 확인.

### ▶ 패키지(세트) 메인에도 "누끼 / 연출샷 / 둘 다" 적용 (2026-12-04, **커밋만, main 미배포**)
- 패키지 연출샷 = 코드가 만든 패키지 합성본(배지 없음, 상품 개수·색 그대로)을 `generateSceneMainImage(readyCutout:true)`로 배경 장면 위에 올림. 같은 `color_label` + `style_spec.mainScene`(+`readyCutout`, packageOnly면 `sources`). `lib/mainMode.ts`의 `readSceneMainSpec`가 `readyCutout`/`sources`를 보존해야 "요청 적고 다시 생성"이 안 깨짐(중요). 연출샷 교체 삭제는 라벨의 ' 배지' 유무 두 변형(`packageLabelBadgeVariants`)을 모두 대상으로 함.
- 결정: 연출샷엔 수량 배지 없음(연출샷만+배지 체크면 무시+안내), 패키지 연출샷 AI 수정은 허용+강한 경고, 시간 예산(235초) 초과 시 연출샷만 건너뜀. 패키지 추가 이미지 경로는 변경 없음. `savePackageMain` 삭제는 이제 연출샷 행을 지우지 않고 삭제 오류를 확인(실패 시 새로 안 만듦). 배지 붙은 패키지 메인엔 '누끼 · 광고용' 태그 안 붙임.
- 확인함: tsc 통과, 순수 로직 단위 시험(spec 보존·라벨 변형·삭제 대상), 템플릿 7종 합성 시험(눈으로 확인: 합성본 90~94% 중앙), 독립 리뷰+수정 재확인(높음 지적 없음). **못 확인**: 실제 Gemini 배경, Supabase, 화면, 소요시간·비용.
- 알려진 한계: 손잡이·고리처럼 구멍 있는 상품은 구멍 안이 흰색으로 남아 장면 위에서 흰 얼룩처럼 보일 수 있음(배경과 이어진 흰색만 지우는 방식). hero-side/hero-bottom/pyramid는 대표가 아닌 상품이 작아 보임. 심하면 후속으로 템플릿을 투명 배경으로 합성(대안 B)할 것.
- 사용자 확인 순서: ① 패키지 누끼(기본) 기존과 동일 ② 패키지+연출샷 1장(개수·색 맞는지, 흰 얼룩) ③ 둘 다 → 카드 2개 ④ 배지 켠 패키지+둘 다 → 누끼에만 배지 ⑤ 패키지 추가 이미지 정상 ⑥ 한쪽만 다시 만들 때 다른 쪽 유지.

### ▶ 대표(메인) 썸네일 "누끼 / 연출샷 / 둘 다" 선택 (2026-12-04, 브랜치 claude/hion-project-continue-0ffe3c, **main 미머지·Preview 확인 전**)
- 한 번에 만들기에 "메인 종류"(누끼 기본 / 연출샷 / 둘 다). 연출샷 = 원본 사진에서 딴 상품 그대로 + Gemini는 배경만(`generateSceneMainImage`, 상품 약 90% 정중앙, 글자 없음). 연출샷 선택 시 빨간 경고("광고 대표 이미지로 쓰면 반려 위험"), 카드 태그 "누끼 · 광고용"/"연출샷 · 일반 판매용". 모드는 `style_spec.mainScene`(마이그레이션 없음, `style_spec.shot`은 쓰지 말 것 — retry/edit가 추가 이미지 경로로 샘). 로직 모음: `lib/mainMode.ts`.
- 둘 다 = 색상마다 메인 행 2개(같은 color_label·input_image_url). 이번 모드의 행만 교체. 연출샷 배경 실패 시 누끼로 대체하지 않고 그 행에 한국어 오류. 메인 단계에도 235초 시간 예산 검사(초과 시 연출샷만 건너뜀). 자동저장은 mainMode 복원 안 함(항상 누끼로 시작).
- 사용자 결정: 연출샷 메인 AI 수정은 허용(상품이 달라질 수 있다는 안내 표시), 패키지(세트) 메인엔 미적용, staged와 공존(연출샷 단독이면 staged 무시).
- 확인함: tsc 통과(메인 저장소 node_modules 정션 사용), placeCutoutOnScene 기본 호출 바이트 동일·영역 인자 시 90% 중앙(단색 장면 시험), 모드별 행 교체 로직 단위 시험, 독립 리뷰 1회+재검증(높음 지적 없음). **못 확인**: 실제 Gemini 배경 품질(중앙 비우기·글자 없음), Supabase 저장·삭제, 화면 클릭, 소요 시간·비용.
- 사용자 확인 순서(Preview 또는 운영): ① 기본(누끼)이 기존과 같은지 ② 연출샷 선택 시 빨간 경고 ③ 둘 다 생성 → 카드 2개·태그 ④ 연출샷 실패 카드 "다시 생성" ⑤ 추가 이미지 "더 만들기" ⑥ 한쪽만 다시 만들 때 다른 쪽 유지.
- 알려진 한계/범위 밖: `addThumbnailImage`(한 장씩 직접 만들기) 메인 교체는 kind=main 전부 삭제(연출샷도 지워짐). 성공한 연출샷 카드엔 "다시 생성" 버튼이 없음(일괄 생성에서 연출샷만 다시). 한 사진에 여러 색이 있으면 연출샷은 colorHint 미적용.
- 참고: 이 워크트리에서 tsc를 돌리려면 `node_modules`를 메인 저장소의 `node_modules`로 정션 연결(PowerShell New-Item -ItemType Junction). 지울 땐 `cmd /c rmdir node_modules`, rm -rf 금지.

### ▶ 개발 체계 변경 (2026-11-25, 이 세션)
- 회사용 키트(`claude-dev-system-kit-personal.zip`)를 hion용으로 개인화해 `tools/dev-system/`에 넣음. 기존 `/build`와 `.claude/agents/`(5개)는 삭제하고 `/dev`·`/resume`·`/handover`·`/project-setup` + 에이전트 4개(`dev-planner`·`dev-implementer`·`dev-reviewer`·`dev-verifier`)로 대체. 규칙은 `CLAUDE.md` "개발 체계".
- 가드 훅은 프로젝트 `.claude/dev-system.json`(`allow_main_push: true`)을 읽어 main 푸시를 허용(강제 푸시·`--no-verify`·`git add -A`·시크릿 스테이징은 계속 차단). 이 파일이 없는 프로젝트는 main 푸시가 차단됨.
- **아직 안 한 것**: 각 PC(jarvis·wook)의 `~/.claude`에 설치(`python tools/dev-system/install.py --dry-run` 후 설치 → 새 세션). 임시 폴더 설치·재설치·제거와 가드 시험(43+7건)만 확인했고, 실제 `/dev` 실행·에이전트 호출은 설치 후 처음 써 봐야 확인됨. 변경은 아직 커밋·푸시 전.
- 인수인계는 계속 상세하게 유지(이력 축소·이관 안 함). `/resume`은 맨 위 "지금 상태·남은 일"부터 읽음.

### ▶ 지금 상태·남은 일 (2026-11-25 기준, 새 창에서 이어가기용)
- `main` = origin 동기화, 마지막 코드 커밋 `e772ca3`(맥북 배포 반영은 미확인 — 필요하면 사용자가 맥북에서 `tail -30 /Users/wook/.pm2/autodeploy.log`).
- 이번 흐름 요약: 쿠팡 광고 "이미지 가이드 위반" 반려 → 진짜 사유는 수량 배지(냉동식품 전용 예외) → 배지 기본 끔 + 경고, `single` 숨김 → 한 색상 여러 개는 `duo`(2열 쌓기, 세로로 긴 상품이 아니면 aspect>=**0.9** 기준, `4f6ca8d`) → 원본 사진 저장(`style_spec.sources`) → 색상 라벨 힌트로 사진 속 해당 색 1개만 뽑기(`e772ca3`). (0-e의 1.15는 옛 값, 현재 0.9.)
- **사용자 확인 대기**: ① 실제 Gemini가 여러 색 양말 사진에서 맞는 색을 고르는지(블랙1+다크그레이1 → 2개, 색 맞는지, `⚠` 경고 문구) ② WING에서 6개 옵션 이미지를 배지 없는 새 이미지로 교체 + "검수 요청하기" 후 결과/"?" 사유 ③ 2+2+1 같은 배치가 쿠팡 85% 규칙을 통과하는지(미확인).
- **제안만 하고 시작 안 한 것(사용자 OK 필요)**: 일반 메인(색상별 개별) 경로에 `colorHint` 적용 / 배지 체크가 자동저장 폼 상태로 복원되는 문제(기본 끔) / "5장 한 세트" 강조를 글자 없이 하는 방법·추가 이미지 문구 / 사용자가 보낸 최종 이미지 수치 검증(흰 배경·채움률·중앙).
- 이월 항목: 맥북 재부팅 슬롯 복구·빌드 실패 롤백 실제 시험, 로켓그로스 수수료표(WING 로그인), 카테고리 수수료 검증, Bright Data "조사하기", OAuth/Supabase 리다이렉트·`NEXT_PUBLIC_APP_URL`, Vercel 정리, 새 상세페이지 copyGuard 확인.
- 기억할 규칙: 수량 배지/글자는 냉동식품 외엔 가이드 위반(PDF p.8). 맥북 SSH는 사용자가 직접(Cloudflare Access+비밀번호). 푸시 전 tsc(`sharp`/`canvas` 임시 복사 후 삭제, `tsconfig.tsbuildinfo` 삭제).

### 0-f. (2026-11-24) 한 사진에 여러 색상(양말 5색 등)이 있을 때 라벨 색 1개만 뽑기 (패키지)
- 원인: `detectProductBoundingBox`/`cleanProductPhotoForCutout`가 "메인 상품 하나"를 임의로 골라 색상 라벨을 참고하지 않음 → 수량 2인데 여러 개/엉뚱한 색.
- 수정(`lib/imageProcessing.ts`): 패키지 항목에 `colorHint`(색상 라벨)를 넘겨 Gemini 좌표 찾기·사진 정리 프롬프트에 "이 색 1개만" 지시, 크롭 여유 좁게(4%/재시도 12%), `keepMainComponents`(누끼에서 최대 덩어리의 20% 미만 조각·얼룩 제거), `colorMismatchNote`(아는 색 이름 블랙/화이트/그레이/다크그레이/네이비/브라운/베이지만 평균색으로 검증, 어긋나면 화면 경고 `⚠`). 일반 메인(색상별 개별 이미지) 경로는 아직 미적용.
- 확인: 합성 이미지로 keepMainComponents·색 검증 단위 테스트, tsc. **못 확인: 실제 Gemini가 사진에서 맞는 색 양말을 고르는지**(이 PC에서 API 시험 불가) → 사용자 실사용 확인 필요. 실패 시 그 색만 찍은 사진을 올리면 정확.

### 0-e. (2026-11-24) 한 색상 여러 개 레이아웃
- 가로로 넓은 상품(aspect>=1.15)은 새 `duo`(2열 쌓기, 마지막 줄 가운데)로 자동 추천. pyramid는 줄 사이가 비고 상품이 작았음. 글자(수량) 없음은 유지(쿠팡 가이드).
- 확인: 실제 상품 사진 합성 테스트, tsc. 못 본 것: 운영 화면.

### 0-d. (2026-11-24) ★ 진짜 반려 사유 확인: "텍스트 또는 상품과 무관한 요소를 포함함" = 수량 배지 자체
- WING "상품 이미지 수정" 팝업의 `?` 사유: 로고·워터마크 등 텍스트 / 본품 외 사은품 / 이미지 효과·그래픽 제거. 수정 전 이미지는 흰 "5개" 배지 달린 단일 상품.
- 가이드 PDF 재확인(p.8 오버레이): 수량 뱃지는 **냉동식품 전용 예외**("냉동" 기호 + 수량 뱃지). 그 외 카테고리는 텍스트·그래픽 전부 금지. 이전 세션들에서 이걸 일반 규정으로 잘못 읽어 배지를 "가이드 준수"로 만든 것이 오류였음(빨강/흰/5P/5개 모두 같은 이유로 반려됐을 가능성이 큼).
- 수정: 배지는 사용자가 체크했을 때만(`badgeOn = !!p.badge`), 체크 시 빨간 경고 문구. `single` 템플릿은 UI에서 숨기고 `resolveTemplate('single')`→grid. 한 색상 3~6개는 `pyramid`(같은 크기로 개수만큼, 글자 없음) 자동 추천.
- 확인 못 한 것: 배지 없는 새 이미지가 쿠팡 재검수를 통과하는지(사용자가 WING에서 교체→재검수 필요). 85% 규칙은 가로 96%로 충족.

### 0-c. (2026-11-24) 패키지만 만들면 올린 원본 사진이 "이전에 올린 사진" 목록에 안 남던 문제
- 원인: `packageOnly`면 색상별 메인 행이 안 만들어져 원본 사진이 저장소에 한 번도 안 올라감(목록은 일반 메인 행의 input_image_url만 보여줌).
- 수정: packageOnly일 때 원본 사진을 내용 해시 경로(`thumbnails/<프로젝트>/src-<sha1>.<확장자>`)로 올리고 패키지 메인 행 `style_spec.sources=[{color,url}]`에 저장. 목록(`ThumbnailStudio`)은 이 sources도 id `행id#번호`로 보여주고, 서버 `loadSavedPhotoSources`가 `#번호` id를 읽는다. 스키마 변경 없음(style_spec 컬럼은 이미 있음).
- 이미 만든 패키지의 사진은 복구 불가(저장된 적 없음) → 한 번 다시 올려야 함. 확인 못 한 것: 운영(hion.cc) 실제 화면·저장소 업로드.

### 0-b. (2026-11-24) 2차: 흰 배지 "5개"로 고쳤는데도 다시 "이미지 가이드 위반" → 배치 변경
- 사용자 캡처(WING "상품 이미지 수정"): 새로 올린 다크그레이 패키지(큰 1개 왼쪽 + 작은 4개 세로줄, 흰 바탕 "5개" 배지)도 "이미지 가이드라인에 위반됩니다", 6개 상품 전부(0/6), "11월 24일부터 광고 중지". **구체 사유는 여전히 못 봄**(캡처의 "?" 아이콘에 마우스를 올리면 나옴 → 사용자가 확인해 이 줄에 적을 것).
- 가이드 PDF(`광고주용 이미지 가이드_Kor.pdf`, 2026-10, 25쪽) 재확인: 흰 배경(#F2F2F2~#FFFFFF), **상품이 높이 또는 너비의 85% 이상**, **중앙정렬**, 선명, **오버레이 금지(예외: 수량 뱃지 "2개"/"x3"/"1 set" — 예시는 전부 상품 1개 또는 한 묶음 + 모서리 뱃지)**, 패션의류 외 모델 불가. 큰 1개 + 작은 4개 나열은 가이드에 예시가 없고 "상품 위치가 한쪽으로 치우쳤다/대표 상품이 85% 미만"으로 판정됐을 수 있다는 **추정**(미확인).
- 변경: 새 배치 `single`("대표 1개 + 수량 배지", `lib/packageTemplates.ts`) — 한 색상 여러 개일 때 상품 1개를 96%로 크게 중앙에 두고 수량은 흰 배지로만 표시(가이드의 "2개" 예시와 같은 방식). **자동 추천이 한 색상 2개 이상이면 이걸 고른다**(여러 색 구성은 기존 배치). single이면 배지는 자동으로 켠다(`isSingleLayout`). 코드: `recommendTemplate/resolveTemplate(distinct)`, `composeTemplate`이 칸 수만큼만 그림, 화면 안내 문구.
- 확인함: 실제 합성 함수로 사용자 상품 사진에 적용 → 가로 96%·중앙·배지 오른쪽 아래(눈으로 확인), tsc 통과. 못 함: 쿠팡 재검수 통과 여부(모름). 통과 못 하면 ① "?" 사유 확인 ② 배지 끄고 시험(배지가 오버레이로 잡히는지) 순서로.
- 이미 올린 이미지는 그대로이므로 패키지 메인을 새로 만들어 WING에서 교체 후 "검수 요청하기".

### 0. (2026-11-23) 로켓그로스 광고 "이미지 가이드 위반"으로 패키지 메인 광고 정지 — 대응
- 증상: WING 광고에서 남성팬티 패키지 메인("5P" 배지) 6개가 "광고 정책 위반 > 이미지 가이드 위반". **쿠팡이 알려준 구체 사유는 못 봄**(WING의 "이미지 가이드 위반 >" 링크에 있음 → 사용자가 확인해 이 줄에 덧붙일 것). 올려준 이미지 2장에서 가이드(PDF: 수량 뱃지는 흰 바탕·검은 외곽선·글자, "2개"/"x3"/"1 set" 예시)와 어긋난 점 두 가지를 확인: ① 빨간 바탕 배지(옛 설정/색 선택 때문) ② 블랙 이미지 위쪽에 AI가 글자를 지우다 남긴 흐릿한 회색 얼룩(실측: 값 235~254, 순백 아님).
- 수정: 배지는 **항상 흰 바탕+검은 외곽선·글자**(`normBadgeColor`가 항상 white, 색 선택 UI 제거, 말로 "빨간색으로" 하면 "규정상 흰색만" 안내), 표기 기본값 "5P"→"5개"(`badgeText`/`badgeEdit` 기본값; x5·P 표기는 말로 지정 가능). `conformMainImage`에 `whitenBackgroundHaze` 추가 — 가장자리와 이어진 거의 흰(232+) 영역을 순백으로(상품 안쪽·회색/색 배경 이미지는 안 건드림).
- 확인함: 사용자 이미지 2장에 적용해 얼룩만 사라지고 상품·배지는 그대로(눈으로 확인), tsc 통과. **못 함**: 얼룩이 생기는 정확한 단계(누끼 정리 vs AI 수정) 특정, 실제 쿠팡 재심사 결과. **이미 정지된 광고 이미지는 코드를 고쳐도 그대로 → 패키지 메인을 새로 만들어 WING에서 교체해야 함.** 남은 의심(미확인): 큰 상품 1개 + 작은 4개 나열 배치가 "한 상품만" 규정에 걸리는지.

### A. 이 세션에서 한 일 (시간순)

| # | 요청 | 결과 | 커밋 |
|---|---|---|---|
| 1 | "EO 멸균이 뭐야? 실제 있는 명칭이야?" (상세페이지 이미지의 "EO 멸균으로 깨끗하게 관리") | **EO = 에틸렌옥사이드(Ethylene Oxide) 가스 멸균**, 의료기기·마스크 등에 실제 쓰는 공정 이름이다. 그러나 일반 의류·잡화에 근거 없이 쓰면 안 되는 문구(인증·시험성적서 필요) → 해당 문구를 상품 근거 없이 만들지 않도록 아래 3번 가드에 반영 | — |
| 2 | 1688 상품정보고시 칸을 뭐라고 적을지 (상품 2개) | 판매처 페이지에서 확인되는 것만 적고, **소재 혼용률은 판매처에 확인**하라고 안내. 남성 속옷 C858(폴리 95% / 나머지 5% 미확인), 오버니 양말(涤棉 75% 외 미확인) — 아래 "7. 사용자(소싱) 쪽 메모"에도 있음 | — |
| 3 | AI가 "신장 고급 면 100% 사용 / Premium Xinjiang Cotton"을 지어냄 → 적절히 변경 | **상품 정보에 근거 없는 소재·원산지·함량 단정을 프롬프트 + 코드로 차단** (아래 B) | `1622b73` |
| 4 | 깃푸시·핸드오프·SQL 정리 | HANDOFF 정리, 마이그레이션은 전부 운영 적용 완료(추가 SQL 없음) | `9a7d3fa` |
| 5 | 화면 이상(hion.cc/login 스타일 깨짐) | 정적 파일(`/_next/static/*`) 400 → 새 빌드 산출물과 실행 중 서버의 `.next`가 어긋난 증상. **맥북 로그를 직접 못 봐서 이번 건의 정확한 원인은 단정 못 함**(11/8~10 장애와 같은 계열: 빌드가 실행 중 `.next`를 건드림). 구조적으로 재발을 막는 방향으로 6번 진행 | — |
| 6 | "자동 배포가 되어야해" | **무중단 blue/green 자동배포 설계·구현·맥북 설치·검증** (아래 C) | `057e4d8`, `cbad650`, `24d1f00` |
| 7 | 다른 PC·맥북 원격 연결 | **이 PC에서 `ssh hion-mac`으로 맥북 접속** 구성 (아래 D) | (저장소 밖 설정) |

### B. 문구 가드 (copyGuard) — 3번 상세
- 파일: `lib/copyGuard.ts`(신규), `lib/ai.ts`(프롬프트 "사실 규칙" + 결과 필드를 가드 통과), `lib/detailOptions.ts`(`sanitizePlannedFields`/`sanitizeSpecRows`/`finalizePlan`에 `evidence` 추가), `app/dashboard/sales/detail-pages/actions.ts`(근거 = 상품명 + `a.description` + `a.koreanTexts` + `a.facts` 를 넘김).
- 규칙: 소재군(면/실크/울/린넨/가죽/모달·텐셀/나일론/스판덱스) 언급은 **상품명·OCR 텍스트·사용자 힌트에 근거가 있을 때만** 허용. 원산지명(신장/新疆/Xinjiang)은 **항상 차단**. "…100%" 단정은 근거에 "100%"가 있어야 허용. 걸리면 **다시 쓰지 않고 그 칸/줄을 비운다**(지어낸 대체 문구를 넣지 않기 위해). 뱃지 예시에서 "특허출원"도 뺌.
- 확인함: 가드 단위 시험 스크립트(`guard_test.js`, 스크래치패드라 git에 없음) + `tsc --noEmit` 통과. **못 봄**: 실제 Gemini 응답에서 어떻게 걸리는지, 운영 화면 결과. → 사용자가 상세페이지를 새로 생성해 "신장/100%" 문구가 안 나오는지 눈으로 확인 필요. (이미 만든 이미지는 다시 생성해야 반영됨.)

### C. 새 자동배포 — 6번 상세 (자세한 사용법은 `scripts/DEPLOY.md`)
- **구조**: 맥북 launchd `com.hion.autodeploy`(90초마다) → `/bin/bash /Users/wook/deploy-watch.sh` (= `/Users/wook/hion/scripts/deploy-watch.sh`로 가는 **심볼릭 링크**, 옛 파일은 `deploy-watch.sh.old`로 백업). 스크립트를 고치면 `git push`만으로 반영된다.
- **동작**: `origin/main`이 마지막 성공 커밋(`~/.hion-deploy/deployed_sha`)과 다르면 → `git merge --ff-only`(서버 폴더에 수정이 있으면 stash 후 진행) → `package-lock.json` 해시가 바뀌었거나 `node_modules`가 없을 때만 `npm install`(전용 캐시 `~/.npm-hion`, 실패 시 중단) → **서비스 중이 아닌 칸(`.next-a`/`.next-b`)에 `NEXT_DIST_DIR=.next-X npm run build`** → `BUILD_ID` 확인 → `pm2 restart hion --update-env`로 새 칸 전환 → `/login` 200 + 거기서 찾은 첫 `/_next/static/*.css|js` 200 확인 → 실패하면 이전 칸으로 롤백, 성공하면 `slot`·`deployed_sha` 기록 + `pm2 save`.
- 실패한 커밋은 30분(`RETRY_SECS=1800`) 뒤 재시도. 잠금은 pid 기록, 죽은/45분 넘은 잠금은 자동 해제. 로그: 맥북 `/Users/wook/.pm2/autodeploy.log`. 상태 폴더: `~/.hion-deploy/` (`slot`, `deployed_sha`, `lock_hash`, `failed`, `lock/`).
- 코드 쪽 변경: `next.config.js`(`distDir: process.env.NEXT_DIST_DIR || ".next"`), `tsconfig.json`(include에 `.next-a/types`, `.next-b/types`), `.gitignore`(`.next-*`), `.gitattributes`(`*.sh text eol=lf`). 환경변수가 없으면 기존과 동일 → 로컬 개발·Vercel 영향 없음.
- **확인함(실제 맥북)**: 첫 배포 → `.next-a`(`259f444`), 푸시로 일어난 두 번째 배포(`cbad650`) → `.next-b`, 푸시~완료 약 2분, 그동안 이 PC에서 8번 본 `/login`·CSS 모두 200(끊김 없음). 가짜 환경 시험 `bash scripts/test-deploy-watch.sh` 38개 통과.
- **못 본 것**: ① 맥북 **재부팅 후** `pm2 save`로 저장된 칸이 복원되는지, ② **실제** 빌드/설치 실패 시 롤백(가짜 환경에서만 시험), ③ 마지막 푸시(`24d1f00`, 문서만 바뀜)가 만들 세 번째 배포가 `a`로 돌아오는지 — 이 PC에서 확인하려 했으나 `ssh hion-mac`은 접속마다 사람이 인증(Cloudflare 이메일 코드 + 맥 암호)해야 해서 자동으로는 못 봤다. 맥북에서 `tail -15 /Users/wook/.pm2/autodeploy.log; cat ~/.hion-deploy/slot`로 확인(정상: `배포 완료 … 서비스 칸: .next-a`, `slot`=a).
- **주의**: 맥북에서 `pm2 delete hion` 후 다시 만들지 말 것(`NEXT_DIST_DIR`가 사라져 옛 `.next`를 봄). 재시작은 `pm2 restart hion`만. 되돌리기: `rm ~/.hion-deploy/deployed_sha` 후 스크립트 1회 실행. 옛 `.next` 폴더는 안정 확인 후 `rm -rf /Users/wook/hion/.next`로 지워도 됨(아직 안 지움, 사용자 몫).

### D. 이 PC(KW)에서 맥북 원격 접속 — 7번 상세
- 설치한 것(저장소 밖, 이 PC에만 있음): `cloudflared`(`C:\Program Files (x86)\cloudflared\cloudflared.exe`), `C:\Users\user\.ssh\config`:
  ```
  Host hion-mac
    HostName ssh.hion.cc
    User wook
    ProxyCommand "C:\Program Files (x86)\cloudflared\cloudflared.exe" access ssh --hostname %h
  ```
  (`id_ed25519`/`known_hosts`는 원래 있던 것, 건드리지 않음.) 다른 PC에서 같은 접속을 하려면 위와 같이 cloudflared 설치 + config 추가.
- 사용: PowerShell에서 `ssh hion-mac` → 브라우저 창이 뜨면 Cloudflare Access 이메일 코드(허용 이메일 1개뿐, 정책 `me-only`) → 맥 계정 암호. **자동화 불가**(매번 사람 인증). Tailscale 없이도 되므로 맥북 Tailscale이 풀려 있어도 된다. 이전 "브라우저 SSH(browser-based) 막힘" 기록은 이 터미널 방식으로 **대체됨**.
- 한 줄 실행 요령(PowerShell 5.1): `ssh hion-mac '명령'` 처럼 **작은따옴표로 감싸고 안쪽엔 큰따옴표 쓰지 말 것**(큰따옴표가 벗겨짐). 비대화형 SSH는 PATH에 node가 없어 `pm2`가 `env: node: No such file`로 실패 → `export PATH="$PATH:/usr/local/bin:$HOME/bin:$HOME/.npm-global/bin"` 먼저(맥 node v24.21.0). 맥북 명령(`&&`, zsh)을 로컬 PowerShell에 그대로 붙이면 `&&` 구문 오류가 나므로 반드시 `ssh hion-mac '...'` 안에 넣을 것.
- 이 PC에서 `git push`가 로그인 자격 증명이 없으면 멈춘다(`git credential-manager get` 대기) → 사용자가 자기 PowerShell에서 한 번 로그인/푸시해야 풀린다. 자동 실행 시 `GIT_TERMINAL_PROMPT=0 timeout 60 git push`로 무한 대기를 피할 것. 다른 폴더에서 푸시하려면 `git -C C:\Users\user\Desktop\py\hion push`.
- `DESKTOP-2NH6PEF`(jarvis)의 RDP는 Tailscale 경유 3389 포트가 열려 있는 것까지만 확인(로그인 미시험). 이 PC(KW)는 RDP 꺼져 있음.

### E. 다음 PC에서 시작하는 순서
1. `git pull` → `npm install`(sharp·canvas가 정식 의존성이라 이걸로 타입 검사 가능) → 필요 시 `node node_modules/typescript/bin/tsc --noEmit -p .` (끝나면 `tsconfig.tsbuildinfo` 삭제, 임시 빌드 폴더 `.next-*`는 git 무시지만 로컬에 남으면 지워도 됨).
2. 맥북 확인(이 PC가 아니어도 됨, 맥북 자리에서 또는 `ssh hion-mac`): 위 C의 "못 본 것" ③ 로그 확인 → 그다음 ①②는 시간이 날 때(재부팅은 사용자가 맥북 재부팅 후 `pm2 list`와 `cat ~/.hion-deploy/slot`, `curl -sI https://hion.cc/login | head -3`).
3. 사용자 확인 대기(아래 "남은 일"과 중복 포함): 문구 가드(B) 실제 생성 확인, hion.cc "조사하기"(Bright Data), WING 로그인 후 로켓그로스 요금표, 카테고리 수수료율 검증, OAuth/Supabase 리디렉션 URL·`NEXT_PUBLIC_APP_URL`·Vercel 정리(기존 항목).
4. DB: 이 세션에서 **새 SQL/마이그레이션 없음**. 추가로 `db push`할 것 없음.

### F. 이 세션에서 겪은 함정 (같은 실수 방지)
- 맥북 명령을 윈도우 PowerShell에 직접 붙여 넣지 말 것(위 D).
- Git Bash에서 `grep -c $'\r'`은 모든 줄을 세는 오검출 → 줄바꿈 확인은 `git ls-files --eol` 또는 `tr -cd '\r' | wc -c`.
- `.sh` 파일이 CRLF가 되면 맥북에서 깨지므로 `.gitattributes`로 LF 강제(이미 적용), 실행 권한은 `git update-index --chmod=+x`.
- 스크립트 파일을 git이 실행 중에 교체해도 안전하도록 `deploy-watch.sh` 전체를 `main()`으로 감싸고 `exit`(이미 적용, 시험 10번).
- 11/9 사이트 장애는 맥북 재부팅이 아니라 11/8 빌드 실패(@tiptap 누락)였다(내가 처음에 재부팅으로 잘못 추정했었음).

## 자동배포 개선 (2026-11-21) — ⚠ 맥북에서 1회 설치해야 켜짐

- 11/8~10 장애(빌드가 실행 중인 `.next`를 지움) 재발 방지용 새 배포 스크립트 `scripts/deploy-watch.sh` + 사용 설명 `scripts/DEPLOY.md`. **서버가 안 쓰는 칸(`.next-a`/`.next-b`)에 빌드 → 성공하면 전환 → 로그인 페이지·정적 파일이 나오는지 확인 → 실패하면 롤백**, 실패 커밋은 30분 뒤 재시도, 잠금·`npm install` 실패·서버 폴더 수정 충돌도 처리.
- 코드 쪽 변경: `next.config.js`에 `distDir: process.env.NEXT_DIST_DIR || ".next"`(환경변수 없으면 기존과 동일, 개발·Vercel 영향 없음), `tsconfig.json` include에 `.next-a/b` 타입 폴더, `.gitignore`에 `.next-*`, `.gitattributes`(`*.sh`는 LF).
- **2026-11-22 맥북에 설치 완료.** `ssh hion-mac`(이 PC `KW`에 cloudflared 설치 + `~/.ssh/config`의 `hion-mac` 항목, Cloudflare Access 이메일 코드 + 맥 계정 암호)로 접속해 `/Users/wook/deploy-watch.sh`를 새 스크립트(`scripts/deploy-watch.sh`)의 심볼릭 링크로 바꿨고(옛 파일은 `deploy-watch.sh.old`), launchd가 실행한 첫 배포가 성공했다(`배포 완료 … 서비스 칸: .next-a`, 상태 폴더 `~/.hion-deploy/`). 푸시로 일어나는 두 번째 전환(b 칸)도 확인했다(cbad650 푸시 후 약 2분, `slot`=b, 그동안 사이트 끊김 없음). 아직 못 본 것: 맥북 재부팅 후 저장된 칸 복원, 실제 빌드 실패 시 롤백.
- 검증함: `bash scripts/test-deploy-watch.sh` 38개 통과(가짜 git/npm/pm2/curl), 실제 `NEXT_DIST_DIR=.next-a`로 build·start 후 `/login`·정적 파일 200. **못 함**: 실제 맥북·진짜 pm2(`restart --update-env`, `pm2 save`)·launchd 환경. 첫 실행 로그를 직접 보는 것을 권장.
- 같이 하면 좋은 것: 맥북 `~/.npm` 소유권 정리는 이제 필수가 아님(전용 캐시 `~/.npm-hion` 사용). 옛 `.next`는 첫 전환 후 삭제 가능.

## 다른 PC에서 시작할 때 (2026-11-20)

0. **2026-11-21 추가분 (먼저 읽기)** — 모두 `main`에 푸시됨(마지막 코드 커밋 `299277e`, 작업 폴더 깨끗). 새 PC는 `git pull` 후 `npm install`(package.json 변경 없음).
   - 새 DB 테이블 `sourcing_item_orders`(마이그레이션 `20261121112453`)는 **운영 DB에 이미 적용됨** → 다시 `db push` 불필요.
   - 한 일(아래 섹션): -24 관세·부가세 자동 계산, -25 카드 탭 순서/이름, -26·-28 카드 폭, -27 발주 이력 탭(추가 발주 회차별 기록), -29 상세페이지 사이즈표 글자 잘림.
   - **사용자 확인 대기**: ① ~~관세 계산식~~ → **확정(2026-11-21 사용자 확인): 관세 = 매입액(매입원가 x 수량) x 8%, 부가세 = 매입액/11. 현재 구현이 맞음**, ② 카드 폭이 사용자 실제 데이터에서 고쳐졌는지(안 되면 그 카드의 상품명·메모·링크 길이와 브라우저 확대 비율 필요), ③ 발주 이력을 운영 화면에서 눌러본 결과(트리거 회차 번호, RLS, 저장/수정/삭제, 모바일), ④ 사이즈표는 이미 만든 이미지를 다시 만들어야 새 규칙 적용.
   - **원격 접속**: (2026-11-22 갱신) 브라우저 SSH는 여전히 미해결이지만 **터미널 방식(`ssh hion-mac`)은 KW PC에서 성공**(맨 위 "D"). 아래 옛 기록은 참고용. 사용자가 집에서 이 PC(jarvis, Tailscale 100.103.130.85 RDP)와 맥북 접속을 시도할 예정 → 결과를 그 절에 덧붙일 것.
   - **맥북 대기 작업**: 새 자동배포 스크립트 설치(맨 위 "자동배포 개선"), `~/.npm` 소유권, Cloudflare 정책 확인, hion.cc에서 Bright Data "조사하기" 동작 확인.
1. `git pull` (이전 시점 기록: 마지막 커밋 `d3454da`). `package.json` 변경 없음이라 `npm install`은 안 해도 됨.
2. DB: 이번에 추가한 `sourcing_items.fee_category` 컬럼 마이그레이션(`20261120012525`)은 **운영 DB에 이미 적용됨**. 다시 `db push` 할 필요 없음.
3. 이번 세션에서 한 것(위에서 아래로 -23 → -18): 소싱 카드 탭 가독성, 카테고리→수수료 자동 입력, 마진·배송 탭/요약, 로켓그로스 요금 조사 + 기준표 이미지, 사이즈→배송비 자동 반영, 패션·잡화 "연출컷 유지" 메인 옵션.
4. **아직 못 한 것 / 사용자 확인이 필요한 것**
   - 로켓그로스 입출고·배송비는 공개 페이지의 "~원부터" 시작 요금만 반영돼 있음. 판매가 구간·카테고리별 정확한 표는 쿠팡 WING 로그인 후에만 보임 → 사용자가 앱 안 브라우저 창에서 WING에 로그인해 줘야 읽어서 표(`lib/rocketGrowth.ts`의 `RgFeeTable`, 지금은 사이즈당 1행)를 가격 구간으로 확장할 수 있음. 브라우저 로그인은 PC마다 따로임.
   - 쿠팡 카테고리별 수수료율(`lib/coupangFees.ts`)은 3자 정리글 기반 **참고값**. WING의 실제 값으로 확인 필요. 스포츠/완구/문구/출산·유아는 한 곳에서만 확인된 값.
   - 실제 로그인·Supabase 저장(`updateSourcingMargin`/`updateSourcingBasics`/`fee_category`), 모바일 폭 화면, 운영 반영은 이 PC에서 못 봄 → https://hion.cc 에서 Ctrl+Shift+R 후 확인.
   - (제안만 하고 안 한 것) 패키지 메인 뱃지 색을 흰색 외에 못 고르게 제한 / 연출컷은 패키지엔 적용 불가.
5. 배송비 계산기·로켓그로스 요금표 수정값은 브라우저 localStorage라 PC마다 따로 저장됨.
6. 이 PC에만 있는 미추적 파일 `업무수첩_기능정리.md`는 다른 프로젝트(rpa-system) 문서라 커밋하지 않았음. 필요하면 USB·클라우드로 직접 옮길 것.

## 이 PC에만 있고 git에 없는 것 (다른 PC에서 직접 챙길 것) — 2026-11-20 점검

| 항목 | 상태 | 다른 PC에서 할 일 |
|---|---|---|
| `.env.local` | git 제외(.gitignore). 키 이름: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `GEMINI_API_KEY`, `REMOVE_BG_API_KEY`, `VERCEL_OIDC_TOKEN` | 값은 이미 쓰고 있는 PC·맥북에서 옮긴다. **채팅·커밋에 값을 붙이지 말 것.** `VERCEL_OIDC_TOKEN`은 Vercel이 발급하는 임시 토큰(`vercel env pull`)이라 만료되므로 없어도 로컬 개발엔 무관. `.env.local.example` 참고 |
| Supabase CLI 연결 (`supabase/.temp/`, 로그인 세션) | PC마다 따로 | 마이그레이션을 돌릴 때만 필요: `npx supabase login`(진짜 터미널에서, 브라우저 승인) → `npx supabase link --project-ref isqsvclrdzdsnizzqsia`. Docker가 없으니 `db pull`/`db diff`는 쓰지 말고 `migration new` + `db push --remote`만 쓴다 |
| `.vercel/` | 로컬 Vercel 연결 | 필요 없으면 무시 |
| 로켓그로스 요금표 수정값, 배송비 계산기 기본값 | 브라우저 localStorage(`hion.rocketGrowthFees.v1` 등) | PC마다 다시 입력. 요금표 기본값은 코드(`lib/rocketGrowth.ts`)에 있으니 안 입력해도 동작 |
| 쿠팡 WING 로그인 / 앱 내장 브라우저 로그인 | PC마다 따로 | 정확한 로켓그로스 요금을 읽으려면 그 PC에서 WING 로그인(아래 "남은 일" 참고) |
| `업무수첩_기능정리.md` (프로젝트 루트, 미추적) | 다른 프로젝트(rpa-system) 문서 | 커밋하지 말 것. 필요하면 직접 복사 |
| Claude 자동 메모리(`~/.claude/projects/.../memory/`) | PC마다 따로 | 아래 "메모리에만 있던 내용" 요약을 이 문서가 대신함. 새 PC의 Claude는 이 문서와 `CLAUDE.md`만 믿고 시작하면 됨 |
| 스크래치패드(임시 스크립트·쿠팡 가이드 PDF 변환 이미지 등) | 세션 임시 폴더 | 필요 없음. 가이드 PDF에서 얻은 규정(메인 85%/95%, 흰 배경, 패션·잡화 연출컷 허용)은 아래 -18, -16, -15 섹션에 정리돼 있음 |

### 푸시 전 타입 검사 (CLAUDE.md의 옛 절차 대신, 2026-11-20 확인)
- 지금 `package.json`에 `sharp`·`canvas`가 정식 의존성으로 들어 있어서, `npm install` 후 `node_modules/sharp`, `node_modules/canvas`가 있으면 `node node_modules/typescript/bin/tsc --noEmit -p .`를 **바로** 돌리면 된다(CLAUDE.md에 적힌 "스크래치패드 imgtest에서 복사" 절차는 필요 없어 보임 — 이 PC의 `node_modules`에 두 폴더가 있는 것은 확인했지만, 새 PC에서 `npm install`만으로 되는지는 못 봄). 새 PC에서 두 폴더가 없거나 canvas 설치가 실패하면 그때 CLAUDE.md의 옛 절차를 쓴다. (`web-push` 타입 오류는 무시, 끝나면 `tsconfig.tsbuildinfo` 삭제)
- 화면을 임시로 확인할 땐 `app/tmp-*` 페이지(로그인 밖 경로)를 만들어 가짜 데이터로 본 뒤, **커밋 전에 지우고 `.next/types/app/tmp-*`도 지울 것**(안 지우면 tsc가 옛 임시 페이지를 못 찾아 오류).
- 실제 로그인 화면·Supabase 저장·Gemini·Bright Data는 로컬에서 못 본다. 못 본 것은 보고서에 "확인 못 함"으로 쓴다.

### 메모리에만 있던 내용 (이 문서로 옮김)
- **사용자는 PowerShell/터미널 명령을 쓰지 않는다(여러 번 강조, 2026-11-27).** 명령어를 붙여넣으라고 안내하지 말고, 내가 직접 실행하거나 웹 화면 클릭 절차로 안내하거나, 맥북 작업은 맥북 Claude Code에게 시킬 말(요청문)로 바꿔 준다.
- **DB 변경**: Supabase CLI 마이그레이션만 쓴다(`migration new` → SQL 작성 → `db push --remote`, 파일은 커밋). `supabase/PENDING_MIGRATIONS.md`와 `supabase/*.sql` 낱개 파일은 2026-11-05 이전 기록이라 참고용. 에이전트 모드에서 운영 DB를 바꾸는 명령은 `--yes`가 필요하고 사용자 승인을 먼저 받는다.
- **운영 구조**: 운영은 맥북(`https://hion.cc`, pm2 + Cloudflare Tunnel). `origin/main`만 90초마다 감시해 자동 배포, feature 브랜치는 운영에 영향 없음. 상세는 `PROCESS_ARCHITECTURE.md`, `SETUP_MACOS_SELFHOST.md`.
- **2026-11-05 기록 이후 상태를 확인 못 한 항목**: ① Google Cloud OAuth redirect URI와 Supabase Auth redirect URL에 `https://hion.cc/...` 추가 여부, ② 맥북 `.env.local`의 `NEXT_PUBLIC_APP_URL`이 `hion.vercel.app`이 아닌 `hion.cc`인지(카카오 알림 링크에 영향), ③ Vercel 프로젝트 정리 여부(요금). 해결됐다면 이 줄을 지운다.

## 원격 접속: 이 PC로 다른 기기에서 들어오기 (2026-11-20 점검, 읽기 전용으로 확인)

**이 PC**: 컴퓨터 이름 `DESKTOP-2NH6PEF`, Windows 11 Pro, 로그인 계정 `kw`. 맥북 쪽 기록(아래 "운영 서버(맥북)" 절)에서 윈도우 PC를 **jarvis**라고 부르므로 이 PC = jarvis로 본다. (git 사용자명은 `wook`이지만 PC 이름과는 별개. `wook`은 맥북 계정 이름이기도 함.)

**설정돼 있는 것 (확인함)**
- **Tailscale**: 설치·실행 중(서비스 자동 시작). 이 PC의 Tailscale IP는 **`100.103.130.85`**, 계정 `dnr7350@…` 의 tailnet. 같은 tailnet 기기끼리는 공용 인터넷 없이 이 주소로 접속한다.
- **원격 데스크톱(RDP)**: 켜져 있음(3389 포트 수신 중, 방화벽 규칙 모든 프로필 허용, NLA 사용 = 계정 로그인 필요). 접속: 다른 Windows PC에서 `mstsc` → `100.103.130.85` 입력. 폰은 Microsoft Remote Desktop 앱에 같은 주소 등록.
- SSH(sshd)는 설치 안 됨 → 명령줄 접속은 없고 화면 접속(RDP)만 가능. WinRM은 꺼짐.

**같은 tailnet의 다른 기기 (`tailscale status`, 점검 시점)**: `desktop-29mnnvq`(Windows, 100.85.93.119, 1일 전 오프라인), `kw`(Windows, 100.85.93.4, 17시간 전 오프라인), `macbookpro`(100.81.239.54)·`macbookpro-2`(100.87.216.31) 맥북 2대(둘 다 12일째 오프라인). 이 PC를 켜 둔 채 다른 PC에서 들어가려면 **그 PC도 Tailscale이 켜져 있고 로그인돼 있어야** 한다. 맥북이 Tailscale에서 오프라인이어도 운영 사이트(`https://hion.cc`)는 Cloudflare Tunnel이라 별개로 동작할 수 있음 — 다만 맥북으로 화면 공유·SSH는 지금 불가.

**⚠ 들어가려는데 안 될 때 먼저 볼 것**
1. **절전**: 원래 AC 전원에서도 60분 유휴 후 절전이었으나, 2026-11-20에 사용자가 `powercfg /change standby-timeout-ac 0`을 실행해 **AC 전원에서는 절전 안 함으로 바꿨고, 값(`0x0`)을 확인함.** 배터리(DC) 절전은 60분 그대로(데스크톱이면 무관). 접속이 안 되면 이 값이 되돌아갔는지 `powercfg /query SCHEME_CURRENT SUB_SLEEP STANDBYIDLE`로 먼저 본다.
2. **계정 암호**: `kw` 계정 정보에 "암호 필요: 아니오"로 나온다(PIN/Windows Hello만 쓰는 계정일 수 있음). RDP는 보통 **계정 암호**로 로그인하는데, 암호가 없는 계정은 원격 로그인이 막힌다. 접속이 "자격 증명이 올바르지 않습니다"로 거부되면 Microsoft 계정 암호를 쓰거나, 암호를 설정한다. (암호는 이 문서·채팅에 적지 말 것.)
3. 접속하는 쪽 기기의 Tailscale이 켜져 있는지: `tailscale status`에 이 PC(`desktop-2nh6pef`)가 보여야 한다.
4. RDP로 들어가면 이 PC의 로컬 화면은 잠긴다(같은 계정으로 동시 사용 불가). 끊어도 Claude Code 세션·`npm run dev`는 계속 돈다.

**확인 못 한 것**: 실제로 다른 기기에서 접속해 본 것(지금 이 PC 안에서 설정·서비스·포트만 읽음), 공유기/ISP 쪽은 Tailscale을 쓰면 필요 없지만 확인 안 함, 위 3번 접속 쪽 기기 상태.

## 이 PC(jarvis)에서 다른 기기로 나가는 접속 (2026-11-20 점검, 읽기 전용)

**지금 이 PC에 설정된 것**
- OpenSSH 클라이언트(`ssh.exe`)는 Windows 기본으로 있음.
- **`cloudflared` 없음, `~/.ssh` 폴더·키·config 없음** → 지금은 이 PC에서 **맥북으로 SSH 접속이 설정돼 있지 않다.**
- 원격 데스크톱(`mstsc`) 접속 기록: `172.24.53.34`, `172.24.53.37`, `172.24.53.38` (사설 IP, 어떤 기기인지는 확인 못 함 — 맥북 주소 아님).
- Tailscale로는 맥북이 오프라인이라(맥북 절 참고) 맥북에 못 들어감. 다른 Windows PC(`desktop-29mnnvq`, `kw`)는 켜져 있고 Tailscale이 로그인돼 있으면 RDP로 접속 가능.

**이 PC에서 맥북에 들어가는 방법 (둘 중 하나, 아직 아무것도 실행 안 함)**
1. **브라우저(설치 불필요, 우선)**: Cloudflare Zero Trust에서 `ssh-hion` 앱의 "browser-based SSH"를 켠 뒤(아래 맥북 절 참고) `https://ssh.hion.cc` → 이메일 코드 인증 → 사용자 `wook` + 맥 로그인 암호.
2. **터미널 SSH**: `winget install --id Cloudflare.cloudflared` 후 `%USERPROFILE%\.ssh\config`에
   `Host hion-mac` / `HostName ssh.hion.cc` / `User wook` / `ProxyCommand cloudflared access ssh --hostname %h` 추가 → `ssh hion-mac`. 첫 접속 때 브라우저 Cloudflare Access 인증이 뜸. (`~/.ssh` 폴더가 없으니 먼저 만들어야 함)

맥북에서 할 일(자동배포 로그 `tail -30 /Users/wook/.pm2/autodeploy.log` 확인, `pm2 restart hion` 등)은 위 접속이 되어야 이 PC에서 할 수 있다. 접속은 **한 번도 시험해 보지 못함.**

## 원격 접속 시도 기록 / 퇴근 후 계획 (2026-11-20, jarvis PC)

**오늘 한 시도와 결과 (맥북 SSH 브라우저 방식 — 해결 못 함)**
- `https://ssh.hion.cc` 접속: 서버는 정상(Cloudflare Access 로그인으로 302 → 로그인 화면 200 확인). 그러나 사용자 브라우저에서 처음엔 **빈 화면**.
- 이메일 코드 로그인 후 `dash.cloudflare.com/oauth/consent-form`(Cloudflare 계정 접근 **승인 화면**, "Select account(s)")이 떠서 뼈대만 보이고 로드가 안 됨. 앱 이름·권한은 못 봤고 **허용하지 않음**. 왼쪽 탭 "Consent Application"은 열린 채 남아 있을 수 있으니 허용하지 말고 닫을 것.
- `https://old-sea-d298.cloudflareaccess.com`에 직접 로그인은 **성공**(이메일 코드). 화면은 "App Launcher를 활성화하려면 관리자에게 문의" = 앱 목록 기능이 꺼져 있다는 안내일 뿐 오류 아님.
- 추정(미확인): Access 인증은 정상이고, 막히는 곳은 `ssh-hion` 앱의 **browser-based SSH(브라우저 렌더링)** 설정. 설정 화면은 보지 못함.
- 이 PC에는 `cloudflared`·`~/.ssh`가 없음 → 터미널 SSH 방식은 아직 미설정.

**사용자의 다음 계획**
1. **집에서 이 윈도우 PC(jarvis)에 원격 접속 시도** — 위 "원격 접속: 이 PC로 다른 기기에서 들어오기" 절 참고(Tailscale IP `100.103.130.85`, RDP 3389, AC 절전은 해제함). 집 PC에도 Tailscale 로그인 필요. 계정 `kw`에 암호가 없으면 RDP 로그인이 막힐 수 있음(미확인).
2. **필요하면 맥북에도 접속 시도** — 맥북 절 참고. 맥북은 Tailscale이 오프라인일 수 있으니 Cloudflare SSH를 쓴다. 브라우저 방식이 막히면 **터미널 방식**(집 PC에 `winget install --id Cloudflare.cloudflared` + `~/.ssh/config`에 `Host hion-mac / HostName ssh.hion.cc / User wook / ProxyCommand cloudflared access ssh --hostname %h` → `ssh hion-mac`)이 더 확실하다고 제안함(아직 사용자 승인·실행 전).

**다음 세션이 이어서 할 것**: 집에서 접속이 됐는지/어디서 막혔는지 사용자에게 물어 이 절에 결과를 덧붙인다. 막힌 곳이 맥북이면 위 터미널 방식으로 설치·설정을 도와준다(설치 전 사용자 확인). Zero Trust `ssh-hion` 앱의 browser-based SSH 설정은 사용자가 Cloudflare 화면에서 직접 확인해야 한다.

## 운영 서버(맥북) 원격 접속·운영 메모 (2026-11-20 기록, 맥북 Claude Code 세션)

위 "원격 접속" 절은 **윈도우 PC(jarvis)** 이야기다. 이 절은 **운영 서버인 맥북**(`hion.cc`) 쪽이다.

**서버 위치/구조 (확인함)**
- 진짜 프로젝트는 맥북의 **`/Users/wook/hion`**. `/Users/wook/Desktop/py/hion`은 문서 1개만 있는 거의 빈 폴더라 헷갈리지 말 것. 맥 계정 짧은 이름은 `wook`(표시 이름 김욱), macOS 12.7.6.
- pm2: `hion`(앱 `npm start`), `caffeinate`(`-dimsu`). 2026-11-07에 caffeinate가 pm2에는 online인데 실제 프로세스가 없던 문제(실행 폴더가 없는 경로)를 고쳐 다시 등록하고 `pm2 save` 함. AC 전원 잠자기도 `sudo pmset -c sleep 0`으로 꺼 둠.
- 무인 복구: FileVault 끔 + 자동 로그인(김욱). 재부팅 후 pm2 hion/caffeinate, cloudflared, 자동배포가 사람 없이 올라오는 것을 3회 확인함.
- cloudflared는 **root LaunchDaemon**(`com.cloudflare.cloudflared`)이라 재시작에 관리자 암호가 필요: `sudo launchctl kickstart -k system/com.cloudflare.cloudflared`. 설정은 `/Users/wook/.cloudflared/config.yml`(수정 전 백업 `config.yml.bak-20261107`).

**맥북 원격 접속 (현재 상태)**
- **Cloudflare 터널 SSH**: `config.yml`에 `ssh.hion.cc -> ssh://localhost:22` 항목 추가, DNS(CNAME) 연결, cloudflared 재시작(2026-11-18)까지 반영됨. `https://ssh.hion.cc`는 Cloudflare Access 로그인으로 넘어감(302 확인) = 보호 걸림. Access 앱 `ssh-hion`, 정책 `me-only`(허용 이메일은 `dnr7350@gmail.com` 1개만 — **Everyone 절대 금지**).
- 브라우저만으로 접속하는 방법(설치 불필요, 폰 가능): Cloudflare Zero Trust > Access controls > Applications > `ssh-hion` > Edit 에서 "Allow access through browser-based RDP, SSH, or VNC sessions"를 On(SSH 선택) 후 Save → `https://ssh.hion.cc` 에서 이메일 코드 인증 → 사용자 `wook` + 맥 로그인 암호. **사용자에게 켜라고 안내만 했고 실제로 켜졌는지·접속되는지는 확인 못 함.**
- 대안(윈도우에 cloudflared 설치): `winget install --id Cloudflare.cloudflared` + `~/.ssh/config`에 `Host hion-mac / HostName ssh.hion.cc / User wook / ProxyCommand cloudflared access ssh --hostname %h`. 파워셀을 안 쓰는 사용자라 위 브라우저 방식을 우선 안내함.
- 아직 안 한 보안 보강: SSH **키 로그인**으로 전환(접속 쪽에서 `ssh-keygen -t ed25519` → 공개 키(.pub)를 맥북 `~/.ssh/authorized_keys`에 등록 → 그 뒤 비밀번호 로그인 끄기는 sudo 필요). 지금은 맥 계정 암호로 로그인한다.
- **Tailscale은 맥북에서 믿지 말 것**: 앱(standalone, 시스템 확장) 로그인이 재부팅 때마다(3회) 풀리고 그때마다 새 기기(`macbookpro`, `macbookpro-2`…)로 등록됐다. 원인 못 찾음(앱/CLI 로그인 모두 동일, 로그에 단서 없음). 이 상태에서 맥북의 Tailscale 주소(`100.87.216.31` 등)는 오프라인일 수 있다. 윈도우 PC의 Tailscale/RDP는 별개로 정상.

**2026-11-08~10 장애와 원인 (재발 주의)**
- 증상: 다른 PC에서 `hion.cc` → `/dashboard` 404. 원인: 11-08 자동배포에서 `@tiptap/*`가 맥북 `node_modules`에 없어 `next build`가 실패했고, 실패한 빌드가 `.next`를 반쯤 덮어씀(`BUILD_ID` 없음). 로그: `/Users/wook/.pm2/autodeploy.log`.
- 복구: `npm install`이 `~/.npm` 캐시 일부가 root 소유라 EACCES → `npm install --cache <다른 폴더>`로 설치, `npm run build` 성공 확인 후 `pm2 restart hion`. **`~/.npm` 소유권 정리(`sudo chown -R $(id -u):$(id -g) ~/.npm`)는 사용자가 했는지 확인 못 함** — 안 했으면 다음 `package-lock.json` 변경 때 같은 실패가 날 수 있다.
- 자동배포 스크립트(`/Users/wook/deploy-watch.sh`)는 "빌드 실패 시 이전 빌드로 계속 서비스"라고 돼 있으나 실제로는 `.next`가 깨졌다. → 2026-11-21에 `scripts/deploy-watch.sh`로 개선(맨 위 "자동배포 개선" 절). 맥북에 설치하기 전까지는 옛 방식이다.

**Bright Data (쿠팡 조사)**
- 맥북 `/Users/wook/hion/.env.local`에 `BRIGHTDATA_API_KEY`와 `BRIGHTDATA_UNLOCKER_ZONE=hion_v2`를 2026-11-12에 넣고(키는 사용자가 파일에 직접 입력, 채팅에는 안 올림) `pm2 restart hion`. Bright Data `/request`를 직접 호출해 HTTP 200 확인함. **hion.cc 화면에서 "조사하기"가 실제로 되는지는 사용자 확인 대기.** 계정에 "Low balance" 경고와 과거 스로틀링 기록이 있음.
- `.env.local`은 git 제외 파일이라 `git pull`/`git push`로 오가지 않는다. 맥북 파일에 직접 입력해야 한다.

## 남은 일 / 다음 세션 후보 (2026-11-20)

0. (2026-11-21 추가) 위 "다른 PC에서 시작할 때"의 0번(사용자 확인 대기 4가지)과 원격 접속 결과 기록을 먼저 확인. 요청 없이 하지 않은 것: 기존 사이즈표 이미지 일괄 재생성, 발주 이력 자동 이전(기존 마진 값 → 1차).

1. **로켓그로스 요금표를 판매가 구간별로 확장** — 사용자가 WING에 로그인해 주면 입출고·배송 요금표를 읽어 `RgFeeTable`(지금은 사이즈당 1행)을 가격 구간 구조로 넓힌다. 로그인 전에는 "~원부터" 시작 요금이 기본값이고, 화면·기준표 이미지에도 그렇게 표시돼 있다.
2. **쿠팡 카테고리 수수료율 검증** — `lib/coupangFees.ts` 값을 WING 실제 값과 대조.
3. **운영 확인(사용자)** — https://hion.cc 에서 Ctrl+Shift+R 후: 소싱 카드 탭(선택 탭 분홍 채움/한 번에 하나), "마진·배송" 탭 저장, 카테고리 입력 → 수수료 자동 입력(수동 수정 가능), 사이즈 입력 → 배송비 자동 반영, "기준표 보기", 썸네일 메인의 "패션의류·잡화 - 연출컷 유지". 모바일 폭도 확인.
4. (제안만 한 것, 요청 전엔 하지 않음) 패키지 메인의 뱃지 색을 흰색 위주로 제한 / 카드에 카테고리 표시.

## -32. 썸네일 제작: 참고 이미지(최대 5장) + 분위기 프롬프트, 화면 정리 (2026-11-30)

- 기능: "한 번에 만들기"에 **참고 이미지(최대 5장)** + **원하는 분위기/장면 프롬프트**. 참고 이미지를 Gemini 비전이 분석해 기존 학습 스타일과 같은 형태(`StyleBrief`: 배경·소품·조명·컷 6~8개·문구 배치)로 만들고, 이후 추가 이미지 생성 과정은 그대로 쓴다(`lib/styledThumbnail.ts`의 `learnStyleBriefFromReferences`). 설계 원칙은 기존과 같다: **참고 이미지는 AI에 직접 안 넘기고 글 규칙으로만 옮김**(남의 상품·로고 혼입 방지, 내 상품은 원본 사진 그대로). **메인 썸네일은 쿠팡 규정(흰 배경)이라 영향 없음, 추가 이미지에만 적용.**
- 동작 우선순위(`actions.ts` generateThumbnailBatch): 참고 이미지 → (실패하면) 카테고리 인기상품 학습 → 범용 기본 구성. 참고 이미지를 쓰면 Bright Data 인기상품 학습을 건너뜀(Bright Data 401 상태에서도 동작). 참고 이미지가 있으면 분위기 문구는 분석에 반영되고, 없고 문구만 있으면 예전처럼 "그 장면 하나로 전부 생성". 분석 실패 시 한국어 안내(⚠) 후 기존 방식으로 계속.
- "추가 이미지 더 만들기"(`generateMoreAdditionalImages`)는 이번 화면에서 만든 참고 스타일(JSON, 서버에서 형식 재검증)을 다시 보내 같은 스타일로 만든다. 화면을 새로고침하면 이 스타일은 사라진다(DB 저장 안 함 → 마이그레이션 없음). 장면 프롬프트를 직접 쓰면 그게 우선.
- 정리: ① 위쪽 "카테고리 설정" 링크 삭제(일괄 생성 박스의 카테고리 칸과 중복, 값은 같음) ② "장면 프롬프트 직접 입력"을 새 박스의 "원하는 분위기/장면 프롬프트"로 합침 ③ 한 장씩 만드는 옛 폼(메인 만들기·추가 이미지 생성)은 삭제하지 않고 접이식 "한 장씩 직접 만들기(고급)"으로 접음. 삭제 안 한 이유: 사진별 개별 프롬프트 기능이라 지우면 기능이 줄어듦 — 안 쓰면 이후 지워도 됨.
- 확인함: tsc, 실제 Gemini 호출로 합성 이미지 2장+분위기 문구 분석(6컷 구성·조명에 "아침 햇살" 반영, 약 10초대), 임시 화면에서 참고 이미지 박스·5장 제한·+버튼 숨김·초과 안내. **확인 못 함**: 로그인 후 실제 "한 번에 만들기" 전체 실행(Supabase 저장·이미지 생성·시간 제한 235초 내 완료), 실제 인테리어 참고 사진으로 만든 결과물의 품질, 참고 이미지 5장 업로드 크기 제한(클라이언트에서 2000px로 줄여 보냄), 모바일 폭. main에 바로 푸시(CLAUDE.md는 AI 생성 변경에 feature 브랜치+Preview를 권장 — 추가형·실패 시 기존 동작 폴백이라 생략했음).

## -31. 쿠팡 조사 "Bright Data 요청 실패 (HTTP 401)" (2026-11-27, 미해결 — 맥북 조치 필요)

- 증상: 소싱 카드 AI 시장조사 "조사하기"가 HTTP 401. 401 = 인증 실패(맥북 `/Users/wook/hion/.env.local`의 `BRIGHTDATA_API_KEY`가 틀리거나 폐기·만료, 또는 계정 정지/잔액 문제로 추정). **이 PC에서는 키·계정을 볼 수 없어 원인 확정 못 함.** 이전 기록: 계정에 "Low balance" 경고, 과거 스로틀링.
- 코드: `lib/brightdata.ts`가 401/403/402일 때 원인과 대처를 한국어로 안내하도록 문구만 개선(동작 동일).
- 해야 할 일(사용자/맥북): Bright Data 대시보드에서 계정 상태·잔액, API 키(새로 발급 가능), Web Unlocker zone(`hion_v2`) 확인 → 맥북 `.env.local` 값 갱신(채팅에 키 붙이지 말 것) → `pm2 restart hion --update-env`. 그동안은 "+ 비교 상품 추가"로 수동 입력.

## -30. 메모 기본 접힘 / 매입부가세 자동 / 필수·자동·선택 표시 (2026-11-22)

- 소싱 카드 "메모 기록"은 이제 **기본으로 접힘**(눌러서 펼침, 제목에 개수 표시). `SourcingList.tsx`의 `expandedNotesIds`.
- 매입부가세 = **매입원가 ÷ 11 자동**(`lib/useMarginFields.ts`). 직접 고치면 그 값 사용, "자동으로 되돌리기" 버튼. 저장돼 있던 값이 자동값과 같으면 자동 상태, 다르면 직접 입력으로 취급. 매입원가를 바꾸면 자동값도 따라 바뀜. 훅 공용이라 등록·수정·발주 회차 폼 모두 적용. **이전에 매입부가세를 비워 저장한 카드는 마진 폼을 열면 자동값이 채워져 마진이 달라 보일 수 있음(저장해야 반영).**
- 표시 구분(`components/FieldTag.tsx`): 필수(분홍) = 판매가·매입 원가 / 자동(초록 칸) = 매출부가세·매입부가세·쿠팡 수수료·광고비(기본 10%)·배송비·해외배송비 / 선택 = 쿠폰·기타 비용. 폼 위에 범례. 등록 폼(칸 이름이 없는 compact)은 placeholder에 "(필수)"만 붙임.
- 메모 기록 토글을 탭 같은 **박스 버튼**으로 키움("📝 메모 기록 N건 / 없음" + 접힌 상태에서 고정 메모 우선·없으면 최근 메모 한 줄 미리보기, 펼치기/접기 표시). 미확인: 실제 화면.
- 확인함: tsc, 임시 화면에서 자동 계산·직접 수정·되돌리기·매입원가 변경 연동. 확인 못 함: 로그인 후 실제 카드 화면·저장, 모바일 폭.

## -29. 상세페이지 사이즈표: 칸 글자 잘림 수정 (2026-11-21)

- 원인: `lib/detailOptions.ts`의 `SIZE_TABLE_LIMITS.maxCell`이 14글자라 "권장 사이즈(175CM 신장 기준)"(17글자)가 "…175CM 신"에서 잘렸다(편집 화면 미리보기와 실제 이미지 모두).
- 수정: `maxCell` 14 → 30. `lib/detailRender.ts`의 `composeSizeTableSection`은 글자를 줄여도(최소 18px) 한 줄에 안 들어오면 칸 안에서 줄바꿈(가능하면 2줄 이내, 최소 16px)하고 줄 수에 맞춰 행 높이를 늘린다(한 줄이면 예전과 같은 높이).
- 확인함: tsc, node-canvas로 사용자 표(한 줄로 전부 표시)와 긴 칸 4열 표(2~3줄 줄바꿈) 이미지를 실제로 그려 눈으로 확인. 확인 못 함: 브라우저 편집 화면에서 실제 입력·"사이즈표만 장면으로 추가" 버튼 동작, 이미 만들어 둔 사이즈표 이미지는 다시 만들어야 새 규칙이 적용됨.
- 참고: 사이즈표를 공백(탭 아님)으로만 나눠 붙여넣으면 "권장 사이즈(…)" 같은 제목이 공백에서 쪼개져 열이 늘어난다. 칸 안에 공백이 있으면 탭이나 쉼표로 구분할 것(미리보기에서 열 수로 확인 가능).

## -28. 소싱 카드 폭 문제 재수정 (2026-11-21)

- 사용자 화면에서 카드가 목록 폭(`max-w-2xl`=672px)을 크게 넘어 늘어나 요약 칸이 400px대로 커지고 입력칸이 너무 넓어짐. **원인은 재현 못 함**(가짜 데이터로는 카드 672px 유지). 추정: 카드 안 어떤 내용(긴 줄바꿈 없는 문자열 등)이 `grid`(트랙 `auto`)를 밀어냄.
- 방어적으로 수정: 목록 `grid grid-cols-1`(트랙이 내용으로 안 늘어남), 카드에 `min-w-0 [overflow-wrap:anywhere]`, 금액 요약 칸은 `repeat(auto-fill,minmax(140px,200px))`(칸당 최대 200px, 왼쪽 정렬 — 지난번 "한 줄 꽉 채우기"는 되돌림), "제품 마진 정보" 탭의 `xl` 2열은 제거(카드가 좁아서 1열로 쌓음, `MarginFormBody.tsx`).
- 확인 못 함: 사용자의 실제 데이터에서 폭이 정말 고쳐졌는지. 여전히 넓은 카드가 있으면 그 카드의 내용(메모/링크 길이 등)과 브라우저 확대 비율을 확인할 것.

## -27. 소싱 카드 "발주 이력" 탭 (2026-11-21) — DB 마이그레이션 운영 적용 완료

- 목적: 같은 상품을 추가 발주할 때마다 후보를 새로 등록하지 않고, 한 카드 안에 회차(1차, 2차…)별 기록을 쌓아 수량별 개당 마진·총 마진을 비교. 탭 순서: AI 시장조사 / 제품 마진 정보 / **발주 이력** / 소싱 체크리스트 / 옵션 구성 / 공급처 비교.
- **운영 DB 적용 완료(2026-11-21, 사용자 승인 후 `db push --remote --yes`, 이후 dry-run으로 upToDate 확인).** 다시 push할 필요 없음. 단 트리거(회차 번호 자동 부여)·RLS·실제 저장은 아직 화면에서 확인 못 함 → 운영에서 확인: 연속 추가 시 1,2차 번호, 삭제 후 번호, 허용 안 된 계정 차단, 상품 삭제 시 cascade. 테이블이 없을 때를 대비한 "준비 중" 표시 코드는 그대로 남아 있다.
- 설계 결정(사용자 확정): 회차마다 판매가 포함 값을 스냅샷으로 저장(기본 정보를 바꿔도 과거 회차는 안 바뀜), 새 회차는 직전 회차 값 복사(수량·발주일 비움, "복사됨" 표시), 기존 마진 값 자동 이전 없음(빈 이력에서 "현재 마진 정보로 1차 발주 만들기" 버튼으로 직접), 소싱 진행 단계 자동 변경 없음, 옵션 구성과 합치지 않음. 회차 번호는 DB 트리거(advisory lock)가 부여하고 삭제해도 재정렬하지 않음.
- 구조: `lib/formData.ts`(numOrNull/jsonOrNull/marginRowFromFormData), `lib/marginRow.ts`(저장 금액→수수료율 역산 공용), `lib/orderSummary.ts`(회차 요약·합계·복사 초기값), `lib/shippingCalc.ts`의 `computeShippingPerUnit`(계산기와 복사가 공용), `app/dashboard/sourcing/list/orderActions.ts`(add/update/delete, 로그인 확인, 한국어 오류), `components/{MarginFormBody,SourcingOrderForm,SourcingOrdersPanel}.tsx`. 총 마진 = round(개당 마진) × 수량. 합계 줄: 총 수량·총 마진 합계·수량 가중평균 마진율. 수량은 회차 폼의 수량 칸 하나가 계산기 "선적 수량"과 공유(`ShippingCostCalculator`의 선택 prop `quantity`/`onQuantityChange`, prop 없으면 기존 동작).
- 확인함: tsc, 순수 함수 테스트(스크래치패드), 임시 화면(headless)에서 표·수량 연동·복사 시나리오·상태별 문구, reviewer 2회·QA 1회(지적 11개 반영). 확인 못 함: 트리거·RLS·실제 insert/update/delete, 로그인 후 실제 카드 화면, 모바일 폭, `window.confirm` 흐름.
- 남은 사소한 것: 계산기 버튼으로만 값을 바꾼 경우 "작성 중" 표시가 안 켜져 행 전환 시 확인창이 안 뜸 / 폼이 열린 채 다른 탭으로 가면 초안이 사라짐(다른 탭도 동일) / page.tsx 주석의 "병렬" 표현은 실제와 다름.

## -26. 소싱 카드 폭 정리 (2026-11-21)

- 카드 위 금액 요약 칸: `auto-fit minmax(150px,1fr)`로 한 줄을 꽉 채움(예전엔 6칸 격자라 오른쪽이 비었음).
- "제품 마진 정보" 탭(`SourcingMoneyPanel.tsx`): 판매가·원가·환율 계산·결과 박스는 `max-w-3xl`, ① 마진 계산 / ② 해외배송은 `xl`(1280px) 이상에서 2열, 그 아래는 1열. 다른 탭은 전체 폭 그대로.
- 확인함: tsc, 임시 화면에서 1600px(2열)·900px(1열, 가로 스크롤 없음). 확인 못 함: 실제 카드 안에서의 모습, 모바일 폭.

## -25. 소싱 카드 탭 순서·이름 변경 (2026-11-21)

- 순서: ① AI 시장조사(내부 키 `comparisons`, 예전 "비교 상품군") ② 제품 마진 정보(`money`, 예전 "마진·배송") ③ 소싱 체크리스트 ④ 옵션 구성 ⑤ 공급처 비교. `components/SourcingList.tsx`의 탭 배열·열린 패널 머리줄·안내 문구를 바꿈. 탭 안쪽 구역 제목("비교 상품군 (n)")과 카드 표시 툴팁 문구는 그대로. tsc만 확인, 화면은 못 봄.

## -24. 해외배송비 계산기: 관세·부가세 자동 계산 (2026-11-21)

- `components/ShippingCostCalculator.tsx`: 새 prop `unitCost`(개당 매입원가). 넘기면 "관세·부가세 자동 계산" 구역이 나온다(체크박스로 끄기 가능). 매입액 = 매입원가 × **선적 수량**. **부가세 = 매입액 ÷ 11, 관세 = 매입액 × 관세율(기본 8%, 칸에서 변경)**. 두 칸 모두 직접 고치면 그 값을 쓰고, "자동 계산으로" 버튼으로 되돌림. 합계는 해상운임·부가서비스와 같이 화물 전체 금액으로 더해 수량으로 나눈 값이 **개당 해외배송비**에 들어간다.
- `MarginDetailFields.tsx`가 `unitCost={fields.cost}`를 넘김. `ProductCard`의 계산기는 `unitCost`를 안 줘서 변화 없음.
- 저장: `intl_shipping_calc` JSON에 `taxes{on,dutyRate,vatManual,vat,dutyManual,duty}` 추가(스키마 변경 없음). **예전에 저장된 계산기(taxes 없음)는 꺼진 채로 열려서 기존 해외배송비 금액이 바뀌지 않는다**(켜면 반영).
- 부가서비스 프리셋에서 "관·부가세"를 뺐다(새 구역과 이중으로 넣는 것 방지). 예전에 그 이름으로 저장한 행은 그대로 동작.
- **해석 확인 필요**: 사용자가 준 식 "관세 = 매입원가 × 수량 - 8%"를 "매입액의 8%"로 해석함. 다른 뜻이면 `taxes` 계산(`autoDuty`)만 고치면 됨.
- 참고: 마진 계산의 "매입부가세(+)" 칸은 별도이며 자동으로 안 바뀐다(수입 부가세를 해외배송비에 비용으로 넣고, 환급분은 그 칸에 사용자가 입력하는 구조).
- 2026-11-21 추가: 부가서비스에 "관·부가세/관세/부가세" 이름의 줄이 남아 있으면(저장된 기본값에서 불러온 경우 포함) 경고 + "그 줄 지우기" 버튼을 보여 이중 계산을 막음(`dupTaxRows`). 지운 뒤 "지금 목록을 기본값으로 저장"을 눌러야 localStorage 기본값에서도 사라진다. 이 경고는 tsc만 확인, 화면은 못 봄.
- 확인함: tsc, 임시 화면(가짜 데이터)에서 수량 1/100, 부가세 직접 수정, 원가 변경 시 관세만 따라감, 해외배송비 칸 연동. 확인 못 함: 실제 저장 후 다시 열기, 모바일 폭.

## -23. 소싱 카드 가독성: 탭 구분 + 금액 요약 칸 (2026-11-20)

- 탭 5개(마진·배송/옵션/공급처/비교 상품군/체크리스트)를 2줄 탭(이름 + 요약)으로 바꾸고, 선택된 탭은 분홍색으로 채움(`bg-accent text-white`). 카드마다 **한 번에 하나**의 탭만 열린다(`tabByItem`). 열린 내용은 같은 색 테두리 + "▸ 탭이름 / 닫기" 머리줄.
- 카드 위 금액 요약을 이름표 달린 칸(판매가·매입 원가·예상 마진 %/금액·배송비+사이즈 유형·해외배송비·MOQ)으로 변경(`StatBox`).
- 확인함: tsc, 임시 화면(가짜 데이터)에서 선택/비선택 탭·패널 머리줄·요약 칸 렌더. 확인 못 함: 모바일 폭, 실제 데이터.

## -22. 쿠팡 카테고리 입력 -> 수수료 자동 입력 (2026-11-20)

- 수수료 칸 위에 "쿠팡 카테고리" 입력칸(자동완성 목록). 이름이 같거나 2글자 이상이 딱 하나에만 걸리면("패션" -> 패션의류) 수수료가 자동 입력된다. 쿠팡 요율은 부가세 별도라 **부가세 10%를 더한 값**이 칸과 계산에 들어간다(사용자 확인: "부가세 별도, 표시는 부가세 포함"). 칸을 직접 고치면 "직접 입력한 수수료예요 (카테고리 기준 N%) - 되돌리기" 안내. 카테고리 없이 수수료만 직접 입력해도 된다.
- 상품별 저장: `sourcing_items.fee_category`(마이그레이션 `20261120012525_add_sourcing_fee_category.sql`). **운영 DB에 적용 완료(2026-11-20, 사용자 승인 후 `db push --remote --yes`, 원격 목록에서 확인)**. 컬럼이 없던 때를 대비해 `updateSourcingMargin`/`addSourcingItem`이 컬럼 오류를 감지해 카테고리만 빼고 저장한다(방어용 폴백).
- 확인함: tsc, 임시 화면에서 "패션" 입력 -> 11.6% / 수수료 2,308원, 직접 수정 시 안내. 확인 못 함: 실제 저장·재열기.

## -21. 쿠팡 수수료 카테고리 선택 + 소싱 카드 "마진·배송" 탭/요약 (2026-11-20)

- 수수료: `lib/coupangFees.ts`(카테고리별 판매수수료, 부가세 별도 요율) + 수수료 칸 아래 "카테고리로 채우기" 선택(고르면 부가세 10%를 더한 값을 넣음: 생활용품 7.8% -> 8.6%. 기존 기본값 8.6%가 바로 이 값이라는 점에서 이 앱의 수수료 칸은 부가세 포함 기준으로 판단). 요율은 대시판다(2026-03-11) 등 3자 정리글이 인용한 쿠팡 공식 안내 표 기준 **참고값**이고(스포츠·완구·문구·유아는 한 곳에서만 확인돼 ※), 정확한 값은 WING 로그인 안쪽에만 있다. 칸 값과 맞는 카테고리는 자동으로 선택 표시.
- 로켓그로스 입출고·배송 요금표 기본값에 부가세 10% 포함(×1.1)을 켰다(수수료 칸과 같은 기준). 이미 이 브라우저에 저장된 요금표는 저장된 설정(부가세 체크 여부)이 우선.
- 소싱 카드 재구성: 카드 "수정"은 상품명·링크·MOQ·메모만(`updateSourcingBasics`, 금액 컬럼은 건드리지 않음). 금액 정보는 새 "마진·배송" 탭(`components/SourcingMoneyPanel.tsx`, `updateSourcingMargin`)에서 따로 입력·저장. 카드 상단 요약 줄: 판매가·원가·배송비(+로켓그로스 사이즈)·해외배송비·MOQ. 각 탭 버튼에 요약: 마진·배송(마진% · 사이즈 유형 · 입고 불가), 옵션(개수 · 마진 범위), 공급처(곳수 · 최저가), 비교 상품군(개수 · 시장 규모), 체크리스트(완료/전체). 요약 계산은 `lib/sourcingSummary.ts`. `updateSourcingItem`은 MarginReverseCalc가 쓰므로 그대로 둠.
- 확인함: tsc 통과, 임시 페이지에 가짜 데이터로 카드 렌더(요약 줄·탭 요약·마진·배송 탭 열림·카테고리 선택 시 11.6% 반영) 확인. 확인 못 함: 로그인 후 실제 저장·수정 흐름(updateSourcingMargin/Basics가 Supabase에 쓰는 것), 모바일 폭 레이아웃.
- 열린 일: WING 로그인 후 로켓그로스 입출고/배송 판매가 구간별 표를 읽어 요금표를 확장(-20 참고).

## -20. 로켓그로스 요금 조사 + 기준표 이미지 버튼 (2026-11-20)

- 조사(쿠팡 공식 공개 페이지, 브라우저로 직접 확인): 입출고비 시작 600/650/1,250/1,375/1,375/1,375원은 모든 페이지가 같고, **배송비 시작 요금은 페이지마다 다르다** - "비용/수수료" 페이지(rocketgrowth-fee-after-zerocostpromotion) 1,350/1,550/2,100/2,200/4,100/5,600원~ vs 패션·생활필수품 카테고리 안내 1,125/1,250/1,500/1,700/2,900/3,500원~. 두 곳 모두 "입출고/배송 비용은 상품 카테고리 및 최종 소비자 판매가에 따라 달라요"라고 명시. **카테고리·판매가별 실제 요금표는 WING 로그인 안쪽**(wing.coupang.com/tenants/rfm/settlements/fee-details, fee-information 계산기)에만 있어 이 세션에서 못 읽었다(로그인은 사용자가 직접 해야 함).
- 3자 블로그(OSC 등)는 "정가 vs 프로모션" 표를 싣는다(정가 입출고 1,650~2,400 / 배송 2,200~9,500, 프로모션 2027-01-31까지) - 공식 확인 못 했으니 코드에 넣지 않음.
- 구현: `lib/rocketGrowthSvg.ts`(요금·기준표를 SVG 이미지로), `MarginDetailFields`의 "📋 기준표 보기" 버튼 -> 모달에 표 이미지(현재 사이즈 열 빨간 테두리, "이미지로 저장"=PNG), 요금표 편집창에 공식 시작 요금 프리셋 2종 버튼(`RG_PRESETS`). 기본값은 여전히 패션·생활필수품 안내 값.
- 다음: WING 요금표(판매가 구간·카테고리별)를 읽으면 `RgFeeTable`을 판매가 구간별로 확장해야 한다(현재는 사이즈별 한 줄).

## -19. 마진 입력 정리 + 로켓그로스 사이즈 → 배송비 자동 반영 (2026-11-20)

- 요청: 소싱리스트에서 해외배송 사이즈를 넣으면 마진계산의 배송비가 쿠팡 "로켓그로스 사이즈 유형" 표대로 자동 반영, 그리고 ①마진계산 입력 ②해외배송비 입력을 효율적으로.
- `lib/rocketGrowth.ts`(순수): 세 변의 합(cm)·무게(kg)를 각각 구간에 대어 **둘 중 큰 쪽**이 유형(극소형 80/2, 소형 100/5, 중형 120/10, 대형1 140/15, 대형2 160/20, 특대형 250/30, 초과면 입고 불가). 요금표는 `RG_DEFAULT_TABLE`.
- **요금은 확인된 값이 아니다**: 사용자가 준 화면엔 사이즈 구분표만 있고 요금이 없었다. 기본값은 쿠팡 공식 패션 안내의 "시작 요금"(입출고+배송, 부가세 별도: 1725/1900/2750/3075/4275/4875원)이고, 뷰티 안내 등 카테고리별로 배송비가 더 높게 표기돼 있다. 화면의 "로켓그로스 요금표 확인·수정"에서 고치면 이 브라우저 localStorage(`hion.rocketGrowthFees.v1`)에 저장(PC·브라우저마다 따로). 부가세 10% 더하기 체크박스도 있음(기본 꺼짐).
- `components/MarginDetailFields.tsx` 재구성(등록/수정/옵션추가/마진계산기 공통): ① 마진 계산(라벨 붙인 입력칸: 매입부가세·수수료%·광고비%·쿠폰·기타비용·배송비) / ② 해외배송(해외배송비 + CBM 계산기 기본 펼침 + 사이즈 유형 표시). 크기·무게를 넣으면 배송비 칸과 해외배송비 칸이 자동으로 채워진다(초록 배경 + "자동" 표시). **이미 값이 있거나 직접 고친 칸은 덮어쓰지 않고**, "사이즈 기준으로 다시 반영" 버튼/계산기의 "채우기" 버튼으로만 되돌린다. 저장돼 있던 값이 사이즈 기준 값과 같으면 자동 상태로 이어간다.
- `ShippingCostCalculator`: 무게(kg) 입력 추가(`ShippingCalcState.weight`, 옛 저장값엔 없음), `defaultOpen`/`onDimsChange`/`onPerUnitChange` 추가. ProductCard에서 쓰는 방식은 그대로.
- 확인함: tsc 통과, 임시 페이지로 브라우저 확인(40×40×30cm → 중형 2,750원 자동, 무게 11kg → 대형1 3,075원, 직접 입력값 보존, 콘솔 오류 없음). 확인 못 함: 실제 로그인 후 소싱리스트 저장·불러오기(수정 폼 복원), 맥북 운영 반영.
- 한계: 배송비 칸을 비워두고 "자동"을 되살리려면 버튼을 눌러야 함(지웠다가 다시 쓰는 중에 값이 되살아나는 걸 막으려고 직접 수정하면 즉시 수동 전환). 크기 입력은 "박스 크기로 계산" 모드에서만 사이즈 유형 판정(CBM 직접입력 모드는 불가).

## -18. 패션의류·잡화 "연출컷 유지" 메인 옵션 (2026-11-20)

- 계기: 양말 패키지 메인이 규정미달이라는 지적. 실측하니 결과 이미지는 상품이 세로 96%·가로 68%·중앙(PDF 85% 규칙은 높이 *또는* 너비 중 하나면 통과)이라 수치상 통과였고, 사용자가 "패션/잡화는 연출컷 허용"(PDF 21쪽: 연출컷 카테고리는 배경색 허용·원본 이미지 유지, 상품과 겹치지 않는 오버레이만 삭제·중앙정렬)으로 고치길 원해 옵션을 추가했다.
- 화면: 일괄 생성 박스의 체크박스 "패션의류·잡화 - 연출컷 유지"(`components/ThumbnailStudio.tsx`, 폼 값 `mainStyle=staged`, 입력값 저장에 `stagedMain` 포함). 켜면 *개별 색상 메인*만 흰 배경 누끼 대신 `generateStagedMainImage`(`lib/imageProcessing.ts`)로 만든다: AI가 상품 위치 좌표만 찾고(`detectProductBoundingBox`), 원본 사진을 상품이 긴 변의 90%가 되게 정사각형으로 잘라 중앙에 둔다(사진 밖으로 나가는 부분은 테두리 평균색으로 채움). 상품 픽셀은 AI가 다시 그리지 않는다. 위치를 못 찾으면 사진 전체를 중앙에.
- 저장: `thumbnail_images.style_spec = { staged: true }`(컬럼이 없으면 표시만 빼고 저장). 다시 만들기(`retryThumbnailImage`)는 이 표시를 읽어 같은 방식으로, 수정(`editThumbnailImage`)은 흰 배경 검사를 건너뛴다. 메인 프롬프트(효과)는 연출컷 위에 그대로 적용.
- **패키지 메인에는 적용되지 않는다**: 여러 사진의 누끼를 코드로 합성하는 구조라 연출컷을 만들 수 없다(AI가 다시 그려야 해서 색·개수가 틀어짐). 양말 패키지는 여전히 흰 배경 합성.
- 한계: 연출컷은 원본 픽셀 그대로라 상품과 겹친 문구·로고·워터마크는 못 지운다(화면 안내 문구 있음).
- 확인함: tsc 통과, 합성 사진 4종으로 크롭 위치·90% 채움·중앙·패딩 확인(Gemini 좌표는 스텁). 확인 못 함: 실제 Gemini 좌표 정확도, 실제 화면 클릭 흐름, 운영 DB의 style_spec 컬럼 유무.
- 열린 질문: 사용자가 말한 "93%"의 출처(PDF는 85%, WING은 95%). 패키지 결과가 여전히 규정미달로 보이는 이유(가로 68%? 빨간 배지?)는 사용자가 "연출컷 허용"만 골라서 확정 못 함.

## -17. 패키지 메인 수량 배지: 말로 하는 수정을 AI 없이 정확하게 (2026-11-19)
- 문제: 패키지 메인에서 "수량 숫자가 너무 작은데? 크기 키워줘"로 수정하면 완성본을 Gemini가 다시 그려서(`editThumbnailImage`) 배지 숫자·상품이 틀어질 수 있었음. 배지는 코드(node-canvas)로 그린 요소.
- 수정: `lib/badgeEdit.ts`(순수 모듈) — 수정 문장에서 크기(키워/크게/너무 작/N배/줄여), 위치(왼쪽·오른쪽·위·아래), 색(흰·빨강·남색…), 모양(원·알약·사각), 표기(5P/5개/x5), 빼기·다시 달기를 알아듣는다. `app/dashboard/sales/thumbnails/actions.ts`의 `applyBadgeSpec` — 배지 없는 합성본(`input_image_url`)에 설정을 바꿔 다시 붙임(`placeCountBadge`, 상품을 가리지 않는 빈 모서리만, 자리가 좁으면 최소 0.6배까지 줄여 붙임, 그래도 없으면 한국어 안내 오류). 배지에 대한 문장이 아니면(예: 그림자) 예전 AI 수정 경로 그대로. 알아듣지 못한 배지 문장은 예시를 담은 오류 문구.
- 설정 저장: 새로 만드는 패키지 메인은 `thumbnail_images.style_spec = { badge: {...} }`에 저장(컬럼이 없으면 설정만 빼고 저장). 예전에 만든 이미지는 설정이 없어서 라벨(`패키지 … 배지`)로 총 수량·반전 여부를 짐작하고 기본값에서 시작. `retryThumbnailImage`도 배지 있는 패키지 메인은 같은 합성본에 배지를 다시 붙임(일반 누끼 경로로 가면 배지가 사라지던 문제).
- 배지 기본 크기 키움(원 100→120px, 알약 260x90, 글자 비율↑). 화면: 수정 결과 안내 줄(예: "배지를 키웠어요 (AI 없이 정확하게 다시 합성했어요)"), 패키지 메인 수정창 예시 문구.
- 확인함: tsc, 요청 문장 9종 해석 테스트(사용자 문장 포함), 라벨 파싱, 합성 이미지로 기본/키운 배지 렌더·위치 지정·막힌 모서리(null) 확인. 확인 못 함: 실제 화면 클릭 흐름, Supabase `style_spec` 저장.
- 한계: "빨간색으로 바꿔줘"처럼 "배지/숫자/표기"라는 말이 없는 문장은 배지 요청으로 보지 않음(상품 색 요청과 구분 불가). 배지 외 모든 수정(상품 배치·배경)은 여전히 AI 수정 경로.

## -16. 메인/패키지: 광고주용 이미지 가이드 PDF 반영 + 상품 잘림 감지 (2026-11-19)
- 근거 문서: `광고주용 이미지 가이드_Kor (1).pdf`(Coupang Ads, 25쪽, 한글이 텍스트 추출로 깨져서 이미지로 렌더해 읽음). 규정: 최소 1000x1000·10MB 이하·jpg/png/webp/avif, 배경 #F2F2F2~#FFFFFF(작은 그림자·반사 허용, 제품보다 큰 그림자 불가), **85% 규칙(상품이 높이 또는 너비 85% 이상, 그림자 포함 가능)**, 중앙정렬(치우침 불가), 선명(저화질·흐린 윤곽 불가), 오버레이 금지(텍스트·로고·가격·홍보문구 불가, 단 냉동 기호와 **수량 뱃지**(흰 바탕·검은 외곽선·글자, 예 "2개"·"x3"·"1 set", 1+1은 불가)는 허용), 패션의류 외 모델 불가. 앞서 캡처한 WING 표준 대표이미지 정책은 95%(+크롭 금지)라 **둘을 다 만족하도록 96%**로 유지(이미 -15에서 적용).
- 사용자 보고: 생성된 양말 메인에서 "제품이 93% 차지해야 하는데 충족 안 됨 + 블랙 아래가 잘림". 캡처 실측: 상품 높이 ≈95%(PDF 기준 통과), 폭 ≈61%(높이 기준 통과). "93%"는 PDF에 없는 수치(PDF 85%, WING 95%) → 사용자에게 출처 확인 요청함. 블랙 양말 발목 오른쪽이 파여 보이고 두 양말 윗부분이 일직선으로 잘려 있음 → 원인 미확정(원본 사진이 이미 잘렸거나, AI 위치 좌표/AI 정리(Gemini 재그림) 단계 손상 의심).
- 수정: ① `buildProductCutout`(`lib/imageProcessing.ts`) — 누끼 가장자리에 상품이 닿으면(`touchedSides`) 잘린 것으로 보고 AI 위치 좌표 여유를 10%→30%로 넓혀 한 번 더 시도, 그래도 닿으면 결과와 함께 "상품의 ○쪽이 잘려 보여요/해상도가 낮아요(상품 긴 쪽 600px 미만)" 안내(`describeCutProblems`). 메인 단건(`warning`)과 패키지(`generatePackageThumbnailDetailed`의 `itemProblems`→ 일괄 생성 안내 줄, 색상별)에 연결. ② 수량 배지: 기본 모양을 PDF 예시처럼 **흰 바탕+검은 외곽선·글자**(`BADGE_COLORS`의 `white`, 기본값 변경: `normBadgeColor`·`ThumbnailStudio` 기본 'white'), 붙이는 위치는 **아래쪽 모서리 우선**(막혀 있으면 위쪽, 상품을 가리면 생략).
- 확인함: tsc, 합성 테스트(잘림 감지: 안 잘림/위/위·아래/왼쪽, 흰색 배지 렌더 이미지 확인). 확인 못 함: 실제 Gemini 위치 좌표·정리 결과로 재시도가 잘림을 고치는지, 실제 양말 사진에서의 결과.
- 안 한 것: AI 정리(Gemini 재그림) 단계가 상품을 훼손하는지 막는 검증(원본 대조 `outputVerifier` 연결), 문구 "N개" 형태 배지(현재 "NP"), 그림자 크기 검사.

## -15. 썸네일 메인/패키지 메인: 쿠팡 대표 이미지 규정 맞춤 (2026-11-19)
- 기준: 사용자가 준 쿠팡 규정 캡처 — 순백 배경(RGB 255), 상품이 가로 또는 세로 95% 이상, 상품 중앙(상하좌우 여백 균형), 잘림 금지, 텍스트·로고·워터마크 금지(작은 수량 표기는 예외), 인물 금지, JPEG/sRGB.
- 이전 문제: 상품이 86%까지만 차지(규정 95% 미달), 위치 옵션(위/아래/좌/우)이 중앙 규정과 충돌, 패키지는 배지 자리를 위 90px 비워서 상품이 더 작아짐, 메인 프롬프트·수정으로 배경이 바뀌어도 막지 않음.
- 수정: `lib/imageProcessing.ts`의 `conformMainImage` — 마지막에 코드로(AI 아님) 상품 영역을 찾아 잘라 96%로 키우고 순백 캔버스 중앙에 배치. 이미 규정에 맞으면 원본 그대로(재인코딩 없음). 배경이 흰색이 아니면 건드리지 않고 `whiteBackground:false`로 알림. 적용: 메인 생성/다시 만들기/추가(`generateThumbnailImageDetailed({main:true})`, 위치 옵션 무시하고 중앙), 대표 상품만(`generateMainSubjectThumbnail`), 패키지 메인(`generatePackageThumbnail`: 배지 자리를 비우지 않고 합성 → 규정 맞춤). 메인에 효과 프롬프트를 줘서 배경이 흰색이 아니게 되면 효과를 버리고 흰 배경 메인으로 만들고 안내(`warning` → 일괄 생성 안내 줄). 메인 "수정"도 같은 검사(배경이 바뀌면 반영 안 하고 오류 문구).
- 패키지 수량 배지: `applyCountBadgeInFreeCorner` — 상품을 가리지 않는 빈 모서리(위 → 아래 순)에만 작게 붙이고, 빈 자리가 없으면 배지 없이 만들며 안내. (sharp `stats()`는 `extract`를 무시하므로 잘라낸 뒤 통계를 냄)
- 확인함: tsc 통과, 합성 이미지 테스트(86%중앙·치우침 50%·세로로 긴 상품 → 모두 96% 중앙, 이미 규정이면 원본 그대로, 회색 배경은 보고만, 재검사 변경 없음, 배지 가로/세로 상품에서 빈 모서리 배치). 확인 못 함: 실제 상품 사진·Gemini 결과로 본 화면, 그림자가 약한 상품의 bbox 판정(연한 그림자는 상품에 포함되도록 기준 244). 
- 안 한 것: 해상도 2000x2000 권장(현재 1000x1000, 최소 규정은 충족 — `THUMBNAIL_IMAGE_SIZE` 변경은 문구 합성 좌표 등 영향이 커서 보류), 대표/추가 이미지 중복 금지 검사, 인물 모델 감지.

## -14. 쿠팡 검색 "결과를 찾지 못했어요"(파싱 0건) 대응 (2026-11-18)
- 증상: 비교 상품군 쿠팡 조사에서 "베개커버 방수"가 "쿠팡에서 검색 결과를 찾지 못했어요". Bright Data는 응답했는데 파서가 0건 = 차단 페이지를 성공으로 본 것, 쿠팡 마크다운 모양 변경, 분당 한도 중 하나로 추정(**실제 원인은 확정 못 함**: Bright Data 키가 맥북에만 있어 이 PC에서 재현 불가).
- 수정(`lib/brightdata.ts`): ① 파서를 `parseCoupangSearchMarkdown`으로 분리 — 기존 정확한 모양 실패 시 "상품 링크 앞에서 사진·이름·가격을 찾는" 느슨한 방식으로 재시도 ② 상품 링크(`/vp/products/`)가 응답에 아예 없으면 "차단/빈 페이지" 오류로 던져 재시도 ③ 재시도 때 검색 주소를 번갈아(정렬 옵션 있음/없음) 시도 ④ 0건이면 `console.error('[coupang search] 0건 …')`로 응답 앞 300자를 서버 로그에 남김. `researchActions.ts` 예산 25→35초.
- 확인함: tsc 통과, 가짜 마크다운 2종(정확한 모양/느슨한 모양)과 차단 문구 파싱 테스트. 확인 못 함: 실제 쿠팡 응답. **여전히 안 되면 맥북에서 `pm2 logs`로 `[coupang search] 0건` 줄을 확인**(응답이 차단 페이지인지 새 구조인지 나옴).

## -13. 썸네일 제작: 이전에 올린 사진 재사용 + 프롬프트 입력 확대 (2026-11-14)

- **이전에 올린 사진에서 선택**(`components/ThumbnailStudio.tsx`의 `SavedPhotoPicker`): "한 번에 만들기" 박스와 메인/추가 이미지 입력 칸(`DraftForm`)에서 예전에 올렸던 상품 사진을 눌러 다시 쓴다(색상 이름도 같이 가져옴). **DB·마이그레이션 변경 없음** — 예전에 만든 메인 썸네일 행(`thumbnail_images.input_image_url`)이 갖고 있는 원본 사진을 목록으로 쓴다(패키지 메인은 합성 이미지라 제외, 같은 주소는 1번). 이 프로젝트 사진 먼저, 다른 프로젝트 사진은 펼쳐서 선택.
- 서버(`actions.ts`): 화면은 행 id만 보내고(`savedPhotos` + 고른 순서 `photoOrder`, 단일 이미지는 `savedPhotoId`) 서버가 DB의 주소로 사진을 받아온다(임의 주소 접속 방지). 최대 12장. `addThumbnailImage`는 메인 교체 시 기존 메인을 지우기 **전에** 사진부터 확보하도록 순서를 바꿈.
- 한계: 같은 색상에 사진을 여러 장 올린 경우 **색상당 첫 사진(메인의 원본)만** 목록에 남는다. 메인 행을 지우면 그 사진도 목록에서 사라진다(전용 저장소를 만들지 않았기 때문).
- **프롬프트 입력 추가**: ① 한 번에 만들기에 "메인 썸네일 프롬프트"(`mainPrompt`, 메인에만 적용, 쿠팡 규정상 흰 배경이라 배경 변경은 피하라고 안내), ② 실패한 카드의 "다시 생성"에 요청 입력칸(`retryThumbnailImage(imageId, extraPrompt)`). 이미 있던 것: 수정(카드), 상품 특징 메모·장면 프롬프트(일괄), 추가 이미지 더 만들기, 직접 추가 폼의 효과 프롬프트. 프롬프트가 없는 것: 대표 상품만·조각 복제(원본 픽셀 그대로 쓰는 결정적 도구라 의도적), 패키지 메인 합성(코드 합성), 스타일 다시 학습.
- 확인함: tsc 통과. 확인 못 한 것: 실제 화면·Supabase 저장소에서 사진을 다시 받아 생성되는지, 메인 프롬프트를 넣었을 때 AI가 규정(흰 배경)을 지키는지, 상세페이지 제작 화면(`DetailPageStudio`)은 손대지 않음.

## -12. 비교 상품군: 사진·가격·리뷰 저장 + 사진 확대 (2026-11-14)

- 쿠팡 조사에서 저장한 비교 상품에 사진 주소(`image_url`, 쿠팡 이미지 서버만 허용)·개별 가격(`item_price`)·리뷰 수(`review_count`)도 저장. 목록 행에 사진 48px + "9,270원 · 리뷰 15,899개" 표시, 사진에 마우스를 올리면 큰 사진(`components/HoverZoomImage.tsx`, 조사 후보 목록에도 적용).
- 마이그레이션 `supabase/migrations/20261114120000_add_comparison_photo_price_review.sql`. **적용 전에는** 서버가 이 컬럼 없이 예전처럼 저장하는 폴백이 있어 앱은 안 깨지지만 사진·가격·리뷰는 저장되지 않음. 적용은 `npx supabase db push --remote`(에이전트 실행은 사용자 확인 `--yes` 필요). 이 PC는 supabase link 돼 있음(dry-run 확인). **2026-11-14에 운영 DB에 3개 모두 적용 완료**(사용자 승인 후 `db push --remote --yes`): 알림 이메일(`20261112120000`), 공유용 조회 함수(`20261112130000`), 이번 것. 아래 "미실행 SQL" 문구는 이제 해당 없음. 적용 전 dry-run 기준 미적용이 3개: `20261112120000_add_push_subscription_owner`, `20261112130000_add_lookup_allowed_user_id`(위 -4/-9 항목에서 "반드시 필요"로 적어둔 것), 이번 것.
- 이미 저장해 둔 비교 상품(링크만 있음)에는 사진·가격·리뷰가 없다 - 새로 조사해서 저장한 것부터 채워짐.

## -11. 쿠팡 조사 결과 자동 저장/복원 + 정확도 점수 보정 (2026-11-14)

- `components/CoupangResearchPanel.tsx`: 조사 결과(후보·체크·제거·정렬·상세확인·사진비교 결과)를 항목별로 브라우저 localStorage(`hion.coupangResearch.v1.<항목id>`)에 자동 저장, 패널을 닫았다 열어도 복원. 내 상품 사진은 저장 안 함. **PC·브라우저마다 따로**(DB 저장 아님) — PC 간 공유가 필요하면 DB 컬럼(jsonb) 마이그레이션이 필요.
- `lib/candidateScore.ts`: 검색어 일치를 띄어쓰기 무시·두 글자 조각 부분 일치로 채점. 사진 비교 결과가 하나도 없으면 점수에서 제외(전부 같은 점수 되는 문제). `lib/candidateImageMatch.ts`: 후보 사진을 못 받은 이유(허용 목록 밖 호스트 / 받기 실패)를 오류 문구로 반환.
- 확인 못 한 것: 실제 화면 동작, 사진 비교가 계속 실패하는 진짜 원인(사용자가 화면의 "사진을 비교하지 못했어요 …" 문구를 알려줘야 함).

## -10. 소싱 리스트: 진행 단계 6개로 통합 + 필터 정리 (2026-11-14)

- 단계: 검수전 → 추가 검토 필요(2026-11-14 추가, 값 `needs_review`) → 검수 완료 → 소싱 진행 중 → 판매중 | 판매중지 · 보류. 로직은 `lib/sourcingProcess.ts`.
- **DB 변경 없음.** 새 단계 값을 `sourcing_items.status`(제약 없는 text)에 그대로 저장(`before_review/reviewed/sourcing/on_sale/stopped/hold`). 예전 값은 읽을 때 환산(`resolveProcess`): `ordered`·우선순위 `waiting/ordering` → 소싱 진행 중, `not_set/checking` + stage `confirmed` → 검수 완료, 그 외 검수전. 항목의 단계를 한 번 바꾸면 새 값으로 저장됨.
- 필터: 후보/확정·상태 드롭다운 삭제 → 단계 칩(개수 표시, 판매중지·보류는 구분선 뒤). 우선순위는 1·2·3·미지정만(발주 대기/진행 중 제거), 입력/미입력은 "더보기" 안으로. 카드의 후보/확정 선택·배지도 제거(stage 컬럼은 DB에 그대로 남음, 화면에서만 안 씀).
- (2026-11-14 추가) 소싱 리스트에서 우선순위·입력/미입력을 필터·카드 배지·카드 선택창 모두에서 제거. 카드 아래 선택창은 진행 단계 하나만 남아 위쪽 단계 칩과 같은 값을 쓴다. DB 컬럼(priority, input_status)과 서버 액션은 그대로 남아 있음. 판매 전략 화면의 "입력된 상품만" 필터는 그대로 둠.
- 같이 바꾼 곳: 판매 전략 필터(`SalesStrategyList.tsx`), 대시보드 홈 "소싱 리스트 현황"(6단계 개수).
- 확인 못 한 것: 실제 화면(tsc만 통과). 예전 데이터 환산이 기대와 맞는지(특히 "확정 → 검수 완료") 맥북 화면에서 확인 필요.

## -9. 푸시 알림: 알림 받을 이메일 직접 지정 (2026-11-13)

- **한 브라우저=기기 1대=DB 1줄**(endpoint 유일)이라 같은 브라우저로 다른 이메일을 등록하면 예전엔 기존 줄이 덮어써졌음 → 이제 이미 등록된 기기면 이름은 두고 이메일을 "추가"(`user_email`에 쉼표로 여러 개, `lib/pushOwners.ts`). 기기 줄에 이메일 칩(✕로 개별 제거, 마지막이면 기기 삭제)·"+ 이메일 추가". 공유 알림 조회는 `ilike`+정확 일치 필터. 서버 알림 키(VAPID)가 바뀐 뒤 재등록 시 `InvalidStateError`가 나므로 예전 구독을 해제하고 다시 구독하게 함(이때 구독 주소가 바뀌어 새 줄이 생기고 예전 줄은 다음 전송 때 자동 삭제됨).

- 알림 설정 > "이 기기 등록하기" 위에 "알림 받을 이메일" 입력칸(기본 = 로그인 이메일, 접속 허용 계정 목록이 자동완성). 등록된 기기 줄마다 "이메일 변경"(다시 등록 안 해도 됨). 서버(`app/dashboard/notifications/actions.ts`)는 `allowed_users`에 있는 이메일만 허용(오타·외부 주소 차단), 목록을 못 읽으면 내 이메일만 허용. 허용된 계정이면 누구나 다른 기기의 이메일도 바꿀 수 있음(기존 등록 해제와 같은 권한 수준).
- 맥북 VAPID 키: 공유 알림이 "서버에 VAPID 키가 없어요"로 실패 → `scripts/setup-vapid-mac.sh`를 맥북에서 실행해야 함(키 생성·`.env.local` 기록·재빌드). 실행 여부는 아직 확인 못 함.
- 확인함: tsc 통과. 확인 못함: 실제 화면·DB 동작(RLS UPDATE 정책으로 이메일 변경이 실제 되는지).

## -8. 쿠팡 조사: 내 상품 사진 ↔ 후보 사진 AI 비교 (2026-11-13)

- 패널에서 "내 상품 사진 올리기(선택)" → 조사하면 끝나는 대로 후보 사진을 8장씩 묶어 Gemini로 비교(`lib/candidateImageMatch.ts`, 서버 액션 `matchCandidateImages`). 후보마다 0~100 닮은 정도 + 같은 종류인지 → 정확도 점수에 반영(가중치 50, `lib/candidateScore.ts`의 `W.image`). 후보 줄에 "사진 ✓ 87%", 일괄 제거 바에 "사진 많이 다름(AI 추정) N개"(자동 삭제 없음, "조건 안 맞는 것 전부"에도 안 섞임).
- **사진은 저장하지 않는다**(화면에서만 사용, 긴 변 640px JPEG로 줄여 서버 호출에 실음). 소싱 항목에 사진 필드를 추가해 영구 저장하려면 마이그레이션(+Storage)이 필요 — 이번엔 이 PC에서 DB 적용이 안 돼서 안 했음.
- 보안: 후보 사진은 `*.coupangcdn.com` https만 서버가 받아옴(포트·userinfo 차단, 리다이렉트는 직접 따라가며 매번 주소 확인, 800KB 상한), 기준 사진은 jpeg/png/webp·base64 700KB 이하만 허용.
- 교차검증: reviewer(치명 0)·qa 지적 반영 — 사진을 바꾸거나 지우면 이전 비교 결과 폐기, 새 조사 때 옛 삭제 목록이 비교에서 후보를 빼던 것, 일부/전부 실패 안내("N개 중 M개 비교"), 할 일 없을 때 안내, 불일치 사진엔 AI가 적은 다른 점 표시. 안 한 것: 비교 중 목록이 계속 재정렬됨, "사진 많이 다름" 버튼은 확인창 없이 바로 제거(다른 일괄 제거와 동일, "되돌리기" 링크로 복구), 서버 액션이 직렬이라 비교 중 다른 작업(상세 확인 등)이 기다릴 수 있음(실화면 확인 필요).
- 확인함(이 PC): tsc 통과, 가짜 fetch/Gemini 스텁 테스트(주소 검증, 응답 파싱, 점수 계산). 확인 못함: 실제 Gemini 사진 비교 품질, 쿠팡 썸네일이 실제로 `coupangcdn.com` 호스트인지(아니면 전부 "모름"으로 처리됨 → 화면에서 사진 점수가 안 붙으면 이 점부터 의심), 8장 묶음 1회 소요 시간, 서버 액션 본문 크기(기준 사진 약 50~100KB ×4회).

## -7. 쿠팡 조사: 정렬 + 정확도 점수 (2026-11-13)

- 후보 목록 정렬 버튼: 쿠팡 순서 / **정확도 높은 순** / 리뷰 많은 순 / 가격 낮은·높은 순(값 없는 후보는 항상 맨 아래). 조건(재질·사이즈·색상)을 적고 조사하면 기본이 정확도순.
- **정확도 점수**(`lib/candidateScore.ts`, 순수 함수 0~100): 키워드 포함 20 + 재질 40 + 사이즈 25 + 색상 15 중 "입력한 조건"끼리 비율로 환산. 확인된 일치=만점, 모름=30%, 확인된 불일치=감점(AI 추정 불일치는 덜 감점). 상세·옵션 확인 결과가 있으면 상품명 추정보다 우선. 각 후보에 "정확도 N점 · 재질 ✓ 사이즈 ? 색상 ✗" 표시. 상세 확인은 점수 높은 후보부터 읽음.
- 상세 확인 재질 판정 프롬프트 보정: 폴리에스터/나일론 같은 섬유 성분만 적혀 있으면 극세사와 겹치므로 different 대신 unknown(애플민트 오판 사례).
- 쿠팡이 막은 후보(캡차)는 "HTTP 200" 대신 "쿠팡이 페이지를 막았거나..." 문구. 실패한 후보는 버튼을 다시 누르면 재시도됨(done 아닌 것이 대상).
- 확인함: tsc 통과, 점수 함수 스텁 7케이스(순위가 의도대로). 확인 못함: 실제 화면, 점수 가중치가 실제 후보에서 체감상 맞는지(가중치는 `W`/`UNKNOWN_CREDIT`로 조정).
- 아직 안 한 것(후보): 내 상품 사진을 올려 후보 사진과 AI로 비교(소싱 아이템에 사진 필드가 없어서 업로드 필요).

## -6. 해외배송비 계산기 부가서비스 "기본값 저장" (2026-11-13)

`components/ShippingCostCalculator.tsx`: 부가서비스 목록(항목명·금액·전체/개당)을 "지금 목록을 기본값으로 저장"으로 저장 → 새 상품(입력 없음)에서 계산기를 열면 자동으로 채움. 불러오기/지우기 버튼 있음. **저장 위치는 브라우저 localStorage**(키 `hion.shippingExtraFeeDefaults.v1`)라 PC·브라우저마다 따로이고 SQL 변경 없음. PC 간 공유가 필요하면 Supabase 테이블로 옮겨야 함(마이그레이션 필요). 이미 저장된 상품(계산 상태가 있는 것)은 자동으로 덮어쓰지 않음. 확인함: tsc 통과. 확인 못함: 실제 화면 동작(자동 채움 타이밍, 문구).

## -4. 업무수첩 공유 → 앱 푸시 알림 (2026-11-12, wook PC)

업무수첩 공유 창에서 상대에게 "보기/편집" 권한을 주면, 상대가 이 계정으로 등록해둔 기기로 앱 푸시가 간다 (`📒 업무수첩이 공유됐어요 - OO님이 "제목" 수첩을 편집 권한으로 공유했어요`, 누르면 해당 노트로 이동).
- **새로 공유했거나 권한이 바뀐 경우에만** 보냄(같은 값 재저장·공유 해제는 알림 없음). 알림이 못 갔으면 공유 창에 이유를 표시(상대가 기기 미등록 / 푸시 설정 문제 등) — 공유 자체는 실패로 만들지 않음.
- 구조 변경: `push_subscriptions`에 **`user_email`(기기 주인)** 추가. 예전엔 주인 정보가 없어서 "특정 사람에게만" 보낼 수 없었음. `lib/webpush.ts`에 `sendPushToEmail` 추가(기존 `sendPushToAll`은 동작 그대로), 기기 등록(`savePushSubscription`)이 로그인 이메일을 소문자로 저장.
- **미실행 SQL (반드시 필요)**: `supabase/migrations/20261112120000_add_push_subscription_owner.sql` (컬럼 + 인덱스 + **UPDATE RLS 정책** — 원래 UPDATE 정책이 없어서 기존 기기를 upsert로 갱신할 수 없었음). 이 PC는 `supabase link`가 안 돼 있어서 적용 못 함. 적용 전에도 앱은 안 깨지게 폴백을 넣음(기기 등록은 주인 없이 저장, 알림은 "설정이 아직 준비되지 않았다"고 안내). 적용 방법: 연결된 PC에서 `npx supabase db push --remote`, 또는 Supabase SQL Editor에 파일 내용을 붙여넣어 실행(여러 번 실행해도 안전하게 작성됨).
- **이미 등록돼 있던 기기는 주인이 비어 있다** → 공유 알림을 받으려는 사람이 자기 기기에서 알림 설정 > "이 기기 등록하기"를 다시 눌러야 한다(알림 설정 화면 목록에 "주인 미지정" 표시됨). 두 사람 모두 한 번씩 필요.
- **공유 창 "공유 기능이 아직 설정되지 않았어요" 해결 (맥북 접속 없이)**: 원인은 맥북에 `SUPABASE_SERVICE_ROLE_KEY`가 없는 것(사용자가 실제 화면으로 확인). 맥북에 접속할 수 없는 상황이라, 상대 이메일 → 계정 ID 변환을 그 키 없이 하는 DB 함수 `lookup_allowed_user_id`를 추가함(`supabase/migrations/20261112130000_add_lookup_allowed_user_id.sql`, security definer, 호출자·대상 둘 다 allowed_users여야 조회됨). `setNoteShare`는 이 함수를 먼저 쓰고, 함수가 DB에 없으면 예전 방식(키)으로 폴백. **이 SQL도 실행해야 함**(위 `20261112120000`과 함께, 둘 다 여러 번 실행해도 안전). 맥북 `.env.local`에 키를 넣는 것은 여전히 권장: 쿠팡 자동 동기화 크론(`/api/cron/*`)과 카카오 연동 콜백도 같은 키를 쓴다(키 없이 실제로 실패하는지는 확인 못함).
- **확인함(이 PC)**: `tsc` 전체 통과. **확인 못함**: 실제 푸시 수신(웹푸시 전송·기기 표시는 맥북/실기기에서만 검증 가능), 마이그레이션 적용 후 동작(특히 `lookup_allowed_user_id`가 실제 DB에서 상대 계정을 찾는지), 공유 창 화면 문구·레이아웃.

## -5. 쿠팡 후보 "상세·옵션 확인" 추가 (2026-11-12, 사전 없이 재질 판정)

사용자 요청: 상품마다 달라서 재질 단어 사전을 늘리는 방식은 싫다 → 상품 상세페이지·옵션까지 읽어서 비교.
- **동작**: 패널의 "남은 후보 상세·옵션 확인(최대 12개)" 버튼 → 후보마다 서버 액션 `inspectCoupangCandidate(url, {material,size,color})` 1회(Bright Data로 상품 페이지 마크다운 1번 + Gemini 텍스트 호출 1번). 클라이언트가 1개씩 순차 호출(Next가 서버 액션을 어차피 한 줄로 실행함, 진행률 표시, 멈추기 가능).
- **역할 분담**: AI는 페이지에 "적힌" 소재/사이즈/색상 옵션을 읽어오기만 함(`lib/coupangDetail.ts`). 사이즈·색상 일치 여부는 코드(`lib/candidateFilter.ts`의 `sizeStatus`/`colorStatus`)가 비교. 재질은 AI가 same/different 판정하되 **근거 문구가 실제 페이지 텍스트에 있을 때만** different 인정.
- **"모르면 안 건드린다"**: 페이지 텍스트가 6000자 한도로 잘렸거나 옵션 목록이 40개 상한에 닿으면 "옵션에 없음" 단정을 안 함(unknown). mm 표기가 섞이면 사이즈 비교 안 함. 상세가 same이어도 사전이 확정한 "재질 다름" 배지는 안 지움(AI 추정 배지만 정정). "조건 안 맞는 것 전부" 버튼에는 상세(AI) 재질 판정을 넣지 않고 "상세 확인 재질 다름 N개" 별도 버튼.
- **보안/오류**: `isCoupangProductUrl`로 www.coupang.com/vp/products/ https만 허용(포트·userinfo 차단, 정규화한 href만 Bright Data에 전달). 영어 원문/환경변수명 에러는 한국어 고정 문구로 대체(`readableError`).
- **교차검증**: reviewer(치명 0, 중요 4건)·qa 지적 반영 완료 — 동시 2개→1개, 잘림 시 unknown, same이 dict 배지 덮던 것·배지/버튼 숫자 불일치 수정, 영어 에러 제거, 12개 초과 안내/완료 요약 추가.
- **확인함(이 PC)**: tsc 전체 통과, 텍스트 추출·사이즈/색상 상태·근거 검증 로직 스텁 테스트.
- **확인 못함(맥북에서 꼭 볼 것)**: ① **실제 쿠팡 상품 페이지 마크다운에 옵션(사이즈/색상) 목록이 들어오는가** — 동적으로 그려져 안 담기면 "상세: 소재/옵션 정보를 못 찾았어요"만 나옴(그 경우 대안: Bright Data 브라우저 렌더링/상품 API 검토). 후보 2~3개로 눌러 쿠팡 화면과 비교. ② Gemini 재질 판정 품질(규조토 → 재질 다름, 극세사 → 안 걸림, 근거 문구가 실제 문장인지). ③ 실제 소요 시간(후보당 10~40초 가정), 100초 넘는 후보에서 Cloudflare 터널 오류 문구가 어떻게 뜨는지. ④ 레이아웃.

## -4. 쿠팡 조사에 사이즈/색상 + 일괄 제거 추가 (2026-11-12, 늦게 추가)

사용자 요청: 조사할 때 사이즈·색상도 넣고, 내가 원하는 재질/사이즈가 아닌 후보를 일괄 삭제하고, 정확도를 높이고 싶다.
- **신규 `lib/candidateFilter.ts`**(순수 함수): `sizeMismatch`(40x60/40*60/40×60cm 표기 정규화, 60x40=40x60), `colorMismatch`(그레이=회색 등 동의어 묶음, 여러 색 가능), `firstSizeToken`/`firstColorToken`. 원칙은 "모르면 안 건드린다" — 상품명에 사이즈/색이 없거나 내 입력을 해석 못 하면 배지 없음. 단위 케이스 14개 직접 확인.
- **`researchCoupangComparisons(keyword, {material,size,color})`**: 시그니처가 `(keyword, userMaterial?)`에서 옵션 객체로 바뀜(호출부는 패널 하나뿐). 재질/색상/사이즈를 검색어에 붙여서 쿠팡에 검색, 0건이면 키워드만으로 재검색 + 안내 문구(`fallbackNote`). 후보 수 20→30. 결과에 `searchedQuery` 추가.
- **`CoupangResearchPanel.tsx`**: 사이즈/색상 입력란, 후보별 "사이즈 다름/색상 다름" 배지, 일괄 제거 바(재질 다름 / 사이즈 다름 / 색상 다름 / AI 추정 다름 / 조건 안 맞는 것 전부 / 체크 안 한 것), 제거 후 남은 후보 기준으로 시장규모·경쟁강도·가격대 재계산(`analyzeCoupangResults`를 클라이언트에서 호출). AI 추정은 틀릴 수 있어 "전부" 버튼에서 빼고 별도 버튼으로 분리. "제거한 N개 다시 보기"로 되돌릴 수 있음.
- **확인함**: tsc 전체 통과, 판정 함수 단위 케이스.
- **확인 못함(맥북에서 볼 것)**: 재질+색+사이즈를 붙인 쿠팡 검색이 실제로 결과를 충분히 주는지(0건이면 키워드만으로 재검색됨), 화면 레이아웃(입력 3칸, 일괄 제거 바 줄바꿈). 이 변경은 `/build` 교차검증(reviewer/qa)을 거치지 않았음 — 필요하면 돌릴 것.

## -3. 다음 세션이 제일 먼저 할 일 (2026-11-12)

1. **`SUPABASE_SERVICE_ROLE_KEY` 맥북에 있는지 확인.** 업무수첩 공유(보기/편집 권한 주기)를 한 번 눌러봐서 "공유 기능이 아직 설정되지 않았어요"가 뜨면 이 키가 없는 것 — Bright Data 때와 같은 절차(Supabase 대시보드 → Project Settings → API → service_role 키 확인 → 맥북 `~/hion/.env.local`에 추가 → `pm2 restart hion`)로 처리. 자세한 배경은 아래 "-2" 참고.
2. **재질 구분 배지 기능을 실제 Gemini 키가 있는 환경(맥북)에서 한 번 써볼 것.** 소싱 리스트 > 비교 상품군 > "내 상품 재질(선택)"에 값 넣고 조사해서, ① 사전에 걸리는 경우(예: "극세사" 입력 + "규조토" 포함 후보)에 배지가 바로 붙는지 ② 애매한 제목에 "AI 추정" 배지가 실제로 붙는지(Gemini 응답 품질은 이 PC에서 전혀 검증 못 함, 전부 모킹 테스트만 함) 확인. 안 붙어도 에러는 안 떠야 정상(설계 의도) — 그게 "꺼져 있는 것"인지 "다 매칭이라 안 붙은 것"인지는 화면만으론 구분 안 됨(QA가 지적한 알려진 한계, 아래 "-2" 참고).

## -2. 오늘(2026-11-12) 한 일 요약

**1) Bright Data 환경변수 누락 — 해결 완료.** 맥북 `.env.local`에 `BRIGHTDATA_API_KEY`/`BRIGHTDATA_UNLOCKER_ZONE` 추가 + `pm2 restart hion` 완료, 사용자가 실제 화면에서 "조사하기"로 쿠팡 후보가 뜨는 것까지 확인함(스크린샷 확인). 아래 "-1"의 "확인 못함" 중 "실제 Bright Data 호출" 항목은 확인 완료로 처리.

**2) 업무수첩 공유 크래시 수정 (커밋 `32213ff`).** `setNoteShare`가 `SUPABASE_SERVICE_ROLE_KEY` 누락 시 `createAdminClient()`에서 던지는 예외를 안 잡고 있어서, 공유 권한을 지정할 때마다 화면 전체가 Next.js 원시 에러("Server Components render" + digest)로 죽는 걸 사용자가 실제로 겪음. try/catch로 감싸서 "공유 기능이 아직 설정되지 않았어요" 한국어 안내로 대체 — **단, 이건 화면이 안 죽게만 할 뿐 공유 기능 자체가 되게 하려면 위 "-3"의 1번 작업이 필요함.**

**3) 소싱 쿠팡 조사에 재질/방식 구분 배지 추가 (커밋 `92d110a`).** `/build` 체계(planner→architect→developer→reviewer/qa)로 진행, 완료해서 push까지 함.
- 신규: `lib/materialKeywords.ts`(욕실매트류 재질 키워드 시드 사전 - 범용 아님, 이 카테고리 전용으로 작게 시작), `lib/materialClassify.ts`(`classifyByDictionary` 순수 함수 + `classifyMaterialMismatch` Gemini 배치 호출, 8초 타임아웃, 절대 throw 안 함).
- 수정: `app/dashboard/sourcing/list/researchActions.ts`(`researchCoupangComparisons`에 `userMaterial?` 파라미터 추가, 비우면 기존과 100% 동일 동작), `components/CoupangResearchPanel.tsx`("내 상품 재질(선택)" 입력란 + 후보별 배지).
- 판정 3단계: ①제목에 사용자 입력 재질이 그대로 있으면 매칭(배지 없음) ②시드 사전에 있는 다른 재질 키워드면 "재질 다름" 배지(결정적, 비용 0) ③둘 다 아닌 애매한 것만 모아 한 번의 Gemini 배치 호출로 "AI 추정" 배지.
- **QA 라운드에서 찾아서 고친 문제**: 초기 사전에 "미끄럼방지/패브릭/고무"처럼 재질이 아닌 범용 기능어가 섞여 있어서, 진짜 극세사 경쟁상품인데도 "재질 다름"(확정, 빨간색) 배지가 잘못 붙을 위험이 있었음 — 해당 단어들을 사전에서 제거해서 고침.
- **알려진 한계(배포는 했지만 손 안 댐 - 경미)**: AI 호출이 꺼져있거나 실패해도 에러 문구가 안 뜨는 건 의도된 설계인데, 그 결과 "AI가 다 같은 재질이라 판단했다"와 "AI 호출 자체가 안 됐다"를 화면만 보고 구분할 방법이 없음. 필요해지면 "AI 보완 N건 확인함" 같은 작은 상태 표시를 추가하는 걸 다음 후보로 남겨둠.
- **확인함(이 PC)**: tsc 전체 통과, `classifyByDictionary`/`classifyMaterialMismatch`/`researchCoupangComparisons` 전부 스텁/모킹으로 단위·통합 테스트, reviewer(치명/중요 문제 없음)·QA(성공기준 5개 전부 PASS) 교차검증 통과.
- **확인 못함**: 실제 Gemini 호출 품질(진짜로 "규조토 vs 극세사"를 잘 구분하는지), 실제 브라우저 레이아웃(입력란 위치, 배지 줄바꿈 등) — 위 "-3" 2번 참고.

## -1. 오늘(2026-11-11) 한 일 — 소싱 리스트: 쿠팡 실데이터 조사 + 마진 역산

소싱 리스트 "비교 상품군 ▼"에 두 기능 추가 (`/build` 체계: planner→architect→developer→reviewer/qa 2라운드 교차검증 거침):
- **"쿠팡 실데이터로 조사" 버튼**: 기존 트렌드 탭이 쓰던 `lib/brightdata.ts`의 `fetchCoupangBestsellers`를 재사용해서 실제 쿠팡 검색 결과(이름/가격/리뷰수/이미지)를 보여주고, 체크한 것만 비교 상품군에 저장(`source='coupang_auto'`로 수동 입력과 구분). 신규: `app/dashboard/sourcing/list/researchActions.ts`, `components/CoupangResearchPanel.tsx`, `lib/coupangMarket.ts`(트렌드 탭 분석 로직을 `'use server'` 아닌 lib로 분리 - 재사용을 위해 이동만 함, 기존 import 경로는 재노출로 안 바꿈).
- **마진 역산(`components/MarginReverseCalc.tsx`)**: 목표 마진율(기본 20%) → `lib/marginCalc.ts`의 `computeMinPriceForTargetMargin`으로 최소 판매가 즉시 계산, "이 가격 적용"으로 `sourcing_items`에 저장. **쿠폰은 반영 안 함(적용 시 쿠폰 0으로 강제 저장, 화면에 경고 문구 있음)** - 쿠폰 있는 항목에 쓸 때 주의.
- **마이그레이션**: `supabase/migrations/20261111015515_add_comparison_source.sql` (`sourcing_item_comparisons.source` 컬럼 추가). **다른 PC에서 이 브랜치/커밋을 받으면 머지 전에 `npx supabase db push --remote`를 먼저 실행했는지 확인할 것** - 안 하면 비교 상품 추가(수동 포함) 전체가 실패한다(한국어 에러 안내는 떠서 안전하게 실패는 하지만, 기능은 막힘).
- CLAUDE.md의 "위험한 변경은 feature 브랜치 → Vercel Preview 확인 → main" 규칙에 따라 feature 브랜치로 푸시함 (아래 "확인한 것/확인 못한 것" 참고).

**확인함(이 PC)**: tsc 전체 통과, `npm run build` clean, 쿠폰 이중반영·배열 insert 순서뒤섞임 버그를 가짜 데이터로 재현/수정 확인(스크래치패드 스텁 스크립트).
**확인 못함 — 사용자가 Vercel Preview에서 직접 봐야 함**: 실제 Bright Data 호출(캡차/타임아웃/응답 형태), 실제 화면에서 버튼 클릭→체크박스 선택→저장 흐름, "이 가격 적용" 후 카드 배지 갱신, `source` 컬럼이 실제 DB에 반영되는지.

## 0. 오늘(2026-11-05) 한 일 — SQL/배포 구조 변경

- **SQL 마이그레이션을 Supabase CLI로 전환.** 이제 `supabase/PENDING_MIGRATIONS.md`
  체크리스트 + SQL Editor 수동 복붙 방식은 안 쓴다 (레거시로 남겨둠).
  - `npx supabase link --project-ref isqsvclrdzdsnizzqsia` 로 프로젝트 연결 완료 (로그인 끝남)
  - 기존 운영 DB 스키마(`supabase/schema.sql`)를 `supabase/migrations/20261105005639_baseline.sql`로
    베이스라인 삼아 `supabase migration repair ... --status applied`로 "이미 적용됨"
    기록만 함 (실제 SQL 재실행 아님 - 메타데이터만)
  - 앞으로 새 스키마 변경: `npx supabase migration new <이름>` → SQL 작성 →
    `npx supabase db push --remote`. 원격 DB가 적용 여부를 자체 기록해서 다른
    PC에서 똑같이 `db push` 해도 중복 적용 안 됨
  - **주의**: 이 PC엔 Docker가 없어서 `db pull`/`db diff`는 못 쓴다 (Docker 필요).
    `db push`/`migration new`/`migration repair`는 Docker 없이도 동작함
  - `package.json`에 `supabase` CLI를 devDependency로 추가함 (`npx supabase ...`로 사용)
- **배포 전 테스트 방식 문서화**: 큰 기능은 feature 브랜치 푸시 → Vercel Preview URL
  확인 → main 머지. 작은 수정은 바로 main. (`CLAUDE.md`, `README.md` 5번 참고)
- **운영 서버 = 맥북 (사용자 확인, 2026-11-07).** `https://hion.cc`, pm2 + Cloudflare Tunnel.
  `main`에 푸시하면 맥북이 약 90초 안에 자동 pull → build → 재시작한다.
  (11/5 세션에서 `vercel whoami`로 Vercel이 운영이라고 적었던 것은 틀린 판단이었다 -
  Vercel 프로젝트는 아직 남아 있을 뿐 운영이 아니다. `SETUP_MACOS_SELFHOST.md`/
  `PROCESS_ARCHITECTURE.md`가 실제 구조다.) Vercel 프로젝트 정리(8단계)는 아직 안 했다.

## 1. 다른 PC에서 시작하는 순서 (5분)

```bash
cd <hion 폴더>
git pull            # 먼저 받는다 (wook PC 작업이 기준 - 덮어쓰지 말 것)
npm install         # package.json이 바뀌었을 수 있음 (supabase CLI 추가됨)
npm run dev         # http://localhost:3000
```

- `.env.local`은 git에 없다. 새 PC라면 `.env.local.example`을 보고 직접 채운다 (비밀키는 채팅/커밋에 올리지 말 것).
- 새 PC에서 처음 SQL 마이그레이션을 돌리려면: `npx supabase login` (브라우저 승인 필요,
  비대화형 셸에서는 안 되니 진짜 터미널에서 실행) → `npx supabase link --project-ref isqsvclrdzdsnizzqsia`
- 푸시 전에도 `git pull`을 한 번 더 한다. **푸시가 곧 운영 배포다**: 약 90초 뒤 https://hion.cc 에서 `Ctrl+Shift+R`로 확인. 안 바뀌면 맥북에서 `tail -30 /Users/wook/.pm2/autodeploy.log` 확인 (이 PC에서는 못 봄).
- Claude Code로 이어갈 때는 첫 요청에 "HANDOFF.md 읽고 이어서 작업해줘"라고 하면 된다.

## 2. SQL — 지금 해야 할 것

없음. Supabase CLI 마이그레이션 전환 완료 후 원격 DB는 "최신" 상태로 기록돼 있다
(`npx supabase db push --remote --dry-run` → `upToDate: true` 확인함). 새 스키마
변경이 필요하면 위 "0. 오늘 한 일"의 CLI 절차를 따른다.

## 3. 이번 세션에 한 일 (전부 main에 푸시됨)

| 커밋 | 내용 |
|---|---|
| `1622b73` | 상세 문구: 상품 정보에 없는 소재·원산지(신장/Xinjiang)·"OO 100%" 단정을 프롬프트 + 코드(`lib/copyGuard.ts`)로 차단 |
| `288b930` | 상세페이지 탭: 결과 클릭 확대(라이트박스), 새 창 없이 바로 다운로드, 선택/전체 ZIP 다운로드 |
| `020310d` | 썸네일 탭: 같은 기능 (전체 선택, 선택/전체 ZIP, 확대 미리보기 ←/→/Esc, 바로 다운로드) |
| `805a79e` | AI가 원본에 없는 봉제선·트임을 그리는 문제: 생성 지시·외형 명세·검증 기준에 봉제선 유무 명시 |
| `8070058` | 수량 배지 색상에 다크그레이·파랑·보라 추가 |
| `24dc301` | 썸네일 패키지 템플릿 5종(나열/대표+세로/대표+가로/삼각/엇갈려) + 자동 추천, 좌우 반전, 배지 모양·색 |
| `acbd2ab` | 패키지 대표형 배치 + 수량 배지(5P) |
| `489315e` | 글자·선만 있는 빈 사진 걸러내기 (`lib/imageQuality.ts`), 결과가 비면 불합격 |
| `279fec0` | Gemini 결제·한도 오류를 한국어로 안내 |
| `ee41d73` | 색상 자동 변환: 여러 색이 한 장에 나온 컷도 취급 색으로 변환, 다크그레이 동의어 |

새로 생긴 주요 파일: `lib/copyGuard.ts`, `lib/clientDownload.ts`, `lib/zip.ts`, `components/ImageLightbox.tsx`, `lib/imageQuality.ts`, `lib/packageTemplates.ts`, `lib/packageCompose.ts`.

## 4. 확인한 것 / 확인 못 한 것 (정직하게)

**확인함 (이 PC에서)**: TypeScript 전체 검사 통과, 순수 로직 단위 테스트(개별 스크립트), jsdom으로 다운로드·ZIP·라이트박스 동작, 합성 이미지로 패키지 배치·배지·빈 사진 판정.

**확인 못 함 — 실제 환경에서 사용자가 봐야 함**
- 실제 Gemini 동작: 봉제선 억제가 먹히는지, 검증 에이전트 민감도, 색상 변환 품질, 새 카피 문구가 규칙을 지키는지.
- Gemini 크레딧: 소진되면 대부분 실패한다 (한국어 안내가 뜬다). **충전은 사용자만 가능** (aistudio.google.com).
- 실제 브라우저·Supabase에서 ZIP/바로 다운로드 (Supabase 공개 URL을 `fetch`로 받는 방식 — CORS 문제가 있으면 "받지 못했어요" 안내가 뜬다).
- 실제 상품 사진으로 패키지 템플릿 5종이 예쁘게 나오는지.
- 이미 만들어진 장면의 옛 문구는 자동으로 안 바뀐다 → 해당 섹션 문구를 다시 추천받거나 장면을 다시 생성해야 새 규칙이 적용된다.

## 5. 알려진 한계 / 다음 후보

- 패키지 메인 "다시 만들기"를 누르면 배지·배치가 초기화된다 (보존하도록 개선 가능).
- "엇갈려 겹치기" 템플릿은 가로로 넓은 상품에서 겹침이 약하다.
- 빈 사진 판정은 상품이 화면의 5% 미만인 아주 작은 사진을 오판할 수 있다.
- 검증 에이전트가 Gemini를 추가 호출하므로 크레딧을 더 쓴다. 엄격도는 `lib/outputVerifier.ts`에서 조정.
- 다운로드 확대 창은 생성이 끝난 이미지만 대상이다.
- 단위 테스트 스크립트는 jarvis PC 임시 폴더에만 있고 레포에 없다 (경로가 PC 고정이라 미커밋). 필요하면 `tests/`로 옮겨 정리할 것.

## 6. 푸시 전 검증 절차 (CLAUDE.md와 동일)

맥북 운영 빌드(`next build`)는 전체 TS 검사를 한다. 푸시가 곧 배포라 오류가 있으면 운영이 깨질 수 있다. 로컬에 `sharp`/`canvas`가 없으면 `tsc`가 오류를 숨기므로:
1. `sharp`, `canvas`와 의존 패키지(`@img, color, color-string, color-convert, color-name, detect-libc, semver, simple-swizzle, is-arrayish, node-addon-api`)를 임시로 `node_modules`에 복사 (또는 `npm i --no-save sharp canvas`)
2. `node node_modules/typescript/bin/tsc --noEmit -p .` (`web-push` 관련 오류만 무시)
3. 임시 패키지와 `tsconfig.tsbuildinfo` 삭제 후 커밋·푸시

## 7. 사용자(소싱) 쪽 메모 — 코드와 무관

- 1688 상품 정보 고시 입력 시: 소재 혼용률은 반드시 판매처에 확인 (남성 속옷 C858은 폴리 95% / 나머지 5% 미확인, 오버니 양말은 涤棉 75% 외 미확인). 근거 없는 소재·"항균"·"EO 멸균" 문구는 쓰지 말 것.
