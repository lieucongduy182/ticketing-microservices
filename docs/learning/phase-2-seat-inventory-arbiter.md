# Phase 2: Seat inventory và "trọng tài" giữ ghế (ghi chú học tập)

Các đường dẫn `file:line` trỏ vào code tại commit `b2f8fd6`. Code có thể đã đổi sau commit đó. Nếu lệch, tin code.

## 1. Bức tranh tổng thể

```
Browser (Next.js :3001)
   │  REST (poll availability 15 s, Hold, Release)
   ▼
api-gateway (:4000) ── gắn x-user-id từ JWT đã xác thực
   │  gRPC ticketing.inventory.v1
   ▼
seat-inventory (Go, :50053) ──► DB inventory (PostgreSQL là "trọng tài")
   │  gRPC GetEventLayout (chỉ lần đầu chạm vào một event)
   ▼
catalog (:50052)
```

**Nghiệp vụ.** Một ghế chỉ được bán cho một người. Giữa lúc chọn ghế và lúc thanh toán (Phase 3) phải có bước **giữ chỗ (hold)** có thời hạn (TTL 10 phút), để:

- người mua có thời gian nhập thông tin thanh toán mà không bị ai cướp ghế;
- ghế không bị khoá vĩnh viễn nếu người mua bỏ đi, vì *sweeper* tự trả ghế khi hết hạn.

**Vì sao là một service riêng, và vì sao viết bằng Go?**

- Inventory là nơi tranh chấp cao nhất hệ thống, khi hàng nghìn người cùng bấm vào một ghế lúc mở bán. Nó thay đổi vì lý do khác catalog: catalog lo "bán cái gì", inventory lo "ai đang giữ cái gì".
- Go được chọn để học thêm một stack, với goroutine và pgx cho hiệu năng tốt. Hợp đồng lỗi thì giữ **y hệt** bên TS, nên gateway không cần biết service phía sau viết bằng ngôn ngữ gì.

**Quy tắc nghiệp vụ chính** (`services/seat-inventory/internal/domain/hold.go`):

| Quy tắc | Ở đâu |
|---|---|
| Mỗi tài khoản giữ tối đa 6 ghế mỗi event (`HOLD_SEAT_CAP`) | `Policy.ValidateRequest` `hold.go:52` |
| Mỗi (event, user) chỉ có **một** hold ACTIVE | unique index `holds_one_active` `migrations/00001_init.sql:33` |
| Giữ lại lần nữa là **thay thế** hold cũ, và **giữ nguyên hạn chót cũ** (bạn chọn phương án b) | `Policy.Deadline` `hold.go:82` |
| Bấm lại cùng một lần (cùng idempotency key) trả về đúng hold cũ | `idempotentReplay` `application/holds.go:105` |
| Người khác hỏi hold của bạn thì nhận NOT_FOUND, không lộ rằng hold tồn tại | `ReleasableBy` `hold.go:120` |

Vì sao giữ nguyên hạn chót? Nếu mỗi lần đổi ghế lại được thêm 10 phút, một người có thể "gia hạn vô tận" bằng cách đổi qua đổi lại và chiếm ghế mãi.

## 2. Cấu trúc Go: cùng kiến trúc lớp như bên TS

```
services/seat-inventory/internal/
  domain/          quy tắc thuần, không import pgx/grpc (depguard cưỡng chế)
  application/     use case: Hold, Release, MyHold, Availability, Sweep + ports (interface)
  infrastructure/  postgres (Store), catalog (gRPC client)
  interface/grpc/  server: validate input, map proto <-> domain
```

- Luật phụ thuộc giữa các lớp được kiểm tra bằng **depguard** trong `.golangci.yml`, tương đương dependency-cruiser bên TS.
- `make go-lint-fixture` chứng minh luật vẫn "cắn": nó chạy lint trên một fixture cố tình vi phạm, và lint phải fail.
- Code dùng chung cho các service Go nằm ở `packages/platform-go`, theo đúng owner rule "tái sử dụng, không copy". Gồm:
  - `domainerr`: các loại lỗi domain;
  - `grpcx`: interceptor lỗi, `Serve` kèm `/healthz` và graceful stop, `UserID`;
  - `config`, `logx`, `telemetry`;
  - `pg`: pool và migrate.
