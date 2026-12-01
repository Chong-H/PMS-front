# PassEPEE 安装包构建指南

以下命令在 Windows x64 的 PowerShell 中运行。Android 和 Windows 的打包命令都会自动执行 `pnpm build`，完成前端构建和 TypeScript 类型检查。

## 共同准备

准备 Node.js、pnpm 和通过 rustup 安装的 Rust 工具链。本机用 Node.js 22、pnpm 10 和 `x86_64-pc-windows-msvc` 工具链完成了构建。

进入 PassEPEE 仓库根目录并安装锁定版本的依赖。

```powershell
pnpm install --frozen-lockfile
```

应用的发布版本在 `src-tauri/tauri.conf.json` 的 `version` 字段中设置。下文以 `2.0.0` 为路径示例。

## Android APK

### 1. 准备工具链

安装 JDK 17。在 Android Studio 的 SDK Manager 中安装下列组件。参考 [Tauri Android 环境说明](https://v2.tauri.app/start/prerequisites/#android)

- Android SDK Platform 36（API 36）
- Android SDK Build-Tools 36.0.0
- NDK (Side by side) 26.1.10909125
- Android SDK Platform-Tools 和 Command-line Tools

每次打开新的 PowerShell 时，在当前会话设置以下变量。若 JDK 或 SDK 安装在其他位置，替换对应路径。

```powershell
$env:JAVA_HOME = 'C:\CodingApps\Java\OpenJdk'
$env:ANDROID_HOME = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
$env:NDK_HOME = Join-Path $env:ANDROID_HOME 'ndk\26.1.10909125'
$env:Path = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:Path"
java -version
```

确认 `java -version` 显示 17。本机 Android Studio 自带的 JBR 25 曾导致 Gradle 在配置 `:buildSrc` 时失败，切换到 JDK 17 后构建成功。

首次配置工具链时，添加通用 APK 使用的四个 Rust 目标。

```powershell
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
```

### 2. 生成发布 APK

仓库已经包含 `src-tauri/gen/android` 下的 Gradle 工程。保持在仓库根目录，运行以下命令生成一个覆盖四种架构的 APK。

```powershell
pnpm tauri android build --apk
if ($LASTEXITCODE -ne 0) { throw 'Android APK 构建失败' }
```

生成的文件位于 `src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk`。若 NDK 的 `clang.exe` 报 `Permission denied`，检查当前构建会话是否有权限运行 NDK 的链接器。

### 3. 使用发布密钥签名

使用发布密钥库 `release.keystore` 和别名 `pmsapp`。要让新版覆盖安装到已有的正式版上，需要沿用同一发布密钥。运行时按提示输入密钥库口令，如果工具继续询问私钥口令，再按提示输入。[Android apksigner 文档](https://developer.android.com/tools/apksigner)

```powershell
$apkDir = 'src-tauri/gen/android/app/build/outputs/apk/universal/release'
$apkSigner = Join-Path $env:ANDROID_HOME 'build-tools\36.0.0\apksigner.bat'
$unsignedApk = Join-Path $apkDir 'app-universal-release-unsigned.apk'
$signedApk = Join-Path $apkDir 'PassEPEE_2.0.0_android-universal.apk'

& $apkSigner sign --ks 'release.keystore' --ks-key-alias pmsapp --out $signedApk $unsignedApk
if ($LASTEXITCODE -ne 0) { throw 'Android APK 签名失败' }

& $apkSigner verify --verbose --print-certs $signedApk
if ($LASTEXITCODE -ne 0) { throw 'Android APK 签名校验失败' }
```

校验输出 `Verifies` 后，使用同一目录下的 **`PassEPEE_2.0.0_android-universal.apk`** 安装或发布。Android 继续使用应用 ID `com.pc.pmsdev` 和原发布签名，以支持升级旧版。

## Windows x64 安装包

通过 Visual Studio Installer 安装 Microsoft C++ Build Tools 的 **使用 C++ 的桌面开发**工作负载，并确认系统已安装 Microsoft Edge WebView2 Runtime。生成 MSI 还需要 Windows 的 VBScript 可选功能。[Tauri Windows 环境说明](https://v2.tauri.app/start/prerequisites/#windows)

在仓库根目录执行以下命令。项目配置会同时生成 NSIS 的 EXE 和 WiX 的 MSI。[Tauri Windows 安装包文档](https://v2.tauri.app/distribute/windows-installer/)

```powershell
pnpm tauri build
if ($LASTEXITCODE -ne 0) { throw 'Windows 安装包构建失败' }
```

根据终端的 `Finished 2 bundles at:` 输出找到安装包。版本号变化时，文件名也会随之变化。

| 格式 | `2.0.0` 产物路径 |
| --- | --- |
| EXE | `src-tauri/target/release/bundle/nsis/PassEPEE_2.0.0_x64-setup.exe` |
| MSI | `src-tauri/target/release/bundle/msi/PassEPEE_2.0.0_x64_en-US.msi` |

MSI 沿用旧版升级标识。旧版通过 EXE 安装时，PassEPEE 2.0.0 的 EXE 会建立新的安装记录。卸载旧 EXE 版时保留应用数据，以便新版继续使用原配置。

若 WiX 的 `light.exe` 无法启动，先检查当前构建会话是否允许运行它，再检查 VBScript 是否启用。
