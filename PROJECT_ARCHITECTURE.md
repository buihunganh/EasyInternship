# Kiến trúc & Tech Stack chi tiết — EasyInternshipp (Internship)

Tài liệu này tổng hợp toàn bộ công nghệ đang dùng trong dự án, **nơi cài đặt từng thành phần**, **công cụ/thư viện đi kèm**, và **chi tiết từng luồng xử lý từ Frontend đến Backend/Database**.

---

## 1. Bức tranh tổng thể (High-level Architecture)

Dự án chạy theo mô hình **Static Multi-Page App (Frontend thuần TypeScript)** giao tiếp trực tiếp với **Supabase BaaS (PostgreSQL + Auth + Storage + Realtime + Edge Functions)** và 3 dịch vụ ngoài (**SePay**, **Google Gemini**, **Resend**).

```mermaid
flowchart LR
  User["Trình duyệt người dùng"] -->|"Static HTML/JS/CSS (Vercel)"| FE["Frontend Vite MPA\n(Vanilla TypeScript)"]
  FE -->|"Auth / PostgREST / RPC / Storage / Realtime\n(@supabase/supabase-js)"| SB["Supabase Platform"]
  FE -->|"HTTPS POST + JWT"| EF["Supabase Edge Functions\n(Deno 2)"]

  subgraph SB["Supabase PostgreSQL 17"]
    direction TB
    PUB["Schema public\n(Tables + RLS + RPCs)"]
    PRIV["Schema private\n(Orders, SePay logs, Triggers, Helpers)"]
    ANA["Schema analytics\n(Star Schema + Materialized Views)"]
    CRON["pg_cron + pg_net + Vault"]
  end

  EF -->|"Service Role"| SB
  CRON -->|"HTTP POST + x-webhook-secret"| EF

  SePay["SePay (Bank Transfer)"] -->|"POST Webhook (HMAC-SHA256)"| EF
  EF -->|"GET /v2/transactions (Đối soát)"| SePay
  FE -->|"Hiển thị ảnh QR"| VietQR["vietqr.app"]
  EF -->|"generateContent API"| Gemini["Google Gemini API"]
  EF -->|"Send Email API"| Resend["Resend Email"]
```

