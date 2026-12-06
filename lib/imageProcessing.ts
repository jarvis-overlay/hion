// "판매" 대분류 - 1688 원본 이미지를 한국 판매용으로 가공하는 세 기능:
//   1) 번역: Gemini 비전으로 이미지 속 중국어 텍스트 위치+번역문을
//      한 번에 뽑아내고, sharp로 그 자리에 흰 박스+번역문을 합성한다
//      (OCR과 번역을 나누지 않고 비전 모델 한 번으로 처리).
//   2) 누끼: remove.bg API로 배경 제거.
//   3) 쿠팡 규격 리사이즈: AI 업스케일이 아니라 쿠팡 상세페이지
//      이미지가 요구하는 가로 860px 규격에 맞추는 단순 리사이즈라,
//      외부 API 없이 sharp로 로컬 처리한다.
//
// 1)/2)는 실제 서비스 키가 있어야 동작하고, 키가 없으면 명확한 한국어
// 에러로 바로 알려준다 (다른 lib 파일들과 동일한 requireEnv 패턴).
import sharp from 'sharp';
import { createCanvas, registerFont } from 'canvas';
import path from 'path';
import { fetchCoupangBestsellers } from './brightdata';
import { FONT_BOLD, FONT_EXTRABOLD, ensureKoreanFontRegistered } from './fonts';
import {
  composeDetailSection,
  composeTypographySection,
  composeOverlaySection,
  composeSpecTableSection,
  composeSizeTableSection,
  type DetailSectionInput,
} from './detailRender';
import { DETAIL_IMAGE_WIDTH, THUMBNAIL_IMAGE_SIZE } from './imageSpecs';
import { packageGrid } from './thumbnailPackage';
import { composeTemplate } from './packageCompose';
import { refineCutoutWithAiMask } from './aiMask';
import { solidifyHollowCutout, guardWhiteCanvasCutout } from '@/lib/cutoutSolid';
import { resolveTemplate, BADGE_STRIP, type TemplateChoice } from './packageTemplates';
import { normalizePartsSpec, type PartsSpec } from './mainMode';

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} 환경변수가 설정 안 되어있어요.`);
  return v;
}

// Gemini가 돌려주는 영어 오류를 사용자가 바로 이해하고 조치할 수 있는 한국어로 바꾼다 (결제 한도·크레딧 소진이 가장 흔함)
export function geminiErrorMessage(raw: unknown, status: number, fallback: string): string {
  const msg = typeof raw === 'string' ? raw : '';
  if (/prepayment|credits? (are|is)? ?depleted|billing|insufficient/i.test(msg)) {
    return 'Gemini API 선불 크레딧이 소진됐어요. Google AI Studio(aistudio.google.com)에서 결제·크레딧을 충전한 뒤 다시 생성해주세요.';
  }
  if (status === 429 || /quota|RESOURCE_EXHAUSTED|rate limit/i.test(msg)) {
    return 'Gemini API 사용 한도를 넘었어요. 잠시 후 다시 시도하거나 AI Studio에서 한도·결제를 확인해주세요.';
  }
  if (status === 403 || /API key|permission/i.test(msg)) {
    return 'Gemini API 키 또는 권한에 문제가 있어요. AI Studio에서 키 상태를 확인해주세요.';
  }
  return msg || fallback;
}

// 1688 상품 페이지는 로그인 없인 못 열지만, 거기 박힌 사진 CDN 링크
// 자체(img.alicdn.com 등)는 로그인 없이도 공개 접근되는 걸 실측으로
// 확인함 - 파일 업로드 대신 "이미지 URL 붙여넣기"로 바로 가져올 수
// 있게 하는 공용 헬퍼. 이미지가 아닌 URL을 넣는 실수를 바로 잡아주기
// 위해 content-type을 확인한다.
export async function fetchImageFromUrl(url: string): Promise<{ buffer: Buffer; mimeType: string }> {
  let res: Response;
  if (url.startsWith('//')) url = `https:${url}`; // 쿠팡 등은 https:를 뺀 주소로 주는 일이 많다
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(20_000) }); // 응답 없이 멈춘 주소가 전체를 붙잡지 않게
  } catch (e: any) {
    throw new Error(`이미지 URL에 접속하지 못했어요: ${e?.message || String(e)}`);
  }
  if (!res.ok) throw new Error(`이미지 URL을 불러오지 못했어요 (HTTP ${res.status})`);
  const contentType = (res.headers.get('content-type') || '').split(';')[0];
  if (!contentType.startsWith('image/')) {
    throw new Error('이 URL은 이미지가 아니에요. 이미지 파일 주소(끝이 .jpg/.png 등)가 맞는지 확인해주세요.');
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  return { buffer, mimeType: contentType };
}

// 쿠팡에서 실제로 잘 팔리는 경쟁 상품 사진을 AI 생성 호출에 "스타일
// 참고용"으로 같이 넣어주기 위한 헬퍼. 프로젝트에 카테고리/검색어를
// 입력해둔 경우에만 호출되고, 실패하거나 이미지가 없으면 빈 배열을
// 돌려줘서 참고 없이도 생성 자체는 항상 계속 진행되게 한다.
export async function fetchTopSellerReferenceImages(
  category: string,
  limit = 2
): Promise<{ buffer: Buffer; mimeType: string }[]> {
  const q = category.trim();
  if (!q) return [];
  try {
    const bestsellers = await fetchCoupangBestsellers(q, limit * 3);
    const candidates = bestsellers.filter((b) => b.imageUrl).slice(0, limit);
    const fetched = await Promise.all(
      candidates.map(async (b) => {
        try {
          return await fetchImageFromUrl(b.imageUrl!);
        } catch {
          return null;
        }
      })
    );
    return fetched.filter((f): f is { buffer: Buffer; mimeType: string } => f !== null);
  } catch (e) {
    console.error('[imageProcessing] 인기상품 레퍼런스 조회 실패:', e);
    return [];
  }
}

export { FONT_BOLD, FONT_EXTRABOLD, ensureKoreanFontRegistered };


export interface TranslatedRegion {
  // 이미지 전체 대비 0~1 비율 좌표 (해상도 무관하게 쓰기 위함)
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
  originalText: string;
  translatedText: string;
}

// 실제 키로 테스트해보니 gemini-2.5-flash는 신규 키에 막혀있고
// gemini-3.6-flash를 쓰라고 안내함 - 모델명이 또 바뀔 수 있어서 환경
// 변수로 오버라이드 가능하게 함.
export const VISION_MODEL = process.env.GEMINI_VISION_MODEL || 'gemini-3.6-flash';

// Gemini 비전 모델에게 이미지 속 텍스트 위치+원문+번역문을 한 번에
// 요청한다. 정확한 픽셀 좌표 대신 0~1 비율로 받아서(해상도 독립적),
// 합성 단계에서 실제 이미지 크기에 맞게 다시 환산한다.
export async function detectAndTranslateText(imageBuffer: Buffer, mimeType: string): Promise<TranslatedRegion[]> {
  const apiKey = requireEnv('GEMINI_API_KEY');
  const base64 = imageBuffer.toString('base64');

  const prompt = `이 이미지 안에 중국어 텍스트가 있으면 전부 찾아서, 각 텍스트 블록의 위치와 한국어 번역을 알려주세요.

반드시 아래 JSON 배열 형식으로만 응답하세요 (텍스트가 하나도 없으면 빈 배열 []):
[
  {
    "xMin": 0.0~1.0 사이 (이미지 왼쪽 기준 텍스트 블록 시작 비율),
    "yMin": 0.0~1.0 사이 (이미지 위쪽 기준 텍스트 블록 시작 비율),
    "xMax": 0.0~1.0 사이 (텍스트 블록 끝 비율),
    "yMax": 0.0~1.0 사이 (텍스트 블록 끝 비율),
    "originalText": "원문 그대로",
    "translatedText": "자연스러운 한국어 번역"
  }
]`;

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${VISION_MODEL}:generateContent?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            parts: [{ text: prompt }, { inlineData: { mimeType, data: base64 } }],
          },
        ],
      }),
    }
  );
  const json = await res.json();
  if (!res.ok) {
    throw new Error(geminiErrorMessage(json?.error?.message, res.status, `Gemini API 오류 (HTTP ${res.status})`));
  }

  const text: string = (json.candidates?.[0]?.content?.parts || [])
    .map((p: any) => p.text || '')
    .join('');
  const cleaned = text.replace(/```json\s*|```\s*/g, '').trim();
  const start = cleaned.indexOf('[');
  const end = cleaned.lastIndexOf(']');
  const jsonText = start !== -1 && end !== -1 && end > start ? cleaned.slice(start, end + 1) : cleaned;

  try {
    const parsed = JSON.parse(jsonText);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    console.error('[imageProcessing] Gemini 응답 파싱 실패:', text.slice(0, 500));
    throw new Error('이미지 속 텍스트 인식 결과를 해석하지 못했어요.');
  }
}

// 인식된 텍스트 영역마다 흰 박스를 깔고 번역문을 그 위에 그려서
// 원본 이미지에 합성한다. canvas로 오버레이 레이어를 그려서 sharp로
// 합치는 방식 - 폰트 파일을 직접 읽어 쓰므로 어떤 서버 환경에서도
// 글자가 정확하게 나온다.
export async function compositeTranslatedImage(
  imageBuffer: Buffer,
  regions: TranslatedRegion[]
): Promise<Buffer> {
  const meta = await sharp(imageBuffer).metadata();
  const width = meta.width || 800;
  const height = meta.height || 800;

  if (regions.length === 0) {
    return sharp(imageBuffer).png().toBuffer();
  }

  ensureKoreanFontRegistered();
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  for (const r of regions) {
    const x = r.xMin * width;
    const y = r.yMin * height;
    const w = Math.max(1, (r.xMax - r.xMin) * width);
    const h = Math.max(1, (r.yMax - r.yMin) * height);
    const fontSize = Math.max(10, Math.min(h * 0.7, (w / Math.max(1, r.translatedText.length)) * 1.8));

    ctx.fillStyle = 'white';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = 'black';
    ctx.font = `${fontSize}px ${FONT_BOLD}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(r.translatedText, x + w / 2, y + h / 2);
  }

  return sharp(imageBuffer)
    .composite([{ input: canvas.toBuffer('image/png') }])
    .png()
    .toBuffer();
}

// remove.bg - image_url 방식은 remove.bg 서버가 우리 URL을 직접
// 가져가야 하는데, 호스트에 따라 못 가져오는 경우가 실측으로 확인돼서
// (핫링크 차단 등) 이미지 바이트를 직접 업로드하는 방식으로 처리한다.
export async function removeImageBackground(imageBuffer: Buffer, contentType: string): Promise<Buffer> {
  const apiKey = requireEnv('REMOVE_BG_API_KEY');

  const ext = contentType.includes('png') ? 'png' : contentType.includes('webp') ? 'webp' : 'jpg';
  const form = new FormData();
  form.append('image_file', new Blob([new Uint8Array(imageBuffer)], { type: contentType.split(';')[0] }), `image.${ext}`);
  form.append('size', 'auto');

  const res = await fetch('https://api.remove.bg/v1.0/removebg', {
    method: 'POST',
    headers: { 'X-Api-Key': apiKey },
    body: form,
  });

  if (!res.ok) {
    const errJson = await res.json().catch(() => null);
    throw new Error(errJson?.errors?.[0]?.title || `remove.bg 오류 (HTTP ${res.status})`);
  }

  const arrayBuffer = await res.arrayBuffer();
  return Buffer.from(arrayBuffer);
}

