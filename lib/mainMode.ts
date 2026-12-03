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

// 사용 장면 행의 style_spec (readyCutout/sources는 없다 - 원본 사진만 참고해 장면 전체를 그린다)
export interface UseMainSpec {
  mainUse: true;
  scene: { background: string; props: string; lighting: string; hint?: string };
  productName?: string;
  note?: string;
}

export function readUseMainSpec(styleSpec: unknown): UseMainSpec | null {
  if (!isUseMainSpec(styleSpec)) return null;
  const s = styleSpec as any;
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const sc = s.scene && typeof s.scene === 'object' ? s.scene : {};
  const hint = str(sc.hint, 400);
  const productName = str(s.productName, 120);
  const note = str(s.note, 800); // "요청 적고 다시 생성"이 note를 읽으므로 반드시 보존
  return {
    mainUse: true,
    scene: { background: str(sc.background, 400), props: str(sc.props, 400), lighting: str(sc.lighting, 400), ...(hint ? { hint } : {}) },
    ...(productName ? { productName } : {}),
    ...(note ? { note } : {}),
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
