# OpenWorker OS 개발·검증 기록

기준은 2026-12-09 개발팀 개선 요청서와 `openworker-os`의 `7c68746ad14a148e5d35d493f2b6a031ec81cc5a`다. 이 커밋에는 이벤트 파일의 형식과 저장 함수가 있었다. 이번 변경은 생산자, 구독자, 승인 경계와 복구 경로를 연결한다.

## 구현 범위와 인수 증거

| 항목 | 구현 및 진입점 | 관찰한 동작과 완료 기준 |
|---|---|---|
| 기존 OpenWorker | 저장소 루트의 `coworker/`, `harness/`, `tests/` | Python Reviewer, MCP hard floor, 샌드박스 선택 코드와 기존 테스트는 수정하지 않았다. 기존 테스트 112건을 별도로 실행했다. |
| P0 중앙 통제 | `events.mjs`, `worker.mjs`, `scheduler.mjs`, `computer.mjs`, `approval-broker.mjs` | 동일한 작업 UUID로 큐, 역할 전환, 체크포인트, 승인 판단, 실제 프로세스 실행·종료가 연결된다. 공통 이벤트에는 목표, 명령, 경로, 모델 출력이나 도구 인수를 넣지 않는다. 실행 결과는 소유자 전용 레코드에서 조회한다. |
| P0 승인과 CI | `permissions.mjs`, `runtime.test.mjs`, `approval.test.mjs`, `.github/workflows/openworker-os.yml` | 정확한 제안, 인수, 작업, 지문, 유효기간과 취소를 검사한다. 같은 제안에 동시 승인 2건을 보내 한 프로세스만 실행됨을 확인했다. SDK 중단 배치를 먼저 검사하고, 다른 작업의 승인과 이미 소비한 중단 ID를 거부한다. 이전 종류·폴더 단위 컴퓨터 권한은 재승인이 필요하다. |
| P1 다운로드 | `downloads.mjs`, `office.test.mjs`, `workspace.test.mjs` | 브라우저가 다운로드를 끝낸 실제 PDF를 Documents로 옮긴 뒤 원래 바이트를 복구했다. PDF/PNG 시그니처와 확장자를 함께 확인하고 기타 파일은 Review로 분류한다. 해시 중복, 충돌, 미완료, 프로젝트 참조, 검사 한도 초과는 보류한다. 저널의 해시·파일 식별자와 배타적 하드링크로 덮어쓰기를 방지한다. |
| P1 세션·Wiki | `knowledge.mjs`, `workspace.test.mjs` | 명시적으로 선택한 Codex·Claude JSONL에서 지시 유형, 명령 계열, 변경 요청 파일, 검증된 커밋, 오류와 테스트 수치를 추출한다. 두 세션이 같은 파일을 편집 요청한 사실을 탐지했고 완료 세션을 제외했다. 각 사실은 세션 ID, 줄 번호, SHA-256을 보유한다. 파일과 문서는 Git 커밋에 고정한다. |
| P1 Pixel Office | `office.mjs`, `office.html`, `office.js`, `office.css`, `office.test.mjs` | SSE로 에이전트·작업 상태를 갱신한다. 실제 Edge에서 캐릭터를 클릭해 원본 제안을 검토하고 노드 버전 조회를 승인했다. 탭을 닫은 동안의 변경이 다시 열었을 때 표시됐다. Wiki 사실·추론, 실행 영수증, 해시 검증된 산출물을 연결한다. 캐릭터는 이 저장소에서 작성한 Canvas 픽셀 도형이다. 제3자 Pixel Office 코드·폰트·에셋을 배포하지 않는다. |
| P1 복구·어댑터 | `kernel.mjs`, `records.mjs`, `computer-adapters.mjs`, `mcp_inspect.py`, `runtime.test.mjs`, `test_mcp_adapter.py` | 실제 Rust Harness와 로컬 응답 시험 서버에서 검증기를 실패시킨 뒤, 통과한 텍스트 단계를 재호출하지 않고 최종 합성과 검증만 재개했다. 별도 프로세스의 생존·종료를 판별한다. 도구 실행·결제·외부 전송에는 자동 재시도를 적용하지 않는다. |
| P2 분산 실행 | `nodes.mjs`, `scheduler.mjs distribute`, `nodes.test.mjs` | 별도 Node 프로세스에 TLS 1.3 상호 인증으로 텍스트를 전송했다. 노드 종료·재시작 후 동일 영수증을 회수했다. 고정 모델 생성 요청도 영속적으로 선점한다. 성공과 결과 불명 각각에 재요청을 보내 모델 호출 수가 1회인 것을 확인했다. 다른 인증서, 콘텐츠 변경, 클라우드 동의 누락은 거부했다. |