// remove.bg는 월 무료 호출이 금방 바닥나는데, 이 함수를 부르기 직전
// cleanProductPhotoForCutout에서 Gemini가 이미 배경을 거의 순백색으로
// 정리해준 상태라 - "흰색에 가까운 픽셀을 투명하게" 만드는 단순한
// 색상 기반 처리만으로도 쓸만한 누끼가 나온다(API 호출/비용 없음).
// remove.bg처럼 "이게 진짜 제품인지 배경인지"를 의미적으로 구분하진
// 못해서, 제품 자체에 흰색/아주 밝은 색 부분(흰 티셔츠 등)이 있으면
// 그 부분도 같이 투명해질 수 있다 - 품질이 안 좋으면 아래 호출부를
// removeImageBackground(remove.bg)로 다시 바꾸면 된다.
async function removeWhiteBackground(imageBuffer: Buffer): Promise<Buffer> {
  const { data, info } = await sharp(imageBuffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;

  // 거리가 WHITE_LOW 이하면 배경(완전 투명), WHITE_HIGH 이상이면 제품
  // (완전 불透명), 그 사이는 경계선 안티에일리어싱을 위해 선형 보간한다.
  const WHITE_LOW = 18;
  const WHITE_HIGH = 60;
  for (let i = 0; i < data.length; i += channels) {
    const distance = 255 - Math.min(data[i], data[i + 1], data[i + 2]);
    let alpha: number;
    if (distance <= WHITE_LOW) alpha = 0;
    else if (distance >= WHITE_HIGH) alpha = 255;
    else alpha = Math.round(((distance - WHITE_LOW) / (WHITE_HIGH - WHITE_LOW)) * 255);
    data[i + 3] = Math.min(data[i + 3], alpha);
  }

  return sharp(data, { raw: { width, height, channels } }).png().toBuffer();
}

// 배경과 이어진 흰색만 지우는 누끼. removeWhiteBackground는 상품 안쪽의 흰색까지 전부 투명하게 만들어서
// 하얀 상품이 색 있는 배경 위에서 반투명하게 비쳐 보인다. 이 함수는 사진 가장자리에서 시작해 이어진 흰 영역만
// 배경으로 보고, 상품 안쪽의 흰색(하얀 플라스틱·흰 천 등)은 그대로 불투명하게 둔다.
// strict=true: 코드로 합성한 순백 배경(패키지)용. 배경 판정을 아주 좁게(거의 255) 해서, 하얀 상품 몸통(240~252)이
// 외곽선이 약간만 끊겨도 배경과 이어져 통째로 투명해지는 문제(상품 안이 모자이크처럼 비치는 현상)를 막는다.
async function removeWhiteBackgroundEdge(imageBuffer: Buffer, strict = false): Promise<Buffer> {
  const { data, info } = await sharp(imageBuffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: W, height: H, channels } = info;
  const N = W * H;
  const WHITE_LOW = strict ? 4 : 18;
  const WHITE_HIGH = strict ? 30 : 60;
  const dist = (p: number) => 255 - Math.min(data[p * channels], data[p * channels + 1], data[p * channels + 2]);
  const isBg = (p: number) => data[p * channels + 3] < 24 || dist(p) <= WHITE_LOW;
  const reached = new Uint8Array(N);
  const stack = new Int32Array(N);
  let top = 0;
  const push = (p: number) => {
    if (reached[p] || !isBg(p)) return;
    reached[p] = 1;
    stack[top++] = p;
  };
  for (let x = 0; x < W; x++) {
    push(x);
    push((H - 1) * W + x);
  }
  for (let y = 0; y < H; y++) {
    push(y * W);
    push(y * W + W - 1);
  }
  while (top > 0) {
    const p = stack[--top];
    const x = p % W;
    if (x > 0) push(p - 1);
    if (x < W - 1) push(p + 1);
    if (p >= W) push(p - W);
    if (p < N - W) push(p + W);
  }
  for (let p = 0; p < N; p++) {
    const a = p * channels + 3;
    if (reached[p]) {
      data[a] = 0;
      continue;
    }
    // 배경과 맞닿은 테두리만 부드럽게(안티에일리어싱), 안쪽은 그대로 불투명
    const x = p % W;
    const nearBg =
      (x > 0 && reached[p - 1]) || (x < W - 1 && reached[p + 1]) || (p >= W && reached[p - W]) || (p < N - W && reached[p + W]);
    if (nearBg) {
      const d = dist(p);
      const alpha = d >= WHITE_HIGH ? 255 : Math.round(((d - WHITE_LOW) / (WHITE_HIGH - WHITE_LOW)) * 255);
      data[a] = Math.min(data[a], Math.max(0, alpha));
    }
  }
  return sharp(data, { raw: { width: W, height: H, channels } }).png().toBuffer();
}

// 누끼에서 "가장 큰 덩어리"와 비슷한 크기의 덩어리만 남기고 작은 조각(옆 상품이 크롭에 걸쳐 남은 부분, 얼룩)은 지운다.
// 사진 한 장에 같은 상품의 여러 색상이 나란히 있을 때, 고른 1개만 남기려고 쓴다.
export async function keepMainComponents(cutoutPng: Buffer, minRatio = 0.2): Promise<Buffer> {
  const { data, info } = await sharp(cutoutPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: W, height: H, channels } = info;
  const N = W * H;
  const label = new Int32Array(N); // 0 = 미방문/배경
  const sizes: number[] = [0];
  const stack = new Int32Array(N);
  const ON = 24; // 이 이상 불투명하면 상품 픽셀로 본다
  for (let s = 0; s < N; s++) {
    if (label[s] !== 0 || data[s * channels + 3] <= ON) continue;
    const id = sizes.length;
    let top = 0;
    let count = 0;
    stack[top++] = s;
    label[s] = id;
    while (top > 0) {
      const p = stack[--top];
      count++;
      const x = p % W;
      const y = (p - x) / W;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= W || (dx === 0 && dy === 0)) continue;
          const q = ny * W + nx;
          if (label[q] === 0 && data[q * channels + 3] > ON) {
            label[q] = id;
            stack[top++] = q;
          }
        }
      }
    }
    sizes.push(count);
  }
  if (sizes.length <= 2) return cutoutPng; // 덩어리가 없거나 하나뿐
  const largest = Math.max(...sizes);
  const keep = sizes.map((n) => n >= largest * minRatio);
  let removed = 0;
  for (let p = 0; p < N; p++) {
    const id = label[p];
    if (id !== 0 && !keep[id]) {
      data[p * channels + 3] = 0;
      removed++;
    } else if (id === 0) {
      data[p * channels + 3] = 0; // 아주 옅은 반투명 얼룩도 정리
    }
  }
  if (removed === 0 && sizes.length === 2) return cutoutPng;
  return sharp(data, { raw: { width: W, height: H, channels } }).png().toBuffer();
}

// 색상 이름(예: "블랙", "다크그레이", "베이지") -> 누끼의 평균색이 그 이름과 비슷한지 확인한다.
// 아는 이름만 검사하고(모르는 이름은 검사하지 않음), 어긋나면 안내 문구를, 맞거나 모르면 null을 돌려준다.
export async function colorMismatchNote(colorLabel: string, cutoutPng: Buffer): Promise<string | null> {
  const name = colorLabel.replace(/\s+/g, '').toLowerCase();
  const { data, info } = await sharp(cutoutPng).ensureAlpha().resize({ width: 200, height: 200, fit: 'inside' }).raw().toBuffer({ resolveWithObject: true });
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    if (data[i + 3] < 200) continue;
    r += data[i];
    g += data[i + 1];
    b += data[i + 2];
    n++;
  }
  if (n < 50) return null;
  r /= n; g /= n; b /= n;
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const sat = mx === 0 ? 0 : (mx - mn) / mx;
  let ok: boolean | null = null; // null = 모르는 색 이름
  if (/(다크그레이|진회색|차콜|짙은회색|darkgr[ae]y|charcoal)/.test(name)) ok = lum >= 45 && lum <= 140 && sat < 0.22;
  else if (/(블랙|검정|검은|black)/.test(name)) ok = lum < 80 && sat < 0.35;
  else if (/(화이트|흰|하양|white)/.test(name)) ok = lum > 205 && sat < 0.15;
  else if (/(그레이|회색|gr[ae]y)/.test(name)) ok = lum >= 80 && lum <= 200 && sat < 0.22;
  else if (/(네이비|남색|navy)/.test(name)) ok = lum < 110 && b > r + 10;
  else if (/(브라운|갈색|밤색|brown)/.test(name)) ok = r > b + 25 && lum < 160 && sat > 0.25;
  else if (/(베이지|아이보리|크림|beige|ivory|cream)/.test(name)) ok = lum > 165 && sat < 0.35 && r >= b;
  if (ok === null || ok) return null;
  return `"${colorLabel}"로 지정했는데 뽑힌 상품의 색이 달라 보여요(평균색 rgb ${Math.round(r)},${Math.round(g)},${Math.round(b)}). 사진에서 다른 색을 골랐을 수 있으니 결과를 확인해 주세요. 맞지 않으면 그 색만 따로 찍은 사진을 올리면 정확해요.`;
}

// "상세페이지 제작" - 섹션 하나(첨부 이미지 + 키워드/분위기/설명)를
// 근거로 상세페이지 한 장면을 만든다. 실측 결과 이미지 생성 모델이
// 한글을 깨진 글자로 렌더링하는 문제가 프롬프트 지시만으로는 해결이
// 안 돼서, 2단계로 나눈다:
//   1) Gemini에게는 "문구 없는" 배경/상품 합성 이미지만 만들게 한다
//      (키워드/분위기만 참고, 텍스트 렌더링은 아예 시키지 않음).
//   2) "설명"에 적은 문구는 AI가 그리게 하지 않고, sharp로 실제 폰트를
//      써서 우리가 직접 정확하게 합성한다 (번역 기능과 동일한 방식 -
//      글자가 깨질 수가 없음).
export const IMAGE_GEN_MODEL = process.env.GEMINI_IMAGE_MODEL || 'gemini-2.5-flash-image';

export type { DetailSectionLayout, DetailSectionTheme, DetailSectionInput, SpecRow, SizeTable, BrandPalette } from './detailRender';
export { composeSpecTableSection, composeSizeTableSection };

// 이미지 생성 모델은 "그대로 유지하라"는 지시만으로는 발받침대 같은 작은
// 부품을 자주 놓친다(실측: 프롬프트 강화 후에도 트레이의 바닥 발이
// 사라짐). 그래서 생성 전에 비전 모델이 상품 사진의 구조를 먼저 글로
// 정확히 명세하게 하고, 그 명세를 생성 지시에 박아 넣는다. 실패해도
// 생성 자체는 막지 않도록 null을 돌려준다.
export async function describeProductAppearance(productImage: {
  buffer: Buffer;
  mimeType: string;
}): Promise<string | null> {
  try {
    const apiKey = requireEnv('GEMINI_API_KEY');
    const prompt = `이 사진 속 판매 상품의 외형을 다른 사람이 사진 없이도 똑같이 그릴 수 있도록 한국어 글머리표로 정확히 명세해주세요. 사진 속 글자·로고·배경은 언급하지 마세요.
반드시 포함할 항목:
- 상품 종류와 실루엣을 가장 먼저, 정확한 이름으로 (옷이면 사각 드로즈/삼각팬티/반팔/긴팔 등 정확한 종류와 길이·밴드 형태. 비슷한 다른 종류와 헷갈리지 않게 "~이지 ~가 아님"까지)
- 전체 형태와 대략적인 비율 (예: 원형 트레이, 높이 대비 지름)
- 주 재질/색상과 표면 질감 (주름·골·광택 등)
- 바닥의 발받침대·고무발·다리·받침: 있으면 개수, 색, 모양, 위치, 바닥에서 얼마나 띄우는지
- 손잡이·뚜껑·구멍·홈·테두리 등 작은 부품이 있으면 각각의 위치와 모양
- 봉제선·솔기·트임(앞 열림)·주머니·지퍼·라벨의 유무와 위치. 없는 것은 반드시 "없음"이라고 적기 (예: "앞면은 봉제선·트임 없이 매끈한 한 장의 원단")
- 사진에서 가려져 있거나 일부만 보이는 부품이 있으면 그렇다고 명시
없는 부품을 지어내지 말고 보이는 것만 적으세요. 10줄 이내.`;
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${VISION_MODEL}:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { inlineData: { mimeType: productImage.mimeType, data: productImage.buffer.toString('base64') } },
                { text: prompt },
              ],
            },
          ],
        }),
      }
    );
    const json = await res.json();
    if (!res.ok) return null;
    const text: string = (json.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || '').join('').trim();
    return text || null;
  } catch (e) {
    console.error('[imageProcessing] 상품 외형 명세 실패:', e);
    return null;
  }
}

