'use server';

import { createHash, randomUUID } from 'crypto';
import { revalidatePath } from 'next/cache';
import { archiveOutput, swapWithPrevious } from '@/lib/imageHistory';
import { createClient } from '@/lib/supabase/server';
import {
  generateThumbnailImageDetailed,
  generateMainSubjectThumbnail,
  conformMainImage,
  applyThumbnailEffect,
  isImageVisuallyUnchanged,
  duplicateImageStrip,
  enforceThumbnailSize,
  fetchImageFromUrl,
  fetchTopSellerReferenceImages,
  describeProductAppearance,
  describeProductParts,
  generatePackageThumbnailDetailed,
  describeCutProblems,
  generateStagedMainImage,
  describeStagedMain,
  type ThumbnailPosition,
} from '@/lib/imageProcessing';
import {
  parseMainMode,
  wantsCutoutMain,
  wantsSceneMain,
  wantsUseMain,
  pickMainRowsToReplace,
  packageLabelBadgeVariants,
  readSceneMainSpec,
  readUseMainSpec,
  isSceneMainSpec,
  isUseMainSpec,
  mainRowKind,
  type SceneMainSpec,
  type UseMainSpec,
} from '@/lib/mainMode';
import { parsePackages, packageLabel, sameColor } from '@/lib/thumbnailPackage';
import { placeCountBadge } from '@/lib/packageCompose';
import { parseBadgeEdit, parsePackageLabel, readBadgeSpec, type BadgeSpec } from '@/lib/badgeEdit';
import { generateThumbnailCopies, sanitizeThumbnailCopy } from '@/lib/ai';
import { verifyProductMatch } from '@/lib/outputVerifier';
import {
  learnStyleBrief,
  learnStyleBriefFromReferences,
  normalizeStyleBrief,
  MAX_REFERENCE_IMAGES,
  generateStyledAdditionalImage,
  generateSceneMainImage,
  generateUseSceneMainImage,
  classifyUseEdit,
  editUseSceneImage,
  runUseSceneEdit,
  STYLE_BRIEF_TTL_MS,
  DEFAULT_STYLE_BRIEF,
  type StyleBrief,
  type StyleShot,
  type StyleAnalysisInfo,
  type ShotCopyText,
} from '@/lib/styledThumbnail';

// 상세페이지 제작과 같은 storage 버킷(detail-images)을 재사용한다 -
// 새 버킷을 새로 만들 필요 없음.
const BUCKET = 'detail-images';
const PATH = '/dashboard/sales/thumbnails';

function extFromContentType(contentType: string): string {
  if (contentType.includes('png')) return 'png';
  if (contentType.includes('webp')) return 'webp';
  return 'jpg';
}

export async function createProject(
  title: string,
  category?: string
): Promise<{ error: string } | { success: true; id: string }> {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { data, error } = await supabase
    .from('thumbnail_projects')
    .insert({ title: title.trim() || null, category: category?.trim() || null, author_email: user?.email })
    .select('id')
    .single();

  if (error || !data) return { error: error?.message || '프로젝트 생성에 실패했어요.' };
  revalidatePath(PATH);
  return { success: true, id: (data as { id: string }).id };
}

// 프로젝트 생성 후에도 "요즘 잘 팔리는 상품 참고" 카테고리를 나중에
// 설정/수정할 수 있게 - 처음에 안 적었다고 다시 만들 필요 없게 한다.
export async function updateProjectCategory(id: string, category: string) {
  const supabase = createClient();
  const { error } = await supabase
    .from('thumbnail_projects')
    .update({ category: category.trim() || null })
    .eq('id', id);
  if (error) console.error('[thumbnails] updateProjectCategory 실패:', error.message);
  revalidatePath(PATH);
}

export async function deleteProject(id: string) {
  const supabase = createClient();
  const { error } = await supabase.from('thumbnail_projects').delete().eq('id', id);
  if (error) console.error('[thumbnails] deleteProject 실패:', error.message);
  revalidatePath(PATH);
}

// 이미지 하나(메인 또는 추가) 추가 - 누끼+흰배경 배치+(선택)효과까지
// 즉시 실행한다. 메인 썸네일은 슬롯이 하나뿐이라, 새로 추가하면 기존
// 메인은 교체(삭제 후 새로 추가)한다.
export async function addThumbnailImage(
  projectId: string,
  kind: 'main' | 'additional',
  position: number,
  formData: FormData
): Promise<{ error: string } | { success: true; url: string }> {
  const supabase = createClient();
  const file = formData.get('image') as File | null;
  const imageUrl = String(formData.get('imageUrl') || '').trim();
  // 이전에 올려 저장돼 있는 사진을 골랐으면 그 행의 id (새로 올리지 않고 재사용)
  const savedPhotoId = String(formData.get('savedPhotoId') || '').trim();
  if ((!file || file.size === 0) && !imageUrl && !savedPhotoId) {
    return { error: '이미지를 첨부하거나 이미지 URL을 입력해주세요.' };
  }

  const productPosition = (String(formData.get('productPosition') || 'center') as ThumbnailPosition) || 'center';
  const effectPrompt = String(formData.get('effectPrompt') || '').trim();
  // 패션·잡화 연출컷 유지 메인 (kind==='main'일 때만 의미 있음)
  const staged = kind === 'main' && formData.get('mainStyle') === 'staged';

  // 사진부터 확보한다 - 메인을 교체할 때 기존 메인 행을 지우는데, 고른 저장 사진이 바로 그 행의
  // 사진일 수 있어서 지우기 전에 받아둬야 한다(받기에 실패하면 기존 메인도 그대로 남는다).
  let buffer: Buffer;
  let mimeType: string;
  if (file && file.size > 0) {
    buffer = Buffer.from(await file.arrayBuffer());
    mimeType = file.type || 'image/jpeg';
  } else if (savedPhotoId) {
    const saved = (await loadSavedPhotoSources(supabase, [savedPhotoId])).get(savedPhotoId);
    if (!saved) return { error: '저장된 사진을 불러오지 못했어요 (삭제됐거나 저장소에 접속하지 못했어요). 사진을 다시 골라주세요.' };
    buffer = saved.buffer;
    mimeType = saved.mimeType;
  } else {
    try {
      const fetched = await fetchImageFromUrl(imageUrl);
      buffer = fetched.buffer;
      mimeType = fetched.mimeType;
    } catch (e: any) {
      return { error: e?.message || String(e) };
    }
  }

  if (kind === 'main') {
    await supabase.from('thumbnail_images').delete().eq('project_id', projectId).eq('kind', 'main');
  }
  const imageId = randomUUID();
  const inputPath = `thumbnails/${projectId}/${imageId}-input.${extFromContentType(mimeType)}`;
  const { error: upErr } = await supabase.storage.from(BUCKET).upload(inputPath, buffer, {
    contentType: mimeType,
    upsert: true,
  });
  if (upErr) return { error: upErr.message };
  const inputImageUrl = supabase.storage.from(BUCKET).getPublicUrl(inputPath).data.publicUrl;

  const insertErr = await insertImageRow(supabase, {
    id: imageId,
    project_id: projectId,
    kind,
    position,
    input_image_url: inputImageUrl,
    product_position: productPosition,
    effect_prompt: effectPrompt || null,
  }, staged);
  if (insertErr) return { error: insertErr };

  return runGeneration(supabase, imageId, projectId, { buffer, mimeType }, productPosition, effectPrompt, kind === 'main', staged);
}

// 원본 사진을 저장소에 올리고 주소를 돌려준다 (경로는 행 id 기반이라 다른 이미지와 겹치지 않는다)
async function uploadInputPhoto(
  supabase: ReturnType<typeof createClient>,
  projectId: string,
  source: { buffer: Buffer; mimeType: string },
  id: string
): Promise<{ error: string } | { url: string }> {
  const inputPath = `thumbnails/${projectId}/${id}-input.${extFromContentType(source.mimeType)}`;
  const { error: upErr } = await supabase.storage.from(BUCKET).upload(inputPath, source.buffer, {
    contentType: source.mimeType,
    upsert: true,
  });
  if (upErr) return { error: upErr.message };
  return { url: supabase.storage.from(BUCKET).getPublicUrl(inputPath).data.publicUrl };
}

// 메인/추가 이미지 하나를 업로드→DB 등록→생성까지 묶어서 처리 - 일괄
// 생성에서 사진마다(합성 변형이든, 실제 서로 다른 사진이든) 반복되는
// 동일한 절차라 공용으로 뺐다.
async function insertAndGenerateImage(
  supabase: ReturnType<typeof createClient>,
  projectId: string,
  kind: 'main' | 'additional',
  position: number,
  source: { buffer: Buffer; mimeType: string },
  productPosition: ThumbnailPosition,
  effectPrompt: string,
  colorLabel: string | null = null,
  staged = false,
  sharedInputUrl: string | null = null // 이미 올려 둔 원본 사진 주소가 있으면 다시 올리지 않고 같이 쓴다("둘 다" 메인)
): Promise<{ error: string } | { success: true; url: string; warning?: string }> {
  const imageId = randomUUID();
  let inputImageUrl = sharedInputUrl;
  if (!inputImageUrl) {
    const up = await uploadInputPhoto(supabase, projectId, source, imageId);
    if ('error' in up) return up;
    inputImageUrl = up.url;
  }

  const insertErr = await insertImageRow(supabase, {
    id: imageId,
    project_id: projectId,
    kind,
    position,
    input_image_url: inputImageUrl,
    product_position: productPosition,
    effect_prompt: effectPrompt || null,
    color_label: colorLabel,
  }, staged && kind === 'main');
  if (insertErr) return { error: insertErr };

  return runGeneration(supabase, imageId, projectId, source, productPosition, effectPrompt, kind === 'main', staged && kind === 'main');
}

// 이미지 행 저장. 연출컷 유지(staged)면 style_spec에 표시해 두어 "다시 만들기/수정" 때도 같은 방식을 쓴다.
// style_spec 컬럼이 아직 없으면 표시만 빼고 저장한다(이미지는 만들어지고, 다시 만들 때는 흰 배경 방식으로 돌아간다).
async function insertImageRow(
  supabase: ReturnType<typeof createClient>,
  row: Record<string, any>,
  staged: boolean
): Promise<string | null> {
  const { error } = await supabase.from('thumbnail_images').insert(staged ? { ...row, style_spec: { staged: true } } : row);
  if (!error) return null;
  if (staged && /style_spec|schema cache|column/i.test(error.message)) {
    const { error: e2 } = await supabase.from('thumbnail_images').insert(row);
    return e2 ? e2.message : null;
  }
  return error.message;
}

// ---------------------------------------------------------------------------
// 인기상품 스타일 학습 기반 추가 이미지
// ---------------------------------------------------------------------------
// 카테고리의 쿠팡 인기상품을 분석한 "스타일"을 카테고리별로 저장해두고(14일
// 재사용) 추가 이미지를 만들 때 쓴다. 저장 테이블이 아직 없어도 학습/생성은
// 그대로 되고(저장만 못 함), 저장 실패 사유는 호출한 쪽에 알려준다.
interface StyledSpec {
  shot: StyleShot;
  copy: ShotCopyText | null;
  brief: Pick<StyleBrief, 'background' | 'props' | 'lighting'>;
  note?: string; // 상품 특징 메모/수정 요청 (다시 만들 때도 같이 적용)
  productName?: string;
  fromPackage?: boolean; // 입력 사진이 패키지 합성 이미지(흰 배경에 상품만)
  // false면 "실사 합성"(배경만 AI가 그리고 실제 상품 사진을 그 위에 붙이는 방식) 대신
  // AI가 상품까지 통째로 그린다 - 장면 프롬프트를 직접 입력했을 때 쓴다. 실사 합성은
  // 상품이 놓일 자리를 비워서 그리므로 "신발장에 신발을 올려달라"처럼 소품이 상품
  // 위/안에 놓이는 연출은 표현할 수 없기 때문(비워둔 자리를 실제 상품 사진이 그대로
  // 덮어써서, 그 자리에 그려 넣은 소품이 가려져 버림).
  composite?: boolean;
}

async function getOrLearnBrief(
  supabase: ReturnType<typeof createClient>,
  category: string,
  force = false
): Promise<{ brief: StyleBrief; sourceCount: number; fromCache: boolean; saveWarning: string | null }> {
  const key = category.trim();
  if (!force) {
    const { data, error } = await supabase
      .from('category_style_briefs')
      .select('brief, source_count, learned_at')
      .eq('category', key)
      .maybeSingle();
    if (!error && data?.brief && Date.now() - new Date(data.learned_at).getTime() < STYLE_BRIEF_TTL_MS) {
      return { brief: data.brief as StyleBrief, sourceCount: data.source_count || 0, fromCache: true, saveWarning: null };
    }
  }

  const learned = await learnStyleBrief(key);
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const { error: saveErr } = await supabase.from('category_style_briefs').upsert(
    {
      category: key,
      brief: learned.brief,
      source_count: learned.sourceCount,
      learned_at: new Date().toISOString(),
      author_email: user?.email ?? null,
    },
    { onConflict: 'category' }
  );
  return { ...learned, fromCache: false, saveWarning: saveErr ? saveErr.message : null };
}

// 화면의 "스타일 다시 학습" 버튼 - 저장된 걸 무시하고 지금 인기상품으로 새로 학습한다.
export async function relearnStyle(
  projectId: string
): Promise<
  | { error: string }
  | { success: true; sourceCount: number; analysis: StyleAnalysisInfo | null; warning: string | null }
> {
  const supabase = createClient();
  const { data: project } = await supabase
    .from('thumbnail_projects')
    .select('category')
    .eq('id', projectId)
    .maybeSingle();
  if (!project?.category) return { error: '카테고리를 먼저 설정해주세요.' };
  try {
    const r = await getOrLearnBrief(supabase, project.category, true);
    revalidatePath(PATH);
    return {
      success: true,
      sourceCount: r.sourceCount,
      analysis: r.brief.analysis ?? null,
      warning: r.saveWarning
        ? `스타일은 분석했지만 저장하지 못했어요(${r.saveWarning}). supabase/thumbnail_style_learning.sql을 실행해주세요.`
        : null,
    };
  } catch (e: any) {
    return { error: e?.message || String(e) };
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      for (;;) {
        const i = next++;
        if (i >= items.length) return;
        results[i] = await fn(items[i], i);
      }
    })
  );
  return results;
}

