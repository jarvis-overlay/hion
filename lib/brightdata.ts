// Bright Data Web Unlocker로 쿠팡 전체 판매 랭킹(우리 판매 데이터가 아니라
// 시장 전체)과 1688/알리바바 소싱 후보를 실시간으로 긁어온다. 공개 API가
// 없는 데이터라서 직접 페이지를 읽어와서 파싱한다.

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} 환경변수가 설정 안 되어있어요.`);
  return v;
}

// Bright Data 계정이 최근 성공률 저하로 자동 스로틀링되는 걸 실측으로
// 확인함 (응답 헤더 x-brd-error-code: sr_rate_limit, "분당 10건으로
// 낮춰라"는 메시지). 여러 건을 한꺼번에 병렬로 쏘면 그 즉시 전부
// 429(게이트웨이 자체는 200으로 감싸서 응답하고 본문에 스로틀 메시지를
// 텍스트로 담아 보냄 - 캡차 문구가 없어서 예전 코드는 이걸 "성공"으로
// 오판했다)로 거부된다. 요청 시작 시점을 전역으로 관리해서 최근 60초
// 동안 시작한 요청이 이 한도를 넘지 않을 때까지 대기시킨다 - 실제
// 응답을 기다리는 게 아니라 "새 요청을 시작해도 되는 타이밍"만 조절
// 하는 것이라, 동시에 여러 건이 응답 대기 중인 것 자체는 괜찮다.
const RATE_LIMIT_PER_MINUTE = 8; // 계정 한도(10)보다 여유를 둠
const RATE_WINDOW_MS = 60000;
const requestStartTimes: number[] = [];

async function waitForRateLimitSlot(): Promise<void> {
  for (;;) {
    const now = Date.now();
    while (requestStartTimes.length > 0 && now - requestStartTimes[0] >= RATE_WINDOW_MS) {
      requestStartTimes.shift();
    }
    if (requestStartTimes.length < RATE_LIMIT_PER_MINUTE) {
      requestStartTimes.push(now);
      return;
    }
    const waitMs = RATE_WINDOW_MS - (now - requestStartTimes[0]) + 50;
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

function isThrottleResponse(text: string): boolean {
  return /auto-throttled|decrease your request rate|rate.?limit/i.test(text.slice(0, 300));
}

// 서버리스 함수 전체 타임아웃(120초) 안에서 여러 키워드를 병렬 조회해야
// 하므로, 개별 요청 하나가 무한정 오래 걸려서 전체를 물고 가지 않도록
// 요청당 타임아웃을 짧게 건다.
async function unlockerMarkdown(
  url: string,
  options: { country?: string; retries?: number; timeoutMs?: number } = {}
): Promise<string> {
  const apiKey = requireEnv('BRIGHTDATA_API_KEY');
  const zone = requireEnv('BRIGHTDATA_UNLOCKER_ZONE');
  const retries = options.retries ?? 0;
  const timeoutMs = options.timeoutMs ?? 30000;

  for (let attempt = 0; attempt <= retries; attempt++) {
    await waitForRateLimitSlot();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch('https://api.brightdata.com/request', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          url,
          zone,
          format: 'raw',
          data_format: 'markdown',
          ...(options.country ? { country: options.country } : {}),
        }),
        signal: controller.signal,
      });

      if (res.ok) {
        const text = await res.text();
        // 빈 응답(HTTP 200인데 바디가 없거나 너무 짧음), 캡차/차단
        // 페이지, 스로틀 메시지(게이트웨이가 200으로 감싸서 보냄) 모두
        // 실패로 취급해서 재시도한다. 예전엔 이런 케이스를 놓쳐서
        // "성공"으로 처리한 뒤 그 텍스트를 그대로 반환 -> 파싱 결과가
        // 항상 0건이 되는 버그가 있었다.
        if (
          text.length >= 50 &&
          !/captcha|protection page/i.test(text.slice(0, 200)) &&
          !isThrottleResponse(text)
        ) {
          return text;
        }
      }
      if (attempt === retries) {
        // HTTP 200인데 여기까지 왔다면 응답이 캡차/차단 페이지이거나 내용이 비어 있다는 뜻
        throw new Error(
          res.ok
            ? '쿠팡이 페이지를 막았거나 내용이 비어 있어요 (캡차 가능성). 잠시 뒤 다시 눌러보세요'
            : res.status === 401 || res.status === 403
              ? `Bright Data 인증 실패 (HTTP ${res.status}): 서버에 넣어 둔 Bright Data 키가 틀렸거나 만료·정지됐을 수 있어요. 관리자가 Bright Data 키와 계정 상태(잔액)를 확인해야 해요. 그동안은 비교 상품을 직접 추가해 주세요`
              : res.status === 402
                ? 'Bright Data 잔액이 부족해요. 충전 후 다시 시도하거나 비교 상품을 직접 추가해 주세요'
                : `Bright Data 요청 실패 (HTTP ${res.status})`
        );
      }
    } catch (e: any) {
      if (attempt === retries) {
        throw e?.name === 'AbortError' ? new Error('Bright Data 요청 시간 초과') : e;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('Bright Data 요청 실패');
}

export interface CoupangBestseller {
  rank: number;
  name: string;
  price: string | null;
  reviewCount: string | null;
  url: string;
  imageUrl: string | null;
}

// 쿠팡 검색 결과를 판매량순으로 정렬해서 가져온다 - 우리 판매 데이터가
// 아니라 쿠팡 전체(다른 셀러 포함) 시장에서 실제로 잘 팔리는 상품 신호.
//
// budgetMs를 주면, 응답은 왔지만(캡차 텍스트 없음) 페이지 형태가 달라
// 파싱 결과가 0건인 경우까지 포함해서 그 시간 안에서 통째로 재시도한다
// (unlockerMarkdown 내부 재시도는 명시적 캡차/빈 응답만 잡아내고, 이
// "성공했지만 파싱 결과 0건"인 케이스는 못 잡기 때문). budgetMs를 안 주면
// 예전과 동일하게 딱 1번만 시도한다 - AI 추천처럼 여러 건을 병렬로 조회할
// 땐 이미 시간 예산이 빠듯해서 여기서 추가로 재시도하면 안 됨.
export async function fetchCoupangBestsellers(
  keyword: string,
  limit = 8,
  options: { budgetMs?: number } = {}
): Promise<CoupangBestseller[]> {
  const deadline = Date.now() + (options.budgetMs ?? 0);
  let lastError: unknown = null;
  let attempt = 0;

  do {
    try {
      // 재시도할 때마다 검색 주소 형태를 바꿔본다(정렬 옵션 때문에 차단/다른
      // 페이지가 나오는 경우를 피하려고).
      const results = await fetchCoupangBestsellersOnce(keyword, limit, attempt % 2);
      if (results.length > 0) return results;
    } catch (e) {
      lastError = e;
    }
    attempt++;
  } while (Date.now() < deadline);

  if (lastError) throw lastError;
  return [];
}

function parseMarkdownProductBody(body: string): { price: string | null; reviewCount: string | null } {
  const priceLines = [...body.matchAll(/(?:^|\n)\s*([\d,]{3,})원\s*(?=\n|$)/g)].map((x) => x[1]);
  const discountMatch = body.match(/할인\s*([\d,]+)원/);
  let price: string | null = null;
  for (const p of priceLines) {
    if (discountMatch && p === discountMatch[1]) continue;
    price = p;
    break;
  }
  const reviewMatch = body.match(/(?:^|\n)\s*\((\d[\d,]*)\)\s*(?=\n|$)/);
  return { price, reviewCount: reviewMatch ? reviewMatch[1] : null };
}

// 쿠팡 검색결과 마크다운에서 상품을 뽑는다. 1순위는 지금까지 검증된 정확한
// 모양, 그게 0건이면 2순위로 "상품 링크(/vp/products/...) 앞쪽에서 사진·이름·가격을
// 찾는" 느슨한 방식으로 읽는다 - 쿠팡이 줄바꿈/모양을 조금 바꿔도 읽히게.
export function parseCoupangSearchMarkdown(md: string, limit = 8): CoupangBestseller[] {
  const results: CoupangBestseller[] = [];

  const strictRe =
    /\*\s+\[\s*\n\s*!\[([^\]]*)\]\(([^)]*)\)\s*\n\s*\1\s*\n([\s\S]*?)\]\((\/vp\/products\/[^)]+)\)/g;
  let m: RegExpExecArray | null;
  let rank = 0;
  while ((m = strictRe.exec(md)) && results.length < limit) {
    rank++;
    const { price, reviewCount } = parseMarkdownProductBody(m[3]);
    results.push({
      rank,
      name: m[1].trim(),
      price,
      reviewCount,
      url: `https://www.coupang.com${m[4]}`,
      // 쿠팡 이미지는 "//thumbnail..."처럼 https:가 빠진 주소로 올 때가 많다 (그대로는 내려받을 수 없다)
      imageUrl: m[2].trim() ? (m[2].trim().startsWith('//') ? `https:${m[2].trim()}` : m[2].trim()) : null,
    });
  }
  if (results.length > 0) return results;

  // 느슨한 방식
  const linkRe = /\]\(((?:https?:)?(?:\/\/www\.coupang\.com)?\/vp\/products\/(\d+)[^)\s]*)(?:\s+"[^"]*")?\)/g;
  const seen = new Set<string>();
  let prevEnd = 0;
  while ((m = linkRe.exec(md)) && results.length < limit) {
    const productId = m[2];
    const chunkStart = Math.max(prevEnd, m.index - 1500);
    const chunk = md.slice(chunkStart, m.index);
    prevEnd = m.index + m[0].length;
    if (seen.has(productId)) continue;

    const images = [...chunk.matchAll(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g)];
    const lastImg = images.length > 0 ? images[images.length - 1] : null;
    let name = (lastImg?.[1] || '').trim();
    if (name.length < 4) {
      // 사진 설명이 비어 있으면 가격/별점 줄이 아닌 가장 긴 텍스트 줄을 이름으로 본다
      const lines = chunk
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .split('\n')
        .map((l) => l.replace(/[\[\]*]/g, '').trim())
        .filter((l) => l.length >= 4 && !/^[\d,]+원?$/.test(l) && !/^\(\d[\d,]*\)$/.test(l) && !/^\(?https?:/.test(l));
      name = lines.sort((a, b) => b.length - a.length)[0] || '';
    }
    if (!name) continue;

    seen.add(productId);
    const { price, reviewCount } = parseMarkdownProductBody(chunk);
    let url = m[1];
    if (url.startsWith('//')) url = `https:${url}`;
    else if (url.startsWith('/')) url = `https://www.coupang.com${url}`;
    results.push({
      rank: results.length + 1,
      name,
      price,
      reviewCount,
      url,
      imageUrl: lastImg ? (lastImg[2].startsWith('//') ? `https:${lastImg[2]}` : lastImg[2]) : null,
    });
  }
  return results;
}