// 사용 장면용 "부품 명세": 상품 한 대 기준 부품 이름·개수를 JSON으로 구조화해서 읽는다 (자유글 명세는 개수가 흐려져
// 칸막이 2개짜리가 3개로 그려지는 일이 있었다). 사용자 메모(note)가 사진과 다르면 메모를 우선한다(source:'user').
// 호출·JSON 해석이 실패하면 null - 호출 쪽이 describeProductAppearance 글 명세로 대신하거나 명세 없이 진행한다 (전체를 깨지 않는다).
export async function describeProductParts(
  productImage: { buffer: Buffer; mimeType: string },
  note?: string | null
): Promise<PartsSpec | null> {
  try {
    const apiKey = requireEnv('GEMINI_API_KEY');
    const memo = (note || '').trim().slice(0, 400);
    const prompt = `이 사진 속 판매 상품 "한 대"를 기준으로 부품 구성을 정확히 읽어주세요. 사진 속 글자·로고·배경·소품은 무시하세요.${
      memo
        ? `\n판매자가 적은 상품 특징 메모: "${memo}"\n메모가 사진과 다르면 메모를 우선하고 그 부품의 source를 "user"로 적으세요.`
        : ''
    }

JSON 객체로만 답하세요:
{"category":"상품 종류를 한국어로 짧게","summary":"외형 명세 한국어 글머리표(종류·형태·비율·재질/색·부품 위치, 10줄 이내)","parts":[{"name":"부품 이름(예: 칸막이, 손잡이, 뚜껑, 바퀴)","count":2,"certain":true,"position":"위치 한 줄","source":"photo"}],"absent":["이 상품에 없는 것이 분명한 부품 이름"]}

규칙:
- parts에는 개수가 의미 있는 부품만 넣으세요(칸막이·칸·서랍·손잡이·뚜껑·바퀴·고리·지퍼·주머니·발받침 등). 부품이 하나도 없으면 빈 배열.
- count는 상품 한 대 기준 정수입니다.
- 가려졌거나 일부만 보여서 개수를 확신할 수 없으면 certain을 false로 하고 보이는 만큼만 적으세요. 확실히 센 것만 true.
- 없는 부품을 지어내지 마세요. 없는 것이 분명할 때만 absent에 넣으세요.`;
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${VISION_MODEL}:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(60_000),
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { inlineData: { mimeType: productImage.mimeType, data: productImage.buffer.toString('base64') } },
                { text: prompt },
              ],
            },
          ],
        }),
      }
    );
    const json = await res.json();
    if (!res.ok) return null;
    const text: string = (json.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || '').join('');
    const cleaned = text.replace(/```json\s*|```\s*/g, '').trim();
    const s = cleaned.indexOf('{');
    const e = cleaned.lastIndexOf('}');
    if (s === -1 || e <= s) return null;
    return normalizePartsSpec(JSON.parse(cleaned.slice(s, e + 1)));
  } catch (e) {
    console.error('[imageProcessing] 상품 부품 명세 실패:', e);
    return null;
  }
}

async function generateBackgroundImage(
  keyword: string,
  mood: string,
  productImage: { buffer: Buffer; mimeType: string } | null,
  colorPrompt?: string,
  referenceImages: { buffer: Buffer; mimeType: string }[] = [],
  verify: { productHint?: string | null; fixNote?: string | null } = {}
): Promise<Buffer> {
  const apiKey = requireEnv('GEMINI_API_KEY');
  const appearanceSpec = productImage ? await describeProductAppearance(productImage) : null;

  // 프로젝트에 카테고리를 입력해둔 경우, 쿠팡에서 실제로 잘 팔리는
  // 경쟁 상품 사진을 같이 넣어서 "그 상품을 베끼라"가 아니라 "왜 잘
  // 팔리는지에 기여하는 구도/분위기/연출 스타일만 참고하라"고 못박는다.
  const referenceRule =
    referenceImages.length > 0
      ? `\n\n[참고용 - 이 카테고리에서 실제로 잘 팔리는 경쟁 상품 사진 ${referenceImages.length}장이 먼저 첨부돼 있습니다] 그 사진 속 상품이나 문구를 그대로 베끼면 절대 안 됩니다. 다만 구도·배경 연출·조명 톤·여백 사용처럼 "이 카테고리에서 잘 팔리는 사진이 공통적으로 갖는 스타일 요소"는 참고해서, 아래 상품 사진에 녹여주세요.`
      : '';

  const noTextRule =
    '**가장 중요한 규칙: 결과 이미지 안에는 그 어떤 문자·숫자·기호도 존재하면 안 됩니다.** 한국어든 중국어든 영어든 로고든 워터마크든 예외 없습니다. 이 규칙은 원본 사진에 이미 디자인 요소로 박혀 있는 텍스트(예: 판매용 사진에 얹혀있는 중국어 홍보 문구, 브랜드 로고, 워터마크, 각인, 라벨 글씨)에도 똑같이 적용됩니다 - 그런 텍스트가 보이면 지우거나 그리지 말고, 해당 영역을 자연스러운 배경/재질로 다시 채워서 완전히 안 보이게 만드세요. "글자를 다른 언어로 바꿔서 넣는 것"도 금지입니다 - 번역해서 넣는 게 아니라 아예 아무 글자도 없어야 합니다. 문구는 이후 단계에서 저희가 별도로 정확한 폰트로 합성할 예정이니, 지금 결과물은 순수하게 사진/배경/분위기만 있으면 됩니다.';

  // 기본은 "형태·색상·디자인 유지"지만, 사용자가 색상 변경을 직접
  // 요청했으면 그 지시를 우선한다 - 두 지시가 충돌하면 AI가 색을 안
  // 바꾸는 쪽으로 보수적으로 행동하는 걸 실측으로 확인해서, 색상
  // 유지 문구 자체를 조건부로 바꾼다.
  const colorRule = colorPrompt?.trim()
    ? `상품의 형태·디자인·구도는 그대로 유지하되, 색상은 다음 요청에 맞게 바꿔주세요: "${colorPrompt.trim()}"`
    : '상품의 실제 형태·색상·디자인은 최대한 그대로 유지하면서';

  // 실측: "형태 유지"만 적으면 모델이 상품을 단순화해서 새로 그려버려
  // 발받침대/다리/손잡이/뚜껑 같은 작은 부품이 사라졌다. 판매 상품은
  // 실물과 다르면 안 되므로(허위 표시·반품 사유), 구조 요소를 명시적으로
  // 나열해서 하나도 빼거나 바꾸지 못하게 못박는다.
  const fidelityRule =
    '**상품 외형 보존 규칙(필수):** 첨부된 상품 사진 속 상품은 실제 판매할 실물이므로, 새로 디자인하거나 단순화하지 말고 사진 속 그 물건을 그대로 옮겨오세요. 특히 바닥의 발받침대·고무발·다리·받침, 손잡이, 뚜껑, 주름·골·홈 같은 표면 질감, 모서리 형태, 비율, 개수, 색상은 하나도 빼거나 바꾸거나 추가하지 마세요. 원본에서 작은 부품이 보이면 결과물에서도 반드시 같은 모양·위치로 보여야 하며, 부품이 보이도록 상품을 약간 위에서 내려다보거나 바닥면이 드러나는 각도로 배치해도 좋습니다. 상품이 여러 개 나오는 구도라도 모든 상품이 원본과 동일한 외형이어야 합니다. **원본에 없는 봉제선·솔기·트임(앞 열림)·주머니·지퍼·라벨·무늬를 새로 그려 넣지 마세요.** 특히 속옷·의류에 가운데 세로 봉제선이나 앞 트임, 곡선 솔기를 임의로 그려 넣는 일이 잦은데, 원본의 원단 면이 매끈하면 결과도 똑같이 매끈해야 합니다.';

  const instruction = productImage
    ? `${noTextRule}

${fidelityRule}${
        verify.productHint
          ? `\n\n[상품 종류 고정] ${verify.productHint} 사진 속 상품의 종류와 실루엣(예: 사각 드로즈인지 삼각팬티인지, 상의·하의 길이, 소매 형태)을 그대로 유지하고 비슷한 다른 종류로 바꾸지 마세요.`
          : ''
      }${verify.fixNote ? `\n\n${verify.fixNote}` : ''}${
        appearanceSpec
          ? `\n\n[상품 외형 명세 - 결과물 속 모든 상품이 반드시 이 명세와 일치해야 합니다. 특히 바닥 부품은 상품과 바닥면 사이에 눈에 보이게 그려주세요]\n${appearanceSpec}`
          : ''
      }${referenceRule}

위 규칙을 지키면서, 아래 상품 사진을 그대로 활용해서 쿠팡 상세페이지에 들어갈 마케팅 배경 이미지를 만들어주세요. ${colorRule}, 배경과 분위기만 아래 키워드/분위기에 맞게 합성/편집해주세요. 원본 사진에 있던 문구·워터마크·로고는 이번 결과물에 절대 나오면 안 됩니다.

키워드: ${keyword || '(없음)'}
분위기: ${mood || '(없음)'}`
    : `${noTextRule}${referenceRule}

위 규칙을 지키면서, 아래 키워드/분위기에 맞는 쿠팡 상세페이지용 마케팅 배경 이미지를 새로 만들어주세요. 첨부된 상품 사진이 없으니, 상황에 맞는 이미지를 구성해주세요.

키워드: ${keyword || '(없음)'}
분위기: ${mood || '(없음)'}`;

  // 참고 이미지(있으면) -> 상품 사진 -> 지시문 순서로 둔다 - 이미지
  // 편집 계열 모델은 지시문을 마지막에 둘 때 이미지들을 더 충실히
  // 따르고, 지시문 안에서 "먼저 첨부된 참고 사진들"이라고 명시했으므로
  // 참고 이미지를 상품 사진보다 앞에 둬야 그 설명과 순서가 맞는다.
  const parts: Record<string, unknown>[] = [];
  for (const ref of referenceImages) {
    parts.push({ inlineData: { mimeType: ref.mimeType, data: ref.buffer.toString('base64') } });
  }
  if (productImage) {
    parts.push({ inlineData: { mimeType: productImage.mimeType, data: productImage.buffer.toString('base64') } });
  }
  parts.push({ text: instruction });

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${IMAGE_GEN_MODEL}:generateContent?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
      }),
    }
  );
  const json = await res.json();
  if (!res.ok) {
    throw new Error(geminiErrorMessage(json?.error?.message, res.status, `Gemini 이미지 생성 오류 (HTTP ${res.status})`));
  }

  const imagePart = (json.candidates?.[0]?.content?.parts || []).find((p: any) => p.inlineData?.data);
  if (!imagePart) {
    throw new Error('이미지 생성 결과를 받지 못했어요. 키워드/분위기를 조금 더 구체적으로 적어서 다시 시도해주세요.');
  }
  return Buffer.from(imagePart.inlineData.data, 'base64');
}

// 섹션 이미지는 "AI가 만든 배경 사진"과 "서버에서 합성하는 문구" 두 단계다.
// 생성된 섹션을 나중에 수정할 때 문구/디자인만 바꾸는 경우엔 배경 사진을
// 다시 만들 필요가 없으므로(비용 + 사진이 바뀌는 문제), 두 단계를 따로
// 쓸 수 있게 분리해둔다. 배경은 항상 JPEG로 정규화해서 보관/재사용한다.
export async function generateDetailBackground(
  input: DetailSectionInput,
  productImage: { buffer: Buffer; mimeType: string } | null,
  referenceImages: { buffer: Buffer; mimeType: string }[] = [],
  verify: { productHint?: string | null; fixNote?: string | null } = {}
): Promise<Buffer> {
  const raw = await generateBackgroundImage(input.keyword, input.mood, productImage, input.colorPrompt, referenceImages, verify);
  return sharp(raw).jpeg({ quality: 92 }).toBuffer();
}

// background는 typography(사진 없는 레이아웃)에선 쓰지 않으므로 null이어도 된다.
export async function composeDetailSectionImage(
  input: DetailSectionInput,
  background: Buffer | null
): Promise<Buffer> {
  const style = input.layoutStyle || 'white';

  if (style === 'typography') {
    return composeTypographySection(input);
  }
  if (!background) {
    throw new Error('배경 이미지가 없어서 합성할 수 없어요.');
  }
  if (style === 'overlay') {
    return composeOverlaySection(background, input);
  }
  return composeDetailSection(background, input);
}

