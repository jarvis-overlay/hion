// 썸네일 대표(메인) 이미지 종류: 누끼(흰 배경, 광고용, 기본) / 연출샷(일반 판매용) / 둘 다.
// 연출샷 행은 thumbnail_images.style_spec에 { mainScene: true, ... }로 표시한다 (shot 키는 쓰지 않는다 - 추가 이미지 경로와 섞이기 때문).

// 'use' = 사용 장면(일반 판매용): AI가 첨부 사진을 참고해 상품 여러 개 + 일반 소품까지 포함한 생활 장면 전체를 그린다 (단독 선택만, 조합 없음)
export type MainMode = 'cutout' | 'scene' | 'both' | 'use';

export const MAIN_MODES: readonly MainMode[] = ['cutout', 'scene', 'both', 'use'];

// 없거나 잘못된 값은 항상 누끼(기본)
export function parseMainMode(raw: unknown): MainMode {
  return raw === 'scene' || raw === 'both' || raw === 'use' ? raw : 'cutout';
}

export function wantsCutoutMain(mode: MainMode): boolean {
  return mode === 'cutout' || mode === 'both';
}

export function wantsSceneMain(mode: MainMode): boolean {
  return mode === 'scene' || mode === 'both';
}

export function wantsUseMain(mode: MainMode): boolean {
  return mode === 'use';
}

export function isSceneMainSpec(styleSpec: unknown): boolean {
  return !!styleSpec && typeof styleSpec === 'object' && (styleSpec as any).mainScene === true;
}

export function isUseMainSpec(styleSpec: unknown): boolean {
  return !!styleSpec && typeof styleSpec === 'object' && (styleSpec as any).mainUse === true;
}

// 메인 행 종류: 사용 장면 > 연출샷 > 그 외(누끼·staged 포함)는 모두 누끼 취급
export function mainRowKind(styleSpec: unknown): 'cutout' | 'scene' | 'use' {
  if (isUseMainSpec(styleSpec)) return 'use';
  if (isSceneMainSpec(styleSpec)) return 'scene';
  return 'cutout';
}

// 이번에 만드는 모드가 교체해야 하는 기존 메인 행만 고른다.
// 누끼만 다시 -> 연출샷·사용 장면은 유지, 연출샷만 다시 -> 누끼·사용 장면은 유지, 둘 다 -> 누끼·연출샷 교체, 사용 장면 -> 사용 장면만 교체.
export function pickMainRowsToReplace<T extends { id: string; style_spec?: unknown }>(rows: T[], mode: MainMode): T[] {
  return rows.filter((r) => {
    const kind = mainRowKind(r.style_spec);
    return kind === 'use' ? wantsUseMain(mode) : kind === 'scene' ? wantsSceneMain(mode) : wantsCutoutMain(mode);
  });
}

// 패키지 라벨(lib/thumbnailPackage.ts packageLabel)은 배지가 켜져 있으면 맨 끝에 ' 배지'가 붙는다.
// 같은 패키지 구성의 연출샷이 배지 유무(both+배지 / scene 단독)에 따라 두 라벨 중 하나로 저장될 수 있어서,
// 연출샷을 교체할 때는 두 변형을 모두 찾는다.
export function packageLabelBadgeVariants(label: string): string[] {
  const base = label.replace(/\s배지$/, '');
  return [base, `${base} 배지`];
}

// 같은 색상에 메인이 둘(누끼·연출샷)일 수 있을 때 누끼 행이 먼저 오도록 정렬 (화면 표시·"기준 행" 선택용)
export function sortMainRowsCutoutFirst<T extends { style_spec?: unknown }>(rows: T[]): T[] {
  const rank = (s: unknown) => (mainRowKind(s) === 'cutout' ? 0 : mainRowKind(s) === 'scene' ? 1 : 2);
  return [...rows].sort((a, b) => rank(a.style_spec) - rank(b.style_spec));
}

// ---------------------------------------------------------------------------
// 사용 장면의 "부품 명세" (상품 한 대 기준 부품 이름·개수). 순수 함수만 둔다 (의존 없음 - 시험·순환 import 방지).
// ---------------------------------------------------------------------------
export interface ProductPart {
  name: string;
  count: number; // 상품 한 대 기준 개수
  certain: boolean; // 사진에서 확실히 센 것만 true (가려져 확신 못 하면 false -> 검사에서 비교하지 않는다)
  position?: string;
  source: 'photo' | 'user'; // 'user' = 사용자 메모/요청에서 온 값
}

export interface PartsSpec {
  category: string;
  summary: string; // 글머리표 외형 명세 (생성 프롬프트용)
  parts: ProductPart[];
  absent: string[]; // 원본에 없는 부품 이름
}

