# Rà soát ATS (trang Quản lý ứng viên `/pages/candidates/`)

> Bắt đầu 2026-12-07. Cách rà: đối chiếu nghiệp vụ ATS chuẩn (mục 1) với code (`modules/recruiting/pipeline.ts`,
> `candidateTable.ts`, `pages/candidates/index.html`), rồi chạy thử trên bộ dữ liệu 8 ứng viên đủ trạng thái
> (`frontend/tests/e2e/ats-fixture.mjs`: mới, đã xem CV, sàng lọc, phỏng vấn, offer, đã tuyển, bị loại, rút đơn; tin cần 2 người).
> Trạng thái mỗi lỗi: **Mở** → **Đã sửa** (kèm cách kiểm chứng).

## 1. Nghiệp vụ ATS dùng làm chuẩn

1. **Ba nhóm hồ sơ tách bạch:** *đang xét* (còn trong quy trình), *đã tuyển* (nhận offer), *đã loại* (bị từ chối, rút đơn, từ chối offer). Số "đang xét" không bao giờ gồm người đã tuyển.
2. **Một hồ sơ ở đúng một vòng**; vòng và trạng thái luôn khớp nhau (DB đồng bộ qua `ats_stage_sync`, `pipeline_stage_rules`). Đếm theo **loại vòng** (`kind`: new, screening, interview, offer, hired), không theo tên vòng (nhà tuyển dụng đổi tên được).
3. **Bộ lọc lấy từ dữ liệu thật** của tập ứng viên (trường, kỹ năng trong CV đã nộp), chip "Đang lọc" phản ánh đúng lựa chọn và bấm × để bỏ.
4. **Chỉ tiêu (openings):** luôn thấy "đã tuyển x/y". Tuyển đủ thì đóng tin và báo kết quả cho người còn lại (Greenhouse tự đóng tin khi lấp chỉ tiêu cuối, còn ứng viên đang xét phải được từ chối hoặc chuyển tin bằng tay). Gửi thêm offer khi đã đủ chỉ tiêu phải được cảnh báo.
5. **Từ chối có lý do** (mẫu thống nhất để thống kê), có thông báo cho ứng viên; từ chối nhầm thì **khôi phục** được. Rút đơn / từ chối offer là quyết định của ứng viên nên không khôi phục hộ.
6. **Chỉ hiện thao tác hợp lệ với trạng thái:** hồ sơ đã tuyển / đã loại không còn xếp lịch phỏng vấn, gửi offer, chấm AI lại.
7. **Kanban chỉ chứa hồ sơ đang xét và đã tuyển**; hồ sơ đã loại xem ở danh sách riêng.
8. **Mở trang là thấy việc cần làm:** mặc định chọn tin có nhiều hồ sơ nhất, không phải tin trống.

Nguồn tham khảo: Workable (từ chối ứng viên), Greenhouse (đóng openings / đóng job), Welcome to the Jungle ATS, Recruitis.

## 2. Lỗi phát hiện

| # | Mức | Khu vực | Lỗi | Trạng thái |
|---|---|---|---|---|
| A1 | Cao | Bảng, tab | "Đang xét" đếm cả người đã tuyển (8 hồ sơ: Đang xét 6 gồm 1 đã tuyển; ảnh người dùng: Đang xét 6 = Đã tuyển 6) | Đã sửa |
| A2 | Cao | Bộ lọc | Dòng "Đang lọc" là 4 chip tĩnh của design (Match >90%, ĐH Bách Khoa & UIT, ReactJS, GPA > 3.2), không gắn với ô chọn, bấm × không làm gì | Đã sửa |
| A3 | Cao | Bộ lọc | Danh sách trường (5 trường) và kỹ năng (4 nhóm) viết cứng; lọc trường so chuỗi "ĐH Bách Khoa TP.HCM" với tên DB "Trường Đại học Bách khoa - ĐHQG TP.HCM" nên sai (2 SV HCMUT → ra 1); lọc kỹ năng so với tiêu đề/ngành thay vì kỹ năng trong CV (5 SV có React → ra 1) | Đã sửa |
| A4 | Cao | Mở trang | Không có `?job=` thì chọn tin đang tuyển đầu tiên, có thể là tin 0 hồ sơ (TechNova: mở "Marketing sản phẩm" trống); làm hỏng cả `hiring-loop.e2e` (khối KPI bị ẩn) | Đã sửa |
| A5 | Cao | Nghiệp vụ | Chỉ tiêu `openings` không dùng ở đâu trong ATS: không hiện "đã tuyển x/y", gửi offer vượt chỉ tiêu không cảnh báo, tuyển đủ tin vẫn mở và người còn lại vẫn "đang xét" (TechNova "Data Analyst Intern": cần 1, đã tuyển 1, vẫn còn 1 người phỏng vấn) | Đã sửa |
| A6 | TB | KPI | Thẻ KPI đếm cả hồ sơ đã loại và tìm vòng theo tên ("Phỏng vấn", "Offer"); đổi tên vòng là sai số; "Đã gửi thư mời" đếm theo cột chứ không theo offer đang chờ | Đã sửa |
| A7 | TB | Kanban | Hồ sơ bị loại / rút đơn vẫn nằm trong cột vòng cũ (SV rút đơn nằm đầu cột "Ứng tuyển mới"), làm rối bảng | Đã sửa |
| A8 | TB | Ngăn chi tiết | Hồ sơ đã tuyển / bị loại / rút đơn / đang có offer vẫn hiện nút "Xếp lịch phỏng vấn" (bị khóa), hồ sơ đã đóng vẫn có "Đánh giá lại" AI | Đã sửa |
| A9 | TB | Nghiệp vụ | Từ chối là trạng thái cuối: lỡ tay từ chối thì không khôi phục được | Đã sửa |
| A10 | Thấp | Từ chối | Lý do từ chối chỉ có 4 mẫu và ô chữ tự do; chưa có thống kê theo lý do | Một phần: từ chối đơn lẻ dùng chung mẫu với từ chối hàng loạt; thống kê chưa làm |
| A11 | TB | Kanban | (phát sinh khi sửa A7) dòng "hồ sơ đã loại" chèn vào hàng flex của bảng, chèn ép cột cuối | Đã sửa |
| A12 | Cao | Nghiệp vụ | Chuyển vòng không kiểm tra trạng thái: kéo hồ sơ đã tuyển về "Ứng tuyển mới" (trạng thái vẫn "đã tuyển"), hoặc kéo hồ sơ mới vào cột "Đã tuyển" khi chưa có offer | Đã sửa |