export async function generateDetailSectionImage(
  input: DetailSectionInput,
  productImage: { buffer: Buffer; mimeType: string } | null
): Promise<Buffer> {
  const background =
    (input.layoutStyle || 'white') === 'typography' ? null : await generateDetailBackground(input, productImage);
  return composeDetailSectionImage(input, background);
}

// 쿠팡 상세페이지 이미지 규격(가로 860px)에 맞춘다 - AI 업스케일이
// 아니라 단순 리사이즈라 외부 API 없이 sharp로 로컬 처리한다. 원본이
// 860px보다 작아도 규격을 맞추기 위해 확대까지 허용한다(화질 손실은
// 감수 - 애초에 원본이 작으면 어쩔 수 없음).
export const COUPANG_DETAIL_WIDTH = DETAIL_IMAGE_WIDTH;

export async function resizeForCoupang(imageBuffer: Buffer): Promise<Buffer> {
  return sharp(imageBuffer).resize({ width: COUPANG_DETAIL_WIDTH }).jpeg({ quality: 90 }).toBuffer();
}

// "썸네일 제작" - 쿠팡 메인/서브 썸네일 규격(1000x1000, 흰 배경)에
// 맞춰 상품 컷아웃을 배치한다. remove.bg로 딴 누끼(투명 배경)를
// 트리밍해서 실제 상품 영역만 남긴 뒤, 원하는 위치에 배치하고 나머지는
// 순백색으로 채운다 - AI가 아니라 sharp로 결정적으로 처리해서
// "배경이 흰색이어야 한다"는 요구사항이 항상 정확하게 지켜진다.
export type ThumbnailPosition = 'center' | 'top' | 'bottom' | 'left' | 'right';
export const THUMBNAIL_SIZE = THUMBNAIL_IMAGE_SIZE;

// 썸네일은 항상 정확히 1000x1000이어야 한다. 대부분은 이미 맞지만, AI 편집 결과처럼 크기가 달라질 수 있는
// 경로가 있어서 저장 직전에 한 번 더 확인하고, 다르면 꽉 채워 맞춘다 (같으면 그대로 - 재인코딩 없음).
export async function enforceThumbnailSize(buffer: Buffer): Promise<Buffer> {
  const meta = await sharp(buffer).metadata();
  if (meta.width === THUMBNAIL_SIZE && meta.height === THUMBNAIL_SIZE && meta.format === 'jpeg') return buffer;
  return sharp(buffer)
    .resize({ width: THUMBNAIL_SIZE, height: THUMBNAIL_SIZE, fit: 'cover' })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 92 })
    .toBuffer();
}

// ---------------------------------------------------------------------------
// 쿠팡 "대표 이미지" 규정 맞춤 (메인 전용)
// ---------------------------------------------------------------------------
// 규정: 순백 배경(RGB 255) / 상품이 가로 또는 세로 기준 95% 이상 / 상품이 프레임 중앙(상하좌우 여백
// 균형) / 잘리거나 모서리에 닿으면 안 됨. 템플릿·배치 위치·효과 결과가 어떻든 마지막에 한 번 코드로
// 같은 기준에 맞춘다(AI가 아니라 상품 픽셀을 그대로 자르고 키우기만 함).
export const MAIN_FILL_RATIO = 0.96; // 목표 - 규정 최소(95%)보다 살짝 여유
const MAIN_MIN_FILL = 0.95;
const NONWHITE_BELOW = 244; // 채널 최솟값이 이보다 작으면 "상품(또는 그림자)"으로 본다

export interface MainImageReport {
  whiteBackground: boolean; // 가장자리가 순백인가 (아니면 배경이 바뀐 이미지)
  fillRatio: number; // 상품이 가로/세로 중 더 크게 차지하는 비율 (0~1)
  centered: boolean;
  adjusted: boolean; // 규정에 맞추려고 자르고 키웠는가
}

// 배경에 남은 "흐릿한 흰 얼룩"(AI가 글자를 지우다 남긴 옅은 회색 번짐, 순백이 아닌 232~254 값)을 순백으로 만든다.
// 가장자리에서 이어진 거의 흰 영역만 칠하므로(상품 안쪽은 건드리지 않음) 흰 상품의 음영은 유지된다.
// 쿠팡 광고 이미지 가이드: 오버레이·흐린 윤곽 금지. 이 얼룩이 상품 영역으로 잡혀 상품이 작아지는 문제도 같이 막는다.
const HAZE_FROM = 232;
export function whitenBackgroundHaze(data: Uint8Array, S: number): number {
  const near = (p: number) => Math.min(data[p * 3], data[p * 3 + 1], data[p * 3 + 2]) >= HAZE_FROM;
  const seen = new Uint8Array(S * S);
  const stack: number[] = [];
  const push = (p: number) => {
    if (!seen[p] && near(p)) {
      seen[p] = 1;
      stack.push(p);
    }
  };
  for (let i = 0; i < S; i++) {
    push(i);
    push((S - 1) * S + i);
    push(i * S);
    push(i * S + S - 1);
  }
  let changed = 0;
  while (stack.length) {
    const p = stack.pop() as number;
    const o = p * 3;
    if (data[o] !== 255 || data[o + 1] !== 255 || data[o + 2] !== 255) {
      data[o] = data[o + 1] = data[o + 2] = 255;
      changed++;
    }
    const x = p % S;
    if (x > 0) push(p - 1);
    if (x < S - 1) push(p + 1);
    if (p >= S) push(p - S);
    if (p < S * (S - 1)) push(p + S);
  }
  return changed;
}

