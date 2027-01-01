# Phase 0–1: Nền móng và catalog (ghi chú học tập)

Đường dẫn `file:line` trỏ vào code tại commit `3a02611`. Code có thể đã đổi từ đó. Nếu lệch, tin code.

## 1. Bức tranh tổng thể

```
Browser (Next.js :3001)
   │  REST + cookie httpOnly
   ▼
api-gateway (:4000)   ← chỉ gateway nói REST với bên ngoài
   │  gRPC (proto ticketing.*.v1)
   ├──► identity (:50051) ──► DB identity
   └──► catalog  (:50052) ──► DB catalog
        (một Postgres instance, mỗi service một database riêng)
```

**Vì sao chia như vậy (nghiệp vụ):**

- *Identity* (ai là ai) và *catalog* (bán cái gì) thay đổi vì những lý do khác nhau.
- Catalog được đọc rất nhiều, ví dụ hàng nghìn người cùng xem sơ đồ ghế. Identity thì nhạy cảm về bảo mật.
- Tách database giúp một service không thể "lén" đọc bảng của service khác. Thiếu kỷ luật này, hệ thống thành một *distributed monolith*: nhiều process nhưng dính chặt vào nhau.
- Kỷ luật này được cưỡng chế ở tầng quyền DB: `REVOKE CONNECT … FROM PUBLIC` tại `infra/postgres/init.sql`.

## 2. Kiến trúc trong một service: DDD + Hexagonal

- **Các lớp:** `domain → application → infrastructure / interface`.
  - `domain`: quy tắc nghiệp vụ thuần. Không import NestJS, drizzle hay pg.
  - `application`: use case. Chỉ gọi *port* (interface), ví dụ `RefreshTokenRepository` tại `services/identity/src/application/ports.ts:16`.
  - `infrastructure`: *adapter* hiện thực port, ví dụ Drizzle hay argon2.
  - `interface`: cửa vào (gRPC controller, HTTP).
- **Cưỡng chế bằng công cụ:** dependency-cruiser (`.dependency-cruiser.cjs:5`, rule `domain-is-pure`, rule `no-cross-service-import`). Kiến trúc không chỉ nằm trên giấy; CI sẽ fail nếu có ai vi phạm.
- **Lợi ích thực tế:**
  - Test domain không cần DB.
  - Đổi hạ tầng chỉ động vào adapter. Phase 8 sẽ đổi trọng tài giữ ghế từ Postgres sang Redis đúng theo cách này.
- **Aggregate:** `Event` (`services/catalog/src/domain/event.ts:15`) giữ bất biến "chỉ publish khi mọi section đã có giá".
  - `publish()` ném lỗi validation, trong đó `details.missingSections` liệt kê section thiếu giá (`event.ts:74-79`).
  - Khi publish, aggregate ghi lại domain event `EventPublished` (`event.ts:80`). Phase 3 sẽ đưa event này ra Kafka qua *outbox*.
  - Getter trả bản sao của `Date` (`event.ts:35-36`), để code bên ngoài không sửa được trạng thái bên trong.

## 3. Hợp đồng (contracts): protobuf + Buf

- Proto package có dạng `ticketing.<context>.v1`. `buf lint` kiểm tra style, còn `buf breaking` chặn thay đổi làm hỏng client cũ, ví dụ đổi số thứ tự field hay xoá field.
- Code TypeScript được sinh bằng ts-proto và đóng gói thành `@ticketing/contracts`. Các service dùng contracts như một thư viện có version, không copy file proto.
- **Tiền:**
  - Kiểu `int64` VND, truyền qua gRPC dưới dạng *string* (`forceLong=string`), dùng `bigint` trong domain. **Không bao giờ dùng float**, vì float cộng tiền bị sai số.
  - Section chưa có giá dùng `optional int64`, nên khi chưa đặt giá thì field vắng hẳn chứ không phải 0. Giá 0 trông như "vé miễn phí", một lỗi nghiệp vụ mà người dùng nhìn thấy được.
- **Bài học từ review cuối:** thư viện `Long.fromString` không báo lỗi khi số vượt int64 mà âm thầm *quấn vòng* (modulo 2^64). Ví dụ `18446744073709551617` trở thành `1`.
  - Vì vậy phải validate ở biên: `services/api-gateway/src/catalog/dto.ts:5-10` giới hạn tối đa 19 chữ số, không có số 0 ở đầu, và phải `≤ INT64_MAX`.
  - Bài học chung: validate dữ liệu *trước khi* nó đi qua một phép chuyển đổi có thể làm mất thông tin.

