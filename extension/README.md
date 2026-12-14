# Tiện ích Web-to-MCP Studio (v0.3.0)

Tiện ích trình duyệt riêng của project; không cần `npm install` hay build riêng cho thư mục `extension/`.

## Tính năng chính

1. **Kết nối AI điều khiển web (`Điều khiển AI`)**:
   - Bật **Tự kết nối AI** hoặc bấm **Kết nối ngay** để AI client điều khiển tab hiện tại qua MCP Studio.
   - Chọn chế độ thao tác: **Tự nhiên** (di chuột, gõ phím như người dùng) hoặc **Nhanh** (không độ trễ, hỗ trợ `studio_batch`).
   - Hỗ trợ `click`, `hover`, `fill`, `select`, `press` (kèm tổ hợp phím), `scroll`, `wait`, Shadow DOM (`>>>`) và kiểm tra layout `studio_ui_inspect`.
2. **Nhúng JS/CSS tùy chỉnh giao diện Web (`Giao diện JS/CSS`)**:
   - Bảo AI sửa lại giao diện website đẹp và gọn hơn (`studio_ui_inspect` → `studio_ui_apply`), hoặc tự thêm CSS/JS trong popup / **Trình quản lý đầy đủ** (`manager.html`).
   - Tự động áp dụng lại khi tải lại trang theo từng domain/pattern (`example.com`, `*.example.com`, `*`).
   - **Bật / Tắt** tức thì từng mod trên tab.
   - **Import / Export** file `.web-mcp-mods.json` (hoặc `.css` / `.js` trực tiếp) để chia sẻ cho người dùng khác nhúng vào trình duyệt của họ.

## Cài đặt / Cập nhật

1. Chrome: `chrome://extensions` · Edge: `edge://extensions`.
2. Bật **Developer mode / Chế độ dành cho nhà phát triển**.
3. Bấm **Load unpacked / Tải tiện ích đã giải nén** và chọn thư mục `extension/` (hoặc bấm **Reload** sau khi kéo code mới).
