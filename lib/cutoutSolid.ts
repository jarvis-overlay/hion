// 흰 상품(흰 상자·흰 수납함)을 흰 배경에서 누끼 따면, 배경과 같은 흰색이 상품 안쪽으로 번져 속이 비고 윤곽선만 남는다
// ("제품이 사라지고 테두리만 보이는" 결과). 이 파일은 그런 속 빈 누끼를 감지해서 윤곽 안쪽을 원본 픽셀로 채운다.
// AI를 쓰지 않는 순수 계산이라 항상 같은 결과가 나온다. 손잡이 구멍처럼 원래 뚫린 곳은 채우지 않도록
// "채웠더니 면적이 크게(기본 1.6배 넘게) 늘어난 경우"에만 적용한다.
import sharp from 'sharp';

const ON = 24; // 이 이상 불투명하면 상품 픽셀

function boxMax(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  // 가로·세로 두 번의 슬라이딩 최댓값(팽창). 0/1 마스크 전용이라 합계로 계산한다
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let sum = 0;
    const row = y * w;
    for (let x = 0; x < Math.min(w, r); x++) sum += src[row + x];
    for (let x = 0; x < w; x++) {
      const add = x + r;
      const del = x - r - 1;
      if (add < w) sum += src[row + add];
      if (del >= 0) sum -= src[row + del];
      tmp[row + x] = sum > 0 ? 1 : 0;
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = 0; y < Math.min(h, r); y++) sum += tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      const add = y + r;
      const del = y - r - 1;
      if (add < h) sum += tmp[add * w + x];
      if (del >= 0) sum -= tmp[del * w + x];
      out[y * w + x] = sum > 0 ? 1 : 0;
    }
  }
  return out;
}

// 마스크(1=상품)를 반지름 r만큼 닫고(팽창→윤곽 안쪽 채우기→수축) 결과를 돌려준다
export function closeAndFill(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const dil = boxMax(mask, w, h, r);
  // 바깥(가장자리에서 이어진 빈 곳)을 찾는다 - 가장자리에 한 줄 여백이 있다고 보고 시작
  const exterior = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let top = 0;
  const push = (p: number) => {
    if (exterior[p] || dil[p]) return;
    exterior[p] = 1;
    stack[top++] = p;
  };
  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }
  while (top > 0) {
    const p = stack[--top];
    const x = p % w;
    if (x > 0) push(p - 1);
    if (x < w - 1) push(p + 1);
    if (p >= w) push(p - w);
    if (p < w * (h - 1)) push(p + w);
  }
  // 바깥이 아닌 곳 = 팽창한 상품 + 그 안에 갇힌 빈 곳. 이것을 r만큼 수축하면 원래 윤곽에 가깝게 돌아온다
  const filled = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) filled[p] = exterior[p] ? 0 : 1;
  const inv = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) inv[p] = filled[p] ? 0 : 1;
  const eroded = boxMax(inv, w, h, r); // 빈 곳을 팽창 = 상품을 수축
  const out = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) out[p] = eroded[p] ? 0 : 1;
  return out;
}

// 상품 픽셀 전체를 감싸는 볼록 껍질 안쪽을 1로 채운 마스크 (속 빈 윤곽 누끼를 통째로 채울 때)
export function convexHullMask(mask: Uint8Array, w: number, h: number): Uint8Array {
  const pts: [number, number][] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) pts.push([x, y]);
  const out = new Uint8Array(w * h);
  if (pts.length < 3) return mask;
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: [number, number][] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
  // 볼록 다각형이라 각 줄(y)마다 안쪽은 하나의 구간 [xl, xr]이다
  for (let y = 0; y < h; y++) {
    let xl = Infinity;
    let xr = -Infinity;
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i];
      const b = hull[(i + 1) % hull.length];
      if ((a[1] <= y && b[1] >= y) || (b[1] <= y && a[1] >= y)) {
        if (a[1] === b[1]) {
          xl = Math.min(xl, a[0], b[0]);
          xr = Math.max(xr, a[0], b[0]);
        } else {
          const x = a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]);
          xl = Math.min(xl, x);
          xr = Math.max(xr, x);
        }
      }
    }
    if (xl <= xr) for (let x = Math.max(0, Math.ceil(xl)); x <= Math.min(w - 1, Math.floor(xr)); x++) out[y * w + x] = 1;
  }
  return out;
}

