// 이미지 속 글자/아이콘/워터마크를 "코드로 확실히" 지우는 후처리.
//
// 중국 판매 사진에는 중국어 문구와 그 옆의 동그란 아이콘 같은 그래픽이 사진 위에 얹혀 있다.
// 이미지 생성 AI에게 "글자를 지워라"라고 프롬프트로만 시키면 그게 사진의 일부라서 그대로
// 다시 그려 넣는 일이 잦다(실측). 그래서
//   1) 비전 모델로 글자·아이콘 영역의 좌표를 찾고,
//   2) 그 영역을 이미지의 다른 부분(주변 질감)으로 덮어서 지우고,
//   3) 결과를 다시 검사해서 남은 게 있으면 한 번 더 지운다.
// AI가 글자를 다시 그리더라도 이 단계에서 걸러지게 하는 게 목적이다.
import sharp from 'sharp';
import { VISION_MODEL } from '@/lib/imageProcessing';
import { isMostlyBlank } from '@/lib/imageQuality';

export interface OverlayRegion {
  // 이미지 전체 대비 0~1 비율 좌표
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}

export type DetectRegions = (buffer: Buffer, mimeType: string, single?: DetectRegions) => Promise<OverlayRegion[]>;

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} 환경변수가 설정 안 되어있어요.`);
  return v;
}

// 비전 모델이 준 좌표를 검증/정리한다 (비율 범위로 자르고, 너무 작거나 거의 전체를 덮는
// 영역은 버린다 - 전체를 덮는다는 건 모델이 잘못 짚은 것이고 그대로 지우면 사진이 망가진다).
export function normalizeRegions(raw: unknown): OverlayRegion[] {
  const arr = Array.isArray(raw) ? raw : [];
  const out: OverlayRegion[] = [];
  for (const r of arr as any[]) {
    const clamp = (v: unknown) => Math.min(1, Math.max(0, Number(v)));
    // Gemini가 가장 정확하게 내놓는 형식은 box_2d = [yMin, xMin, yMax, xMax] (0~1000)
    const box = Array.isArray(r?.box_2d) && r.box_2d.length === 4 ? r.box_2d.map((v: unknown) => Number(v) / 1000) : null;
    const xMin = clamp(box ? box[1] : r?.xMin);
    const yMin = clamp(box ? box[0] : r?.yMin);
    const xMax = clamp(box ? box[3] : r?.xMax);
    const yMax = clamp(box ? box[2] : r?.yMax);
    if (![xMin, yMin, xMax, yMax].every(Number.isFinite)) continue;
    const w = xMax - xMin;
    const h = yMax - yMin;
    if (w < 0.01 || h < 0.01) continue;
    if (w * h > 0.55) continue;
    out.push({ xMin, yMin, xMax, yMax });
  }
  return out.slice(0, 30);
}

export const detectOverlayRegions: DetectRegions = async (buffer, mimeType) => {
  const apiKey = requireEnv('GEMINI_API_KEY');
  const prompt = `이 사진 위에 나중에 얹은 글자와 그래픽 요소의 위치를 모두 찾아주세요. 찾을 대상:
- 모든 언어의 문자·숫자 (중국어, 영어, 한글 포함) - 문구, 제목, 설명, 가격, 사이즈 표기
- 문구에 딸린 아이콘·동그라미 배지·스티커·화살표·말풍선·테두리 도형
- 로고, 워터마크, QR코드 (사진 위에 얹은 것만)
- **배경에 흐리게 깔린 큰 글씨·반투명 워터마크 문구**(예: 사진 뒤에 옅게 비치는 중국어 제목). 흐리거나 옅어도 글자면 포함하세요.

규칙:
- 각 항목(한 줄의 글자, 또는 아이콘+그 아래 글자 묶음)마다 그것을 **빠짐없이 덮는** 사각형을 알려주세요. 여백을 조금 넉넉하게 잡으세요.
- 이미지의 가장자리(특히 아래쪽)에 걸쳐 있거나 작고 흐린 글자·아이콘도 빠뜨리지 마세요.
- 좌표는 box_2d = [yMin, xMin, yMax, xMax], 이미지 전체를 0~1000으로 본 값입니다.
- **상품 자체와 소품은 대상이 아닙니다**: 상품·병·용기·상자에 원래 인쇄되거나 붙어 있는 라벨·글자·로고, 무늬·질감·주름·그림자·손·선반·수납함은 포함하지 마세요 (사진 위에 나중에 얹은 글자·그래픽만). 글자나 그래픽 요소가 하나도 없으면 빈 배열 [].