async function runStyledGeneration(
  supabase: ReturnType<typeof createClient>,
  imageId: string,
  projectId: string,
  productImage: { buffer: Buffer; mimeType: string },
  spec: StyledSpec,
  appearanceSpec?: string | null
): Promise<{ error: string } | { success: true; url: string }> {
  try {
    const generated = await generateStyledAdditionalImage({
      productImage,
      brief: spec.brief,
      shot: spec.shot,
      copy: spec.copy,
      appearanceSpec,
      note: spec.note,
      productName: spec.productName,
      readyCutout: !!spec.fromPackage,
      composite: spec.composite,
    });
    const outPath = `thumbnails/${projectId}/${imageId}-output.jpg`;
    await archiveOutput(supabase, BUCKET, outPath);
    const { error: upErr } = await supabase.storage.from(BUCKET).upload(outPath, await enforceThumbnailSize(generated), {
      contentType: 'image/jpeg',
      upsert: true,
    });
    if (upErr) throw new Error(upErr.message);
    const outputUrl = supabase.storage.from(BUCKET).getPublicUrl(outPath).data.publicUrl + `?v=${Date.now()}`;

    const { error: updateErr } = await supabase
      .from('thumbnail_images')
      .update({ output_image_url: outputUrl, error: null })
      .eq('id', imageId);
    if (updateErr) return { error: updateErr.message };
    revalidatePath(PATH);
    return { success: true, url: outputUrl };
  } catch (e: any) {
    const message = e?.message || String(e);
    await supabase.from('thumbnail_images').update({ error: message }).eq('id', imageId);
    revalidatePath(PATH);
    return { error: message };
  }
}

async function insertAndGenerateStyled(
  supabase: ReturnType<typeof createClient>,
  projectId: string,
  position: number,
  source: { buffer: Buffer; mimeType: string },
  spec: StyledSpec,
  colorLabel: string | null,
  appearanceSpec: string | null
): Promise<{ error: string } | { success: true; url: string }> {
  const imageId = randomUUID();
  const inputPath = `thumbnails/${projectId}/${imageId}-input.${extFromContentType(source.mimeType)}`;
  const { error: upErr } = await supabase.storage.from(BUCKET).upload(inputPath, source.buffer, {
    contentType: source.mimeType,
    upsert: true,
  });
  if (upErr) return { error: upErr.message };
  const inputImageUrl = supabase.storage.from(BUCKET).getPublicUrl(inputPath).data.publicUrl;

  const row = {
    id: imageId,
    project_id: projectId,
    kind: 'additional',
    position,
    input_image_url: inputImageUrl,
    product_position: 'center',
    effect_prompt: null,
    color_label: colorLabel,
    style_spec: spec,
  };
  let { error: insertErr } = await supabase.from('thumbnail_images').insert(row);
  if (insertErr && /style_spec|schema cache|column/i.test(insertErr.message)) {
    // style_spec 컬럼 마이그레이션 전이면 그 컬럼만 빼고 저장한다 (이미지는 생성되지만
    // 실패했을 때 같은 컷으로 "다시 생성"은 못 함)
    const { style_spec: _omit, ...legacyRow } = row;
    ({ error: insertErr } = await supabase.from('thumbnail_images').insert(legacyRow));
  }
  if (insertErr) return { error: insertErr.message };

  return runStyledGeneration(supabase, imageId, projectId, source, spec, appearanceSpec);
}

// 대표(메인) 연출샷: 상품은 원본 사진에서 딴 누끼 그대로, AI는 배경만 만든다 (글자·배지 없음).
// 실패해도 누끼로 대신 만들거나 AI가 상품을 다시 그리게 하지 않고, 행에 한국어 오류를 남겨 "다시 생성"할 수 있게 한다.
async function runSceneMainGeneration(
  supabase: ReturnType<typeof createClient>,
  imageId: string,
  projectId: string,
  productImage: { buffer: Buffer; mimeType: string },
  spec: SceneMainSpec
): Promise<{ error: string } | { success: true; url: string }> {
  try {
    let generated: Buffer;
    try {
      generated = await generateSceneMainImage({
        productImage,
        brief: spec.scene,
        productName: spec.productName,
        hint: [spec.scene.hint, spec.note].filter(Boolean).join('\n') || null,
        readyCutout: spec.readyCutout === true,
      });
    } catch (e: any) {
      const m = String(e?.message || e);
      // 영어 시스템 오류(네트워크 등)는 한국어 안내를 붙인다
      throw new Error(/[가-힣]/.test(m) ? m : `연출샷 배경을 만들지 못했어요 (${m}). 잠시 후 다시 생성해주세요.`);
    }
    const outPath = `thumbnails/${projectId}/${imageId}-output.jpg`;
    await archiveOutput(supabase, BUCKET, outPath);
    const { error: upErr } = await supabase.storage.from(BUCKET).upload(outPath, await enforceThumbnailSize(generated), {
      contentType: 'image/jpeg',
      upsert: true,
    });
    if (upErr) throw new Error(`연출샷을 저장하지 못했어요 (${upErr.message})`);
    const outputUrl = supabase.storage.from(BUCKET).getPublicUrl(outPath).data.publicUrl + `?v=${Date.now()}`;

    const { error: updateErr } = await supabase
      .from('thumbnail_images')
      .update({ output_image_url: outputUrl, error: null })
      .eq('id', imageId);
    // throw해서 아래 catch가 행의 error 컬럼에 기록하게 한다 (카드에 오류와 "다시 생성"이 보이도록)
    if (updateErr) throw new Error(`연출샷을 저장하지 못했어요 (${updateErr.message})`);
    revalidatePath(PATH);
    return { success: true, url: outputUrl };
  } catch (e: any) {
    const message = e?.message || String(e);
    await supabase.from('thumbnail_images').update({ error: message }).eq('id', imageId);
    revalidatePath(PATH);
    return { error: message };
  }
}

async function insertAndGenerateSceneMain(
  supabase: ReturnType<typeof createClient>,
  projectId: string,
  source: { buffer: Buffer; mimeType: string },
  spec: SceneMainSpec,
  colorLabel: string | null,
  sharedInputUrl: string | null = null
): Promise<{ error: string } | { success: true; url: string }> {
  const imageId = randomUUID();
  let inputImageUrl = sharedInputUrl;
  if (!inputImageUrl) {
    const up = await uploadInputPhoto(supabase, projectId, source, imageId);
    if ('error' in up) return up;
    inputImageUrl = up.url;
  }
  // 연출샷 표시(style_spec)를 저장하지 못하면 누끼 행처럼 보이게 되어 다시 생성·삭제 규칙이 틀어지므로, 조용히 넘어가지 않고 오류로 알린다
  const { error: insertErr } = await supabase.from('thumbnail_images').insert({
    id: imageId,
    project_id: projectId,
    kind: 'main',
    position: 0,
    input_image_url: inputImageUrl,
    product_position: 'center',
    effect_prompt: null,
    color_label: colorLabel,
    style_spec: spec,
  });
  if (insertErr) {
    return {
      error: /style_spec|schema cache|column/i.test(insertErr.message)
        ? '연출샷 정보를 저장하지 못했어요 (DB에 style_spec 컬럼이 없어요). 관리자에게 알려주세요.'
        : `연출샷을 저장하지 못했어요: ${insertErr.message}`,
    };
  }
  return runSceneMainGeneration(supabase, imageId, projectId, source, spec);
}

// 대표(메인) 사용 장면: AI가 원본 사진을 참고해 상품 여러 개 + 일반 소품까지 포함한 장면 전체를 그린다.
// 상품도 AI가 다시 그리므로 원본과 대조 검증하고, 2번 다 다르면 원본 사진 크롭으로 대체한 뒤 카드에 경고(error 컬럼)를 남긴다.
// 첫 생성 자체가 실패하면 누끼 등으로 대신 만들지 않고 행에 한국어 오류를 남겨 "다시 생성"할 수 있게 한다.
async function runUseMainGeneration(
  supabase: ReturnType<typeof createClient>,
  imageId: string,
  projectId: string,
  productImage: { buffer: Buffer; mimeType: string },
  spec: UseMainSpec,
  deadlineAt?: number
): Promise<{ error: string } | { success: true; url: string; warning?: string }> {
  try {
    let result: Awaited<ReturnType<typeof generateUseSceneMainImage>>;
    try {
      result = await generateUseSceneMainImage({
        productImage,
        brief: spec.scene,
        productName: spec.productName,
        // 장면 설명(hint)과 사용자가 덧붙인 수정 요청(note)을 함께 장면 지시로 쓴다
        // 각각 따로 자른다(note는 누적되므로 최신 요청이 남게 뒤에서 자름) - 합쳐서 한 번에 자르면 새 요청이 잘린다
        hint: [(spec.scene.hint || '').slice(0, 300), (spec.note || '').slice(-300)].filter((s) => s.trim()).join('\n') || null,
        // 상품 특징 메모와 사용자가 알려준 부품 개수(facts)도 생성·검사에 반영한다 (예: "칸막이 2개")
        productNote: spec.productNote || null,
        allowBody: spec.allowBody === true,
        facts: spec.facts,
        deadlineAt,
        // 패키지(세트) 사용 장면이면 그려진 상품 개수를 구성 수량과 맞춘다 (못 맞추면 원본 대체 없이 오류)
        packageUnits: spec.packageUnits,
      });
    } catch (e: any) {
      const m = String(e?.message || e);
      // 영어 시스템 오류(네트워크 등)는 한국어 안내를 붙인다
      throw new Error(/[가-힣]/.test(m) ? m : `사용 장면을 만들지 못했어요 (${m}). 잠시 후 다시 생성해주세요.`);
    }
    let warning: string | undefined;
    if (result.result === 'fallback') {
      // 부품 개수 불일치 사유("칸막이가 3개로 그려졌어요 (원본은 2개)")가 있으면 맨 앞에 구체적으로 알린다
      const partIssue = result.issues.find((i) => /개로 그려졌어요 \(원본은 /.test(i));
      if (partIssue) {
        warning = `⚠ AI가 여러 번 그렸지만 ${partIssue} 원본 사진을 상품 중심으로 잘라 썼어요. 사진 속 글자·로고는 지우지 못해요. 말로 수정하거나 '원본 기준으로 다시 만들기'를 써보세요.`;
      } else {
        const why = result.issues.length > 0 ? ` (${result.issues.slice(0, 2).join(' / ')})` : '';
        warning = `⚠ AI 결과가 원본과 다르거나 글자·로고가 보여서${why} 원본 사진을 상품 중심으로 잘라 썼어요. 사진 속 글자·로고는 지우지 못해요. 말로 수정하거나 '원본 기준으로 다시 만들기'를 써보세요.`;
      }
    } else if (result.result === 'skipped') {
      warning = '⚠ 원본과 같은 상품인지 자동 검사를 하지 못했어요. 원본 사진과 꼭 비교해 확인해주세요.';
    }
    const outPath = `thumbnails/${projectId}/${imageId}-output.jpg`;
    await archiveOutput(supabase, BUCKET, outPath);
    const { error: upErr } = await supabase.storage.from(BUCKET).upload(outPath, await enforceThumbnailSize(result.buffer), {
      contentType: 'image/jpeg',
      upsert: true,
    });
    if (upErr) throw new Error(`사용 장면을 저장하지 못했어요 (${upErr.message})`);
    const outputUrl = supabase.storage.from(BUCKET).getPublicUrl(outPath).data.publicUrl + `?v=${Date.now()}`;

    // 사진에서 읽은 부품 명세를 행에 보관한다 (말로 수정할 때 같은 명세로 검사하려고). 못 읽었으면 style_spec은 건드리지 않는다.
    const { error: updateErr } = await supabase
      .from('thumbnail_images')
      .update({
        output_image_url: outputUrl,
        error: warning || null,
        ...(result.parts ? { style_spec: { ...spec, parts: result.parts } } : {}),
      })
      .eq('id', imageId);
    if (updateErr) throw new Error(`사용 장면을 저장하지 못했어요 (${updateErr.message})`);
    revalidatePath(PATH);
    return { success: true, url: outputUrl, ...(warning ? { warning } : {}) };
  } catch (e: any) {
    const message = e?.message || String(e);
    await supabase.from('thumbnail_images').update({ error: message }).eq('id', imageId);
    revalidatePath(PATH);
    return { error: message };
  }
}

async function insertAndGenerateUseMain(
  supabase: ReturnType<typeof createClient>,
  projectId: string,
  source: { buffer: Buffer; mimeType: string },
  spec: UseMainSpec,
  colorLabel: string | null,
  sharedInputUrl: string | null = null,
  deadlineAt?: number
): Promise<{ error: string } | { success: true; url: string; warning?: string }> {
  const imageId = randomUUID();
  let inputImageUrl = sharedInputUrl;
  if (!inputImageUrl) {
    const up = await uploadInputPhoto(supabase, projectId, source, imageId);
    if ('error' in up) return up;
    inputImageUrl = up.url;
  }
  // 사용 장면 표시(style_spec)를 저장하지 못하면 누끼 행처럼 보이게 되어 다시 생성·삭제 규칙이 틀어지므로, 조용히 넘어가지 않고 오류로 알린다
  const { error: insertErr } = await supabase.from('thumbnail_images').insert({
    id: imageId,
    project_id: projectId,
    kind: 'main',
    position: 0,
    input_image_url: inputImageUrl,
    product_position: 'center',
    effect_prompt: null,
    color_label: colorLabel,
    style_spec: spec,
  });
  if (insertErr) {
    return {
      error: /style_spec|schema cache|column/i.test(insertErr.message)
        ? '사용 장면 정보를 저장하지 못했어요 (DB에 style_spec 컬럼이 없어요). 관리자에게 알려주세요.'
        : `사용 장면을 저장하지 못했어요: ${insertErr.message}`,
    };
  }
  return runUseMainGeneration(supabase, imageId, projectId, source, spec, deadlineAt);
}

// ---------------------------------------------------------------------------
// 일괄 생성: 색상(묶음)마다 메인 1장 + 추가 이미지 N장
// ---------------------------------------------------------------------------
interface BatchSource {
  buffer: Buffer;
  mimeType: string;
}

interface StyledJob {
  label: string | null;
  position: number;
  source: BatchSource;
  appearanceSpec: string | null;
  spec: StyledSpec;
}

const MAX_ADDITIONAL = 8;
// 서버 실행 제한(280초) 안에 응답이 끝나도록, 이 시간이 지나면 아직 시작하지 않은 추가
// 이미지는 건너뛴다. 건너뛴 만큼은 화면에 안내하고(행도 만들지 않음) 다시 시도하게 한다.
const BATCH_DEADLINE_MS = 235_000;
// 사용 장면(메인)은 생성+검사+재생성이 한 색상에 최대 수 분까지 걸릴 수 있어서, 이 시간이 지나면 시작하지 않고
// (USE_START_DEADLINE_MS), 두 번째 생성은 이 시각(USE_RETRY_DEADLINE_MS)을 넘기면 하지 않고 원본 크롭으로 대체한다.
// (아래 값은 실측이 아닌 추정: 부품 명세 ~10초 + 후보 2장 동시 생성·검사 ~60초(생성 1회 제한 90초) + 재생성·검사 ~60초 + 원본 크롭 대체·업로드 ~20초가
//  280초 안에 들도록 보수적으로 잡았다. 후보 2장은 동시에 만들어 한 색상 시간은 1장일 때와 비슷하지만, 색상끼리는 순서대로 처리한다 - 아래 mapLimit 참고)
const USE_START_DEADLINE_MS = 130_000;
const USE_RETRY_DEADLINE_MS = 150_000; // 이 시각 뒤에는 재생성하지 않고 원본 크롭으로 대체 (재생성 최대 90초 + 검사·대체·업로드가 280초 안에 들도록)
const USE_EDIT_MAX_CHARS = 300; // 사용 장면 말로 수정 요청 길이 제한(서버)

// 한 색상 묶음의 컷별 한국어 문구와 원본 사진별 외형 명세를 준비해서, 만들 이미지
// 작업 목록을 돌려준다. 컷은 스타일의 컷 목록을 순서대로(모자라면 반복), 원본
// 사진은 그 색상의 사진이 여러 장이면 돌려가며 쓴다.
async function prepareStyledGroup(args: {
  productName: string;
  category: string;
  brief: StyleBrief;
  sources: BatchSource[];
  count: number;
  label: string | null;
  startIndex: number;
  note?: string;
  fromPackage?: boolean;
  // 사용자가 장면을 직접 입력했으면, 학습된/기본 컷을 쓰지 않고 이 장면으로만 만든다
  // ("추가 이미지에다가 프롬프트를 내가 입력할 수 있어야해"라는 요청으로 추가).
  customPrompt?: string;
}): Promise<{ jobs: StyledJob[]; copyMissing: boolean }> {
  const { brief, sources, count } = args;
  if (count <= 0) return { jobs: [], copyMissing: false };
  const customPrompt = (args.customPrompt || '').trim();
  const shots: StyleShot[] = customPrompt
    ? Array.from({ length: count }, (_, i) => ({
        id: `custom${i + 1}`,
        title: '직접 입력한 장면',
        scene: customPrompt,
        textPosition: i % 2 === 0 ? 'bottom' : 'top',
        layout: 'caption',
      }))
    : Array.from({ length: count }, (_, i) => brief.shots[i % brief.shots.length]);

  // 컷별 한국어 문구 (실패하면 문구 없이 이미지만 만든다) - 같은 id(컷)는 한 번만 요청한다
  const copyByShot = new Map<string, ShotCopyText>();
  const uniqueShots = Array.from(new Map(shots.map((s) => [s.id, s])).values());
  try {
    const copies = await generateThumbnailCopies({
      productName: args.productName,
      category: args.category,
      sellingPoints: brief.sellingPoints,
      shots: uniqueShots.map((s) => ({ id: s.id, title: s.title, layout: s.layout || 'caption' })),
    });
    for (const c of copies) {
      const shot = uniqueShots.find((s) => s.id === c.shotId);
      // 헤드라인이 비었거나 금지어면 문구 없는 이미지로 둔다. 컷 이름(내부용)을 대신 쓰면
      // "위에서 내려다본 컷" 같은 말이 고객용 이미지에 그대로 찍힌다.
      if (shot) copyByShot.set(shot.id, sanitizeThumbnailCopy(c, ''));
    }
  } catch (e) {
    console.error('[thumbnails] 컷 문구 생성 실패:', e);
  }

  // 원본 사진마다 외형 명세를 한 번만 뽑아서 같은 사진으로 만드는 컷들이 공유한다
  const appearanceSpecs = await Promise.all(sources.map((s) => describeProductAppearance(s)));

  const jobs: StyledJob[] = shots.map((shot, i) => ({
    label: args.label,
    position: args.startIndex + i,
    source: sources[i % sources.length],
    appearanceSpec: appearanceSpecs[i % sources.length],
    spec: {
      shot,
      copy: copyByShot.get(shot.id) ?? null,
      brief: { background: brief.background, props: brief.props, lighting: brief.lighting },
      ...(args.note ? { note: args.note } : {}),
      productName: args.productName,
      ...(args.fromPackage ? { fromPackage: true } : {}),
      // 장면을 직접 입력했으면 "실사 합성"(상품 자리를 비워 그리고 나중에 실제 사진을
      // 붙이는 방식) 대신 AI가 상품까지 통째로 그리게 한다 - 안 그러면 "신발장에 신발을
      // 올려줘"처럼 소품이 상품 위/안에 놓이는 연출을 비워둔 자리 뒤에 실제 상품 사진이
      // 그대로 덮어써서 표현할 수 없다.
      ...(customPrompt ? { composite: false } : {}),
    },
  }));
  return { jobs, copyMissing: copyByShot.size === 0 };
}

// 색상마다 작업을 하나씩 번갈아 세워서, 시간 예산이 모자라 일부를 건너뛰게 되더라도
// 특정 색상만 통째로 빠지지 않게 한다.
function interleave<T>(lists: T[][]): T[] {
  const out: T[] = [];
  const max = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < max; i++) for (const l of lists) if (i < l.length) out.push(l[i]);
  return out;
}