export async function conformMainImage(buffer: Buffer): Promise<{ buffer: Buffer; report: MainImageReport }> {
  const S = THUMBNAIL_SIZE;
  const { data } = await sharp(buffer)
    .flatten({ background: '#ffffff' })
    .resize({ width: S, height: S, fit: 'contain', background: '#ffffff' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  // 배경이 흰색일 때만(테두리가 대부분 흰색) 얼룩을 지운다. 회색·색 배경 이미지는 건드리지 않는다.
  let ringWhite = 0;
  for (let i = 0; i < S; i++) {
    for (const p of [i, (S - 1) * S + i, i * S, i * S + S - 1]) {
      if (Math.min(data[p * 3], data[p * 3 + 1], data[p * 3 + 2]) >= HAZE_FROM) ringWhite++;
    }
  }
  const hazeCleaned = ringWhite / (S * 4) >= 0.95 ? whitenBackgroundHaze(data, S) > 0 : false;
  const reencode = () => sharp(data, { raw: { width: S, height: S, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();

  let minX = S, minY = S, maxX = -1, maxY = -1;
  let ringTotal = 0;
  let ringNonWhite = 0;
  for (let y = 0; y < S; y++) {
    const row = y * S;
    for (let x = 0; x < S; x++) {
      const i = (row + x) * 3;
      const nonWhite = Math.min(data[i], data[i + 1], data[i + 2]) < NONWHITE_BELOW;
      const onRing = x === 0 || y === 0 || x === S - 1 || y === S - 1;
      if (onRing) {
        ringTotal++;
        if (nonWhite) ringNonWhite++;
      }
      if (nonWhite) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const whiteBackground = ringTotal > 0 && ringNonWhite / ringTotal < 0.05;
  if (maxX < 0 || !whiteBackground) {
    // 상품을 못 찾았거나 배경이 흰색이 아니면 자르지 않고 그대로 두고 상태만 알려준다
    return { buffer: hazeCleaned ? await reencode() : buffer, report: { whiteBackground, fillRatio: 0, centered: false, adjusted: false } };
  }

  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  const fillRatio = Math.max(bw / S, bh / S);
  const offX = Math.abs((minX + maxX + 1) / 2 - S / 2) / S;
  const offY = Math.abs((minY + maxY + 1) / 2 - S / 2) / S;
  const centered = offX < 0.01 && offY < 0.01;
  if (fillRatio >= MAIN_MIN_FILL && fillRatio < 0.995 && centered) {
    return { buffer: hazeCleaned ? await reencode() : buffer, report: { whiteBackground, fillRatio, centered, adjusted: false } };
  }

  const crop = await sharp(data, { raw: { width: S, height: S, channels: 3 } })
    .extract({ left: minX, top: minY, width: bw, height: bh })
    .resize({ width: Math.round(S * MAIN_FILL_RATIO), height: Math.round(S * MAIN_FILL_RATIO), fit: 'inside', kernel: 'lanczos3' })
    .png()
    .toBuffer();
  const cm = await sharp(crop).metadata();
  const cw = cm.width || 1;
  const ch = cm.height || 1;
  const out = await sharp({ create: { width: S, height: S, channels: 3, background: '#ffffff' } })
    .composite([{ input: crop, left: Math.round((S - cw) / 2), top: Math.round((S - ch) / 2) }])
    .jpeg({ quality: 92 })
    .toBuffer();
  return {
    buffer: out,
    report: { whiteBackground, fillRatio: Math.max(cw / S, ch / S), centered: true, adjusted: true },
  };
}

export async function composeThumbnailImage(
  cutoutBuffer: Buffer,
  position: ThumbnailPosition = 'center'
): Promise<Buffer> {
  const SIZE = THUMBNAIL_SIZE;
  const marginRatio = 0.86; // 상품이 캔버스의 86%를 넘지 않게(여백 확보)
  const maxDim = Math.round(SIZE * marginRatio);
  const pad = Math.round((SIZE - maxDim) / 2);

  const trimmed = await sharp(cutoutBuffer).trim().toBuffer();
  const resized = await sharp(trimmed)
    .resize({ width: maxDim, height: maxDim, fit: 'inside' })
    .toBuffer();
  const meta = await sharp(resized).metadata();
  const w = meta.width || maxDim;
  const h = meta.height || maxDim;

  let left: number;
  let top: number;
  switch (position) {
    case 'top':
      left = Math.round((SIZE - w) / 2);
      top = pad;
      break;
    case 'bottom':
      left = Math.round((SIZE - w) / 2);
      top = SIZE - h - pad;
      break;
    case 'left':
      left = pad;
      top = Math.round((SIZE - h) / 2);
      break;
    case 'right':
      left = SIZE - w - pad;
      top = Math.round((SIZE - h) / 2);
      break;
    case 'center':
    default:
      left = Math.round((SIZE - w) / 2);
      top = Math.round((SIZE - h) / 2);
  }

  return sharp({
    create: { width: SIZE, height: SIZE, channels: 3, background: '#ffffff' },
  })
    .composite([{ input: resized, left, top }])
    .jpeg({ quality: 92 })
    .toBuffer();
}

// 완성된 1000x1000 흰 배경 썸네일에 사용자가 요청한 효과(그림자,
// 조명, 계절 소품 등)를 AI로 추가하는 선택 단계 - 기본 흰 배경
// 컷아웃(composeThumbnailImage)은 항상 결정적으로 먼저 만들고, 이
// 함수는 그 결과물 위에 추가 편집을 요청할 때만 호출한다. 결과 크기가
// 정확히 1000x1000이 아닐 수 있어서 마지막에 다시 규격에 맞춘다.
export async function applyThumbnailEffect(
  imageBuffer: Buffer,
  effectPrompt: string,
  referenceImages: { buffer: Buffer; mimeType: string }[] = [],
  opts: { preserveText?: boolean; productPhoto?: { buffer: Buffer; mimeType: string } | null; insist?: boolean } = {}
): Promise<Buffer> {
  const apiKey = requireEnv('GEMINI_API_KEY');

  const referenceRule =
    referenceImages.length > 0
      ? `\n\n[참고용 - 이 카테고리에서 실제로 잘 팔리는 경쟁 상품 썸네일 ${referenceImages.length}장이 먼저 첨부돼 있습니다] 그 사진 속 상품이나 문구를 베끼지 말고, 효과/연출/소품 배치처럼 "잘 팔리는 썸네일이 공통적으로 갖는 스타일 요소"만 참고해서 아래 요청에 반영해주세요.`
      : '';

  const textRule = opts.preserveText
    ? '이미지에 이미 들어 있는 한국어 문구(글자 내용·위치·글꼴·색)는 한 글자도 바꾸지 말고 그대로 두세요. 새로운 문자는 추가하지 마세요.'
    : '**절대 이미지 안에 어떤 문자·숫자·기호도 넣지 마세요.**';
  const photoRule = opts.productPhoto
    ? '\n\n[실제 판매 상품 사진이 마지막에 추가로 첨부돼 있습니다] 요청 사항에서 상품의 길이·모양·색 같은 외형을 말하면, 이 실제 상품 사진 속 모습과 똑같이 맞춰서 수정하세요.'
    : '';
  const insistRule = opts.insist
    ? '\n\n이전 시도에서 눈에 띄는 변화가 없었습니다. 이번에는 요청한 부분이 한눈에 확실히 달라지도록 분명하게 수정하세요.'
    : '';
  const instruction = `${textRule} 아래 상품 썸네일 사진을 아래 "요청 사항"에 맞게 수정해주세요. 요청 사항은 상품 개수를 늘리거나 배치를 바꾸는 것처럼 상품 자체에 관한 내용이어도 반드시 반영하세요. 요청 사항에서 따로 언급하지 않은 부분(상품의 색상·재질·전체적인 디자인 등)만 원본 그대로 유지하면 됩니다. 쿠팡 상품 썸네일이라는 걸 감안해서 상품이 가려지거나 알아보기 어려워지면 안 됩니다.${referenceRule}

요청 사항: ${effectPrompt}${photoRule}${insistRule}`;

  const parts: Record<string, unknown>[] = [{ text: instruction }];
  for (const ref of referenceImages) {
    parts.push({ inlineData: { mimeType: ref.mimeType, data: ref.buffer.toString('base64') } });
  }
  parts.push({ inlineData: { mimeType: 'image/jpeg', data: imageBuffer.toString('base64') } });
  if (opts.productPhoto) {
    parts.push({ inlineData: { mimeType: opts.productPhoto.mimeType, data: opts.productPhoto.buffer.toString('base64') } });
  }

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${IMAGE_GEN_MODEL}:generateContent?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
      }),
    }
  );
  const json = await res.json();
  if (!res.ok) {
    throw new Error(geminiErrorMessage(json?.error?.message, res.status, `Gemini 이미지 생성 오류 (HTTP ${res.status})`));
  }

  const imagePart = (json.candidates?.[0]?.content?.parts || []).find((p: any) => p.inlineData?.data);
  if (!imagePart) {
    // AI가 이미지를 안 돌려준 이유(안전 필터/거절 문구)를 같이 알려줘야 원인을 알 수 있다
    const block = json?.promptFeedback?.blockReason;
    const finish = json?.candidates?.[0]?.finishReason;
    const said = String((json.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || '').join(' ')).trim().slice(0, 160);
    const why = [block && `차단: ${block}`, finish && finish !== 'STOP' && `종료: ${finish}`, said && `AI 답변: ${said}`].filter(Boolean).join(' / ');
    throw new Error(`NOIMG:${why || '이유 없음'}`);
  }
  const edited = Buffer.from(imagePart.inlineData.data, 'base64');
  return sharp(edited)
    .resize({ width: THUMBNAIL_SIZE, height: THUMBNAIL_SIZE, fit: 'cover' })
    .jpeg({ quality: 92 })
    .toBuffer();
}

// AI한테 "상품을 하나 더 그려 넣어줘" 같은 요청을 맡기면 반복되는
// 패턴(예: 겹쳐 쌓인 다회 세트 상품의 띠)을 정확히 재현하지 못하고
// 번번이 무시하는 경우가 많다 - 반면 이미 있는 영역을 그대로
// 복사해서 다른 위치에 붙여넣는 건 AI 없이도 완벽하게 할 수 있는
// 작업이라 별도 결정적 함수로 분리한다. 퍼센트(0~100) 좌표를 쓰는
// 이유는 호출하는 쪽(UI)이 실제 픽셀 크기를 몰라도 되게 하기 위해서.
export async function duplicateImageStrip(
  imageBuffer: Buffer,
  params: { sourceTopPct: number; sourceBottomPct: number; destTopPct: number }
): Promise<Buffer> {
  const meta = await sharp(imageBuffer).metadata();
  const width = meta.width || THUMBNAIL_SIZE;
  const height = meta.height || THUMBNAIL_SIZE;

  const srcTop = Math.max(0, Math.min(height - 1, Math.round((height * params.sourceTopPct) / 100)));
  const srcBottom = Math.max(srcTop + 1, Math.min(height, Math.round((height * params.sourceBottomPct) / 100)));
  const stripHeight = srcBottom - srcTop;

  const strip = await sharp(imageBuffer).extract({ left: 0, top: srcTop, width, height: stripHeight }).toBuffer();

  const destTop = Math.max(0, Math.min(height - stripHeight, Math.round((height * params.destTopPct) / 100)));

  return sharp(imageBuffer)
    .composite([{ input: strip, left: 0, top: destTop }])
    .jpeg({ quality: 92 })
    .toBuffer();
}

// Gemini가 "success"로 응답해도 실제로는 요청을 무시하고 원본과
// 거의 동일한 이미지를 그대로 돌려줄 때가 있다 (특히 상품 개수를
// 늘리는 것처럼 구조적인 수정 요청일 때). 이런 경우를 조용히
// "성공"으로 처리하면 사용자가 왜 안 바뀌었는지 알 수 없으니,
// 16x16 흑백 다운샘플 평균 밝기 차이로 "거의 그대로"인지 감지해서
// 호출하는 쪽에서 명확한 에러로 보여줄 수 있게 한다.
export async function isImageVisuallyUnchanged(before: Buffer, after: Buffer): Promise<boolean> {
  const SIZE = 16;
  const [a, b] = await Promise.all([
    sharp(before).resize(SIZE, SIZE, { fit: 'fill' }).greyscale().raw().toBuffer(),
    sharp(after).resize(SIZE, SIZE, { fit: 'fill' }).greyscale().raw().toBuffer(),
  ]);
  let diffSum = 0;
  for (let i = 0; i < a.length; i++) diffSum += Math.abs(a[i] - b[i]);
  const meanDiff = diffSum / a.length;
  return meanDiff < 1.5;
}

// 실측 결과 "이미지 생성 모델에게 상품만 남기고 다시 그려달라"는
// 방식은 같은 사진을 두 번 넣어도 결과가 들쭉날쭉했다(한 번은 소품이
// 남고, 한 번은 깔끔하게 나옴) - 이미지 생성 자체가 확률적이라
// 일관성을 보장 못 한다. 반면 "이 상품의 위치가 어디냐"를 좌표로
// 답하는 건 훨씬 일관적이고 안정적이다(텍스트 출력이라 흔들림이
// 적음). 그래서 이미지를 다시 그리게 하는 대신, 먼저 상품의 위치만
// 정확히 찾아서 그 영역만 크롭한다 - 옆에 있던 소품(책상 등)은
// 크롭 단계에서 물리적으로 아예 잘려나가므로 이후 단계에서 다시
// 나타날 수가 없다.
// colorHint: 사진 한 장에 같은 상품의 여러 색상이 같이 찍혀 있을 때(예: 양말 5색), 그중 이 색상(옵션) 1개만 찾게 한다.
function colorHintLine(colorHint?: string): string {
  const c = (colorHint || '').trim();
  if (!c) return '';
  return `\n\n[색상 지정] 이 사진에는 같은 상품의 여러 색상(옵션)이 함께 있을 수 있습니다. 판매 옵션 이름은 "${c}"입니다. 사진에 이 색상의 상품이 있으면 **그 색상 상품 딱 1개**만 선택하세요 (다른 색상은 제외, 같은 색이 여러 개여도 1개). 옵션 이름이 색상이 아니거나 어느 것인지 알 수 없으면 가장 대표적인 상품 1개를 고르세요.`;
}

async function detectProductBoundingBox(
  imageBuffer: Buffer,
  mimeType: string,
  colorHint?: string
): Promise<{ xMin: number; yMin: number; xMax: number; yMax: number } | null> {
  const apiKey = requireEnv('GEMINI_API_KEY');
  const prompt = `이 사진은 이커머스 상품 사진입니다. 사진 속에 여러 물건이 함께 있더라도, **실제로 판매하는 메인 상품 하나**의 위치를 찾아주세요 (옆에 같이 연출된 다른 가구·소품은 제외).${colorHintLine(colorHint)}

반드시 아래 JSON 객체 형식으로만 응답하세요:
{
  "xMin": 0.0~1.0 사이 (이미지 왼쪽 기준 상품 영역 시작 비율),
  "yMin": 0.0~1.0 사이 (이미지 위쪽 기준 상품 영역 시작 비율),
  "xMax": 0.0~1.0 사이 (상품 영역 끝 비율),
  "yMax": 0.0~1.0 사이 (상품 영역 끝 비율)
}`;

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${VISION_MODEL}:generateContent?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }, { inlineData: { mimeType, data: imageBuffer.toString('base64') } }] }],
        generationConfig: { temperature: 0 },
      }),
    }
  );
  const json = await res.json();
  if (!res.ok) return null;

  const text: string = (json.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || '').join('');
  const cleaned = text.replace(/```json\s*|```\s*/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;

  try {
    const box = JSON.parse(cleaned.slice(start, end + 1));
    if (
      typeof box.xMin === 'number' &&
      typeof box.yMin === 'number' &&
      typeof box.xMax === 'number' &&
      typeof box.yMax === 'number' &&
      box.xMax > box.xMin &&
      box.yMax > box.yMin
    ) {
      return box;
    }
    return null;
  } catch {
    return null;
  }
}

// 찾은 상품 영역만 여유(10%)를 두고 크롭한다 - 이후 remove.bg가 볼
// 이미지에는 옆 소품이 아예 존재하지 않게 된다. 좌표 인식이 실패하면
// (드묾) 원본 그대로 다음 단계로 넘긴다 - 크롭을 안 해도 파이프라인은
// 계속 동작한다.
async function cropToProduct(imageBuffer: Buffer, mimeType: string): Promise<Buffer> {
  const box = await detectProductBoundingBox(imageBuffer, mimeType);
  return cropByBox(imageBuffer, box, 0.1);
}

type ProductBox = { xMin: number; yMin: number; xMax: number; yMax: number };

async function cropByBox(imageBuffer: Buffer, box: ProductBox | null, padRatio: number): Promise<Buffer> {
  if (!box) return imageBuffer;

  const meta = await sharp(imageBuffer).metadata();
  const width = meta.width || 0;
  const height = meta.height || 0;
  if (!width || !height) return imageBuffer;

  const boxW = box.xMax - box.xMin;
  const boxH = box.yMax - box.yMin;
  const padX = boxW * padRatio;
  const padY = boxH * padRatio;

  const xMin = Math.max(0, box.xMin - padX);
  const yMin = Math.max(0, box.yMin - padY);
  const xMax = Math.min(1, box.xMax + padX);
  const yMax = Math.min(1, box.yMax + padY);

  const left = Math.round(xMin * width);
  const top = Math.round(yMin * height);
  const cropWidth = Math.round((xMax - xMin) * width);
  const cropHeight = Math.round((yMax - yMin) * height);
  if (cropWidth < 10 || cropHeight < 10) return imageBuffer;

  return sharp(imageBuffer).extract({ left, top, width: cropWidth, height: cropHeight }).toBuffer();
}

