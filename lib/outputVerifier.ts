// "검증 에이전트": AI가 만든 결과가 원본 상품과 같은 상품인지 사람 눈처럼 대조해서 확인한다.
//
// 이미지 생성 AI는 사진 속 상품을 "다시 그리면서" 종류·모양·색·부품을 바꾸는 일이 잦다
// (실측: 사각 드로즈 사진을 넣었는데 삼각팬티가 나옴). 판매 상품은 실물과 다르면 허위 표시/반품 사유라서,
// 만든 직후 원본과 결과를 비전 모델로 대조하고, 다르면 틀린 점을 알려주며 한 번 더 만들게 하고,
// 그래도 다르면 AI가 그린 것 대신 원본 사진(글자만 지운 것)을 그대로 쓴다.
// 검사 자체가 실패하면 생성을 막지 않고 통과시킨다(에러가 나면 안 되므로) - 그 사실은 호출한 쪽이 알 수 있다.
import { VISION_MODEL } from '@/lib/imageProcessing';
import type { PartsSpec } from '@/lib/mainMode';

// 부품 개수가 명세와 다르게 그려진 경우 (사용 장면에서 parts를 넘겼을 때만 생긴다)
export interface PartMismatch {
  name: string;
  got: number; // 결과 사진에서 센 개수
  want: number; // 원본(명세) 개수
}

export interface MatchVerdict {
  ok: boolean;
  issues: string[]; // 다른 점 (한국어). partMismatches가 있으면 그 사유가 맨 앞 (같은 개수만큼)
  skipped: boolean; // 검사를 못 해서 통과시킨 경우
  originalType?: string;
  resultType?: string;
  partMismatches?: PartMismatch[]; // parts를 넘겼고 개수가 틀린 부품이 있을 때만 존재
}

// 받침 유무에 따라 조사를 붙인다 (예: 칸막이+가 / 서랍+이). 한글이 아니면 안전하게 뒤쪽(받침 없음) 형태를 쓴다.
function withJosa(word: string, withBatchim: string, withoutBatchim: string): string {
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  const has = code >= 0 && code <= 11171 && code % 28 !== 0;
  return `${word}${has ? withBatchim : withoutBatchim}`;
}

const normKey = (s: string) => String(s || '').replace(/\s+/g, '').toLowerCase();

// 결과 사진에서 블라인드로 센 부품 개수(instances)를 명세와 비교한다. certain:true 부품만, 센 값이 있는 인스턴스만 비교.
// countable === false(세기 불가)거나 instances가 없으면 비교하지 않는다(검사 못 한 것을 불합격으로 만들지 않는다).
function findPartMismatches(r: any, parts: PartsSpec): PartMismatch[] {
  const certain = parts.parts.filter((p) => p.certain);
  if (certain.length === 0 || r.countable === false || !Array.isArray(r.instances)) return [];
  const out: PartMismatch[] = [];
  for (const p of certain) {
    const key = normKey(p.name);
    for (const ins of r.instances) {
      if (!ins || typeof ins !== 'object' || Array.isArray(ins)) continue;
      const k = Object.keys(ins).find((x) => normKey(x) === key);
      if (k === undefined) continue;
      const raw = (ins as any)[k];
      const v = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : NaN;
      if (!Number.isFinite(v) || v < 0) continue;
      if (Math.round(v) !== p.count) {
        out.push({ name: p.name, got: Math.round(v), want: p.count });
        break; // 한 부품당 한 번만
      }
    }
  }
  return out;
}