const clampCount = (v: unknown, fallback: number) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(MAX_ADDITIONAL, Math.round(n)));
};

// ---------------------------------------------------------------------------
// 이전에 올린 사진 재사용 ("사진을 매번 새로 올리지 않고 저장된 사진을 골라서 다시 만들기")
// ---------------------------------------------------------------------------
// 따로 저장소를 만들지 않고, 예전에 만든 메인 썸네일 행(thumbnail_images)이 이미 갖고 있는
// 원본 사진(input_image_url)을 그대로 쓴다. 화면은 행의 id만 보내고, 서버가 DB에서 주소를
// 읽어 사진을 받아오므로 화면에서 임의 주소를 넣어 서버가 대신 접속하게 할 수 없다.
const MAX_SAVED_PHOTOS = 12;

// 패키지만 만들 때는 색상별 메인 행이 생기지 않아 올린 원본 사진이 어디에도 남지 않는다. 그래서 패키지 메인 행의
// style_spec.sources에 원본 사진 주소를 같이 저장해 두고, "이전에 올린 사진" 목록에서 다시 고를 수 있게 한다.
function packageSourcePhotos(styleSpec: unknown): { color: string; url: string }[] {
  const s = (styleSpec as any)?.sources;
  if (!Array.isArray(s)) return [];
  return s.filter((x) => x && typeof x.url === 'string' && x.url).map((x) => ({ color: String(x.color ?? ''), url: x.url }));
}

// 같은 사진은 같은 경로(내용 해시)에 올려서, 다시 만들 때마다 저장소가 늘지 않고 목록에도 중복으로 뜨지 않는다.
async function saveSourcePhoto(
  supabase: ReturnType<typeof createClient>,
  projectId: string,
  src: BatchSource
): Promise<string | null> {
  const hash = createHash('sha1').update(src.buffer).digest('hex').slice(0, 20);
  const path = `thumbnails/${projectId}/src-${hash}.${extFromContentType(src.mimeType)}`;
  const { error } = await supabase.storage.from(BUCKET).upload(path, src.buffer, { contentType: src.mimeType, upsert: true });
  if (error) {
    console.error('[thumbnails] 원본 사진 저장 실패:', error.message);
    return null;
  }
  return supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
}

interface SavedPhotoRef {
  id: string;
  colorLabel: string | null;
}

function parseSavedPhotoRefs(raw: FormDataEntryValue | null): SavedPhotoRef[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: SavedPhotoRef[] = [];
    for (const p of parsed) {
      const id = typeof p?.id === 'string' ? p.id.trim() : '';
      if (!id || id.length > 64) continue;
      out.push({ id, colorLabel: String(p?.colorLabel ?? '').trim().slice(0, 20) || null });
      if (out.length >= MAX_SAVED_PHOTOS) break;
    }
    return out;
  } catch {
    return [];
  }
}

// 저장된 사진(행 id) -> 사진 데이터. 못 불러온 것은 결과에서 빠진다(호출한 쪽이 개수로 알림).
async function loadSavedPhotoSources(
  supabase: ReturnType<typeof createClient>,
  ids: string[]
): Promise<Map<string, BatchSource>> {
  const out = new Map<string, BatchSource>();
  const unique = Array.from(new Set(ids));
  if (unique.length === 0) return out;
  // id는 행 id(메인 썸네일의 원본 사진) 또는 "행id#번호"(패키지 메인에 같이 저장해 둔 원본 사진 N번째)
  const rowIds = Array.from(new Set(unique.map((id) => id.split('#')[0])));
  const { data, error } = await supabase.from('thumbnail_images').select('*').in('id', rowIds);
  if (error) {
    console.error('[thumbnails] 저장된 사진 조회 실패:', error.message);
    return out;
  }
  const rows = new Map<string, any>((data || []).map((r: any) => [r.id, r]));
  await Promise.all(
    unique.map(async (id) => {
      const [rowId, idx] = id.split('#');
      const row = rows.get(rowId);
      if (!row) return;
      const url: string | null =
        idx === undefined ? row.input_image_url : packageSourcePhotos(row.style_spec)[Number(idx)]?.url ?? null;
      if (!url) return;
      try {
        out.set(id, await fetchImageFromUrl(url));
      } catch (e) {
        console.error('[thumbnails] 저장된 사진 받기 실패:', e);
      }
    })
  );
  return out;
}

type PhotoEntry =
  | { kind: 'file'; file: File; colorLabel: string | null }
  | { kind: 'saved'; id: string; colorLabel: string | null };

// 새로 올린 사진과 저장된 사진을 화면에서 고른 순서대로 한 줄로 합친다. 순서 정보가
// 없거나 개수가 안 맞으면 새로 올린 사진 -> 저장된 사진 순서로 둔다.
function orderPhotoEntries(
  files: { file: File; colorLabel: string | null }[],
  saved: SavedPhotoRef[],
  orderRaw: FormDataEntryValue | null
): PhotoEntry[] {
  let order: unknown = null;
  if (typeof orderRaw === 'string' && orderRaw) {
    try {
      order = JSON.parse(orderRaw);
    } catch {
      order = null;
    }
  }
  const valid =
    Array.isArray(order) &&
    order.length === files.length + saved.length &&
    order.filter((x) => x === 'f').length === files.length &&
    order.filter((x) => x === 's').length === saved.length;
  const seq: ('f' | 's')[] = valid
    ? (order as ('f' | 's')[])
    : [...files.map(() => 'f' as const), ...saved.map(() => 's' as const)];
  let fi = 0;
  let si = 0;
  return seq.map((t): PhotoEntry => {
    if (t === 'f') {
      const f = files[fi++];
      return { kind: 'file', file: f.file, colorLabel: f.colorLabel };
    }
    const s = saved[si++];
    return { kind: 'saved', id: s.id, colorLabel: s.colorLabel };
  });
}

export async function generateThumbnailBatch(
  projectId: string,
  formData: FormData
): Promise<
  | { error: string }
  | {
      success: true;
      mainOk: number;
      mainTotal: number;
      additionalOk: number;
      additionalTotal: number;
      colorGroups: number;
      // 'reference' = 사용자가 첨부한 참고 이미지 스타일, 'learned' = 쿠팡 인기상품 분석 스타일, 'default' = 범용 기본 구성(쿠팡 참고 없음)
      styleKind: 'reference' | 'learned' | 'default';
      // 참고 이미지로 만든 스타일(추가 이미지 "더 만들기"에서 같은 스타일을 다시 쓰도록 화면이 들고 있는다)
      referenceBrief: StyleBrief | null;
      styleSourceCount: number;
      styleAnalysis: StyleAnalysisInfo | null;
      packageOk: number;
      packageTotal: number;
      notes: string[];
    }