// 1688 원본 사진은 보통 (1) 중국어 홍보 문구/워터마크가 얹혀있고,
// (2) 실제 판매 상품 옆에 다른 가구/소품이 같이 스타일링된 "연출컷"인
// 경우가 많다. remove.bg는 단순히 "전경 vs 배경"만 구분하는 매팅
// 도구라 이 두 문제를 둘 다 처리하지 못한다 - 실측해보니 (1) 문구가
// 크면 전경 판단 자체가 흐트러져 누끼가 아예 안 따지고, (2) 상품과
// 소품(예: 신발장 옆 책상)이 서로 맞닿아 있으면 소품까지 통째로
// "전경"으로 인식해서 같이 남겨버린다. remove.bg가 애초에 모르는
// "이 사진에서 실제로 파는 상품이 뭔지"는 Gemini가 훨씬 잘 판단하므로,
// remove.bg를 부르기 전에 Gemini에게 "판매 상품만 남기고 나머지는
// 전부 지워서 흰 배경으로" 정리를 맡긴다 - 그 결과물(이미 거의
// 흰 배경)을 remove.bg에 넘기면 매팅이 훨씬 쉬워지고 정확해진다.
async function cleanProductPhotoForCutout(
  imageBuffer: Buffer,
  mimeType: string,
  colorHint?: string
): Promise<{ buffer: Buffer; mimeType: string }> {
  const apiKey = requireEnv('GEMINI_API_KEY');
  const colorNote = colorHint?.trim()
    ? `\n\n(참고: 판매 옵션 이름은 "${colorHint.trim()}"입니다. 사진에 다른 색상 상품이 조금이라도 걸쳐 보이면 그것은 지우고, 이 색상 상품 1개만 남겨주세요. 상품의 색을 바꾸거나 다른 색 상품을 그려 넣지 마세요.)`
    : '';
  const instruction =
    '이 사진은 이커머스에서 실제로 판매하는 상품 하나를 촬영한 사진입니다. 아래 작업을 해주세요:\n\n1. 사진에서 **실제로 판매하는 메인 상품 하나만** 남기고, 함께 연출된 다른 가구·소품·장식(예: 상품 옆에 놓인 책상/테이블/화분 등)은 전부 지워주세요.\n2. 지운 자리와 나머지 배경은 전부 **순백색(#FFFFFF)**으로 채워주세요.\n3. **어떤 문자·숫자·기호도 남기지 마세요** - 한국어든 중국어든 영어든 로고든 워터마크든 전부 지워주세요.\n4. 남기는 상품 자체의 실제 형태·색상·디자인·비율은 절대 바꾸지 마세요.\n\n결과물은 "상품 하나 + 순백색 배경"이어야 합니다.' + colorNote;

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${IMAGE_GEN_MODEL}:generateContent?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            parts: [{ text: instruction }, { inlineData: { mimeType, data: imageBuffer.toString('base64') } }],
          },
        ],
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'], temperature: 0 },
      }),
    }
  );
  const json = await res.json();
  if (!res.ok) {
    throw new Error(geminiErrorMessage(json?.error?.message, res.status, `Gemini 이미지 생성 오류 (HTTP ${res.status})`));
  }
  const imagePart = (json.candidates?.[0]?.content?.parts || []).find((p: any) => p.inlineData?.data);
  if (!imagePart) {
    // 정리 단계는 실패해도 원본으로 계속 진행할 수 있게 폴백한다 -
    // 누끼 자체가 아예 안 되는 것보다는 문구가 남더라도 진행하는 게 낫다.
    return { buffer: imageBuffer, mimeType };
  }
  return {
    buffer: Buffer.from(imagePart.inlineData.data, 'base64'),
    mimeType: imagePart.inlineData.mimeType || 'image/png',
  };
}

// ---------------------------------------------------------------------------
// 상품 누끼 만들기 + 잘림/저화질 감지 (메인·패키지 공용)
// ---------------------------------------------------------------------------
// 쿠팡 대표 이미지 규정은 "상품 전체가 선명하게 보일 것"을 전제로 한다. 그런데 누끼를 따는 과정에서
// (1) AI가 찾은 상품 위치 좌표가 좁아 상품 끝이 잘리거나 (2) 원본 사진에서 이미 상품이 잘려 있을 수 있다.
// 누끼의 가장자리에 상품이 닿아 있으면 잘린 것이므로, 좌표 여유를 더 넓게(30%) 잡아 한 번 더 시도하고,
// 그래도 닿아 있으면(= 원본 사진이 잘림) 결과와 함께 알려준다.
export type CutSide = 'top' | 'bottom' | 'left' | 'right';
const SIDE_KO: Record<CutSide, string> = { top: '위', bottom: '아래', left: '왼쪽', right: '오른쪽' };

export async function touchedSides(cutoutPng: Buffer): Promise<CutSide[]> {
  const { data, info } = await sharp(cutoutPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: W, height: H, channels } = info;
  const opaque = (x: number, y: number) => data[(y * W + x) * channels + 3] > 128;
  const band = 2;
  const THRESH = 0.01; // 가장자리 줄의 1% 이상이 상품이면 닿은 것
  const sides: CutSide[] = [];
  let top = 0, bottom = 0, left = 0, right = 0;
  for (let b = 0; b < band; b++) {
    for (let x = 0; x < W; x++) {
      if (opaque(x, b)) top++;
      if (opaque(x, H - 1 - b)) bottom++;
    }
    for (let y = 0; y < H; y++) {
      if (opaque(b, y)) left++;
      if (opaque(W - 1 - b, y)) right++;
    }
  }
  if (top / (W * band) >= THRESH) sides.push('top');
  if (bottom / (W * band) >= THRESH) sides.push('bottom');
  if (left / (H * band) >= THRESH) sides.push('left');
  if (right / (H * band) >= THRESH) sides.push('right');
  return sides;
}

export interface ProductCutoutResult {
  cutout: Buffer;
  clipped: CutSide[]; // 상품이 잘려 보이는 쪽 (재시도 후에도 남은 것)
  lowRes: boolean; // 원본 해상도가 낮아 확대하면 흐려질 수 있음
  colorWarning?: string; // 지정한 색상과 결과 상품의 색이 달라 보일 때의 안내
}

export function describeCutProblems(r: { clipped: CutSide[]; lowRes: boolean }, label = '사진'): string[] {
  const out: string[] = [];
  if (r.clipped.length > 0) {
    out.push(
      `${label}: 상품의 ${r.clipped.map((s) => SIDE_KO[s]).join('·')} 쪽이 잘려 보여요. 원본 사진에서 이미 잘려 있다면 상품 전체가 나온 사진으로 바꿔서 다시 만들어주세요.`
    );
  }
  if (r.lowRes) {
    out.push(`${label}: 원본 사진 해상도가 낮아서(상품 긴 쪽 600px 미만) 쿠팡 규정(선명해야 함)에 못 미칠 수 있어요. 더 큰 사진을 써주세요.`);
  }
  return out;
}

// 흰 배경 위에 올릴 누끼(대표 누끼·패키지 합성). 예전 removeWhiteBackground는 흰색에 가까운 픽셀을 전부 지워서
// 흰 상품(흰 수납함 등)의 몸통·음영이 사라지고 베이지색 부품 몇 개만 남았다. 지금은
// ① 사진 가장자리와 이어진 순백만 배경으로 지우고(상품 안쪽 흰색은 유지) ② 윤곽이 끊겨 속이 빈 곳을 채우고
// ③ 그래도 속이 비었으면(상품 껍질 면적의 절반 미만) 껍질 전체를 불투명하게 둔다. 결과는 흰 배경에 놓이므로 ③의 흰 빈 곳은 티가 나지 않는다.
async function cutoutForWhiteCanvas(img: Buffer): Promise<Buffer> {
  const opaqueFraction = async (png: Buffer) => {
    // 알파는 마지막 채널 (RGBA면 4번째)
    const st = await sharp(png).ensureAlpha().stats();
    return st.channels[st.channels.length - 1].mean / 255;
  };
  let cut = await removeWhiteBackgroundEdge(img, true);
  // 배경이 순백이 아니라서(회색기) 거의 안 지워졌으면 판정을 넓혀 다시 지운다
  if ((await opaqueFraction(cut)) > 0.92) cut = await removeWhiteBackgroundEdge(img, false);
  cut = await fillHollowCutout(cut);
  try {
    const g = await guardWhiteCanvasCutout(img, cut);
    if (g.report.applied) console.warn(`[cutout] 흰 상품 누끼가 속이 비어 껍질로 채웠어요 (남은 비율 ${g.report.ratio.toFixed(2)})`);
    return g.buffer;
  } catch (e: any) {
    console.warn('[cutout] 흰 캔버스 보정 실패, 그대로 사용:', e?.message || e);
    return cut;
  }
}

async function buildProductCutout(
  productImage: { buffer: Buffer; mimeType: string },
  colorHint?: string
): Promise<ProductCutoutResult> {
  const hint = colorHint?.trim() || undefined;
  const box = await detectProductBoundingBox(productImage.buffer, productImage.mimeType, hint);
  const make = async (pad: number) => {
    const cropped = await cropByBox(productImage.buffer, box, pad);
    const cleaned = await cleanProductPhotoForCutout(cropped, productImage.mimeType, hint);
    let cutout = await cutoutForWhiteCanvas(cleaned.buffer);
    // 색상을 지정한 경우(한 사진에 여러 색상이 같이 있을 수 있음): 옆 상품이 크롭에 걸쳐 남은 조각·얼룩은 지운다
    if (hint) cutout = await keepMainComponents(cutout);
    return { cutout, sides: await touchedSides(cutout) };
  };
  // 색상 지정 시에는 옆 색상이 크롭에 안 들어오도록 여유를 좁게 잡는다
  let best = await make(hint ? 0.04 : 0.1);
  if (best.sides.length > 0 && box) {
    try {
      const wider = await make(hint ? 0.12 : 0.3);
      if (wider.sides.length < best.sides.length) best = wider;
    } catch {
      // 두 번째 시도가 실패하면 첫 결과를 그대로 쓴다
    }
  }
  let lowRes = false;
  try {
    const m = await sharp(await sharp(best.cutout).trim().toBuffer()).metadata();
    lowRes = Math.max(m.width || 0, m.height || 0) < 600;
  } catch {
    lowRes = false;
  }
  // AI가 고른 상품이 지정한 색상과 다르면(다른 색을 골랐거나 색이 바뀜) 알린다
  let colorWarning: string | undefined;
  if (hint) {
    try {
      colorWarning = (await colorMismatchNote(hint, best.cutout)) || undefined;
    } catch {
      colorWarning = undefined;
    }
  }
  return { cutout: best.cutout, clipped: best.sides, lowRes, colorWarning };
}

export interface GenerateThumbnailInput {
  productImage: { buffer: Buffer; mimeType: string };
  position: ThumbnailPosition;
  effectPrompt?: string;
  referenceImages?: { buffer: Buffer; mimeType: string }[];
  // 메인(대표) 이미지면 쿠팡 대표 이미지 규정(순백 배경·상품 95% 이상·중앙)에 맞춰 마무리한다
  main?: boolean;
}

// 상품 위치 크롭(소품 물리적으로 제거) -> 문구/워터마크 정리 -> 누끼
// -> 흰 배경 1000x1000 배치 -> (선택) 효과 추가, 순서로 처리한다.
// warning: 메인에서 요청한 효과가 규정(순백 배경)에 어긋나 반영하지 못했을 때의 안내
export async function generateThumbnailImageDetailed(
  input: GenerateThumbnailInput
): Promise<{ buffer: Buffer; warning?: string }> {
  const built = await buildProductCutout(input.productImage);
  const cutProblems = input.main ? describeCutProblems(built, '메인 사진').join(' ') : '';
  // 메인은 위치 옵션과 상관없이 항상 중앙에 크게 둔다(규정)
  const base = await composeThumbnailImage(built.cutout, input.main ? 'center' : input.position);
  const baseFinal = input.main ? (await conformMainImage(base)).buffer : base;
  if (input.effectPrompt?.trim()) {
    let effected: Buffer;
    try {
      effected = await applyThumbnailEffect(baseFinal, input.effectPrompt.trim(), input.referenceImages || []);
    } catch (e: any) {
      const m = String(e?.message || '');
      if (m.startsWith('NOIMG:')) throw new Error(`효과 적용 결과를 받지 못했어요 (${m.slice(6)}). 프롬프트를 조금 더 구체적으로 적어서 다시 시도해주세요.`);
      throw e;
    }
    if (!input.main) return { buffer: effected };
    const conformed = await conformMainImage(effected);
    if (!conformed.report.whiteBackground) {
      return {
        buffer: baseFinal,
        warning: [
          '쿠팡 대표 이미지는 배경이 순백색이어야 해서, 배경을 바꾸는 요청은 반영하지 않고 흰 배경 메인으로 만들었어요. 연출 컷은 추가 이미지에서 만들어주세요.',
          cutProblems,
        ]
          .filter(Boolean)
          .join(' '),
      };
    }
    return { buffer: conformed.buffer, warning: cutProblems || undefined };
  }
  return { buffer: baseFinal, warning: cutProblems || undefined };
}

