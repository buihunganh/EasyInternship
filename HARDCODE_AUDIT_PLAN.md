# Kế hoạch: rà soát hardcode theo từng vai trò

> Trạng thái: **lượt 1 xong (2026-12-07)**: đã bỏ các mục ở mục 3, `npm run test:hardcode` chạy sạch cho cả 5 vai trò.
> Các mục ở mục 4 còn chờ làm hoặc chờ quyết định.

## 1. Thế nào là "hardcode không còn giá trị"

| Loại | Ví dụ | Xử lý |
|---|---|---|
| Nút/link không có tính năng thật | nút rơi vào toast "Tính năng này đang được phát triển.", link `href="#"` mở hộp "Đang phát triển" | Bỏ, hoặc nối vào tính năng thật |
| Nội dung mẫu của bản design | tên người/công ty mẫu, số liệu mẫu, bản đồ mẫu, mã tin "TN-2024-FE" | Bỏ khỏi HTML (đừng để JS xóa lúc chạy) |
| Khối luôn bị JS ẩn hoặc xóa | thẻ "Cẩm nang & Công cụ thi tuyển", link "Tất cả" không có trang đích | Bỏ khỏi HTML và bỏ luôn dòng code ẩn nó |
| Danh sách cứng lẽ ra lấy từ DB | 5 mã trường trong bộ lọc "ĐHQG & Bách Khoa" | Lấy từ DB, hoặc bỏ |
| Script/file chết | script design bị module thay thế, ảnh không ai tham chiếu | Xóa file |
| Quy tắc nghiệp vụ nằm cứng ở frontend | ngưỡng quá hạn duyệt, mức "Phụ cấp > 8 triệu" | Giữ ở một chỗ duy nhất; chuyển vào `platform_settings` nếu admin cần chỉnh |

**Không** tính là hardcode thừa: dữ liệu seed thật (tài khoản "Nguyễn Minh Thư", công ty TechNova), template HTML mà module clone ra để render danh sách, nhãn tiếng Việt của UI.

## 2. Cách rà một lượt

1. `npm run dev`, rồi `npm run test:hardcode` (`frontend/tests/hardcode-audit.mjs`): mở từng trang theo vai trò khách, sinh viên, nhà tuyển dụng, cán bộ trường, admin (tài khoản demo, chỉ đọc, không bấm). Script liệt kê nút/link chết và chữ mẫu của design, ghi `test-results/hardcode-audit.json`, và trả mã 1 nếu còn mục nào.
2. Đi tay theo checklist từng vai trò ở mục 5: những gì script không thấy được (hằng số nghiệp vụ, khối chỉ hiện trong một trạng thái).
3. Grep nhanh:
   - `grep -rn "hidden = true\|\.remove();" frontend/src/modules`: tìm code đang dọn nội dung design lúc chạy, nên dọn tận gốc trong HTML.
   - `grep -rnE "'(HCMUT|HUST|UIT)'|@[a-z.-]+\.(vn|io)'" frontend/src`: mã/email cứng.
   - Ảnh không tham chiếu: với mỗi file trong `frontend/public/assets/images/`, grep tên file trong `frontend/index.html`, `frontend/pages`, `frontend/src`, `backend/scripts`.
4. Sau khi bỏ: `npm run build`, `npm test`, `npm run test:design`, `AUDIT_PAGE=<slug> npm run test:buttons` cho trang vừa sửa, và `npm run test:hardcode`.

## 3. Đã bỏ trong lượt 1