export interface SolidifyReport {
  applied: boolean;
  growth: number; // 채운 뒤 면적 / 채우기 전 면적
}

// 누끼 PNG(RGBA)가 속 빈 모양이면 윤곽 안쪽을 채운 PNG를 돌려준다. 아니면 입력 그대로.
export async function solidifyHollowCutout(png: Buffer, minGrowth = 1.6): Promise<{ buffer: Buffer; report: SolidifyReport }> {
  const meta = await sharp(png).metadata();
  const W = meta.width || 0;
  const H = meta.height || 0;
  if (!W || !H) return { buffer: png, report: { applied: false, growth: 1 } };
  const full = await sharp(png).ensureAlpha().raw().toBuffer();
  const C = 4;

  // 작은 해상도에서 계산한다 (긴 변 360px)
  const scale = Math.min(1, 360 / Math.max(W, H));
  const w = Math.max(8, Math.round(W * scale));
  const h = Math.max(8, Math.round(H * scale));
  const smallRes = await sharp(png)
    .ensureAlpha()
    .extractChannel(3)
    .resize(w, h, { fit: 'fill', kernel: 'linear' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const small = smallRes.data;
  const sc = smallRes.info.channels; // 1채널 raw도 3채널로 돌려주는 경우가 있어 채널 수대로 읽는다
  const mask = new Uint8Array(w * h);
  let before = 0;
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (small[(y * w + x) * sc] > ON) {
        mask[y * w + x] = 1;
        before++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (before === 0) return { buffer: png, report: { applied: false, growth: 1 } };
  const r = Math.max(2, Math.round(0.06 * Math.max(maxX - minX + 1, maxY - minY + 1)));
  let closed = closeAndFill(mask, w, h, r);
  const count = (m: Uint8Array) => {
    let n = 0;
    for (let p = 0; p < m.length; p++) if (m[p]) n++;
    return n;
  };
  let growth = count(closed) / before;
  if (growth < minGrowth) {
    // 윤곽이 많이 끊겨 닫히지 않은 경우: 상품 픽셀이 볼록 껍질의 30%도 안 되면 속이 빈 것으로 보고 껍질 전체를 채운다
    const hull = convexHullMask(mask, w, h);
    const hullGrowth = count(hull) / before;
    if (hullGrowth < 1 / 0.3) return { buffer: png, report: { applied: false, growth: Math.max(growth, 1) } };
    closed = hull;
    growth = hullGrowth;
  }

  // 새로 채울 자리(원래 투명했는데 닫힌 모양 안쪽)만 불투명하게 한다. RGB는 누끼가 가진 원본 픽셀 그대로.
  const closedRes = await sharp(Buffer.from(closed.map((v) => (v ? 255 : 0))), { raw: { width: w, height: h, channels: 1 } })
    .resize(W, H, { fit: 'fill', kernel: 'linear' })
    .blur(0.8)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const closedFull = closedRes.data;
  const cc = closedRes.info.channels;
  const out = Buffer.from(full);
  for (let p = 0; p < W * H; p++) {
    const a = out[p * C + 3];
    const c = closedFull[p * cc];
    if (c > 128 && a < 255) out[p * C + 3] = 255;
  }
  const buffer = await sharp(out, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
  return { buffer, report: { applied: true, growth } };
}

// ---------------------------------------------------------------------------
// 흰 캔버스용 누끼 안전장치
// 흰 상품(흰 수납함 등)은 몸통이 배경과 같은 흰색이라 "흰색을 지우는" 누끼가 몸통까지 지워서 베이지색 부품 몇 개만 남는다.
// 결과가 흰 배경 위에 놓일 것이라면, 의심스러운 경우 "사진에서 흰색이 아닌 픽셀(상품+그림자)을 감싸는 볼록 껍질"을
// 통째로 불투명하게 두는 것이 가장 안전하다 (껍질 안의 흰 빈 곳은 흰 배경 위에서 티가 나지 않고, 상품 픽셀은 원본 그대로다).
// ---------------------------------------------------------------------------
export interface WhiteCanvasGuardReport {
  applied: boolean; // 껍질로 채웠는가
  ratio: number; // 누끼 면적 / 상품 껍질 면적 (낮을수록 속이 빈 것)
  hullFraction: number; // 껍질 면적 / 이미지 면적 (참고용)
}

const INK = 245; // 세 채널 중 가장 어두운 값이 이보다 작으면 "흰색이 아님(상품·그림자)"

export async function guardWhiteCanvasCutout(
  source: Buffer, // 누끼를 만든 흰 배경 사진 (누끼와 같은 크기)
  cutoutPng: Buffer, // 흰색을 지운 누끼 (RGBA)
  minRatio = 0.5
): Promise<{ buffer: Buffer; report: WhiteCanvasGuardReport }> {
  const none = (ratio = 1, hullFraction = 0) => ({ buffer: cutoutPng, report: { applied: false, ratio, hullFraction } });
  const meta = await sharp(cutoutPng).metadata();
  const W = meta.width || 0;
  const H = meta.height || 0;
  if (!W || !H) return none();
  const scale = Math.min(1, 360 / Math.max(W, H));
  const w = Math.max(8, Math.round(W * scale));
  const h = Math.max(8, Math.round(H * scale));

  const aRes = await sharp(cutoutPng).ensureAlpha().extractChannel(3).resize(w, h, { fit: 'fill', kernel: 'linear' }).raw().toBuffer({ resolveWithObject: true });
  const ac = aRes.info.channels;
  const alphaMask = new Uint8Array(w * h);
  let aCount = 0;
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (aRes.data[(y * w + x) * ac] > ON) {
        alphaMask[y * w + x] = 1;
        aCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (aCount === 0) return none(0, 0);

  const iRes = await sharp(source).flatten({ background: '#ffffff' }).removeAlpha().resize(w, h, { fit: 'fill', kernel: 'linear' }).raw().toBuffer({ resolveWithObject: true });
  const ic = iRes.info.channels;
  // 같은 사진에 옆 상품 조각이 걸쳐 있을 수 있어서, 누끼가 남긴 부분 둘레(크기의 50%)만 본다
  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  const rx0 = Math.max(0, Math.floor(minX - bw * 0.5));
  const rx1 = Math.min(w - 1, Math.ceil(maxX + bw * 0.5));
  const ry0 = Math.max(0, Math.floor(minY - bh * 0.5));
  const ry1 = Math.min(h - 1, Math.ceil(maxY + bh * 0.5));
  const ink = new Uint8Array(w * h);
  for (let y = ry0; y <= ry1; y++) {
    for (let x = rx0; x <= rx1; x++) {
      const i = (y * w + x) * ic;
      if (Math.min(iRes.data[i], iRes.data[i + 1], iRes.data[i + 2]) < INK) ink[y * w + x] = 1;
    }
  }
  // 누끼가 남긴 픽셀은 반드시 포함
  for (let p = 0; p < w * h; p++) if (alphaMask[p]) ink[p] = 1;
  const hull = convexHullMask(ink, w, h);
  let hCount = 0;
  for (let p = 0; p < hull.length; p++) if (hull[p]) hCount++;
  if (hCount === 0) return none();
  const ratio = aCount / hCount;
  const hullFraction = hCount / (w * h);
  if (ratio >= minRatio) return none(ratio, hullFraction);

  // 속이 비었다고 보고 껍질 안쪽을 불투명하게 (RGB는 누끼가 가진 원본 픽셀 그대로)
  const full = await sharp(cutoutPng).ensureAlpha().raw().toBuffer();
  const hullRes = await sharp(Buffer.from(hull.map((v) => (v ? 255 : 0))), { raw: { width: w, height: h, channels: 1 } })
    .resize(W, H, { fit: 'fill', kernel: 'linear' })
    .blur(0.8)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const hc = hullRes.info.channels;
  const out = Buffer.from(full);
  for (let p = 0; p < W * H; p++) {
    if (hullRes.data[p * hc] > 128 && out[p * 4 + 3] < 255) out[p * 4 + 3] = 255;
  }
  const buffer = await sharp(out, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
  return { buffer, report: { applied: true, ratio, hullFraction } };
}
