// 흰 상품(흰 수납함 등) 누끼 보정용 "AI 마스크".
//
// 배경과 이어진 흰색만 지우는 누끼(removeWhiteBackgroundEdge)는, 상품의 밝은 면(250+)이 배경과 같은 흰색이라
// 테두리가 조금만 밝게 끊겨도 flood가 몸통으로 번져 상품이 속이 빈(투명) 모양이 된다.
// 여기서는 AI가 "배경만 순수 초록(#00FF00)으로 칠한" 이미지를 돌려주면, 그 초록 영역을 배경, 나머지를 상품으로 보고
// 알파(투명도)만 만든다. 색(RGB)은 AI 결과를 쓰지 않고 반드시 원본 픽셀 그대로 쓴다.
// AI 결과가 원본과 어긋나면(위치 이동·상품이 지워짐·배경이 안 칠해짐) 검증에서 걸러서 기존 누끼를 그대로 쓴다.
//
// 이 파일은 sharp 외 의존이 없는 작은 함수들로 이뤄져 있어 단위 시험이 가능하다 (Gemini 호출은 호출하는 쪽이 주입).
// 큰 사진은 비용을 줄이려고 긴 변 WORK_MAX 이하의 "작업 해상도"에서 마스크 추출·검증을 하고,
// 최종 알파만 원본 크기로 키운다.
import sharp from 'sharp';

export interface RawImage {
  data: Uint8Array;
  width: number;
  height: number;
  channels: number;
}

const ON = 24; // 이 이상 불투명하면 상품 픽셀로 본다 (keepMainComponents와 같은 기준)
export const WORK_MAX = 1024;
export const SEND_MAX = 1536;

export function workSize(W: number, H: number): { w: number; h: number } {
  const s = Math.min(1, WORK_MAX / Math.max(W, H));
  return { w: Math.max(1, Math.round(W * s)), h: Math.max(1, Math.round(H * s)) };
}

// 이미지를 RGB raw로 읽는다. 투명 부분은 흰색으로 깐다. size가 있으면 그 크기로 맞춘다.
export async function readRgb(buf: Buffer, size?: { width: number; height: number }): Promise<RawImage> {
  let img = sharp(buf).flatten({ background: '#ffffff' });
  if (size) img = img.resize({ width: size.width, height: size.height, fit: 'fill' });
  const { data, info } = await img.removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

export async function readRgba(buf: Buffer, size?: { width: number; height: number }): Promise<RawImage> {
  let img = sharp(buf).ensureAlpha();
  if (size) img = img.resize({ width: size.width, height: size.height, fit: 'fill' });
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

// 기존 누끼(flood 결과)가 "속이 빈" 흰/회색 상품일 가능성이 있는지 본다 - 의심될 때만 AI를 부르려는 비용 통제용.
// 색 있는 상품은 대상이 아니다: 불투명 픽셀 중 "채도 낮고(채널 차 ≤ 18) 어느 정도 밝은(휘도 ≥ 140)" 픽셀이 55% 이상일 때만 후보,
// 그중에서도 (평균 밝기 ≥ 215) 이거나 (불투명 면적/bbox 면적 < 0.55, 몸통이 비어 윤곽만 남음)일 때 의심한다.
// (휘도 하한을 140으로 둔 이유: 몸통이 전부 비어 회색 윤곽선만 남은 경우도 잡아야 해서)
export function isSuspectWhiteProduct(flood: RawImage): {
  suspect: boolean;
  meanBrightness: number;
  fillRatio: number;
  whiteRatio: number;
  opaque: number;
} {
  const { data, width: W, height: H, channels: C } = flood;
  let n = 0;
  let sum = 0;
  let neutral = 0;
  let minX = W, minY = H, maxX = -1, maxY = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * C;
      if (data[i + 3] <= ON) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      n++;
      sum += lum;
      if (Math.max(r, g, b) - Math.min(r, g, b) <= 18 && lum >= 140) neutral++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (n === 0) return { suspect: false, meanBrightness: 0, fillRatio: 0, whiteRatio: 0, opaque: 0 };
  const meanBrightness = sum / n;
  const fillRatio = n / ((maxX - minX + 1) * (maxY - minY + 1));
  const whiteRatio = neutral / n;
  const suspect = whiteRatio >= 0.55 && (meanBrightness >= 215 || fillRatio < 0.55);
  return { suspect, meanBrightness, fillRatio, whiteRatio, opaque: n };
}

// ---------------------------------------------------------------------------
// 정사각형 패딩: Gemini는 편집 결과를 정사각형 등 다른 비율로 돌려주는 일이 흔하므로, 흰 여백으로 정사각형을 만들어 보내고
// 받은 결과에서 같은 위치를 잘라 원래 비율로 되돌린다.
// ---------------------------------------------------------------------------
export interface SquarePad {
  png: Buffer; // 보낼 정사각형 이미지
  sw: number; // 패딩 전(보내기 위해 줄인) 이미지 크기
  sh: number;
  L: number; // 정사각형 한 변
  ox: number; // 가운데 정렬 여백
  oy: number;
}

export async function padToSquareWhite(buf: Buffer, maxSide = SEND_MAX): Promise<SquarePad> {
  const resized = await sharp(buf)
    .flatten({ background: '#ffffff' })
    .resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true })
    .png()
    .toBuffer();
  const m = await sharp(resized).metadata();
  const sw = m.width || 1;
  const sh = m.height || 1;
  const L = Math.max(sw, sh);
  const ox = Math.floor((L - sw) / 2);
  const oy = Math.floor((L - sh) / 2);
  const png =
    L === sw && L === sh
      ? resized
      : await sharp(resized)
          .extend({ top: oy, bottom: L - sh - oy, left: ox, right: L - sw - ox, background: '#ffffff' })
          .png()
          .toBuffer();
  return { png, sw, sh, L, ox, oy };
}