// 비전 모델의 판정 JSON을 해석한다 (순수 함수 - 단위 테스트용)
export function judgeMatch(
  r: any,
  opts: { allowColorChange?: boolean; sceneUse?: boolean; parts?: PartsSpec | null } = {}
): MatchVerdict {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: true, issues: [], skipped: true };
  const issues: string[] = [];
  // 사용 장면 + 부품 명세가 있을 때만: 부품 개수 불일치 사유를 맨 앞에 둔다 (명세 개수는 코드가 비교 - 모델의 "비슷하다" 판단에 맡기지 않는다)
  const partMismatches = opts.sceneUse && opts.parts ? findPartMismatches(r, opts.parts) : [];
  for (const m of partMismatches) {
    issues.push(`${withJosa(m.name, '이', '가')} ${m.got}개로 그려졌어요 (원본은 ${m.want === 0 ? '없음' : `${m.want}개`})`);
  }
  const o = typeof r.originalType === 'string' ? r.originalType.trim() : '';
  const t = typeof r.resultType === 'string' ? r.resultType.trim() : '';
  if (r.sameType === false) issues.push(`상품 종류가 달라요 (원본: ${o || '?'} / 결과: ${t || '?'})`);
  if (r.sameSilhouette === false) issues.push('상품 모양(실루엣·길이·폭)이 원본과 달라요');
  if (r.sameColor === false && !opts.allowColorChange) issues.push('상품 색상이 원본과 달라요');
  if (r.sameParts === false) issues.push('상품의 부품·디테일(밴드·솔기·주머니·개수 등)이 원본과 달라요');
  if (r.looksNatural === false) {
    issues.push('결과 그림에 어색하게 뭉개지거나 의미 없는 물체·도형이 있어요 (특히 위쪽·가장자리)');
  }
  // 사용 장면(소품·배경까지 AI가 그린 그림)에서만: 소품·배경에 읽을 수 있는 글자·로고가 있으면 불합격
  if (opts.sceneUse && r.hasText === true) issues.push('결과 그림에 글자·로고가 보여요 (소품 용기에도 글자·로고 없이)');
  if (issues.length > 0 && typeof r.note === 'string' && r.note.trim()) issues.push(r.note.trim().slice(0, 120));
  return {
    ok: issues.length === 0,
    issues,
    skipped: false,
    originalType: o || undefined,
    resultType: t || undefined,
    ...(partMismatches.length > 0 ? { partMismatches } : {}),
  };
}

function parseJsonObject(text: string): any {
  const cleaned = text.replace(/```json\s*|```\s*/g, '').trim();
  const s = cleaned.indexOf('{');
  const e = cleaned.lastIndexOf('}');
  if (s === -1 || e <= s) throw new Error('JSON 없음');
  return JSON.parse(cleaned.slice(s, e + 1));
}

// 결과 사진에서 세어볼 부품 이름 (확실한 부품만 - 개수는 일부러 알려주지 않는다: 블라인드로 세게 해야 "맞게 센 척"을 막는다)
function partCountNames(parts: PartsSpec): string[] {
  return parts.parts.filter((p) => p.certain).map((p) => p.name);
}

function partCountInstruction(parts: PartsSpec): string {
  return `\n\n[부품 개수 세기] 두 번째 사진에서 판매 상품으로 보이는 것을 "한 대씩 따로" 보고, 한 대마다 아래 부품이 몇 개 있는지 두 번째 사진만 보고 직접 세어 instances에 적으세요 (첫 번째 사진의 개수에 맞춰 세지 마세요). 부품 이름: ${partCountNames(parts).join(', ')}. 상품이 여러 대면 한 대당 한 항목입니다. 가려지거나 잘려서 그 부품을 정확히 셀 수 없으면 그 항목에서 그 부품은 빼세요. 어느 상품도 정확히 셀 수 없으면 countable=false로 하세요.`;
}

function partCountJsonFields(parts: PartsSpec): string {
  const obj = partCountNames(parts)
    .map((n) => `${JSON.stringify(n)}:0`)
    .join(',');
  return `"countable":true,"instances":[{${obj}}],`;
}

