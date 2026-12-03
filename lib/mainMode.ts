// 썸네일 대표(메인) 이미지 종류: 누끼(흰 배경, 광고용, 기본) / 연출샷(일반 판매용) / 둘 다.
// 연출샷 행은 thumbnail_images.style_spec에 { mainScene: true, ... }로 표시한다 (shot 키는 쓰지 않는다 - 추가 이미지 경로와 섞이기 때문).

export type MainMode = 'cutout' | 'scene' | 'both';

export const MAIN_MODES: readonly MainMode[] = ['cutout', 'scene', 'both'];

// 없거나 잘못된 값은 항상 누끼(기본)
export function parseMainMode(raw: unknown): MainMode {
  return raw === 'scene' || raw === 'both' ? raw : 'cutout';
}

export function wantsCutoutMain(mode: MainMode): boolean {
  return mode === 'cutout' || mode === 'both';
}

export function wantsSceneMain(mode: MainMode): boolean {
  return mode === 'scene' || mode === 'both';
}

export function isSceneMainSpec(styleSpec: unknown): boolean {
  return !!styleSpec && typeof styleSpec === 'object' && (styleSpec as any).mainScene === true;
}

// 이번에 만드는 모드가 교체해야 하는 기존 메인 행만 고른다.
// 누끼만 다시 -> 연출샷은 유지, 연출샷만 다시 -> 누끼는 유지, 둘 다 -> 둘 다 교체.
export function pickMainRowsToReplace<T extends { id: string; style_spec?: unknown }>(rows: T[], mode: MainMode): T[] {
  return rows.filter((r) => (isSceneMainSpec(r.style_spec) ? wantsSceneMain(mode) : wantsCutoutMain(mode)));
}

// 같은 색상에 메인이 둘(누끼·연출샷)일 수 있을 때 누끼 행이 먼저 오도록 정렬 (화면 표시·"기준 행" 선택용)
export function sortMainRowsCutoutFirst<T extends { style_spec?: unknown }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => Number(isSceneMainSpec(a.style_spec)) - Number(isSceneMainSpec(b.style_spec)));
}

// 연출샷 행의 style_spec
export interface SceneMainSpec {
  mainScene: true;
  scene: { background: string; props: string; lighting: string; hint?: string };
  productName?: string;
  note?: string;
}

export function readSceneMainSpec(styleSpec: unknown): SceneMainSpec | null {
  if (!isSceneMainSpec(styleSpec)) return null;
  const s = styleSpec as any;
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const sc = s.scene && typeof s.scene === 'object' ? s.scene : {};
  const hint = str(sc.hint, 400);
  const productName = str(s.productName, 120);
  const note = str(s.note, 800);
  return {
    mainScene: true,
    scene: { background: str(sc.background, 400), props: str(sc.props, 400), lighting: str(sc.lighting, 400), ...(hint ? { hint } : {}) },
    ...(productName ? { productName } : {}),
    ...(note ? { note } : {}),
  };
}