// AI 결과를 작업 해상도(w×h, 원본 비율)의 RGB로 되돌린다. 정사각형이면 패딩 영역을 잘라내고, 원본 비율이면 그대로 쓴다.
// 둘 다 아니면 reason만 돌려준다(호출 쪽은 폴백).
export async function unpadAiResult(
  aiBuf: Buffer,
  pad: SquarePad,
  work: { w: number; h: number }
): Promise<{ image: RawImage } | { reason: string }> {
  const meta = await sharp(aiBuf).metadata();
  if (!meta.width || !meta.height) return { reason: 'AI 결과 이미지를 읽지 못했어요' };
  const ratio = meta.width / meta.height;
  const origRatio = pad.sw / pad.sh;
  const isSquare = Math.abs(ratio - 1) <= 0.03;
  const isOrig = Math.abs(ratio / origRatio - 1) <= 0.03;
  if (isSquare && !(pad.sw === pad.sh)) {
    // 정사각형으로 돌려줌: 같은 방식으로 역변환(패딩 영역 잘라냄)
    const square = await sharp(aiBuf).resize({ width: pad.L, height: pad.L, fit: 'fill' }).png().toBuffer();
    const cropped = await sharp(square).extract({ left: pad.ox, top: pad.oy, width: pad.sw, height: pad.sh }).png().toBuffer();
    return { image: await readRgb(cropped, { width: work.w, height: work.h }) };
  }
  if (isOrig || isSquare) {
    return { image: await readRgb(aiBuf, { width: work.w, height: work.h }) };
  }
  return { reason: `AI 결과의 가로세로 비율(${ratio.toFixed(2)})이 정사각형도 원본(${origRatio.toFixed(2)})도 아니에요` };
}

// ---------------------------------------------------------------------------
// 마스크 추출 / 보정 / 검증 (모두 같은 작업 해상도 w×h)
// ---------------------------------------------------------------------------

// AI 결과에서 초록 지배 픽셀은 배경, 나머지는 상품. 작은 조각(최대 덩어리의 0.2% 미만)은 지운다.
// 상품 안쪽의 초록 구멍(손잡이 안 등)은 배경으로 남는다. 1 = 상품, 0 = 배경.
export function extractAiProductMask(ai: RawImage): Uint8Array {
  const { data, width: W, height: H, channels: C } = ai;
  const N = W * H;
  const mask = new Uint8Array(N);
  for (let p = 0; p < N; p++) {
    const r = data[p * C];
    const g = data[p * C + 1];
    const b = data[p * C + 2];
    mask[p] = g > r + 40 && g > b + 40 ? 0 : 1;
  }
  const label = new Int32Array(N);
  const sizes: number[] = [0];
  const stack = new Int32Array(N);
  for (let s = 0; s < N; s++) {
    if (!mask[s] || label[s]) continue;
    const id = sizes.length;
    let top = 0;
    let count = 0;
    stack[top++] = s;
    label[s] = id;
    while (top > 0) {
      const p = stack[--top];
      count++;
      const x = p % W;
      if (x > 0 && mask[p - 1] && !label[p - 1]) { label[p - 1] = id; stack[top++] = p - 1; }
      if (x < W - 1 && mask[p + 1] && !label[p + 1]) { label[p + 1] = id; stack[top++] = p + 1; }
      if (p >= W && mask[p - W] && !label[p - W]) { label[p - W] = id; stack[top++] = p - W; }
      if (p < N - W && mask[p + W] && !label[p + W]) { label[p + W] = id; stack[top++] = p + W; }
    }
    sizes.push(count);
  }
  const biggest = sizes.reduce((m, v) => Math.max(m, v), 0);
  const minKeep = Math.max(1, Math.floor(biggest * 0.002));
  for (let p = 0; p < N; p++) if (mask[p] && sizes[label[p]] < minKeep) mask[p] = 0;
  return mask;
}

