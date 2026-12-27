# 교무.zip Google 캘린더 연결

## 배포 담당자가 준비할 항목

1. [Google Cloud Console](https://console.cloud.google.com/)에서 프로젝트를 만들거나 선택합니다. 예시 이름은 Gyomu Calendar입니다.
2. 같은 프로젝트에서 [Google Calendar API](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com)를 사용 설정합니다.
3. [Google Auth Platform → 브랜딩](https://console.cloud.google.com/auth/branding)에서 시작하기를 눌러 앱 이름 교무.zip, 지원 이메일, 연락처를 입력합니다. 여러 학교와 개인 Gmail을 지원하려면 대상을 외부(External)로 선택합니다. 한 Google Workspace 조직에만 제공하면 내부(Internal)를 검토합니다.
4. [데이터 액세스](https://console.cloud.google.com/auth/scopes) → 범위 추가 또는 삭제에서 아래 세 권한을 선택하고 저장합니다.
   - `openid`
   - `https://www.googleapis.com/auth/userinfo.email`
   - `https://www.googleapis.com/auth/calendar.events`
5. 외부 테스트 중에는 [대상](https://console.cloud.google.com/auth/audience) → 테스트 사용자에 본인과 시범 사용자의 Google 이메일을 추가합니다.
6. [클라이언트](https://console.cloud.google.com/auth/clients) → 클라이언트 만들기 → **데스크톱 앱**을 선택합니다. 생성 시 JSON을 내려받아 이 문서와 같은 폴더에 `google-desktop.json`으로 저장합니다. 파일의 최상위 키가 `installed`인지 확인합니다. 웹 클라이언트나 서비스 계정 키를 사용하지 않습니다.
7. Electron dev 프로세스를 완전히 종료하고 프로젝트 루트의 `run_desktop_dev.bat`로 다시 실행합니다. 캘린더 상단의 **Google 계정으로 연결**에서 로그인합니다. 처음에는 복사 옵션을 끄고 테스트 일정으로 양쪽에서 생성, 수정, 삭제를 확인합니다.
8. 외부 공개 전에는 [Google 검증 안내](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification)에 따라 홈페이지, 개인정보처리방침, 도메인 확인, 권한 사용 사유와 시연 영상을 준비합니다. 대상에서 프로덕션 게시를 설정하고 검증 센터에서 필요한 검증을 진행합니다. [외부 테스트](https://support.google.com/cloud/answer/15549945)는 최대 100명이며 캘린더 권한은 7일 후 다시 동의해야 합니다.

설정 파일은 Git에서 제외하며 채팅에 올리지 않습니다. 빌드할 때 데스크톱 클라이언트 값이 Electron 메인 코드에 포함됩니다. 데스크톱 앱의 값은 추출 가능하므로 서버 전용 비밀값을 넣지 마세요. 기존에 개별 설정한 OAuth 값이나 인증 파일이 있으면 호환을 위해 우선 사용합니다. 설정 파일 추가 전에 빌드한 앱에는 자동으로 적용되지 않습니다.

## 선생님이 사용할 때

- 캘린더 → Google 계정으로 연결 → 계정 선택 → 일정 접근 허용 순으로 진행합니다. 기본 캘린더에 연결합니다. Google이 제공하는 일정 권한은 접근 가능한 다른 캘린더도 포함합니다.
- 새 연결은 계정마다 별도 폴더를 사용합니다. 기존 로컬 일정은 해당 계정의 폴더를 처음 만들 때 복사를 선택한 경우에만 Google로 전송됩니다. 같은 일정이 양쪽에 이미 있으면 중복될 수 있습니다.
- 앱 실행 중 5분마다, 로컬 일정 변경 시 자동 동기화합니다. Google 일정 조회 범위는 오늘 기준 과거 90일부터 미래 550일 전까지입니다. 이 기간은 로컬 일정 업로드 제한이 아닙니다. 특수 일정은 읽기 전용일 수 있습니다.
- 캘린더 → Google 캘린더에서 자동 동기화, 지금 동기화, 계정 변경, 연결 해제를 관리합니다. 연결 해제는 이 PC의 인증 정보를 비우고 원래 일정 폴더로 돌아갑니다. 계정별 로컬 일정 파일과 Google 일정은 남습니다. Google 측 접근 권한까지 없애려면 [Google 계정 연결 관리](https://myaccount.google.com/connections)에서 삭제합니다.
- 로그인 상태는 이 PC의 앱 프로필에 유지됩니다. 학교 계정 로그아웃과 별개입니다. 여러 사람이 같은 PC를 쓴다면 Windows 사용자 계정을 분리하세요.

[Google 데스크톱 인증](https://developers.google.com/identity/protocols/oauth2/native-app) · [Calendar API 권한](https://developers.google.com/workspace/calendar/api/auth)