> {
  const startedAt = Date.now();
  const supabase = createClient();

  // 1) 입력 -> 색상 묶음. 사진을 여러 장 올렸으면 색상 라벨이 같은 사진끼리 한 묶음(라벨
  //    없는 사진은 "기본" 묶음), URL이면 묶음 하나. 묶음마다 첫 사진이 메인이 되고,
  //    추가 이미지는 그 묶음의 사진들로 만든다.
  const rawFiles = formData.getAll('images');
  const rawLabels = formData.getAll('colorLabels');
  const filePairs = rawFiles
    .map((f, i) => ({ file: f, colorLabel: String(rawLabels[i] || '').trim() || null }))
    .filter((p): p is { file: File; colorLabel: string | null } => p.file instanceof File && p.file.size > 0);
  // 이전에 올려서 저장돼 있는 사진을 다시 고른 경우(사진을 새로 올리지 않고 재사용)
  const savedRefs = parseSavedPhotoRefs(formData.get('savedPhotos'));
  const imageUrl = String(formData.get('imageUrl') || '').trim();
  if (filePairs.length === 0 && savedRefs.length === 0 && !imageUrl) {
    return { error: '이미지를 첨부하거나 이미지 URL을 입력해주세요.' };
  }

  const notes: string[] = [];
  const groups = new Map<string | null, BatchSource[]>();
  if (filePairs.length > 0 || savedRefs.length > 0) {
    const savedSources = await loadSavedPhotoSources(supabase, savedRefs.map((r) => r.id));
    // 화면에서 고른 순서 그대로(같은 색상 중 먼저 고른 사진이 그 색상의 메인)
    const ordered = orderPhotoEntries(filePairs, savedRefs, formData.get('photoOrder'));
    let savedMissing = 0;
    for (const entry of ordered) {
      let src: BatchSource | null = null;
      if (entry.kind === 'file') {
        src = { buffer: Buffer.from(await entry.file.arrayBuffer()), mimeType: entry.file.type || 'image/jpeg' };
      } else {
        src = savedSources.get(entry.id) ?? null;
        if (!src) savedMissing++;
      }
      if (!src) continue;
      if (!groups.has(entry.colorLabel)) groups.set(entry.colorLabel, []);
      groups.get(entry.colorLabel)!.push(src);
    }
    if (savedMissing > 0) {
      notes.push(`⚠ 저장된 사진 ${savedMissing}장을 불러오지 못해서 빼고 만들었어요 (삭제됐거나 저장소에 접속하지 못했어요).`);
    }
    if (groups.size === 0) {
      return { error: '선택한 사진을 불러오지 못했어요. 사진을 다시 첨부하거나 다시 골라주세요.' };
    }
  } else {
    try {
      groups.set(null, [await fetchImageFromUrl(imageUrl)]);
    } catch (e: any) {
      return { error: e?.message || String(e) };
    }
  }

  // 2) 색상별 추가 이미지 개수 (화면에서 색상마다 지정, 없으면 기본값)
  const defaultCount = clampCount(formData.get('additionalCount'), 5);
  let countsByLabel: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(String(formData.get('additionalCounts') || '{}'));
    if (parsed && typeof parsed === 'object') countsByLabel = parsed;
  } catch {
    // 잘못된 값이면 전부 기본 개수를 쓴다
  }
  const countFor = (label: string | null) => clampCount(countsByLabel[label ?? ''], defaultCount);

  // 3) 스타일: 카테고리가 있으면 쿠팡 인기상품 학습 스타일(저장된 것 재사용), 없거나
  //    학습에 실패하면 범용 기본 구성. 어느 쪽이든 추가 이미지는 항상 만들고, 기본
  //    구성이 된 이유는 화면에 안내한다.
  const { data: projectRow } = await supabase
    .from('thumbnail_projects')
    .select('title, category')
    .eq('id', projectId)
    .maybeSingle();
  // 화면의 일괄 생성 박스에서 카테고리를 같이 보내면 그 값을 쓰고 프로젝트에도 저장한다
  // (예전엔 화면 위쪽의 작은 링크로만 설정할 수 있어서 비워둔 채 만드는 일이 많았음).
  const submittedCategory = formData.has('category') ? String(formData.get('category') || '').trim() : null;
  const category = (submittedCategory ?? projectRow?.category ?? '').trim();
  if (submittedCategory !== null && submittedCategory !== (projectRow?.category || '').trim()) {
    await supabase.from('thumbnail_projects').update({ category: submittedCategory || null }).eq('id', projectId);
  }
  const productName = (projectRow?.title || '').trim() || category;
  const productNote = String(formData.get('productNote') || '').trim().slice(0, 400);
  // 원하는 분위기/장면 문구. 참고 이미지가 있으면 그 이미지를 분석할 때 같이 반영하고,
  // 참고 이미지가 없으면 학습된/기본 컷 대신 이 장면으로만 추가 이미지를 만든다.
  const customPrompt = String(formData.get('customPrompt') || '').trim().slice(0, 400);
  // 참고 이미지(최대 5장): 분위기·구성을 분석해서 추가 이미지 스타일로 쓴다 (메인 썸네일은 쿠팡 규정대로 흰 배경이라 영향 없음)
  const referenceFiles = formData
    .getAll('referenceImages')
    .filter((f): f is File => f instanceof File && f.size > 0)
    .slice(0, MAX_REFERENCE_IMAGES);
  // 메인 썸네일에 적용할 요청(예: 그림자를 연하게). 비우면 지금처럼 규정대로 흰 배경 메인만 만든다
  const mainPrompt = String(formData.get('mainPrompt') || '').trim().slice(0, 400);
  // 패션의류·잡화는 쿠팡이 연출컷(원본 배경 유지)을 허용한다 - 켜면 메인을 흰 배경 누끼 대신 원본 사진을 상품 중심으로 잘라 만든다
  const stagedRequested = formData.get('mainStyle') === 'staged';
  // 대표 이미지 종류: 누끼(흰 배경, 광고용, 기본) / 연출샷(일반 판매용) / 둘 다. 없거나 잘못된 값은 누끼. 패키지(세트) 메인에는 적용하지 않는다.
  const mainMode = parseMainMode(formData.get('mainMode'));
  const makeCutoutMain = wantsCutoutMain(mainMode);
  const makeSceneMain = wantsSceneMain(mainMode);
  // 사용 장면(일반 판매용): AI가 장면 전체를 그림. 단독 선택만 가능. 패키지(세트)는 구성 수량대로 합성한 사진을 원본으로 쓰고 그려진 개수까지 검사한다.
  const makeUseMain = wantsUseMain(mainMode);
  // 연출샷만 만들 때는 연출컷 유지(staged)를 쓸 일이 없다 (누끼 행에만 적용)
  const stagedMain = stagedRequested && makeCutoutMain;
  // 패키지(세트) 구성: 예) 검정 1 + 회색 1. 색상별 개별 이미지 대신(또는 함께) 그 구성 그대로 담은 이미지를 만든다.
  const parsedPackages = parsePackages(String(formData.get('packages') || '[]'));
  const packages = parsedPackages.packages;
  const packageOnly = formData.get('packageOnly') === '1' && packages.length > 0;
  notes.push(...parsedPackages.warnings);
  let brief: StyleBrief = DEFAULT_STYLE_BRIEF;
  let styleKind: 'reference' | 'learned' | 'default' = 'default';
  let styleSourceCount = 0;
  let styleAnalysis: StyleAnalysisInfo | null = null;
  let referenceBrief: StyleBrief | null = null;
  // 화면이 알려 준다: 대표 이미지가 누끼뿐이고 추가 이미지도 없으면 스타일(인기상품·참고 이미지 분석)은 쓸 데가 없어서 건너뛴다(AI 호출·시간 절약)
  const skipStyle = formData.get('skipStyle') === '1';
  if (referenceFiles.length > 0 && !skipStyle) {
    try {
      const images = await Promise.all(
        referenceFiles.map(async (f) => ({ buffer: Buffer.from(await f.arrayBuffer()), mimeType: f.type || 'image/jpeg' }))
      );
      referenceBrief = await learnStyleBriefFromReferences({ images, mood: customPrompt, productName });
    } catch (e: any) {
      notes.push(
        `⚠ 참고 이미지를 분석하지 못해서 ${category ? '쿠팡 인기상품 스타일(또는 기본 구성)' : '기본 구성'}으로 만들었어요: ${e?.message || String(e)}`
      );
    }
  }
  // 참고 이미지 스타일이 만들어졌으면 분위기 문구는 이미 반영된 것이라 장면 직접 입력으로 또 쓰지 않는다
  const sceneOverride = referenceBrief ? '' : customPrompt;
  if (referenceBrief) {
    brief = referenceBrief;
    styleKind = 'reference';
    styleSourceCount = referenceFiles.length;
    styleAnalysis = referenceBrief.analysis ?? null;
  } else if (skipStyle) {
    // 스타일 없이 진행 (안내 문구도 만들지 않는다)
  } else if (category) {
    try {
      const learned = await getOrLearnBrief(supabase, category);
      brief = learned.brief;
      styleKind = 'learned';
      styleSourceCount = learned.sourceCount;
      styleAnalysis = learned.brief.analysis ?? null;
      if (learned.saveWarning) {
        notes.push(
          `학습한 스타일을 저장하지 못했어요(${learned.saveWarning}). supabase/thumbnail_style_learning.sql을 실행하면 다음부터 재사용돼요.`
        );
      }
    } catch (e: any) {
      notes.push(
        `⚠ 쿠팡 인기상품을 참고하지 못했어요 - 인기상품 스타일 학습에 실패해서 범용 기본 구성으로 만들었어요: ${e?.message || String(e)}`
      );
    }
  } else {
    notes.push(
      '⚠ 쿠팡 인기상품을 참고하지 않았어요 - 카테고리(쿠팡 검색어)가 비어 있어서 범용 기본 구성으로 만들었어요. 카테고리를 입력하면 인기상품을 분석해서 만들어요.'
    );
  }
  if (styleKind === 'learned' && styleAnalysis && styleAnalysis.galleryImages === 0) {
    notes.push(
      '인기상품의 추가 이미지(상품 페이지 갤러리)는 읽지 못해서 검색결과 대표 이미지 기준으로 분석했어요. 참고 수준이 낮을 수 있어요.'
    );
  }

  // 4) 메인: 묶음(색상)마다 1장, 같은 색상의 기존 메인은 교체. 색상끼리는 2개씩 동시에.
  const allGroups = Array.from(groups.entries());
  const entries = packageOnly ? [] : allGroups;
  //    모드(누끼/연출샷/둘 다)에 따라 색상마다 행이 1~2개. 기존 메인은 이번에 만드는 종류의 행만 교체한다
  //    (누끼만 다시 -> 연출샷 유지, 연출샷만 다시 -> 누끼 유지).
  type MainOutcome = { kind: 'cutout' | 'scene' | 'use'; r: { error: string } | { success: true; url: string; warning?: string } };
  // 모드 전체에 해당하는 오류(기존 행 확인 실패 등)를 붙일 종류
  const baseKind: MainOutcome['kind'] = makeCutoutMain ? 'cutout' : makeSceneMain ? 'scene' : 'use';
  const sceneSpecForBatch: SceneMainSpec = {
    mainScene: true,
    scene: {
      background: brief.background,
      props: brief.props,
      lighting: brief.lighting,
      ...(mainPrompt ? { hint: mainPrompt } : {}),
    },
    ...(productName ? { productName } : {}),
  };
  // 사용 장면: 사용자 메인 프롬프트(mainPrompt)를 장면 설명으로 쓴다
  const useSpecForBatch: UseMainSpec = {
    mainUse: true,
    scene: {
      background: brief.background,
      props: brief.props,
      lighting: brief.lighting,
      ...(mainPrompt ? { hint: mainPrompt } : {}),
    },
    ...(productName ? { productName } : {}),
    // 상품 특징 메모(예: "칸막이 2개")를 사용 장면 생성·검사에도 반영한다 (예전엔 추가 이미지 경로에서만 쓰였다)
    ...(productNote ? { productNote } : {}),
    // 화면에서 "사람이 착용한 모습" 연출을 골랐을 때 (사용 장면에서만 의미가 있다)
    ...(formData.get('allowBody') === '1' && makeUseMain ? { allowBody: true } : {}),
  };
  let sceneSkipped = 0;
  let useSkipped = 0;
  const mainOutcomes = (
    // 사용 장면은 색상 하나가 후보 2장을 동시에 만들어(Gemini 동시 호출 2배) 색상끼리는 1개씩 순서대로 처리한다. 그 외 모드는 기존대로 2개씩.
    await mapLimit(entries, makeUseMain ? 1 : 2, async ([label, sources]): Promise<MainOutcome[]> => {
      let sel = supabase.from('thumbnail_images').select('id, style_spec').eq('project_id', projectId).eq('kind', 'main');
      sel = label ? sel.eq('color_label', label) : sel.is('color_label', null);
      const { data: existing, error: selErr } = await sel;
      if (selErr) {
        return [{ kind: baseKind, r: { error: `기존 메인 이미지를 확인하지 못했어요: ${selErr.message}` } }];
      }
      const replaceRows = pickMainRowsToReplace(existing || [], mainMode);
      // 사용 장면 행이 누끼로 오분류되지 않도록 반드시 mainRowKind로 가른다
      const replaceCutoutIds = replaceRows.filter((row) => mainRowKind(row.style_spec) === 'cutout').map((row) => row.id);
      const replaceSceneIds = replaceRows.filter((row) => mainRowKind(row.style_spec) === 'scene').map((row) => row.id);
      const replaceUseIds = replaceRows.filter((row) => isUseMainSpec(row.style_spec)).map((row) => row.id);
      const cleanupError = (what: string, msg: string) => `기존 ${what}을 정리하지 못했어요 (${msg}). 같은 색상에 이미지가 두 장 생기지 않도록 새로 만들지 않았어요. 다시 시도해주세요.`;

      // 연출샷은 AI 호출이 느려서 시간 예산(BATCH_DEADLINE_MS)을 넘겼으면 시작하지 않는다 (누끼는 예산과 무관하게 기존대로)
      // 연출샷만 만드는 경우엔 건너뛰면서 기존 연출샷도 지우지 않는다.
      if (!makeCutoutMain && makeSceneMain && Date.now() - startedAt > BATCH_DEADLINE_MS) {
        sceneSkipped++;
        return [];
      }

      // 사용 장면: 생성+검사+재생성이 오래 걸려서 시간 예산을 넘겼으면 시작하지 않고 기존 사용 장면도 지우지 않는다
      if (makeUseMain && Date.now() - startedAt > USE_START_DEADLINE_MS) {
        useSkipped++;
        return [];
      }

      // 이번에 교체할 누끼류 행을 먼저 지운다. 못 지우면 이 색상은 새로 만들지 않는다(이중 행 방지)
      if (replaceCutoutIds.length > 0) {
        const { error: delErr } = await supabase.from('thumbnail_images').delete().in('id', replaceCutoutIds);
        if (delErr) return [{ kind: baseKind, r: { error: cleanupError('메인', delErr.message) } }];
      }

      // "둘 다"는 원본 사진을 한 번만 올려서 두 행이 같은 input_image_url을 쓴다
      let sharedInputUrl: string | null = null;
      if (makeCutoutMain && makeSceneMain) {
        const up = await uploadInputPhoto(supabase, projectId, sources[0], randomUUID());
        if ('error' in up) return [{ kind: 'cutout', r: { error: up.error } }];
        sharedInputUrl = up.url;
      }
      const out: MainOutcome[] = [];
      if (makeCutoutMain) {
        out.push({
          kind: 'cutout',
          r: await insertAndGenerateImage(supabase, projectId, 'main', 0, sources[0], 'center', mainPrompt, label, stagedMain, sharedInputUrl),
        });
      }
      if (makeSceneMain) {
        if (Date.now() - startedAt > BATCH_DEADLINE_MS) {
          // 연출샷 시작 전 시간 검사: 초과하면 이 색상의 연출샷은 만들지 않고 기존 연출샷도 그대로 둔다
          sceneSkipped++;
        } else if (replaceSceneIds.length > 0) {
          const { error: delErr } = await supabase.from('thumbnail_images').delete().in('id', replaceSceneIds);
          if (delErr) out.push({ kind: 'scene', r: { error: cleanupError('연출샷', delErr.message) } });
          else out.push({ kind: 'scene', r: await insertAndGenerateSceneMain(supabase, projectId, sources[0], sceneSpecForBatch, label, sharedInputUrl) });
        } else {
          out.push({ kind: 'scene', r: await insertAndGenerateSceneMain(supabase, projectId, sources[0], sceneSpecForBatch, label, sharedInputUrl) });
        }
      }
      if (makeUseMain) {
        // 기존 사용 장면 행만 교체한다 (같은 색상의 누끼·연출샷 행은 유지). 못 지우면 새로 만들지 않는다(이중 행 방지)
        if (replaceUseIds.length > 0) {
          const { error: delErr } = await supabase.from('thumbnail_images').delete().in('id', replaceUseIds);
          if (delErr) {
            out.push({ kind: 'use', r: { error: cleanupError('사용 장면', delErr.message) } });
            return out;
          }
        }
        out.push({
          kind: 'use',
          r: await insertAndGenerateUseMain(supabase, projectId, sources[0], useSpecForBatch, label, null, startedAt + USE_RETRY_DEADLINE_MS),
        });
      }
      return out;
    })
  ).flat();
  const mainResults = mainOutcomes.map((o) => o.r);
  const mainOk = mainResults.filter((r) => !('error' in r)).length;
  const mainErr = mainOutcomes.find((o): o is { kind: 'cutout'; r: { error: string } } => o.kind === 'cutout' && 'error' in o.r);
  if (mainErr) notes.push(`메인 이미지 생성 실패: ${mainErr.r.error}`);
  const sceneErr = mainOutcomes.find((o): o is { kind: 'scene'; r: { error: string } } => o.kind === 'scene' && 'error' in o.r);
  if (sceneErr) {
    notes.push(`⚠ 연출샷 메인 생성 실패 (누끼로 대신 만들지 않았어요): ${sceneErr.r.error} - 실패한 카드가 보이면 '다시 생성'으로, 없으면 한 번 더 일괄 생성해주세요.`);
  }
  const useErr = mainOutcomes.find((o): o is { kind: 'use'; r: { error: string } } => o.kind === 'use' && 'error' in o.r);
  if (useErr) {
    notes.push(`⚠ 사용 장면 메인 생성 실패 (누끼로 대신 만들지 않았어요): ${useErr.r.error} - 실패한 카드가 보이면 '다시 생성'으로, 없으면 한 번 더 일괄 생성해주세요.`);
  }
  if (sceneSkipped > 0) {
    notes.push(`시간 제한으로 연출샷을 건너뛰었어요 (${sceneSkipped}개 색상, 색상 수가 많으면 나눠서 만들어 주세요)`);
  }
  if (useSkipped > 0) {
    notes.push(`시간 제한으로 사용 장면을 건너뛰었어요 (${useSkipped}개 색상, 색상 수가 많으면 나눠서 만들어 주세요)`);
  }
  for (const r of mainResults) if ('warning' in r && r.warning) notes.push(r.warning);
  if (makeSceneMain && !makeCutoutMain && stagedRequested) {
    notes.push('연출샷만 만들어서 "패션 연출컷 유지" 설정은 적용하지 않았어요 (누끼 메인에만 적용돼요).');
  }
  if (makeUseMain && stagedRequested) {
    notes.push('사용 장면만 만들어서 "패션 연출컷 유지" 설정은 적용하지 않았어요 (누끼 메인에만 적용돼요).');
  }

  // 4-2) 패키지 메인: 색상별 사진을 누끼로 따서 정확한 수량만큼 한 장에 배치 (패키지 2개씩 동시에)
  let packageSceneSkipped = 0;
  let packageUseSkipped = 0;
  // 사용 장면은 패키지 하나가 후보 2장을 동시에 만들어 패키지끼리는 1개씩 순서대로 처리한다
  const packageResults = await mapLimit(packages, makeUseMain ? 1 : 2, async (p) => {
    // 색상 이름은 올린 사진의 라벨 표기로 통일한다 (공백/대소문자만 다른 입력도 같은 색으로 봄)
    const resolved = p.items.map((it) => ({ color: allGroups.find(([l]) => l && sameColor(l, it.color))?.[0] ?? it.color, qty: it.qty }));
    // 수량 배지는 사용자가 직접 켠 경우에만 (쿠팡 광고 이미지 가이드: 배지는 냉동식품만 허용, 그 외는 위반)
    // 연출샷에는 배지를 붙이지 않는다. 연출샷만 만들 때는 배지 없는 행이 '배지' 라벨을 달지 않게 라벨 계산에서도 badge=false.
    const badgeOn = !!p.badge && makeCutoutMain;
    const label = packageLabel({ items: resolved, additional: p.additional, template: p.template, flip: p.flip, badge: badgeOn });
    const items: { productImage: BatchSource; quantity: number; colorHint?: string }[] = [];
    for (const it of p.items) {
      const g = allGroups.find(([l]) => l && sameColor(l, it.color));
      if (!g) return { label, p, error: `"${it.color}" 색상으로 표시한 사진이 없어요. 사진마다 색상을 적어주세요.` };
      // 색상 이름을 같이 넘겨서, 사진 한 장에 여러 색상이 있어도 이 색상 상품 1개만 뽑게 한다
      items.push({ productImage: g[1][0], quantity: it.qty, colorHint: it.color });
    }
    try {
      const built = await generatePackageThumbnailDetailed(items, { template: p.template, flip: p.flip });
      const composite = built.buffer;
      // 사진에서 상품이 잘려 보이거나 해상도가 낮으면 색상별로 알려준다 (쿠팡 규정: 상품 전체가 선명해야 함)
      built.itemProblems.forEach((prob, i) => {
        for (const msg of describeCutProblems(prob, `"${label}"의 ${p.items[i]?.color || i + 1} 사진`)) notes.push(msg);
        if (prob.colorWarning) notes.push(`⚠ "${label}": ${prob.colorWarning}`);
      });
      // 수량 배지는 메인에만 붙인다 (추가 이미지의 상품 사진으로 쓰는 composite에 배지가 섞이면 상품으로 오인됨).
      // 쿠팡 규정(상품 95% 이상)상 배지 자리를 따로 비우지 않으므로, 상품을 가리지 않는 빈 모서리에만 붙인다.
      // 배지 합성이 실패하거나 빈 자리가 없으면 메인은 배지 없이 만든다.
      let shown = composite;
      let badgeSpec: BadgeSpec | undefined;
      if (badgeOn) {
        try {
          const badged = await placeCountBadge(composite, items.reduce((s, it) => s + it.quantity, 0), { shape: p.badgeShape, color: p.badgeColor }, !!p.flip);
          if (badged) {
            shown = badged.buffer;
            // 나중에 "크기 키워줘/위치 옮겨줘" 같은 수정을 코드로 정확히 하려고 설정을 저장해 둔다
            badgeSpec = { ...readBadgeSpec(null), shape: p.badgeShape || 'circle', color: p.badgeColor || 'white', scale: badged.scale, corner: badged.corner };
          } else notes.push(`"${label}" 쿠팡 규정(상품이 가로/세로 95% 이상)을 지키느라 수량 배지를 붙일 빈 자리가 없어서 배지 없이 만들었어요.`);
        } catch (e: any) {
          notes.push(`"${label}" 수량 배지를 붙이지 못했어요: ${e?.message || e}`);
        }
      }
      // 패키지만 만들 때는 올린 원본 사진이 다른 곳에 저장되지 않으므로 패키지 메인 행에 같이 남긴다
      // (일반 메인도 함께 만들 때는 그 메인 행이 원본 사진을 갖고 있어 중복 저장하지 않는다)
      const sources: { color: string; url: string }[] = [];
      if (packageOnly) {
        for (let i = 0; i < items.length; i++) {
          const url = await saveSourcePhoto(supabase, projectId, items[i].productImage);
          if (url) sources.push({ color: resolved[i].color, url });
        }
      }
      if (makeCutoutMain) {
        const saved = await savePackageMain(supabase, projectId, label, composite, shown, badgeSpec, sources);
        if ('error' in saved) return { label, p, error: saved.error };
      }
      // 패키지 연출샷: 코드가 만든 패키지 합성본(배지 없는 composite)을 그대로 상품으로 쓰고 AI는 배경만 만든다 (합성 -> 장면 직렬).
      // 연출샷이 실패하거나 건너뛰어도 합성본은 그대로 돌려줘서 패키지 추가 이미지는 계속 만들어진다.
      if (makeSceneMain) {
        if (p.badge) {
          notes.push(`"${label}" 연출샷에는 배지를 붙이지 않았어요${makeCutoutMain ? ' (누끼 메인에만 붙어요)' : ''}.`);
        }
        if (Date.now() - startedAt > BATCH_DEADLINE_MS) {
          packageSceneSkipped++;
        } else {
          // 연출샷은 배지 유무(both+배지 / scene 단독)에 따라 라벨이 달라질 수 있어서 ' 배지' 유무 두 라벨 모두에서 기존 연출샷을 교체한다
          const sceneDelErr = await deleteMainRowsByLabel(supabase, projectId, packageLabelBadgeVariants(label), true);
          if (sceneDelErr) {
            notes.push(`⚠ 패키지 연출샷 실패 ("${label}"): 기존 연출샷을 정리하지 못했어요 (${sceneDelErr}). 같은 구성이 두 장 생기지 않도록 새로 만들지 않았어요.`);
          } else {
            const packageSceneSpec: SceneMainSpec = {
              ...sceneSpecForBatch,
              readyCutout: true,
              ...(packageOnly && sources.length > 0 ? { sources } : {}),
            };
            const sr = await insertAndGenerateSceneMain(
              supabase,
              projectId,
              { buffer: composite, mimeType: 'image/jpeg' },
              packageSceneSpec,
              label,
              null
            );
            if ('error' in sr) notes.push(`⚠ 패키지 연출샷 실패 ("${label}", 누끼로 대신 만들지 않았어요): ${sr.error}`);
          }
        }
      }
      // 패키지 사용 장면: 구성 수량대로 합성한 사진(composite)을 원본으로 AI가 장면 전체를 그린다.
      // 그려진 상품 개수가 구성 수량과 다르면 원본 대체 없이 실패 처리한다. 실패해도 합성본은 돌려줘서 패키지 추가 이미지는 계속 만들어진다.
      if (makeUseMain) {
        const units = items.reduce((s, it) => s + it.quantity, 0);
        if (Date.now() - startedAt > USE_START_DEADLINE_MS) {
          packageUseSkipped++;
        } else if (units < 2) {
          notes.push(`"${label}"는 상품이 1개라서 패키지 사용 장면은 만들지 않았어요 (일반 사용 장면을 쓰세요).`);
        } else if (units > 20) {
          notes.push(`⚠ 패키지 사용 장면 실패 ("${label}"): 상품이 ${units}개로 너무 많아 개수를 정확히 그릴 수 없어요. 20개 이하 구성으로 만들어주세요.`);
        } else {
          const useDelErr = await deleteMainRowsByLabel(supabase, projectId, packageLabelBadgeVariants(label), 'use');
          if (useDelErr) {
            notes.push(`⚠ 패키지 사용 장면 실패 ("${label}"): 기존 사용 장면을 정리하지 못했어요 (${useDelErr}). 같은 구성이 두 장 생기지 않도록 새로 만들지 않았어요.`);
          } else {
            const packageUseSpec: UseMainSpec = { ...useSpecForBatch, packageUnits: units };
            const ur = await insertAndGenerateUseMain(
              supabase,
              projectId,
              { buffer: composite, mimeType: 'image/jpeg' },
              packageUseSpec,
              label,
              null,
              startedAt + USE_RETRY_DEADLINE_MS
            );
            if ('error' in ur) notes.push(`⚠ 패키지 사용 장면 실패 ("${label}", 원본·누끼로 대신 만들지 않았어요): ${ur.error} - 실패한 카드의 '다시 생성'을 눌러주세요.`);
          }
        }
      }
      return { label, p, composite };
    } catch (e: any) {
      return { label, p, error: e?.message || String(e) };
    }
  });
  const packagesOk = packageResults.filter((r): r is typeof r & { composite: Buffer } => 'composite' in r);
  for (const r of packageResults) if ('error' in r) notes.push(`"${r.label}" 생성 실패: ${r.error}`);
  if (packageUseSkipped > 0) {
    notes.push(`시간 제한으로 패키지 사용 장면을 건너뛰었어요 (${packageUseSkipped}개 패키지, 패키지가 많으면 나눠서 만들어 주세요)`);
  }
  if (packageSceneSkipped > 0) {
    notes.push(`시간 제한으로 패키지 연출샷을 건너뛰었어요 (${packageSceneSkipped}개 패키지, 패키지가 많으면 나눠서 만들어 주세요)`);
  }
  if (packages.length > 0 && allGroups.every(([l]) => !l)) {
    notes.push('⚠ 패키지는 사진마다 색상 라벨이 있어야 만들 수 있어요.');
  }

  // 5) 추가 이미지: 색상마다 준비(문구·외형 명세)해서 한 줄로 세우고 3개씩 동시에 생성
  const { count: existingCount } = await supabase
    .from('thumbnail_images')
    .select('id', { count: 'exact', head: true })
    .eq('project_id', projectId)
    .eq('kind', 'additional');
  let nextIndex = existingCount || 0;
  const startIndexes = entries.map(([label]) => {
    const start = nextIndex;
    nextIndex += countFor(label);
    return start;
  });
  const preparedEntries = await Promise.all(
    entries.map(([label, sources], i) =>
      prepareStyledGroup({
        productName,
        category,
        brief,
        sources,
        count: countFor(label),
        label,
        startIndex: startIndexes[i],
        note: productNote,
        customPrompt: sceneOverride,
      })
    )
  );
  // 패키지 추가 이미지: 패키지 메인(수량이 정확히 맞는 합성 이미지)을 상품 사진으로 써서 컷을 만든다
  const packageStarts = packagesOk.map((r) => {
    const start = nextIndex;
    nextIndex += r.p.additional;
    return start;
  });
  const preparedPackages = await Promise.all(
    packagesOk.map((r, i) =>
      prepareStyledGroup({
        productName,
        category,
        brief,
        sources: [{ buffer: r.composite, mimeType: 'image/jpeg' }],
        count: r.p.additional,
        label: r.label,
        startIndex: packageStarts[i],
        note: productNote,
        fromPackage: true,
        customPrompt: sceneOverride,
      })
    )
  );
  const prepared = [...preparedEntries, ...preparedPackages];
  if (prepared.some((p) => p.copyMissing)) notes.push('문구 생성에 실패해서 일부 이미지는 문구 없이 만들었어요.');

  const jobs = interleave(prepared.map((p) => p.jobs));
  const results = await mapLimit(jobs, 3, async (job) => {
    if (Date.now() - startedAt > BATCH_DEADLINE_MS) return { skipped: true as const };
    return insertAndGenerateStyled(
      supabase,
      projectId,
      job.position,
      job.source,
      job.spec,
      job.label,
      job.appearanceSpec
    );
  });
  const skipped = results.filter((r) => 'skipped' in r).length;
  const failed = results.filter((r): r is { error: string } => 'error' in r);
  const additionalOk = results.filter((r) => 'success' in r).length;
  if (skipped > 0) {
    notes.push(
      `시간 제한 때문에 추가 이미지 ${skipped}장은 만들지 못했어요. 개수를 줄이거나 색상을 나눠서 다시 생성해주세요.`
    );
  }
  if (failed.length > 0) {
    notes.push(
      `추가 이미지 ${failed.length}장 생성 실패: ${failed[0].error} (실패한 카드의 '다시 생성'으로 다시 시도할 수 있어요)`
    );
  }

  revalidatePath(PATH);
  return {
    success: true,
    mainOk,
    mainTotal: mainResults.length,
    additionalOk,
    additionalTotal: jobs.length,
    colorGroups: entries.length,
    styleKind,
    styleSourceCount,
    styleAnalysis,
    referenceBrief,
    packageOk: packagesOk.length,
    packageTotal: packages.length,
    notes: Array.from(new Set(notes)),
  };
}

