# AgentBoard Desktop

기존 AgentBoard 서버에 연결해 같은 화면을 창 하나로 띄우는 데스크톱 클라이언트다. 웹으로 접속하는 기존 앱은 그대로 이용할 수 있다.

## 실행

Node.js 22 이상을 설치한 **사용자 데스크톱 PC**에서 저장소를 받고 실행한다.

```sh
npm --prefix desktop ci
npm --prefix desktop start
```

처음 뜨는 연결 화면에 현재 사용하는 AgentBoard 서버 주소를 입력하고 기존 비밀번호로 로그인한다. 서버 주소는 다음 실행에도 기억한다. 메뉴의 `AgentBoard → 서버 연결 변경`으로 바꿀 수 있다. 접속 실패 시 연결 화면으로 돌아온다.

```sh
npm --prefix desktop start -- --server=http://192.168.0.10:3002
```

서버에는 이 버전의 백엔드와 프런트엔드를 배포해야 한다. 데스크톱 앱은 서버나 에이전트 프로세스를 새로 띄우지 않는다.

## 링크와 마이크

- 앱 안의 웹 링크(터미널, 문서, 대화)는 이 PC의 기본 브라우저에서 열린다. 앱 창은 연결한 서버 밖으로 이동하지 않는다.
- 마이크는 앱 화면의 음성 입력에만 허용한다. 다른 권한은 허용하지 않는다.

인앱 웹 탭(Electron `WebContentsView`)과 에이전트가 그 탭을 조작하던 연결(`/api/desktop`, `backend.desktop_cli`)은 쓰지 않는 기능이라 2026-12-12에 없앴다.

## 패키지 만들기

대상 운영체제에서 실행한다. 패키지는 `desktop/release`에 생성된다.

```sh
npm --prefix desktop run dist -- --publish never
```

Windows: NSIS 설치 프로그램·portable exe, macOS: dmg·zip, Linux: AppImage·tar.gz 설정을 제공한다. 이번 환경에서는 Linux 실행·패키징을 검증했다. Windows/macOS 설치·코드 서명·공증은 해당 OS에서 별도 확인이 필요하다. 패키지를 배포하는 GitHub Release나 자동 업데이트는 설정하지 않았다.

## 검증

```sh
npm --prefix desktop test
```

주소 검사(파일·스크립트·인증 정보가 든 주소 거부)와, root 계정이나 샌드박스 해제 옵션으로는 앱이 뜨지 않는지를 검사한다. 앱은 일반 사용자 계정에서 Chromium 샌드박스를 켜고 실행한다.

구현 근거: [Electron 보안 지침](https://www.electronjs.org/docs/latest/tutorial/security).