- **Go workspace** (`go.work`): các module anh em được resolve qua workspace, không có dòng `require`. Dockerfile vì vậy build từ gốc repo và copy cả `packages/` lẫn `services/` (`docker/go-service.Dockerfile:6-8`).

## 3. Trái tim: transaction Hold và thứ tự khoá

Toàn bộ logic nằm trong một transaction READ COMMITTED (`application/holds.go:26-103`):

```
0. ValidateRequest (chưa chạm DB)            holds.go:27
1. ensureMaterialized (lần đầu: gọi catalog)  holds.go:31
── BEGIN ──
2. LockUser(event, user)      advisory lock  holds.go:38   store.go:154
3. LockLiveOrActiveHold       FOR UPDATE     holds.go:41   store.go:173
4. LockSeats(sorted)          FOR UPDATE     holds.go:53   store.go:199-203 (ORDER BY seat_id)
5. HoldByKey (idempotency)                   holds.go:59
6. Decide (ghế trống? của hold cũ?)          holds.go:66   hold.go:91
7. FreeSeats(old) + SetHoldStatus(old)
8. TakeSeats + InsertHold
── COMMIT ──
```

### 3.1 Vì sao Postgres làm trọng tài được?

`SELECT … FOR UPDATE` khoá từng hàng ghế. Hai người cùng giành ghế A2 thì người thứ hai phải **chờ** người thứ nhất commit. Sau khi người thứ nhất commit, hàng A2 đã là `HELD`, nên `Decide` của người thứ hai trả CONFLICT kèm `unavailableSeatIds: [A2]`.

Test chứng minh: `TestRace_SameSeatExactlyOneWinner` (`race_test.go:38`). 50 người giành 10 ghế, mỗi vòng phải có đúng một người thắng mỗi ghế.

Ngoài khoá, schema còn có `CHECK ((status = 'HELD') = (hold_id IS NOT NULL))` (`00001_init.sql:15`). Đây là lưới an toàn cuối: dù code sai, DB vẫn không cho tồn tại một ghế "HELD mà không có chủ".

### 3.2 Deadlock và quy tắc "khoá theo thứ tự"

Giả sử A khoá ghế 1 rồi xin ghế 2, còn B khoá ghế 2 rồi xin ghế 1. Hai bên chờ nhau mãi, và Postgres giết một bên với lỗi `40P01`.

Cách chữa kinh điển là **mọi đường đi đều khoá theo cùng một thứ tự toàn cục**:

- Thứ tự chung là: user-lock → hàng hold → hàng ghế theo `(event_id, seat_id)` tăng dần.
- `LockSeats` luôn nhận danh sách đã sort và dùng `ORDER BY seat_id FOR UPDATE` (`store.go:203`).
- Release (`holds.go:142`) và Sweep (`lockSeatsOf`, `sweeper.go:43-56`, sort theo event rồi theo ghế) cũng khoá ghế **trước** khi `FreeSeats`.

Đây là một bug thật bắt được ở review Task 5:

- Bản đầu của Release và Sweep giải phóng ghế theo thứ tự quét bảng, nên có thể deadlock với Hold.
- Test `TestRelease_ConcurrentWithHoldNoDeadlock` fail trên code cũ (RED), rồi mới sửa.
- Test ở tầng DB: `TestRace_OppositeOrderNoDeadlockError` (`race_test.go:94`).

### 3.3 Fencing: hold cũ không được "xoá nhầm" ghế của hold mới

`FreeSeats` chỉ trả những ghế `WHERE hold_id = $1 AND status = 'HELD'` (`store.go:214`).