// "한 번에 만들기"로 이미 메인을 만든 뒤, 메인은 바꾸지 않고 추가 이미지만 몇 장 더
// 만들고 싶을 때 쓴다("추가이미지만 추가로 여러장 돌리게 해달라"는 요청) - 사진을
// 다시 올릴 필요 없이 저장해둔 메인의 원본 상품 사진을 그대로 재사용한다.
export async function generateMoreAdditionalImages(
  projectId: string,
  colorLabel: string,
  count: number,
  note: string,
  customPrompt: string = '',
  // 이번 화면에서 참고 이미지로 만든 스타일(JSON). 있으면 인기상품 학습 대신 이 스타일을 쓴다.
  referenceBriefJson: string = ''
): Promise<{ error: string } | { success: true; ok: number; total: number }> {
  const supabase = createClient();
  const label = colorLabel.trim() || null;
  const safeCount = clampCount(count, 5) || 1;

  const { data: projectRow } = await supabase
    .from('thumbnail_projects')
    .select('title, category')
    .eq('id', projectId)
    .maybeSingle();
  if (!projectRow) return { error: '프로젝트를 찾을 수 없어요.' };

  let mainQuery = supabase
    .from('thumbnail_images')
    .select('input_image_url')
    .eq('project_id', projectId)
    .eq('kind', 'main');
  mainQuery = label ? mainQuery.eq('color_label', label) : mainQuery.is('color_label', null);
  // 메인이 누끼·연출샷 두 개일 수 있다 (둘의 원본 사진 주소는 같으므로 아무 행이나 하나)
  const { data: mainRows } = await mainQuery.limit(1);
  const mainRow = mainRows?.[0];
  if (!mainRow?.input_image_url) {
    return { error: '이 색상의 메인 썸네일이 없어서 원본 상품 사진을 찾을 수 없어요. 먼저 메인을 만들어주세요.' };
  }

  let source: BatchSource;
  try {
    source = await fetchImageFromUrl(mainRow.input_image_url);
  } catch (e: any) {
    return { error: e?.message || String(e) };
  }

  const category = (projectRow.category || '').trim();
  const productName = (projectRow.title || '').trim() || category;
  let brief: StyleBrief = DEFAULT_STYLE_BRIEF;
  let sceneOverride = customPrompt.trim().slice(0, 400);
  let usedReference = false;
  if (referenceBriefJson) {
    try {
      // 화면에서 되돌려 받은 값이라 그대로 믿지 않고 형식을 다시 검증한다
      brief = normalizeStyleBrief(JSON.parse(referenceBriefJson));
      usedReference = true; // 장면 프롬프트를 직접 입력했으면 그게 우선이다(컷 구성만 바뀌고 나머지는 같음)
    } catch {
      // 해석 못 하면 아래 기존 방식으로 계속
    }
  }
  if (!usedReference && category) {
    try {
      brief = (await getOrLearnBrief(supabase, category)).brief;
    } catch {
      // 실패해도 범용 기본 구성으로 계속 만든다 (일괄 생성과 같은 동작)
    }
  }

  const { count: existingCount } = await supabase
    .from('thumbnail_images')
    .select('id', { count: 'exact', head: true })
    .eq('project_id', projectId)
    .eq('kind', 'additional');
  const startIndex = existingCount || 0;

  const { jobs } = await prepareStyledGroup({
    productName,
    category,
    brief,
    sources: [source],
    count: safeCount,
    label,
    startIndex,
    note: note.trim().slice(0, 400),
    customPrompt: sceneOverride,
  });

  const results = await mapLimit(jobs, 3, (job) =>
    insertAndGenerateStyled(supabase, projectId, job.position, job.source, job.spec, job.label, job.appearanceSpec)
  );
  const ok = results.filter((r) => 'success' in r).length;

  revalidatePath(PATH);
  return { success: true, ok, total: jobs.length };
}