| Vai trò | Trang | Đã bỏ | Lý do |
|---|---|---|---|
| Tất cả | Trang chủ | Bộ lọc nhanh "ĐHQG & Bách Khoa" (5 mã trường viết cứng) | Tên sai (DUT không thuộc ĐHQG, thiếu UET), danh sách cố định, vô dụng với sinh viên trường khác |
| Tất cả | Trang chủ | Thẻ "Cẩm nang & Công cụ thi tuyển" + code ẩn nó | Luôn bị ẩn, không có tính năng phía sau |
| Tất cả | Trang chủ | Link "Tất cả" ở "Doanh nghiệp nổi bật" + code ẩn nó | Không có trang danh bạ doanh nghiệp |
| Tất cả | Trang trường | Link "Xem việc làm →" ở "Doanh nghiệp đối tác" | Dẫn về trang chủ không lọc gì, gây hiểu nhầm |
| Tất cả | 7 trang (community, cv-builder, employer, login, post-job, register, university) | Footer marketing tĩnh trong HTML, `public/footer-template.html`, `scripts/inject-footer.mjs` | `siteFooter.ts` luôn thay footer lúc chạy; script inject từng chép đè footer admin |
| Khách | Đăng nhập, đăng ký | `design/login-0.js`, `design/register-0.js` | Ẩn/hiện mật khẩu và chọn vai trò đã do `authForms.ts` xử lý |
| Nhà tuyển dụng | Ứng viên, đăng tin | `design/candidates-0.js` (có cả đoạn giả "Đang chuẩn bị thư…"), `design/post-job-0.js` (bộ đếm "/100" sai, thật là 200) | `pipeline.ts` / `posting.ts` đã `bind()` các nút đó |
| Khách | Đăng nhập | Dấu placeholder trên link "Quên mật khẩu?" | Link mở hộp đặt lại mật khẩu, không phải link chết |
| Sinh viên, nhà tuyển dụng | Tin nhắn | Ảnh chân dung mẫu của design làm ảnh đại diện mặc định (`messages.ts`) | Người chưa có ảnh hiện chân dung người lạ; nay dùng chữ viết tắt tên |
| — | — | 3 ảnh không ai tham chiếu (`1bc9a9c322747c42.png` bản đồ HCMUT, `3be818bf9b9a5cf8.png` logo mẫu, `54fe20fcfe7f0a9d.png` ảnh mentor mẫu) | File chết |

## 4. Còn lại: việc cần làm hoặc chờ quyết định

| # | Vai trò | Chỗ | Hiện trạng | Đề xuất | Trạng thái |
|---|---|---|---|---|---|
| R1 | Tất cả | `<header>` tĩnh trong HTML của mọi trang (trừ login, register, admin) | Header mẫu (avatar, tên mẫu) bị `siteHeader.ts` thay lúc chạy | Thay bằng `<header></header>` rỗng; kiểm tra lại layout | Chờ làm |
| R2 | Sinh viên, nhà tuyển dụng | Tin nhắn (`messages.ts` khoảng dòng 45–70) | JS xóa lúc chạy: tỉ lệ phản hồi HR "98%", số đếm ở tab, tab "Phỏng vấn", footer "Đang tìm thực tập", chấm online cố định, mã tin "TN-2024-FE" | Bỏ thẳng trong `pages/messages/index.html`, rồi bỏ các dòng dọn dẹp | Chờ làm |
| R3 | Nhà tuyển dụng | Ứng viên (`pipeline.ts:95`) | HTML chọn sẵn bộ lọc mẫu (match > 90%, ĐH Bách Khoa, Năm 4), JS reset lúc chạy | Bỏ thuộc tính `selected` trong HTML, bỏ dòng reset | Chờ làm |
| R4 | Tất cả | Chi tiết việc làm (`jobDetail.ts:192`) | Khung bản đồ xám mẫu luôn bị ẩn | Bỏ khỏi HTML | Chờ làm |
| R5 | Tất cả | Trang chủ, khối "Nhận tin việc làm mới" (`jobSearch.ts:314`) | Ô email mẫu luôn bị ẩn | Bỏ ô email khỏi HTML | Chờ làm |
| R6 | Tất cả | Trang chủ, bộ lọc nhanh | Ngưỡng cứng: "Tuyển gấp" = hạn < 7 ngày (trong `search_jobs`), "Phụ cấp > 8 triệu" (`jobSearch.ts:129`) | Giữ (quy tắc sản phẩm), ghi rõ trong README module jobs | Chờ quyết định |
| R7 | Tất cả | Trang chủ, trạng thái rỗng (`jobSearch.ts:283`) | Gợi ý cứng "Frontend", "Marketing", "Data" | Giữ, hoặc lấy kỹ năng/ngành có nhiều tin nhất | Chờ quyết định |
| R8 | Nhà tuyển dụng | Đăng tin (`posting.ts:27`) | Bảng cứng phòng ban → ngành (`departmentIndustry`) | Giữ nếu danh sách phòng ban cố định; nếu không thì cho chọn ngành trực tiếp | Chờ quyết định |
| R9 | Khách, sinh viên | Trang trường (`university.ts`) | Không có `?id` thì mặc định HCMUT (`HCMUT_DOMAIN`); ảnh bìa khuôn viên chỉ của HCMUT | Bỏ mặc định HCMUT: không có `?id` thì hiện danh sách trường hoặc trường của chính người dùng; thêm cột ảnh bìa nếu cần | Chờ quyết định |
| R10 | Admin | Tổng quan (`overview.ts:13`, `admin.ts:243`) | Ngưỡng quá hạn (tin 60 phút, báo cáo 24 giờ, doanh nghiệp/cán bộ 48 giờ) viết cứng, lặp ở 2 chỗ | Dùng một hằng số chung; chuyển vào `platform_settings` nếu admin cần chỉnh | Chờ quyết định |
| R11 | Tất cả | `siteFooter.ts` | Selector dọn footer cũ (`footer.internships-footer`, `itviec-footer`) không còn markup nào khớp | Rút gọn selector | Chờ làm |
| R12 | Dữ liệu | Tài khoản demo | Lẫn domain `@demo.internship.site` và `@demo.internships.io` (vd. cán bộ UIT) | Chuyển hết về một domain trong dữ liệu dev | Chờ làm |
| R13 | Cấu hình | `backend/supabase/config.toml` | `enable_confirmations = false` nhưng project dev đang bật xác nhận email | Đồng bộ một phía (dashboard hoặc config) | Chờ quyết định |