Kịch bản: Release của hold H1 đến muộn, sau khi H1 đã bị thay bằng H2, và H2 giữ cùng ghế A2. Nhờ điều kiện `hold_id = H1`, Release không đụng vào A2, vì A2 giờ thuộc H2. Tư tưởng này gọi là **fencing token**: mỗi thao tác mang "thẻ" của chủ sở hữu, nên chủ cũ không thể phá dữ liệu của chủ mới.

### 3.4 Idempotency: bấm hai lần, mạng chập chờn

Mỗi lần bấm Hold, web sinh **một** `idempotencyKey` (UUID). Nếu request timeout và được gửi lại, server tìm theo `(user_id, idempotency_key)` (ràng buộc `holds_user_idempotency_key`, `00001_init.sql:30`) và trả về **đúng** hold cũ, không tạo hold thứ hai.

Hai chi tiết tinh tế:

1. **Tra key sau khi đã khoá** (`holds.go:57-59`). Bản đầu tra key trước khi khoá. Khi đó hai request cùng key chạy song song đều thấy "chưa có", cùng đi tiếp, và một bên nhận CONFLICT vô lý. Khi tra sau khoá, request thứ hai chờ request thứ nhất commit rồi mới tra, nên thấy hold đó. Test: `TestRace_ConcurrentSameKey` (`race_test.go:290`).
2. **Replay của hold đã chết là CONFLICT.** Một lần gửi lại muộn của cú bấm cũ không được "hồi sinh" đồng hồ cho những ghế người dùng không còn giữ. Server trả `holdStatus: RELEASED/EXPIRED` (`holds.go:105-115`).

### 3.5 Bug lớn nhất phase: cùng một người, hai tab, tự "giành ghế" với chính mình

Review toàn branch bằng Opus tìm ra lỗi này và tái hiện được **49/50 lần**:

- Tab 1 và tab 2 của cùng một người cùng Hold ghế A2 (hai key khác nhau).
- Tab 1 commit hold H1. Tab 2 chạy `LockLiveOrActiveHold`, nhưng H1 là **hàng mới** mà snapshot của câu lệnh đó không thấy, nên tab 2 nghĩ "không có hold cũ".
- Tab 2 đến `Decide` và thấy A2 đang `HELD` bởi H1. Vì không biết H1 là của chính mình, nó trả CONFLICT: "Just taken: A2", tức là ghế bị chính mình lấy.
- Spec §5.3 thì hứa: request sau **thay thế** request trước.

**Cách sửa** là **advisory lock** theo cặp (event, user), đặt làm **câu lệnh đầu tiên** của transaction:

```sql
SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0))   -- store.go:156
```

- Đây là "khoá logic" không gắn với hàng nào. Nó tự nhả khi transaction commit hoặc rollback.
- Request thứ hai chờ ở đây. Khi được đi tiếp, câu lệnh kế tiếp (`LockLiveOrActiveHold`) chụp snapshot **mới**, thấy H1 và thay thế nó.
- Release, Sweep và Materialize **không** lấy khoá này, nên thứ tự khoá vẫn không tạo vòng.
- Test: `TestRace_SameUserOverlappingSeats` và `…IdenticalSeats` (`race_test.go:225,230`). Chúng dùng một đồng hồ nhích 1 ms mỗi lần đọc, nên kiểm tra được cả việc **kế thừa hạn chót**.

Bài học: test cũ `TestRace_SameUserTwoKeys` chỉ dùng tập ghế **không trùng nhau**, nên lỗi bị che. Khi thiết kế race test, hãy liệt kê các trường hợp "trùng một phần" và "trùng hoàn toàn".

### 3.6 Retry có chọn lọc

`InTx` (`store.go:35-58`) chạy lại **toàn bộ** hàm một lần nếu lỗi thuộc loại "thua race, thử lại sẽ thắng":

