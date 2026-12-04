# PassEPEE
## About this  project
This is the front end for PassEPEE.

构建和一键发布请看 [主构建与发布指南](BUILD.md)。

## 本地与远端数据模式

在 **设置 → 数据模式** 中选择账号库，切换时完成一次手势或系统验证；取消或失败会保留原模式，选择当前模式不会重复验证：

- **远端模式**：沿用服务器地址、后端鉴权及 AES 密钥配置，连接远端账号库。
- **纯本地模式**：无需服务器，账号的新增、查看、修改、删除、查询和 2FA 验证码都使用当前设备上的本地账号库。本地账号按当前 AES 密钥自动读取，无需另外打开、解锁或锁定账号库。本地与远端数据相互独立，切换不会自动迁移或上传账号。

软件无需注册账号或填写用户名。可在 **设置 → 安全验证 → 添加手势** 中启用手势解锁，连续两次绘制相同图案，至少连接 6 个不同的点。手机用手指滑动，电脑用鼠标按住拖动，也可使用方向键和空格选点。设置后，开屏和每次切换数据模式时都可用手势验证；不设置手势时沿用原有系统验证。

- **Android 安装版**：支持手势，或使用手机系统中已录入的指纹；指纹在 Android 系统设置中管理。
- **Windows 安装版**：支持手势，或使用 **Windows Hello** 原生窗口；可用的 PIN、人脸或指纹选项由 Windows 提供。
- **浏览器预览**：支持手势，不调用安装版的系统验证，也不提供新的 WebAuthn 录入入口。设置手势需要 HTTPS 或 localhost 等支持 Web Crypto 的安全环境。

验证通过前不加载账号页面或远端密钥。取消或暂时无法验证时保持锁定，界面提供重试和退出。未设置手势且系统尚未配置验证时沿用原版启动规则；已设置手势时不会因系统未配置验证而绕过手势。

手势仅用于当前设备的身份验证，独立于账号加密所用的 AES 密钥，也不会修改旧版账号库的原凭据。添加手势需要当前设备验证，修改或关闭需要重新通过已有手势或系统验证。手势以随机盐和 PBKDF2-SHA256 派生结果保存，不保存明文图案；连续输错 5 次后暂停手势尝试 30 秒，继续输错将延长等待。忘记手势时，可在手势窗口选择 **使用系统验证**，进入后重新设置。浏览器或未配置系统验证的设备须记住手势。

纯本地模式沿用 **设置 → AES 密钥** 中当前激活的密钥，加密新账号后落盘，不额外生成另一把库密钥。一个账号库可保存由不同 AES 密钥加密的条目；当前密钥不匹配的条目显示无法解密，选择对应原密钥即可读取，原密文始终保留。切换密钥不会自动重加密或覆盖账号。未配置 AES 密钥时仍可导入、导出新版加密备份，新增账号或读取对应条目需要激活密钥。

旧版 v1 / v2 账号库保留兼容转换。只有读取旧库失败时才显示转换入口，可能需要原 AES 密钥、主密码或旧凭据；正常账号读取不会自动弹出旧版验证。转换仅在成功解密后进行，保留账号；原凭据失败、密钥不匹配或文件损坏时不覆盖原库。

本地账号以加密形式保存在当前设备的 `localStorage`。新版 v3 按条目保留密文，可合并由不同 AES 密钥加密的账号，不需要先用同一密钥解开整个备份。原始 AES 密钥不会写入账号库备份文件。

Android 已关闭系统自动云备份及设备转移，备份由用户主动导出。桌面及浏览器中的本地存储仍受用户自己的操作系统、浏览器备份策略管理。浏览器使用本地模式需要 HTTPS 或 localhost 等支持 Web Crypto 的安全环境。

在 **设置 → 数据模式 → 账号库备份** 中点击 **导出加密备份** 保存 JSON 文件。导出保留已有密文，不要求当前 AES 密钥匹配全部条目，无需另设备份密码。备份不包含密钥，请另外保存对应的 AES 密钥；换设备读取账号仍需要它们。清除应用数据会删除本机配置与账号库，请定期导出备份。

账号库备份导入入口始终可见。选择不超过 20 MB 的 JSON 文件后点击 **导入账号库备份**，导入会合并账号并保留现有库。重复导入同一份新版备份会跳过重复条目。新版 v3 备份保留各条目的原密文和条目标识，可在没有对应密钥时先导入，之后选择原密钥读取。旧版 v1 / v2 备份需先使用原密钥或密码成功解密后合并，可填写 **旧备份密钥或密码（仅旧格式需要）**；它不是 AES 密钥列表的导入入口。

## 开屏动画教程

[盾牌撕裂绿色遮罩的开屏动画](docs/splash-animation/README.md)：包含分层蒙版、裂口几何、Vue 3 完整源码、启动接入、参数调整和排错方法。

## AList UI 资料访问教程

[AList 前端 UI 资料访问与使用教程](docs/alist-ui-access-guide.md) 包含网页访问、资料下载、API 和 WebDAV 示例，以及交给其它 AI 的使用说明。

## Android 闪退排查记录

[返回退出后重开闪退的原因与解决方案](docs/android-back-reopen-crash.md) 记录了触发条件、原生退出链路、修复实现和验证结果。

### Safty
the communication between front and end is encrypted with aes
the communication between database and back-end is encrypt with a simple function i written

### When issue the back-end code
after i finish the encrypt of communication between back-end and database with a more safe algorithm


## The following is about vue3

This template should help get you started developing with Vue 3 in Vite.

## Recommended IDE Setup

[VSCode](https://code.visualstudio.com/) + [Volar](https://marketplace.visualstudio.com/items?itemName=Vue.volar) (and disable Vetur).

## Type Support for `.vue` Imports in TS

TypeScript cannot handle type information for `.vue` imports by default, so we replace the `tsc` CLI with `vue-tsc` for type checking. In editors, we need [Volar](https://marketplace.visualstudio.com/items?itemName=Vue.volar) to make the TypeScript language service aware of `.vue` types.

## Customize configuration

See [Vite Configuration Reference](https://vite.dev/config/).

## Project Setup

```sh
npm install
```

### Compile and Hot-Reload for Development

```sh
npm run dev
```

### Type-Check, Compile and Minify for Production

```sh
npm run build
```

### Run Unit Tests with [Vitest](https://vitest.dev/)

```sh
npm run test:unit
```