## 4. Xác thực: JWT + refresh token xoay vòng

### 4.1 Hai loại token

| | Access token | Refresh token |
|---|---|---|
| Dạng | JWT RS256, ký bằng private key của identity | Chuỗi ngẫu nhiên (opaque) |
| Sống | 15 phút | 7 ngày |
| Lưu ở server | Không lưu (stateless) | Chỉ lưu SHA-256 hash (`crypto-opaque-tokens.ts:11`) |
| Cookie | `access_token`, httpOnly, SameSite=Lax, path `/` | `refresh_token`, httpOnly, SameSite=Strict, **path `/auth`** (`auth-cookies.ts:15-17`) |

- **Vì sao RS256 (bất đối xứng):** chỉ identity giữ private key. Gateway xác minh bằng public key lấy từ `/.well-known/jwks.json` (`services/identity/src/interface/http/jwks.controller.ts:8`). Gateway có bị lộ thì kẻ tấn công cũng không ký được token giả.
- **Kiểm tra chặt khi verify** (`jwt-auth.guard.ts:68-69`):
  - chỉ chấp nhận `algorithms: ['RS256']`, để chặn tấn công đổi thuật toán sang HS256 hay `none`;
  - kiểm tra `iss` và `aud`;
  - bắt buộc có `exp`.
- **Vì sao chỉ lưu hash của refresh token:** nếu DB bị lộ, kẻ tấn công cũng không có token thật để dùng.
- **Vì sao cookie refresh có path `/auth`:** trình duyệt chỉ gửi refresh token cho các route `/auth/*`, nên token lộ ra ít chỗ hơn.

### 4.2 Xoay vòng và phát hiện dùng lại (reuse detection)

Mỗi lần refresh, token cũ bị thu hồi và một token mới được cấp (`services/identity/src/application/auth.service.ts:70-87`):

```
refresh(token T1):
  T1 không tồn tại          → 401
  T1 đã bị thu hồi trước đó → có người đang dùng lại token cũ = token bị lộ
                              → thu hồi TẤT CẢ token của user ("giết cả họ") → 401
  T1 hết hạn                → 401
  revokeIfActive(T1) == false → có request khác vừa dùng T1 đồng thời → coi như reuse
  OK                        → cấp access mới + refresh T2
```

**Cơ chế cốt lõi, conditional write:** `revokeIfActive` (`drizzle-refresh-token.repository.ts:28-35`):

```sql
UPDATE refresh_tokens SET revoked_at = now
WHERE id = $1 AND revoked_at IS NULL
RETURNING id
```

- Đây là câu trả lời cho **race condition** "hai request cùng refresh bằng một token".
- Nếu đọc rồi mới ghi (SELECT kiểm tra `revoked_at`, sau đó UPDATE), cả hai request có thể cùng đọc thấy "chưa thu hồi" và cùng được cấp token mới. Đó là lỗi *check-then-act*.
- Gộp kiểm tra và ghi vào **một câu UPDATE có điều kiện** thì Postgres khoá dòng đó, và chỉ một request nhận được `rowCount = 1`.
- Test chứng minh: `services/identity/src/infrastructure/infrastructure.int-spec.ts:79` cho hai lời gọi đồng thời, và đúng một lời gọi trả `true`.
- Cùng kỹ thuật này sẽ là trái tim của Phase 2: `UPDATE seats … WHERE status='AVAILABLE'`.

### 4.3 Phía client: single-flight và Web Locks

**Vấn đề:** access token hết hạn, trang bắn 3 request cùng lúc, cả 3 nhận 401. Nếu cả 3 cùng gọi `/auth/refresh`, lần thứ hai và thứ ba dùng token đã bị xoay, nên server coi là reuse và đăng xuất người dùng.

- **Trong một tab:** chỉ refresh một lần (*single-flight*), `apps/web/src/lib/api.ts:43-49`. Các lời gọi dùng chung một Promise (`refreshing ??= …`).
- **Giữa nhiều tab** (lỗi tìm ra ở review cuối): mỗi tab có biến `refreshing` riêng, nên vẫn có thể đua nhau.
  - Cách sửa là `navigator.locks.request('auth-refresh', …)` (`api.ts:37-40`). Các tab xếp hàng lấy khoá.
  - Tab lấy khoá sau sẽ thử `/auth/me` trước (`api.ts:35`). Nếu tab trước đã refresh xong thì cookie mới đã có và không cần refresh nữa.
  - Đã kiểm chứng trên trình duyệt: xoá access token rồi mở 3 tab cùng lúc → đúng 1 lần `/auth/refresh` (200), cả 3 tab vẫn đăng nhập.