- `40P01` (deadlock) và `40001` (serialization failure);
- `23505` (vi phạm unique), nhưng **chỉ** trên `holds_one_active` và `holds_user_idempotency_key` (`store.go:23`). Lần thử lại sẽ thấy hàng của người thắng và xử lý như thay thế hoặc replay.

Vì sao không retry mọi lỗi? Retry một lỗi logic, ví dụ ghế thật sự đã bị người khác giữ, chỉ tốn thêm tài nguyên và che mất lỗi thật.

### 3.7 Sweeper và `FOR UPDATE SKIP LOCKED`

Sweeper chạy định kỳ (`RunSweeper`, `sweeper.go:61`). Nó lấy các hold ACTIVE có `expires_at <= now()` bằng `FOR UPDATE SKIP LOCKED` (`store.go:183-188`):

- Một hold đang bị Hold hoặc Release khoá thì sweeper **bỏ qua**, không chờ. Tick sau nó sẽ quay lại nếu hold vẫn còn hết hạn.
- Nhờ vậy sweeper không bao giờ chờ trên hàng hold, nên không thể tạo vòng deadlock. Nhiều instance sweeper chạy song song cũng không xử lý trùng một hold.
- Chỉ mục một phần `holds_active_expiry` (`00001_init.sql:34`) giúp truy vấn này chỉ quét các hold ACTIVE.

Test: `TestRace_SweeperVersusRelease` và `TestRace_SweeperVersusHold` (`race_test.go:117,142`).

### 3.8 Bug micro giây và nano giây

Go giữ thời gian tới nano giây, còn Postgres `timestamptz` chỉ giữ tới micro giây. Vì vậy response đầu trả `expiresAt = …123456789ns`, còn lần replay đọc từ DB ra `…123456µs`. Hai response của cùng một request bị lệch nhau.

Cách sửa là cắt ngay lúc đọc đồng hồ: `now := s.clock.Now().Truncate(time.Microsecond)` (`holds.go:35`). Không sửa ở adapter, vì use case trả về giá trị nó tự tạo, không đọc lại từ DB.

## 4. Lazy materialization: seat-inventory tự nạp ghế từ catalog

Phase 2 chưa có Kafka (dời sang Phase 3). Lần đầu một event được chạm tới (qua `GetAvailability` hoặc `Hold`), `ensureMaterialized` (`holds.go:174`) làm ba bước:

1. gọi catalog `GetEventLayout`, có deadline 3 s;
2. insert toàn bộ ghế với trạng thái AVAILABLE;
3. đánh dấu event đã được nạp trong `event_inventory`.

- Hai request đầu tiên chạy song song có thể cùng gọi catalog. `Materialize` idempotent, nên chỉ tốn công chứ không sai.
- Catalog sập thì trả UNAVAILABLE (HTTP 503) và **không** ghi gì, test `server_test.go` kiểm tra `event_inventory` vẫn 0 hàng.
- `ValidateRequest` chạy **trước** bước này (`holds.go:27`), nên request sai không gọi catalog.
- Hạn chế đã biết, ghi vào CR rate-limit: event id ngẫu nhiên trên route công khai `/availability` gọi catalog mỗi lần.

## 5. Hợp đồng lỗi xuyên ngôn ngữ: Go → gRPC trailer → gateway → web

```
domainerr.Conflict("Seats are no longer available", {"unavailableSeatIds": [...]})
   → ErrorInterceptor: codes.AlreadyExists + trailer "x-error-details" = JSON   grpcx/errors.go:20,83
   → grpc-js nhận metadata trong lỗi
   → RpcToHttpExceptionFilter (packages/platform): HTTP 409 + envelope { error: { code, message, details } }
   → web: unavailableSeatIds(e) → "Just taken: 105 · A2"                         use-holds.ts:141
```

- Bảng `kindToCode` (`grpcx/errors.go:22`) giống hệt bản TS.
- Lỗi không lường trước trả về INTERNAL "Internal error". Log chỉ ghi mã và message của PgError, **không** ghi `err.Error()`, để tham số SQL có thể chứa dữ liệu người dùng không lọt vào log.
- Việc trailer từ Go thật sự đến được envelope của gateway đã được **chứng minh end-to-end** bằng curl trên stack thật ở Task 10. Trước đó điểm này chỉ là giả định.