### Nguyên tắc tổ chức cốt lõi
1. **Frontend không dùng framework (No React/Vue):** HTML được export từ bản thiết kế kèm Tailwind biên dịch sẵn theo từng trang; TypeScript runtime gắn dữ liệu thật và tương tác lên DOM.
2. **Tách biệt module nghiêm ngặt:** Mỗi module trong `frontend/src/modules/<tên>/` **chỉ được import từ `core/` và thư mục của chính nó**, không import chéo giữa các module.
3. **Business rules nằm ở Database:** Phân quyền, trạng thái hợp lệ, giới hạn đăng tin, đối soát giao dịch… đều kiểm tra trong PostgreSQL (RLS + Trigger + RPC). Frontend chỉ ẩn nút hoặc hiển thị thông báo thân thiện.
4. **Chỉ 1 điểm chạm Supabase:** Toàn bộ app dùng chung 1 client ở [supabase.ts](file:///D:/EasyInternshipp/frontend/src/core/supabase.ts). Chỉ các file `api.ts` của module (cùng `core/session.ts`, `core/accountApi.ts`, `core/report.ts`) mới gọi Supabase.

---

## 2. Tech Stack chi tiết — Dùng gì, làm ở đâu?

### 2.1. Frontend (`frontend/`)

| Công nghệ / Thư viện | Phiên bản | Dùng để làm gì | Nằm ở đâu |
|---|---|---|---|
| **Vite (Multi-Page App)** | `^6.4.1` | Build tool & dev server (`127.0.0.1:5173`). Tự quét `index.html` + toàn bộ thư mục con trong `frontend/pages/*/index.html` làm entry points cho Rollup; nạp biến môi trường `VITE_*` từ `.env.local` ở root. | [vite.config.js](file:///D:/EasyInternshipp/frontend/vite.config.js), [font-links.mjs](file:///D:/EasyInternshipp/frontend/scripts/font-links.mjs) |
| **TypeScript (`strict`)** | `^5.9.2` | Kiểm tra kiểu toàn bộ `frontend/src/**/*.ts` trước khi build (`tsc -p frontend`). Type DB sinh tự động bằng `npm run db:types`. | [tsconfig.json](file:///D:/EasyInternshipp/frontend/tsconfig.json), [database.types.ts](file:///D:/EasyInternshipp/frontend/src/core/database.types.ts) |
| **Tailwind CSS + Design System ("Giấy & Mực")** | `^3.4.17` | Tailwind được biên dịch sẵn thành file tĩnh theo từng trang (`styles/generated/<page>.css`). Giao diện thống nhất màu/radius/component qua hệ token `--ui-*` và class `.ui-*` / `.ei-*`. | [DESIGN.md](file:///D:/EasyInternshipp/frontend/src/styles/DESIGN.md), [tokens.css](file:///D:/EasyInternshipp/frontend/src/styles/tokens.css), [platform.css](file:///D:/EasyInternshipp/frontend/src/styles/platform.css), [design-system.css](file:///D:/EasyInternshipp/frontend/src/styles/design-system.css) |
| **Google Fonts** | — | Font chữ `Be Vietnam Pro` và bộ icon `Material Symbols Outlined` (preload chọn lọc đúng icon có dùng trên trang). | [tokens.css](file:///D:/EasyInternshipp/frontend/src/styles/tokens.css), [font-links.mjs](file:///D:/EasyInternshipp/frontend/scripts/font-links.mjs) |
| **Supabase JS Client** | `^2.118.0` | Kết nối Auth (session, JWT), Data API (PostgREST query & RPC), Storage (upload, `publicUrl`, `signedUrl`), Realtime (WebSocket channel). | [supabase.ts](file:///D:/EasyInternshipp/frontend/src/core/supabase.ts) |
| **`write-excel-file`** | `4.1.1` | Xuất báo cáo `.xlsx` trực tiếp trên trình duyệt (danh sách ứng viên, đơn gói đăng tin, đối soát giao dịch, log/KPI admin, báo cáo đại học). | [excelReport.ts](file:///D:/EasyInternshipp/frontend/src/core/ui/excelReport.ts), [postingOrdersExcel.ts](file:///D:/EasyInternshipp/frontend/src/modules/admin/postingOrdersExcel.ts) |
| **`qrcode`** | `^1.5.4` | Sinh mã QR ngay trên client (dynamic import) cho trang tra cứu chứng nhận thực tập `/pages/verify/?code=`. | [verify.ts](file:///D:/EasyInternshipp/frontend/src/modules/university/verify.ts) |
| **Inline SVG Charts** | Tự viết | Vẽ biểu đồ vùng (`areaChart`) và biểu đồ tròn (`donut`) bằng `<svg>` thuần, ăn màu từ token CSS. | [charts.ts](file:///D:/EasyInternshipp/frontend/src/core/ui/charts.ts) |
| **Web Storage API** | Native | `localStorage` (`internships:<key>`) lưu nháp form (`form:<page>`), lựa chọn giao diện (table/kanban); `sessionStorage` lưu thông báo flash qua chuyển trang. | [storage.ts](file:///D:/EasyInternshipp/frontend/src/core/storage.ts), [auth.ts](file:///D:/EasyInternshipp/frontend/src/core/auth.ts) |

### 2.2. Backend & Database (`backend/supabase/`)

| Công nghệ | Dùng để làm gì | Nằm ở đâu |
|---|---|---|
| **PostgreSQL 17 (Supabase)** | CSDL quan hệ chính, chia 3 schema: `public` (bảng + RPC nghiệp vụ), `private` (đơn thanh toán, log SePay, trigger nội bộ — ẩn khỏi API), `analytics` (kho dữ liệu Star Schema). | [config.toml](file:///D:/EasyInternshipp/backend/supabase/config.toml), [migrations/](file:///D:/EasyInternshipp/backend/supabase/migrations/) |
| **RLS (Row Level Security)** | Kiểm soát quyền đọc/ghi đến từng dòng dựa vào `auth.uid()` và các hàm `private.*` (`is_admin()`, `is_company_member()`, ...). | [20261031000005_rls_policies.sql](file:///D:/EasyInternshipp/backend/supabase/migrations/20261031000005_rls_policies.sql) |
| **PostgreSQL Extensions** | `unaccent` (tìm kiếm tiếng Việt không dấu), `pg_trgm` (tìm mờ trigram), `pg_cron` (chạy job định kỳ), `pg_net` (gọi HTTP ra Edge Function từ DB). | [20261031000001_extensions_and_types.sql](file:///D:/EasyInternshipp/backend/supabase/migrations/20261031000001_extensions_and_types.sql), [20261031000008_scheduled_jobs.sql](file:///D:/EasyInternshipp/backend/supabase/migrations/20261031000008_scheduled_jobs.sql), [20261127000012_notifications_email_automation.sql](file:///D:/EasyInternshipp/backend/supabase/migrations/20261127000012_notifications_email_automation.sql) |
| **Supabase Vault** | Lưu bí mật nội bộ DB (`ei_functions_url`, `ei_webhook_secret`) để `private.call_edge_function()` gọi Edge Functions an toàn. | [20261127000012_notifications_email_automation.sql](file:///D:/EasyInternshipp/backend/supabase/migrations/20261127000012_notifications_email_automation.sql) |
| **Supabase Auth + Templates** | Đăng ký/đăng nhập email + mật khẩu, JWT, template email tiếng Việt (xác nhận, khôi phục mật khẩu, đổi email, magic link, mời). | [config.toml](file:///D:/EasyInternshipp/backend/supabase/config.toml), `backend/supabase/templates/` |
| **Supabase Storage (8 Buckets)** | 3 bucket public (`avatars`, `company-assets`, `post-attachments`) và 5 bucket private cấp quyền qua RLS + Signed URL 60 phút (`cvs`, `company-documents`, `message-attachments`, `offer-letters`, `internship-reports`). | [20261031000006_storage.sql](file:///D:/EasyInternshipp/backend/supabase/migrations/20261031000006_storage.sql) |
| **Supabase Realtime** | Đẩy tin nhắn mới trong cuộc trò chuyện và thông báo chuông theo thời gian thực qua WebSocket. | [accountMenu.ts](file:///D:/EasyInternshipp/frontend/src/core/layout/accountMenu.ts), [messages/api.ts](file:///D:/EasyInternshipp/frontend/src/modules/messages/api.ts) |
| **Data Warehouse (`analytics.*`)** | Star Schema gồm các bảng `dim_*`, `fact_*` và `kpi_*` (materialized views) làm mới lúc 02:00 sáng giờ VN, phục vụ dashboard Admin & Employer mà không lộ PII. | [20261031000007_analytics_warehouse.sql](file:///D:/EasyInternshipp/backend/supabase/migrations/20261031000007_analytics_warehouse.sql) |

### 2.3. Supabase Edge Functions (Deno 2 — `backend/supabase/functions/`)

Tất cả Edge Functions đều đặt `verify_jwt = false` trong [config.toml](file:///D:/EasyInternshipp/backend/supabase/config.toml#L404-L427) và **tự xác thực riêng** bên trong từng function:

| Edge Function | Ai gọi & Cách xác thực | Dùng công nghệ / API gì | Nhiệm vụ chính |
|---|---|---|---|
| `posting-billing` | Frontend gọi (`Authorization: Bearer <user JWT>`) | Supabase `service_role` + `vietqr.app` | Tạo đơn gói đăng tin (`start`), hủy đơn (`cancel`), xem trạng thái & mã VietQR (`view`), chọn tin nổi bật (`feature`). |
| `sepay-webhook` | SePay gọi (`X-SePay-Signature` HMAC-SHA256 + `X-SePay-Timestamp` ±300s) | `node:crypto` (`timingSafeEqual`) + RPC `record_sepay_transfer` | Xác thực chữ ký raw body, ghi nhận giao dịch từ webhook và trả về `{ success: true/false }`. |
| `sepay-reconcile` | Cron `pg_cron` mỗi 15 phút (`x-webhook-secret`) | SePay API v2 (`GET /v2/transactions`) + RPC `record_sepay_transfer` | Kéo giao dịch còn sót từ SePay theo cursor `since_id`, tránh mất đơn nếu webhook lỡ thất bại. |
| `cv-review` | Trigger DB (`x-webhook-secret`) hoặc Student/Recruiter (JWT) | Google Gemini (`gemini-3.1-flash-lite`) + `npm:unpdf@2.2.1` | Trích text PDF / chuẩn hóa CV Builder, ẩn PII (`redactText`), gọi Gemini đánh giá từng tiêu chí, tự tính "% phù hợp" trong code. |
| `cv-summary` | Student (JWT) | Google Gemini (`gemini-3.1-flash-lite`) | Gợi ý tóm tắt CV hoặc điền các mục còn trống trong CV Builder (có quota theo ngày/giây). |
| `job-description` | Employer (JWT) | Google Gemini (`gemini-3.1-flash-lite`) | Soạn gợi ý Mô tả công việc từ chức danh và prompt của nhà tuyển dụng (có quota). |
| `notify-email` | Trigger `notifications_email_hook` qua `pg_net` (`x-webhook-secret`) | Resend API (`https://api.resend.com/emails`) | Kiểm tra `notification_preferences`, nếu user bật kênh email thì gửi email thông báo tiếng Việt. |
| `job-alerts` | Cron `pg_cron` 08:00 giờ VN (`x-webhook-secret`) | Resend API + RPC `job_alert_matches` | Quét các `job_alerts` đến hạn (hằng ngày / thứ Hai hằng tuần) và gửi email tổng hợp việc làm mới. |

### 2.4. Testing, Tooling & Deployment

| Công cụ | Phiên bản | Dùng để làm gì | Nằm ở đâu |
|---|---|---|---|
| **Node.js** | `>=22` | Runtime chạy script seed, test, CLI (`WebSocket` + `node:test` + `node:crypto` built-in). | [package.json](file:///D:/EasyInternshipp/package.json) |
| **PGlite** | `^0.5.14` | Chạy PostgreSQL in-process không cần Docker/mạng để test toàn bộ migration + business rules (`npm run test:db`). | [harness.mjs](file:///D:/EasyInternshipp/backend/supabase/tests/harness.mjs), `backend/supabase/tests/*.test.mjs` |
| **Playwright** | `^1.65.2` | Điều khiển Chromium chạy smoke test, kiểm tra design token / tràn màn hình 390px, audit nút bấm, và 8 luồng E2E (`npm run test:e2e`). | `frontend/tests/*.mjs`, `frontend/tests/e2e/*.e2e.mjs` |
| **Vercel** | — | Host static bundle `frontend/dist`, cấu hình header bảo mật (`X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`) và cache immutable cho `/assets/`. | [vercel.json](file:///D:/EasyInternshipp/vercel.json) |
| **GitHub Actions** | — | `ci.yml`: build + `test:db` + quét đảm bảo `frontend/dist` không lọt `service_role`. `playwright.yml`: dựng local Supabase CLI stack + seed + chạy toàn bộ E2E trên Chromium. | [ci.yml](file:///D:/EasyInternshipp/.github/workflows/ci.yml), [playwright.yml](file:///D:/EasyInternshipp/.github/workflows/playwright.yml) |

---

## 3. Bản đồ thư mục & nơi triển khai từng tính năng

### 3.1. Các phần dùng chung (`frontend/src/core/`)

- **Khởi tạo & Kết nối:** [supabase.ts](file:///D:/EasyInternshipp/frontend/src/core/supabase.ts) (client + helper bucket), [session.ts](file:///D:/EasyInternshipp/frontend/src/core/session.ts) (`initSession`, `currentRole`, `roleHome`, `startPresence`), [auth.ts](file:///D:/EasyInternshipp/frontend/src/core/auth.ts) (guard trang private, chặn guest click nút cần đăng nhập, `safeReturnPath`).
- **Layout & Điều hướng:** [siteHeader.ts](file:///D:/EasyInternshipp/frontend/src/core/layout/siteHeader.ts), [siteFooter.ts](file:///D:/EasyInternshipp/frontend/src/core/layout/siteFooter.ts), [recruiterSidebar.ts](file:///D:/EasyInternshipp/frontend/src/core/layout/recruiterSidebar.ts), [accountMenu.ts](file:///D:/EasyInternshipp/frontend/src/core/layout/accountMenu.ts) (menu tài khoản + chuông Realtime), [profileCard.ts](file:///D:/EasyInternshipp/frontend/src/core/layout/profileCard.ts), [navigation.ts](file:///D:/EasyInternshipp/frontend/src/core/navigation.ts) (khớp chữ tiếng Việt trên `a[href="#"]` → route), [workspace.ts](file:///D:/EasyInternshipp/frontend/src/core/workspace.ts) (chuyển ngữ cảnh sinh viên ↔ nhà tuyển dụng).
- **UI & Dữ liệu dùng chung:** [render.ts](file:///D:/EasyInternshipp/frontend/src/core/render.ts) (`el`, `stateBlock`), [feedback.ts](file:///D:/EasyInternshipp/frontend/src/core/ui/feedback.ts) (`dialog`, `toast`), [actions.ts](file:///D:/EasyInternshipp/frontend/src/core/ui/actions.ts) (`bind` capture-phase, `esc` chống XSS), [errors.ts](file:///D:/EasyInternshipp/frontend/src/core/errors.ts), [format.ts](file:///D:/EasyInternshipp/frontend/src/core/format.ts) (ngày giờ VN, tiền VND), [accountApi.ts](file:///D:/EasyInternshipp/frontend/src/core/accountApi.ts) (saved jobs, notifications, notification preferences), [cvSheet.ts](file:///D:/EasyInternshipp/frontend/src/core/cvSheet.ts) (render tờ CV thống nhất), [cvReview.ts](file:///D:/EasyInternshipp/frontend/src/core/cvReview.ts) (UI đánh giá CV AI), [demoShell.ts](file:///D:/EasyInternshipp/frontend/src/core/demo/demoShell.ts) (fallback nút thiết kế).

### 3.2. Bản đồ 11 Modules & 26 Trang (`frontend/pages/` + `frontend/src/modules/`)

| Module | Pages (`data-page`) | Quyền truy cập (`core/auth.ts`) | Files chính trong module |
|---|---|---|---|
| **`accounts`** | `login`, `register`, `reset-password` | Public (riêng `reset-password` qua link khôi phục) | `frontend/src/modules/accounts/` |
| **`jobs`** | `jobs` (`/`), `job-detail`, `company` | Public (lưu/ứng tuyển/theo dõi/báo cáo yêu cầu đăng nhập) | `frontend/src/modules/jobs/` (`api.ts`, bộ lọc, chi tiết job, trang công ty) |
| **`profile-cv`** | `profile`, `cv-builder`, `cv` | `profile`, `cv-builder`: `student` · `cv` (`?slug=`): Public | `frontend/src/modules/profile-cv/` (`cvBuilder.ts`, `publicCv.ts`, ...) |
| **`applications`** | `applications` | `student` | `frontend/src/modules/applications/` (Đơn ứng tuyển, việc đã lưu, job alerts, báo cáo thực tập) |
| **`recruiting`** | `employer`, `post-job`, `candidates`, `company-settings` | `employer` (riêng `billing.ts` cho `owner`/`admin` công ty) | [api.ts](file:///D:/EasyInternshipp/frontend/src/modules/recruiting/api.ts), [dashboard.ts](file:///D:/EasyInternshipp/frontend/src/modules/recruiting/dashboard.ts), [posting.ts](file:///D:/EasyInternshipp/frontend/src/modules/recruiting/posting.ts), [pipeline.ts](file:///D:/EasyInternshipp/frontend/src/modules/recruiting/pipeline.ts), [candidateTable.ts](file:///D:/EasyInternshipp/frontend/src/modules/recruiting/candidateTable.ts), [billing.ts](file:///D:/EasyInternshipp/frontend/src/modules/recruiting/billing.ts), [companySettings.ts](file:///D:/EasyInternshipp/frontend/src/modules/recruiting/companySettings.ts) |
| **`messages`** | `messages` (+ `messagesDock` trên các trang khác) | `student`, `employer` | [messages.ts](file:///D:/EasyInternshipp/frontend/src/modules/messages/messages.ts), [chatWindow.ts](file:///D:/EasyInternshipp/frontend/src/modules/messages/chatWindow.ts), [api.ts](file:///D:/EasyInternshipp/frontend/src/modules/messages/api.ts) |
| **`community`** | `community` | Public để xem; đăng bài/bình luận/thích cần đăng nhập | `frontend/src/modules/community/` |
| **`university`** | `university`, `university-portal`, `verify` | `university-portal`: `university_officer` · `university`, `verify`: Public | [university.ts](file:///D:/EasyInternshipp/frontend/src/modules/university/university.ts), [verify.ts](file:///D:/EasyInternshipp/frontend/src/modules/university/verify.ts), [api.ts](file:///D:/EasyInternshipp/frontend/src/modules/university/api.ts) |
| **`notifications`** | `notifications` | Mọi vai trò đã đăng nhập | `frontend/src/modules/notifications/` |
| **`admin`** | `admin`, `admin-login` (entry riêng, không qua `main.ts`) | `admin` (kiểm tra trong `admin.ts` / RPC) | [admin.ts](file:///D:/EasyInternshipp/frontend/src/modules/admin/admin.ts), [adminLogin.ts](file:///D:/EasyInternshipp/frontend/src/modules/admin/adminLogin.ts), [postingPackages.ts](file:///D:/EasyInternshipp/frontend/src/modules/admin/postingPackages.ts), [postingTransfers.ts](file:///D:/EasyInternshipp/frontend/src/modules/admin/postingTransfers.ts), [analytics.ts](file:///D:/EasyInternshipp/frontend/src/modules/admin/analytics.ts) |
| **`info`** | `about`, `help`, `terms`, `privacy` | Public | `frontend/src/modules/info/` |

---

## 4. Chi tiết các luồng xử lý chính (Processing Flows)

### 4.1. Luồng khởi động một trang Frontend (`main.ts`)

Mỗi trang người dùng đều nạp `/src/main.ts` và chạy tuần tự theo đúng thứ tự các pha (đảm bảo auth xong trước khi render, module chiếm quyền nút trước fallback của `core`):

```mermaid
flowchart TD
  A["1. Đọc body[data-page]"] --> B["2. initSession() khôi phục Supabase Auth + load profiles"]
  B --> C{"3. setupAccess(page)\nĐúng role & active?"}
  C -- "Chưa login / sai role" --> R["Redirect /pages/login/ hoặc roleHome()"]
  C -- "Hợp lệ" --> D["4. startPresence() + gắn data-design-button cho nút HTML gốc"]
  D --> E["5. Render Footer, RecruiterSidebar, SiteHeader + đợi font Icon (tối đa 1s)"]
  E --> F["6. setupNavigation() (map text link -> routes) + setupWorkflow()"]
  F --> G["7. Module phase: shortcuts (capture-phase redirect)"]
  G --> H["8. Module phase: forms -> setupGenericForms() -> setupAccount()"]
  H --> I["9. Module phase: setup (tải dữ liệu thật từ api.ts, render UI)"]
  I --> J["10. prepareOptionButtons() + markDecorativeIcons()"]
  J --> K["11. Module phase: controls (gắn bind()) -> setupCommonControls() (fallback)"]
  K --> L["12. startActions() (1 document listener capture-phase) -> body[data-ready='true']"]
```

> **Điểm cần nhớ:** `startActions()` ở [actions.ts](file:///D:/EasyInternshipp/frontend/src/core/ui/actions.ts) bắt click ở **capture phase**. Nút nào đã được module gọi `bind(el, fn)` ở pha `controls` sẽ chặn mọi handler khác (kể cả fallback của `demoShell.ts`).

---

### 4.2. Luồng Thanh toán Gói đăng tin qua SePay (`posting-billing` + `sepay-webhook` + `sepay-reconcile`)

Luồng này có **2 đường xác nhận song song** (Realtime qua Webhook + Dự phòng mỗi 15 phút qua Reconciliation) và đều hội tụ về 1 hàm DB duy nhất là `public.record_sepay_transfer(...)`.

```mermaid
sequenceDiagram
  autonumber
  actor Emp as Employer (Owner/Admin)
  participant UI as billing.ts (Modal)
  participant PB as Edge: posting-billing
  participant DB as Postgres (private.posting_orders)
  participant SP as SePay (Live / Sandbox)
  participant WH as Edge: sepay-webhook
  participant REC as Edge: sepay-reconcile (pg_cron 15m)

  Emp->>UI: Chọn gói đăng tin
  UI->>PB: POST { action: 'start', company, package } + JWT
  PB->>DB: RPC start_posting_checkout(...)
  DB-->>PB: Tạo đơn mới (mã EI + 16 hex, hạn 30 phút)
  PB-->>UI: Trả payment_code, amount_vnd, vietqr.app URL
  loop Mỗi 3 giây khi modal mở
    UI->>PB: POST { action: 'view' }
    PB->>DB: RPC get_posting_billing(...)
  end

  Emp->>SP: Chuyển khoản đúng số tiền + nội dung EI...
  par Đường 1: Thời gian thực (Webhook)
    SP->>WH: POST JSON + X-SePay-Timestamp + X-SePay-Signature
    WH->>WH: Kiểm tra skew <= 300s & HMAC-SHA256 trên raw body bytes
    WH->>DB: RPC record_sepay_transfer('webhook', ...)
    DB-->>WH: true (khớp) / false (lệch)
    WH-->>SP: HTTP 200 { success: true/false }
  and Đường 2: Dự phòng mỗi 15 phút
    REC->>DB: RPC sepay_reconciliation_state() -> since_id / date_from
    REC->>SP: GET /v2/transactions?bank_account_id=...&transfer_type=in
    REC->>DB: RPC record_sepay_transfer('reconciliation', ...)
    REC->>DB: RPC advance_sepay_cursor()
  end

  Note over DB: Kiểm tra mã EI, tài khoản nhận, số tiền,<br/>khung thời gian (created_at..expires_at),<br/>chống trùng (source, provider_id).
  DB-->>UI: Lần poll tiếp theo thấy active package & hạn mức mới
```

**Xử lý ngoại lệ & Đối soát Admin:**
- Mọi giao dịch đến (dù `verdict = true` hay `false`) đều lưu vào `private.sepay_transfers` kèm `reason` (`paid`, `same_transfer`, `unknown_code`, `wrong_account`, `wrong_amount`, `outside_payment_window`, `cancelled`, `already_paid`, `other_package_active`).
- Admin mở `/pages/admin/#posting-transfers` ([postingTransfers.ts](file:///D:/EasyInternshipp/frontend/src/modules/admin/postingTransfers.ts)) gọi `admin_posting_transfers` để lọc các khoản lệch, xem chi tiết đối chiếu và ghi nhận kết quả xử lý (`admin_review_posting_transfer` + log vào `audit_logs`).

---

### 4.3. Luồng Đăng tin, Giới hạn Hạn mức & Quy trình Tuyển dụng ATS

1. **Tạo & Duyệt tin (`post-job` → `admin`):**
   - Nhà tuyển dụng lưu nháp vào `public.jobs`, gắn kỹ năng (`ensure_skill`) và câu hỏi sàng lọc (`screening_questions`).
   - Khi bấm gửi duyệt (`submit_job`), trigger `jobs_enforce_posting_limit` ([20261206110000_recruiting_free_posting_quota.sql](file:///D:/EasyInternshipp/backend/supabase/migrations/20261206110000_recruiting_free_posting_quota.sql)) khóa theo công ty và kiểm tra số tin `active` < hạn mức (`5` tin miễn phí mặc định, hoặc `max_active_jobs` của gói đã mua). Nếu vượt hạn mức, DB ném mã lỗi `PZ001` và frontend mở popup nâng cấp gói (`showPostingQuotaError`).
   - Doanh nghiệp phải xác thực (`verification_status = 'verified'`) mới được gửi duyệt; Admin duyệt tại `/pages/admin/` (`moderate_job`). Nếu sửa tiêu đề/mô tả/phúc lợi/lương của tin đang chạy, trigger tự đưa tin về `pending_approval` để kiểm duyệt lại (BR-16).
2. **Ứng tuyển & Theo dõi (`job-detail` → `applications`):**
   - Sinh viên chọn CV từ CV Builder (lưu bản đóng băng `cv_snapshot` vào `applications` để sau này sửa CV không làm sai hồ sơ đã nộp) hoặc file PDF/DOCX trong bucket `cvs`, trả lời câu hỏi sàng lọc → gọi RPC `apply_to_job`.
3. **Bảng ứng viên ATS (`candidates` — Kanban & Table):**
   - Đồng bộ 2 chiều giữa cột Kanban (`pipeline_stages.kind`) và trạng thái đơn (`20261206070000_ats_stage_sync.sql`): mở hồ sơ gọi `mark_application_viewed`, kéo/chuyển vòng gọi `move_application_stage`, đánh giá bằng Scorecard, đặt lịch phỏng vấn (tự tạo thẻ RSVP trong luồng chat `/pages/messages/`), gửi Offer có thời hạn (`pg_cron` `ei-expire-offers` tự chuyển thành từ chối nếu quá hạn).

---

### 4.4. Luồng Đánh giá CV bằng AI (`cv-review`)

```mermaid
flowchart TD
  T1["Sinh viên xem thử trên job-detail\n(mode: preview)"] --> FN["Edge Function: cv-review"]
  T2["Trigger DB khi nộp đơn / Frontend sau khi apply\n(mode: application)"] --> FN
  T3["Recruiter bấm 'Đánh giá lại' trên ATS\n(mode: rescore)"] --> FN

  FN --> C1{"CV dạng Builder\nhay file PDF?"}
  C1 -- "Builder JSON" --> N1["normalizeCv(): bỏ tên, email, SĐT, link, avatar"]
  C1 -- "PDF <= 5MB" --> N2["unpdf trích text + redactText() che PII\n(nếu PDF scan < 200 ký tự thì gửi file thô)"]

  N1 --> FP["Tính SHA-256 fingerprint\n(cv + job + PROMPT_VERSION)"]
  N2 --> FP
  FP --> CACHE{"Có bản preview/review\nkhớp fingerprint?"}
  CACHE -- "Có" --> REUSE["Tái sử dụng kết quả, không tốn lượt Gemini"]
  CACHE -- "Chưa" --> QUOTA["Kiểm tra quota user / cap 300 lượt/ngày của công ty\n+ claim_cv_review chống gọi trùng"]
  QUOTA --> GEM["Gọi Gemini 3.1 Flash-Lite\n(JSON schema verdicts: strong/partial/missing)"]
  GEM --> SCORE["score.ts đối chiếu chứng cứ & tự tính điểm:\n45% điểm kỹ năng + 55% độ phù hợp"]
  SCORE --> STORE["RPC store_cv_review() -> public.cv_job_reviews"]
```

- Sinh viên chỉ xem được preview của mình và phần nhận xét dành cho mình; Recruiter xem qua RPC `application_reviews(p_job)` (đã bỏ `improvements` của sinh viên) ở drawer **Đánh giá AI**.

---

### 4.5. Luồng Thông báo Realtime, Email & Cron Jobs

1. **Trong ứng dụng (Realtime + In-app):**
   - Mọi sự kiện nghiệp vụ (có ứng viên mới, đổi trạng thái, mời phỏng vấn, offer, tin nhắn mới, duyệt tin…) chèn bản ghi vào `public.notifications`.
   - Header ở mọi trang ([accountMenu.ts](file:///D:/EasyInternshipp/frontend/src/core/layout/accountMenu.ts)) đăng ký kênh `supabase.channel('user-notifications:<uid>')` để bật badge chuông ngay lập tức.
   - Trang nhắn tin ([messages/api.ts](file:///D:/EasyInternshipp/frontend/src/modules/messages/api.ts)) đăng ký `supabase.channel('conversation:<id>')` để nhận tin nhắn và cập nhật thẻ lịch phỏng vấn theo thời gian thực.
2. **Email tự động qua Resend (`pg_net` + Vault):**
   - Trigger `notifications_email_hook` trên `public.notifications` (trừ loại `system`) gọi `private.call_edge_function('notify-email', { notification_id })` qua `pg_net` với header `x-webhook-secret` lấy từ Vault.
   - Edge Function `notify-email` tải lại thông báo bằng `service_role`, kiểm tra `notification_preferences` của người nhận, rồi gọi Resend gửi email.
3. **Các Cron Job định kỳ (`pg_cron`):**
   - `ei-expire-jobs` (`*/15 * * * *`): tự đóng các tin hết `deadline`.
   - `ei-expire-offers` (`*/15 * * * *`): tự đánh dấu từ chối các Offer quá hạn `expires_at`.
   - `ei-sepay-reconcile` (`*/15 * * * *`): gọi `sepay-reconcile` đối soát giao dịch SePay.
   - `ei-job-alerts` (`0 1 * * *` UTC = 08:00 giờ VN): gọi `job-alerts` gửi email việc làm phù hợp.
   - `ei-refresh-analytics` (`0 19 * * *` UTC = 02:00 giờ VN): làm mới các materialized views trong `analytics.*`.
   - `ei-purge-notifications` (`0 20 * * 0` UTC = 03:00 Chủ nhật giờ VN): dọn thông báo đã đọc quá 180 ngày.
   - `ei-sepay-payload-retention` (`20 2 * * *`): xóa `payload` và `account_number` thô khỏi `private.sepay_transfers` sau 90 ngày nhưng giữ lại kết quả đối soát.

---

### 4.6. Luồng Đại học, Chứng nhận thực tập & Cộng đồng

- **Đại học (`university` / `university-portal` / `verify`):**
  - Cán bộ trường (`university_officer`) xác thực sinh viên thuộc trường, duyệt tin tuyển dụng độc quyền (`university_id`), quản lý MoU với doanh nghiệp, tổ chức sự kiện & check-in/gian hàng, và chứng nhận báo cáo thực tập (`internship_reports`).
  - Báo cáo thực tập đã chứng nhận có mã kiểm chứng công khai; `/pages/verify/?code=` gọi RPC `verify_internship_certificate` và tạo mã QR bằng `qrcode` để in kèm giấy xác nhận.
- **Cộng đồng (`community`):**
  - Đọc feed qua `post_feed` (lọc mới nhất / nổi bật / hỏi đáp / review / tài liệu / đã lưu, tag, tìm kiếm), upload đính kèm lên `post-attachments`, bình luận (`comment_feed`), chỉ sinh viên từng được nhận thực tập (`hired`) mới được đăng bài review công ty.

---

## 5. Bộ lệnh vận hành thường dùng

```bash
# Phát triển & Build
npm run dev                  # Chạy Vite dev server tại http://127.0.0.1:5173
npm run build                # Kiểm tra TypeScript (strict) + build production ra frontend/dist/

# Kiểm thử
npm run test:db              # Chạy toàn bộ migration + test rule DB trên PGlite (offline, nhanh)
npm run test:functions       # Unit test logic Edge Functions (pure TS)
npm run test:e2e             # Chạy 8 kịch bản Playwright E2E (cần dev server + DB đã seed)
npm test                     # Smoke test tất cả trang trong design-manifest.json
npm run test:design          # Kiểm tra token màu, bo góc, không tràn ngang 390px
npm run test:buttons         # Click audit mọi nút thiết kế trên tất cả trang

# Supabase (Database & Edge Functions)
npm run db:new -- <tên>      # Tạo migration mới (không sửa migration đã push)
npm run db:migrations        # So sánh migration local vs remote
npm run db:push              # Đẩy migration lên project Supabase đã link
npm run db:types             # Sinh lại frontend/src/core/database.types.ts
npm run db:seed              # Tạo dữ liệu demo (yêu cầu SUPABASE_SERVICE_ROLE_KEY)
```