- **Bài học:** server giữ nguyên độ nghiêm (reuse detection theo đúng spec), còn client phải cư xử đúng. Đừng nới lỏng bảo mật ở server để vá lỗi UX.

### 4.4 Chống dò tài khoản và brute force

- **Đăng nhập với email không tồn tại vẫn chạy verify argon2** với `DUMMY_HASH` (`auth.service.ts:19,65`). Thời gian phản hồi của "sai email" và "sai mật khẩu" vì thế giống nhau, tránh *timing side-channel*. Thông báo lỗi cũng chung một câu.
- **Email được chuẩn hoá lowercase** trong domain (`services/identity/src/domain/email.ts:9`) và có `UNIQUE` trong DB. Hai request đăng ký `A@x.com` và `a@x.com` cùng lúc thì DB bắt lỗi 23505, rồi lỗi này được map thành 409 (`pg-errors.ts:4`). Đây lại là race condition được giải bằng ràng buộc của DB, không phải bằng `if` trong code.
- **Throttle:** mỗi IP được 10 request/phút cho mỗi endpoint `/auth` (`services/api-gateway/src/app.module.ts:24`). `/auth/me` được `@SkipThrottle`, vì đó là route đã xác thực và được gọi ở mỗi lần tải trang.

### 4.5 Optional auth trên route public

Route `@Public` như xem layout vẫn muốn biết người gọi có phải ADMIN không. Guard xử lý như sau (`jwt-auth.guard.ts:51-53`):

- có token hợp lệ → gắn `req.user`;
- token sai hoặc hết hạn → **coi như khách**, không bao giờ trả 401 ở route public. Nhờ vậy cookie cũ hỏng không chặn được người dùng xem trang.

## 5. Kênh lỗi xuyên service

**Định dạng lỗi thống nhất:** `{ error: { code, message, details? } }`.

```
catalog domain ném DomainError(validation, details={missingSections})
  → DomainToRpcExceptionFilter: map kind → gRPC status (INVALID_ARGUMENT),
    đưa details vào metadata "x-error-details" (JSON)   [packages/platform/src/errors/domain-to-rpc.filter.ts:32]
  → gateway RpcToHttpExceptionFilter: gRPC status → HTTP (400),
    đọc metadata lại vào envelope                       [rpc-to-http.filter.ts:40]
  → web hiển thị "Sections without price: 201, 202, 203"
```

- **Bảng map dùng chung:** `packages/platform/src/errors/grpc-status.ts`, ví dụ CONFLICT → ALREADY_EXISTS → 409.
- **Chỉ DomainError mới được kèm `details`,** và không bao giờ kèm trên lỗi 5xx. Lỗi 5xx chỉ trả message chung chung, chi tiết chỉ ghi vào log, để không lộ IP nội bộ hay stack ra ngoài.
- **Log không được chứa dữ liệu cá nhân (PII).** Lỗi query của Drizzle kèm theo tham số (email, hash mật khẩu). Filter chỉ log tên lỗi, nguyên nhân và câu SQL có placeholder `$n` (`domain-to-rpc.filter.ts:9`).

## 6. Cache sơ đồ ghế: tĩnh và động

Layout (các section, ghế, toạ độ) của sự kiện đã publish **không bao giờ đổi**, nên cache được rất mạnh (`services/api-gateway/src/catalog/catalog.controller.ts:42-49`):

- **Đã publish:**
  - `Cache-Control: public, max-age=300, s-maxage=86400`: browser cache 5 phút, CDN (Cloudflare, Phase 6) cache 1 ngày.
  - `ETag: "layout-<id>-<publishedAt ms>"`. Client gửi `If-None-Match`, nếu khớp thì server trả **304** không có body.
- **Admin xem bản nháp** (`?includeDraft=true`, chỉ ADMIN mới có hiệu lực): `private, no-store`, không có ETag. Bản nháp mà lọt vào cache công khai sẽ rò dữ liệu chưa công bố.
- **ETag tự động của Express đã tắt,** để response `no-store` không vô tình có ETag.

Tình trạng ghế (còn hay đã giữ) là dữ liệu **động**. Phase 2 sẽ phục vụ nó ở một endpoint riêng với `no-store`. Tách phần tĩnh khỏi phần động là điều kiện để chịu được hàng nghìn người xem cùng lúc.

