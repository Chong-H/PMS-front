# PassEPEE 主构建与发布指南

日常发布使用本页的一键入口，无需逐次拼接构建、签名和上传命令。`build-codex.md`、`build-kiro.md` 及旧版本目录内的发布脚本都是历史记录，不作为当前操作入口；版本、文件名或流程不一致时，以本页和 `scripts/release.py` 为准。

## 一键发布

在项目根目录的 PowerShell 中运行：

```powershell
Set-Location 'C:\WorkSpace\Vscode\PMS2\PMS-front'
pnpm release --version 2.4.2 --publish
```

`2.4.2` 是下一次发布的示例版本，按实际需要替换。脚本同步版本元数据，前端构建一次，再依次生成 Windows 与 Android 安装包、签署并检查 APK，最后直接上传到内网 AList。无需每个平台重复构建前端，也无需逐步确认。

| 目的 | 命令 |
| --- | --- |
| 检查环境与计划，不改版本、不构建、不上传 | `pnpm release --check` |
| 使用配置中的当前版本，只在本机构建和签名 | `pnpm release` |
| 指定新版本并完成构建、签名、上传 | `pnpm release --version 2.4.2 --publish` |
| 继续上次流程，复用同版本、同源码且产物未变的成功阶段 | `pnpm release --resume --publish` |
| 只构建 Android；需要上传时追加 `--publish` | `pnpm release --platform android` |
| 只构建 Windows；需要上传时追加 `--publish` | `pnpm release --platform windows` |
| 只检查并上传当前版本已有安装包，不重新构建 | `pnpm release --upload-only --publish` |

默认构建两个平台。没有 `--publish` 就不上传。`--resume` 仅复用同版本、同源码且产物未变的成功阶段；源码变化后自动重新构建。只处理网络上传失败时，优先使用 `--upload-only --publish`。

## 本机配置与输出

- Android 签名沿用仓库根目录 `release.keystore`，别名 `pmsapp`；口令读取本机私有配置 `C:\WorkSpace\Android\安卓keystore.md`。
- AList 默认读取仓库根目录 `download_backgrounds.py` 的现有配置，内网服务地址为 `http://192.168.10.1:5244`。
- 环境变量可沿用已有配置：签名使用 `PASSEPEE_RELEASE_STORE_PASS`、`PASSEPEE_RELEASE_KEY_PASS`；AList 使用 `PASSEPEE_ALIST_USER`、`PASSEPEE_ALIST_PASS`。实际口令不写入仓库、发布说明或日志。

最终文件位于 `artifacts/releases/<版本>/`：

| 文件 | 内容 |
| --- | --- |
| `PassEPEE_密码管理_<版本>_安卓.apk` | 已签名的 Android 四架构通用包 |
| `PassEPEE_<版本>_x64-setup.exe` | Windows x64 EXE 安装包 |
| `PassEPEE_<版本>_x64_en-US.msi` | Windows x64 MSI 安装包 |
| `release-state.json` | 本轮成功阶段与继续执行记录 |
| `logs/<阶段>.log` | 分阶段构建、签名和发布日志 |

Android 包含 `arm64-v8a`、`armeabi-v7a`、`x86`、`x86_64`。Windows 安装包当前没有 Authenticode 代码签名，Android keystore 仅用于 APK。

AList 目录为 `/NVMe硬盘/PassEPEE/<版本>版本`，补丁号为零时沿用短目录名，例如 `2.4.0 → 2.4版本`，`2.4.2 → 2.4.2版本`。默认直接上传到版本目录，允许覆盖同名文件；检查每次上传的退出码与 HTTP 状态，全部成功后再告知下载。暂存目录、整包回读和 SHA-256 清单按需使用。

## 首次安装工具

Windows x64 需要 Node.js 22、pnpm 10、Python 3（含 `requests`）、Rust MSVC 工具链。

- Windows 构建：Visual Studio C++ Build Tools 的“使用 C++ 的桌面开发”工作负载、WebView2 Runtime；MSI 还需要 VBScript 可选功能。
- Android 构建：JDK 17，SDK Platform 36、Build-Tools 36.0.0、Platform-Tools、Command-line Tools，以及 NDK 26.1.10909125。
- 本机 JDK：`C:\CodingApps\Java\OpenJdk`；Android SDK：`%LOCALAPPDATA%\Android\Sdk`。曾遇到 JBR 25 导致 Gradle 配置失败，沿用 JDK 17。