export async function verifyProductMatch(
  original: { buffer: Buffer; mimeType: string },
  generated: Buffer,
  ctx: { productHint?: string | null; allowColorChange?: boolean; sceneUse?: boolean; parts?: PartsSpec | null; strict?: boolean } = {}
): Promise<MatchVerdict> {
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return { ok: true, issues: [], skipped: true };
    const prompt = `두 장의 사진을 비교하세요. 첫 번째는 실제 판매할 상품의 원본 사진이고, 두 번째는 AI가 그 상품을 이용해 만든 마케팅 이미지입니다. 두 번째 사진 속 상품이 첫 번째 사진의 "같은 상품"으로 보이는지 엄격하게 검사하세요.${ctx.productHint ? `\n참고 - 상품 정보: ${ctx.productHint}` : ''}

비교 기준:
- 상품 종류: 같은 종류인가? 비슷해 보여도 종류가 다르면 false (예: 사각 드로즈/박서 ↔ 삼각팬티, 긴팔 ↔ 반팔, 롱 ↔ 숏, 컵 ↔ 텀블러)
- 실루엣: 길이·폭·다리/소매 부분의 모양이 같은가
- 색상: 상품 본체와 밴드/포인트 색이 같은가${ctx.allowColorChange ? ' (이번엔 색 변경을 요청했으므로 항상 true)' : ''}
- 부품·디테일: 밴드, 솔기, 주머니, 지퍼, 로고 자리, 개수가 같은가. 특히 원본에 없는 봉제선·솔기·앞 트임(플라이)·가운데 세로선·곡선 박음질이 결과에 새로 생겼거나, 원본에 있는 것이 사라졌으면 sameParts=false (AI가 속옷·의류 앞면에 없는 봉제선을 그려 넣는 일이 잦으니 원단 면을 꼼꼼히 비교)
- 자연스러움(looksNatural): 두 번째 사진이 그대로 상세페이지에 써도 될 만큼 자연스러운가. 위·아래·가장자리에 정체불명의 상자·도형·떠 있는 물체, 뭉개지거나 녹은 부분, 어색하게 잘리거나 겹친 부분, 흐림 덩어리, 의미 없는 줄·선만 있는 장면이면 false
문제 삼지 않을 것: 촬영 각도, 배경, 조명, 손·모델·연기·반짝임 같은 연출, 사진 속 글자, 크기.
${
      ctx.strict
        ? '이번 검사는 엄격 모드입니다: 판매 상품의 구조(칸·칸막이의 유무와 개수, 뚜껑·손잡이·바닥 형태, 가로세로 비율, 모서리 모양)가 원본과 조금이라도 다르면 false입니다. 원본에서 보이지 않던 구조를 추측해서 그려 넣었거나, 원본에 없는 다른 상품(비슷한 다른 수납함·다른 용기)으로 바뀌었으면 sameType 또는 sameParts를 false로 하세요. 애매하면 false로 판단하세요.'
        : '애매하면 true로 판단하되, 종류나 실루엣이 다르거나 부자연스러우면 반드시 false입니다.'
    }${
      ctx.sceneUse
        ? ctx.parts
          ? // 부품 명세가 있을 때: "개수 차이 무시"와 "부품 개수 비교"가 부딪치지 않게 대수와 한 대의 구성을 분리해서 말한다
            `\n\n[사용 장면 검사] 두 번째 사진은 같은 상품이 여러 개 놓이거나 수납함·선반·일반 용기 같은 소품과 함께 있는 '사용 장면'입니다. 상품 대수·배치·소품·배경·크기·촬영 각도 차이는 문제 삼지 마세요. 소품이 상품과 비슷해 보여도 소품은 무시하세요. 단, 판매 상품으로 보이는 각각의 "한 대"는 첫 번째 사진의 상품과 같은 종류·모양·색·부품 구성(부품의 종류와 개수)이어야 합니다.\nhasText: 두 번째 사진의 소품 또는 배경에 읽을 수 있는 글자·로고·워터마크가 있으면 true (상품 자체에 원래 인쇄된 글자는 제외).${partCountNames(ctx.parts).length > 0 ? partCountInstruction(ctx.parts) : ''}`
          : `\n\n[사용 장면 검사] 두 번째 사진은 같은 상품이 여러 개 놓이거나 수납함·선반·일반 용기 같은 소품과 함께 있는 '사용 장면'입니다. 상품 개수·배치·소품·배경·크기·촬영 각도 차이는 문제 삼지 말고, 사진에서 판매 상품으로 보이는 것이 첫 번째 사진의 상품과 같은 종류·모양·색·부품인지만 보세요. 소품이 상품과 비슷해 보여도 소품은 무시하세요.\nhasText: 두 번째 사진의 소품 또는 배경에 읽을 수 있는 글자·로고·워터마크가 있으면 true (상품 자체에 원래 인쇄된 글자는 제외).`
        : ''
    }

JSON 객체로만 답하세요:
{"originalType":"원본 상품 종류를 한국어로 짧게","resultType":"결과 속 상품 종류","sameType":true,"sameSilhouette":true,"sameColor":true,"sameParts":true,"looksNatural":true,${ctx.sceneUse ? '"hasText":false,' : ''}${
      ctx.sceneUse && ctx.parts && partCountNames(ctx.parts).length > 0 ? partCountJsonFields(ctx.parts) : ''
    }"note":"다르면 무엇이 어떻게 다른지 한 줄"}`;
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${VISION_MODEL}:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // 멈춘 검사가 후보 병렬·편집의 시간 예산을 깨지 않게 한다 (타임아웃이면 아래 catch가 '검사 못 함'으로 통과시킨다)
        signal: AbortSignal.timeout(45_000),
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: prompt },
                { inlineData: { mimeType: original.mimeType, data: original.buffer.toString('base64') } },
                { inlineData: { mimeType: 'image/jpeg', data: generated.toString('base64') } },
              ],
            },
          ],
        }),
      }
    );
    const json = await res.json();
    if (!res.ok) throw new Error(json?.error?.message || `HTTP ${res.status}`);
    const text: string = (json.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || '').join('');
    return judgeMatch(parseJsonObject(text), { allowColorChange: ctx.allowColorChange, sceneUse: ctx.sceneUse, parts: ctx.sceneUse ? ctx.parts : undefined });
  } catch (e: any) {
    console.error('[outputVerifier] 상품 일치 검사 실패 - 통과 처리:', e?.message || e);
    return { ok: true, issues: [], skipped: true };
  }
}