// AI 마스크 안의 "작은 배경 구멍"을 메운다: 상품 안쪽 하이라이트가 초록으로 잘못 칠해진 경우 대비.
// 이미지 가장자리와 이어지지 않은 배경 덩어리 중, 면적이 상품 면적의 0.5% 미만이고 flood의 투명 영역과 겹치지 않는 것만.
// 손잡이처럼 큰 구멍은 그대로 둔다. mask를 직접 고치고 메운 픽셀 수를 돌려준다.
export function fillSmallHoles(mask: Uint8Array, flood: RawImage): number {
  const { width: W, height: H, channels: C, data } = flood;
  const N = W * H;
  let area = 0;
  for (let p = 0; p < N; p++) area += mask[p];
  const maxHole = Math.floor(area * 0.005);
  if (maxHole < 1) return 0;
  const seen = new Uint8Array(N);
  const stack = new Int32Array(N);
  const comp = new Int32Array(N);
  let filled = 0;
  for (let s = 0; s < N; s++) {
    if (mask[s] || seen[s]) continue;
    let top = 0;
    let n = 0;
    let touchesBorder = false;
    let overlapsTransparent = false;
    stack[top++] = s;
    seen[s] = 1;
    while (top > 0) {
      const p = stack[--top];
      comp[n++] = p;
      const x = p % W;
      const y = (p - x) / W;
      if (x === 0 || y === 0 || x === W - 1 || y === H - 1) touchesBorder = true;
      if (data[p * C + 3] <= ON) overlapsTransparent = true;
      if (x > 0 && !mask[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack[top++] = p - 1; }
      if (x < W - 1 && !mask[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack[top++] = p + 1; }
      if (p >= W && !mask[p - W] && !seen[p - W]) { seen[p - W] = 1; stack[top++] = p - W; }
      if (p < N - W && !mask[p + W] && !seen[p + W]) { seen[p + W] = 1; stack[top++] = p + W; }
    }
    if (!touchesBorder && !overlapsTransparent && n < maxHole) {
      for (let k = 0; k < n; k++) mask[comp[k]] = 1;
      filled += n;
    }
  }
  return filled;
}

export interface MaskVerdict {
  ok: boolean;
  reason?: string;
  stats: {
    alignedPixels: number;
    alignDiff: number;
    containment: number;
    aiArea: number;
    floodArea: number;
    outsideBox: number;
    ringWhite: number;
  };
}

const lumAt = (d: Uint8Array, i: number) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

// AI 마스크 검증. 하나라도 어긋나면 ok=false (호출 쪽은 기존 누끼로 폴백).
//  (a) 정렬: 원본에서 어두운(휘도<235) 픽셀 중 마스크 상품 영역 안의 것들의 원본-AI 휘도 평균 절대 차이가 작고, 비교 픽셀이 충분해야 함
//  (b) 포함: flood에서 확실한 상품 픽셀(흰색과의 거리 ≥ 30)의 85% 이상이 마스크 안에 있어야 함
//  (c) 면적: AI 상품이 flood 상품보다 작으면(상품을 지움) 폐기, 원본의 98% 초과면(마스크 실패) 폐기
//  (d) 상한: flood 불투명 픽셀 bbox를 여유(각 방향 bbox 크기의 8%, 최소 12px) 넓힌 상자 밖의 AI 마스크가 flood 면적의 5%를 넘으면 폐기
//      (AI가 배경 일부만 칠하고 흰 배경을 그대로 둬서, 흰 사각형이 상품으로 합성되는 것을 막는다)
//  (e) 배경 흰색 포함: 위 상자 안의 여유 띠(bbox 밖~넓힌 상자 안)에서 "원본 휘도 ≥ 245이면서 flood가 불투명하지 않은" AI 마스크 픽셀이
//      flood 면적의 5%를 넘으면 폐기. (flood 안쪽이 비어 생긴 흰 몸통은 bbox 안에 있으므로 이 검사에 걸리지 않는다.
//      같은 취지의 "bbox 안 전체"에 대한 35% 기준은 속이 빈 흰 상품 자체(고치려는 경우)를 폐기하게 되어 쓰지 않았다)
export function verifyAiMask(args: { orig: RawImage; ai: RawImage; mask: Uint8Array; flood: RawImage }): MaskVerdict {
  const { orig, ai, mask, flood } = args;
  const W = orig.width;
  const H = orig.height;
  const N = W * H;
  const stats = { alignedPixels: 0, alignDiff: 0, containment: 0, aiArea: 0, floodArea: 0, outsideBox: 0, ringWhite: 0 };

  // flood 불투명 bbox
  let minX = W, minY = H, maxX = -1, maxY = -1;
  for (let p = 0; p < N; p++) {
    if (flood.data[p * flood.channels + 3] > ON) {
      const x = p % W;
      const y = (p - x) / W;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return { ok: false, reason: '기존 누끼에 상품이 없어요', stats };
  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  const mx = Math.max(12, Math.round(bw * 0.08));
  const my = Math.max(12, Math.round(bh * 0.08));
  const ex0 = Math.max(0, minX - mx), ex1 = Math.min(W - 1, maxX + mx);
  const ey0 = Math.max(0, minY - my), ey1 = Math.min(H - 1, maxY + my);

  let aiArea = 0;
  let floodArea = 0;
  let diffSum = 0;
  let aligned = 0;
  let sure = 0;
  let sureIn = 0;
  let outside = 0;
  let ringWhite = 0;
  for (let p = 0; p < N; p++) {
    const oi = p * orig.channels;
    const fi = p * flood.channels;
    const x = p % W;
    const y = (p - x) / W;
    const floodOpaque = flood.data[fi + 3] > ON;
    if (mask[p]) {
      aiArea++;
      const ol = lumAt(orig.data, oi);
      if (ol < 235) {
        aligned++;
        diffSum += Math.abs(ol - lumAt(ai.data, p * ai.channels));
      }
      if (x < ex0 || x > ex1 || y < ey0 || y > ey1) outside++;
      else if ((x < minX || x > maxX || y < minY || y > maxY) && ol >= 245 && !floodOpaque) ringWhite++;
    }
    if (flood.data[fi + 3] > 128) floodArea++;
    if (floodOpaque) {
      const dist = 255 - Math.min(flood.data[fi], flood.data[fi + 1], flood.data[fi + 2]);
      if (dist >= 30) {
        sure++;
        if (mask[p]) sureIn++;
      }
    }
  }
  stats.aiArea = aiArea;
  stats.floodArea = floodArea;
  stats.alignedPixels = aligned;
  stats.alignDiff = aligned > 0 ? diffSum / aligned : 999;
  stats.containment = sure > 0 ? sureIn / sure : 1;
  stats.outsideBox = outside;
  stats.ringWhite = ringWhite;

  // 비교 픽셀 수 기준은 작업 해상도에 맞춰 조정하지 않는다(상품 윤곽이 충분히 보이는지 보는 값)
  if (aligned < 500) return { ok: false, reason: '정렬을 비교할 어두운 픽셀이 너무 적어요', stats };
  if (stats.alignDiff > 12) return { ok: false, reason: `AI 결과가 원본과 위치가 어긋나요 (평균 휘도 차 ${stats.alignDiff.toFixed(1)})`, stats };
  if (stats.containment < 0.85) return { ok: false, reason: `기존 확실한 상품 픽셀의 ${(stats.containment * 100).toFixed(0)}%만 마스크 안에 있어요`, stats };
  if (aiArea < floodArea * 0.9) return { ok: false, reason: 'AI 마스크의 상품 면적이 기존보다 작아요(상품이 지워진 듯)', stats };
  if (aiArea > N * 0.98) return { ok: false, reason: 'AI 마스크가 거의 전체를 상품으로 봤어요(마스크 실패)', stats };
  if (outside > floodArea * 0.05) return { ok: false, reason: 'AI 마스크가 기존 상품 영역 밖까지 넓게 퍼졌어요(배경을 다 칠하지 못한 듯)', stats };
  if (ringWhite > floodArea * 0.05) return { ok: false, reason: 'AI 마스크가 상품 밖의 흰 배경을 상품으로 포함했어요', stats };
  return { ok: true, stats };
}

// 최종 알파 = AI 상품 마스크 ∪ flood의 확실한 상품 픽셀(흰색과의 거리 ≥ 30), 가장자리는 약 0.8px 블러.
// 작업 해상도에서 만든 알파는 블러한 뒤 원본 크기로 키운다. 원본 크기에서 flood의 확실한 상품 픽셀(윤곽선)은 다시 불투명으로 고정하고,
// 알파 절반 미만인 바깥쪽 번짐은 버린다(원본 배경의 흰색이 하얀 테로 비치지 않게).
// RGB는 flood 결과(= 원본 픽셀 그대로)를 쓴다. AI가 칠한 색은 쓰지 않는다.
export async function combineAlpha(
  floodFull: RawImage,
  maskWork: Uint8Array,
  work: { w: number; h: number },
  floodWork: RawImage
): Promise<Buffer> {
  const W = floodFull.width;
  const H = floodFull.height;
  const C = floodFull.channels;
  const { w, h } = work;
  const NW = w * h;
  const alphaW = Buffer.alloc(NW);
  for (let p = 0; p < NW; p++) {
    const i = p * floodWork.channels;
    let on = maskWork[p] === 1;
    if (!on && floodWork.data[i + 3] > ON) {
      const dist = 255 - Math.min(floodWork.data[i], floodWork.data[i + 1], floodWork.data[i + 2]);
      if (dist >= 30) on = true;
    }
    alphaW[p] = on ? 255 : 0;
  }
  // sharp는 1채널 raw를 blur/resize하면 3채널로 돌려주므로 첫 채널만 뽑는다
  let pipe = sharp(alphaW, { raw: { width: w, height: h, channels: 1 } }).blur(0.8);
  if (w !== W || h !== H) pipe = pipe.resize({ width: W, height: H, fit: 'fill', kernel: 'linear' });
  const { data: soft, info: softInfo } = await pipe.extractChannel(0).raw().toBuffer({ resolveWithObject: true });
  const N = W * H;
  if (softInfo.channels !== 1 || soft.length !== N) throw new Error('알파 결과 형식이 예상과 달라요');

  const rgba = Buffer.from(floodFull.data); // 복사본 (원본 raw 버퍼를 바꾸지 않는다)
  const d = floodFull.data;
  for (let p = 0; p < N; p++) {
    const i = p * C;
    let a = soft[p];
    if (d[i + 3] > ON) {
      const dist = 255 - Math.min(d[i], d[i + 1], d[i + 2]);
      if (dist >= 30) a = 255; // 확실한 상품 픽셀(윤곽선 등)은 원본 크기에서 불투명으로 고정
    }
    rgba[i + 3] = a < 128 ? 0 : a;
  }
  return sharp(rgba, { raw: { width: W, height: H, channels: C as 4 } }).png().toBuffer();
}

// 전체 절차. 보정이 필요 없거나(흰 상품 의심 아님) 검증에 실패하면 null (호출 쪽이 기존 누끼를 쓴다).
// requestMask: 정사각형(흰 여백 패딩)으로 만든 이미지를 받아 "배경만 초록으로 칠한" 이미지를 돌려주는 함수 (실패하면 throw 또는 null).
export async function refineCutoutWithAiMask(args: {
  whiteBg: Buffer;
  flood: Buffer;
  requestMask: (squarePng: Buffer) => Promise<Buffer | null>;
  warn?: (msg: string) => void;
}): Promise<Buffer | null> {
  const warn = args.warn ?? ((m: string) => console.warn(m));
  try {
    const floodFull = await readRgba(args.flood);
    const work = workSize(floodFull.width, floodFull.height);
    const sameSize = work.w === floodFull.width && work.h === floodFull.height;
    const floodWork = sameSize ? floodFull : await readRgba(args.flood, { width: work.w, height: work.h });
    if (!isSuspectWhiteProduct(floodWork).suspect) return null; // 색 있는 상품 등: AI 호출 없음

    const pad = await padToSquareWhite(args.whiteBg);
    const aiBuf = await args.requestMask(pad.png);
    if (!aiBuf) {
      warn('[aiMask] AI가 마스크 이미지를 돌려주지 않아 기존 누끼를 그대로 써요.');
      return null;
    }
    const un = await unpadAiResult(aiBuf, pad, work);
    if ('reason' in un) {
      warn(`[aiMask] ${un.reason} - 기존 누끼를 그대로 써요.`);
      return null;
    }
    const ai = un.image;
    const orig = await readRgb(args.whiteBg, { width: work.w, height: work.h });
    const mask = extractAiProductMask(ai);
    fillSmallHoles(mask, floodWork);
    const verdict = verifyAiMask({ orig, ai, mask, flood: floodWork });
    if (!verdict.ok) {
      warn(`[aiMask] AI 마스크 검증 실패, 기존 누끼를 그대로 써요: ${verdict.reason}`);
      return null;
    }
    return await combineAlpha(floodFull, mask, work, floodWork);
  } catch (e: any) {
    warn(`[aiMask] AI 마스크 처리 중 오류, 기존 누끼를 그대로 써요: ${e?.message || e}`);
    return null;
  }
}