async function fetchCoupangBestsellersOnce(
  keyword: string,
  limit: number,
  variant = 0
): Promise<CoupangBestseller[]> {
  // 실측 결과 실패 원인은 타임아웃보다 캡차 차단이 더 많았다 (14~20초
  // 만에 캡차로 막혀서 끝나는 패턴). 재시도를 2회로 늘려서 캡차를
  // 우회할 확률을 높인다.
  const q = encodeURIComponent(keyword);
  const url =
    variant === 0
      ? `https://www.coupang.com/np/search?component=&q=${q}&sorter=saleCountDesc`
      : `https://www.coupang.com/np/search?q=${q}&channel=user`;
  const md = await unlockerMarkdown(url, { country: 'kr', timeoutMs: 45000, retries: 2 });

  const results = parseCoupangSearchMarkdown(md, limit);
  if (results.length > 0) return results;

  // 응답은 왔는데 상품을 하나도 못 읽음 - 원인을 맥북 로그(pm2 logs)에서 볼 수 있게 남긴다.
  const hasProductLinks = /\/vp\/products\//.test(md);
  console.error(
    `[coupang search] 0건 (keyword="${keyword}", variant=${variant}, len=${md.length}, 상품링크=${hasProductLinks}) 응답 앞부분: ${md
      .slice(0, 300)
      .replace(/\s+/g, ' ')}`
  );
  if (!hasProductLinks) {
    throw new Error('쿠팡이 검색 결과 대신 차단/빈 페이지를 돌려줬어요. 잠시 뒤 다시 눌러보세요.');
  }
  return [];
}