// 패키지(세트) 사용 장면용: 결과 그림에 판매 상품이 몇 개 그려졌는지 "블라인드"로 센다 (기대 개수를 알려주지 않는다).
// original은 판매 구성을 정확한 수량대로 담은 합성 사진. 세지 못하면(호출 실패·해석 실패) null.
export async function countSaleUnits(original: { buffer: Buffer; mimeType: string }, generated: Buffer): Promise<number | null> {
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return null;
    const prompt = `두 장의 사진입니다. 첫 번째는 판매하는 상품 구성(같은 상품 여러 개를 흰 배경에 놓은 사진)이고, 두 번째는 AI가 만든 사용 장면 그림입니다.
두 번째 사진에서 **첫 번째 사진에 있는 판매 상품과 같은 모양의 물건이 모두 몇 개** 보이는지 세어주세요. 선반·바구니·화장품·수건 같은 소품은 세지 마세요. 일부가 가려져도 한 개로 세고, 첫 번째 사진의 개수에 맞추려 하지 말고 두 번째 사진만 보고 세세요.
JSON 객체로만 답하세요: {"count":0,"note":"어디에 몇 개 있는지 한 줄"}`;
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${VISION_MODEL}:generateContent?key=${apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(45_000),
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: prompt },
              { inlineData: { mimeType: original.mimeType, data: original.buffer.toString('base64') } },
              { inlineData: { mimeType: 'image/jpeg', data: generated.toString('base64') } },
            ],
          },
        ],
      }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json?.error?.message || `HTTP ${res.status}`);
    const text: string = (json.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || '').join('');
    const n = Number(parseJsonObject(text)?.count);
    return Number.isInteger(n) && n >= 0 && n <= 50 ? n : null;
  } catch (e: any) {
    console.error('[outputVerifier] 상품 개수 세기 실패:', e?.message || e);
    return null;
  }
}

