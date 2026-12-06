'use client';

import { useEffect, useRef, useState, useTransition, type ReactNode } from 'react';
import { shrinkImageForUpload } from '@/lib/clientImage';
import { sortMainRowsCutoutFirst } from '@/lib/mainMode';
import {
  createProject,
  deleteProject,
  addThumbnailImage,
  generateThumbnailBatch,
  generateMoreAdditionalImages,
  relearnStyle,
  retryThumbnailImage,
  editThumbnailImage,
  keepMainSubjectOnly,
  revertThumbnailImage,
  duplicateThumbnailStrip,
  deleteThumbnailImage,
  deleteThumbnailImages,
} from '@/app/dashboard/sales/thumbnails/actions';
import { useSavedForm, FormHistoryPicker } from '@/components/useSavedForm';
import ImageLightbox from '@/components/ImageLightbox';
import { downloadImage, downloadImagesZip, safeFileName } from '@/lib/clientDownload';
import {
  PACKAGE_TEMPLATES,
  BADGE_SHAPES,
  BADGE_COLORS,
  getTemplate,
  templateFits,
  type TemplateChoice,
  type BadgeShape,
  type BadgeColor,
} from '@/lib/packageTemplates';
import { packageLabel } from '@/lib/thumbnailPackage';
import { MAIN_SCENE_STYLES } from '@/lib/sceneStyles';

// 썸네일은 상세페이지 섹션과 달리 그 자체가 결과물이라 "좀 크게 보여야
// 한다"는 요청으로 큼직하게(288px) 보여준다.
// 참고 이미지 최대 장수 (서버 lib/styledThumbnail.ts의 MAX_REFERENCE_IMAGES와 같은 값 - 그쪽은 서버 전용이라 여기서 따로 둔다)
const MAX_REFERENCE_IMAGES = 5;
const LARGE = 'w-72 h-72';
const MEDIUM = 'w-56 h-56';

type ThumbnailPosition = 'center' | 'top' | 'bottom' | 'left' | 'right';

const POSITION_LABEL: Record<ThumbnailPosition, string> = {
  center: '정중앙',
  top: '상단',
  bottom: '하단',
  left: '좌측',
  right: '우측',
};

// 1688 "상품 페이지" 링크(예: detail.1688.com/offer/...html)를 사진
// 주소로 착각해서 붙여넣는 실수가 반복돼서, 서버 에러가 뜨기 전에
// 화면에서 먼저 알려준다 - 사진 파일 자체의 주소(보통 .jpg/.png 등으로
// 끝남)만 여기 들어갈 수 있다.
function looksLikeImageUrl(url: string): boolean {
  try {
    const path = new URL(url).pathname;
    return /\.(jpe?g|png|webp|gif|bmp)$/i.test(path);
  } catch {
    return false;
  }
}

// 사람이 착용한 모습을 요청하는 말 (누끼·연출샷·추가 이미지는 사람·모델을 그리지 않아서 반영되지 않는다)
const WEARING_WORDS = /(사람|모델|신고|신은|입고|입은|착용|한\s*명)/;
const MAIN_MODE_LABEL = { cutout: '누끼', scene: '연출샷', both: '누끼 + 연출샷', use: '사용 장면' } as const;