export interface AlibabaProduct {
  name: string;
  price: string | null;
  url: string;
  imageUrl: string | null;
}

// 알리바바(alibaba.com)에서 소싱 후보 상품을 검색한다 - 1688은 중국 국내용
// 사이트라 봇 차단이 훨씬 강해서, 해외 소싱 셀러도 실제로 많이 쓰는
// alibaba.com(영문/도매)을 대신 사용한다.
export async function fetchAlibabaProducts(
  keyword: string,
  limit = 3
): Promise<AlibabaProduct[]> {
  // 알리바바는 봇 차단이 강해서 정상 응답도 60초 가까이 걸릴 수 있다.
  // 재시도를 완전히 없애봤더니(최악 75초) 소싱 링크가 통째로 안 나오는
  // 경우가 늘어서, timeoutMs를 60초로 줄이는 대신 재시도는 1회 유지해서
  // 최악 시간을 120초로 눌렀다(원래 150초). 상품 추천 파이프라인 전체가
  // 300초 한도에 붙어있어서(재시도 없앤 버전 실측 229초) 이 정도면
  // 여유 안에서 재시도 효과를 살릴 수 있다.
  const md = await unlockerMarkdown(
    `https://www.alibaba.com/trade/search?SearchText=${encodeURIComponent(keyword)}`,
    { country: 'us', timeoutMs: 60000, retries: 1 }
  );

  const headingRe = /^## \[(.+?)\]\((\/\/www\.alibaba\.com\/product-detail\/[^)]+)\)/gm;
  const headings = [...md.matchAll(headingRe)];

  const results: AlibabaProduct[] = [];
  for (let i = 0; i < headings.length && results.length < limit; i++) {
    const name = headings[i][1]
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\*\*/g, '')
      .trim();
    const url = 'https:' + headings[i][2];
    const start = headings[i].index!;
    const end = i + 1 < headings.length ? headings[i + 1].index! : md.length;
    const chunk = md.slice(start, Math.min(end, start + 2000));
    const priceMatch = chunk.match(/\$([\d.]+)(?:-([\d.]+))?/);
    const price = priceMatch
      ? priceMatch[2]
        ? `$${priceMatch[1]}-${priceMatch[2]}`
        : `$${priceMatch[1]}`
      : null;

    // 상품 썸네일은 보통 헤딩 바로 앞쪽에 같은 상품 링크로 감싸여 등장한다
    const before = md.slice(Math.max(0, start - 1500), start);
    const imageMatches = [
      ...before.matchAll(/!\[[^\]]*\]\((https:[^)]+\.(?:jpg|jpeg|png|webp)[^)]*)\)/g),
    ];
    const imageUrl = imageMatches.length > 0 ? imageMatches[imageMatches.length - 1][1] : null;

    results.push({ name, price, url, imageUrl });
  }
  return results;
}