// 틀린 점을 다음 생성 지시에 박아 넣는 문장
export function buildFixNote(verdict: MatchVerdict): string {
  const pm = verdict.partMismatches || [];
  // 부품 개수 사유(issues 맨 앞 pm.length개)는 "정확히 N개여야 합니다" 형식의 단호한 문장으로 바꿔 알린다
  const partLines = pm.map((m) =>
    m.want === 0
      ? `- ${withJosa(m.name, '은', '는')} 없어야 합니다. ${m.got}개로 그려졌습니다.`
      : `- ${withJosa(m.name, '은', '는')} 정확히 ${m.want}개여야 합니다. ${m.got}개로 그려졌습니다.`
  );
  const lines = [...partLines, ...(pm.length > 0 ? verdict.issues.slice(pm.length) : verdict.issues).map((i) => `- ${i}`)].join('\n');
  const type = verdict.originalType ? `원본 상품은 "${verdict.originalType}"입니다. ` : '';
  return `[이전 결과에서 틀린 점 - 이번엔 반드시 고치세요]\n${lines}\n${type}원본 사진 속 상품의 종류·모양·색·부품을 그대로 옮기고, 비슷한 다른 종류의 상품으로 바꿔 그리지 마세요.`;
}

export interface VerifiedBackground {
  buffer: Buffer;
  // 'ok': 검사 통과 / 'skipped': 검사를 못 해서 통과 / 'retried': 다시 만들어서 통과 / 'fallback': 원본 사진으로 대체
  result: 'ok' | 'skipped' | 'retried' | 'fallback';
  issues: string[];
}

// 만들기 -> 검사 -> (다르면) 틀린 점을 알려주고 다시 만들기 -> 그래도 다르면 원본 사진 사용.
// 한 번 더 만드는 것까지만 한다 (서버 제한 시간 때문에 최대 2번 생성).
export async function generateWithVerification(deps: {
  generate: (fixNote: string | null, attempt: number) => Promise<Buffer>;
  verify: (generated: Buffer) => Promise<MatchVerdict>;
  fallback: () => Promise<Buffer>;
  maxAttempts?: number;
}): Promise<VerifiedBackground> {
  const max = deps.maxAttempts ?? 2;
  let fixNote: string | null = null;
  let lastIssues: string[] = [];
  for (let attempt = 1; attempt <= max; attempt++) {
    let buf: Buffer;
    try {
      buf = await deps.generate(fixNote, attempt);
    } catch (e) {
      if (attempt === 1) throw e; // 첫 생성부터 실패하면 기존처럼 오류로 알린다
      break; // 다시 만들기가 실패하면 원본 사진으로 대체
    }
    const verdict = await deps.verify(buf);
    if (verdict.ok) {
      return { buffer: buf, result: verdict.skipped ? 'skipped' : attempt > 1 ? 'retried' : 'ok', issues: [] };
    }
    lastIssues = verdict.issues;
    fixNote = buildFixNote(verdict);
  }
  return { buffer: await deps.fallback(), result: 'fallback', issues: lastIssues };
}

// ---------------------------------------------------------------------------
// 후보 여러 장을 동시에 만들어 검사하고 통과한 것을 고른다 (사용 장면용)
// ---------------------------------------------------------------------------
export interface CandidateSummary {
  requested: number; // 처음에 동시에 만든 후보 수
  generated: number; // 생성에 성공한 후보 수
  passed: number; // 검사를 통과한 후보 수 (검사 못 해서 통과한 것 포함)
}

export interface CandidateResult extends VerifiedBackground {
  candidates: CandidateSummary;
}

// 검사 결과 점수 (낮을수록 좋음). 부품 개수 불일치는 가중치를 크게 둔다.
export function scoreVerdict(v: MatchVerdict): number {
  return v.issues.length + 5 * (v.partMismatches?.length ?? 0) + (v.skipped ? 0.5 : 0);
}

// 통과한 후보 중 가장 좋은 것의 위치. 검사를 실제로 통과한 것 > 검사를 못 해서 통과한 것, 같으면 먼저 만든 것.
export function pickBestPassing(verdicts: MatchVerdict[]): number {
  let best = -1;
  for (let i = 0; i < verdicts.length; i++) {
    if (!verdicts[i].ok) continue;
    if (best === -1 || scoreVerdict(verdicts[i]) < scoreVerdict(verdicts[best])) best = i;
  }
  return best;
}