// 같은 라벨(패키지 구성)의 메인 행 중 지정한 종류(연출샷 true=scene, 누끼류 false=cutout, 'use'=사용 장면)만 지운다. 실패하면 오류 문구를 돌려준다.
async function deleteMainRowsByLabel(
  supabase: ReturnType<typeof createClient>,
  projectId: string,
  label: string | string[], // 여러 라벨이면 그중 하나라도 일치하는 행 (연출샷의 ' 배지' 유무 변형)
  kind: boolean | 'use'
): Promise<string | null> {
  const { data, error } = await supabase
    .from('thumbnail_images')
    .select('id, style_spec')
    .eq('project_id', projectId)
    .eq('kind', 'main')
    .in('color_label', Array.isArray(label) ? label : [label]);
  if (error) return error.message;
  const want = kind === 'use' ? 'use' : kind ? 'scene' : 'cutout';
  const ids = (data || []).filter((r: any) => mainRowKind(r.style_spec) === want).map((r: any) => r.id as string);
  if (ids.length === 0) return null;
  const { error: delErr } = await supabase.from('thumbnail_images').delete().in('id', ids);
  return delErr ? delErr.message : null;
}

// 패키지 메인: 이미 완성된 합성 이미지를 그대로 저장한다 (누끼 파이프라인을 다시 타지 않음).
// 같은 패키지 구성의 기존 메인은 교체한다.
async function savePackageMain(
  supabase: ReturnType<typeof createClient>,
  projectId: string,
  label: string,
  composite: Buffer,
  shown: Buffer = composite, // 화면에 보이는 메인 (배지가 붙은 것). composite는 배지 없는 합성본
  badgeSpec?: BadgeSpec,
  sources: { color: string; url: string }[] = [] // 만들 때 쓴 원본 사진 (이전에 올린 사진 목록에서 다시 쓰기 위해)
): Promise<{ error: string } | { success: true; url: string }> {
  // 같은 라벨의 기존 "누끼류" 메인만 교체한다 (같은 라벨의 연출샷 행은 유지). 못 지우면 이중 행이 생기지 않도록 새로 만들지 않는다.
  const cleanErr = await deleteMainRowsByLabel(supabase, projectId, label, false);
  if (cleanErr) {
    return { error: `기존 패키지 메인을 정리하지 못했어요 (${cleanErr}). 같은 구성이 두 장 생기지 않도록 새로 만들지 않았어요. 다시 시도해주세요.` };
  }
  const imageId = randomUUID();
  const body = await enforceThumbnailSize(shown);
  const outPath = `thumbnails/${projectId}/${imageId}-output.jpg`;
  await archiveOutput(supabase, BUCKET, outPath);
  const { error: upErr } = await supabase.storage.from(BUCKET).upload(outPath, body, { contentType: 'image/jpeg', upsert: true });
  if (upErr) return { error: upErr.message };
  const url = supabase.storage.from(BUCKET).getPublicUrl(outPath).data.publicUrl;
  // 입력 사진(다시 만들기·추가 컷의 원본)은 배지 없는 합성본으로 따로 저장한다
  let inputUrl = url;
  if (shown !== composite) {
    const inPath = `thumbnails/${projectId}/${imageId}-input.jpg`;
    const { error: inErr } = await supabase.storage
      .from(BUCKET)
      .upload(inPath, await enforceThumbnailSize(composite), { contentType: 'image/jpeg', upsert: true });
    if (!inErr) inputUrl = supabase.storage.from(BUCKET).getPublicUrl(inPath).data.publicUrl;
  }
  const row: Record<string, any> = {
    id: imageId,
    project_id: projectId,
    kind: 'main',
    position: 0,
    input_image_url: inputUrl,
    output_image_url: url,
    product_position: 'center',
    effect_prompt: null,
    color_label: label,
  };
  const spec: Record<string, any> = {};
  if (badgeSpec) spec.badge = badgeSpec;
  if (sources.length > 0) spec.sources = sources;
  const hasSpec = Object.keys(spec).length > 0;
  let { error: insertErr } = await supabase.from('thumbnail_images').insert(hasSpec ? { ...row, style_spec: spec } : row);
  if (insertErr && hasSpec && /style_spec|schema cache|column/i.test(insertErr.message)) {
    // style_spec 컬럼이 없으면 배지 설정만 빼고 저장한다 (이후 배지 수정은 기본값에서 시작)
    ({ error: insertErr } = await supabase.from('thumbnail_images').insert(row));
  }
  if (insertErr) return { error: insertErr.message };
  return { success: true, url };
}

// 패키지 메인의 수량 배지는 AI가 아니라 코드로 그린 요소다. "크기 키워줘/위치/색/없애줘" 같은 수정은 완성본을 AI에게
// 다시 그리게 하지 않고, 배지 없는 합성본(input_image_url)에 설정을 바꿔 다시 붙인다 (숫자·상품이 틀어지지 않음).
async function applyBadgeSpec(
  supabase: ReturnType<typeof createClient>,
  img: any,
  spec: BadgeSpec,
  pk: { total: number; flip: boolean },
  promptText: string,
  summary: string[]
): Promise<{ error: string } | { success: true; url: string; message?: string }> {
  try {
    const res = await fetch(img.input_image_url);
    if (!res.ok) return { error: `원본 합성 이미지를 불러오지 못했어요 (HTTP ${res.status})` };
    const composite = Buffer.from(await res.arrayBuffer());

    let finalBuf: Buffer = composite;
    let used = spec;
    const notes = [...summary];
    if (spec.enabled) {
      const placed = await placeCountBadge(composite, pk.total, { shape: spec.shape, color: spec.color, scale: spec.scale, unit: spec.unit }, pk.flip, spec.corner);
      if (!placed) {
        return {
          error:
            spec.corner === 'auto'
              ? '배지를 붙일 빈 자리가 없어요 (상품이 모서리까지 차 있어요). 크기를 줄이거나 배지를 빼주세요.'
              : '그 모서리에는 상품이 있어서 배지를 붙일 수 없어요. 다른 위치로 옮기거나 크기를 줄여주세요.',
        };
      }
      finalBuf = placed.buffer;
      used = { ...spec, scale: placed.scale, corner: placed.corner };
      if (placed.scale < spec.scale - 0.01) notes.push('자리가 좁아서 요청한 것보다 조금 작게 붙였어요');
    }

    const outPath = `thumbnails/${img.project_id}/${img.id}-output.jpg`;
    await archiveOutput(supabase, BUCKET, outPath);
    const { error: upErr } = await supabase.storage.from(BUCKET).upload(outPath, await enforceThumbnailSize(finalBuf), {
      contentType: 'image/jpeg',
      upsert: true,
    });
    if (upErr) return { error: upErr.message };
    const outputUrl = `${supabase.storage.from(BUCKET).getPublicUrl(outPath).data.publicUrl}?v=${Date.now()}`;

    const base = { output_image_url: outputUrl, effect_prompt: promptText || img.effect_prompt || null, error: null };
    const nextStyle = { ...(img.style_spec && typeof img.style_spec === 'object' ? img.style_spec : {}), badge: used };
    let { error: updErr } = await supabase.from('thumbnail_images').update({ ...base, style_spec: nextStyle }).eq('id', img.id);
    if (updErr && /style_spec|schema cache|column/i.test(updErr.message)) {
      // style_spec 컬럼이 없으면 설정은 저장하지 못하지만 이미지는 바꾼다 (다음 수정은 기본값에서 시작)
      ({ error: updErr } = await supabase.from('thumbnail_images').update(base).eq('id', img.id));
    }
    if (updErr) return { error: updErr.message };
    revalidatePath(PATH);
    return { success: true, url: outputUrl, message: notes.length ? `${notes.join(' · ')} (AI 없이 정확하게 다시 합성했어요)` : undefined };
  } catch (e: any) {
    return { error: e?.message || String(e) };
  }
}