// 사용자가 알려준 "원본의 사실" (예: 칸막이 2개). 이후 모든 재생성·재편집에서 사진에서 읽은 명세보다 우선한다.
export interface PartFact {
  part: string;
  count: number;
}

const MAX_PARTS = 12;
const MAX_FACTS = 20;

const cleanStr = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// 부품 이름 비교용 키 (공백·대소문자 무시)
export function partKey(name: string): string {
  return String(name || '').replace(/\s+/g, '').toLowerCase();
}

function partNameMatches(a: string, b: string): boolean {
  const x = partKey(a);
  const y = partKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  // "칸막이" <-> "칸막이 칸" 같은 표기 차이 (너무 짧은 이름은 포함 비교를 하지 않는다)
  return x.length >= 2 && y.length >= 2 && (x.includes(y) || y.includes(x));
}

// 비전 모델/DB에서 온 값을 안전한 PartsSpec으로 정리한다 (잘못되면 null)
export function normalizePartsSpec(raw: unknown): PartsSpec | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as any;
  const parts: ProductPart[] = [];
  if (Array.isArray(r.parts)) {
    for (const p of r.parts) {
      if (parts.length >= MAX_PARTS) break;
      if (!p || typeof p !== 'object') continue;
      const name = cleanStr(p.name, 30);
      const count = typeof p.count === 'number' ? p.count : Number(p.count);
      if (!name || !Number.isInteger(count) || count < 0 || count > 50) continue;
      const position = cleanStr(p.position, 40);
      parts.push({
        name,
        count,
        certain: p.certain === true,
        ...(position ? { position } : {}),
        source: p.source === 'user' ? 'user' : 'photo',
      });
    }
  }
  const absent = Array.isArray(r.absent)
    ? (r.absent as unknown[]).map((a) => cleanStr(a, 30)).filter(Boolean).slice(0, MAX_PARTS)
    : [];
  const summary = cleanStr(r.summary, 600);
  const category = cleanStr(r.category, 40);
  if (parts.length === 0 && !summary && absent.length === 0) return null;
  return { category, summary, parts, absent };
}

export function normalizeFacts(raw: unknown): PartFact[] {
  if (!Array.isArray(raw)) return [];
  const out: PartFact[] = [];
  for (const f of raw) {
    if (!f || typeof f !== 'object') continue;
    const part = cleanStr((f as any).part, 30);
    const count = typeof (f as any).count === 'number' ? (f as any).count : Number((f as any).count);
    if (!part || !Number.isInteger(count) || count < 0 || count > 50) continue;
    const i = out.findIndex((x) => partKey(x.part) === partKey(part));
    if (i >= 0) out[i] = { part, count }; // 같은 부품은 뒤의 값이 이긴다
    else out.push({ part, count });
  }
  return out.slice(-MAX_FACTS);
}

// 기존 facts에 새 facts를 합친다 (같은 부품은 덮어쓰기, 최대 20개 - 넘치면 오래된 것부터 버린다)
export function mergeFacts(base: PartFact[] | undefined, add: PartFact[] | undefined): PartFact[] {
  return normalizeFacts([...(base || []), ...(add || [])]);
}

// 사진에서 읽은 부품 명세에 사용자 facts를 덮어쓴 "실제로 쓸 명세". facts가 없으면 parts 그대로.
export function effectiveParts(parts: PartsSpec | null | undefined, facts: PartFact[] | undefined): PartsSpec | null {
  const fs = facts || [];
  if (fs.length === 0) return parts ?? null;
  const out: PartsSpec = parts
    ? { ...parts, parts: parts.parts.map((p) => ({ ...p })), absent: [...parts.absent] }
    : { category: '', summary: '', parts: [], absent: [] };
  for (const f of fs) {
    // 정확히 같은 이름을 먼저 찾고, 없을 때만 부분 일치(후보가 정확히 1개일 때만) - "서랍"이 "서랍 손잡이"를 덮어쓰지 않게
    let i = out.parts.findIndex((p) => partKey(p.name) === partKey(f.part));
    if (i < 0) {
      const cands = out.parts.map((p, idx) => (partNameMatches(p.name, f.part) ? idx : -1)).filter((idx) => idx >= 0);
      i = cands.length === 1 ? cands[0] : -1;
    }
    if (i >= 0) out.parts[i] = { ...out.parts[i], count: f.count, certain: true, source: 'user' };
    else out.parts.push({ name: f.part, count: f.count, certain: true, source: 'user' });
    if (f.count > 0) out.absent = out.absent.filter((a) => !partNameMatches(a, f.part));
  }
  return out;
}