// 여러 후보의 틀린 점을 하나로 합친다 (부품 개수 사유가 맨 앞, 같은 문장은 한 번만)
export function mergeVerdicts(verdicts: MatchVerdict[]): MatchVerdict {
  const mismatches: PartMismatch[] = [];
  const partIssues: string[] = [];
  const others: string[] = [];
  for (const v of verdicts) {
    const pm = v.partMismatches || [];
    pm.forEach((m, i) => {
      if (mismatches.some((x) => normKey(x.name) === normKey(m.name) && x.got === m.got && x.want === m.want)) return;
      mismatches.push(m);
      partIssues.push(v.issues[i]);
    });
    for (const issue of v.issues.slice(pm.length)) if (!others.includes(issue)) others.push(issue);
  }
  const first = verdicts.find((v) => v.originalType);
  return {
    ok: false,
    issues: [...partIssues, ...others],
    skipped: false,
    originalType: first?.originalType,
    resultType: first?.resultType,
    ...(mismatches.length > 0 ? { partMismatches: mismatches } : {}),
  };
}

// 후보 N장을 동시에(생성+검사) -> 통과한 것 선택 -> 모두 불합격이면 합친 틀린 점으로 1회만 다시 -> 그래도 안 되면 원본 사진 사용.
// - 한 후보의 생성이 실패해도 나머지로 진행한다. 전부 생성 실패면 첫 오류를 그대로 던진다(호출 쪽이 한국어 오류로 기록).
// - canRetry가 false(시간 초과)면 다시 만들지 않고 바로 원본 사진으로 대체한다.
export async function generateCandidatesWithVerification(deps: {
  candidates: number;
  generate: (fixNote: string | null, attempt: number, index: number) => Promise<Buffer>;
  verify: (generated: Buffer) => Promise<MatchVerdict>;
  fallback: () => Promise<Buffer>;
  canRetry?: () => boolean;
}): Promise<CandidateResult> {
  const n = Math.max(1, Math.floor(deps.candidates));
  const settled = await Promise.allSettled(
    Array.from({ length: n }, async (_, i) => {
      const buf = await deps.generate(null, 1, i);
      const verdict = await deps.verify(buf);
      return { buf, verdict };
    })
  );
  const done: { buf: Buffer; verdict: MatchVerdict }[] = [];
  let firstError: unknown = null;
  for (const s of settled) {
    if (s.status === 'fulfilled') done.push(s.value);
    else if (firstError === null) firstError = s.reason;
  }
  if (done.length === 0) throw firstError instanceof Error ? firstError : new Error(String(firstError));

  const passed = done.filter((d) => d.verdict.ok).length;
  const summary: CandidateSummary = { requested: n, generated: done.length, passed };
  const bestIdx = pickBestPassing(done.map((d) => d.verdict));
  if (bestIdx >= 0) {
    const b = done[bestIdx];
    return { buffer: b.buf, result: b.verdict.skipped ? 'skipped' : 'ok', issues: [], candidates: summary };
  }

  const merged = mergeVerdicts(done.map((d) => d.verdict));
  if (deps.canRetry && !deps.canRetry()) {
    return { buffer: await deps.fallback(), result: 'fallback', issues: merged.issues, candidates: summary };
  }
  let retried: { buf: Buffer; verdict: MatchVerdict } | null = null;
  try {
    const buf = await deps.generate(buildFixNote(merged), 2, 0);
    retried = { buf, verdict: await deps.verify(buf) };
  } catch {
    // 다시 만들기가 실패하면 원본 사진으로 대체 (첫 후보 불합격 사유를 보여준다)
  }
  if (retried?.verdict.ok) {
    return { buffer: retried.buf, result: retried.verdict.skipped ? 'skipped' : 'retried', issues: [], candidates: summary };
  }
  return {
    buffer: await deps.fallback(),
    result: 'fallback',
    issues: retried ? retried.verdict.issues : merged.issues,
    candidates: summary,
  };
}