// extraPrompt: 다시 만들 때 덧붙일 요청(선택). 비우면 예전과 똑같이 만든다.
export async function retryThumbnailImage(
  imageId: string,
  extraPrompt: string = ''
): Promise<{ error: string } | { success: true; url: string }> {
  const supabase = createClient();
  const { data: img, error } = await supabase.from('thumbnail_images').select('*').eq('id', imageId).single();
  if (error || !img) return { error: error?.message || '이미지를 찾을 수 없어요.' };
  const extra = (typeof extraPrompt === 'string' ? extraPrompt : '').trim().slice(0, 400);

  // 배지 있는 패키지 메인: 다시 만들기도 같은 합성본에 배지를 다시 붙인다 (일반 누끼 방식으로 돌리면 배지가 사라진다)
  const pkRetry = parsePackageLabel(img.color_label);
  if (img.kind === 'main' && pkRetry.isPackage && pkRetry.badge && img.input_image_url && mainRowKind(img.style_spec) === 'cutout') {
    let spec = readBadgeSpec(img.style_spec);
    let summary: string[] = [];
    let handled = !extra;
    if (extra) {
      const parsed = parseBadgeEdit(extra, spec);
      if (parsed.relevant && parsed.changed) {
        spec = parsed.spec;
        summary = parsed.summary;
        handled = true;
      }
    }
    if (handled) return applyBadgeSpec(supabase, img, spec, pkRetry, extra, summary);
  }

  const res = await fetch(img.input_image_url);
  if (!res.ok) return { error: `원본 이미지를 다시 불러오지 못했어요 (HTTP ${res.status})` };
  const buffer = Buffer.from(await res.arrayBuffer());
  const mimeType = res.headers.get('content-type') || 'image/jpeg';

  // 대표 연출샷: 같은 원본 상품 사진으로 배경만 새로 만들어 다시 합성한다 (누끼 방식으로 돌아가지 않는다).
  // 요청을 적었으면 배경 요청으로 덧붙인다.
  if (img.kind === 'main' && isSceneMainSpec(img.style_spec)) {
    let sceneSpec = readSceneMainSpec(img.style_spec);
    if (!sceneSpec) return { error: '연출샷 설정을 읽지 못했어요. 이미지를 삭제하고 다시 만들어주세요.' };
    if (extra) {
      sceneSpec = { ...sceneSpec, note: [sceneSpec.note, extra].filter(Boolean).join('\n') };
      const { error: saveErr } = await supabase
        .from('thumbnail_images')
        .update({ style_spec: sceneSpec, effect_prompt: extra })
        .eq('id', imageId);
      if (saveErr) return { error: `요청을 저장하지 못했어요: ${saveErr.message}` };
    }
    return runSceneMainGeneration(supabase, imageId, img.project_id, { buffer, mimeType }, sceneSpec);
  }

  // 대표 사용 장면: 같은 원본 사진으로 장면 전체를 다시 그리고 원본과 대조 검증한다 (누끼·AI 수정 방식으로 새지 않는다).
  // 요청을 적었으면 장면 요청으로 덧붙인다.
  if (img.kind === 'main' && isUseMainSpec(img.style_spec)) {
    let useSpec = readUseMainSpec(img.style_spec);
    if (!useSpec) return { error: '사용 장면 설정을 읽지 못했어요. 이미지를 삭제하고 다시 만들어주세요.' };
    useSpec = { ...useSpec, editCount: 0 }; // 처음부터 다시 만들면 수정 누적 횟수(열화 안내용)를 초기화
    if (extra) {
      useSpec = { ...useSpec, note: [useSpec.note, extra].filter(Boolean).join('\n').slice(-600) };
      const { error: saveErr } = await supabase
        .from('thumbnail_images')
        .update({ style_spec: useSpec, effect_prompt: extra })
        .eq('id', imageId);
      if (saveErr) return { error: `요청을 저장하지 못했어요: ${saveErr.message}` };
    }
    return runUseMainGeneration(supabase, imageId, img.project_id, { buffer, mimeType }, useSpec);
  }

  // 스타일 적용으로 만들었던 이미지는 같은 컷/문구로 다시 만든다 (누끼 방식으로
  // 돌아가면 결과가 완전히 달라져 버리므로). 요청을 적었으면 수정과 같은 방식으로 메모에 덧붙인다.
  if (img.style_spec?.shot) {
    let spec = img.style_spec as StyledSpec;
    if (extra) {
      spec = { ...spec, note: [spec.note, extra].filter(Boolean).join('\n') };
      await supabase.from('thumbnail_images').update({ style_spec: spec, effect_prompt: extra }).eq('id', imageId);
    }
    return runStyledGeneration(supabase, imageId, img.project_id, { buffer, mimeType }, spec);
  }

  let effectPrompt: string = img.effect_prompt || '';
  if (extra) {
    effectPrompt = extra;
    await supabase.from('thumbnail_images').update({ effect_prompt: extra }).eq('id', imageId);
  }
  return runGeneration(
    supabase,
    imageId,
    img.project_id,
    { buffer, mimeType },
    (img.product_position as ThumbnailPosition) || 'center',
    effectPrompt,
    img.kind === 'main',
    img.kind === 'main' && img.style_spec?.staged === true
  );
}

async function runGeneration(
  supabase: ReturnType<typeof createClient>,
  imageId: string,
  projectId: string,
  productImage: { buffer: Buffer; mimeType: string },
  position: ThumbnailPosition,
  effectPrompt: string,
  isMain = false,
  staged = false
): Promise<{ error: string } | { success: true; url: string; warning?: string }> {
  try {
    // 효과(소품/연출 추가) 요청이 있을 때만 "요즘 잘 팔리는 상품" 참고
    // 이미지를 같이 넣는다 - 기본 흰 배경 패키샷 자체는 쿠팡 규격상
    // 항상 동일해야 해서 스타일 참고가 끼어들 자리가 없다.
    let referenceImages: { buffer: Buffer; mimeType: string }[] = [];
    if (effectPrompt.trim()) {
      const { data: project } = await supabase
        .from('thumbnail_projects')
        .select('category')
        .eq('id', projectId)
        .maybeSingle();
      if (project?.category) {
        referenceImages = await fetchTopSellerReferenceImages(project.category);
      }
    }

    let generated: Buffer;
    let warning: string | undefined;
    if (isMain && staged) {
      // 연출컷 유지: 원본 사진을 상품 중심으로 자르기만 한다 (흰 배경 강제·누끼 없음)
      const st = await generateStagedMainImage(productImage);
      generated = st.buffer;
      warning = describeStagedMain(st).join(' ');
      if (effectPrompt.trim()) {
        try {
          generated = await applyThumbnailEffect(generated, effectPrompt.trim(), referenceImages);
        } catch (e: any) {
          const m = String(e?.message || '');
          if (m.startsWith('NOIMG:')) throw new Error(`효과 적용 결과를 받지 못했어요 (${m.slice(6)}). 프롬프트를 조금 더 구체적으로 적어서 다시 시도해주세요.`);
          throw e;
        }
      }
    } else {
      const r = await generateThumbnailImageDetailed({
        productImage,
        position,
        effectPrompt: effectPrompt || undefined,
        referenceImages,
        main: isMain,
      });
      generated = r.buffer;
      warning = r.warning;
    }
    const outPath = `thumbnails/${projectId}/${imageId}-output.jpg`;
    await archiveOutput(supabase, BUCKET, outPath);
    const { error: upErr } = await supabase.storage.from(BUCKET).upload(outPath, await enforceThumbnailSize(generated), {
      contentType: 'image/jpeg',
      upsert: true,
    });
    if (upErr) throw new Error(upErr.message);
    const outputUrl = supabase.storage.from(BUCKET).getPublicUrl(outPath).data.publicUrl + `?v=${Date.now()}`;

    const { error: updateErr } = await supabase
      .from('thumbnail_images')
      .update({ output_image_url: outputUrl, error: null })
      .eq('id', imageId);
    if (updateErr) return { error: updateErr.message };

    revalidatePath(PATH);
    return { success: true, url: outputUrl, warning };
  } catch (e: any) {
    const message = e?.message || String(e);
    await supabase.from('thumbnail_images').update({ error: message }).eq('id', imageId);
    revalidatePath(PATH);
    return { error: message };
  }
}

