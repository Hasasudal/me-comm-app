# 미컴 라운지

경성대학교 미디어커뮤니케이션학과 학생 커뮤니티 웹입니다. 운영 주소는 https://micom.loungee.workers.dev 입니다.

## 기능

**회원**
- `@ks.ac.kr` 학교 이메일로 가입, 이메일 인증, 로그인, 비밀번호 재설정
- 인증 메일이 오지 않으면 로그인만 해 두고 운영진 승인으로 가입(미인증 표시와 메일 재확인 안내)
- 계정 설정에서 이름·학교 이메일·비밀번호 변경, 뉴스레터 수신 설정, 전체 로그아웃, 회원 탈퇴

**게시판**
- 통합 게시판, 자유게시판, 동아리(개설 신청과 승인), 공모전 모집(마감일·모집 인원)
- 글과 댓글은 별명으로 작성, 실제 계정은 관리자만 확인
- 사진 첨부(위치정보 제거), 검색, 머리글, 임시저장, 상단 고정
- 댓글 작성·수정·삭제, 답글 알림

**문의·건의와 학과 뉴스**
- 학사문의(학사 담당)와 학생회 건의(학생회 담당): 작성자와 담당자만 열람, 답변 대기·완료 표시, 자주 쓰는 답변
- 학과 뉴스 기사 제출과 관리자 검토(형광펜·굵게·메모 피드백, 승인·반려, Word 파일 내려받기)

**시사 모음집**
- 관리자가 카드뉴스 HTML 파일을 올리면 회원이 사이트 안에서 그대로 열람
- 파일은 사이트와 분리된 샌드박스(CSP `sandbox`)에서 열려서, 파일 속 스크립트가 회원 정보에 접근하지 못함

**운영**
- 관리자 오늘 할 일 요약, 가입 승인(일괄), 회원 검색·정지·복구, 직책 지정(학사·학생회·관리자), 변경 기록
- 학과 뉴스레터 작성·HTML 불러오기·테스트 발송·예약 발송(받는 대상 선택), 수신을 고른 회원에게만 발송
- 다크 모드, 도움말 페이지, [개인정보 처리방침](https://micom.loungee.workers.dev/privacy)

## 구조

- **프레임워크**: vinext(Next.js App Router를 Vite로 구현), React 19
- **실행**: Cloudflare Workers. 10분마다 크론이 예약 뉴스레터 발송과 보관기간 지난 기록 삭제를 처리
- **데이터**: D1(SQLite, 마이그레이션은 `drizzle/`), 사진과 카드뉴스 파일은 R2
- **인증**: Firebase Auth가 비밀번호와 이메일 인증을 담당하고, 서버는 ID 토큰을 검증한 뒤 해시된 14일 세션을 발급합니다. D1에는 비밀번호와 세션 원문을 저장하지 않습니다.
- **뉴스레터 발송**: Google Apps Script(`docs/newsletter/`)

코드 구조와 운영 규칙은 `docs/handoff.md`에 정리돼 있습니다.

## 로컬 실행

Node.js 22.13 이상이 필요합니다.

```sh
npm ci
npm run db:migrate:local
npm run dev
```

- `.dev.vars.example`을 복사해 `.dev.vars`를 만들고 Firebase 공개 설정 네 값을 넣습니다. 뉴스레터를 로컬에서 보내 보려면 `NEWSLETTER_SCRIPT_URL`·`NEWSLETTER_SCRIPT_SECRET`도 채우고, 메일 속 링크가 로컬을 가리키게 `SITE_URL=http://localhost:5173`을 추가합니다.
- `npm run db:migrate:local`은 로컬 데이터베이스에 `drizzle/`의 마이그레이션을 순서대로 적용합니다.
- 로컬에서 관리자가 필요하면 다음 명령으로 직책을 줍니다.

```sh
npx wrangler d1 execute DB --local --command "UPDATE users SET role='admin' WHERE email='<내 이메일>'"
```

## Firebase 웹 앱 설정

1. Firebase Console의 프로젝트 개요에서 **앱 추가 → 웹(`</>`)**을 선택합니다.
2. 앱 이름을 입력하고 Firebase Hosting은 선택하지 않은 채 등록합니다.
3. 표시되는 `firebaseConfig`에서 `apiKey`, `authDomain`, `projectId`, `appId`를 복사합니다.
4. **Authentication → Sign-in method**에서 이메일/비밀번호를 켭니다.
5. **Authentication → Settings → Authorized domains**에 운영 도메인을 추가합니다.
6. **Authentication → Templates**의 이메일 인증·비밀번호 재설정·이메일 변경 템플릿에서 작업 URL을 운영 사이트의 `/auth/action`으로 바꾸고 한국어 문구를 씁니다.

이 네 값은 공개 웹 앱 식별자이고 서비스 계정 비밀 키가 아닙니다. 그래도 소스에 넣지 않고 환경 변수로 관리합니다.

```text
FIREBASE_API_KEY=
FIREBASE_AUTH_DOMAIN=
FIREBASE_PROJECT_ID=
FIREBASE_APP_ID=
```

## 배포

`main`에 병합하면 GitHub Actions(`.github/workflows/ci.yml`)가 검사 → D1 마이그레이션 → Worker 배포를 진행합니다. 운영 배포 순서와 검증 항목은 `docs/implementation.md`, `docs/verification.md`, DB 백업·복구는 `docs/backup.md`, 뉴스레터 발송 설정은 `docs/newsletter/README.md`에 있습니다. 개인정보 관련 법규 점검은 `docs/privacy-legal-check.md`에 있습니다.

## 검사

```sh
npm run lint
npx tsc --noEmit
npm test
npm run build
```

통합 테스트는 개발 서버(`http://localhost:5173`)를 켠 상태에서 **하나씩 차례로** 실행합니다(같은 테스트 데이터를 써서 동시에 돌리면 서로 방해합니다). 픽스처가 `dist/server/wrangler.json`을 쓰므로, 처음 받은 저장소에서는 `npm run build`를 먼저 한 번 실행합니다.

```sh
node scripts/test-member-access.mjs
node scripts/test-account-admin.mjs
node scripts/test-admin-membership.mjs
node scripts/test-api.mjs
node scripts/test-detail.mjs
node scripts/test-pages.mjs
node scripts/test-comments.mjs
node scripts/test-desk-rules.mjs
node scripts/test-clubs.mjs
node scripts/test-newsletter.mjs
node scripts/test-email-verified.mjs
node scripts/test-card-news.mjs
```