JSON 배열로만 응답하세요:
[{"box_2d":[0,0,0,0]}]`;

  // 응답 없이 멈추면 글자 지우기 전체(최대 3회 반복)가 끝없이 길어지므로 시간 제한을 둔다 (실패하면 원본을 그대로 쓴다)
  let res: Response;
  let json: any;
  try {
    res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${VISION_MODEL}:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }, { inlineData: { mimeType, data: buffer.toString('base64') } }] }],
        }),
        signal: AbortSignal.timeout(45_000),
      }
    );
    json = await res.json();
  } catch (e: any) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') throw new Error('글자 검출 응답이 너무 오래 걸렸어요');
    throw e;
  }
  if (!res.ok) throw new Error(json?.error?.message || `Gemini API 오류 (HTTP ${res.status})`);
  const text: string = (json.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || '').join('');
  const cleaned = text.replace(/```json\s*|```\s*/g, '').trim();
  const start = cleaned.indexOf('[');
  const end = cleaned.lastIndexOf(']');
  if (start === -1 || end <= start) return [];
  try {
    return normalizeRegions(JSON.parse(cleaned.slice(start, end + 1)));
  } catch {
    return [];
  }
};

// 작은 글자·아이콘은 이미지 전체를 한 번에 볼 때 놓치기 쉬워서, 위쪽 60% / 아래쪽 60% 구간을
// 잘라 따로 한 번씩 더 찾고(전체 검사와 동시에) 결과를 합친다. 구간 검사가 실패해도 전체 검사
// 결과만으로 계속하고, 전체 검사가 실패하면 기존처럼 오류로 알려서 원본을 그대로 쓴다.
export function bandRanges(W: number, H: number): { y0: number; y1: number }[] {
  if (H < 480 || H < W * 0.6) return [];
  const h = Math.round(H * 0.6);
  return [
    { y0: 0, y1: h },
    { y0: H - h, y1: H },
  ];
}

export const detectOverlayRegionsTiled: DetectRegions = async (buffer, mimeType, single = detectOverlayRegions) => {
  const meta = await sharp(buffer).metadata();
  const W = meta.width || 0;
  const H = meta.height || 0;
  const bands = bandRanges(W, H);
  const bandWork = Promise.all(
    bands.map(async ({ y0, y1 }) => {
      try {
        const crop = await sharp(buffer).extract({ left: 0, top: y0, width: W, height: y1 - y0 }).jpeg({ quality: 92 }).toBuffer();
        const found = await single(crop, 'image/jpeg');
        return found.map((r) => ({
          xMin: r.xMin,
          xMax: r.xMax,
          yMin: (y0 + r.yMin * (y1 - y0)) / H,
          yMax: (y0 + r.yMax * (y1 - y0)) / H,
        }));
      } catch (e: any) {
        console.error('[overlayCleanup] 구간 검사 실패 - 건너뜀:', e?.message || e);
        return [] as OverlayRegion[];
      }
    })
  );
  const [full, parts] = await Promise.all([single(buffer, mimeType), bandWork]);
  return [...full, ...parts.flat()].slice(0, 40);
};

// 한 영역을 채워 지우는 한계 (이미지 면적 대비). 넘으면 건드리지 않는다.
// 0.18이었을 때 상품 위에 큰 흐림 덩어리(모자이크)가 실제로 생겼다(아래 경계선 검사와 함께 줄임).
const BLUR_MAX_AREA = 0.12;
// 영역 둘레의 인접 픽셀 색 차이가 이보다 크면 "경계선", 경계선 비율이 아래 값보다 크면 채우지 않는다
const EDGE_DIFF = 24;
const RING_MAX_EDGE_FRACTION = 0.1;
// 글자/그래픽이 이미지의 이만큼 이상을 차지하면 "사진"이 아니라 글자 위주 이미지(정보 이미지)로 본다.
// 이런 이미지를 지우면 빈 종이에 줄만 남아서(실측) 상품 사진으로 쓸 수 없다.
export const TEXT_HEAVY_COVERAGE = 0.3;

interface PxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const overlapArea = (a: PxRect, b: PxRect) => {
  const ox = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const oy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return ox * oy;
};

// 겹치거나 맞닿은 영역은 하나로 합친다 (아이콘과 그 밑 글자처럼 붙어 있는 것들)
export function mergeRects(rects: PxRect[], gap = 6): PxRect[] {
  const list = rects.map((r) => ({ ...r }));
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        const touch =
          a.x <= b.x + b.w + gap && b.x <= a.x + a.w + gap && a.y <= b.y + b.h + gap && b.y <= a.y + a.h + gap;
        if (touch) {
          const x = Math.min(a.x, b.x);
          const y = Math.min(a.y, b.y);
          list[i] = { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
          list.splice(j, 1);
          merged = true;
          break outer;
        }
      }
    }
  }
  return list;
}

// 영역 t(px) 안쪽을 주변 픽셀 색을 이어서 채운 조각(PNG)을 만든다. 영역 둘레의 바깥 한 줄을 경계값으로
// 라플라스 방정식을 풀어(반복 평균) 부드럽게 이어지는 색을 얻는다. 작게 줄여서 풀고 다시 키운다.
export async function diffusionPatch(
  image: Buffer,
  W: number,
  H: number,
  t: { x: number; y: number; w: number; h: number },
  isRaw = false, // true면 image는 W×H RGB 원시 픽셀(디코딩 없이 바로 잘라 쓴다 - 큰 사진에서 영역마다 PNG를 풀면 매우 느리다)
  maxEdgeFraction = Infinity // 영역 둘레에 뚜렷한 경계선(물건 가장자리)이 이 비율보다 많으면 채우지 않고 오류를 던진다
): Promise<Buffer> {
  const m = Math.max(6, Math.round(Math.min(t.w, t.h) * 0.25));
  const cx = Math.max(0, t.x - m);
  const cy = Math.max(0, t.y - m);
  const cx2 = Math.min(W, t.x + t.w + m);
  const cy2 = Math.min(H, t.y + t.h + m);
  const cw = cx2 - cx;
  const ch = cy2 - cy;
  const scale = Math.min(1, 80 / Math.max(cw, ch));
  const sw = Math.max(3, Math.round(cw * scale));
  const sh = Math.max(3, Math.round(ch * scale));
  const { data } = await sharp(image, isRaw ? { raw: { width: W, height: H, channels: 3 } } : undefined)
    .extract({ left: cx, top: cy, width: cw, height: ch })
    .removeAlpha()
    .resize(sw, sh, { fit: 'fill' })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const unknown = new Uint8Array(sw * sh);
  let known = 0;
  let sum = [0, 0, 0];
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const px = cx + ((x + 0.5) / sw) * cw;
      const py = cy + ((y + 0.5) / sh) * ch;
      const inside = px >= t.x && px < t.x + t.w && py >= t.y && py < t.y + t.h;
      const i = y * sw + x;
      if (inside) unknown[i] = 1;
      else {
        known++;
        for (let c = 0; c < 3; c++) sum[c] += data[i * 3 + c];
      }
    }
  }
  if (known === 0) throw new Error('채울 기준 색이 없어요');
  if (Number.isFinite(maxEdgeFraction)) {
    // 둘레가 평평한 배경이면 이어 채워도 티가 안 나지만, 물건의 가장자리·라벨이 걸려 있으면 채운 자리가
    // 흐린 덩어리(모자이크)로 보인다. 그럴 땐 글자가 조금 남는 게 낫다.
    let pairs = 0;
    let edges = 0;
    const diff = (a: number, b: number) =>
      (Math.abs(data[a * 3] - data[b * 3]) + Math.abs(data[a * 3 + 1] - data[b * 3 + 1]) + Math.abs(data[a * 3 + 2] - data[b * 3 + 2])) / 3;
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const i = y * sw + x;
        if (unknown[i]) continue;
        if (x < sw - 1 && !unknown[i + 1]) {
          pairs++;
          if (diff(i, i + 1) > EDGE_DIFF) edges++;
        }
        if (y < sh - 1 && !unknown[i + sw]) {
          pairs++;
          if (diff(i, i + sw) > EDGE_DIFF) edges++;
        }
      }
    }
    if (pairs > 0 && edges / pairs > maxEdgeFraction) throw new Error('주변에 물건 경계가 있어서 채우지 않았어요');
  }
  const f = new Float32Array(sw * sh * 3);
  for (let i = 0; i < sw * sh; i++) {
    for (let c = 0; c < 3; c++) f[i * 3 + c] = unknown[i] ? sum[c] / known : data[i * 3 + c];
  }
  for (let iter = 0; iter < 700; iter++) {
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const i = y * sw + x;
        if (!unknown[i]) continue;
        const xl = x > 0 ? i - 1 : i;
        const xr = x < sw - 1 ? i + 1 : i;
        const yu = y > 0 ? i - sw : i;
        const yd = y < sh - 1 ? i + sw : i;
        for (let c = 0; c < 3; c++) {
          f[i * 3 + c] = (f[xl * 3 + c] + f[xr * 3 + c] + f[yu * 3 + c] + f[yd * 3 + c]) / 4;
        }
      }
    }
  }
  const out = Buffer.alloc(sw * sh * 3);
  for (let i = 0; i < out.length; i++) out[i] = Math.max(0, Math.min(255, Math.round(f[i])));
  const big = await sharp(out, { raw: { width: sw, height: sh, channels: 3 } })
    .resize(cw, ch, { fit: 'fill', kernel: 'cubic' })
    .png()
    .toBuffer();
  return sharp(big)
    .extract({ left: t.x - cx, top: t.y - cy, width: t.w, height: t.h })
    .png()
    .toBuffer();
}

// 영역(px)을 주변 색을 이어서 부드럽게 채워 지운다(diffusionPatch). 가장자리는 부드럽게 섞는다.
// 영역이 이미지의 큰 부분을 차지하면 건드리지 않는다.
// stats.skippedArea: 크기·경계 조건 때문에 채우지 못하고 그대로 둔 영역의 넓이(px) - 글자가 남았다는 뜻
export async function inpaintRects(buffer: Buffer, rects: PxRect[], stats?: { skippedArea: number; skippedRects?: PxRect[] }): Promise<Buffer> {
  const meta = await sharp(buffer).metadata();
  const W = meta.width || 0;
  const H = meta.height || 0;
  if (!W || !H || rects.length === 0) return buffer;

  // 검출 상자 바깥으로 넉넉히 더 덮는다. 가장자리를 섞는 구간(아래 feather)은 이 여유분
  // 안쪽에 들어가므로, 검출된 글자/아이콘 자체는 항상 완전히 덮이고 윤곽 잔상이 남지 않는다.
  const pad = Math.max(12, Math.round(Math.min(W, H) * 0.03));
  const feather = Math.max(3, Math.round(pad / 3));
  const targets = mergeRects(
    rects.map((r) => {
      const x = Math.max(0, Math.floor(r.x - pad));
      const y = Math.max(0, Math.floor(r.y - pad));
      const x2 = Math.min(W, Math.ceil(r.x + r.w + pad));
      const y2 = Math.min(H, Math.ceil(r.y + r.h + pad));
      return { x, y, w: x2 - x, h: y2 - y };
    }),
    0 // 여백을 붙인 상자끼리 겹칠 때만 합친다 (멀리 떨어진 글자까지 한 덩어리로 묶으면 그 사이의 상품까지 덮는다)
  ).filter((r) => r.w >= 4 && r.h >= 4);

  // 작업 이미지는 원시 RGB 픽셀로 들고 간다. 영역마다 전체 사진을 PNG로 인코딩·디코딩하면
  // 세로로 긴 상세 사진(1만 px 이상)+글자 영역 수십 개에서 한 번에 수십 초가 걸려 요청이 멈춘 것처럼 된다(실측 44초).
  // 원시 픽셀은 무손실이라 결과는 PNG로 돌릴 때와 같다.
  const rawOpt = { raw: { width: W, height: H, channels: 3 as const } };
  let current = await sharp(buffer).removeAlpha().raw().toBuffer();
  for (const t of targets) {
    // 이웃 조각을 복사해 덮으면 같은 손·병·선반이 두 번 나와 모자이크처럼 보인다(실측).
    // 그래서 주변 색을 안쪽으로 부드럽게 이어 채운다(새로운 물체가 생기지 않는다).
    if (t.w * t.h > W * H * BLUR_MAX_AREA) {
      // 큰 영역을 채우면 상품 위에 흐린 덩어리가 생긴다. 글자가 조금 남는 게 낫다.
      if (stats) {
        stats.skippedArea += t.w * t.h;
        stats.skippedRects?.push(t);
      }
      continue;
    }
    let patch: Buffer;
    try {
      patch = await diffusionPatch(current, W, H, t, true, RING_MAX_EDGE_FRACTION);
    } catch {
      if (stats) {
        stats.skippedArea += t.w * t.h;
        stats.skippedRects?.push(t);
      }
      continue; // 못 채우면 그 영역은 손대지 않는다
    }

    // 가장자리를 부드럽게 섞는 마스크 (SVG의 가우시안 블러)
    const f = feather;
    const mask = await sharp(
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${t.w}" height="${t.h}"><defs><filter id="b"><feGaussianBlur stdDeviation="${f / 2}"/></filter></defs><rect x="${f}" y="${f}" width="${Math.max(1, t.w - 2 * f)}" height="${Math.max(1, t.h - 2 * f)}" fill="#fff" filter="url(#b)"/></svg>`
      )
    )
      .png()
      .toBuffer();
    const alphaPatch = await sharp(patch).ensureAlpha().composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
    current = await sharp(current, rawOpt)
      .composite([{ input: alphaPatch, left: t.x, top: t.y }])
      .removeAlpha()
      .raw()
      .toBuffer();
  }
  return sharp(current, rawOpt).jpeg({ quality: 92 }).toBuffer();
}