// 이미 생성된 썸네일을 처음부터 다시 만드는 게 아니라, 지금 결과
// 이미지에 프롬프트로 부분 수정을 한 번 더 입힌다 - applyThumbnailEffect가
// "이미지+텍스트 지시 -> 수정된 이미지"를 그대로 해주는 함수라 생성
// 단계의 효과 적용과 동일한 걸 재사용한다.
export async function editThumbnailImage(
  imageId: string,
  promptText: string
): Promise<{ error: string } | { success: true; url: string; message?: string }> {
  const prompt = promptText.trim();
  if (!prompt) return { error: '수정할 내용을 입력해주세요.' };

  const supabase = createClient();
  const { data: img, error } = await supabase.from('thumbnail_images').select('*').eq('id', imageId).single();
  if (error || !img) return { error: error?.message || '이미지를 찾을 수 없어요.' };
  if (!img.output_image_url) return { error: '먼저 썸네일이 생성된 후에 수정할 수 있어요.' };

  // 패키지 메인의 수량 배지 수정(크기·위치·색·모양·표기·빼기)은 AI가 아니라 코드로 다시 합성한다
  const pk = parsePackageLabel(img.color_label);
  if (img.kind === 'main' && pk.isPackage && pk.badge && img.input_image_url && mainRowKind(img.style_spec) === 'cutout') {
    const cur = readBadgeSpec(img.style_spec);
    const parsed = parseBadgeEdit(prompt, cur);
    if (parsed.relevant) {
      if (!parsed.changed) {
        return {
          error:
            '배지에서 바꿀 내용을 알아듣지 못했어요. 이렇게 적어보세요: "숫자 크게", "왼쪽 위로 옮겨줘", "x5로 표기", "배지 없애줘"',
        };
      }
      return applyBadgeSpec(supabase, img, parsed.spec, pk, prompt, parsed.summary);
    }
  }

  // 대표 사용 장면: 처음부터 다시 그리지 않고, 지금 결과를 원본(상품 외형의 정답)과 함께 AI에 보여 요청한 부분만 고친다.
  // 요청 분류 -> (상품 자체 변경이면 거절) -> 편집 -> 원본 기준 검사 -> 틀리면 1회 재편집 -> 그래도 틀리면 현재 이미지를 그대로 둔다.
  // (예전엔 요청을 note에 쌓아 처음부터 다시 만들어서 같은 오류가 반복되고 요청이 쌓일수록 흐려졌다.)
  if (img.kind === 'main' && isUseMainSpec(img.style_spec)) {
    if (!img.input_image_url) return { error: '원본 사진이 없어서 사용 장면을 수정할 수 없어요. 이미지를 삭제하고 다시 만들어주세요.' };
    const useSpec = readUseMainSpec(img.style_spec);
    if (!useSpec) return { error: '사용 장면 설정을 읽지 못했어요. 이미지를 삭제하고 다시 만들어주세요.' };
    if (useSpec.packageUnits) {
      return { error: `패키지(세트) 사용 장면은 말로 수정하면 상품 개수(${useSpec.packageUnits}개)가 틀어질 수 있어서 수정할 수 없어요. '다시 생성'(요청 입력 가능)을 눌러주세요.` };
    }
    if (prompt.length > USE_EDIT_MAX_CHARS) {
      return { error: `수정 요청은 ${USE_EDIT_MAX_CHARS}자까지 적을 수 있어요 (지금 ${prompt.length}자). 줄여서 다시 적어주세요.` };
    }
    try {
      const startedAt = Date.now();
      const [src, cur] = await Promise.all([fetchImageFromUrl(img.input_image_url), fetchImageFromUrl(img.output_image_url)]);
      // 생성 때 읽어 둔 부품 명세를 쓰고(같은 기준으로 검사), 없으면 지금 읽는다 (못 읽으면 명세 없이 진행)
      const parts = useSpec.parts ?? (await describeProductParts(src, useSpec.productNote).catch(() => null));
      const productHint = useSpec.productName ? `상품명: ${useSpec.productName}` : null;
      const r = await runUseSceneEdit({
        instruction: prompt,
        currentFacts: useSpec.facts,
        parts,
        startedAt,
        classify: (ins, p) => classifyUseEdit(ins, p),
        edit: (a) => editUseSceneImage({ current: cur, original: src, instruction: prompt, parts: a.parts, intent: a.intent, fixNote: a.fixNote, allowBody: useSpec.allowBody === true }),
        verify: (buf, p) => verifyProductMatch(src, buf, { productHint, sceneUse: true, parts: p }),
      });
      if (r.status === 'rejected') return { error: r.message };
      if (r.status === 'failed') {
        // 이미지·행은 그대로 둔다. 다만 사용자가 알려준 부품 개수는 "원본 기준으로 다시 만들기"에 쓰이도록 따로 보관한다 (실패해도 사실은 유효)
        let note = '';
        if (JSON.stringify(r.facts) !== JSON.stringify(useSpec.facts || [])) {
          const { error: factErr } = await supabase
            .from('thumbnail_images')
            .update({ style_spec: { ...useSpec, ...(r.facts.length > 0 ? { facts: r.facts } : {}) } })
            .eq('id', imageId);
          if (!factErr) note = " 알려주신 부품 개수는 기억해 뒀으니 '원본 기준으로 다시 만들기'를 누르면 반영해요.";
        }
        return { error: `${r.message}${note}` };
      }

      const outPath = `thumbnails/${img.project_id}/${imageId}-output.jpg`;
      await archiveOutput(supabase, BUCKET, outPath); // 수정 직전 버전을 보관해 "되돌리기"가 수정 전으로 돌아가게 한다
      const { error: upErr } = await supabase.storage.from(BUCKET).upload(outPath, await enforceThumbnailSize(r.buffer), {
        contentType: 'image/jpeg',
        upsert: true,
      });
      if (upErr) return { error: `수정한 이미지를 저장하지 못했어요 (${upErr.message})` };
      const outputUrl = supabase.storage.from(BUCKET).getPublicUrl(outPath).data.publicUrl + `?v=${Date.now()}`;
      const editCount = Math.min((useSpec.editCount || 0) + 1, 99);
      const nextSpec: UseMainSpec = {
        ...useSpec,
        ...(r.facts.length > 0 ? { facts: r.facts } : {}),
        ...(r.parts ? { parts: r.parts } : {}),
        editCount,
      };
      const checkWarning = r.skipped ? '⚠ 수정 결과가 원본과 같은 상품인지 자동 검사를 하지 못했어요. 원본 사진과 꼭 비교해 확인해주세요.' : null;
      const { error: updateErr } = await supabase
        .from('thumbnail_images')
        .update({ output_image_url: outputUrl, error: checkWarning, effect_prompt: prompt, style_spec: nextSpec })
        .eq('id', imageId);
      if (updateErr) return { error: `수정한 이미지를 저장하지 못했어요 (${updateErr.message})` };
      revalidatePath(PATH);
      const message = [
        checkWarning,
        editCount >= 3 ? "수정이 쌓이면 상품이 점점 달라질 수 있어요. '원본 기준으로 다시 만들기'를 권해요." : null,
      ]
        .filter(Boolean)
        .join(' ');
      return {
        success: true,
        url: outputUrl,
        message: message || '수정했어요. 사용 장면은 AI가 그린 그림이라 원본 사진과 꼭 비교해 확인해주세요.',
      };
    } catch (e: any) {
      return { error: e?.message || String(e) };
    }
  }

  // 스타일 적용 이미지(문구 합성 포함)는 완성본을 AI로 고치지 않고, 요청을 반영해 배경 사진부터 같은 컷/문구로 다시 만든다
  // (완성본 편집은 AI가 문구를 건드리거나 결과를 못 돌려주는 일이 잦고, 상품 외형 보존 규칙도 안 탄다).
  if (img.style_spec?.shot && img.input_image_url) {
    try {
      const src = await fetchImageFromUrl(img.input_image_url);
      const spec = img.style_spec as StyledSpec;
      const nextSpec: StyledSpec = { ...spec, note: [spec.note, prompt].filter(Boolean).join('\n') };
      await supabase.from('thumbnail_images').update({ style_spec: nextSpec, effect_prompt: prompt }).eq('id', imageId);
      const r = await runStyledGeneration(supabase, imageId, img.project_id, src, nextSpec);
      if ('error' in r) return r;
      return { success: true, url: r.url };
    } catch (e: any) {
      return { error: e?.message || String(e) };
    }
  }

  try {
    const res = await fetch(img.output_image_url);
    if (!res.ok) return { error: `현재 이미지를 불러오지 못했어요 (HTTP ${res.status})` };
    const buffer = Buffer.from(await res.arrayBuffer());

    const { data: project } = await supabase
      .from('thumbnail_projects')
      .select('category')
      .eq('id', img.project_id)
      .maybeSingle();
    const referenceImages = project?.category ? await fetchTopSellerReferenceImages(project.category) : [];

    // 스타일 적용 이미지는 이미 한국어 문구가 들어 있어서 문구를 지우지 않게 하고, 원본 상품 사진을 같이 보여줘서
    // "롱양말로" 같은 외형 요청을 실제 상품 모습에 맞추게 한다.
    let productPhoto: { buffer: Buffer; mimeType: string } | null = null;
    if (img.input_image_url) {
      try {
        productPhoto = await fetchImageFromUrl(img.input_image_url);
      } catch {
        productPhoto = null;
      }
    }
    const opts = { preserveText: !!img.style_spec?.shot, productPhoto };
    const run = async (refs: typeof referenceImages, o: typeof opts & { insist?: boolean }) => {
      try {
        return await applyThumbnailEffect(buffer, prompt, refs, o);
      } catch (e: any) {
        if (!String(e?.message || '').startsWith('NOIMG:')) throw e;
        // 이미지를 못 받았으면 참고 이미지 없이(요청+현재 이미지+원본 사진만) 한 번 더 시도한다
        try {
          return await applyThumbnailEffect(buffer, prompt, [], { ...o, insist: true });
        } catch (e2: any) {
          const msg = String(e2?.message || '');
          if (msg.startsWith('NOIMG:')) {
            throw new Error(`AI가 수정된 이미지를 돌려주지 않았어요 (${msg.slice(6)}). 사람이 나온 사진은 AI가 거부하는 일이 있어요 - 요청을 "사람 없이 상품만"처럼 바꿔 적거나, 원본 사진을 상품만 나온 사진으로 바꿔서 다시 만들어주세요.`);
          }
          throw e2;
        }
      }
    };
    let edited = await run(referenceImages, opts);
    // 변화가 거의 없으면 한 번 더 분명하게 시도한다
    if (await isImageVisuallyUnchanged(buffer, edited)) {
      edited = await run(referenceImages, { ...opts, insist: true });
    }

    if (await isImageVisuallyUnchanged(buffer, edited)) {
      return {
        error:
          'AI가 요청한 수정을 반영하지 못했어요 (이미지가 거의 그대로예요). 프롬프트를 더 구체적으로 적어서 다시 시도해주세요.',
      };
    }

    // 메인(대표) 이미지는 쿠팡 규정(순백 배경·상품 95% 이상·중앙)에 맞춰야 한다. 배경을 바꾸는 수정은 반영하지 않는다.
    // 연출샷 메인(mainScene)은 일반 판매용이라 흰 배경 검사에서 예외다 (연출컷 유지(staged)와 같은 방식).
    const sceneMainEdit = img.kind === 'main' && isSceneMainSpec(img.style_spec);
    // (사용 장면 메인은 위에서 이미 따로 처리하고 돌아갔으므로 여기에는 누끼류만 온다)
    if (img.kind === 'main' && img.style_spec?.staged !== true && mainRowKind(img.style_spec) === 'cutout') {
      const conformed = await conformMainImage(edited);
      if (!conformed.report.whiteBackground) {
        return {
          error:
            '쿠팡 대표 이미지는 배경이 순백색이어야 해서, 배경을 바꾸는 수정은 반영하지 않았어요. 배경 연출은 추가 이미지에서 만들어주세요.',
        };
      }
      edited = conformed.buffer;
    }

    const outPath = `thumbnails/${img.project_id}/${imageId}-output.jpg`;
    await archiveOutput(supabase, BUCKET, outPath);
    const { error: upErr } = await supabase.storage.from(BUCKET).upload(outPath, await enforceThumbnailSize(edited), {
      contentType: 'image/jpeg',
      upsert: true,
    });
    if (upErr) return { error: upErr.message };
    // 같은 경로에 덮어써서 URL 문자열은 그대로라, 캐시 때문에 수정된
    // 이미지가 화면에 바로 안 보일 수 있다 - 캐시 무효화용 쿼리를 붙인다.
    const outputUrl = `${supabase.storage.from(BUCKET).getPublicUrl(outPath).data.publicUrl}?v=${Date.now()}`;

    const { error: updateErr } = await supabase
      .from('thumbnail_images')
      .update({ output_image_url: outputUrl, effect_prompt: prompt, error: null })
      .eq('id', imageId);
    if (updateErr) return { error: updateErr.message };

    revalidatePath(PATH);
    return sceneMainEdit
      ? {
          success: true,
          url: outputUrl,
          message: parsePackageLabel(img.color_label).isPackage
            ? '⚠ 패키지 연출샷은 AI가 이미지를 다시 그려서 상품 개수·색·배치가 달라질 수 있어요. 수량이 틀리면 판매 문제가 되니 원본 패키지 구성과 꼭 비교해 확인해주세요.'
            : '연출샷은 AI가 이미지를 다시 그려서 상품 모양·색이 달라질 수 있어요. 원본 사진과 꼭 비교해 확인해주세요.',
        }
      : { success: true, url: outputUrl };
  } catch (e: any) {
    return { error: e?.message || String(e) };
  }
}

// 원본 사진에 착용 컷과 잘린 제품 조각처럼 여러 덩어리가 섞여 있을 때, 가장 큰 덩어리(대표 상품)만 남겨 메인을 다시 만든다.
// AI가 다시 그리지 않고 실제 사진 픽셀 그대로 쓰므로 길이·색이 바뀌지 않는다.
export async function keepMainSubjectOnly(imageId: string): Promise<{ error: string } | { success: true; url: string }> {
  const supabase = createClient();
  try {
    const { data: img, error } = await supabase.from('thumbnail_images').select('*').eq('id', imageId).single();
    if (error || !img) return { error: error?.message || '이미지를 찾을 수 없어요.' };
    if (!img.input_image_url) return { error: '원본 사진이 없어서 다시 만들 수 없어요.' };
    if (img.style_spec?.shot) return { error: '스타일 컷에는 쓸 수 없어요. 메인 썸네일에서 사용해주세요.' };
    if (isUseMainSpec(img.style_spec)) {
      return { error: '사용 장면에는 쓸 수 없어요. 누끼(흰 배경) 메인에서 사용해주세요. 사용 장면은 "다시 생성"으로 새로 만들 수 있어요.' };
    }
    if (isSceneMainSpec(img.style_spec)) {
      return { error: '연출샷에는 쓸 수 없어요. 누끼(흰 배경) 메인에서 사용해주세요. 연출샷은 "다시 생성"으로 새로 만들 수 있어요.' };
    }

    const src = await fetchImageFromUrl(img.input_image_url);
    const generated = await generateMainSubjectThumbnail({
      productImage: src,
      position: (img.product_position as ThumbnailPosition) || 'center',
    });
    const outPath = `thumbnails/${img.project_id}/${imageId}-output.jpg`;
    await archiveOutput(supabase, BUCKET, outPath);
    const { error: upErr } = await supabase.storage.from(BUCKET).upload(outPath, await enforceThumbnailSize(generated), {
      contentType: 'image/jpeg',
      upsert: true,
    });
    if (upErr) return { error: upErr.message };
    const outputUrl = `${supabase.storage.from(BUCKET).getPublicUrl(outPath).data.publicUrl}?v=${Date.now()}`;
    const { error: updateErr } = await supabase
      .from('thumbnail_images')
      .update({ output_image_url: outputUrl, effect_prompt: '대표 상품만 남기기', error: null })
      .eq('id', imageId);
    if (updateErr) return { error: updateErr.message };
    revalidatePath(PATH);
    return { success: true, url: outputUrl };
  } catch (e: any) {
    return { error: e?.message || String(e) };
  }
}

// AI 효과 프롬프트로는 "상품 개수를 늘려달라" 같은 반복 패턴 연장
// 요청이 잘 안 먹혀서, 이미지 안의 한 구간(띠)을 그대로 복사해
// 다른 위치에 붙여넣는 결정적인 방법을 따로 둔다. AI를 안 거치고
// 픽셀을 그대로 복사하므로 스타일이 항상 100% 일치한다.
export async function duplicateThumbnailStrip(
  imageId: string,
  params: { sourceTopPct: number; sourceBottomPct: number; destTopPct: number }
): Promise<{ error: string } | { success: true; url: string }> {
  const supabase = createClient();
  const { data: img, error } = await supabase.from('thumbnail_images').select('*').eq('id', imageId).single();
  if (error || !img) return { error: error?.message || '이미지를 찾을 수 없어요.' };
  if (!img.output_image_url) return { error: '먼저 썸네일이 생성된 후에 복제할 수 있어요.' };

  try {
    const res = await fetch(img.output_image_url);
    if (!res.ok) return { error: `현재 이미지를 불러오지 못했어요 (HTTP ${res.status})` };
    const buffer = Buffer.from(await res.arrayBuffer());

    const edited = await duplicateImageStrip(buffer, params);

    const outPath = `thumbnails/${img.project_id}/${imageId}-output.jpg`;
    await archiveOutput(supabase, BUCKET, outPath);
    const { error: upErr } = await supabase.storage.from(BUCKET).upload(outPath, await enforceThumbnailSize(edited), {
      contentType: 'image/jpeg',
      upsert: true,
    });
    if (upErr) return { error: upErr.message };
    const outputUrl = `${supabase.storage.from(BUCKET).getPublicUrl(outPath).data.publicUrl}?v=${Date.now()}`;

    const { error: updateErr } = await supabase
      .from('thumbnail_images')
      .update({ output_image_url: outputUrl, error: null })
      .eq('id', imageId);
    if (updateErr) return { error: updateErr.message };

    revalidatePath(PATH);
    return { success: true, url: outputUrl };
  } catch (e: any) {
    return { error: e?.message || String(e) };
  }
}

export async function deleteThumbnailImage(id: string) {
  const supabase = createClient();
  const { error } = await supabase.from('thumbnail_images').delete().eq('id', id);
  if (error) console.error('[thumbnails] deleteThumbnailImage 실패:', error.message);
  revalidatePath(PATH);
}

// 선택한 이미지를 한 번에 삭제 (화면에서 체크한 카드들). 한 번에 많이 지워도 되지만
// 실수로 다른 프로젝트 이미지가 섞여 들어오는 걸 막기 위해 projectId를 같이 받아
// 그 프로젝트 안의 이미지만 지운다.
export async function deleteThumbnailImages(
  projectId: string,
  ids: string[]
): Promise<{ error: string } | { success: true; deleted: number }> {
  const clean = Array.from(new Set((ids || []).filter((x) => typeof x === 'string' && x)));
  if (clean.length === 0) return { error: '삭제할 이미지를 선택해주세요.' };
  const supabase = createClient();
  const { data, error } = await supabase
    .from('thumbnail_images')
    .delete()
    .eq('project_id', projectId)
    .in('id', clean)
    .select('id');
  if (error) return { error: error.message };
  revalidatePath(PATH);
  return { success: true, deleted: (data || []).length };
}

// 직전 버전으로 되돌리기 (현재와 직전 버전을 맞바꾼다 - 다시 누르면 원래대로)
export async function revertThumbnailImage(imageId: string): Promise<{ error: string } | { success: true; url: string }> {
  try {
    const supabase = createClient();
    const { data: img, error } = await supabase.from('thumbnail_images').select('project_id').eq('id', imageId).single();
    if (error || !img) return { error: error?.message || '이미지를 찾을 수 없어요.' };
    const outPath = `thumbnails/${img.project_id}/${imageId}-output.jpg`;
    const r = await swapWithPrevious(supabase, BUCKET, outPath);
    if ('error' in r) return r;
    const { error: updErr } = await supabase.from('thumbnail_images').update({ output_image_url: r.url, error: null }).eq('id', imageId);
    if (updErr) return { error: updErr.message };
    revalidatePath(PATH);
    return { success: true, url: r.url };
  } catch (e: any) {
    return { error: e?.message || String(e) };
  }
}