// 입력 화면의 한 단계(번호 + 제목 + 내용). small이면 단계 안의 작은 묶음.
function StepBox({ n, title, hint, small, children }: { n: number | string; title: string; hint?: string; small?: boolean; children: ReactNode }) {
  return (
    <div className={`grid gap-2.5 rounded-lg border p-3 ${small ? 'border-paperLine bg-white' : 'border-paperLine bg-paper/50'}`}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="shrink-0 w-5 h-5 rounded-full bg-ink text-white text-[11px] font-semibold inline-flex items-center justify-center">{n}</span>
        <h4 className="text-sm font-semibold">{title}</h4>
        {hint && <span className="text-[11px] text-inkSoft">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

function UrlWarning({ url }: { url: string }) {
  const v = url.trim();
  if (!v || looksLikeImageUrl(v)) return null;
  return (
    <p className="text-[10px] text-warn">
      ⚠️ 사진 파일 주소가 아니라 상품 페이지 링크 같아요. 1688에서 사진 위에 마우스 우클릭 →
      &quot;이미지 주소 복사&quot;로 받은, .jpg/.png로 끝나는 주소를 넣어주세요. 소싱 확장프로그램으로
      사진을 다운로드 폴더에 받으셨다면, URL 대신 왼쪽 &quot;사진 첨부&quot;로 그 파일을 직접 선택하세요.
    </p>
  );
}

// 예전에 올려서 이미 저장돼 있는 상품 사진 한 장 (메인 썸네일 행의 원본 사진)
interface LibraryPhoto {
  id: string; // thumbnail_images 행 id (서버가 이 id로 사진을 다시 받아온다)
  url: string;
  colorLabel: string;
  projectId: string;
  projectTitle: string;
}

// "이전에 올린 사진에서 선택" - 사진을 매번 새로 올리지 않고, 예전에 올렸던 사진을 눌러서 다시 쓴다.
// 이 프로젝트에서 올린 사진을 먼저, 다른 프로젝트 사진은 한 번 더 눌러서 펼친다.
function SavedPhotoPicker({
  photos,
  currentProjectId,
  pickedIds = [],
  onPick,
}: {
  photos: LibraryPhoto[];
  currentProjectId: string;
  pickedIds?: string[];
  onPick: (photo: LibraryPhoto) => void;
}) {
  const [open, setOpen] = useState(false);
  const [showOthers, setShowOthers] = useState(false);
  if (photos.length === 0) {
    return (
      <p className="text-[11px] text-inkSoft">
        이전에 올린 사진: 아직 없어요 (한 번 만들고 나면 여기서 바로 골라 다시 쓸 수 있어요).
      </p>
    );
  }
  const mine = photos.filter((p) => p.projectId === currentProjectId);
  const others = photos.filter((p) => p.projectId !== currentProjectId).slice(0, 60);
  const tile = (p: LibraryPhoto, showProject: boolean) => {
    const picked = pickedIds.includes(p.id);
    return (
      <button
        key={p.id}
        type="button"
        disabled={picked}
        onClick={() => onPick(p)}
        title={`${p.projectTitle || '제목 없는 프로젝트'}${p.colorLabel ? ` · ${p.colorLabel}` : ''}`}
        className={`w-[72px] text-left rounded border p-1 bg-white ${
          picked ? 'border-accent opacity-60' : 'border-paperLine hover:border-accent'
        }`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={p.url} alt="" className="w-16 h-16 object-cover rounded bg-paper" loading="lazy" />
        <span className="block text-[10px] text-inkSoft truncate mt-0.5">
          {picked ? '✓ 선택됨' : showProject ? p.projectTitle || '제목 없음' : p.colorLabel || '색상 없음'}
        </span>
        {showProject && !picked && <span className="block text-[10px] text-accent truncate">{p.colorLabel || ''}</span>}
      </button>
    );
  };
  return (
    <div className="grid gap-1.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="text-xs text-accent font-semibold justify-self-start"
      >
        {open ? '이전에 올린 사진 닫기' : `이전에 올린 사진에서 선택 (${photos.length}장)`}
      </button>
      {open && (
        <div className="grid gap-2 bg-paper rounded p-2.5">
          <p className="text-[11px] text-inkSoft">
            눌러서 고르면 사진을 새로 올리지 않고 그대로 다시 써요. 색상 이름도 함께 가져와요.
          </p>
          {mine.length > 0 ? (
            <div className="flex flex-wrap gap-2">{mine.map((p) => tile(p, false))}</div>
          ) : (
            <p className="text-[11px] text-inkSoft">이 프로젝트에서 올린 사진은 아직 없어요.</p>
          )}
          {others.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => setShowOthers((v) => !v)}
                className="text-[11px] text-accent font-semibold justify-self-start"
              >
                {showOthers ? '다른 프로젝트 사진 접기' : `다른 프로젝트의 사진 보기 (${others.length}장)`}
              </button>
              {showOthers && <div className="flex flex-wrap gap-2">{others.map((p) => tile(p, true))}</div>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

interface ImageDraft {
  id: string;
  file: File | null;
  previewUrl: string | null;
  imageUrl: string;
  // 이전에 올린 사진을 골랐을 때(새로 올리지 않음): 그 행 id와 미리보기 주소
  savedId: string | null;
  savedUrl: string | null;
  position: ThumbnailPosition;
  effectPrompt: string;
  generating: boolean;
}

function newImageDraft(): ImageDraft {
  return {
    id: crypto.randomUUID(),
    file: null,
    previewUrl: null,
    imageUrl: '',
    savedId: null,
    savedUrl: null,
    position: 'center',
    effectPrompt: '',
    generating: false,
  };
}

const draftHasPhoto = (d: ImageDraft) => !!d.file || !!d.imageUrl.trim() || !!d.savedId;

function DraftForm({
  draft,
  onChange,
  onGenerate,
  busy,
  label,
  library = [],
  currentProjectId = '',
}: {
  draft: ImageDraft;
  onChange: (patch: Partial<ImageDraft>) => void;
  onGenerate: () => void;
  busy: boolean;
  label: string;
  library?: LibraryPhoto[];
  currentProjectId?: string;
}) {
  const shownPreview = draft.previewUrl || draft.savedUrl;
  return (
    <div className="card p-3 grid gap-2 sm:grid-cols-[160px_1fr] items-start">
      <label className="cursor-pointer block">
        {shownPreview ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={shownPreview} alt="" className="w-40 h-40 object-cover rounded bg-paper" />
        ) : (
          <div className="w-40 h-40 rounded bg-paper flex items-center justify-center text-[11px] text-inkSoft text-center px-2 hover:bg-paperLine transition">
            클릭해서 상품 사진 첨부
          </div>
        )}
        <input
          type="file"
          accept="image/*"
          className="hidden"
          onChange={async (e) => {
            const raw = e.target.files?.[0] || null;
            const f = raw ? await shrinkImageForUpload(raw) : null;
            onChange({
              file: f,
              previewUrl: f ? URL.createObjectURL(f) : null,
              imageUrl: f ? '' : draft.imageUrl,
              // 새로 올리면 골라둔 저장 사진은 해제
              ...(f ? { savedId: null, savedUrl: null } : {}),
            });
          }}
        />
      </label>
      <div className="grid gap-1.5">
        {library.length > 0 && (
          <SavedPhotoPicker
            photos={library}
            currentProjectId={currentProjectId}
            pickedIds={draft.savedId ? [draft.savedId] : []}
            onPick={(p) => onChange({ savedId: p.id, savedUrl: p.url, file: null, previewUrl: null, imageUrl: '' })}
          />
        )}
        {draft.savedId && (
          <p className="text-[11px] text-accent">
            이전에 올린 사진을 쓰고 있어요.{' '}
            <button type="button" className="underline" onClick={() => onChange({ savedId: null, savedUrl: null })}>
              선택 해제
            </button>
          </p>
        )}
        <input
          value={draft.imageUrl}
          onChange={(e) =>
            onChange({
              imageUrl: e.target.value,
              file: e.target.value ? null : draft.file,
              previewUrl: e.target.value ? null : draft.previewUrl,
              ...(e.target.value ? { savedId: null, savedUrl: null } : {}),
            })
          }
          placeholder="또는 이미지 URL 붙여넣기 (예: 1688에서 복사한 사진 주소)"
          className="border border-paperLine bg-white px-2 py-1.5 text-xs w-full"
        />
        <UrlWarning url={draft.imageUrl} />
        <label className="text-[11px] text-inkSoft">제품 위치</label>
        <select
          value={draft.position}
          onChange={(e) => onChange({ position: e.target.value as ThumbnailPosition })}
          className="border border-paperLine bg-white px-2 py-1.5 text-xs w-full"
        >
          {(Object.keys(POSITION_LABEL) as ThumbnailPosition[]).map((p) => (
            <option key={p} value={p}>
              {POSITION_LABEL[p]}
            </option>
          ))}
        </select>
        <input
          value={draft.effectPrompt}
          onChange={(e) => onChange({ effectPrompt: e.target.value })}
          placeholder="효과 추가 프롬프트 (선택, 예: 은은한 그림자와 반짝이는 조명 효과 추가해줘)"
          className="border border-paperLine bg-white px-2 py-1.5 text-xs w-full"
        />
        <button
          onClick={onGenerate}
          disabled={busy || !draftHasPhoto(draft)}
          className="btn-primary px-4 py-1.5 text-xs font-semibold disabled:opacity-50 justify-self-start"
        >
          {busy ? '생성 중... (누끼+배치)' : label}
        </button>
      </div>
    </div>
  );
}

// 사용 장면 말로 수정: 서버(actions.ts USE_EDIT_MAX_CHARS)와 같은 글자 수 제한, 누르면 입력칸에 채우는 예시
const USE_EDIT_MAX_CHARS = 300;
const USE_EDIT_EXAMPLES = ['칸막이는 원래 2개야', '선반을 나무색으로', '손은 빼줘'];

function ImageCard({
  img,
  size,
  onRetry,
  onDelete,
  busy,
  selected = false,
  onToggleSelect,
  onPreview,
  onDownload,
  downloading = false,
}: {
  img: any;
  size: string;
  onRetry: (extraPrompt?: string) => void; // 다시 만들 때 덧붙일 요청(선택)
  onDelete: () => void;
  busy: boolean;
  // 여러 장을 골라 한 번에 지우기 위한 선택 상태 (안 넘기면 체크박스 없음)
  selected?: boolean;
  onToggleSelect?: () => void;
  onPreview?: () => void; // 이미지를 눌러 크게 보기
  onDownload?: () => void; // 새 창 없이 바로 내려받기
  downloading?: boolean;
}) {
  // 이미 나온 결과를 처음부터 다시 만들지 않고, 프롬프트로 부분 수정만
  // 하고 싶다는 요청으로 추가함 - 수정도 같은 이미지에 덮어써서 생성/
  // 재시도와 같은 카드 하나로 관리한다.
  const [editing, setEditing] = useState(false);
  const [editPrompt, setEditPrompt] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [editMsg, setEditMsg] = useState<string | null>(null);
  const [isEditPending, startEditTransition] = useTransition();
  // 대표 이미지 종류: 연출샷(일반 판매용) / 누끼(흰 배경, 광고용). 연출컷 유지(staged)는 태그를 붙이지 않는다. 패키지 메인도 같은 태그를 쓴다.
  const isSceneMain = img.kind === 'main' && img.style_spec?.mainScene === true;
  // 사용 장면(일반 판매용): AI가 장면 전체를 그림 (mainUse). 연출샷과 달리 상품도 AI가 다시 그린다.
  const isUseMain = img.kind === 'main' && img.style_spec?.mainUse === true;
  const isCutoutMain =
    img.kind === 'main' &&
    !isSceneMain &&
    !isUseMain &&
    img.style_spec?.staged !== true &&
    // 수량 배지가 붙은 패키지 메인은 광고 규정에 맞지 않으므로 '광고용' 태그를 붙이지 않는다
    !(String(img.color_label || '').startsWith('패키지 ') && / 배지$/.test(String(img.color_label)));
  const isPackageMain = img.kind === 'main' && String(img.color_label || '').startsWith('패키지 ');
  // 실패한 카드를 "다시 생성"할 때 덧붙일 요청(선택)
  const [retryPrompt, setRetryPrompt] = useState('');

  // 효과 프롬프트(AI)로는 "똑같은 띠를 하나 더 반복해달라" 같은 요청이
  // 잘 안 먹혀서, 이미지 안의 한 구간을 그대로 복사해 다른 위치에
  // 붙여넣는 결정적 도구를 별도로 둔다 - 비율(%)로 영역을 지정하고,
  // 미리보기 사각형으로 어디를 복사해서 어디에 붙이는지 보여준다.
  const [duplicating, setDuplicating] = useState(false);
  const [srcTopPct, setSrcTopPct] = useState(0);
  const [srcBottomPct, setSrcBottomPct] = useState(20);
  const [destTopPct, setDestTopPct] = useState(0);
  const [dupError, setDupError] = useState<string | null>(null);
  const [isDupPending, startDupTransition] = useTransition();

  function handleEdit() {
    if (!editPrompt.trim()) return;
    setEditError(null);
    setEditMsg(null);
    startEditTransition(async () => {
      const res = await editThumbnailImage(img.id, editPrompt.trim());
      if (!res || 'error' in res) {
        setEditError(res?.error ?? '요청이 실패했어요. 다시 시도해주세요.');
        return;
      }
      setEditing(false);
      setEditPrompt('');
      setEditMsg('message' in res && res.message ? res.message : null);
    });
  }

  const [mainOnlyError, setMainOnlyError] = useState<string | null>(null);
  const [isMainOnlyPending, startMainOnlyTransition] = useTransition();
  function handleMainOnly() {
    setMainOnlyError(null);
    startMainOnlyTransition(async () => {
      const res = await keepMainSubjectOnly(img.id);
      if (!res || 'error' in res) setMainOnlyError(res?.error ?? '요청이 실패했어요. 다시 시도해주세요.');
    });
  }

  const [revertMsg, setRevertMsg] = useState<string | null>(null);
  const [isRevertPending, startRevertTransition] = useTransition();
  function handleRevert() {
    setRevertMsg(null);
    startRevertTransition(async () => {
      const res = await revertThumbnailImage(img.id);
      if (!res || 'error' in res) setRevertMsg(res?.error ?? '되돌리지 못했어요. 다시 시도해주세요.');
    });
  }

  function handleDuplicate() {
    setDupError(null);
    startDupTransition(async () => {
      const res = await duplicateThumbnailStrip(img.id, {
        sourceTopPct: srcTopPct,
        sourceBottomPct: srcBottomPct,
        destTopPct: destTopPct,
      });
      if (!res || 'error' in res) {
        setDupError(res?.error ?? '요청이 실패했어요. 다시 시도해주세요.');
        return;
      }
      setDuplicating(false);
    });
  }

  return (
    <div
      className={`card p-2 grid gap-1.5 justify-items-center relative ${
        selected ? '!outline-2 !outline-accent bg-accentBg/40' : ''
      }`}
    >
      {onToggleSelect && (
        <label
          className="absolute top-3 left-3 z-10 w-7 h-7 rounded-md bg-white/90 border border-paperLine shadow-sm flex items-center justify-center cursor-pointer"
          title="선택 (여러 장 한 번에 삭제)"
        >
          <input
            type="checkbox"
            checked={selected}
            onChange={onToggleSelect}
            className="w-4 h-4 accent-[#F5285C]"
            aria-label="이 이미지 선택"
          />
        </label>
      )}
      {img.output_image_url ? (
        <div
          className={`${size} relative ${onPreview && !duplicating ? 'cursor-zoom-in' : ''}`}
          onClick={onPreview && !duplicating ? onPreview : undefined}
          title={onPreview && !duplicating ? '눌러서 크게 보기' : undefined}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={img.output_image_url}
            alt="썸네일"
            className="absolute inset-0 w-full h-full object-contain rounded bg-paper border border-paperLine"
          />
          {duplicating && (
            <>
              <div
                className="absolute left-0 right-0 border-2 border-blue-500 bg-blue-500/20 pointer-events-none"
                style={{ top: `${srcTopPct}%`, height: `${Math.max(0, srcBottomPct - srcTopPct)}%` }}
              />
              <div
                className="absolute left-0 right-0 border-2 border-red-500 pointer-events-none"
                style={{ top: `${destTopPct}%`, height: `${Math.max(0, srcBottomPct - srcTopPct)}%` }}
              />
            </>
          )}
        </div>
      ) : img.error ? (
        <button
          onClick={() => onRetry(retryPrompt.trim() || undefined)}
          disabled={busy}
          className={`${size} rounded bg-warnBg flex items-center justify-center text-xs text-warn font-semibold text-center px-2 disabled:opacity-50`}
        >
          {busy ? '재시도 중...' : '실패 - 다시 생성'}
        </button>
      ) : (
        <div className={`${size} rounded bg-paper flex items-center justify-center text-xs text-inkSoft`}>생성 중...</div>
      )}
      {img.error && <p className="text-[10px] text-warn text-center px-1 max-w-[16rem]">{img.error}</p>}
      {img.error && !img.output_image_url && (
        <textarea
          value={retryPrompt}
          onChange={(e) => setRetryPrompt(e.target.value)}
          rows={2}
          placeholder="다시 생성할 때 요청할 내용 (선택, 예: 배경을 더 밝게, 상품을 크게)"
          className="border border-paperLine bg-white px-2 py-1.5 text-[11px] w-full"
        />
      )}
      {isSceneMain ? (
        <>
          <p className="text-[11px] font-semibold text-inkSoft">연출샷 · 일반 판매용</p>
          <p className="text-[10px] text-red-600 text-center px-1 max-w-[16rem]">광고 대표 이미지로 쓰면 반려 위험</p>
        </>
      ) : isUseMain ? (
        <>
          <p className="text-[11px] font-semibold text-inkSoft">{img.style_spec?.packageUnits ? `패키지 사용 장면 (${img.style_spec.packageUnits}개) · 일반 판매용` : '사용 장면 · 일반 판매용'}</p>
          <p className="text-[10px] text-red-600 text-center px-1 max-w-[16rem]">광고 대표 이미지로 쓰면 반려 위험 · 상품이 원본과 다를 수 있어요{img.style_spec?.packageUnits ? ' · 상품 개수를 꼭 세어보세요' : ''}</p>
        </>
      ) : img.style_spec?.shot ? (
        <p className="text-[11px] text-inkSoft text-center px-1 max-w-[16rem]">
          컷: {img.style_spec.shot.title}
          {img.style_spec.copy?.headline ? ` · "${img.style_spec.copy.headline}"` : ''}
        </p>
      ) : (
        <>
          {isCutoutMain && <p className="text-[11px] font-semibold text-inkSoft">누끼 · 광고용</p>}
          <p className="text-[11px] text-inkSoft">{POSITION_LABEL[img.product_position as ThumbnailPosition] || '정중앙'}</p>
        </>
      )}
      {img.effect_prompt && <p className="text-[10px] text-inkSoft text-center px-1">효과: {img.effect_prompt}</p>}
      <div className="flex gap-2">
        {img.output_image_url && (
          <>
            {onPreview && (
              <button onClick={onPreview} className="text-[11px] text-accent font-semibold" title="크게 보기">
                확대
              </button>
            )}
            {onDownload ? (
              <button
                onClick={onDownload}
                disabled={downloading}
                className="text-[11px] text-accent underline disabled:opacity-50"
                title="새 창 없이 바로 저장해요"
              >
                {downloading ? '받는 중...' : '다운로드'}
              </button>
            ) : (
              <a href={img.output_image_url} download target="_blank" rel="noreferrer" className="text-[11px] text-accent underline">
                다운로드
              </a>
            )}
            <button
              onClick={() => {
                setEditing((v) => !v);
                setEditError(null);
              }}
              className="text-[11px] text-accent font-semibold"
            >
              {editing ? '취소' : '수정'}
            </button>
            {!img.style_spec?.shot && !isSceneMain && !isUseMain && img.input_image_url && (
              <button
                onClick={handleMainOnly}
                disabled={isMainOnlyPending}
                title="사진에 여러 조각이 섞여 있을 때 가장 큰 상품 하나만 남겨요"
                className="text-[11px] text-accent font-semibold disabled:opacity-50"
              >
                {isMainOnlyPending ? '처리 중...' : '대표 상품만'}
              </button>
            )}
            <button
              onClick={handleRevert}
              disabled={isRevertPending}
              title="수정하거나 다시 만들기 전 버전으로 되돌려요 (다시 누르면 원래대로)"
              className="text-[11px] text-accent font-semibold disabled:opacity-50"
            >
              {isRevertPending ? '되돌리는 중...' : '되돌리기'}
            </button>
            <button
              onClick={() => {
                setDuplicating((v) => !v);
                setDupError(null);
              }}
              className="text-[11px] text-accent font-semibold"
            >
              {duplicating ? '취소' : '조각 복제'}
            </button>
          </>
        )}
        <button onClick={onDelete} className="text-[11px] text-inkSoft hover:text-red-700">
          삭제
        </button>
      </div>
      {revertMsg && <p className="text-[10px] text-warn text-center px-1 max-w-[16rem]">{revertMsg}</p>}
      {editMsg && <p className="text-[10px] text-profit text-center px-1 max-w-[16rem]">{editMsg}</p>}
      {mainOnlyError && <p className="text-[10px] text-warn text-center px-1 max-w-[16rem]">{mainOnlyError}</p>}
      {editing && img.output_image_url && (
        <div className="grid gap-1.5 w-full">
          <textarea
            value={editPrompt}
            onChange={(e) => setEditPrompt(e.target.value)}
            rows={2}
            maxLength={isUseMain ? USE_EDIT_MAX_CHARS : undefined}
            placeholder={
              isUseMain
                ? '원본과 다른 부분을 말로 알려주세요 (예: 오른쪽 칸막이를 지워줘. 칸막이는 원래 2개야 / 선반을 나무색으로 / 손은 빼줘)'
                : !isSceneMain && String(img.color_label || '').startsWith('패키지 ') && / 배지$/.test(String(img.color_label))
                  ? '수정할 내용을 입력하세요 (예: 수량 숫자 크게 / 배지를 왼쪽 위로 / x5로 표기 / 배지 없애줘)'
                  : '수정할 내용을 입력하세요 (예: 그림자를 더 연하게 해줘, 제품을 살짝 왼쪽으로 옮겨줘)'
            }
            className="border border-paperLine bg-white px-2 py-1.5 text-[11px] w-full"
          />
          {isUseMain && (
            <>
              <div className="flex flex-wrap gap-1">
                {USE_EDIT_EXAMPLES.map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setEditPrompt(t)}
                    className="text-[10px] border border-paperLine rounded px-1.5 py-0.5 text-inkSoft hover:bg-paper"
                  >
                    {t}
                  </button>
                ))}
              </div>
              <p className="text-[10px] text-inkSoft">
                {editPrompt.length}/{USE_EDIT_MAX_CHARS}자 · 수정 1번에 약 1분 걸려요
              </p>
            </>
          )}
          <button
            onClick={handleEdit}
            disabled={isEditPending || !editPrompt.trim()}
            className="btn-primary py-1 text-[11px] font-semibold disabled:opacity-50"
          >
            {isEditPending ? '수정 중...' : '수정 적용'}
          </button>
          {isSceneMain && isPackageMain && (
            <p className="text-[10px] text-red-600 font-semibold">
              ⚠ 패키지 연출샷은 AI가 이미지를 다시 그려 상품 개수·색·배치가 바뀔 수 있어요. 수량이 틀리면 판매 문제가 되니 수정 후 패키지 구성과 꼭 비교해 확인하세요. 배지 수정은 연출샷에서 쓸 수 없어요.
            </p>
          )}
          {isSceneMain && (
            <p className="text-[10px] text-warn">
              AI가 이미지를 다시 그려 상품이 달라질 수 있어요. 수정한 뒤 원본 사진과 꼭 비교해 확인해주세요. 상품 그대로 배경만 새로 만들려면 위 &quot;한 번에 만들기&quot;에서 연출샷을 다시 만드세요.
            </p>
          )}
          {isUseMain && (
            <>
              <p className="text-[10px] text-warn">
                지금 이미지에서 말한 부분만 고치고, 상품은 원본 사진 기준으로 맞춰요. 상품 자체(색·모양·부품 추가/삭제)를 바꾸는 요청은 받지 않아요. 수정 뒤에도 원본 사진과 꼭 비교해 확인해주세요.
              </p>
              <button
                type="button"
                onClick={() => onRetry()}
                disabled={busy}
                title="말로 고쳐도 상품이 계속 다르면, 알려준 부품 개수를 반영해 원본 사진으로 처음부터 다시 그려요 (약 1~2분)"
                className="border border-paperLine bg-white py-1 text-[11px] font-semibold text-accent disabled:opacity-50"
              >
                {busy ? '다시 만드는 중...' : '원본 기준으로 다시 만들기'}
              </button>
              {img.style_spec?.packageUnits > 0 && (
                <p className="text-[10px] text-red-600 font-semibold">
                  패키지 사용 장면은 말로 수정하면 상품 개수({img.style_spec.packageUnits}개)가 틀어질 수 있어서 수정이 막혀 있어요. 위 버튼(또는 다시 생성)으로 처음부터 다시 만들어주세요.
                </p>
              )}
            </>
          )}
          {editError && <p className="text-[10px] text-warn">{editError}</p>}
        </div>
      )}
      {duplicating && img.output_image_url && (
        <div className="grid gap-1.5 w-full">
          <p className="text-[10px] text-inkSoft">
            파란 영역(복사할 구간)을 빨간 영역(붙여넣을 위치)으로 복제해요. 반복되는 띠 하나를 더 추가할 때 써요.
          </p>
          <label className="text-[10px] text-inkSoft grid gap-0.5">
            복사할 구간 - 시작 {srcTopPct}%
            <input
              type="range"
              min={0}
              max={99}
              value={srcTopPct}
              onChange={(e) => setSrcTopPct(Math.min(Number(e.target.value), srcBottomPct - 1))}
            />
          </label>
          <label className="text-[10px] text-inkSoft grid gap-0.5">
            복사할 구간 - 끝 {srcBottomPct}%
            <input
              type="range"
              min={1}
              max={100}
              value={srcBottomPct}
              onChange={(e) => setSrcBottomPct(Math.max(Number(e.target.value), srcTopPct + 1))}
            />
          </label>
          <label className="text-[10px] text-inkSoft grid gap-0.5">
            붙여넣을 위치 - 시작 {destTopPct}%
            <input
              type="range"
              min={0}
              max={99}
              value={destTopPct}
              onChange={(e) => setDestTopPct(Number(e.target.value))}
            />
          </label>
          <button
            onClick={handleDuplicate}
            disabled={isDupPending}
            className="btn-primary py-1 text-[11px] font-semibold disabled:opacity-50"
          >
            {isDupPending ? '복제 중...' : '복제 적용'}
          </button>
          {dupError && <p className="text-[10px] text-warn">{dupError}</p>}
        </div>
      )}
    </div>
  );
}

function ProjectEditor({
  project,
  styleBrief,
  onClose,
  library = [],
}: {
  project: any;
  styleBrief?: any; // category_style_briefs 행 (이 프로젝트 카테고리에 학습된 스타일)
  onClose: () => void;
  library?: LibraryPhoto[]; // 이전에 올려서 저장돼 있는 상품 사진들 (모든 프로젝트)
}) {
  const [isPending, startTransition] = useTransition();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [styleMsg, setStyleMsg] = useState<string | null>(null);
  const [mainDraft, setMainDraft] = useState<ImageDraft>(newImageDraft());
  const [additionalDrafts, setAdditionalDrafts] = useState<ImageDraft[]>([newImageDraft()]);

  // URL/사진 하나만 넣으면 매번 "+ 행 추가"로 직접 여러 장을 만들지
  // 않아도, 메인 썸네일 1장 + 추가 이미지 3~7장을 자동으로 한 번에
  // 만들어주는 일괄 생성 - 요청: "URL을 넣으면 메인 하나와 추가
  // 이미지를 최소 3~7가지를 만들어줘야해".
  const [batchFiles, setBatchFiles] = useState<File[]>([]);
  const [batchPreviews, setBatchPreviews] = useState<string[]>([]);
  // 사진마다 색상을 태그해두면, 같은 색상끼리 묶어서 색상별로 완전히
  // 별도 세트(메인+추가)를 만들어준다("색상마다 완전히 별도 세트로
  // 생성해달라"는 요청) - 같은 색상 중 먼저 선택한 사진이 그 색상의
  // 메인이 된다. 비워두면(태그 없음) 기존처럼 전체가 한 세트로 묶인다.
  const [batchColorLabels, setBatchColorLabels] = useState<string[]>([]);
  // 이전에 올린 사진을 골라 넣은 칸이면 그 사진의 행 id(아니면 null). batchFiles/batchPreviews와
  // 같은 순서의 칸이고, 이 칸의 batchFiles 항목은 자리만 채우는 빈 파일이다(서버엔 id만 보낸다).
  const [batchSavedIds, setBatchSavedIds] = useState<(string | null)[]>([]);
  const [batchUrl, setBatchUrl] = useState('');
  // 색상(묶음)마다 만들 추가 이미지 개수. 키는 색상 라벨('' = 색상 미지정/URL 입력).
  // 아직 안 건드린 색상은 기본 5장.
  const [batchCounts, setBatchCounts] = useState<Record<string, number>>({});
  // 패키지(세트) 구성: 예) 검정 1 + 회색 1을 한 패키지로 파는 상품. 구성 그대로 한 장에 담은 메인 + 추가 이미지를 만든다.
  const [packages, setPackages] = useState<{ id: string; items: { color: string; qty: number }[]; additional: number; template?: TemplateChoice; flip?: boolean; badge?: boolean; badgeShape?: BadgeShape; badgeColor?: BadgeColor }[]>([]);
  const [packageOnly, setPackageOnly] = useState(false);
  const [productNote, setProductNote] = useState('');
  // 메인 썸네일에 적용할 요청(선택). 메인은 쿠팡 규정대로 흰 배경이라 기본은 비워둔다.
  const [mainPrompt, setMainPrompt] = useState('');
  // 패션의류·잡화: 쿠팡이 연출컷(원본 배경)을 허용하는 카테고리라 메인을 흰 배경으로 바꾸지 않고 원본 사진을 상품 중심으로 잘라 만든다
  const [stagedMain, setStagedMain] = useState(false);
  // 대표 이미지 종류: 누끼(흰 배경, 광고용, 기본) / 연출샷(일반 판매용, AI가 배경만 만들고 상품은 원본 그대로) / 둘 다
  // 사용 장면(use): AI가 사진을 참고해 상품 여러 개 + 소품까지 장면 전체를 그림 (단독 선택, 패키지(세트)는 구성 수량대로 그렸는지 개수 검사)
  const [mainMode, setMainMode] = useState<'cutout' | 'scene' | 'both' | 'use'>('cutout');
  // "사람이 착용한 모습" 연출 (사용 장면에서만 의미가 있다. 얼굴은 그리지 않는다)
  const [allowBody, setAllowBody] = useState(false);
  // 일괄 생성이 여러 요청으로 나뉘어 돌 때 지금 어디까지 왔는지
  const [batchProgress, setBatchProgress] = useState('');
  // 장면을 AI가 학습한 스타일/기본 구성에 맡기지 않고 직접 입력하고 싶을 때
  // ("추가 이미지에다가 프롬프트를 내가 입력할 수 있어야해"라는 요청으로 추가) -
  // 입력하면 모든 추가 이미지가 이 장면 하나로 만들어진다.
  const [customScenePrompt, setCustomScenePrompt] = useState('');
  // 참고 이미지(최대 5장): 추가 이미지를 이런 분위기로 만들고 싶을 때 첨부한다. 위 분위기 문구와 같이 분석해서 스타일로 쓴다.
  const [referenceFiles, setReferenceFiles] = useState<File[]>([]);
  const [referencePreviews, setReferencePreviews] = useState<string[]>([]);
  const referenceInputRef = useRef<HTMLInputElement>(null);
  // 마지막 일괄 생성에서 참고 이미지로 만든 스타일 - "추가 이미지 더 만들기"가 같은 스타일을 다시 쓴다
  const [referenceBrief, setReferenceBrief] = useState<any>(null);
  const [batchResult, setBatchResult] = useState<string | null>(null);
  // 적어둔 입력(URL·수량·패키지·메모)은 만들기를 돌린 뒤에도 남기고, 돌릴 때마다 기록해서 이전 입력으로 되돌릴 수 있게 한다
  const savedForm = useSavedForm(
    `thumb:${project.id}`,
    // mainMode는 저장·복원하지 않는다 (새 상품에서 실수로 연출샷만 만드는 것을 막으려고 항상 누끼로 시작)
    { batchUrl, batchCounts, packages, packageOnly, productNote, mainPrompt, stagedMain, customScenePrompt },
    (v) => {
      if (typeof v.mainPrompt === 'string') setMainPrompt(v.mainPrompt);
      if (typeof v.stagedMain === 'boolean') setStagedMain(v.stagedMain);
      if (typeof v.batchUrl === 'string') setBatchUrl(v.batchUrl);
      if (v.batchCounts && typeof v.batchCounts === 'object') setBatchCounts(v.batchCounts as Record<string, number>);
      if (Array.isArray(v.packages)) {
        setPackages(
          (v.packages as any[]).map((p) => ({ ...p, template: p.template ?? (p.layout === 'hero' ? 'hero-side' : 'grid') })) as typeof packages
        );
      }
      if (typeof v.packageOnly === 'boolean') setPackageOnly(v.packageOnly);
      if (typeof v.productNote === 'string') setProductNote(v.productNote);
      if (typeof v.customScenePrompt === 'string') setCustomScenePrompt(v.customScenePrompt);
    }
  );
  const [batchNotes, setBatchNotes] = useState<string[]>([]);
  const batchFileInputRef = useRef<HTMLInputElement>(null);

  // 메인은 그대로 두고 추가 이미지만 몇 장 더 만들기 - 사진을 다시 올릴 필요 없이
  // 저장해둔 메인의 원본 사진을 재사용한다. 키는 색상 라벨('' = 색상 미지정).
  const [moreCounts, setMoreCounts] = useState<Record<string, number>>({});
  const [moreResult, setMoreResult] = useState<Record<string, string>>({});
  const [morePrompt, setMorePrompt] = useState('');

  // 일괄 생성 박스의 카테고리(쿠팡 검색어) - 이걸로 인기상품을 분석해서 참고한다.
  // 위쪽 카테고리 설정과 같은 값이라, 거기서 바꾸면 여기도 따라가게 동기화한다.
  const [batchCategory, setBatchCategory] = useState(project.category || '');
  useEffect(() => {
    setBatchCategory(project.category || '');
  }, [project.category]);

  // 여러 장 선택해서 한 번에 삭제
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [deleteMsg, setDeleteMsg] = useState<string | null>(null);
  const toggleSelect = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const selectMany = (ids: string[], on: boolean) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const DEFAULT_ADDITIONAL = 5;
  const MAX_ADDITIONAL = 8;
  // 올린 사진들이 어떤 색상 묶음으로 나뉘는지 (서버가 묶는 규칙과 같다: 라벨 같은
  // 사진끼리, 라벨 없는 사진은 한 묶음). URL 입력이면 묶음 하나.
  const batchColorKeys: string[] =
    batchFiles.length > 0
      ? Array.from(new Set(batchFiles.map((_, i) => (batchColorLabels[i] || '').trim())))
      : [''];
  const batchPhotoCount = (key: string) =>
    batchFiles.filter((_, i) => (batchColorLabels[i] || '').trim() === key).length;
  const batchCountOf = (key: string) => Math.min(MAX_ADDITIONAL, Math.max(0, batchCounts[key] ?? DEFAULT_ADDITIONAL));
  const batchAdditionalTotal = batchColorKeys.reduce((sum, k) => sum + batchCountOf(k), 0);
  // 패키지에 쓸 수 있는 색상 = 사진에 색상 라벨을 적은 색상
  const packageColors = batchColorKeys.filter((k) => k);
  const patchPackage = (id: string, fn: (p: (typeof packages)[number]) => (typeof packages)[number]) =>
    setPackages((prev) => prev.map((p) => (p.id === id ? fn(p) : p)));
  const validPackages = packages
    .map((p) => ({ ...p, items: p.items.filter((i) => i.color && packageColors.includes(i.color) && i.qty >= 1) }))
    .filter((p) => p.items.length > 0);
  const packageUnitCount = (p: { items: { qty: number }[] }) => p.items.reduce((s, i) => s + i.qty, 0);
  const usePackageOnly = packageOnly && validPackages.length > 0;
  // 패키지 1개당 만들어지는 메인 장수
  const pkgMainPer = mainMode === 'both' ? 2 : 1;
  const hasPhoto = batchFiles.length > 0 || !!batchUrl.trim();
  // 이번에 만들 장수 (서버가 만드는 규칙과 같다: 패키지만 만들기면 색상별 메인·추가는 만들지 않는다)
  const colorMainCount = usePackageOnly ? 0 : batchColorKeys.length * pkgMainPer;
  const colorAddCount = usePackageOnly ? 0 : batchAdditionalTotal;
  const pkgMainCount = validPackages.length * pkgMainPer;
  const pkgAddCount = validPackages.reduce((s, p) => s + p.additional, 0);
  const totalCount = colorMainCount + pkgMainCount + colorAddCount + pkgAddCount;
  const noOutput = totalCount === 0;
  // 대표 이미지가 누끼뿐이고 추가 이미지도 없으면 스타일 학습(쿠팡 인기상품 분석·참고 이미지 분석)은 쓸 데가 없다
  const skipStyle = colorAddCount + pkgAddCount === 0 && mainMode === 'cutout';
  const setBatchCountFor = (key: string, value: number) =>
    setBatchCounts((prev) => ({
      ...prev,
      [key]: Math.min(MAX_ADDITIONAL, Math.max(0, Number.isFinite(value) ? Math.round(value) : DEFAULT_ADDITIONAL)),
    }));
  const moreCountOf = (key: string) => Math.min(MAX_ADDITIONAL, Math.max(1, moreCounts[key] ?? DEFAULT_ADDITIONAL));
  const setMoreCountFor = (key: string, value: number) =>
    setMoreCounts((prev) => ({
      ...prev,
      [key]: Math.min(MAX_ADDITIONAL, Math.max(1, Number.isFinite(value) ? Math.round(value) : DEFAULT_ADDITIONAL)),
    }));

  const images: any[] = project.thumbnail_images || [];
  // 같은 색상에 메인이 둘(누끼·연출샷)일 수 있어서, 누끼가 앞에 오게 정렬한다
  const mainImages = sortMainRowsCutoutFirst(images.filter((i) => i.kind === 'main'));
  const additionalImages = [...images.filter((i) => i.kind === 'additional')].sort((a, b) => a.position - b.position);
  // 색상 라벨별로 묶어서 보여준다 - 라벨이 없는(null) 기존 데이터는
  // 그대로 "기본" 그룹 하나로 표시돼서 이전 화면과 동일하게 보인다.
  const colorGroupKeys = Array.from(
    new Set([...mainImages, ...additionalImages].map((i) => i.color_label || ''))
  ).sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)));

  function handleGenerateMain() {
    if (!draftHasPhoto(mainDraft)) return;
    setError(null);
    const fd = new FormData();
    if (mainDraft.file) fd.set('image', mainDraft.file);
    else if (mainDraft.savedId) fd.set('savedPhotoId', mainDraft.savedId);
    else fd.set('imageUrl', mainDraft.imageUrl.trim());
    fd.set('productPosition', mainDraft.position);
    fd.set('effectPrompt', mainDraft.effectPrompt);
    setBusyId('main-draft');
    startTransition(async () => {
      const res = await addThumbnailImage(project.id, 'main', 0, fd);
      setBusyId(null);
      if (!res || 'error' in res) {
        setError(res?.error ?? '요청이 실패했어요. 다시 시도해주세요.');
        return;
      }
      setMainDraft(newImageDraft());
    });
  }

  function handleGenerateAdditional(draft: ImageDraft) {
    if (!draftHasPhoto(draft)) return;
    setError(null);
    const fd = new FormData();
    if (draft.file) fd.set('image', draft.file);
    else if (draft.savedId) fd.set('savedPhotoId', draft.savedId);
    else fd.set('imageUrl', draft.imageUrl.trim());
    fd.set('productPosition', draft.position);
    fd.set('effectPrompt', draft.effectPrompt);
    setBusyId(draft.id);
    startTransition(async () => {
      const res = await addThumbnailImage(project.id, 'additional', additionalImages.length, fd);
      setBusyId(null);
      if (!res || 'error' in res) {
        setError(res?.error ?? '요청이 실패했어요. 다시 시도해주세요.');
        return;
      }
      setAdditionalDrafts((prev) => prev.filter((d) => d.id !== draft.id));
      setAdditionalDrafts((prev) => (prev.length === 0 ? [newImageDraft()] : prev));
    });
  }

  // 요청 하나가 100초를 넘으면 Cloudflare가 연결을 끊어서 결과가 오지 않고(화면엔 "요청이 실패했어요"), 서버가 만들던 이미지도 안 보였다.
  // 그래서 색상별 대표 → 패키지 대표 → 추가 이미지 순으로 작은 요청 여러 개로 나눠 보낸다(각 요청이 100초 안에 끝나게).
  // 어느 한 단계가 실패해도 나머지는 계속 만들고, 실패한 단계는 안내에 따로 적는다.
  function handleBatchGenerate() {
    if (!hasPhoto || noOutput) return;
    savedForm.snapshot();
    setError(null);
    setBatchResult(null);
    setBatchNotes([]);
    setBatchProgress('');

    // 색상 라벨이 같은 사진끼리 서버에서 그룹으로 묶여서, 같은 라벨 중 먼저 온 사진이 그 색상의 메인이 된다.
    const photoIdxFor = (key: string): number[] | null =>
      batchFiles.length === 0 ? null : batchFiles.map((_, i) => i).filter((i) => (batchColorLabels[i] || '').trim() === key);
    // 대표가 누끼뿐이면 스타일(인기상품·참고 이미지 분석)은 대표 만들기에 필요 없다. 참고 이미지 분석은 첫 요청에서만 하고
    // 그 결과(referenceBrief)를 추가 이미지 단계에 넘긴다.
    const needRefAnalysis = referenceFiles.length > 0 && colorAddCount + pkgAddCount > 0;
    const skipFor = (isFirst: boolean) => mainMode === 'cutout' && !(isFirst && needRefAnalysis);
    const makeForm = (photoIdx: number[] | null, isFirst: boolean): FormData => {
      const fd = new FormData();
      if (batchFiles.length > 0) {
        // 새로 올린 사진은 파일로, 이전에 올린 사진을 고른 칸은 행 id로 보내고, 고른 순서는 photoOrder('f'=파일, 's'=저장된 사진)로 알린다.
        const order: ('f' | 's')[] = [];
        const savedPhotos: { id: string; colorLabel: string }[] = [];
        batchFiles.forEach((f, i) => {
          if (photoIdx && !photoIdx.includes(i)) return;
          const savedId = batchSavedIds[i];
          if (savedId) {
            order.push('s');
            savedPhotos.push({ id: savedId, colorLabel: (batchColorLabels[i] || '').trim() });
          } else {
            order.push('f');
            fd.append('images', f);
            fd.append('colorLabels', batchColorLabels[i] || '');
          }
        });
        fd.set('photoOrder', JSON.stringify(order));
        fd.set('savedPhotos', JSON.stringify(savedPhotos));
      } else {
        fd.set('imageUrl', batchUrl.trim());
      }
      fd.set('category', batchCategory.trim());
      fd.set('productNote', productNote.trim());
      fd.set('mainPrompt', mainPrompt.trim());
      if (stagedMain) fd.set('mainStyle', 'staged');
      fd.set('mainMode', mainMode);
      if (allowBody && mainMode === 'use') fd.set('allowBody', '1');
      if (skipFor(isFirst)) {
        fd.set('skipStyle', '1');
      } else if (isFirst && referenceFiles.length > 0) {
        fd.set('customPrompt', customScenePrompt.trim());
        referenceFiles.forEach((f) => fd.append('referenceImages', f));
      }
      fd.set('additionalCount', '0'); // 추가 이미지는 대표가 만들어진 뒤 따로 만든다
      return fd;
    };

    type BatchRes = Awaited<ReturnType<typeof generateThumbnailBatch>>;
    const steps: { title: string; run: (isFirst: boolean) => Promise<BatchRes> }[] = [];
    if (!usePackageOnly) {
      for (const key of batchColorKeys) {
        steps.push({
          title: key ? `${key} 대표 이미지` : '대표 이미지',
          run: (isFirst) => {
            const fd = makeForm(photoIdxFor(key), isFirst);
            fd.set('packages', '[]');
            fd.set('additionalCounts', JSON.stringify({ [key]: 0 }));
            return generateThumbnailBatch(project.id, fd);
          },
        });
      }
    }
    for (const p of validPackages) {
      const title = packageLabel({ items: p.items, additional: 0, template: p.template, flip: p.flip, badge: !!p.badge });
      steps.push({
        title: `${title} 대표 이미지`,
        run: (isFirst) => {
          const fd = makeForm(null, isFirst);
          fd.set('packages', JSON.stringify([{ items: p.items, additional: 0, template: p.template, flip: p.flip, badge: p.badge, badgeShape: p.badgeShape, badgeColor: p.badgeColor }]));
          fd.set('packageOnly', '1');
          fd.set('additionalCounts', '{}');
          return generateThumbnailBatch(project.id, fd);
        },
      });
    }

    // 추가 이미지 작업: 색상별, 패키지별. 한 번에 3장씩 끊어서 요청한다.
    const addJobs: { title: string; key: string; count: number }[] = [];
    if (!usePackageOnly) {
      for (const k of batchColorKeys) if (batchCountOf(k) > 0) addJobs.push({ title: k || '추가 이미지', key: k, count: batchCountOf(k) });
    }
    for (const p of validPackages) {
      if (p.additional <= 0) continue;
      // 서버가 만드는 패키지 메인 라벨과 같게 계산한다 (배지는 누끼 메인에만 붙는다)
      const key = packageLabel({ items: p.items, additional: p.additional, template: p.template, flip: p.flip, badge: !!p.badge && (mainMode === 'cutout' || mainMode === 'both') });
      addJobs.push({ title: `${key} 추가 이미지`, key, count: p.additional });
    }
    const addChunks: { title: string; key: string; n: number }[] = [];
    for (const j of addJobs) for (let left = j.count; left > 0; left -= 3) addChunks.push({ title: j.title, key: j.key, n: Math.min(3, left) });
    const totalSteps = steps.length + addChunks.length;

    setBusyId('batch');
    startTransition(async () => {
      const NO_RESPONSE =
        '서버 응답이 끝까지 오지 않았어요(오래 걸려 연결이 끊겼을 수 있어요). 이미지가 만들어졌을 수 있으니 화면을 새로고침해서 확인해 주세요.';
      const notes: string[] = [];
      const sum = { mainOk: 0, mainTotal: 0, pkgOk: 0, pkgTotal: 0, addOk: 0, addTotal: 0 };
      let refBrief: any = null;
      let style: { kind: string; count: number; galleryImages: number | null } | null = null;
      let anyOk = false;
      let step = 0;

      for (let i = 0; i < steps.length; i++) {
        step++;
        setBatchProgress(`(${step}/${totalSteps}) ${steps[i].title} 만드는 중...`);
        let res: BatchRes | undefined;
        try {
          res = await steps[i].run(i === 0);
        } catch {
          res = undefined;
        }
        if (!res || 'error' in res) {
          notes.push(`⚠ ${steps[i].title}: ${res?.error ?? NO_RESPONSE}`);
          continue;
        }
        anyOk = true;
        sum.mainOk += res.mainOk;
        sum.mainTotal += res.mainTotal;
        sum.pkgOk += res.packageOk;
        sum.pkgTotal += res.packageTotal;
        notes.push(...res.notes);
        if (!refBrief && res.referenceBrief) refBrief = res.referenceBrief;
        if (!style) style = { kind: res.styleKind, count: res.styleSourceCount, galleryImages: res.styleAnalysis ? res.styleAnalysis.galleryImages : null };
      }

      for (const c of addChunks) {
        step++;
        setBatchProgress(`(${step}/${totalSteps}) ${c.title} ${c.n}장 만드는 중...`);
        let r: Awaited<ReturnType<typeof generateMoreAdditionalImages>> | undefined;
        try {
          r = await generateMoreAdditionalImages(project.id, c.key, c.n, productNote.trim(), customScenePrompt.trim(), refBrief ? JSON.stringify(refBrief) : '');
        } catch {
          r = undefined;
        }
        if (!r || 'error' in r) {
          sum.addTotal += c.n;
          notes.push(`⚠ ${c.title} ${c.n}장: ${r?.error ?? NO_RESPONSE}`);
          continue;
        }
        anyOk = true;
        sum.addOk += r.ok;
        sum.addTotal += r.total;
      }

      setBatchProgress('');
      setBusyId(null);
      const uniqueNotes = Array.from(new Set(notes));
      if (!anyOk) {
        setBatchNotes(uniqueNotes);
        setError('만들기 요청이 모두 실패했어요. 아래 안내를 확인하고 다시 시도해주세요.');
        return;
      }
      if (!skipStyle && refBrief) setReferenceBrief(refBrief);
      const styleText =
        skipStyle || sum.addTotal === 0 || !style
          ? ''
          : style.kind === 'reference'
            ? ` (참고 이미지 ${style.count}장을 분석한 스타일 적용)`
            : style.kind === 'learned'
              ? ` (쿠팡 인기상품 ${style.count}개 분석${style.galleryImages != null ? ` · 갤러리 이미지 ${style.galleryImages}장` : ''} 스타일 적용)`
              : ' (범용 기본 구성 - 쿠팡 참고 없음)';
      setBatchResult(
        `메인 썸네일 ${sum.mainOk}/${sum.mainTotal}장` +
          (sum.pkgTotal > 0 ? ` · 패키지 ${sum.pkgOk}/${sum.pkgTotal}개` : '') +
          (sum.addTotal > 0 ? ` · 추가 이미지 ${sum.addOk}/${sum.addTotal}장` : '') +
          ` 생성 완료${styleText}`
      );
      setBatchNotes(uniqueNotes);
      setBatchFiles([]);
      setBatchPreviews([]);
      setBatchColorLabels([]);
      setBatchSavedIds([]);
      setBatchCounts({});
      setPackages([]);
      setPackageOnly(false);
      setBatchUrl('');
    });
  }

  function handleGenerateMore(colorKey: string) {
    setError(null);
    const count = moreCountOf(colorKey);
    const busyKey = `more:${colorKey}`;
    setMoreResult((prev) => ({ ...prev, [colorKey]: '' }));
    setBusyId(busyKey);
    startTransition(async () => {
      const res = await generateMoreAdditionalImages(
        project.id,
        colorKey,
        count,
        productNote,
        morePrompt,
        referenceBrief ? JSON.stringify(referenceBrief) : ''
      );
      setBusyId(null);
      if (!res || 'error' in res) {
        setError(res?.error ?? '요청이 실패했어요. 다시 시도해주세요.');
        return;
      }
      setMoreResult((prev) => ({ ...prev, [colorKey]: `추가 이미지 ${res.ok}/${res.total}장 더 생성 완료` }));
    });
  }

  function handleRelearn() {
    setError(null);
    setStyleMsg(null);
    setBusyId('relearn');
    startTransition(async () => {
      const res = await relearnStyle(project.id);
      setBusyId(null);
      if (!res || 'error' in res) {
        setError(res?.error ?? '요청이 실패했어요. 다시 시도해주세요.');
        return;
      }
      setStyleMsg(
        `쿠팡 인기상품 ${res.sourceCount}개를 분석해서 스타일을 새로 학습했어요.` +
          (res.analysis
            ? res.analysis.galleryImages > 0
              ? ` (상품 ${res.analysis.galleryProducts}개의 추가 이미지 ${res.analysis.galleryImages}장 포함)`
              : ' 다만 상품 페이지의 추가 이미지는 읽지 못해서 대표 이미지만 분석했어요.'
            : '') +
          (res.warning ? ` ${res.warning}` : '')
      );
    });
  }

  // 존재하지 않게 된 이미지는 선택에서 빼서 개수가 어긋나지 않게 한다
  const existingIds = new Set<string>((project.thumbnail_images || []).map((i: any) => i.id));
  const selectedList = Array.from(selectedIds).filter((id) => existingIds.has(id));

  // 다운로드 순서/이름: 메인 -> 추가 이미지 (화면에 보이는 순서와 같게 번호를 붙인다)
  const downloadables = [...mainImages, ...additionalImages]
    .filter((i) => i.output_image_url)
    .map((i, idx) => {
      const isMain = i.kind === 'main';
      const color = i.color_label ? `_${i.color_label}` : '';
      const isScene = isMain && i.style_spec?.mainScene === true;
      const isUse = isMain && i.style_spec?.mainUse === true;
      // 같은 색상에 누끼·연출샷·사용 장면이 함께 있을 때 파일명으로 구분한다 (연출샷·사용 장면은 항상 접미사)
      const hasScenePeer =
        isMain &&
        !isScene &&
        !isUse &&
        mainImages.some((m) => (m.style_spec?.mainScene === true || m.style_spec?.mainUse === true) && (m.color_label || '') === (i.color_label || ''));
      const modeSuffix = isScene ? '_연출샷' : isUse ? '_사용장면' : hasScenePeer ? '_누끼' : '';
      const base = isMain ? `메인${color}${modeSuffix}` : `추가${String(i.position + 1).padStart(2, '0')}${color}`;
      const title = isMain
        ? `${isScene ? '메인 연출샷' : isUse ? '메인 사용 장면' : '메인 썸네일'}${i.color_label ? ` · ${i.color_label}` : ''}`
        : i.style_spec?.shot?.title
          ? `컷: ${i.style_spec.shot.title}`
          : `추가 이미지 ${i.position + 1}`;
      return {
        id: i.id as string,
        url: i.output_image_url as string,
        name: `${safeFileName(`썸네일_${String(idx + 1).padStart(2, '0')}_${base}`)}.jpg`,
        title,
      };
    });
  const [previewId, setPreviewId] = useState<string | null>(null);
  const previewIndex = previewId ? downloadables.findIndex((d) => d.id === previewId) : -1;
  const openPreview = (id: string) => setPreviewId(id);
  const [dlBusy, setDlBusy] = useState<string | null>(null);
  const [dlMsg, setDlMsg] = useState<string | null>(null);
  const [dlError, setDlError] = useState<string | null>(null);

  async function handleDownloadOne(img: any) {
    const d = downloadables.find((x) => x.id === img.id);
    if (!d) return;
    setDlBusy(d.id);
    setDlError(null);
    try {
      await downloadImage(d.url, d.name);
    } catch (e: any) {
      setDlError(e?.message || '다운로드에 실패했어요. 다시 시도해주세요.');
    } finally {
      setDlBusy(null);
    }
  }

  async function handleDownloadZip(ids: string[] | null) {
    const list = downloadables.filter((d) => !ids || ids.includes(d.id));
    if (list.length === 0) {
      setDlError('내려받을 이미지가 없어요. 생성이 끝난 이미지만 받을 수 있어요.');
      return;
    }
    setDlBusy('zip');
    setDlError(null);
    setDlMsg(`0/${list.length}장 받는 중...`);
    try {
      const zipName = `${safeFileName(`썸네일_${project.title || '이미지'}_${list.length}장`)}.zip`;
      const r = await downloadImagesZip(list, zipName, (done, total) => setDlMsg(`${done}/${total}장 받는 중...`));
      const failedNote =
        r.failed.length > 0 ? ` (${r.failed.length}장은 받지 못했어요: ${r.failed.slice(0, 3).join(', ')}${r.failed.length > 3 ? ' 외' : ''})` : '';
      setDlMsg(`${r.ok}장을 ZIP으로 받았어요.${failedNote}`);
    } catch (e: any) {
      setDlMsg(null);
      setDlError(e?.message || 'ZIP 다운로드에 실패했어요. 다시 시도해주세요.');
    } finally {
      setDlBusy(null);
    }
  }

  function handleDeleteSelected() {
    if (selectedList.length === 0) return;
    if (!window.confirm(`선택한 이미지 ${selectedList.length}장을 삭제할까요? 되돌릴 수 없어요.`)) return;
    setError(null);
    setDeleteMsg(null);
    setBusyId('bulk-delete');
    startTransition(async () => {
      const res = await deleteThumbnailImages(project.id, selectedList);
      setBusyId(null);
      if (!res || 'error' in res) {
        setError(res?.error ?? '삭제에 실패했어요. 다시 시도해주세요.');
        return;
      }
      setSelectedIds(new Set());
      setDeleteMsg(`${res.deleted}장을 삭제했어요.`);
    });
  }

  function handleReferenceRemove(index: number) {
    setReferenceFiles((prev) => prev.filter((_, i) => i !== index));
    setReferencePreviews((prev) => {
      if (prev[index]) URL.revokeObjectURL(prev[index]);
      return prev.filter((_, i) => i !== index);
    });
    setReferenceBrief(null);
  }

  function handleBatchFileRemove(index: number) {
    setBatchFiles((prev) => prev.filter((_, i) => i !== index));
    setBatchPreviews((prev) => prev.filter((_, i) => i !== index));
    setBatchColorLabels((prev) => prev.filter((_, i) => i !== index));
    setBatchSavedIds((prev) => prev.filter((_, i) => i !== index));
  }

  // 이전에 올린 사진을 일괄 생성 목록에 한 칸으로 추가 (색상 이름도 같이 가져온다)
  function handleBatchPickSaved(photo: LibraryPhoto) {
    setBatchFiles((prev) => [...prev, new File([], `saved-${photo.id}`)]);
    setBatchPreviews((prev) => [...prev, photo.url]);
    setBatchColorLabels((prev) => [...prev, photo.colorLabel || '']);
    setBatchSavedIds((prev) => [...prev, photo.id]);
    setBatchUrl('');
  }

  function handleRetry(imageId: string, extraPrompt?: string) {
    setBusyId(imageId);
    setError(null);
    startTransition(async () => {
      const res = await retryThumbnailImage(imageId, extraPrompt || '');
      setBusyId(null);
      if (res && 'error' in res) setError(res.error);
    });
  }

  return (
    <div className="grid gap-6">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold text-sm">{project.title || '제목 없는 프로젝트'}</h2>
        <button onClick={onClose} className="text-xs text-inkSoft hover:text-ink">
          목록으로
        </button>
      </div>

      {project.category && (
        <div className="text-xs bg-paper rounded-lg p-3 grid gap-2 max-w-3xl">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="font-semibold">
              인기상품 스타일 학습
              {styleBrief
                ? ` · ${styleBrief.source_count}개 분석 · ${new Date(styleBrief.learned_at).toLocaleDateString('ko-KR', {
                    timeZone: 'Asia/Seoul',
                  })}`
                : ' · 아직 학습 전'}
            </span>
            <button
              onClick={handleRelearn}
              disabled={isPending && busyId === 'relearn'}
              className="text-accent font-semibold disabled:opacity-50"
            >
              {isPending && busyId === 'relearn'
                ? '학습 중... (1~2분 걸려요)'
                : styleBrief
                  ? '스타일 다시 학습'
                  : '지금 학습하기'}
            </button>
          </div>
          {styleBrief?.brief ? (
            <>
              {styleBrief.brief.analysis ? (
                <p className={styleBrief.brief.analysis.galleryImages > 0 ? 'text-profit' : 'text-warn'}>
                  {styleBrief.brief.analysis.galleryImages > 0
                    ? `분석 범위: 대표 이미지 ${styleBrief.brief.analysis.mainImages}장 + 상품 ${styleBrief.brief.analysis.galleryProducts}개의 추가 이미지(갤러리) ${styleBrief.brief.analysis.galleryImages}장`
                    : `분석 범위: 대표 이미지 ${styleBrief.brief.analysis.mainImages}장만 (상품 페이지의 추가 이미지는 읽지 못했어요)`}
                </p>
              ) : (
                <p className="text-warn">
                  예전 방식(대표 이미지만 분석)으로 학습된 스타일이에요. "스타일 다시 학습"을 누르면 추가 이미지까지
                  분석해요.
                </p>
              )}
              <p className="text-inkSoft leading-relaxed">{styleBrief.brief.summary}</p>
              <div className="flex flex-wrap gap-1.5">
                {(styleBrief.brief.shots || []).map((s: any) => (
                  <span key={s.id} className="px-2 py-0.5 rounded-full bg-white border border-paperLine text-[11px]">
                    {s.title}
                    {s.layout === 'bullets' ? ' · 목록형' : s.layout === 'badge' ? ' · 배지형' : ''}
                  </span>
                ))}
              </div>
            </>
          ) : (
            <p className="text-inkSoft">
              일괄 생성을 누르면 자동으로 학습해서 적용해요. 미리 학습해서 어떤 구성이 나오는지 먼저 볼 수도 있어요.
            </p>
          )}
          {styleMsg && <p className="text-profit">{styleMsg}</p>}
        </div>
      )}

      <section className="card p-4 grid gap-4 border-2 border-accent/30">
        <div>
          <h3 className="text-sm font-semibold">썸네일 만들기</h3>
          <p className="text-[11px] text-inkSoft">
            ① 상품 사진을 올리고 → ② 만들 것을 고르고 → ③ 확인한 뒤 만들어요. 색상이 여러 개면 사진마다 색상을 적어 주세요(같은 색상끼리 묶여요).
            문구는 AI가 만든 초안이니 사실과 다른 내용이 없는지 확인하세요.
          </p>
        </div>

        <StepBox n={1} title="상품 사진">
        {batchFiles.length === 0 ? (
          <button
            type="button"
            onClick={() => batchFileInputRef.current?.click()}
            className="w-40 h-40 rounded bg-paper flex items-center justify-center text-[11px] text-inkSoft text-center px-2 hover:bg-paperLine transition"
          >
            클릭해서 상품 사진 첨부 (여러 장 선택 가능)
          </button>
        ) : (
          <div className="grid gap-1.5 max-w-md">
            {batchFiles.map((f, i) => (
              <div key={i} className="flex items-center gap-2 bg-paper rounded px-2 py-1">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={batchPreviews[i]} alt="" className="w-10 h-10 object-cover rounded shrink-0" />
                <input
                  value={batchColorLabels[i] || ''}
                  onChange={(e) =>
                    setBatchColorLabels((prev) => {
                      const next = [...prev];
                      next[i] = e.target.value;
                      return next;
                    })
                  }
                  placeholder="색상(선택, 예: 검정)"
                  className="border border-paperLine bg-white px-2 py-1 text-xs flex-1 min-w-0"
                />
                <button
                  type="button"
                  onClick={() => handleBatchFileRemove(i)}
                  className="text-[11px] text-inkSoft hover:text-red-700 shrink-0"
                >
                  삭제
                </button>
              </div>
            ))}
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => batchFileInputRef.current?.click()}
                className="text-xs text-accent font-semibold"
              >
                + 사진 추가
              </button>
              <span className="text-[11px] text-inkSoft">{batchFiles.length}장 선택됨</span>
            </div>
          </div>
        )}
        <input
          ref={batchFileInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={async (e) => {
            const raws = Array.from(e.target.files || []);
            if (raws.length === 0) return;
            const shrunk = await Promise.all(raws.map((r) => shrinkImageForUpload(r)));
            setBatchFiles((prev) => [...prev, ...shrunk]);
            setBatchPreviews((prev) => [...prev, ...shrunk.map((f) => URL.createObjectURL(f))]);
            setBatchColorLabels((prev) => [...prev, ...shrunk.map(() => '')]);
            setBatchSavedIds((prev) => [...prev, ...shrunk.map(() => null)]);
            setBatchUrl('');
            e.target.value = '';
          }}
        />

        {/* 매번 새로 올리지 않도록, 예전에 올렸던 사진을 바로 골라서 쓴다 */}
        <SavedPhotoPicker
          photos={library}
          currentProjectId={project.id}
          pickedIds={batchSavedIds.filter((x): x is string => !!x)}
          onPick={handleBatchPickSaved}
        />

        <FormHistoryPicker
          history={savedForm.history}
          onRestore={savedForm.restore}
          status={savedForm.status}
          describe={(v) => [v.batchUrl, v.productNote].filter(Boolean).join(' / ') || '(빈 입력)'}
        />

        <FormHistoryPicker
          history={savedForm.history}
          onRestore={savedForm.restore}
          status={savedForm.status}
          describe={(v) => [v.batchUrl, v.productNote].filter(Boolean).join(' / ') || '(빈 입력)'}
        />

        <div className="grid gap-1.5 max-w-md">
          <input
            value={batchUrl}
            onChange={(e) => {
              const v = e.target.value;
              setBatchUrl(v);
              if (v) {
                setBatchFiles([]);
                setBatchPreviews([]);
                setBatchColorLabels([]);
                setBatchSavedIds([]);
              }
            }}
            disabled={batchFiles.length > 1}
            placeholder="또는 이미지 URL 1개 붙여넣기 (예: 1688에서 복사한 사진 주소)"
            className="border border-paperLine bg-white px-2 py-1.5 text-xs w-full disabled:opacity-50"
          />
          {batchFiles.length <= 1 && <UrlWarning url={batchUrl} />}
        </div>

          {(batchFiles.length > 0 || batchUrl.trim()) && (
            <label className="grid gap-1 text-[11px] font-semibold text-inkSoft">
              상품 특징 메모 (AI가 꼭 지킬 내용 - 추가 이미지 전체에 적용{mainMode === 'use' ? ', 사용 장면 메인에도 반영돼요' : ''})
              <textarea
                value={productNote}
                onChange={(e) => setProductNote(e.target.value)}
                rows={2}
                placeholder="예: 허벅지까지 올라오는 롱양말(니하이)이에요. 스타킹·타이츠·발목양말처럼 그리지 마세요."
                className="border border-paperLine bg-white px-2 py-1.5 text-xs font-normal text-ink"
              />
            </label>
          )}
        </StepBox>

        <StepBox n={2} title="무엇을 만들까" hint="필요한 것만 설정하면 돼요">
          {!hasPhoto ? (
            <p className="text-[11px] text-inkSoft">사진이나 URL을 먼저 넣으면 여기서 만들 것을 고를 수 있어요.</p>
          ) : (
            <>
              <StepBox n="A" title="대표(메인) 이미지" hint={usePackageOnly ? '패키지 이미지만 만들기가 켜져 있어서 색상별 대표 이미지는 만들지 않아요' : `색상마다 ${mainMode === 'both' ? 2 : 1}장`} small>
          {hasPhoto && (
            <div className="grid gap-1.5 text-[11px] text-inkSoft">
              {(
                [
                  { value: 'cutout', label: '누끼 (흰 배경)', desc: '상품만 오려 순백 배경에 올려요. 쿠팡 광고 대표 이미지 규정에 맞아요. (기본)' },
                  { value: 'scene', label: '연출샷', desc: '상품은 원본 그대로 두고 배경 장면만 AI가 새로 만들어요. 스튜디오·가구·야외 같은 연출을 골라 쓸 수 있어요. 일반 판매용이에요.' },
                  { value: 'both', label: '누끼 + 연출샷', desc: `${usePackageOnly ? '패키지' : '색상'}마다 누끼 1장과 연출샷 1장을 같이 만들어요.` },
                  { value: 'use', label: '사용 장면', desc: 'AI가 장면 설명대로 상품이 쓰이는 모습 전체를 그려요(사람이 착용한 모습 포함). 상품이 원본과 달라질 수 있어 자동 검사하고, 다르면 원본 사진으로 대체해요. 일반 판매용이에요.' },
                ] as const
              ).map((o) => (
                <label key={o.value} className="flex items-start gap-2">
                  <input type="radio" name="mainMode" value={o.value} checked={mainMode === o.value} onChange={() => setMainMode(o.value)} className="mt-0.5" />
                  <span>
                    <span className="font-semibold text-ink">{o.label}</span>
                    <span className="block">{o.desc}</span>
                  </span>
                </label>
              ))}
              {(mainMode === 'scene' || mainMode === 'both' || mainMode === 'use') && (
                <span className="block text-red-600 font-semibold">
                  ⚠ 연출샷·사용 장면은 쿠팡 광고 대표 이미지로 쓰면 반려될 수 있어요. 광고에는 &quot;누끼&quot;를 쓰세요.
                </span>
              )}
              <details className="text-[11px]">
                <summary className="cursor-pointer text-accent font-semibold">선택한 종류의 주의사항·자세한 설명</summary>
                <div className="grid gap-1.5 mt-1.5">
              {(mainMode === 'scene' || mainMode === 'both') && (
                <span className="block">연출샷은 {usePackageOnly ? '패키지' : '색상'}당 AI 이미지 1장이 더 들어요.</span>
              )}
              {(mainMode === 'scene' || mainMode === 'both') && (
                <span className="block text-[11px] text-red-600 font-semibold">
                  ⚠ 연출샷은 쿠팡 광고 대표 이미지로 쓰면 반려될 위험이 커요 (광고 이미지 가이드: 흰 배경, 글자·그래픽 오버레이 금지). 광고에는 &quot;누끼(흰 배경)&quot;를, 연출샷은 일반 판매 페이지용으로만 쓰세요.
                </span>
              )}
              {(mainMode === 'scene' || mainMode === 'both') && batchColorKeys.length >= 3 && (
                <span className="block">연출샷은 시간이 오래 걸려요. 색상이 3개 이상이면 나눠서 만드는 걸 권장해요.</span>
              )}
              {(mainMode === 'scene' || mainMode === 'both') && validPackages.length >= 3 && (
                <span className="block">패키지 연출샷은 시간이 오래 걸려요. 패키지가 3개 이상이면 나눠서 만드는 걸 권장해요.</span>
              )}
              {(mainMode === 'scene' || mainMode === 'both') && (
                <span className="block">패키지(세트) 메인에도 적용돼요. 패키지 합성 이미지를 배경 장면 위에 올려요(수량 배지는 연출샷에 붙지 않아요).</span>
              )}
              {mainMode === 'use' && (
                <span className="block text-[11px] text-red-600 font-semibold">
                  ⚠ 사용 장면은 쿠팡 광고 대표 이미지로 쓰면 반려될 위험이 커요(흰 배경 규정). 또 AI가 상품을 다시 그려서 색·모양·부품이 원본과 달라질 수 있어요. 자동 검사로 걸러도 완벽하지 않으니 원본과 꼭 비교하세요.
                </span>
              )}
              {mainMode === 'use' && (
                <span className="block">색상당 AI 이미지 2~3장(후보 2장을 동시에 만들고, 모두 다르면 1장 더)과 검사가 더 들어요. 색상은 하나씩 순서대로 만들어서 2개까지 권장해요.</span>
              )}
              {mainMode === 'use' && (
                <span className="block">상품만 깨끗하게 나온 사진을 쓰세요 (여러 장 합쳐진 상세페이지 조각·글자 많은 사진은 결과가 이상해질 수 있어요).</span>
              )}
              {mainMode === 'use' && (
                <span className="block">상품 개수를 3개 이상 적으면 부품이 틀릴 확률이 올라가요. 결과를 꼭 원본과 비교하세요.</span>
              )}
              {mainMode === 'use' && (
                <span className="block">아래 &quot;상품 특징 메모&quot;에 &apos;칸막이 2개&apos;처럼 부품 개수를 적으면 사용 장면에서도 그대로 지켜요.</span>
              )}
              {mainMode === 'use' && validPackages.length > 0 && (
                <>
                  <span className="block">
                    패키지(세트)에도 사용 장면 1장씩 만들어요. 구성 수량(예: 검정 1 + 회색 1 = 2개)만큼 그려졌는지 AI가 세어 검사하고, 개수가 안 맞으면 원본 사진으로 대신하지 않고 실패로 표시해요 (&apos;다시 생성&apos;으로 재시도). 패키지 하나에 1~3분 걸려서 2개까지 권장해요.
                  </span>
                  <span className="block">패키지 합계 수량은 2~20개만 가능해요. 수량 배지는 붙지 않고, 말로 수정은 막혀 있어요 (개수가 틀어지지 않게).</span>
                </>
              )}
              {mainMode === 'use' && stagedMain && (
                <span className="block text-warn">사용 장면만 만들면 아래 &quot;연출컷 유지&quot;는 적용되지 않아요 (누끼 메인에만 적용돼요).</span>
              )}
              {mainMode === 'scene' && stagedMain && (
                <span className="block text-warn">연출샷만 만들면 아래 &quot;연출컷 유지&quot;는 적용되지 않아요 (누끼 메인에만 적용돼요).</span>
              )}
                </div>
              </details>
            </div>
          )}

          {(batchFiles.length > 0 || batchUrl.trim()) && (
            <label className="flex items-start gap-2 text-[11px] font-semibold text-inkSoft">
              <input type="checkbox" checked={stagedMain} onChange={(e) => setStagedMain(e.target.checked)} className="mt-0.5" />
              <span>
                패션의류·잡화 - 연출컷 유지 (메인을 흰 배경으로 바꾸지 않고, 원본 사진 그대로 상품이 85% 이상 차게 중앙에 맞춰요)
                <span className="block font-normal text-inkSoft">
                  쿠팡이 패션의류/잡화에는 연출컷·배경색을 허용해요. 원본 사진을 AI가 다시 그리지 않고 자르기만 해서 색·모양이 그대로예요. 단, 사진 속
                  문구·로고·워터마크는 지우지 못해요. 패키지(세트) 메인에는 적용되지 않아요.
                </span>
              </span>
            </label>
          )}

          {hasPhoto && (
            <div className="grid gap-1.5">
            {mainMode !== 'cutout' && (
              <div className="grid gap-1.5">
                <span className="text-[11px] font-semibold text-inkSoft">연출 스타일 (고르면 아래 장면 설명에 들어가고, 자유롭게 고쳐 쓸 수 있어요)</span>
                <div className="flex flex-wrap gap-1.5">
                  {MAIN_SCENE_STYLES.map((s) => {
                    const on = mainPrompt.trim() === s.hint;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => {
                          setMainPrompt(s.hint);
                          setAllowBody(!!s.body);
                          if (s.body) setMainMode('use'); // 사람이 착용한 모습은 사용 장면으로만 만들 수 있다
                        }}
                        className={`px-2.5 py-1 rounded-full border text-[11px] ${on ? 'bg-ink text-white border-ink font-semibold' : 'border-paperLine bg-white text-ink hover:bg-paper'}`}
                      >
                        {s.label}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => {
                      setMainPrompt('');
                      setAllowBody(false);
                    }}
                    className="px-2.5 py-1 rounded-full border border-dashed border-paperLine text-[11px] text-inkSoft hover:bg-paper"
                  >
                    직접 입력
                  </button>
                </div>
                {mainMode === 'use' && (
                  <label className="flex items-start gap-2 text-[11px] text-inkSoft">
                    <input type="checkbox" checked={allowBody} onChange={(e) => setAllowBody(e.target.checked)} className="mt-0.5" />
                    <span>사람이 착용·사용하는 모습 허용 (얼굴은 그리지 않고 목 아래/허리 아래로 잘라요. 누끼는 같이 만들지 않아요)</span>
                  </label>
                )}
              </div>
            )}
            <label className="grid gap-1 text-[11px] font-semibold text-inkSoft">
              {mainMode === 'cutout'
                ? '메인 썸네일 프롬프트 (선택 - 메인 썸네일 전체에 적용. 메인은 쿠팡 규정상 흰 배경이라 배경을 바꾸는 요청은 피하세요)'
                : mainMode === 'scene'
                  ? '메인 연출샷 프롬프트 (선택 - 연출샷의 배경 요청으로 쓰여요. 상품은 원본 그대로예요)'
                  : mainMode === 'use'
                    ? '장면 설명 (선택 - 예: 욕실 수납장 선반 위에 수납함 여러 개를 놓고 화장품 병·튜브를 담아둔 사진). 비우면 AI가 상품에 맞는 사용 장면을 정해요'
                    : '메인 프롬프트 (선택 - 누끼에는 효과 요청으로, 연출샷에는 배경 요청으로 쓰여요. 누끼에서는 배경을 바꾸는 요청은 피하세요)'}
              <textarea
                value={mainPrompt}
                onChange={(e) => setMainPrompt(e.target.value)}
                rows={2}
                placeholder={
                  mainMode === 'use'
                    ? '예: 욕실 수납장 선반 위에 수납함 여러 개를 놓고 화장품 병·튜브를 담아둔 사진'
                    : '예: 그림자를 연하게, 상품을 조금 더 크게 (비우면 규정대로 흰 배경 메인만 만들어요)'
                }
                className="border border-paperLine bg-white px-2 py-1.5 text-xs font-normal text-ink"
              />
            </label>
              {!(mainMode === 'use' && allowBody) && WEARING_WORDS.test(mainPrompt) && (
                <p className="text-[11px] text-warn bg-warnBg px-2 py-1.5">
                  ⚠ 지금 방식으로는 사람·모델을 그리지 않아서 &quot;사람이 신고 있는 모습&quot; 같은 요청은 반영되지 않아요.{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setMainMode('use');
                      setAllowBody(true);
                    }}
                    className="underline font-semibold"
                  >
                    사람이 착용한 모습(사용 장면)으로 만들기
                  </button>
                  {' '}- 얼굴은 그리지 않고, 상품이 원본과 다르게 그려지면 자동 검사에서 걸러 원본 사진으로 대체해요.
                </p>
              )}
            </div>
          )}
              </StepBox>

              <StepBox n="B" title="세트(패키지)" hint="여러 색상·수량을 묶어 파는 상품이면 추가하세요 (선택)" small>
          {batchFiles.length > 0 && (
            <div className="grid gap-2 bg-paper rounded p-2.5">
              <p className="text-[11px] font-semibold text-inkSoft">
                패키지(세트) 구성 - 예: 검정 1 + 회색 1을 한 패키지로 판매
              </p>
              {packageColors.length === 0 ? (
                <p className="text-[11px] text-inkSoft">
                  패키지를 만들려면 위 사진마다 색상을 적어주세요 (예: 검정, 회색). 색상별 사진을 구성 수량대로 한 장에 담아요.
                </p>
              ) : (
                <>
                  {packages.map((p, pi) => (
                    <div key={p.id} className="grid gap-1.5 bg-white rounded border border-paperLine p-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold">
                          패키지 {pi + 1}{' '}
                          <span className="font-normal text-inkSoft">
                            ({p.items.map((i) => `${i.color || '색상 선택'} ${i.qty}`).join(' + ')})
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={() => setPackages((prev) => prev.filter((x) => x.id !== p.id))}
                          className="text-[11px] text-inkSoft hover:text-red-700"
                        >
                          삭제
                        </button>
                      </div>
                      {p.items.map((it, ii) => (
                        <div key={ii} className="flex items-center gap-2 text-xs">
                          <select
                            value={it.color}
                            onChange={(e) =>
                              patchPackage(p.id, (x) => ({
                                ...x,
                                items: x.items.map((y, j) => (j === ii ? { ...y, color: e.target.value } : y)),
                              }))
                            }
                            className="border border-paperLine bg-white px-2 py-1 text-xs flex-1 min-w-0"
                          >
                            <option value="">색상 선택</option>
                            {packageColors.map((c) => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() =>
                              patchPackage(p.id, (x) => ({
                                ...x,
                                items: x.items.map((y, j) => (j === ii ? { ...y, qty: Math.max(1, y.qty - 1) } : y)),
                              }))
                            }
                            disabled={it.qty <= 1}
                            className="w-6 h-6 rounded border border-paperLine bg-white disabled:opacity-40"
                            aria-label="수량 줄이기"
                          >
                            −
                          </button>
                          <span className="w-6 text-center font-mono">{it.qty}</span>
                          <button
                            type="button"
                            onClick={() =>
                              patchPackage(p.id, (x) => ({
                                ...x,
                                items: x.items.map((y, j) => (j === ii ? { ...y, qty: Math.min(6, y.qty + 1) } : y)),
                              }))
                            }
                            disabled={it.qty >= 6 || packageUnitCount(p) >= 8}
                            className="w-6 h-6 rounded border border-paperLine bg-white disabled:opacity-40"
                            aria-label="수량 늘리기"
                          >
                            +
                          </button>
                          <span className="text-inkSoft">개</span>
                          <button
                            type="button"
                            onClick={() => patchPackage(p.id, (x) => ({ ...x, items: x.items.filter((_, j) => j !== ii) }))}
                            className="text-[11px] text-inkSoft hover:text-red-700"
                          >
                            ✕
                          </button>
                        </div>
                      ))}
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <button
                          type="button"
                          onClick={() =>
                            patchPackage(p.id, (x) => ({ ...x, items: [...x.items, { color: '', qty: 1 }] }))
                          }
                          disabled={packageUnitCount(p) >= 8}
                          className="text-[11px] text-accent font-semibold disabled:opacity-40"
                        >
                          + 색상 추가
                        </button>
                        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <label className="flex items-center gap-1">
                            <span className="text-inkSoft">배치</span>
                            <select
                              value={p.template || 'grid'}
                              onChange={(e) => patchPackage(p.id, (x) => ({ ...x, template: e.target.value as TemplateChoice }))}
                              className="border border-paperLine rounded px-1 py-0.5 bg-white"
                            >
                              <option value="grid">나열형 (같은 크기로 나란히)</option>
                              <option value="auto">자동 추천 (수량·형태에 맞춰)</option>
                              {PACKAGE_TEMPLATES.filter((t) => t.id !== 'grid' && t.id !== 'single').map((t) => (
                                <option key={t.id} value={t.id} disabled={!templateFits(t.id, packageUnitCount(p)) || (t.id === 'single' && p.items.length !== 1)}>
                                  {t.name} ({t.min}~{t.max}개)
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="flex items-center gap-1" title="상품 위치를 좌우로 뒤집어요 (상품 사진 자체는 뒤집지 않아요)">
                            <input
                              type="checkbox"
                              checked={!!p.flip}
                              onChange={(e) => patchPackage(p.id, (x) => ({ ...x, flip: e.target.checked }))}
                            />
                            <span>좌우 반전</span>
                          </label>
                          <label className="flex items-center gap-1" title="맨 위 모서리에 수량 배지(예: 5개)를 붙여요. 메인 이미지에만 붙어요">
                            <input
                              type="checkbox"
                              checked={!!p.badge}
                              onChange={(e) => patchPackage(p.id, (x) => ({ ...x, badge: e.target.checked }))}
                            />
                            <span>수량 배지({packageUnitCount(p)}개)</span>
                          </label>
                          {p.badge && (
                            <span className="text-[11px] text-red-600 font-semibold">
                              ⚠ 쿠팡 광고 이미지 가이드는 수량 배지를 냉동식품만 허용해요. 그 외 상품은 "텍스트 또는 상품과 무관한 요소"로 광고가 중지돼요.
                            </span>
                          )}
                          {p.badge && (
                            <>
                              <select
                                value={p.badgeShape || 'circle'}
                                onChange={(e) => patchPackage(p.id, (x) => ({ ...x, badgeShape: e.target.value as BadgeShape }))}
                                className="border border-paperLine rounded px-1 py-0.5 bg-white"
                                aria-label="배지 모양"
                              >
                                {BADGE_SHAPES.map((b) => (
                                  <option key={b.id} value={b.id}>
                                    {b.name}
                                  </option>
                                ))}
                              </select>
                              <span className="text-[11px] text-inkSoft" title="쿠팡 광고 이미지 가이드: 수량 뱃지는 흰 바탕 + 검은 외곽선·글자만 허용돼요">
                                흰색 고정(쿠팡 규정)
                              </span>
                            </>
                          )}
                          {p.template && p.template !== 'grid' && p.template !== 'auto' && !templateFits(p.template, packageUnitCount(p)) && (
                            <span className="text-[11px] text-amber-700">이 배치는 상품 수가 안 맞아 나열형으로 만들어져요</span>
                          )}
                          {p.template === 'auto' && (
                            <span className="text-[11px] text-inkSoft">
                              {p.items.length === 1 && packageUnitCount(p) >= 3 && packageUnitCount(p) <= 8
                                ? '한 색상 여러 개는 같은 크기로 개수만큼 쌓아서 만들어요 (글자 없이 개수로 수량 표시)'
                                : packageUnitCount(p) < 3
                                  ? '2개 이하는 나열형으로 만들어요'
                                  : '상품이 가로로 넓은지 세로로 긴지 보고 골라요'}
                            </span>
                          )}
                          {p.template && p.template !== 'grid' && p.template !== 'auto' && getTemplate(p.template) && (
                            <span className="text-[11px] text-inkSoft">잘 맞는 상품: {getTemplate(p.template)!.best}</span>
                          )}
                        </span>
                        <span className="flex items-center gap-1.5">
                          <span className="text-inkSoft">추가 이미지</span>
                          <button
                            type="button"
                            onClick={() => patchPackage(p.id, (x) => ({ ...x, additional: Math.max(0, x.additional - 1) }))}
                            disabled={p.additional <= 0}
                            className="w-6 h-6 rounded border border-paperLine bg-white disabled:opacity-40"
                          >
                            −
                          </button>
                          <span className="w-5 text-center font-mono">{p.additional}</span>
                          <button
                            type="button"
                            onClick={() =>
                              patchPackage(p.id, (x) => ({ ...x, additional: Math.min(MAX_ADDITIONAL, x.additional + 1) }))
                            }
                            disabled={p.additional >= MAX_ADDITIONAL}
                            className="w-6 h-6 rounded border border-paperLine bg-white disabled:opacity-40"
                          >
                            +
                          </button>
                          <span className="text-inkSoft">장</span>
                        </span>
                      </div>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() =>
                      setPackages((prev) => [
                        ...prev,
                        {
                          id: crypto.randomUUID(),
                          items: packageColors.slice(0, 4).map((c) => ({ color: c, qty: 1 })),
                          additional: 3,
                        },
                      ])
                    }
                    disabled={packages.length >= 4}
                    className="text-xs text-accent font-semibold justify-self-start disabled:opacity-40"
                  >
                    + 패키지 추가 (색상별 1개씩으로 시작)
                  </button>
                  {packages.length > 0 && (
                    <>
                      <label className="flex items-center gap-2 text-[11px]">
                        <input type="checkbox" checked={packageOnly} onChange={(e) => setPackageOnly(e.target.checked)} />
                        패키지 이미지만 만들기 (색상별 개별 메인/추가 이미지는 만들지 않아요)
                      </label>
                      <p className="text-[11px] text-inkSoft">
                        수량 1 = 그 색상 사진에 찍힌 상품 한 묶음(사진에 보이는 그대로)이에요. 패키지 메인은 색상별 사진을 누끼로
                        따서 정해진 수량만큼 코드로 배치하므로 색상과 개수가 틀리지 않아요. 추가 이미지는 그 패키지 메인을 상품으로
                        써서 만들어요.
                      </p>
                    </>
                  )}
                </>
              )}
            </div>
          )}
              </StepBox>

              <StepBox n="C" title="추가 이미지 (상세 컷)" hint={usePackageOnly ? '패키지 이미지만 만들기가 켜져 있어서 색상별 추가 이미지는 만들지 않아요' : '0장이면 만들지 않아요'} small>
          {(batchFiles.length > 0 || batchUrl.trim()) && (
            <div className="grid gap-1.5 bg-paper rounded p-2.5">
              <p className="text-[11px] font-semibold text-inkSoft">
                색상별 추가 이미지 개수 (메인은 색상마다 1장, 추가는 0~{MAX_ADDITIONAL}장)
              </p>
              {batchColorKeys.map((key) => (
                <div key={key || '__none__'} className="flex items-center gap-2 text-xs">
                  <span className="flex-1 min-w-0 truncate">
                    {key || (batchColorKeys.length > 1 ? '색상 미지정' : '추가 이미지')}
                    {batchFiles.length > 0 && (
                      <span className="text-inkSoft"> · 사진 {batchPhotoCount(key)}장</span>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => setBatchCountFor(key, batchCountOf(key) - 1)}
                    disabled={batchCountOf(key) <= 0}
                    className="w-6 h-6 rounded border border-paperLine bg-white disabled:opacity-40"
                    aria-label="개수 줄이기"
                  >
                    −
                  </button>
                  <input
                    type="number"
                    min={0}
                    max={MAX_ADDITIONAL}
                    value={batchCountOf(key)}
                    onChange={(e) => setBatchCountFor(key, Number(e.target.value))}
                    className="w-12 border border-paperLine bg-white px-1 py-0.5 text-center font-mono"
                    aria-label={`${key || '추가 이미지'} 추가 이미지 개수`}
                  />
                  <button
                    type="button"
                    onClick={() => setBatchCountFor(key, batchCountOf(key) + 1)}
                    disabled={batchCountOf(key) >= MAX_ADDITIONAL}
                    className="w-6 h-6 rounded border border-paperLine bg-white disabled:opacity-40"
                    aria-label="개수 늘리기"
                  >
                    +
                  </button>
                  <span className="text-inkSoft">장</span>
                </div>
              ))}
              {batchAdditionalTotal + batchColorKeys.length + (mainMode === 'both' ? batchColorKeys.length + validPackages.length : 0) > 12 && (
                <p className="text-[11px] text-warn">
                  한 번에 12장을 넘으면 시간이 오래 걸려 일부가 만들어지지 않을 수 있어요. 색상을 나눠서 생성하는 걸
                  권장해요.
                </p>
              )}
            </div>
          )}
                {colorAddCount + pkgAddCount > 0 ? (
                  <>
        <div className="grid gap-1 max-w-md">
          <label className="text-[11px] font-semibold text-inkSoft">
            쿠팡 검색어(카테고리) - 이 검색어의 인기상품을 분석해서 참고해요
          </label>
          <input
            value={batchCategory}
            onChange={(e) => setBatchCategory(e.target.value)}
            placeholder="예: 남성 팬티, 휴대용 선풍기"
            className={`border bg-white px-2 py-1.5 text-xs w-full ${
              batchCategory.trim() ? 'border-paperLine' : 'border-warn'
            }`}
          />
          {!batchCategory.trim() && (
            <p className="text-[11px] text-warn">
              비워두면 쿠팡 인기상품을 참고하지 않고 범용 기본 구성으로 만들어요(참고 이미지를 첨부하면 그 이미지로 만들어요).
            </p>
          )}
        </div>
          {(batchFiles.length > 0 || batchUrl.trim()) && (
            <div className="grid gap-2 bg-paper rounded p-2.5">
              <p className="text-[11px] font-semibold text-inkSoft">
                참고 이미지 · 원하는 분위기 (선택 - 추가 이미지를 이런 느낌으로 만들고 싶을 때)
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {referencePreviews.map((src, i) => (
                  <div key={i} className="relative">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={src} alt={`참고 이미지 ${i + 1}`} className="w-16 h-16 object-cover rounded border border-paperLine" />
                    <button
                      type="button"
                      onClick={() => handleReferenceRemove(i)}
                      aria-label={`참고 이미지 ${i + 1} 삭제`}
                      className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-ink text-white text-[11px] leading-none"
                    >
                      ×
                    </button>
                  </div>
                ))}
                {referenceFiles.length < MAX_REFERENCE_IMAGES && (
                  <button
                    type="button"
                    onClick={() => referenceInputRef.current?.click()}
                    className="w-16 h-16 rounded border border-dashed border-paperLine bg-white text-[11px] text-inkSoft hover:bg-paperLine/40 px-1"
                  >
                    + 참고 이미지
                  </button>
                )}
                <span className="text-[11px] text-inkSoft">{referenceFiles.length}/{MAX_REFERENCE_IMAGES}장</span>
              </div>
              <input
                ref={referenceInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={async (e) => {
                  const raws = Array.from(e.target.files || []);
                  e.target.value = '';
                  if (raws.length === 0) return;
                  const room = MAX_REFERENCE_IMAGES - referenceFiles.length;
                  const picked = raws.slice(0, Math.max(0, room));
                  if (raws.length > picked.length) setError(`참고 이미지는 최대 ${MAX_REFERENCE_IMAGES}장까지예요. 넘는 사진은 뺐어요.`);
                  try {
                    const shrunk = await Promise.all(picked.map((r) => shrinkImageForUpload(r)));
                    setReferenceFiles((prev) => [...prev, ...shrunk].slice(0, MAX_REFERENCE_IMAGES));
                    setReferencePreviews((prev) => [...prev, ...shrunk.map((f) => URL.createObjectURL(f))].slice(0, MAX_REFERENCE_IMAGES));
                    setReferenceBrief(null);
                  } catch {
                    setError('참고 이미지를 읽지 못했어요. 다른 이미지로 다시 시도해주세요.');
                  }
                }}
              />
              <label className="grid gap-1 text-[11px] font-semibold text-inkSoft">
                원하는 분위기 / 장면 프롬프트
                <textarea
                  value={customScenePrompt}
                  onChange={(e) => setCustomScenePrompt(e.target.value)}
                  rows={2}
                  placeholder="예: 따뜻한 우드톤 거실, 아침 햇살이 드는 포근한 느낌 / (참고 이미지 없이 쓰면 이 장면 하나로 추가 이미지를 전부 만들어요)"
                  className="border border-paperLine bg-white px-2 py-1.5 text-xs font-normal text-ink"
                />
              </label>
              {WEARING_WORDS.test(customScenePrompt) && (
                <p className="text-[11px] text-warn bg-warnBg px-2 py-1.5">
                  ⚠ 추가 이미지에는 사람·모델을 그리지 않도록 되어 있어서, &quot;사람이 신고 있는 모습&quot; 같은 요청은 반영되지 않아요. 상품만, 또는 소품과 함께 있는 장면으로 만들어져요.
                </p>
              )}
              <p className="text-[11px] text-inkSoft leading-relaxed">
                {referenceFiles.length > 0
                  ? '참고 이미지의 배경·소품·조명·컷 구성을 분석해서 그 분위기로 추가 이미지를 만들어요(문구를 적으면 같이 반영). 참고 이미지를 쓰면 위 카테고리 인기상품 학습은 건너뛰어요. 내 상품은 원본 사진 그대로 쓰고, 참고 이미지 속 상품·로고는 따라 하지 않아요. 메인 썸네일은 쿠팡 규정대로 흰 배경이라 영향이 없어요.'
                  : '참고 이미지를 넣으면 그 분위기로, 안 넣고 문구만 적으면 그 장면 하나로 추가 이미지를 만들어요. 둘 다 비우면 카테고리 인기상품 스타일(또는 기본 구성)로 만들어요.'}
              </p>
              {referenceBrief && (
                <p className="text-[11px] text-profit">
                  참고 이미지 스타일 적용됨 · {referenceBrief.summary}
                  <br />
                  추가 이미지 &quot;더 만들기&quot;도 이 스타일로 만들어요.
                </p>
              )}
            </div>
          )}
                  </>
                ) : (
                  <p className="text-[11px] text-inkSoft">
                    추가 이미지가 0장이라 만들지 않아요. 상세 컷이 필요하면 위에서 장수를 올리세요 (카테고리·참고 이미지·장면 프롬프트 칸이 나타나요).
                  </p>
                )}
              </StepBox>
            </>
          )}
        </StepBox>

        <StepBox n={3} title="확인하고 만들기">
          <div className="grid gap-1 text-xs">
            {noOutput ? (
              <p className="text-warn">만들 이미지가 없어요. 위 2단계에서 대표 이미지나 추가 이미지를 골라주세요.</p>
            ) : (
              <>
                <p className="font-semibold">이렇게 만들어요 (총 {totalCount}장)</p>
                <ul className="list-disc pl-5 text-inkSoft grid gap-0.5">
                  {colorMainCount > 0 && <li>대표 이미지 {colorMainCount}장 ({batchColorKeys.length}개 색상 · {MAIN_MODE_LABEL[mainMode]})</li>}
                  {pkgMainCount > 0 && <li>세트 대표 이미지 {pkgMainCount}장 (패키지 {validPackages.length}개)</li>}
                  {colorAddCount > 0 && <li>추가 이미지 {colorAddCount}장 (색상별)</li>}
                  {pkgAddCount > 0 && <li>세트 추가 이미지 {pkgAddCount}장</li>}
                </ul>
              </>
            )}
            {totalCount > 12 && (
              <p className="text-[11px] text-warn">
                한 번에 12장을 넘으면 시간이 오래 걸려 일부가 만들어지지 않을 수 있어요. 색상을 나눠서 만드는 걸 권장해요.
              </p>
            )}
          </div>
          <button
            onClick={handleBatchGenerate}
            disabled={(isPending && busyId === 'batch') || !hasPhoto || noOutput}
            className="btn-primary px-4 py-2 text-sm font-semibold disabled:opacity-50 justify-self-start"
          >
            {isPending && busyId === 'batch' ? '생성 중...' : `이대로 만들기 (총 ${totalCount}장)`}
          </button>
          {batchProgress && <p className="text-xs text-accent font-semibold">{batchProgress} (한 단계에 1~2분 걸릴 수 있어요. 이 화면을 닫지 마세요)</p>}
          {batchResult && <p className="text-[11px] text-accent">{batchResult}</p>}
          {batchNotes.map((n, i) => (
            <p
              key={i}
              className={`text-[11px] rounded px-2 py-1.5 ${
                n.startsWith('⚠') ? 'bg-warnBg text-warn font-semibold' : 'bg-paper text-inkSoft'
              }`}
            >
              {n}
            </p>
          ))}

          {mainImages.length > 0 && (
            <div className="grid gap-2 border-t border-paperLine pt-3 mt-1">
              <p className="text-[11px] font-semibold text-inkSoft">
                메인은 그대로 두고 추가 이미지만 더 만들기 (사진을 다시 올릴 필요 없이 저장된 메인 사진을 재사용해요)
              </p>
              <label className="grid gap-1 text-[11px] font-semibold text-inkSoft">
                장면 프롬프트 직접 입력 (선택 - 비우면 {referenceBrief ? '첨부한 참고 이미지 스타일' : '학습된 스타일'}에서 자동으로 골라요)
                <textarea
                  value={morePrompt}
                  onChange={(e) => setMorePrompt(e.target.value)}
                  rows={2}
                  placeholder="예: 거실 러그 위에 올려둔 모습, 은은한 아침 햇살"
                  className="border border-paperLine bg-white px-2 py-1.5 text-xs font-normal text-ink"
                />
              </label>
              <div className="grid gap-2">
                {colorGroupKeys
                  .filter((key) => mainImages.some((i) => (i.color_label || '') === key))
                  .map((key) => {
                    const busyKey = `more:${key}`;
                    return (
                      <div key={key || '__default__'} className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-semibold text-accent min-w-[4rem]">
                          {key || (colorGroupKeys.length > 1 ? '색상 미지정' : '추가 이미지')}
                        </span>
                        <button
                          type="button"
                          onClick={() => setMoreCountFor(key, moreCountOf(key) - 1)}
                          disabled={moreCountOf(key) <= 1}
                          className="w-6 h-6 rounded border border-paperLine bg-white disabled:opacity-40"
                          aria-label="개수 줄이기"
                        >
                          −
                        </button>
                        <span className="w-6 text-center font-mono">{moreCountOf(key)}</span>
                        <button
                          type="button"
                          onClick={() => setMoreCountFor(key, moreCountOf(key) + 1)}
                          disabled={moreCountOf(key) >= MAX_ADDITIONAL}
                          className="w-6 h-6 rounded border border-paperLine bg-white disabled:opacity-40"
                          aria-label="개수 늘리기"
                        >
                          +
                        </button>
                        <span className="text-inkSoft">장</span>
                        <button
                          type="button"
                          onClick={() => handleGenerateMore(key)}
                          disabled={isPending && busyId === busyKey}
                          className="rounded border border-accent text-accent px-3 py-1 font-semibold disabled:opacity-50"
                        >
                          {isPending && busyId === busyKey ? '생성 중...' : `${moreCountOf(key)}장 더 만들기`}
                        </button>
                        {moreResult[key] && <span className="text-[11px] text-accent">{moreResult[key]}</span>}
                      </div>
                    );
                  })}
              </div>
            </div>
          )}
        </StepBox>
      </section>

      {downloadables.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs bg-paper rounded-md px-3 py-2">
          <span className="font-semibold">전체 {downloadables.length}장</span>
          <button
            type="button"
            onClick={() => selectMany(downloadables.map((d) => d.id), !downloadables.every((d) => selectedIds.has(d.id)))}
            className="text-accent font-semibold"
          >
            {downloadables.every((d) => selectedIds.has(d.id)) ? '전체 선택 해제' : '전체 선택'}
          </button>
          <button
            type="button"
            onClick={() => handleDownloadZip(null)}
            disabled={dlBusy === 'zip'}
            className="text-accent font-semibold disabled:opacity-50"
          >
            {dlBusy === 'zip' ? dlMsg || '묶는 중...' : '전체 다운로드 (ZIP)'}
          </button>
          <span className="text-inkSoft">이미지를 누르면 크게 볼 수 있어요</span>
        </div>
      )}

      <section className="grid gap-3">
        <div>
          <h3 className="text-sm font-semibold">메인 썸네일</h3>
          <p className="text-[11px] text-inkSoft">
            쿠팡 검색결과에 노출되는 대표 이미지예요. 색상을 태그해서 올리면 색상별로 메인이 따로 생겨요.
          </p>
        </div>

        {colorGroupKeys.length <= 1 ? (
          mainImages.length > 0 ? (
            <div className="flex flex-wrap gap-4">
              {/* 메인이 누끼·연출샷 둘일 수 있다 (누끼가 앞) */}
              {mainImages.map((m) => (
                <ImageCard
                  key={m.id}
                  img={m}
                  size={LARGE}
                  onRetry={(p) => handleRetry(m.id, p)}
                  onDelete={() => startTransition(() => deleteThumbnailImage(m.id))}
                  busy={isPending && busyId === m.id}
                  selected={selectedIds.has(m.id)}
                  onToggleSelect={() => toggleSelect(m.id)}
                  onPreview={() => openPreview(m.id)}
                  onDownload={() => handleDownloadOne(m)}
                  downloading={dlBusy === m.id}
                />
              ))}
              <div className="text-xs text-inkSoft self-center">
                새 사진을 올리면 지금 메인 썸네일을 교체해요 (연출샷·사용 장면이 있어도 함께 지워지고 누끼로 새로 만들어져요).
                <div className="mt-2">
                  <DraftForm
                    draft={mainDraft}
                    onChange={(patch) => setMainDraft((prev) => ({ ...prev, ...patch }))}
                    onGenerate={handleGenerateMain}
                    busy={isPending && busyId === 'main-draft'}
                    label="메인 썸네일 교체"
                    library={library}
                    currentProjectId={project.id}
                  />
                </div>
              </div>
            </div>
          ) : (
            <details className="text-xs">
              <summary className="cursor-pointer text-accent font-semibold">
                한 장씩 직접 만들기 (고급) - 보통은 위 &quot;한 번에 만들기&quot;를 쓰면 돼요
              </summary>
              <div className="mt-2">
                <DraftForm
                  draft={mainDraft}
                  onChange={(patch) => setMainDraft((prev) => ({ ...prev, ...patch }))}
                  onGenerate={handleGenerateMain}
                  busy={isPending && busyId === 'main-draft'}
                  label="메인 썸네일 만들기"
                  library={library}
                  currentProjectId={project.id}
                />
              </div>
            </details>
          )
        ) : (
          <div className="grid gap-3">
            {colorGroupKeys.map((colorKey) => {
              // 같은 색상의 메인은 1~2장 (누끼·연출샷). 누끼가 앞에 오도록 mainImages가 이미 정렬돼 있다
              const groupMains = mainImages.filter((i) => (i.color_label || '') === colorKey);
              return (
                <div key={colorKey || '__default__'} className="grid gap-1">
                  <p className="text-xs font-semibold text-accent">색상: {colorKey || '기본'}</p>
                  {groupMains.length > 0 ? (
                    <div className="flex flex-wrap gap-3">
                      {groupMains.map((groupMain) => (
                        <ImageCard
                          key={groupMain.id}
                          img={groupMain}
                          size={MEDIUM}
                          onRetry={(p) => handleRetry(groupMain.id, p)}
                          onDelete={() => startTransition(() => deleteThumbnailImage(groupMain.id))}
                          busy={isPending && busyId === groupMain.id}
                          selected={selectedIds.has(groupMain.id)}
                          onToggleSelect={() => toggleSelect(groupMain.id)}
                          onPreview={() => openPreview(groupMain.id)}
                          onDownload={() => handleDownloadOne(groupMain)}
                          downloading={dlBusy === groupMain.id}
                        />
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-inkSoft">이 색상의 메인이 아직 없어요.</p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="grid gap-3">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h3 className="text-sm font-semibold">추가 이미지</h3>
            <p className="text-[11px] text-inkSoft">
              상세 갤러리에 들어가는 나머지 이미지예요. 여러 장 추가할 수 있고, 카드 왼쪽 위 체크박스로 골라서 한
              번에 삭제할 수 있어요.
            </p>
          </div>
          {additionalImages.length > 0 && (
            <div className="flex gap-3 text-[11px]">
              <button
                type="button"
                onClick={() => selectMany(additionalImages.map((i) => i.id), true)}
                className="text-accent font-semibold"
              >
                추가 이미지 전체 선택
              </button>
              {selectedList.length > 0 && (
                <button type="button" onClick={() => setSelectedIds(new Set())} className="text-inkSoft hover:text-ink">
                  선택 해제
                </button>
              )}
            </div>
          )}
        </div>

        {colorGroupKeys.length <= 1
          ? additionalImages.length > 0 && (
              <div className="flex flex-wrap gap-3">
                {additionalImages.map((img) => (
                  <ImageCard
                    key={img.id}
                    img={img}
                    size={MEDIUM}
                    onRetry={(p) => handleRetry(img.id, p)}
                    onDelete={() => startTransition(() => deleteThumbnailImage(img.id))}
                    busy={isPending && busyId === img.id}
                    selected={selectedIds.has(img.id)}
                    onToggleSelect={() => toggleSelect(img.id)}
                    onPreview={() => openPreview(img.id)}
                    onDownload={() => handleDownloadOne(img)}
                    downloading={dlBusy === img.id}
                  />
                ))}
              </div>
            )
          : colorGroupKeys.map((colorKey) => {
              const groupAdditional = additionalImages.filter((i) => (i.color_label || '') === colorKey);
              if (groupAdditional.length === 0) return null;
              return (
                <div key={colorKey || '__default__'} className="grid gap-1">
                  <div className="flex items-center gap-3">
                    <p className="text-xs font-semibold text-accent">색상: {colorKey || '기본'}</p>
                    <button
                      type="button"
                      onClick={() => {
                        const ids = groupAdditional.map((i) => i.id);
                        selectMany(ids, !ids.every((id) => selectedIds.has(id)));
                      }}
                      className="text-[11px] text-inkSoft hover:text-ink underline"
                    >
                      {groupAdditional.every((i) => selectedIds.has(i.id)) ? '이 색상 선택 해제' : '이 색상 전체 선택'}
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-3">
                    {groupAdditional.map((img) => (
                      <ImageCard
                        key={img.id}
                        img={img}
                        size={MEDIUM}
                        onRetry={(p) => handleRetry(img.id, p)}
                        onDelete={() => startTransition(() => deleteThumbnailImage(img.id))}
                        busy={isPending && busyId === img.id}
                        selected={selectedIds.has(img.id)}
                        onToggleSelect={() => toggleSelect(img.id)}
                        onPreview={() => openPreview(img.id)}
                        onDownload={() => handleDownloadOne(img)}
                        downloading={dlBusy === img.id}
                      />
                    ))}
                  </div>
                </div>
              );
            })}

        <details className="text-xs">
          <summary className="cursor-pointer text-accent font-semibold">
            한 장씩 직접 추가하기 (고급) - 보통은 위 &quot;한 번에 만들기&quot;를 쓰면 돼요
          </summary>
          <div className="grid gap-2 mt-2">
          {additionalDrafts.map((d) => (
            <DraftForm
              key={d.id}
              draft={d}
              onChange={(patch) =>
                setAdditionalDrafts((prev) => prev.map((x) => (x.id === d.id ? { ...x, ...patch } : x)))
              }
              onGenerate={() => handleGenerateAdditional(d)}
              busy={isPending && busyId === d.id}
              label="추가 이미지 생성"
              library={library}
              currentProjectId={project.id}
            />
          ))}
          <button
            onClick={() => setAdditionalDrafts((prev) => [...prev, newImageDraft()])}
            className="text-xs text-accent font-semibold justify-self-start"
          >
            + 행 추가
          </button>
          </div>
        </details>
      </section>

      {deleteMsg && <p className="text-xs text-profit bg-profitBg rounded-md px-3 py-2">{deleteMsg}</p>}
      {dlMsg && <p className="text-xs text-profit bg-profitBg rounded-md px-3 py-2">{dlMsg}</p>}
      {dlError && <p className="text-xs text-warn bg-warnBg rounded-md px-3 py-2">{dlError}</p>}
      {error && <p className="text-xs text-warn bg-warnBg rounded-md px-3 py-2">{error}</p>}

      {/* 선택한 이미지가 있으면 화면 아래에 떠서 어디서든 한 번에 삭제할 수 있게 한다 */}
      {selectedList.length > 0 && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 rounded-full bg-ink text-white px-5 py-2.5 shadow-xl text-xs">
          <span className="font-semibold">{selectedList.length}장 선택됨</span>
          <button
            type="button"
            onClick={() => handleDownloadZip(selectedList)}
            disabled={dlBusy === 'zip'}
            className="rounded-full bg-white/20 px-3 py-1 font-semibold hover:bg-white/30 disabled:opacity-50"
          >
            {dlBusy === 'zip' ? dlMsg || '받는 중...' : '선택 다운로드'}
          </button>
          <button
            type="button"
            onClick={handleDeleteSelected}
            disabled={isPending && busyId === 'bulk-delete'}
            className="rounded-full bg-accent px-3 py-1 font-semibold disabled:opacity-50"
          >
            {isPending && busyId === 'bulk-delete' ? '삭제 중...' : '선택 삭제'}
          </button>
          <button
            type="button"
            onClick={() => setSelectedIds(new Set())}
            className="text-white/70 hover:text-white"
          >
            해제
          </button>
        </div>
      )}

      {previewId && previewIndex >= 0 && (
        <ImageLightbox
          items={downloadables.map((d) => ({ url: d.url, title: d.title, fileName: d.name }))}
          index={previewIndex}
          onIndex={(i) => setPreviewId(downloadables[i]?.id ?? null)}
          onClose={() => setPreviewId(null)}
        />
      )}
    </div>
  );
}

export default function ThumbnailStudio({
  projects,
  styleBriefs = {},
}: {
  projects: any[];
  styleBriefs?: Record<string, any>; // 카테고리 -> category_style_briefs 행
}) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newCategory, setNewCategory] = useState('');
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const active = projects.find((p) => p.id === activeId);

  // 이전에 올린 상품 사진 목록: 메인 썸네일 행이 갖고 있는 원본 사진. 패키지 메인의 입력은 여러
  // 사진을 합성한 이미지(원본 사진이 아님)라 뺀다. 같은 사진 주소는 한 번만.
  const library: LibraryPhoto[] = [];
  const seenUrls = new Set<string>();
  for (const p of projects) {
    const mains = ((p.thumbnail_images || []) as any[])
      .filter((i) => i.kind === 'main' && i.input_image_url && !String(i.color_label || '').startsWith('패키지 '))
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    for (const i of mains) {
      if (seenUrls.has(i.input_image_url)) continue;
      seenUrls.add(i.input_image_url);
      library.push({
        id: i.id,
        url: i.input_image_url,
        colorLabel: i.color_label || '',
        projectId: p.id,
        projectTitle: p.title || '',
      });
    }
    // 패키지만 만들 때 올린 원본 사진: 패키지 메인 행의 style_spec.sources에 저장돼 있다 (id는 "행id#번호")
    const pkgs = ((p.thumbnail_images || []) as any[])
      .filter((i) => i.kind === 'main' && String(i.color_label || '').startsWith('패키지 ') && Array.isArray(i.style_spec?.sources))
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    for (const i of pkgs) {
      (i.style_spec.sources as any[]).forEach((s, idx) => {
        if (!s || typeof s.url !== 'string' || !s.url || seenUrls.has(s.url)) return;
        seenUrls.add(s.url);
        library.push({ id: `${i.id}#${idx}`, url: s.url, colorLabel: String(s.color || ''), projectId: p.id, projectTitle: p.title || '' });
      });
    }
  }

  if (active) {
    return (
      <ProjectEditor
        project={active}
        styleBrief={styleBriefs[(active.category || '').trim()]}
        onClose={() => setActiveId(null)}
        library={library}
      />
    );
  }

  function handleCreate() {
    setError(null);
    startTransition(async () => {
      const res = await createProject(newTitle, newCategory);
      if (!res || 'error' in res) {
        setError(res?.error ?? '요청이 실패했어요. 다시 시도해주세요.');
        return;
      }
      setActiveId(res.id);
      setCreating(false);
      setNewTitle('');
      setNewCategory('');
    });
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-3">
        <span className="text-sm font-semibold">내 프로젝트 ({projects.length})</span>
        <button onClick={() => setCreating((v) => !v)} className="text-xs text-accent font-semibold">
          {creating ? '닫기' : '+ 생성하기'}
        </button>
      </div>

      {creating && (
        <div className="grid gap-2 mb-4 bg-paper rounded-md p-3">
          <div className="flex gap-2">
            <input
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="프로젝트 이름 (선택, 예: 여름 선풍기 썸네일)"
              className="border border-paperLine bg-white px-2 py-1.5 text-sm flex-1"
            />
            <button
              onClick={handleCreate}
              disabled={isPending}
              className="btn-primary px-4 py-1.5 text-sm font-semibold disabled:opacity-50"
            >
              {isPending ? '생성 중...' : '만들기'}
            </button>
          </div>
          <input
            value={newCategory}
            onChange={(e) => setNewCategory(e.target.value)}
            placeholder="카테고리/검색어 (선택, 예: 휴대용 선풍기) - 쿠팡 인기상품을 참고해서 효과를 더 퀄리티 있게 만들어요"
            className="border border-paperLine bg-white px-2 py-1.5 text-xs w-full"
          />
        </div>
      )}
      {error && <p className="text-xs text-warn bg-warnBg rounded-md px-3 py-2 mb-3">{error}</p>}

      {projects.length === 0 ? (
        <p className="text-sm text-inkSoft">아직 만든 썸네일이 없어요.</p>
      ) : (
        <div className="grid gap-2">
          {projects.map((p) => {
            const images: any[] = p.thumbnail_images || [];
            return (
              <div key={p.id} className="card p-3 flex items-center justify-between gap-3">
                <button onClick={() => setActiveId(p.id)} className="min-w-0 flex-1 text-left">
                  <p className="font-semibold text-sm truncate">{p.title || '제목 없는 프로젝트'}</p>
                  <p className="text-xs text-inkSoft">
                    이미지 {images.length}개 · {new Date(p.created_at).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' })}
                  </p>
                </button>
                <button
                  onClick={() => startTransition(() => deleteProject(p.id))}
                  className="text-xs text-inkSoft hover:text-red-700 shrink-0"
                >
                  삭제
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
