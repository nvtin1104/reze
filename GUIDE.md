# Hướng dẫn cấu hình bot cá nhân

Bot Telegram riêng chạy trên Cloudflare Worker, có trang quản trị tại
**https://reze.likecactus.com** và nối với app trên máy.

- Chỉ duy nhất tài khoản của bạn (`OWNER_CHAT_ID`) dùng được bot (chế độ trợ lý cá nhân độc quyền).
- Mọi người lạ hoặc nhóm đều bị bỏ qua hoàn toàn (không lưu tin, không tải tệp, không gọi AI).
- Mọi lệnh bên dưới chạy trong thư mục `worker/`.

## Hai chế độ khởi tạo

Cấu hình đọc từ **env (secret) trước, thiếu thì đọc từ D1**. Lần đầu mở trang web bạn chọn chế độ:

- **Không rành kỹ thuật (non-IT):** chỉ cần deploy Worker rồi mở trang web. Wizard 5 bước, lưu từng bước: tạo mật khẩu admin → dán `BOT_TOKEN` → Worker tự đăng ký webhook → gửi `/start` cho bot để liên kết owner → cá nhân hóa. Không cần đặt secret nào. Bước deploy: `pnpm install`, tạo D1/R2, `pnpm db:remote`, `pnpm run deploy` (đã gồm build web).
- **IT:** làm theo toàn bộ hướng dẫn dưới đây (4 secret, `pnpm bot:connect`). Có thể đặt `SETUP_MODE=it`. Trang web **chỉ kiểm tra** những gì đã khởi tạo (D1, R2, AI, token, webhook, owner, cron).

Nên mở trang web ngay sau khi deploy ở chế độ non-IT: ai tạo mật khẩu admin trước sẽ là chủ.

## Tính năng bot

| Lệnh | Việc |
|---|---|
| `/note Tiêu đề \| nội dung` | Tạo ghi chú. Gửi kèm ảnh/file (hoặc reply vào ảnh) để đính kèm |
| `/todo Gọi khách mai 9h` | Tạo việc, hẹn giờ ("30p nữa", "25/12 14:30", "chiều nay 5h") - bot nhắn lại đúng giờ (cron mỗi phút) |
| `/checknote [từ khóa \| số]` | Xem/tìm ghi chú |
| `/checktodo [today \| all \| done]` | Danh sách việc, nút Xong / +1h / Xóa |

Tin nhắn thường → AI trả lời; voice → chuyển thành chữ (Whisper). Mỗi tác vụ dùng model riêng (chat, ảnh, âm thanh, tách giờ, embedding) và chỉnh được ở **Cài đặt → Model AI**. RAG (AI tham khảo ghi chú) bật ở **Tính năng**.

## Các giá trị cần có (chế độ IT)

| Tên | Là gì | Lấy ở đâu |
|---|---|---|
| `BOT_TOKEN` | Token của bot | @BotFather, lệnh `/newbot` |
| `OWNER_CHAT_ID` | ID Telegram của bạn | Nhắn bất kỳ cho @userinfobot, lấy số ở dòng **Id** |
| `ADMIN_TOKEN` | Mã đăng nhập trang quản trị, cũng là `bot_token` của app | Chuỗi ngẫu nhiên dài (lệnh tạo ở dưới) |
| `WEBHOOK_SECRET` | Để Telegram chứng minh tin đến từ nó | Chuỗi ngẫu nhiên, chỉ gồm `A-Z a-z 0-9 _ -` |

Tạo một chuỗi ngẫu nhiên 40 ký tự trong PowerShell:

```powershell
-join ((48..57)+(65..90)+(97..122) | Get-Random -Count 40 | % {[char]$_})
```

Cloudflare không cho xem lại secret sau khi đặt, nên hãy lưu `ADMIN_TOKEN` vào trình quản lý mật khẩu.

## 1. Tạo bot Telegram

1. Mở @BotFather, gửi `/newbot`.
2. Đặt tên hiển thị, rồi đặt username (phải kết thúc bằng `bot`, ví dụ `reze_personal_bot`).
3. BotFather trả về token dạng `123456789:AA…`. Đó là `BOT_TOKEN`. Không gửi token cho ai.

## 2. Chạy trên máy (tuỳ chọn)

Tạo file `worker/.dev.vars` (đã có trong `.gitignore`):

```
BOT_TOKEN=<token từ BotFather>
OWNER_CHAT_ID=<ID Telegram của bạn>
ADMIN_TOKEN=<chuỗi ngẫu nhiên 1>
WEBHOOK_SECRET=<chuỗi ngẫu nhiên 2>
```

Rồi chạy:

```powershell
pnpm install
pnpm db:local
pnpm dev
```

Mở http://localhost:8787 và đăng nhập bằng `ADMIN_TOKEN` trong `.dev.vars`.