// ---------------------------------------------------------------------------
// 쿠팡 상품 페이지의 갤러리(판매자가 올린 추가 이미지) 이미지 주소
// ---------------------------------------------------------------------------
// 검색결과에는 대표 이미지 한 장뿐이라 "잘 팔리는 상품이 추가 이미지를 어떻게
// 구성하는지"는 알 수 없다. 상품 페이지에는 대표 이미지 옆 작은 썸네일 줄(갤러리)이
// 있어서 그 주소들을 뽑아 큰 크기로 바꿔 쓴다.
//
// 페이지 형태가 바뀌면 못 읽을 수 있어서(실제 쿠팡 페이지로 검증한 파서가 아님),
// 못 읽으면 빈 배열을 돌려주고 호출한 쪽이 대표 이미지 분석으로 대체한다.
export function extractCoupangGalleryImageUrls(markdown: string, limit = 8): string[] {
  const re = /(?:https?:)?\/\/[a-z0-9.-]*coupangcdn\.com\/[^\s)\]"'<>\\]+?\.(?:jpe?g|png|webp)/gi;
  const seen = new Set<string>();
  const all: string[] = [];
  for (const m of markdown.matchAll(re)) {
    let u = m[0];
    if (u.startsWith('//')) u = `https:${u}`;
    // 같은 이미지가 크기만 다르게 여러 번 나오므로 "/image/" 뒤 경로로 중복을 제거한다
    const key = u.split('/image/')[1] || u;
    if (seen.has(key)) continue;
    seen.add(key);
    all.push(u);
  }

  // 1순위: 대표 이미지 옆 갤러리 썸네일 줄(작은 크기로 나열됨). 추천/광고 상품
  // 이미지는 더 큰 크기라서 크기로 구분한다.
  const gallery = all.filter((u) => /\/thumbnails\/remote\/(?:48x48|50x50|60x60|92x92)ex\//.test(u));
  // 2순위: 상품 이미지 경로의 앞쪽 이미지들
  const fallback = all.filter((u) => /\/image\/(?:retail|vendor_inventory)\//.test(u));
  const chosen = gallery.length >= 2 ? gallery : fallback;

  return chosen
    .slice(0, limit)
    .map((u) => u.replace(/\/thumbnails\/remote\/\d+x\d+ex\//, '/thumbnails/remote/492x492ex/'));
}

export async function fetchCoupangGalleryImageUrls(productUrl: string, limit = 8): Promise<string[]> {
  const md = await unlockerMarkdown(productUrl, { country: 'kr', timeoutMs: 45000, retries: 1 });
  return extractCoupangGalleryImageUrls(md, limit);
}

// ---------------------------------------------------------------------------
// 쿠팡 상품 페이지의 "상세 설명" 이미지(판매자가 올린 긴 상세페이지 이미지) 주소
// ---------------------------------------------------------------------------
// 상세페이지가 어떤 순서/구성으로 흘러가는지 배우려면 상위 상품의 상세 설명 이미지를
// 봐야 한다. 갤러리 썸네일(/thumbnails/remote/)과 달리 판매자가 올린 원본 이미지
// 경로(vendor_inventory 등)를 쓴다. 실제 쿠팡 페이지로 검증한 파서가 아니라서 못 읽으면
// 빈 배열을 돌려주고, 호출한 쪽이 다른 이미지로 대체한다.
// diag를 주면 "이미지 주소를 몇 개 봤고 어떤 형태였는지"를 채워준다 (상세 이미지를 못 찾을 때 화면에 원인 단서를 보이려고)
export function extractCoupangDetailImageUrls(
  markdown: string,
  limit = 10,
  diag?: { total: number; samples: string[] }
): string[] {
  const re = /(?:https?:)?\/\/[a-z0-9.-]*coupangcdn\.com\/[^\s)\]"'<>\\]+?\.(?:jpe?g|png|webp)/gi;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of markdown.matchAll(re)) {
    let u = m[0];
    if (u.startsWith('//')) u = `https:${u}`;
    if (diag) {
      diag.total++;
      const sample = u.replace(/^https:\/\//, '').split('?')[0].replace(/[^/]+$/, '…');
      if (diag.samples.length < 3 && !diag.samples.includes(sample)) diag.samples.push(sample);
    }
    // 갤러리/추천 썸네일은 건너뛴다. 단, 판매자 상세 이미지 경로(vendor_inventory 등)이고 작은 썸네일이 아니면 상세 이미지로 본다
    // (예전엔 /thumbnails/remote/ 주소를 전부 버렸는데, 상세 이미지도 이 형태로 올 수 있다)
    if (/\/thumbnails\/remote\//.test(u)) {
      const size = u.match(/\/thumbnails\/remote\/(?:q\d+\/)?(\d+)x\d+ex\//);
      const isVendorPath = /\/image\/(?:vendor_inventory|vendoritem|landing|content)/.test(u);
      if (!isVendorPath || (size && Number(size[1]) < 300)) continue;
    }
    if (/(?:icon|badge|logo|sprite|banner|rocket)/i.test(u)) continue;
    if (!/\/image\/(?:vendor_inventory|product|retail\/images|landing|content)\b|vendor_inventory|\/vendoritem\//.test(u)) continue;
    const key = u.split('/image/')[1] || u;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(u);
    if (out.length >= limit) break;
  }
  return out;
}

export async function fetchCoupangDetailImageUrls(
  productUrl: string,
  limit = 10,
  diag?: { total: number; samples: string[] }
): Promise<string[]> {
  const md = await unlockerMarkdown(productUrl, { country: 'kr', timeoutMs: 45000, retries: 1 });
  return extractCoupangDetailImageUrls(md, limit, diag);
}

// ---------------------------------------------------------------------------
// 쿠팡 상품 페이지 원문(마크다운) - 상품정보/옵션 텍스트를 읽기 위해 쓴다
// ---------------------------------------------------------------------------
// 화면에서 넘어온 주소를 그대로 Bright Data에 넘기면 임의 사이트를 대신 읽어주는
// 통로가 되므로, 쿠팡 상품 페이지(/vp/products/...) 주소만 허용한다.
export function isCoupangProductUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return (
      u.protocol === 'https:' &&
      u.hostname === 'www.coupang.com' &&
      u.port === '' &&
      !u.username &&
      !u.password &&
      u.pathname.startsWith('/vp/products/')
    );
  } catch {
    return false;
  }
}

export async function fetchCoupangProductMarkdown(productUrl: string): Promise<string> {
  if (!isCoupangProductUrl(productUrl)) throw new Error('쿠팡 상품 주소가 아니에요.');
  // 검증한 값(정규화된 href)만 넘긴다. 맥북은 Cloudflare Tunnel 100초 제한이 있어서
  // 한 후보가 그 안에 끝나도록 요청 타임아웃을 짧게(35초) 둔다.
  return unlockerMarkdown(new URL(productUrl).href, { country: 'kr', timeoutMs: 35000, retries: 1 });
}