## 5. Checklist rà theo từng vai trò

Mỗi vai trò: đăng nhập bằng tài khoản demo (mật khẩu `Demo@2026`), mở lần lượt các trang dưới đây, rồi với mỗi trang hỏi:
(a) có nút/link nào không làm gì thật không; (b) có chữ/số/hình nào không đến từ dữ liệu thật không; (c) có khối nào luôn trống hoặc luôn bị ẩn không; (d) có danh sách hoặc ngưỡng nào viết cứng mà lẽ ra lấy từ DB hoặc cấu hình không.

### Khách (chưa đăng nhập)
Trang chủ (bộ lọc nhanh, khối "Nhận tin việc làm mới", cột phải), chi tiết việc làm, trang công ty (5 tab), trang trường, Cộng đồng, đăng nhập, đăng ký (3 vai trò), đặt lại mật khẩu, xác minh chứng nhận, CV công khai, Về chúng tôi / Trợ giúp / Điều khoản / Quyền riêng tư, footer (chỉ có link dành cho khách).
Mục còn mở: R1, R4, R5, R6, R7, R9.

### Sinh viên (`student@demo.internship.site`)
Trang chủ (gợi ý "Phù hợp nhất với bạn", side-panel sự kiện), hồ sơ, tạo CV (mẫu, PDF), đơn ứng tuyển (thông báo việc làm, báo cáo thực tập), tin nhắn, thông báo, Cộng đồng, trang công ty, trang trường (đăng ký sự kiện).
Mục còn mở: R1, R2, R4, R5, R7.

### Nhà tuyển dụng (`employer@demo.internship.site`)
Tổng quan tuyển dụng (tìm kiếm tài năng, gói đăng tin), đăng tin (địa điểm, phòng ban), quản lý ứng viên (bộ lọc, Kanban, ngăn chi tiết, offer), hồ sơ doanh nghiệp (thành viên, giấy tờ), tin nhắn, trang công ty của mình.
Mục còn mở: R1, R2, R3, R8.

### Cán bộ trường (`officer@demo.internship.site`)
Cổng nhà trường (8 tab, gồm "Hồ sơ trường"), trang trường công khai (khoa, cơ sở, bản đồ, sự kiện), thông báo, trang chủ.
Mục còn mở: R1, R9.

### Admin (`admin@demo.internship.site`, đăng nhập ở `/pages/admin-login/`)
Tổng quan (thẻ KPI, "Cần xử lý trước", biểu đồ, nhật ký), các tab duyệt tin, doanh nghiệp, tài khoản, báo cáo, nhật ký, phân tích, cài đặt, gói đăng tin; footer admin.
Mục còn mở: R10.

## 6. Khi nào rà lại

- Sau mỗi lần nhập thêm HTML từ bản design, hoặc thêm trang mới: chạy `npm run test:hardcode`.
- Trước khi deploy production: đi lại checklist mục 5 cho cả 5 vai trò.
