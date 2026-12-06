'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { useMarginFields } from '@/lib/useMarginFields';
import ShippingCostCalculator, { type ShippingCalcState, type ShippingDims } from '@/components/ShippingCostCalculator';
import {
  RG_ACTUAL_XS,
  RG_MEASURED_SIZES,
  RG_PRESETS,
  RG_SIZES,
  RG_XS_LIST_PRICE,
  applyRgFees,
  classifyRocketGrowth,
  cloneDefaultTable,
  clearRgTable,
  loadRgTable,
  rgFeeFor,
  saveRgTable,
  type RgFeeTable,
  type RgSizeId,
} from '@/lib/rocketGrowth';
import { rgTableSvg, svgDataUrl } from '@/lib/rocketGrowthSvg';
import { FieldTag } from '@/components/FieldTag';
import { COUPANG_FEE_CATEGORIES, findFeeCategory, withVatPct } from '@/lib/coupangFees';

const fmt = (n: number) => Math.round(n).toLocaleString('ko-KR') + '원';

type Fields = ReturnType<typeof useMarginFields>;

// 등록/수정/옵션추가 폼 세 군데서 똑같이 쓰는 "마진 상세 항목" 블록. 두 구역으로 나눈다:
//   ① 마진 계산: 매입부가세 · 수수료(%) · 광고비(%) · 쿠폰 · 기타비용 · 배송비(쿠팡 로켓그로스 입출고+배송)
//   ② 해외배송: 상품 크기(가로·세로·높이)·무게·선적 수량 → 해외배송비(CBM 운임)와 로켓그로스 사이즈 유형이 같이 자동 계산
// ②에 크기·무게를 넣으면 쿠팡 "로켓그로스 사이즈 유형"(세 변의 합·무게 중 큰 쪽)이 정해지고, 그 유형의 개당 입출고+배송
// 요금이 ①의 배송비 칸에 자동으로 들어간다. 해외배송비도 계산기 결과가 자동으로 들어간다.
// 이미 값이 들어 있거나 사용자가 직접 고친 칸은 덮어쓰지 않는다 ("사이즈 기준으로 다시 반영" 버튼으로만 되돌림).
//
// 배송비(쿠팡이 정산에서 떼는 국내 배송비)와 해외배송비(중국->한국 CBM 운임)는 완전히 다른 비용이라 별도 항목이다.
// 쿠팡수수료/광고비는 비율(기본 8.6%/10%) 입력으로 자동 계산해서 hidden input으로 제출하고, 쿠폰 할인은 정률/정액을
// 골라 입력하면 결과 금액을 hidden input으로 제출한다. 매출부가세는 상단(판매가 옆)에서 따로 보여준다.
export function MarginDetailFields({
  fields,
  compact = false,
  intlShippingCalcInitial,
  feeCategoryInitial,
  quantity,
  onQuantityChange,
}: {
  fields: Fields;
  compact?: boolean;
  intlShippingCalcInitial?: ShippingCalcState | null;
  feeCategoryInitial?: string | null; // 저장돼 있던 쿠팡 수수료 카테고리
  // 발주 회차 폼처럼 수량을 바깥에서 관리할 때만 넘긴다 (해외배송 계산기의 수량 입력창과 연결됨)
  quantity?: string;
  onQuantityChange?: (v: string) => void;
}) {
  const inputCls = compact
    ? 'border border-paperLine bg-white px-2 py-1.5 text-xs font-mono'
    : 'border border-paperLine bg-white px-3 py-2 text-sm font-mono';
  const selectCls = compact
    ? 'border border-paperLine bg-white px-1.5 py-1.5 text-xs'
    : 'border border-paperLine bg-white px-2 py-2 text-sm';
  const suffixCls = compact ? 'text-[11px] text-inkSoft' : 'text-xs text-inkSoft';
  const labelCls = 'text-[10px] font-semibold text-inkSoft';
  const hasPrice = fields.price !== '';
  const gap = compact ? 'gap-2' : 'gap-3';

  // ---- 로켓그로스 사이즈 → 배송비 자동 반영 ----
  const [dims, setDims] = useState<ShippingDims | null>(null);
  const [table, setTable] = useState<RgFeeTable>(() => cloneDefaultTable());
  const [tableMsg, setTableMsg] = useState('');
  const [showTable, setShowTable] = useState(false);
  const categoryListId = useId();
  // 저장된 요금표는 브라우저에서만 읽을 수 있어서 화면이 뜬 뒤에 불러온다
  useEffect(() => {
    setTable(loadRgTable());
  }, []);

  const cls = dims ? classifyRocketGrowth(dims.length, dims.width, dims.height, dims.weightKg) : null;
  const fee = cls ? rgFeeFor(cls.id, table) : null;

  // 배송비 칸: 비어 있으면 자동 모드. 사용자가 직접 입력하면 수동 모드(덮어쓰지 않음).
  const [shipAuto, setShipAuto] = useState(fields.shipping === '');
  const lastShipAuto = useRef<number | null>(null);
  const shipChecked = useRef(false);
  useEffect(() => {
    if (!shipChecked.current && fee != null) {
      shipChecked.current = true;
      // 저장돼 있던 값이 지금 사이즈 기준 요금과 같으면 자동 상태로 이어간다
      if (!shipAuto && parseFloat(fields.shipping) === fee) {
        setShipAuto(true);
        lastShipAuto.current = fee;
      }
    }
    if (!shipAuto) return;
    if (fee != null) {
      if (String(fee) !== fields.shipping) fields.setShipping(String(fee));
      lastShipAuto.current = fee;
    } else if (lastShipAuto.current != null) {
      // 크기를 지웠으면 자동으로 넣었던 값도 같이 비운다
      fields.setShipping('');
      lastShipAuto.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fee, shipAuto]);

  // 해외배송비 칸: 계산기 결과(개당 금액)를 같은 방식으로 자동 반영
  const [intlAuto, setIntlAuto] = useState(fields.intlShipping === '');
  const [perUnit, setPerUnit] = useState(0);
  const lastIntlAuto = useRef<number | null>(null);
  const intlChecked = useRef(false);
  useEffect(() => {
    if (!intlChecked.current && perUnit > 0) {
      intlChecked.current = true;
      if (!intlAuto && parseFloat(fields.intlShipping) === perUnit) {
        setIntlAuto(true);
        lastIntlAuto.current = perUnit;
      }
    }
    if (!intlAuto) return;
    if (perUnit > 0) {
      if (String(perUnit) !== fields.intlShipping) fields.setIntlShipping(String(perUnit));
      lastIntlAuto.current = perUnit;
    } else if (lastIntlAuto.current != null) {
      fields.setIntlShipping('');
      lastIntlAuto.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [perUnit, intlAuto]);

  function updateTable(next: RgFeeTable) {
    setTable(next);
    setTableMsg(saveRgTable(next) ? '' : '이 브라우저에서는 요금표를 저장할 수 없어요 (이번 화면에서만 적용돼요).');
  }
  function setFee(id: RgSizeId, key: 'inout' | 'delivery', v: string) {
    const n = Math.max(0, Math.round(parseFloat(v) || 0));
    updateTable({ ...table, fees: { ...table.fees, [id]: { ...table.fees[id], [key]: n } } });
  }

  // 지금 수수료 칸 값과 맞는 카테고리 (선택 표시용)
  // 쿠팡 카테고리: 입력/선택하면 그 카테고리의 수수료(부가세 포함)가 칸에 자동으로 들어간다. 이후 칸을 직접 고치는 것도 자유.
  const [category, setCategory] = useState(feeCategoryInitial ?? '');
  const feeMatched = findFeeCategory(category);
  const feeMatchedPct = feeMatched ? withVatPct(feeMatched.pct) : null;
  const feeManual = feeMatchedPct != null && Math.abs((parseFloat(fields.feeRatePct) || 0) - feeMatchedPct) > 0.04;
  function onCategoryChange(v: string) {
    setCategory(v);
    const m = findFeeCategory(v);
    if (m) fields.setFeeRatePct(String(withVatPct(m.pct)));
  }
  const shipPlaceholder = fee != null ? String(fee) : '크기를 넣으면 자동';
  const shippingDiffers = fee != null && parseFloat(fields.shipping) !== fee;

  return (
    <>
      <input type="hidden" name="coupang_fee" value={hasPrice ? fields.coupangFee : ''} />
      <input type="hidden" name="ad_cost" value={hasPrice ? fields.adCost : ''} />
      <input type="hidden" name="coupon" value={hasPrice ? fields.couponAmount : ''} />

      {/* ① 마진 계산 */}
      <div className="border border-paperLine bg-white p-3 grid gap-2">
        <span className="text-xs font-semibold text-ink">① 마진 계산</span>
        <div className={`grid grid-cols-2 sm:grid-cols-3 items-start ${gap}`}>
          <label className="grid gap-0.5">
            <span className={labelCls}>
              매입부가세 (원)<FieldTag kind="auto" />
            </span>
            <input
              name="import_vat"
              value={fields.importVat}
              onChange={(e) => fields.setImportVat(e.target.value)}
              type="number"
              step="0.01"
              placeholder="매입원가 ÷ 11"
              title="매입원가 ÷ 11로 자동 계산돼요. 직접 고칠 수 있어요"
              className={inputCls + (!fields.importVatManual && fields.importVat !== '' ? ' bg-profitBg' : '')}
            />
            {fields.importVatManual ? (
              <button type="button" onClick={fields.resetImportVat} className="text-[11px] text-warn underline text-left">
                직접 입력한 값이에요 · 자동(매입원가 ÷ 11)으로 되돌리기
              </button>
            ) : (
              <span className="text-[11px] text-inkSoft">{fields.importVat !== '' ? '매입원가 ÷ 11 자동' : '매입원가를 넣으면 자동'}</span>
            )}
          </label>
          <div className="grid gap-0.5 sm:col-span-2">
            <span className={labelCls}>쿠팡 카테고리 → 수수료 (%)<FieldTag kind="auto" /></span>
            <div className="grid grid-cols-2 gap-2">
              <input
                name="fee_category"
                list={categoryListId}
                value={category}
                onChange={(e) => onCategoryChange(e.target.value)}
                placeholder="카테고리 (예: 생활용품)"
                autoComplete="off"
                className={inputCls.replace('font-mono', '')}
              />
              <div className="flex items-center gap-1">
                <input
                  value={fields.feeRatePct}
                  onChange={(e) => fields.setFeeRatePct(e.target.value)}
                  type="number"
                  step="0.1"
                  placeholder="8.6"
                  title="수수료(%) - 부가세 포함. 카테고리와 상관없이 직접 고칠 수 있어요"
                  className={inputCls + ' flex-1 min-w-0' + (feeMatched && !feeManual ? ' bg-profitBg' : '')}
                />
                <span className={suffixCls}>% (부가세 포함)</span>
              </div>
            </div>
            <datalist id={categoryListId}>
              {COUPANG_FEE_CATEGORIES.map((c) => (
                <option key={c.name} value={c.name}>
                  수수료 {c.pct}% + 부가세 = {withVatPct(c.pct)}%{c.source === 'blog' ? ' ※' : c.source === 'settlement' ? ' (정산서 확인)' : ''}
                </option>
              ))}
            </datalist>
            {feeMatched ? (
              feeManual ? (
                <p className="text-[11px] text-warn">
                  직접 입력한 수수료예요 ({feeMatched.name} 기준은 {feeMatchedPct}%).{' '}
                  <button type="button" onClick={() => onCategoryChange(feeMatched.name)} className="underline">
                    카테고리 기준으로 되돌리기
                  </button>
                </p>
              ) : (
                <p className="text-[11px] text-profit">
                  {feeMatched.name}: 수수료 {feeMatched.pct}% + 부가세 10% = {feeMatchedPct}% 자동 적용
                  {feeMatched.source === 'blog'
                    ? ' (※ 한 곳에서만 확인된 값)'
                    : feeMatched.source === 'settlement'
                      ? ' (실제 정산서에서 확인한 값)'
                      : feeMatched.source === 'official'
                        ? ' (쿠팡 공식 수수료표, 2019년 기준 표기 - 윙에서 한 번 더 확인하세요)'
                        : ''}
                </p>
              )
            ) : category.trim() ? (
              <p className="text-[11px] text-inkSoft">목록에 없는 카테고리예요. 수수료(%)는 직접 입력하세요.</p>
            ) : (
              <p className="text-[11px] text-inkSoft">카테고리를 고르거나 입력하면 수수료가 자동으로 들어가요. 비워 두고 수수료만 직접 입력해도 돼요.</p>
            )}
          </div>
          <label className="grid gap-0.5">
            <span className={labelCls}>광고비 (%)<FieldTag kind="auto" /></span>
            <input
              value={fields.adRatePct}
              onChange={(e) => fields.setAdRatePct(e.target.value)}
              type="number"
              step="0.1"
              placeholder="10"
              className={inputCls}
            />
          </label>
          <div className="grid gap-0.5">
            <span className={labelCls}>쿠폰 할인<FieldTag kind="optional" /></span>
            <div className="flex items-center gap-1">
              <select
                value={fields.couponMode}
                onChange={(e) => fields.setCouponMode(e.target.value as 'amount' | 'percent')}
                className={selectCls}
              >
                <option value="amount">정액</option>
                <option value="percent">정률</option>
              </select>
              <input
                value={fields.couponValue}
                onChange={(e) => fields.setCouponValue(e.target.value)}
                type="number"
                step="0.01"
                placeholder={fields.couponMode === 'percent' ? '할인율' : '할인액'}
                className={inputCls + ' flex-1 min-w-0'}
              />
              <span className={suffixCls}>{fields.couponMode === 'percent' ? '%' : '원'}</span>
            </div>
          </div>
          <label className="grid gap-0.5">
            <span className={labelCls}>기타 비용 (원)<FieldTag kind="optional" /></span>
            <input
              name="etc_cost"
              value={fields.etcCost}
              onChange={(e) => fields.setEtcCost(e.target.value)}
              type="number"
              step="0.01"
              placeholder="0"
              className={inputCls}
            />
          </label>
          <label className="grid gap-0.5">
            <span className={labelCls}>
              배송비 (로켓그로스 입출고+배송)<FieldTag kind="auto" />
            </span>
            <input
              name="shipping"
              value={fields.shipping}
              onChange={(e) => {
                fields.setShipping(e.target.value);
                setShipAuto(false); // 직접 고치는 순간부터 자동으로 덮어쓰지 않는다 (지웠다 다시 입력하는 중에 값이 되살아나지 않게)
              }}
              type="number"
              step="0.01"
              placeholder={shipPlaceholder}
              className={inputCls + (shipAuto && fee != null ? ' bg-profitBg' : '')}
            />
          </label>
        </div>
        <p className="text-[10px] text-inkSoft leading-relaxed">
          카테고리별 수수료율은 쿠팡 공식 안내를 인용한 정리글 기준 <strong>참고값</strong>이에요(※는 한 곳에서만 확인된 값). 쿠팡 요율은 부가세 별도라 화면에는 부가세
          10%를 더한 값이 들어가요. WING의 &quot;판매수수료&quot;와 다르면 칸에서 직접 고쳐 쓰세요.
        </p>
        {hasPrice && (
          <p className={suffixCls}>
            자동 계산 - 쿠팡수수료 {fmt(fields.coupangFee)} (판매가의 {fields.feeRatePct || 0}%) · 광고비{' '}
            {fmt(fields.adCost)} (판매가의 {fields.adRatePct || 0}%)
            {fields.couponAmount > 0 && ` · 쿠폰 할인 ${fmt(fields.couponAmount)}`}
          </p>
        )}
      </div>

      {/* ② 해외배송 + 로켓그로스 사이즈 */}
      <div className="border border-paperLine bg-white p-3 grid gap-2">
        <span className="text-xs font-semibold text-ink">② 해외배송 (중국→한국) · 로켓그로스 사이즈</span>
        <label className="grid gap-0.5">
          <span className={labelCls}>
            해외배송비 (개당, 원)<FieldTag kind="auto" />
            <span className="font-normal"> {intlAuto && perUnit > 0 ? '아래 계산기에서 자동' : '크기·수량을 넣으면 자동'}</span>
          </span>
          <input
            name="intl_shipping"
            value={fields.intlShipping}
            onChange={(e) => {
              fields.setIntlShipping(e.target.value);
              setIntlAuto(false);
            }}
            type="number"
            step="0.01"
            placeholder="크기·수량을 넣으면 자동"
            className={inputCls + (intlAuto && perUnit > 0 ? ' bg-profitBg' : '')}
          />
        </label>

        <ShippingCostCalculator
          defaultOpen
          unitCost={parseFloat(fields.cost) || 0}
          onApply={(v) => {
            fields.setIntlShipping(String(Math.round(v)));
            setIntlAuto(true);
          }}
          onDimsChange={setDims}
          onPerUnitChange={setPerUnit}
          initial={intlShippingCalcInitial}
          quantity={quantity}
          onQuantityChange={onQuantityChange}
        />

        <div className="border-t border-paperLine pt-2 grid gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-inkSoft">로켓그로스 사이즈 유형 (세 변의 합 · 무게 중 큰 쪽)</span>
            <button
              type="button"
              onClick={() => setShowTable(true)}
              className="shrink-0 px-2 py-1 text-[11px] font-semibold border border-paperLine text-accent hover:bg-paper"
            >
              📋 기준표 보기
            </button>
          </div>
          {cls == null ? (
            <p className={suffixCls}>위 계산기의 &quot;박스 크기로 계산&quot;에 가로·세로·높이(와 무게)를 넣으면 사이즈 유형과 배송비가 자동으로 정해져요.</p>
          ) : cls.overLimit ? (
            <p className="text-xs text-warn bg-warnBg px-2 py-1.5">{cls.reason}</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                {RG_SIZES.map((s) => (
                  <span
                    key={s.id}
                    className={`px-2 py-0.5 text-[11px] border ${
                      s.id === cls.id ? 'bg-ink text-white border-ink font-semibold' : 'border-paperLine text-inkSoft'
                    }`}
                  >
                    {s.name}
                  </span>
                ))}
              </div>
              <p className={suffixCls}>{cls.reason}</p>
              {fee != null && cls.id && (
                <p className="text-xs text-ink">
                  개당 입출고 {fmt(table.fees[cls.id].inout)} + 배송 {fmt(table.fees[cls.id].delivery)}
                  {table.vat ? ' (부가세 10% 포함)' : ''} = <strong className="font-mono">{fmt(fee)}</strong>
                  {shipAuto ? ' → ① 배송비 칸에 자동 반영됨' : ''}
                </p>
              )}
              {cls.id && !RG_MEASURED_SIZES.includes(cls.id) && (
                <p className="text-[11px] text-warn">
                  이 사이즈는 실제 정산 자료가 없어 쿠팡 공식 시작 요금(~원부터)을 쓰고 있어요. 실제 청구액은 더 높을 수 있으니 윙에서 확인해 요금표를 고쳐 주세요.
                </p>
              )}
              {shippingDiffers && !shipAuto && (
                <button
                  type="button"
                  onClick={() => {
                    fields.setShipping(String(fee));
                    setShipAuto(true);
                  }}
                  className="text-[11px] text-accent underline text-left"
                >
                  직접 입력한 배송비 대신 사이즈 기준 {fmt(fee as number)}으로 다시 반영
                </button>
              )}
            </>
          )}

          <details className="text-[11px] text-inkSoft">
            <summary className="cursor-pointer text-accent">로켓그로스 요금표 확인·수정 (입출고비 + 배송비)</summary>
            <div className="mt-2 grid gap-1.5">
              <p className="leading-relaxed">
                <strong>극소형</strong>은 실제 정산서(2026-12, 입출고비·배송비 파일)에서 뽑은 <strong>실청구액(프로모션 할인 적용, 부가세 별도)</strong>이에요.
                같은 극소형이어도 카테고리·판매가에 따라 달라서 아래 버튼으로 고를 수 있어요. 그 밖의 사이즈는 정산 자료가 없어 쿠팡 공식 공개 페이지의
                시작 요금(&quot;~원부터&quot;)이라 실제보다 낮을 수 있어요. 실제 요금은 윙(WING)에서 확인해 고쳐 쓰세요. 이 브라우저에 저장돼요.
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                <span>극소형 정산 실측 불러오기:</span>
                {RG_ACTUAL_XS.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    title={`${a.name} · ${a.priceNote} · 입출고 ${fmt(a.inout)} + 배송 ${fmt(a.delivery)} (부가세 별도)`}
                    onClick={() => updateTable(applyRgFees(table, { xs: { inout: a.inout, delivery: a.delivery } }))}
                    className="px-2 py-0.5 border border-paperLine text-accent"
                  >
                    {a.name.split(' > ')[1] ?? a.name}
                  </button>
                ))}
                <button
                  type="button"
                  title="프로모션 할인 전 정가. 프로모션이 끝났을 때를 가정해 볼 때 쓰세요."
                  onClick={() => updateTable(applyRgFees(table, { xs: RG_XS_LIST_PRICE }))}
                  className="px-2 py-0.5 border border-paperLine text-warn"
                >
                  정가(할인 전)
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span>공식 시작 요금 불러오기(전 사이즈):</span>
                {RG_PRESETS.map((pr) => (
                  <button
                    key={pr.id}
                    type="button"
                    onClick={() => updateTable(applyRgFees(table, pr.fees))}
                    className="px-2 py-0.5 border border-paperLine text-accent"
                  >
                    {pr.name}
                  </button>
                ))}
              </div>
              <p className="leading-relaxed">
                실측 요금표(극소형, 부가세 별도):{' '}
                {RG_ACTUAL_XS.map((a) => `${a.name} ${a.priceNote} → 입출고 ${a.inout.toLocaleString('ko-KR')} + 배송 ${a.delivery.toLocaleString('ko-KR')}`).join(' / ')}.
                정가는 입출고 {RG_XS_LIST_PRICE.inout.toLocaleString('ko-KR')} + 배송 {RG_XS_LIST_PRICE.delivery.toLocaleString('ko-KR')}이고, 프로모션 할인이 빠진 금액을 내고 있어요.
              </p>
              <div className="grid grid-cols-[4rem_1fr_1fr_4.5rem] gap-1 items-center">
                <span />
                <span className="text-[10px]">입출고비(원)</span>
                <span className="text-[10px]">배송비(원)</span>
                <span className="text-[10px] text-right">합계</span>
                {RG_SIZES.map((s) => (
                  <RateRow
                    key={s.id}
                    name={s.name}
                    row={table.fees[s.id]}
                    total={rgFeeFor(s.id, table) ?? 0}
                    onChange={(key, v) => setFee(s.id, key, v)}
                  />
                ))}
              </div>
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={table.vat}
                  onChange={(e) => updateTable({ ...table, vat: e.target.checked })}
                />
                요금에 부가세 10%를 더해서 반영 (정산에서 부가세 포함으로 빠지는 금액을 쓰고 싶을 때)
              </label>
              <button
                type="button"
                onClick={() => {
                  clearRgTable();
                  setTable(cloneDefaultTable());
                  setTableMsg('기본값으로 되돌렸어요.');
                }}
                className="text-left underline w-fit"
              >
                기본값으로 되돌리기
              </button>
              {tableMsg && <p>{tableMsg}</p>}
            </div>
          </details>
        </div>
      </div>
      {showTable && <RgTableModal table={table} highlight={cls?.id ?? null} onClose={() => setShowTable(false)} />}
    </>
  );
}

// 사이즈 구분 기준 + 입출고비·배송비를 한 장의 표 이미지로 보여준다. 현재 상품의 사이즈 유형 열은 빨간 테두리로 표시.
function RgTableModal({ table, highlight, onClose }: { table: RgFeeTable; highlight: RgSizeId | null; onClose: () => void }) {
  const [msg, setMsg] = useState('');
  const svg = rgTableSvg(
    table,
    highlight,
    '입출고/배송 요금은 상품 카테고리·최종 판매가에 따라 달라요. 표의 금액은 이 화면의 요금표(수정 가능)예요.' + (table.vat ? ' 부가세 10% 포함.' : ' 부가세 별도.')
  );
  const url = svgDataUrl(svg);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // 이미지(PNG)로 저장: SVG를 캔버스에 그려서 내려받는다
  function savePng() {
    setMsg('');
    const img = new Image();
    img.onload = () => {
      try {
        const scale = 2;
        const canvas = document.createElement('canvas');
        canvas.width = img.width * scale;
        canvas.height = img.height * scale;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('canvas');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => {
          if (!blob) {
            setMsg('이미지로 저장하지 못했어요. 화면을 캡처해서 쓰세요.');
            return;
          }
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = '로켓그로스_사이즈_요금표.png';
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        }, 'image/png');
      } catch {
        setMsg('이미지로 저장하지 못했어요. 화면을 캡처해서 쓰세요.');
      }
    };
    img.onerror = () => setMsg('이미지로 저장하지 못했어요. 화면을 캡처해서 쓰세요.');
    img.src = url;
  }

  return (
    <div
      className="fixed inset-0 z-[100] bg-black/60 flex items-center justify-center p-3"
      role="dialog"
      aria-label="로켓그로스 사이즈·요금 기준표"
      onClick={onClose}
    >
      <div className="bg-white max-w-[960px] w-full max-h-[92vh] overflow-auto p-3 grid gap-2" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold text-ink">로켓그로스 사이즈 · 요금 기준표</span>
          <div className="flex items-center gap-2">
            <button type="button" onClick={savePng} className="px-2 py-1 text-[11px] font-semibold border border-paperLine text-accent">
              이미지로 저장
            </button>
            <button type="button" onClick={onClose} className="px-2 py-1 text-[11px] font-semibold border border-paperLine text-inkSoft">
              닫기
            </button>
          </div>
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt="로켓그로스 사이즈 유형과 입출고비·배송비 기준표" className="w-full h-auto border border-paperLine" />
        {msg && <p className="text-[11px] text-warn">{msg}</p>}
      </div>
    </div>
  );
}

function RateRow({
  name,
  row,
  total,
  onChange,
}: {
  name: string;
  row: { inout: number; delivery: number };
  total: number;
  onChange: (key: 'inout' | 'delivery', v: string) => void;
}) {
  const cls = 'border border-paperLine bg-white px-1.5 py-1 text-[11px] font-mono w-full';
  return (
    <>
      <span className="text-[11px]">{name}</span>
      <input type="number" value={row.inout} onChange={(e) => onChange('inout', e.target.value)} className={cls} />
      <input type="number" value={row.delivery} onChange={(e) => onChange('delivery', e.target.value)} className={cls} />
      <span className="text-right font-mono text-ink">{total.toLocaleString('ko-KR')}</span>
    </>
  );
}