首次准备工作区或依赖锁文件变更后安装依赖：

```powershell
pnpm install --frozen-lockfile
python -m pip install requests
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
pnpm release --check
```

工具已经安装时无需重复执行。保留 `node_modules`、pnpm store、`src-tauri/target`、Gradle 缓存和构建输出，复用增量编译结果。环境细节可查 [Tauri 环境说明](https://v2.tauri.app/start/prerequisites/)。

## 版本与升级身份

`--version` 同步 `package.json`、`package-lock.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 和 `src-tauri/Cargo.lock` 中的应用版本。`pnpm-lock.yaml` 没有根应用版本字段。Android `app/tauri.properties` 由 Tauri 自动生成，不手写；`versionCode = major × 1000000 + minor × 1000 + patch`，如 `2.4.2 → 2004002`。

以下身份保持不变：

- 应用 ID：`com.pc.pmsdev`。
- Android 发布证书 SHA-256：`ba986121802b1519fb01624041cc35c0138feede23892432f84875cbabe36e68`。
- Windows MSI upgradeCode：`36d13464-c298-5e70-b585-6d86a7de2c5f`。

## 故障处理与日常调试

| 情况 | 处理方式 |
| --- | --- |
| 工具、私有配置缺失 | 先运行 `pnpm release --check`，按输出补齐对应项 |
| 构建中断，源码未改 | `pnpm release --resume`；需要上传时加 `--publish` |
| 仅上传失败，本地产物有效 | `pnpm release --upload-only --publish` |
| APK 已生成，只需检查签名问题 | 保留本轮 unsigned APK，修正签名配置后继续；不清构建缓存 |
| Windows 与 Android 等待 Cargo 锁 | 按脚本顺序运行，避免同时启动两套原生构建 |
| WiX `light.exe` 无法启动或 MSI 失败 | 检查构建会话执行权限与 VBScript 可选功能 |
| Gradle 配置或 Java 错误 | 检查 `JAVA_HOME`，使用 JDK 17 |
| 修改 NDK、链接参数或原生依赖 | 额外检查四 ABI 的 ELF / RELRO 16 KB 对齐及 `zipalign -c -P 16 4` |

`--check` 只读检查环境、版本与私有配置并输出计划，不写状态、不构建、不上传。追加 `--publish` 时还会只读联网检查 AList；普通 `--check` 不联网上传。构建失败时先查看对应 `logs/<阶段>.log`，不要为了重试删除所有缓存。

只改界面运行 `pnpm dev`；检查 Windows 原生功能运行 `pnpm exec tauri dev`。ARM64 Android 调试可用：

```powershell
pnpm exec tauri android build --apk --debug --target aarch64
```

debug 应用 ID 带 `.debug` 后缀，签名和数据空间与正式版不同，不用作正式版覆盖升级包。调试无需打包上传全套安装包。

## 手动排查入口

脚本是日常入口；以下命令只用于定位单个构建阶段的问题：

```powershell
pnpm build
pnpm exec tauri build --ci
pnpm exec tauri android build --apk --ci
```

这三条独立命令会按 Tauri 默认钩子重复构建前端，不应再作为整套发布流程逐条运行。脚本通过本轮覆盖配置关闭重复钩子，复用刚生成的 `dist`。

Windows 原始安装包在 `src-tauri/target/release/bundle/nsis/` 和 `bundle/msi/`；Android unsigned APK 在 `src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk`。手动签名使用 SDK `apksigner`，签名后核对证书、包名、版本与 ABI；不要新建发布密钥。AGP 已处理 ZIP 对齐，若手动对齐则先对齐再签名。

需要 Web 静态包时，把本轮 `dist` 的内容压为 ZIP，根目录直接包含 `index.html`，无需再次构建。旧 `artifacts/releases/2.4.0/` 内的校验、manifest 和发布脚本固定了旧版本、文件名与测试计数，不复制旧报告充当本轮结果，也不再用这些脚本日常发布。
