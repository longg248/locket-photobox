# Locket Photobox

Photobooth chạy trên trình duyệt: chụp ảnh (hoặc chọn ảnh), chọn khung, viết caption, rồi đăng thẳng lên tài khoản Locket của bạn.

Không có server trung gian. Toàn bộ xử lý ảnh chạy trên máy bạn; mật khẩu chỉ được gửi tới `api.locketcamera.com` (đúng như app chính thức) và session được lưu bằng `localStorage` của trình duyệt.

## Tính năng

- Đăng nhập bằng email/số điện thoại + mật khẩu Locket, tự refresh token.
- Dán `idToken` Firebase để dùng khi tài khoản không có mật khẩu (đăng nhập Google).
- Camera trước/sau qua `getUserMedia`, hoặc chọn ảnh từ máy.
- 6 khung (trắng, đen, vàng, film, vignette), 5 bộ lọc màu.
- Caption vẽ trực tiếp lên ảnh bằng font Anton.
- Xuất PNG về máy.
- Chọn người nhận từ danh sách bạn bè và đăng qua `postMomentV2`.
- API console để gọi thử bất kỳ endpoint nào của Locket.

## Chạy local

```bash
python -m http.server 8765 --directory .
# mở http://127.0.0.1:8765
```

Camera chỉ hoạt động trên `https://` hoặc `localhost`, nên đừng mở bằng `file://`.

## Lấy idToken (khi đăng nhập bằng Google)

Tài khoản tạo bằng Google thường không có mật khẩu, nên luồng email + mật khẩu sẽ bị server từ chối. Có thể lấy token bằng công cụ dòng lệnh đi kèm rồi dán vào ô "Tôi đăng nhập bằng Google":

```bash
python locket_cli.py login --phone "<email hoặc số>" --password "<mật khẩu>"
python locket_cli.py token
```

## Cấu trúc

```
index.html
css/styles.css
js/api.js     # login, refresh, upload Firebase Storage, gọi API Locket
js/app.js     # UI, canvas, camera, đăng bài
locket_cli.py # CLI cùng protocol (tuỳ chọn, dùng để lấy token)
```

## Cách hoạt động

1. `POST https://api.locketcamera.com/signInWithPhonePassword` → Firebase custom token.
2. Đổi custom token qua `identitytoolkit.googleapis.com` (kèm header `X-Android-Package` / `X-Android-Cert` để qua API key restriction).
3. Ảnh được đẩy lên Firebase Storage bucket `locket-img` tại đường dẫn `thumbnails/<uuid>`.
4. `POST /postMomentV2` với `thumbnail_url`, `caption`, `recipients`.

## Giới hạn

- Payload của `postMomentV2` được dựng lại từ việc phân tích APK Android; nếu Locket đổi schema, phần đăng bài có thể cần chỉnh. Log và API console hiển thị nguyên response để dễ sửa.
- Chưa hỗ trợ video, frame do người dùng tải lên, hay đăng nhiều ảnh một lần.
- Không liên kết với Locket. Dùng cho mục đích cá nhân, tuân thủ điều khoản của Locket.

## Lỗi `status 400` khi đăng nhập

`{"result":{"status":400}}` là server Locket từ chối cặp định danh/mật khẩu (HTTP vẫn trả 200). Nguyên nhân thường gặp:

- Tài khoản tạo bằng Google chưa có mật khẩu Locket. Cách sửa: mở app chính thức → phần tài khoản → thêm email và đặt mật khẩu, sau đó đăng nhập lại ở đây bằng email đó.
- Định danh không khớp: dùng đúng giá trị app yêu cầu (số điện thoại dạng `+84...` hoặc email đã liên kết).
- Tài khoản đã có mật khẩu nhưng gõ sai: dùng "quên mật khẩu" trong app chính thức.

Thông báo lỗi trên web có in kèm nguyên response của server để dễ đối chiếu.

## Đăng nhập bằng SMS (không cần mật khẩu)

Đây là cách elingo dùng. Locket có 2 endpoint:

- `POST /sendVerificationCode` với `{phone, operation:"sign_in", device_model, use_password_if_available:false}`
- `POST /checkVerificationCode` với `{phone, verification_code}`

`checkVerificationCode` gọi được trực tiếp từ trình duyệt, nhưng `sendVerificationCode` trả 502 cho mọi request có `Origin` (chặn CORS) — vì vậy phải gửi mã bằng CLI rồi nhập mã trên web:

```bash
python locket_cli.py sms --phone +84xxxxxxxxx --send
# nhận SMS, mở tab "SMS OTP" trên web, nhập số + mã -> đăng nhập
```

Nếu muốn gửi thẳng từ web thì cần một proxy nhỏ (Cloudflare Worker / Vercel function) — GitHub Pages không chạy được server.