## 재현

Windows의 고정 의존성 설치에서 Node 통합·회귀 **23건 통과**, 실패·건너뜀 **0건**이었다. GitHub Actions 정의는 actionlint 1.7.7로 검사했다.

첫 GitHub 실행에서 기존 정책 작업은 통과했다. `ubuntu-latest`의 26.04 이미지에서 고정 Playwright가 브라우저 설치를 거부해, OS 브라우저 작업의 러너를 Ubuntu 24.04로 고정했다.

수정 후 [GitHub Actions 실행 48195735126](https://github.com/y2k7380/openworker/actions/runs/48195735126)에서 Ubuntu·Windows OS 테스트와 정책 작업이 모두 통과했다. 로컬에서는 Blender 4.5.16 LTS로 별도의 씬을 생성해 64×48 PNG 프레임을 렌더했다. 4,035바이트와 SHA-256을 독립 확인했고, 제안 후 변경한 씬은 실행을 거부했다. 재현은 `OWOS_BLENDER`를 지정한 뒤 `node --test os/qualification/blender.mjs`로 수행한다.

저장소 루트에서 실행한다. Node 22.13 이상, npm, Git, OpenSSL, Python 3.10 이상이 필요하다. 작업 상태를 격리하려면 `OPENWORKER_OS_HOME`을 소유자 전용 폴더로 지정한다.

```sh
npm ci --prefix os
cd os
npx playwright-core install chromium
npm test
node scheduler.mjs selftest
cd ..
python -m pip install -e ".[dev]"
python -m pytest -q tests/test_auto_approve.py tests/test_mcp_floor.py tests/test_sandbox_selection.py os/test_mcp_adapter.py
```

Windows 검증에는 Node 22.16.0, Harness SDK/네이티브 런타임 0.1.0-beta.6, Python 3.12, 설치된 Edge를 사용했다. `OWOS_CHROMIUM`으로 기존 브라우저의 실행 경로를 지정할 수 있다. Python 결과는 **113건 통과**(기존 112건과 실제 FastMCP 서버 검사 1건)였다. 스케줄러 자체 검사는 **7건 통과**였다. CI는 Linux·Windows에서 Node 검사를, Linux에서 기존 정책과 MCP 통합 검사를 실행한다.

### 승인·관제

```sh
node os/worker.mjs submit "Inspect the local runtime"
node os/computer.mjs propose <task-id> <workspace> <action.json>
node os/office.mjs
```

`action.json` 예시는 `{"kind":"terminal.probe","program":"node"}`다. 출력된 개인 접속 링크를 열고 computer 캐릭터에서 작업, 디렉터리, 인수를 검토한 후 승인한다. CLI에서는 `computer.mjs run <proposal-id> <digest>`로 같은 판단·실행 경로를 사용한다. 생존 중인 프로세스의 잠금은 회수할 수 없다. 종료된 로컬 스케줄러는 `scheduler.mjs recover-scheduler`, 통과한 계획이 있는 로컬 텍스트 작업은 `worker.mjs resume <task-id>`로 복구한다. 원래 모델과 루프백 엔드포인트가 일치해야 한다.

도구 어댑터의 수동 검증에서 실제 Codex CLI **0.174.0**, Claude Code **2.1.241** 버전을 얻었다. MCP는 실제 서버에서 `lookup`을 발견했고 호출 횟수는 0이었다. Codex·Claude 버전 조회 및 세션 수집까지 검증했다. 일반 셸 명령 실행이나 두 제품의 네이티브 승인 대화상자 제어는 제공하지 않는다.

### 다운로드

`node os/downloads.mjs browser <downloads> <project> <url>`로 연 브라우저는 다운로드 완료 신호를 직접 수신한다. 기존 다운로더와 연결할 때는 닫힌 파일에 대한 영수증을 별도 받은편지함에 임시 파일에서 `*.ready.json`으로 원자적으로 발행한다. `scan`은 한 번, `watch`는 지속해서 읽는다.

```json
{"id":"dd133fa9-922b-4740-b00e-9c38a88669b9","name":"report.pdf","complete":true,"sha256":"<closed-file-sha256>","references":[]}
```

`references`는 신뢰하는 생산자가 확인한 참조 목록이다. 누락되거나 비어 있지 않으면 이동을 보류한다. 지정한 프로젝트 폴더는 추가로 파일명 참조를 검사한다. `undo <receipt-id>`로 복원하고, 장애가 발생하면 `reconcile <receipt-id>`로 두 경로와 저널을 대조한다. 파일 본문을 자동 삭제하지 않는다. 이동 완료 시 원래 디렉터리 항목만 해제한다.

### 세션과 Wiki

```sh
node os/knowledge.mjs ingest <task-id> <repo> codex <session-uuid> <export.jsonl>
node os/knowledge.mjs watch <task-id> <repo> claude <session-uuid> <export.jsonl>
node os/knowledge.mjs conflicts
node os/knowledge.mjs context <task-id>
node os/knowledge.mjs search <term>
node os/knowledge.mjs history <session-uuid>
node os/knowledge.mjs project <project-id>
node os/knowledge.mjs verify <export.jsonl> <line> <sha256>
node os/knowledge.mjs infer <version> <installed-local-model> <loopback-ollama-url>
```

같은 로그를 다시 수집하면 같은 버전을 사용한다. `OPENWORKER_WIKI_MODEL`과 선택적인 `OPENWORKER_WIKI_URL`을 설정하면 수집 후 모델이 근거가 있는 항목을 문장으로 작성한다. `project`는 여러 세션의 사실, Git 문서와 주제별 모델 추론을 출처가 표시된 Markdown으로 출력한다. 실제 로컬 Ollama 0.35.1과 `qwen2.5-coder:7b`가 합성 세션에 대해 세 문장을 작성했다. 테스트 실패는 2행, 중단 상태는 3행과 연결되었고 각 원본 해시를 다시 검증했다. 잘못된 출처 번호와 민감정보 패턴을 포함하는 모델 출력은 저장하기 전에 거부한다. 원시 지시·명령 인수·표준 출력은 저장하지 않는다. 테스트에서는 합성 이메일·비밀 표식이 이벤트와 SQLite 파일에 남지 않았음을 검사했다. 변경 요청과 실제 커밋 증거를 구분한다.

### 노드 배포와 운영

노드 가용성의 관측 시간은 인증된 응답을 받은 컨트롤러의 시계로 기록한다. 노드와 컨트롤러의 시스템 시계 차이 때문에 가용 노드를 제외하지 않도록 했다.

노드는 소유자가 발급한 키·인증서·전용 CA와 허용할 컨트롤러 인증서의 SHA-256 지문을 요구한다. 노드 설정의 필수 필드는 `id`(UUID), `cert`, `key`, `ca`, `controllerFingerprint`다. `host`와 `port`로 수신 위치를 지정한다. 기본값은 루프백과 임시 포트다. 컨트롤러의 인벤토리는 아래 형식을 사용한다. 지문은 OpenSSL의 콜론 구분 대문자 SHA-256 값이다. 키는 Git 밖에서 관리한다.

```json
{
  "cert":"<controller-cert>", "key":"<private-key>", "ca":"<ca-cert>",
  "capability":"text.stats", "minFreeGpuMiB":0,
  "nodes":[{"id":"<node-uuid>","url":"https://<certified-host>:8443","fingerprint":"<node-fingerprint>","zone":"local","enabled":true}]
}
```

```sh
node os/nodes.mjs serve <node-config.json>
node os/scheduler.mjs distribute <inventory.json> <task-id> <text-file> --approve-transfer <sha256>
```

`text.generate`에는 노드 설정의 `model` 객체에 `name`과 루프백 Ollama `url`이 필요하다. 모델 서버에서 클라우드 라우팅을 끄고 설치된 모델을 지정한다. 노드가 모델 호출 전 중단되어도 결과가 불명이면 같은 요청을 다시 실행하지 않는다. 컨트롤러의 바인딩은 작업, 노드 인증서, 기능, 입력 해시가 달라지면 전송을 차단한다. 클라우드 노드는 작업의 `--cloud-ok`와 이번 실행의 `--allow-cloud`가 모두 필요하다.

`nvidiaSmi`에 신뢰한 NVIDIA 유틸리티 절대 경로를 설정하면 GPU 메모리 조건으로 노드를 선택한다. 실제 로컬 조회 결과는 논리 CPU 16개, RTX 4060 Laptop GPU 8,188 MiB였다. `nodes.mjs resources <node-config.json>`로 확인한다. Pixel Office의 토큰 수는 공급자 보고값이다. 로컬 worker에 입력·출력 백만 토큰당 가격을 `OPENWORKER_INPUT_USD_PER_MTOK`, `OPENWORKER_OUTPUT_USD_PER_MTOK`로 함께 지정하면 추정 모델 비용을 계산한다. SDK 시험에서 70 입력·28 출력 토큰과 시험 가격에 따른 $0.000126을 확인했다.

## 미완료 항목과 다음 인수 조건

### 작업 제어와 원격 기기

사용자가 지휘 PC 한 대를 지정한다. 지휘 PC가 작업·승인을 보관하고 등록된 주소의 노드에 상호 인증 HTTPS로 직접 요청한다. 별도 중앙 중계 서버, 자동 피어 탐색, NAT 통과, 지휘 노드 자동 선출은 사용하지 않는다. 네트워크 설정은 서로 통신할 수 있는 LAN 또는 VPN을 전제로 한다.

Pixel Office의 기본 접속은 루프백이다. 원격 기기를 허용하려면 지휘 PC에서 전용 CA·서버 키·인증서를 준비하고 `node os/office.mjs serve-tls <config.json>`으로 별도 HTTPS 리스너를 시작한다. 구성에는 `cert`, `key`, `ca`, `host`, `port`, `origin`이 필요하다. `origin`은 기기의 브라우저가 사용할 인증서 이름과 포트를 포함한 HTTPS 주소다. 모바일 기기에는 전용 클라이언트 인증서와 키가 필요하다.

```sh
node os/office.mjs grant-device <client-cert-sha256-fingerprint> <task-id> view
node os/office.mjs grant-device <client-cert-sha256-fingerprint> <task-id> approve
node os/office.mjs revoke-device <client-cert-sha256-fingerprint>
```

각 기기는 한 작업에만 접근할 수 있다. 소유자가 권한을 바꾸면 기존 이벤트 스트림이 닫힌다. 이후 승인도 기기 인증서, 현재 권한, 작업 ID, 요청 출처, 제안 해시와 일회성 실행 선점을 거친다. 모바일 화면 크기의 실제 브라우저에서 조회 전용 기기의 승인 버튼이 숨겨지고, 승인 권한을 받은 기기가 허용된 작업을 1회 실행하는 것을 확인했다.

### 추가 구현과 재현 결과

| 기능 | 구현·시험 | 확인한 결과 |
|---|---|---|
| 분산 작업과 인증서 교체 | `nodes.mjs`, `nodes.test.mjs`, `qualification/network.mjs` | Windows 컨트롤러와 Linux 컨테이너 두 대에서 로컬 배정, 클라우드 동의 거부·허용, 중지·재시작을 재현했다. 기존 바인딩이 있는 작업은 영수증만 조회한다. 노드의 기록이 소실돼도 모델을 다시 호출하지 않는다. 인벤토리의 새 `fingerprint`와 명시적 `previousFingerprint`가 일치하고 완료 영수증이 검증되어야 기존 바인딩이 갱신된다. |
| 자원·비용 | `nodes.mjs`, `office.js` | NVIDIA에 더해 `amdDrmRoot`로 Linux amdgpu의 실제 sysfs 형식을 읽는다. 총량·사용량 변환 및 모순된 카운터 거부를 픽스처로 검사했다. 노드 모델의 선택적 `usdPerMillion: [input, output]` 가격과 보고된 토큰으로 추산한 비용을 Office에 합산한다. [Linux 커널 VRAM 카운터](https://docs.kernel.org/gpu/amdgpu/driver-misc.html) |
| 개인 저장소 | `storage.mjs`, `windows/initialize-storage.ps1`, `storage.test.mjs` | `storage.mjs init <new-directory>`는 Windows에서 상속을 끊은 소유자 전용 ACL을 확인하고 POSIX에서는 0700을 확인한다. 기존 경로에는 적용하지 않는다. 새 경로를 `OPENWORKER_OS_HOME`으로 선택한다. Windows의 선택적 `--efs`는 암호화 속성을 확인한다. 공통 JSON 저장은 파일 내용을 flush하고 POSIX에서 부모 디렉터리도 동기화한다. |
| 수집 범위 가시화 | `knowledge.mjs`, `workspace.test.mjs` | 인식·제외한 입력 행 수를 반환한다. 인식 가능한 이벤트가 하나도 없는 입력은 새 Wiki 버전에 반영하지 않는다. |
| Resolve 렌더 증거 | `test_resolve_adapter.py`, `qualification/resolve.mjs`, `qualification/resolve.test.mjs` | 프로젝트 조건, 프리셋 거부, 단일 큐 삽입과 시작 실패를 API 대역으로 확인했다. FFmpeg가 만든 실제 시험 영상의 크기·SHA-256·스트림을 확인하고 변경된 파일은 거부했다. 실제 완료된 Resolve 제안은 `OWOS_FFPROBE`를 지정하고 `node os/qualification/resolve.mjs <proposal-id>`로 재실행 없이 검사한다. |

### 남은 현장 검증

1. 독립된 물리 장비 간 LAN/WAN, 실클라우드 공급자의 청구·장애, AMD 실물 GPU에서의 배치, 실제 모바일 기기 등록은 해당 환경에서 확인해야 한다. 컨테이너와 브라우저 에뮬레이션의 시험 범위를 구분한다.
2. 설치된 Resolve를 `-nogui`로 시작하고 스크립팅 API에 연결을 시도했으나 활성 세션을 얻지 못했다. 신뢰 프로젝트·타임라인·프리셋을 사용한 Resolve Studio 자체의 출력은 미검증이다.
3. Windows EFS 실매체, 전원 차단 및 네트워크 파일시스템의 내구성은 미검증이다. 상태 저장소의 부모 디렉터리는 소유자가 관리해야 한다. 열린 외부 앱 핸들, 범위 밖 프로젝트 참조, 임의 로그 버전의 모든 의미, 모델 문장의 사실성은 자동 검사의 범위를 넘는다.