## 3. Đã sửa

Kiểm chứng tự động: `node frontend/tests/e2e/ats-audit.e2e.mjs` (cũng nằm trong `npm run test:e2e`) chạy trên bộ dữ liệu 8 trạng thái và kiểm tra từng mục dưới đây. `employer-flow`, `hiring`, `hiring-loop`, button audit trang Ứng viên và `npm run test:db` (161 test) đều qua.

| # | Cách sửa |
|---|---|
| A1 | `isHired()` trong `candidateTable.ts`: tab "Đang xét" bỏ người đã tuyển (họ nằm ở tab vòng "Đã tuyển") |
| A2 | Chip "Đang lọc" sinh từ các ô chọn đang có giá trị (`renderActiveFilters`), × bỏ đúng bộ lọc đó; ẩn khi không lọc gì. Bỏ chip tĩnh và các `selected` sẵn của design |
| A3 | `fillFilterOptions`: danh sách trường lấy từ hồ sơ ứng viên của tin (lọc theo id trường), kỹ năng lấy từ CV đã nộp kèm số người (lọc đúng kỹ năng). Bỏ danh sách viết cứng trong HTML |
| A4 | `busiestJob()`: không có `?job=` thì mở tin đang tuyển / tạm dừng có nhiều hồ sơ nhất |
| A5 | Chip "Đã tuyển x/y" cạnh trạng thái tin; banner "Đã tuyển đủ" với nút "Đóng tin & gửi kết quả cho N ứng viên" (đóng tin, từ chối người còn lại với lý do mẫu "đã tuyển đủ người", không đụng offer đang chờ); form gửi offer cảnh báo khi vượt chỉ tiêu |
| A6 | KPI tính trên hồ sơ còn hiệu lực, theo loại vòng (`kind`), "Đã gửi thư mời" = offer đang chờ phản hồi; dòng phụ hiện "x đang xét · y đã tuyển" |
| A7 | Kanban bỏ hồ sơ đã loại; dòng dưới bảng "Xem N hồ sơ đã loại / rút đơn" mở tab "Đã loại" |
| A8 | Ẩn (không chỉ khóa) "Xếp lịch phỏng vấn" khi không còn xếp được; ẩn "Đánh giá lại" AI với hồ sơ đã tuyển / đã kết thúc; ẩn "Từ chối" với hồ sơ từ chối offer (trước đây bấm sẽ lỗi) |
| A9 | Migration `…07070000_recruiting_restore_application`: bị từ chối → `shortlisted` hợp lệ (xoá lý do cũ); nút "Khôi phục hồ sơ" trong ngăn chi tiết. Rút đơn / từ chối offer vẫn là trạng thái cuối |
| A11 | Dòng ghi chú đặt dưới hàng bảng + ngăn chi tiết |
| A12 | Migration `…07080000_recruiting_stage_move_rules`: hồ sơ đã kết thúc không chuyển vòng; cột "Đã tuyển" chỉ vào được khi nhận offer. UI ẩn "Chuyển vòng" cho thẻ đã kết thúc, hộp chuyển vòng không có cột "Đã tuyển" |

## 4. Còn để ngỏ

- A10: thống kê lý do từ chối (cần chuẩn hoá lý do thành danh mục).
- Thẻ KPI còn dòng xu hướng mẫu của design ("+24% so với tuần trước") bị CSS ẩn; nên bỏ khỏi HTML hoặc thay bằng số so sánh thật.