> Telegram không gửi tin về máy bạn, nên khi chạy local chỉ thử được trang quản trị và việc gửi
> tin/tệp ra Telegram. Workers AI luôn chạy trên Cloudflare (có thể tính phí) kể cả khi chạy local.

## 3. Đưa lên Cloudflare

Lần đầu:

```powershell
pnpm wrangler login
pnpm wrangler d1 create reze-bot            # dán database_id in ra vào wrangler.toml
pnpm wrangler r2 bucket create reze-bot-files
pnpm exec wrangler vectorize create reze-rag --dimensions=1024 --metric=cosine
pnpm db:remote
pnpm wrangler secret put OWNER_CHAT_ID
pnpm wrangler secret put ADMIN_TOKEN
pnpm run deploy
```

- Dùng `pnpm run deploy`, **không phải** `pnpm deploy` (lệnh có sẵn của pnpm, làm việc khác).
- Domain chính `reze.likecactus.com` được gắn tự động khi deploy nhờ mục `routes` trong
  `wrangler.toml` (zone `likecactus.com` phải nằm cùng tài khoản Cloudflare). Khi đã có domain,
  địa chỉ `reze-bot.<tài-khoản>.workers.dev` bị tắt; muốn giữ thì thêm `workers_dev = true` vào
  `wrangler.toml`.

Mỗi lần cập nhật code có migration mới trong `migrations/`: chạy `pnpm db:remote` **trước** `pnpm run deploy`.
Lệnh này chỉ áp các migration chưa chạy, không mất dữ liệu.

## 4. Nối Worker với bot (token + webhook)

```powershell
pnpm bot:connect
```

Lệnh này:

1. Hỏi `BOT_TOKEN` (ô nhập bị ẩn) và kiểm tra với Telegram.
2. Đặt `BOT_TOKEN` và một `WEBHOOK_SECRET` ngẫu nhiên mới lên Cloudflare.
3. Đăng ký webhook `https://reze.likecactus.com/tg/<WEBHOOK_SECRET>`.

Không cần deploy lại. Dùng cùng lệnh này khi **đổi sang bot khác**: lịch sử, `OWNER_CHAT_ID`
và mã đăng nhập đều giữ nguyên. Xoá bot cũ bằng `/deletebot` trong @BotFather sau khi bot mới chạy.

<details>
<summary>Làm thủ công thay cho <code>pnpm bot:connect</code></summary>

```powershell
pnpm wrangler secret put BOT_TOKEN
pnpm wrangler secret put WEBHOOK_SECRET
curl.exe "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook" -d "url=https://reze.likecactus.com/tg/<WEBHOOK_SECRET>" -d "secret_token=<WEBHOOK_SECRET>"
```

Kết quả đúng: `{"ok":true,"result":true,"description":"Webhook was set"}`.
</details>

## 5. Kiểm tra

1. Mở https://reze.likecactus.com, đăng nhập bằng `ADMIN_TOKEN`.
2. Vào **Cài đặt → Kết nối Telegram**: Bot hiện `@tên-bot`, `OWNER_CHAT_ID` "Đã đặt",
   Webhook "Hoạt động", không có lỗi gần nhất.
3. Nhắn "xin chào" cho bot trên Telegram: bot trả lời bằng AI, tin hiện ở tab **Hội thoại**.
4. Gửi một ảnh cho bot: ảnh hiện ở tab **Tệp**.
5. Gửi tin từ ô cuối tab **Hội thoại**, hoặc kéo tệp vào tab **Tệp**: tin/tệp đến Telegram của bạn.

Nếu bot không trả lời, xem log trực tiếp trong lúc nhắn tin:

```powershell
pnpm wrangler tail
```

## 6. Nối với app ailan trên máy

Thêm vào `settings.toml` của app rồi khởi động lại app:

```toml
bot_url = "https://reze.likecactus.com"
bot_token = "<ADMIN_TOKEN>"
```

Tin bạn nhắn cho bot hiện thành thông báo trên island; kéo tệp vào island hoặc cửa sổ hub để gửi
về Telegram (tối đa 50 MB).

## Đổi mã đăng nhập

```powershell
pnpm wrangler secret put ADMIN_TOKEN
```

Nhập mã mới, rồi đăng nhập lại trên trang và cập nhật `bot_token` trong `settings.toml` của app.

## Xoá bot

Không hoàn tác được. Nên sao lưu trước:

```powershell
pnpm wrangler d1 export reze-bot --remote --output backup.sql
```

- Chỉ xoá bot Telegram: `/deletebot` trong @BotFather.
- Xoá Worker (gỡ luôn domain, secret): `pnpm wrangler delete`
- Xoá database: `pnpm wrangler d1 delete reze-bot`
- Xoá bucket: làm trống `reze-bot-files` trong Cloudflare Dashboard → R2, rồi
  `pnpm wrangler r2 bucket delete reze-bot-files`

Tài khoản Cloudflare này còn tài nguyên `honey-shop-*` không liên quan: chọn đúng tên `reze-bot` khi xoá.
