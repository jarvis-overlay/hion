import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { uploadDetailSources } from '@/app/dashboard/sales/detail-pages/actions';

// 상세페이지 사진 업로드(3장 묶음) + 분석.
// 서버 액션으로 부르면 서버가 오류 페이지를 돌려줬을 때 Next가 오류 없이 "결과 없음"으로 넘겨서
// 화면이 원인도 못 보여주고 멈췄다(실측 재현). 일반 API로 받으면 HTTP 상태와 오류 문구를 그대로 볼 수 있다.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function POST(request: Request) {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: '로그인이 풀렸어요. 페이지를 새로고침해서 다시 로그인해주세요.' }, { status: 401 });
    }
    const form = await request.formData();
    const projectId = String(form.get('projectId') || '').trim();
    if (!projectId) return NextResponse.json({ error: '프로젝트 정보가 없어요. 새로고침 후 다시 시도해주세요.' }, { status: 400 });
    const results = await uploadDetailSources(projectId, form);
    return NextResponse.json(results);
  } catch (e: any) {
    console.error('[api/detail-sources] 실패', e);
    return NextResponse.json({ error: e?.message || '사진 업로드 중 서버 오류가 났어요.' }, { status: 500 });
  }
}