// 지우지 못한 글자 상자(px)가 전부 사진의 위쪽 또는 아래쪽 띠 안에 있으면 그 띠를 잘라낸 사진을 돌려준다.
// 남는 높이가 원본의 60% 미만이거나, 글자가 가운데에 걸쳐 있으면 null(자르지 않음).
export async function cropAwayEdgeText(buffer: Buffer, rects: PxRect[]): Promise<Buffer | null> {
  const meta = await sharp(buffer).metadata();
  const W = meta.width || 0;
  const H = meta.height || 0;
  if (!W || !H || rects.length === 0) return null;
  const margin = 6;
  let top = 0;
  let bottom = H;
  for (const r of rects) {
    const center = r.y + r.h / 2;
    if (center < H / 2) top = Math.max(top, Math.ceil(r.y + r.h + margin));
    else bottom = Math.min(bottom, Math.floor(r.y - margin));
  }
  top = Math.min(H, Math.max(0, top));
  bottom = Math.max(0, Math.min(H, bottom));
  if (bottom - top < H * 0.6) return null;
  if (top === 0 && bottom === H) return null;
  return sharp(buffer).extract({ left: 0, top, width: W, height: bottom - top }).jpeg({ quality: 92 }).toBuffer();
}

// 글자/아이콘을 찾아서 지운다. 결과를 다시 검사해서 남은 게 있으면 한 번 더(최대 3번)
// 지운다. 검사/지우기가 실패해도 이미지 생성 전체를 막지 않고 원본을 그대로 돌려준다.
// opts.deadlineMs: 이 시간(ms)이 지나면 더 기다리지 않고 그때까지 지운 결과를 돌려준다.
// (업로드 요청은 Cloudflare가 100초에서 끊으므로, 오래 걸리는 사진 때문에 요청 전체가 끊기지 않게 한다)
export async function removeOverlays(
  buffer: Buffer,
  mimeType: string,
  detect: DetectRegions = detectOverlayRegionsTiled,
  opts: { deadlineMs?: number } = {}
): Promise<{ buffer: Buffer; mimeType: string; removed: number; error: string | null; coverage: number; textHeavy: boolean; leftover: number }> {
  let current = buffer;
  let currentMime = mimeType;
  let removed = 0;
  let coverage = 0;
  const leftoverRects: PxRect[] = [];
  let leftover = 0; // 찾았지만 못 지우고 남긴 글자·그래픽 영역이 이미지에서 차지하는 비율 (0~1)
  const startedAt = Date.now();
  const deadlineAt = opts.deadlineMs ? startedAt + opts.deadlineMs : Infinity;
  try {
    for (let pass = 0; pass < 3; pass++) {
      // 두 번째 검사부터는 시간이 넉넉할 때만 시작한다
      if (pass > 0 && Date.now() > startedAt + (deadlineAt - startedAt) * 0.5) break;
      let detectTimer: ReturnType<typeof setTimeout> | undefined;
      const detecting = detect(current, currentMime);
      const regions: OverlayRegion[] | null = opts.deadlineMs
        ? await Promise.race([
            detecting,
            new Promise<null>((resolve) => {
              detectTimer = setTimeout(() => resolve(null), Math.max(1, deadlineAt - Date.now()));
            }),
          ]).finally(() => {
            if (detectTimer) clearTimeout(detectTimer);
          })
        : await detecting;
      if (regions === null) {
        console.error('[overlayCleanup] 글자 검출이 시간 안에 끝나지 않아 지금까지 지운 결과를 씁니다');
        break;
      }
      if (regions.length === 0) break;
      const meta = await sharp(current).metadata();
      const W = meta.width || 0;
      const H = meta.height || 0;
      if (!W || !H) break;
      const rects = regions.map((r) => ({
        x: r.xMin * W,
        y: r.yMin * H,
        w: (r.xMax - r.xMin) * W,
        h: (r.yMax - r.yMin) * H,
      }));
      if (pass === 0) {
        // 첫 검사에서 찾은 글자/그래픽이 차지하는 비율 (겹치는 영역은 한 번만 센다)
        coverage = Math.min(1, mergeRects(rects, 0).reduce((s, r) => s + r.w * r.h, 0) / (W * H));
        if (coverage > TEXT_HEAVY_COVERAGE) {
          // 글자 위주 이미지: 지우면 내용이 사라지므로 손대지 않고 호출한 쪽이 판단하게 한다
          return { buffer, mimeType, removed: 0, error: null, coverage, textHeavy: true, leftover: coverage };
        }
      }
      const stats = { skippedArea: 0, skippedRects: [] as PxRect[] };
      current = await inpaintRects(current, rects, stats);
      leftoverRects.push(...stats.skippedRects);
      leftover = Math.max(leftover, Math.min(1, stats.skippedArea / (W * H)));
      currentMime = 'image/jpeg';
      removed += regions.length;
    }
    // 지우고 났더니 흰 바탕에 선만 남았다면 글자·그림 위주 이미지다: 지운 결과를 버리고 알린다
    if (removed > 0 && (await isMostlyBlank(current)) && !(await isMostlyBlank(buffer))) {
      return { buffer, mimeType, removed: 0, error: null, coverage: Math.max(coverage, TEXT_HEAVY_COVERAGE), textHeavy: true, leftover: Math.max(coverage, TEXT_HEAVY_COVERAGE) };
    }
    // 못 지운 글자가 사진의 맨 위/맨 아래 띠(제목 줄 등)에만 있으면 그 띠를 잘라낸다. 가운데 상품이 남는 만큼만 자른다.
    if (leftover > 0 && leftoverRects.length > 0) {
      const cropped = await cropAwayEdgeText(current, mergeRects(leftoverRects, 0));
      if (cropped) {
        return { buffer: cropped, mimeType: 'image/jpeg', removed, error: null, coverage, textHeavy: false, leftover: 0 };
      }
    }
    return { buffer: current, mimeType: currentMime, removed, error: null, coverage, textHeavy: false, leftover };
  } catch (e: any) {
    console.error('[overlayCleanup] 글자/아이콘 제거 실패 - 원본 그대로 사용:', e?.message || e);
    return { buffer, mimeType, removed: 0, error: e?.message || String(e), coverage: 0, textHeavy: false, leftover: 0 };
  }
}