Phía web cũng cache: trang sự kiện dùng `revalidate: 300` (`apps/web/src/app/events/[id]/page.tsx:9`), còn trang chủ dùng `revalidate: 60`. Vì vậy sự kiện vừa publish có thể mất tới 60 giây mới hiện ở trang chủ. Đây là đánh đổi có chủ đích.

## 7. Sơ đồ ghế trên web

- **Dữ liệu:** toạ độ ghế `x/y` trong "không gian venue", còn section có `svgPath`. UI dựng SVG theo hai tầng:
  - tầng overview tô màu các section theo hạng giá (`tierColors`, `apps/web/src/lib/seat-map.ts:52`);
  - bấm vào một section thì zoom tới bounding box của nó (`sectionBounds`, `seat-map.ts:38`) để chọn ghế.
- **Logic thuần tách khỏi component:** `toggleSeat` (`seat-map.ts:67`) áp giới hạn 6 ghế. Nhờ vậy unit test không cần render.
- **Giới hạn 6 ghế hiện mới chỉ ở UI.** Phase 2 đưa nó vào transaction giữ ghế ở server (bất biến I6). UI chỉ là gợi ý; server mới là nơi quyết định.
- **Tiền và giờ:**
  - `formatVnd` dùng `BigInt` cùng `Intl` locale `vi-VN` (`apps/web/src/lib/format.ts:9`);
  - giờ hiển thị theo `Asia/Ho_Chi_Minh` (`format.ts:5`), để server render và browser render ra cùng một kết quả.

## 8. Vận hành: observability, Docker, CI

- **OpenTelemetry:** mỗi service khởi động bằng `node --import @ticketing/platform/instrument dist/main.js` (`docker/node-service.Dockerfile:26`).
  - Dùng `--import` vì trong ESM, lệnh `import` bị *hoist* lên trước. Nếu đặt instrument ở dòng đầu `main.ts` thì vẫn chạy quá muộn để vá được `pg` hay `grpc`.
  - Trace đi gateway → catalog → pg xem được trong Grafana Tempo (image `grafana/otel-lgtm`).
- **Pool pg phải có listener `'error'`** (`packages/platform/src/database.module.ts:16-18`). Không có listener thì khi Postgres restart, một connection đang rảnh bị ngắt sẽ làm *crash* cả process Node. Compose cũng có thêm `restart: unless-stopped`.
- **Docker:** `turbo prune` chỉ lấy đúng package cần cho một service, và container chạy bằng `USER node`, không chạy root.
- **Port dev chỉ bind vào `127.0.0.1`,** để người khác trong mạng LAN không gọi thẳng được gRPC catalog, vốn chưa có phân quyền.
- **CI:**
  - các action được pin theo SHA (chống tấn công chuỗi cung ứng), `persist-credentials: false`, permissions tối thiểu;
  - `buf breaking` so với `origin/main`.
  - CI **chưa chạy lần nào**, vì repo chưa có remote.

## 9. Các cơ chế liên quan nhau như thế nào

| Vấn đề | Cơ chế ở Phase 0–1 | Sẽ gặp lại ở |
|---|---|---|
| Hai request tranh một tài nguyên | UPDATE có điều kiện + `RETURNING` (refresh token) | Phase 2: giữ ghế `WHERE status='AVAILABLE'` |
| Trùng lặp do đua | Ràng buộc UNIQUE của DB (email) | Phase 2: mỗi ghế chỉ một hold; Phase 3: inbox chống xử lý message hai lần |
| Client gửi lặp | Single-flight + Web Locks | Phase 2: idempotency key khi bấm Hold |
| Token hay hold cũ quay lại | Reuse detection | Phase 2: *fencing* theo `hold_id` |
| Dữ liệu tĩnh hay động | ETag/Cache-Control ↔ no-store | Phase 2: API availability; Phase 5: realtime |
| Lỗi mang ngữ cảnh | `details` qua metadata gRPC | Phase 2: 409 kèm `unavailableSeatIds` |
| Sự kiện nghiệp vụ | `EventPublished` ghi trong aggregate | Phase 3: outbox → Kafka |

## 10. Tự kiểm tra

1. Nếu `revokeIfActive` viết thành SELECT rồi UPDATE, kịch bản nào sẽ cấp hai refresh token từ một token?
2. Vì sao gateway không được trả 401 ở route public khi token hỏng?
3. Tại sao bản nháp phải `private, no-store`, còn bản đã publish thì `public`?
4. Vì sao refresh token chỉ lưu hash, còn access token thì không lưu gì?
5. Điều gì xảy ra nếu bỏ Web Locks mà người dùng mở 5 tab sau 15 phút không hoạt động?