**Danh tính:**

- Gateway đặt `x-user-id` **chỉ** từ JWT đã xác thực (`inventory.controller.ts:24`, `asUser`), không bao giờ chuyển tiếp header từ client.
- Inventory kiểm tra đó là UUID rồi tin nó. Điều này chấp nhận được vì service chỉ nghe trong cluster; mTLS là một CR ở Phase 6.

## 6. Web: poll, phản hồi cũ và đồng hồ đếm ngược

`apps/web/src/components/seat-map/use-holds.ts`:

- **Phản hồi cũ không được ghi đè trạng thái mới.** Mỗi lần load được đánh số `seq = ++latest.current` (`use-holds.ts:48`). Response về muộn mà không phải số mới nhất thì bị bỏ (`:50`). Nếu không có bước này, một lần poll bắt đầu *trước* Hold nhưng về *sau* Hold sẽ vẽ lại ghế như chưa giữ.
- **Không chồng request.** `reload` chỉ cho một lần chạy; yêu cầu đến giữa chừng được xếp đúng **một** lần chạy tiếp theo (`:74-92`).
- **Tạm dừng khi tab ẩn** (`visibilityState`, `:99`). Poll mỗi 15 s chỉ khi người dùng đang nhìn.
- **Đồng hồ dựa trên `ttlSeconds` của server**, không dựa trên giờ máy khách, vì đồng hồ máy khách có thể lệch. Server làm tròn lên (`TTLSeconds`, `hold.go:73`), nên client về 0 không sớm hơn lúc server hết hạn.
- `<SeatMap key={id}>` (`app/events/[id]/page.tsx:33`): đổi event thì component được mount lại, không mang selection hay vòng reload của event cũ.

**Lỗ hổng open redirect** (`apps/web/src/lib/safe-next.ts`). Công cụ review bảo mật tự động bắt được lỗi này:

- `?next=/\t/evil.com` qua được bước kiểm tra "bắt đầu bằng `/`, không bắt đầu bằng `//`".
- Trình duyệt **xoá tab và xuống dòng** khỏi URL, nên chuỗi trên thành `//evil.com`, tức là một site khác.
- Cách sửa: từ chối mọi ký tự điều khiển và dấu `\`, rồi phân giải bằng `new URL(raw, BASE)` và chỉ chấp nhận khi **origin không đổi**.
- Bài học: đừng kiểm tra URL bằng so khớp chuỗi; hãy dùng đúng bộ parser mà trình duyệt dùng.

## 7. Catalog: publish là một phép ghi có điều kiện

Lỗi cũ: hai lần publish đồng thời cùng đọc thấy DRAFT, nên cả hai cùng publish và phát `EventPublished` hai lần.

Cách sửa: `UPDATE … SET status='PUBLISHED' WHERE id=$1 AND status='DRAFT' RETURNING id` (`drizzle-event.repository.ts:34-37`). Chỉ một bên nhận được hàng trả về; bên kia nhận CONFLICT "Event already published".

- Đây là **optimistic concurrency**: không khoá trước, mà để chính DB quyết định ai thắng ở câu lệnh ghi.
- Ghi chú cho Phase 3 (outbox): chỉ lưu event vào outbox **sau khi** `publish()` trả `true`, trong cùng transaction. Nếu không, bên thua cũng phát event.

## 8. Hạ tầng

- **Image Go distroless** `static-debian13:nonroot`, khoảng 30 MB: không shell, chạy bằng user 65532. Healthcheck dùng chính binary (`/app/seat-inventory healthcheck`), vì image không có `curl` hay `sh`.
- **Khởi tạo DB idempotent** (`infra/postgres/init.sql`):
  - Service `postgres-init` chạy **mỗi lần** `make up`, không chỉ lúc tạo volume.
  - Role được tạo trong khối `DO $$`; mật khẩu được quote bằng `%L` và tên role bằng `%I`, nên không thể SQL injection.
  - `REVOKE CONNECT … FROM PUBLIC` (`init.sql:29-31`).
  - Đã kiểm trên cả volume đang có dữ liệu lẫn volume mới tinh.
- **Khoá migration**: `goose.WithSessionLocker(lock.NewPostgresSessionLocker())` (`packages/platform-go/pg/pg.go:42-47`). Hai replica khởi động cùng lúc thì chỉ một bên chạy migration; bên kia chờ tối đa 5 phút.
- **CI**: job Go gồm `go test -race`, golangci-lint cài bằng `goinstall` (bản binary dựng sẵn được build bằng go1.26 nên từ chối go1.27), và depguard fixture.

## 9. Chiến lược test

| Tầng | Công cụ | Chứng minh điều gì |
|---|---|---|
| domain | unit test thuần | quy tắc cap, deadline, Decide |
| application | **fake Store có mô phỏng khoá** (`fake_test.go`) | thứ tự khoá, deadlock, idempotency, không cần DB |
| postgres | Testcontainers + `go test -race -count=3` | race thật trên Postgres 17: 8 test `TestRace_*` |
| gRPC | bufconn + Postgres thật | validate id, map lỗi, catalog sập thì 503 |
| gateway | e2e với stub client | mã HTTP, envelope, `x-user-id` |
| web | vitest + fake timers | poll, countdown, conflict |
| hệ thống | Playwright, 2 browser context | 409 thật từ server khi B có màn hình cũ |

**Mẹo đáng nhớ:**

- Fake phải mô phỏng **khoá** thì test tầng application mới bắt được deadlock.
- Race test cần một đồng hồ **chạy** (nhích mỗi lần đọc). Dùng đồng hồ đứng yên thì không phân biệt được "kế thừa hạn chót" với "hạn mới".
- Đoạn dọn dẹp trong `finally` của test e2e phải chạy kiểu best-effort. Nếu nó ném lỗi, lỗi thật của test bị che.

## 10. Bug đã bắt được trong phase này, và ai bắt

| Bug | Người bắt | Bài học |
|---|---|---|
| Release/Sweep giải phóng ghế không theo thứ tự → deadlock | review Task 5 | mọi đường đi phải khoá cùng thứ tự |
| Cùng key song song → CONFLICT | implementer Task 5 | tra idempotency sau khi khoá |
| µs và ns lệch giữa response đầu và replay | implementer Task 6 | cắt thời gian ở nguồn |
| UUID sai định dạng → 22P02 → INTERNAL | review Task 6 | validate ở biên, lowercase id |
| Publish đồng thời hai lần | review Phase 0–1 | phép ghi có điều kiện |
| Open redirect qua `\t` | review bảo mật tự động | dùng parser URL thật |
| Poll cũ ghi đè trạng thái, ghế bị kẹt trong selection | review Task 11 | đánh số request, dọn selection theo dữ liệu mới |
| Cùng user hai tab tự xung đột (49/50) | review toàn branch (Opus) | advisory lock; race test phải có ca trùng ghế |

## 11. Bài tập tự luyện

1. Bỏ `ORDER BY seat_id` ở `store.go:203` rồi chạy `go test -race -count=5 -run TestRace_OppositeOrder`. Quan sát lỗi `40P01`.
2. Chuyển `LockUser` xuống sau `LockLiveOrActiveHold`. Vì sao `TestRace_SameUserIdenticalSeats` fail?
3. Đổi `SKIP LOCKED` thành chờ bình thường. Sweeper và Hold tương tác ra sao khi tải cao?
4. Thiết kế thử Redis làm trọng tài cho Phase sau (đã chốt: Postgres trước, Redis sau). Cái gì thay thế `FOR UPDATE`? Fencing token nằm ở đâu?