// 사용 장면 행의 style_spec (readyCutout/sources는 없다 - 원본 사진만 참고해 장면 전체를 그린다)
export interface UseMainSpec {
  mainUse: true;
  scene: { background: string; props: string; lighting: string; hint?: string };
  productName?: string;
  note?: string;
  // 사용자가 적은 상품 특징 메모 (예: "칸막이 2개") - 사용 장면 생성·검사에 반영
  productNote?: string;
  // 사용자가 알려준 원본의 부품 개수 사실 (수정 요청에서 "칸막이는 원래 2개야"처럼). parts 명세보다 우선
  facts?: PartFact[];
  // 패키지(세트) 사용 장면: 장면에 그려져야 하는 판매 상품 개수 (패키지 구성 수량의 합). 있으면 개수를 검사하고, 못 맞추면 원본 대체 없이 실패 처리한다
  packageUnits?: number;
  // "사람이 착용한 모습" 연출: 사람(얼굴 없이)이 상품을 착용·사용하는 모습을 그리게 허용
  allowBody?: boolean;
  // 말로 수정한 횟수 (많이 쌓이면 상품이 점점 달라질 수 있어 안내)
  editCount?: number;
  // 마지막 생성/수정에서 읽은 부품 명세 (수정 때 같은 명세로 검사하려고 보관)
  parts?: PartsSpec;
}

export function readUseMainSpec(styleSpec: unknown): UseMainSpec | null {
  if (!isUseMainSpec(styleSpec)) return null;
  const s = styleSpec as any;
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const sc = s.scene && typeof s.scene === 'object' ? s.scene : {};
  const hint = str(sc.hint, 400);
  const productName = str(s.productName, 120);
  const note = str(s.note, 800); // "요청 적고 다시 생성"이 note를 읽으므로 반드시 보존
  // 아래 새 필드도 반드시 복사한다 (알려진 키만 복사하는 화이트리스트라 빠지면 저장해도 사라진다)
  const productNote = str(s.productNote, 400);
  const facts = normalizeFacts(s.facts);
  const ec = typeof s.editCount === 'number' ? s.editCount : Number(s.editCount);
  const editCount = Number.isInteger(ec) && ec > 0 ? Math.min(ec, 99) : 0;
  const parts = normalizePartsSpec(s.parts);
  const allowBody = s.allowBody === true;
  const pu = typeof s.packageUnits === 'number' ? s.packageUnits : Number(s.packageUnits);
  const packageUnits = Number.isInteger(pu) && pu >= 2 && pu <= 20 ? pu : 0;
  return {
    mainUse: true,
    scene: { background: str(sc.background, 400), props: str(sc.props, 400), lighting: str(sc.lighting, 400), ...(hint ? { hint } : {}) },
    ...(productName ? { productName } : {}),
    ...(note ? { note } : {}),
    ...(productNote ? { productNote } : {}),
    ...(facts.length > 0 ? { facts } : {}),
    ...(editCount > 0 ? { editCount } : {}),
    ...(packageUnits > 0 ? { packageUnits } : {}),
    ...(allowBody ? { allowBody } : {}),
    ...(parts ? { parts } : {}),
  };
}

// 연출샷 행의 style_spec
export interface SceneMainSpec {
  mainScene: true;
  scene: { background: string; props: string; lighting: string; hint?: string };
  productName?: string;
  note?: string;
  // 입력 사진이 이미 흰 배경에 상품만 있는 합성본(패키지 합성)이면 true - 누끼를 다시 따지 않고 그대로 쓴다
  readyCutout?: boolean;
  // 패키지만 만들 때 올린 원본 사진 목록 ("이전에 올린 사진" 목록에서 다시 쓰기 위해)
  sources?: { color: string; url: string }[];
}

export function readSceneMainSpec(styleSpec: unknown): SceneMainSpec | null {
  if (!isSceneMainSpec(styleSpec)) return null;
  const s = styleSpec as any;
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const sc = s.scene && typeof s.scene === 'object' ? s.scene : {};
  const hint = str(sc.hint, 400);
  const productName = str(s.productName, 120);
  const note = str(s.note, 800);
  // 새 필드는 화이트리스트에서 버려지지 않게 보존한다 (readyCutout이 사라지면 합성본이 AI 크롭 파이프라인을 타 상품이 망가진다)
  const readyCutout = s.readyCutout === true;
  const sources = Array.isArray(s.sources)
    ? (s.sources as unknown[])
        .filter((x): x is { color: string; url: string } => !!x && typeof (x as any).color === 'string' && typeof (x as any).url === 'string' && !!(x as any).url)
        .map((x) => ({ color: x.color, url: x.url }))
    : [];
  return {
    mainScene: true,
    scene: { background: str(sc.background, 400), props: str(sc.props, 400), lighting: str(sc.lighting, 400), ...(hint ? { hint } : {}) },
    ...(productName ? { productName } : {}),
    ...(note ? { note } : {}),
    ...(readyCutout ? { readyCutout: true } : {}),
    ...(sources.length > 0 ? { sources } : {}),
  };
}