export async function generateThumbnailImage(input: GenerateThumbnailInput): Promise<Buffer> {
  return (await generateThumbnailImageDetailed(input)).buffer;
}

// ---------------------------------------------------------------------------
// 연출컷 유지 메인 (패션의류·잡화)
// ---------------------------------------------------------------------------
// 쿠팡 광고 가이드: 패션의류/잡화는 "연출컷 허용 카테고리로 배경색 허용 -> 원본 이미지 유지"이고, 상품과 겹치지 않는
// 오버레이만 정리해 중앙 정렬한다. 그래서 흰 배경으로 누끼를 따지 않고, 원본 사진(모델·연출 배경 포함)을 그대로 두고
// 상품이 가로 또는 세로 85% 이상 차게 상품 위치 기준으로 정사각형으로 잘라 중앙에 둔다 (AI가 다시 그리지 않는다).
// 사진 가장자리가 모자라 잘라낼 영역이 사진 밖으로 나가면 사진 테두리 색으로 채운다.
export const STAGED_FILL_TARGET = 0.9; // 상품 위치 좌표가 약간 넉넉하게 잡혀도 규정(85%)을 지키도록 여유를 둔다

export interface StagedMainResult {
  buffer: Buffer;
  fillRatio: number; // 상품(좌표 기준)이 가로/세로 중 더 크게 차지하는 비율
  boxFound: boolean; // AI가 상품 위치를 찾았는가 (못 찾으면 사진 전체를 상품으로 보고 중앙에 둠)
  padded: boolean; // 사진 밖으로 나가 배경색으로 채운 부분이 있는가
  lowRes: boolean; // 잘라낸 영역이 작아 확대하면 흐려질 수 있는가
}

// 순수 계산: 상품 영역(px)이 target 비율로 차게 하는 정사각형 창의 위치와 크기
export function stagedWindow(
  box: { x0: number; y0: number; x1: number; y1: number },
  target = STAGED_FILL_TARGET
): { left: number; top: number; side: number } {
  const bw = Math.max(1, box.x1 - box.x0);
  const bh = Math.max(1, box.y1 - box.y0);
  const side = Math.max(bw, bh) / target;
  const cx = (box.x0 + box.x1) / 2;
  const cy = (box.y0 + box.y1) / 2;
  return { left: cx - side / 2, top: cy - side / 2, side };
}

export async function generateStagedMainImage(productImage: { buffer: Buffer; mimeType: string }): Promise<StagedMainResult> {
  const S = THUMBNAIL_SIZE;
  const oriented = await sharp(productImage.buffer).rotate().flatten({ background: '#ffffff' }).toBuffer();
  const meta = await sharp(oriented).metadata();
  const W = meta.width || 0;
  const H = meta.height || 0;
  if (!W || !H) throw new Error('사진을 읽지 못했어요. 다른 사진으로 다시 시도해주세요.');

  let box: ProductBox | null = null;
  try {
    box = await detectProductBoundingBox(oriented, 'image/jpeg');
  } catch {
    box = null; // 위치를 못 찾아도 아래에서 사진 전체를 기준으로 계속 진행한다
  }
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const px = box
    ? { x0: clamp01(box.xMin) * W, y0: clamp01(box.yMin) * H, x1: clamp01(box.xMax) * W, y1: clamp01(box.yMax) * H }
    : { x0: 0, y0: 0, x1: W, y1: H };
  const win = stagedWindow(px);
  const side = Math.max(16, Math.round(win.side));
  const left = Math.round(win.left);
  const top = Math.round(win.top);

  // 사진과 겹치는 부분만 잘라서, 사진 밖으로 나간 부분은 가장자리 색으로 채운 정사각형 캔버스에 올린다
  const ix0 = Math.max(0, left);
  const iy0 = Math.max(0, top);
  const ix1 = Math.min(W, left + side);
  const iy1 = Math.min(H, top + side);
  if (ix1 - ix0 < 8 || iy1 - iy0 < 8) throw new Error('상품 위치를 정확히 찾지 못했어요. 상품이 더 크게 나온 사진으로 다시 시도해주세요.');
  const padded = ix0 !== left || iy0 !== top || ix1 !== left + side || iy1 !== top + side;

  let canvasBuf: Buffer;
  if (!padded) {
    canvasBuf = await sharp(oriented).extract({ left: ix0, top: iy0, width: ix1 - ix0, height: iy1 - iy0 }).toBuffer();
  } else {
    // 사진 테두리 한 줄의 평균색 (스튜디오 배경이면 거의 단색)
    const edge = await sharp(oriented).resize(40, 40, { fit: 'fill' }).removeAlpha().raw().toBuffer();
    let r = 0, g = 0, b = 0, n = 0;
    for (let y = 0; y < 40; y++) {
      for (let x = 0; x < 40; x++) {
        if (x !== 0 && y !== 0 && x !== 39 && y !== 39) continue;
        const i = (y * 40 + x) * 3;
        r += edge[i]; g += edge[i + 1]; b += edge[i + 2]; n++;
      }
    }
    const part = await sharp(oriented).extract({ left: ix0, top: iy0, width: ix1 - ix0, height: iy1 - iy0 }).toBuffer();
    canvasBuf = await sharp({ create: { width: side, height: side, channels: 3, background: { r: Math.round(r / n), g: Math.round(g / n), b: Math.round(b / n) } } })
      .composite([{ input: part, left: ix0 - left, top: iy0 - top }])
      .png()
      .toBuffer();
  }
  const buffer = await sharp(canvasBuf)
    .resize({ width: S, height: S, fit: 'fill', kernel: 'lanczos3' })
    .jpeg({ quality: 92 })
    .toBuffer();
  const fillRatio = Math.min(1, Math.max(px.x1 - px.x0, px.y1 - px.y0) / side);
  return { buffer, fillRatio, boxFound: !!box, padded, lowRes: ix1 - ix0 < 600 && iy1 - iy0 < 600 };
}

export function describeStagedMain(r: StagedMainResult): string[] {
  const out: string[] = [];
  if (!r.boxFound) out.push('연출컷 메인: AI가 상품 위치를 찾지 못해서 사진 전체를 그대로 중앙에 두었어요. 상품이 작게 보이면 상품이 크게 나온 사진으로 다시 만들어주세요.');
  if (r.padded) out.push('연출컷 메인: 상품이 사진 가장자리에 가까워서 모자란 부분은 사진 테두리 색으로 채웠어요.');
  if (r.lowRes) out.push('연출컷 메인: 상품이 나온 부분의 해상도가 낮아서(600px 미만) 확대하면 흐려질 수 있어요. 더 큰 사진을 써주세요.');
  out.push('연출컷 메인은 원본 사진을 그대로 쓰기 때문에, 상품과 겹친 문구·로고·워터마크는 지우지 못해요. 있다면 쿠팡이 수정·반려할 수 있으니 깨끗한 사진을 쓰세요.');
  return out;
}

// 누끼에서 가장 큰 덩어리(= 대표 상품)만 남기고 떨어져 있는 다른 조각은 지운다. 한 사진에 착용 컷과 잘린 제품 조각이
// 같이 있을 때처럼 "AI가 다시 그리면 틀어지는" 경우를 코드로 정확히 처리한다. 가까이 붙은 부분(다리와 신발 등)은 한 덩어리로 본다.
export async function keepMainSubject(cutout: Buffer): Promise<Buffer> {
  const meta = await sharp(cutout).metadata();
  const W = meta.width || 0;
  const H = meta.height || 0;
  if (!W || !H) return cutout;
  const scale = Math.min(1, 240 / Math.max(W, H));
  const w = Math.max(1, Math.round(W * scale));
  const h = Math.max(1, Math.round(H * scale));
  const alpha = await sharp(cutout).ensureAlpha().extractChannel(3).resize(w, h, { fit: 'fill' }).raw().toBuffer();
  const solid = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) solid[i] = alpha[i] > 40 ? 1 : 0;

  // 가까운 조각끼리 묶기 위해 가로/세로로 살짝 부풀린다
  const r = Math.max(2, Math.round(Math.max(w, h) * 0.025));
  const tmp = new Uint8Array(w * h);
  const grown = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let last = -1e9;
    for (let x = 0; x < w; x++) if (solid[y * w + x]) last = x, tmp[y * w + x] = 1; else if (x - last <= r) tmp[y * w + x] = 1;
    last = 1e9;
    for (let x = w - 1; x >= 0; x--) if (solid[y * w + x]) last = x, tmp[y * w + x] = 1; else if (last - x <= r) tmp[y * w + x] = 1;
  }
  for (let x = 0; x < w; x++) {
    let last = -1e9;
    for (let y = 0; y < h; y++) if (tmp[y * w + x]) last = y, grown[y * w + x] = 1; else if (y - last <= r) grown[y * w + x] = 1;
    last = 1e9;
    for (let y = h - 1; y >= 0; y--) if (tmp[y * w + x]) last = y, grown[y * w + x] = 1; else if (last - y <= r) grown[y * w + x] = 1;
  }

  const label = new Int32Array(w * h);
  const areas: number[] = [0];
  const minY: number[] = [0];
  const maxY: number[] = [0];
  let n = 0;
  for (let s = 0; s < w * h; s++) {
    if (!grown[s] || label[s]) continue;
    n++;
    areas.push(0);
    minY.push(h);
    maxY.push(0);
    const stack = [s];
    label[s] = n;
    while (stack.length) {
      const p = stack.pop() as number;
      const x = p % w;
      const y = (p - x) / w;
      if (solid[p]) {
        areas[n]++;
        if (y < minY[n]) minY[n] = y;
        if (y > maxY[n]) maxY[n] = y;
      }
      if (x > 0 && grown[p - 1] && !label[p - 1]) (label[p - 1] = n), stack.push(p - 1);
      if (x < w - 1 && grown[p + 1] && !label[p + 1]) (label[p + 1] = n), stack.push(p + 1);
      if (y > 0 && grown[p - w] && !label[p - w]) (label[p - w] = n), stack.push(p - w);
      if (y < h - 1 && grown[p + w] && !label[p + w]) (label[p + w] = n), stack.push(p + w);
    }
  }
  if (n <= 1) return cutout;
  // 가장 큰 덩어리와 비슷한 키(세로 길이)의 덩어리는 같이 남긴다(좌우 양말 한 쌍 등). 짧게 잘린 조각만 지운다.
  let best = 1;
  for (let i = 2; i <= n; i++) if (areas[i] > areas[best]) best = i;
  const bestH = maxY[best] - minY[best] + 1;
  const keep = new Uint8Array(n + 1);
  for (let i = 1; i <= n; i++) {
    const tall = maxY[i] - minY[i] + 1 >= bestH * 0.7;
    if (i === best || (tall && areas[i] >= areas[best] * 0.25)) keep[i] = 1;
  }

  const mask = Buffer.alloc(w * h);
  for (let i = 0; i < w * h; i++) mask[i] = label[i] && keep[label[i]] ? 255 : 0;
  const bigMask = await sharp(mask, { raw: { width: w, height: h, channels: 1 } })
    .resize(W, H, { fit: 'fill', kernel: 'cubic' })
    .blur(1.5)
    .extractChannel(0)
    .raw()
    .toBuffer();
  const rgba = await sharp(cutout).ensureAlpha().raw().toBuffer();
  const m = bigMask;
  for (let i = 0; i < W * H; i++) rgba[i * 4 + 3] = Math.min(rgba[i * 4 + 3], m[i]);
  return sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
}

// 메인 썸네일을 "대표 상품 하나만" 남긴 버전으로 다시 만든다
export async function generateMainSubjectThumbnail(input: {
  productImage: { buffer: Buffer; mimeType: string };
  position: ThumbnailPosition;
}): Promise<Buffer> {
  // AI 사진 정리(cleanProductPhotoForCutout)는 사진을 다시 그려서 색이 바뀌고 신발 같은 부분이 사라질 수 있어 건너뛴다.
  // 위치만 잘라(원본 픽셀 그대로) 흰 배경을 지운다.
  const cropped = await cropToProduct(input.productImage.buffer, input.productImage.mimeType);
  const cutout = await removeWhiteBackground(cropped);
  const only = await keepMainSubject(await sharp(cutout).trim().toBuffer());
  const composed = await composeThumbnailImage(await sharp(only).trim().toBuffer(), 'center');
  return (await conformMainImage(composed)).buffer; // 메인이라 규정(중앙·95% 이상)에 맞춘다
}

// ---------------------------------------------------------------------------
// 패키지(세트) 썸네일: 색상별 상품을 수량 그대로 한 장에 담는다
// ---------------------------------------------------------------------------
// AI에게 "두 개를 같이 그려줘"라고 시키면 개수·색상이 어긋나는 일이 있어서, 색상별 사진을 각각 누끼로
// 따고(상품 위치 크롭 -> 글자 정리 -> 흰 배경 제거) 코드로 정확한 개수만큼 배치한다. 메인 썸네일과 같은
// 규격(1000x1000 순백 배경, 상품이 86% 이내)이다.
export async function composePackageCutouts(units: Buffer[], opts: { badge?: boolean } = {}): Promise<Buffer> {
  if (units.length === 0) throw new Error('패키지에 담을 상품이 없어요.');
  const SIZE = THUMBNAIL_SIZE;
  const maxDim = Math.round(SIZE * 0.86);
  const pad = Math.round((SIZE - maxDim) / 2);
  const { cols, rows } = packageGrid(units.length);
  const cellW = maxDim / cols;
  // 수량 배지를 달면 맨 위를 비워두고 그 아래에 배치한다
  const reserve = opts.badge ? BADGE_STRIP : 0;
  const cellH = (maxDim - reserve) / rows;

  const placed: { input: Buffer; left: number; top: number }[] = [];
  for (let i = 0; i < units.length; i++) {
    const r = Math.floor(i / cols);
    const c = i % cols;
    const inRow = r === rows - 1 ? units.length - r * cols : cols; // 마지막 줄이 모자라면 가운데로
    const rowOffset = ((cols - inRow) * cellW) / 2;
    // 이웃과 살짝 겹치게(세트 느낌) 칸보다 약간 넓게 그린다
    const trimmed = await sharp(units[i]).trim().toBuffer();
    const fitted = await sharp(trimmed)
      .resize({ width: Math.round(cellW * 1.1), height: Math.round(cellH * 0.98), fit: 'inside' })
      .toBuffer();
    const m = await sharp(fitted).metadata();
    const w = m.width || 1;
    const h = m.height || 1;
    placed.push({
      input: fitted,
      left: Math.round(pad + rowOffset + c * cellW + cellW / 2 - w / 2),
      top: Math.round(pad + reserve + r * cellH + cellH / 2 - h / 2),
    });
  }
  return sharp({ create: { width: SIZE, height: SIZE, channels: 3, background: '#ffffff' } })
    .composite(placed.map((p) => ({ input: p.input, left: Math.max(0, p.left), top: Math.max(0, p.top) })))
    .jpeg({ quality: 92 })
    .toBuffer();
}

export async function generatePackageThumbnail(
  items: { productImage: { buffer: Buffer; mimeType: string }; quantity: number }[],
  opts: { template?: TemplateChoice; flip?: boolean; badge?: boolean } = {}
): Promise<Buffer> {
  return (await generatePackageThumbnailDetailed(items, opts)).buffer;
}

// itemProblems[i]: items[i] 사진에서 감지한 잘림/저화질 안내 (없으면 빈 배열)
export async function generatePackageThumbnailDetailed(
  items: { productImage: { buffer: Buffer; mimeType: string }; quantity: number; colorHint?: string }[],
  opts: { template?: TemplateChoice; flip?: boolean; badge?: boolean } = {}
): Promise<{ buffer: Buffer; itemProblems: { clipped: CutSide[]; lowRes: boolean; colorWarning?: string }[] }> {
  const builts = await Promise.all(items.map((it) => buildProductCutout(it.productImage, it.colorHint)));
  const cutouts = builts.map((b) => b.cutout);
  const units: Buffer[] = [];
  items.forEach((it, i) => {
    for (let q = 0; q < it.quantity; q++) units.push(cutouts[i]);
  });
  // 자동 추천은 상품 형태(가로/세로 비율 평균)를 보고 고른다
  let aspect = 1;
  try {
    const ms = await Promise.all(units.map(async (u) => sharp(await sharp(u).trim().toBuffer()).metadata()));
    const ratios = ms.map((m) => (m.width || 1) / (m.height || 1));
    aspect = ratios.reduce((s, r) => s + r, 0) / ratios.length;
  } catch {
    // 형태를 못 재면 보통 비율로 본다
  }
  const tpl = resolveTemplate(opts.template, units.length, aspect, items.filter((it) => it.quantity > 0).length);
  // 배지 자리를 따로 비워두면 상품이 95% 미만이 되므로, 배지는 비워두지 않고 합성 후 빈 모서리에 붙인다
  // (패키지 메인 합성 -> 규정 맞춤(순백·중앙·95% 이상) -> 배지).
  const raw =
    tpl === 'grid'
      ? await composePackageCutouts(units) // 가운데 정렬이라 반전은 배지 위치만 바뀐다
      : await composeTemplate(tpl, units, { flip: opts.flip });
  return {
    buffer: (await conformMainImage(raw)).buffer,
    itemProblems: builts.map((b) => ({ clipped: b.clipped, lowRes: b.lowRes, colorWarning: b.colorWarning })),
  };
}

// 상품 사진에서 상품만 따낸 투명 배경 PNG. ready=true면 이미 흰 배경에 상품만 있는 이미지(패키지 합성 등)라
// 크롭/글자 정리(AI) 없이 흰 배경만 제거한다.
// aiMask=true(실사 합성용 누끼에서만 켠다): 흰 상품이 의심될 때만 AI에게 "배경만 초록으로 칠한" 이미지를 받아
// 상품 윤곽(알파)을 보정한다. 색은 원본 픽셀 그대로이고, 검증에 실패하거나 오류가 나면 기존 누끼를 그대로 쓴다.
export async function cutoutProductPhoto(
  productImage: { buffer: Buffer; mimeType: string },
  opts: { ready?: boolean; aiMask?: boolean } = {}
): Promise<Buffer> {
  // 실사 합성(추가 이미지)용이라 상품 안쪽의 흰색은 지우지 않는다(하얀 상품이 반투명해지는 문제)
  if (opts.ready) {
    const flood = await removeWhiteBackgroundEdge(productImage.buffer, true);
    const out = opts.aiMask ? await refineFloodCutout(productImage.buffer, flood) : flood;
    return sharp(await fillHollowCutout(out)).trim().toBuffer();
  }
  const cropped = await cropToProduct(productImage.buffer, productImage.mimeType);
  let cleaned = await cleanProductPhotoForCutout(cropped, productImage.mimeType);
  // AI 정리 단계가 배경을 하얗게 못 만들었으면(사진을 그대로 돌려주는 경우 포함) 누끼가 소품·배경 조각이 남은 채 거칠게 잘린다. 한 번 더 시도하고, 그래도 안 되면 오류로 알린다.
  if (opts.aiMask && !(await hasWhiteBorder(cleaned.buffer))) {
    cleaned = await cleanProductPhotoForCutout(cropped, productImage.mimeType);
    if (!(await hasWhiteBorder(cleaned.buffer))) {
      throw new Error('상품만 남기고 배경을 지우는 데 실패했어요 (AI가 배경을 깨끗하게 지우지 못했어요). 다시 시도하거나 배경이 단순한 사진으로 바꿔주세요.');
    }
  }
  const flood = await removeWhiteBackgroundEdge(cleaned.buffer);
  const out = opts.aiMask ? await refineFloodCutout(cleaned.buffer, flood) : flood;
  return sharp(opts.aiMask ? await fillHollowCutout(out) : out).trim().toBuffer();
}

// 이미지의 가장자리 한 줄이 대부분 흰색인가 (상품만 흰 배경에 남겼는지 확인)
async function hasWhiteBorder(img: Buffer): Promise<boolean> {
  const { data, info } = await sharp(img).flatten({ background: '#ffffff' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: W, height: H, channels } = info;
  let white = 0;
  let total = 0;
  const check = (x: number, y: number) => {
    const i = (y * W + x) * channels;
    total++;
    if (Math.min(data[i], data[i + 1], data[i + 2]) >= 232) white++;
  };
  for (let x = 0; x < W; x++) {
    check(x, 0);
    check(x, H - 1);
  }
  for (let y = 1; y < H - 1; y++) {
    check(0, y);
    check(W - 1, y);
  }
  return total > 0 && white / total >= 0.8;
}

// 흰 상품이 속 빈 윤곽만 남은 누끼가 되는 문제를 고친다 (실패하면 입력 그대로)
async function fillHollowCutout(png: Buffer): Promise<Buffer> {
  try {
    const r = await solidifyHollowCutout(png);
    if (r.report.applied) console.warn(`[cutout] 속 빈 누끼를 채웠어요 (면적 ${r.report.growth.toFixed(1)}배)`);
    return r.buffer;
  } catch (e: any) {
    console.warn('[cutout] 속 빈 누끼 보정 실패, 그대로 사용:', e?.message || e);
    return png;
  }
}

// flood 누끼를 AI 마스크로 보정 (의심 아님·실패 시 flood 그대로)
async function refineFloodCutout(whiteBg: Buffer, flood: Buffer): Promise<Buffer> {
  try {
    const refined = await refineCutoutWithAiMask({ whiteBg, flood, requestMask: requestAiProductMask });
    return refined ?? flood;
  } catch (e: any) {
    console.warn(`[aiMask] 보정 중 오류, 기존 누끼를 그대로 써요: ${e?.message || e}`);
    return flood;
  }
}

// 흰 배경 + 상품 이미지를 보내 "같은 구도에서 배경(흰색 부분 전부)만 순수 초록(#00FF00)으로 칠한" 이미지를 받는다.
// 결과는 알파 마스크를 뽑는 데만 쓰고(색은 쓰지 않음), 호출 쪽(refineCutoutWithAiMask)이 위치·면적을 검증한다.
// squarePng: refineCutoutWithAiMask가 흰 여백으로 정사각형 패딩해서 넘긴 이미지 (결과는 받는 쪽에서 같은 방식으로 역변환한다).
async function requestAiProductMask(squarePng: Buffer): Promise<Buffer | null> {
  const apiKey = requireEnv('GEMINI_API_KEY');
  const instruction =
    '이 이미지는 정사각형 캔버스 안에 흰 배경 위에 상품이 놓여 있는 사진입니다. 같은 정사각형 캔버스의 같은 구도·크기·위치 그대로, 배경(흰색 부분 전부, 흰 여백과 상품 안쪽의 뚫린 부분 포함)만 순수한 초록색(#00FF00)으로 칠해주세요. 상품은 한 픽셀도 바꾸거나 다시 그리지 말고 그대로 두세요. 새로운 물체·글자·그림자를 추가하지 마세요. 결과는 같은 크기의 정사각형 이미지여야 합니다.';
  let res: Response;
  try {
    res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${IMAGE_GEN_MODEL}:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: instruction }, { inlineData: { mimeType: 'image/png', data: squarePng.toString('base64') } }] }],
          generationConfig: { responseModalities: ['TEXT', 'IMAGE'], temperature: 0 },
        }),
        signal: AbortSignal.timeout(60_000),
      }
    );
    const json = await res.json();
    if (!res.ok) {
      throw new Error(geminiErrorMessage(json?.error?.message, res.status, `Gemini 이미지 생성 오류 (HTTP ${res.status})`));
    }
    const imagePart = (json.candidates?.[0]?.content?.parts || []).find((p: any) => p.inlineData?.data);
    if (!imagePart) return null;
    return Buffer.from(imagePart.inlineData.data, 'base64');
  } catch (e: any) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
      throw new Error('마스크 생성 시간이 초과돼 기존 방식으로 처리했어요');
    }
    throw e;
  }
}
