# build-codex：PassEPEE 编译、打包、签名与发布实录

本文记录 Codex 在 **2026-12-03 发布 2.4.0** 时实际采用的流程，供以后直接查阅和复用。工作目录是 `C:\WorkSpace\Vscode\PMS2\PMS-front`，终端为 Windows PowerShell。通用环境说明另见 [BUILD.md](./BUILD.md)。

先说明耗时：**构建安装包、签名、上传是不同阶段。上次能明确看到的分钟级耗时主要来自 Rust 原生编译、Android 多架构构建和 Cargo 锁等待；签名加独立 APK 校验这一段约 3 秒。** 调试界面时使用 `pnpm dev`，无需每次制作、签名和上传整套安装包。

## 1. 整个过程做了什么

```text
确定源码与版本
  → 前端构建 dist
  → Windows 原生编译 → EXE / MSI
  → Android 四架构原生编译 → Gradle 生成 unsigned APK
  → APK 发布签名 → 签名、版本、四架构、16 KB 校验
  → 同一份 dist 压成 Web ZIP
  → 发布清单与 SHA-256
  → AList 暂存上传、逐文件回读校验、正式目录发布
```

| 阶段 | 工具实际完成的工作 | 结果 |
| --- | --- | --- |
| 前端构建 | TypeScript 类型检查、Vite 编译 Vue/TS/CSS 和资源 | `dist/` |
| Windows 构建 | Cargo 编译原生程序，WiX / NSIS 生成安装器 | MSI、EXE |
| Android 构建 | Cargo 分架构生成 `.so`，Gradle 编译 Kotlin、处理资源和 DEX、打 APK | unsigned APK |
| Android 签名 | `apksigner` 用现有发布密钥签署 APK | 可发布的 signed APK |
| 校验 | 检查最终文件、版本、证书、架构、对齐与摘要 | 校验报告、SHA-256 清单 |
| 上传 | 上传已验证文件，再下载回读验证 | AList 正式版本目录及本地回执 |

本次 Windows 安装包没有 Authenticode 代码签名；Android APK 已使用原发布证书签名。两者在下面分别记录。

## 2. 本机环境与发布身份

本次核对到的版本和路径如下。这是当前机器的实测环境，不代表每次都要重新安装这些工具。

| 项目 | 本次使用值 |
| --- | --- |
| Node.js / pnpm | `22.16.0` / `10.12.1` |
| Rust / Cargo | `1.97.1`，Windows 使用 MSVC 工具链 |
| Tauri CLI | `2.11.4` |
| JDK | Temurin OpenJDK `17.0.15+6`，`C:\CodingApps\Java\OpenJdk` |
| Android SDK | `C:\Users\luo\AppData\Local\Android\Sdk` |
| SDK / Build Tools | API `36` / `36.0.0` |
| Android NDK | `26.1.10909125` |
| Gradle / AGP / Kotlin 插件 | `8.14.3` / `8.11.0` / `1.9.25` |
| Python | `3.9.23`；发布脚本还使用 `requests` |
| Windows 构建依赖 | Visual Studio C++ Build Tools、WebView2；MSI 构建需要可用的 VBScript |

发布身份保持如下值，升级时不随版本号一起更换：

- 应用 ID：`com.pc.pmsdev`。
- Android 发布密钥库：仓库根目录 `release.keystore`，别名 `pmsapp`。
- Android 发布证书 SHA-256：`ba986121802b1519fb01624041cc35c0138feede23892432f84875cbabe36e68`。
- Windows MSI upgradeCode：`36d13464-c298-5e70-b585-6d86a7de2c5f`。

## 3. 开始前确定版本与文件

2.4.0 的版本同时写在下列位置：

| 文件 | 对应字段 |
| --- | --- |
| `package.json` | 根 `version` |
| `package-lock.json` | 根 `version` 和 `packages[""].version` |
| `src-tauri/Cargo.toml` | `[package].version` |
| `src-tauri/Cargo.lock` | `passepee` 包的 `version`，不是其他依赖的版本 |
| `src-tauri/tauri.conf.json` | 根 `version` |

`pnpm-lock.yaml` 当前没有根应用版本字段。Android 的 `src-tauri/gen/android/app/tauri.properties` 由 Tauri CLI 自动生成，不手写。当前生成公式为：

```text
versionCode = major × 1000000 + minor × 1000 + patch
2.4.0 → 2004000
```

本次发布工作文件放在 `artifacts/releases/2.4.0/`。下面使用已经完成发布的 **2.4.0 实例**说明命令；发布未来版本时，需要先适配新版本与新目录，第 10 节列出了硬编码位置。已有 AList 正式版本目录不会被脚本覆盖。

## 4. 前端只构建一次，再供两个平台使用

进入仓库并准备会话变量：

```powershell
Set-Location 'C:\WorkSpace\Vscode\PMS2\PMS-front'
$ErrorActionPreference = 'Stop'
$repoRoot = (Get-Location).Path
$releaseVersion = '2.4.0'
$releaseDir = Join-Path $repoRoot "artifacts/releases/$releaseVersion"
New-Item -ItemType Directory -Path $releaseDir -Force | Out-Null
$buildConfig = Join-Path $releaseDir 'build-config.json'

$env:JAVA_HOME = 'C:\CodingApps\Java\OpenJdk'
$env:ANDROID_HOME = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
$env:NDK_HOME = Join-Path $env:ANDROID_HOME 'ndk\26.1.10909125'
$env:Path = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:Path"
```

首次准备工作区或锁文件变更后，安装锁定依赖：

```powershell
pnpm install --frozen-lockfile
if ($LASTEXITCODE -ne 0) { throw '依赖安装失败' }
```

本次先成功执行了一次前端构建：

```powershell
pnpm build
if ($LASTEXITCODE -ne 0) { throw '前端构建失败' }
```

`pnpm build` 本身已经并行运行类型检查和 Vite 构建。默认情况下，Windows 和 Android 的 Tauri 构建命令还会各自执行 `beforeBuildCommand: pnpm build`。为复用刚生成的同一份 `dist`，本次额外传入了以下配置：

```json
{
  "build": {
    "beforeBuildCommand": ""
  }
}
```

该文件已保存在 `artifacts/releases/2.4.0/build-config.json`。**只有刚刚用当前源码、版本和环境成功生成了 `dist`，才能这样跳过前端构建。** 后续源码或配置有变化，就重新运行 `pnpm build`，再生成受影响的安装包。仅看到 `dist` 存在或其中包含正确版本号，不能证明它包含最新改动。

只构建一个平台时，也可以直接使用不带此覆盖配置的 `pnpm exec tauri build` 或 `pnpm exec tauri android build --apk`，让默认钩子自动构建前端。

## 5. Windows：原生程序生成 EXE 和 MSI

复用第 4 节刚构建的前端：

```powershell
pnpm exec tauri build --config $buildConfig --ci
if ($LASTEXITCODE -ne 0) { throw 'Windows 构建失败' }
```

这一步先编译 Rust 原生程序，再分别调用 WiX 和 NSIS。2.4.0 的输出是：

```text
src-tauri/target/release/PassEPEE.exe
src-tauri/target/release/bundle/msi/PassEPEE_2.4.0_x64_en-US.msi
src-tauri/target/release/bundle/nsis/PassEPEE_2.4.0_x64-setup.exe
```

本次随后执行：

```powershell
& "$releaseDir/verify_windows.ps1"
```

该脚本读取原生 EXE 和 MSI 内部版本，核对 MSI upgradeCode 与 Authenticode 状态，将两份安装包复制到发布目录，写出 `windows-verification.json`。

**实际签名状态：Windows EXE / MSI 为 `NotSigned`。** 当前没有配置 Windows 代码签名证书或签名服务，所以本次完成了打包和校验，没有做 Windows Authenticode 签名。Android 的 keystore 不能用于这一步。若以后接入 Windows 签名，还需要同步更新现在断言 `NotSigned` 的校验及发布脚本。

## 6. Android：四架构 APK、发布签名、最终校验

### 6.1 生成通用 release APK

首次配置 Android 工具链时需要安装四个 Rust 目标；已经安装时无需每轮重复：

```powershell
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
if ($LASTEXITCODE -ne 0) { throw 'Android Rust 目标安装失败' }
```

本次实际构建命令如下。`$buildConfig` 是绝对路径，未指定 `--target`，因此构建默认的全部四个架构：

```powershell
pnpm exec tauri android build --apk --config $buildConfig --ci
if ($LASTEXITCODE -ne 0) { throw 'Android 构建失败' }
```

| APK 中的 ABI | 对应 Rust 目标 |
| --- | --- |
| `arm64-v8a` | `aarch64-linux-android` |
| `armeabi-v7a` | `armv7-linux-androideabi` |
| `x86` | `i686-linux-android` |
| `x86_64` | `x86_64-linux-android` |

CLI 与 Gradle 会进行原生编译和链接，再处理 Kotlin、DEX、资源及 release 混淆，最后生成：

```text
src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk
```

### 6.2 上次实际采用的自动签名方法

本机当时使用的辅助脚本是：

```text
C:\Users\luo\AppData\Local\Temp\passepee_release_signing_helper.py
```

该脚本的 `mode` 是位置参数，签名调用为：

```powershell
$signingHelper = Join-Path $env:LOCALAPPDATA 'Temp/passepee_release_signing_helper.py'
$unsignedApk = Join-Path $repoRoot 'src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk'
$signedApk = Join-Path $releaseDir "PassEPEE_密码管理_${releaseVersion}_安卓.apk"
$buildTools = Join-Path $env:ANDROID_HOME 'build-tools/36.0.0'
$apksignerJar = Join-Path $buildTools 'lib/apksigner.jar'

python $signingHelper sign `
  --keystore "$repoRoot/release.keystore" `
  --alias pmsapp `
  --keytool "$env:JAVA_HOME/bin/keytool.exe" `
  --java "$env:JAVA_HOME/bin/java.exe" `
  --apksigner-jar $apksignerJar `
  --input $unsignedApk `
  --output $signedApk
if ($LASTEXITCODE -ne 0) { throw 'Android 发布签名失败' }
```

辅助脚本要求输出是尚不存在的新文件，且不能与输入文件相同。它读取本机私有签名配置，给子进程传入 `PASSEPEE_RELEASE_STORE_PASS` 和 `PASSEPEE_RELEASE_KEY_PASS` 环境变量；传给签名工具的参数中只有变量名。私有配置说明位于本机 `C:\WorkSpace\Android\安卓keystore.md`，本文不记录口令。

脚本先检查 keystore，执行 `apksigner sign`，再执行签名验证、核对证书指纹并计算 APK SHA-256。**它没有运行手工 `zipalign`。** 上次使用的是 AGP 已完成对齐的 APK，签名之后再通过独立脚本检查 ZIP 与 ELF 对齐。

这个辅助脚本在 Temp 中，不属于仓库内长期可依赖的构建脚本。换机器、清理 Temp 或本机私有配置变化后，不能假定它仍然可用。

### 6.3 不依赖临时脚本的标准签名方法

辅助脚本不可用时，同一份 unsigned APK 可以直接按标准工具流程签名，**不需要为此重新编译 APK**：

```powershell
$unsignedApk = Join-Path $repoRoot 'src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk'
$signedApk = Join-Path $releaseDir "PassEPEE_密码管理_${releaseVersion}_安卓.apk"
$buildTools = Join-Path $env:ANDROID_HOME 'build-tools/36.0.0'
$apksignerJar = Join-Path $buildTools 'lib/apksigner.jar'

& "$env:JAVA_HOME/bin/java.exe" -jar $apksignerJar sign `
  --ks "$repoRoot/release.keystore" `
  --ks-key-alias pmsapp `
  --out $signedApk `
  $unsignedApk
if ($LASTEXITCODE -ne 0) { throw 'Android 发布签名失败' }

& "$env:JAVA_HOME/bin/java.exe" -jar $apksignerJar verify --verbose --print-certs $signedApk
if ($LASTEXITCODE -ne 0) { throw 'Android 签名校验失败' }
```

未指定口令参数时，由操作者在本机终端按提示输入口令。签名继续使用原 `release.keystore` 和 `pmsapp`，不新建一套发布密钥。

AGP 自动处理 APK 对齐。若以后确实需要手工重新对齐，应当在签名前执行 `zipalign`，之后重新签名；签名后只使用 `zipalign -c` 检查，不再修改包。可参考 [Android apksigner 文档](https://developer.android.com/tools/apksigner) 和 [zipalign 文档](https://developer.android.com/tools/zipalign)。

### 6.4 校验最终签名 APK

本次执行的完整校验入口是：

```powershell
python "$releaseDir/verify_apk.py" $signedApk
if ($LASTEXITCODE -ne 0) { throw '最终 APK 校验失败' }
```

脚本使用 `aapt2`、`apksigner`、`zipalign` 及 ELF 解析进行检查，写出 `apk-verification.json`。2.4.0 的实际通过结果包括：

- 包名 `com.pc.pmsdev`、版本 `2.4.0`、versionCode `2004000`、最低 SDK `24`。
- 四个 ABI 均存在，原生库 ELF LOAD 与 RELRO 满足 16 KB 检查。
- `zipalign -c -P 16 4` 通过，APK 签名及原发布证书指纹匹配。
- 另行核验了目标 SDK `36`、无 debuggable 标记、单一签名者、v2 / v3 签名通过。

ELF 对齐参数来自 `src-tauri/build.rs` 的 `max-page-size=16384` 与 `common-page-size=16384`。ZIP 对齐与 ELF 对齐是两个检查，不能互相替代。

## 7. Web ZIP、清单与 AList 发布

网页版使用同一份已经构建成功的 `dist`。本次将 `index.html` 和资源直接放在 ZIP 根目录：

```powershell
Compress-Archive -Path dist/* `
  -DestinationPath "$releaseDir/PassEPEE_${releaseVersion}_web.zip" `
  -CompressionLevel Optimal
```

四份产物、两份平台校验报告和最终发布说明都准备好后：

```powershell
python "$releaseDir/assemble_manifest.py"
if ($LASTEXITCODE -ne 0) { throw '发布清单生成失败' }

python "$releaseDir/publish.py" --check
if ($LASTEXITCODE -ne 0) { throw '发布文件本地校验失败' }
```

`assemble_manifest.py` 核对平台报告和文件，生成 `release-manifest.json` 与 `SHA256SUMS.txt`；`--check` 只验证本地文件，不读取 AList 凭据、不访问网络。

用户明确要求上传且本地校验通过时，最后才执行：

```powershell
python "$releaseDir/publish.py" --publish
if ($LASTEXITCODE -ne 0) { throw 'AList 发布未完成，请检查暂存状态' }
```

脚本从本机现有 `download_backgrounds.py` 读取 AList 配置，不在日志输出认证值。2.4.0 的实际流程是：

1. 冻结本地七个允许文件的大小与 SHA-256，检查正式目录不存在。
2. 在 `/NVMe硬盘/PassEPEE` 下建立唯一的 `.upload-2.4.0-随机值` 暂存目录。
3. 上传每个文件，通过 WebDAV 下载回读，核对大小和 SHA-256。
4. 检查文件名单，再次确认正式目录不存在，然后将暂存目录重命名为 `2.4版本`。
5. 核对正式目录文件名单与大小，写出本地 `upload-receipt.json`。

发布白名单只有 APK、EXE、MSI、Web ZIP、`发布说明.md`、`release-manifest.json`、`SHA256SUMS.txt`，共七个文件。签名密钥、私有配置、辅助脚本和本地校验报告不上传。`SHA256SUMS.txt` 列出其余六个文件；该校验清单自身也通过回读验证。

2.4.0 已发布到 `/NVMe硬盘/PassEPEE/2.4版本`。这个目录已经存在，再执行同版本 `--publish` 会拒绝覆盖。

## 8. 为什么上次需要等，以及哪些步骤可以少跑

以下为上次日志中的观测值，不是固定耗时或冷构建基准：

| 阶段 | 上次观测 |
| --- | --- |
| 前端生产构建 | Vite 输出约 `12.48s`；类型检查与其并行 |
| Windows Rust release 编译 | `1m 48s`，之后还有 WiX / NSIS 打包 |
| Android 首次 arm64 CLI 编译阶段 | `2m 00s`，此前有与 Windows 共用 Cargo 目录的锁等待 |
| Android Gradle 阶段 arm64 编译 | `40.06s` |
| armv7 / x86 / x86_64 原生编译 | 分别约 `34.22s / 32.63s / 31.42s` |
| 签名辅助脚本及独立 APK 校验的整段调用 | 约 `3.17s` |

不同阶段存在回调、等待和重叠，不能把这些数直接相加当作完整发布总耗时。上次完整 Android 命令总耗时没有单独记录。

上次 Windows 与 Android 并行启动，Android 出现了 Cargo 锁等待。两者使用同一 Cargo 工程，Gradle 也会回调原生构建。因此本文按顺序展示流程；仅同时开两个命令，不能保证更快。

| 当前目的 | 需要做什么 |
| --- | --- |
| 改界面、检查浏览器行为 | `pnpm dev`；浏览器刷新或热更新，不制作安装包 |
| 检查 Windows 原生能力 | 可用 `pnpm exec tauri dev` 调试，无需先生成 EXE / MSI 安装器 |
| 快速检查一台 ARM64 安卓设备 | 可使用下面的单架构 debug 构建，不走完整发布流程 |
| 只需要 Windows 安装包 | 运行 Windows 构建，无需同时构建 Android |
| APK 只剩签名问题 | 复用对应源码和版本的 unsigned APK，重新签名与校验 |
| 网络上传失败，本地产物未变化 | 先检查 AList 正式目录和暂存状态，处理上传；无需重新编译 |
| 修改了源码、版本或构建配置 | 重新生成受影响的前端及原生包，再签名、校验；不复用旧清单 |
| 正式发布本次标准全套产物 | 按前述完整流程，Android 四 ABI release 加 Windows 与 Web 包 |

单架构 Android debug 命令示例：

```powershell
pnpm exec tauri android build --apk --debug --target aarch64
if ($LASTEXITCODE -ne 0) { throw 'Android ARM64 调试包构建失败' }
```

这条命令仍会进行所需编译，但只选择 ARM64，并使用 debug 构建配置。当前 debug 应用 ID 带 `.debug` 后缀，其签名和数据空间与正式版不同；它不用于覆盖正式版。本次正式 `verify_apk.py` 要求四 ABI，不能把单架构 debug 包交给它当作正式通用包发布。

正常迭代保留 `node_modules`、pnpm store、Cargo registry / git / `src-tauri/target`、Android Gradle 缓存和 build 输出。清理缓存会失去增量构建成果；依赖没有变化时，也无需每轮重新安装工具链或解析依赖。

## 9. 上次产物与可核验记录

| 文件 | 作用 |
| --- | --- |
| `artifacts/releases/2.4.0/apk-verification.json` | 最终 APK 版本、签名、四 ABI、16 KB 和摘要报告 |
| `artifacts/releases/2.4.0/windows-verification.json` | Windows 内部版本、MSI 升级标识、签名状态和摘要 |
| `artifacts/releases/2.4.0/release-manifest.json` | 四份发布产物的版本、大小、SHA-256 与签名状态 |
| `artifacts/releases/2.4.0/SHA256SUMS.txt` | 六个发布文件的摘要 |
| `artifacts/releases/2.4.0/upload-receipt.json` | AList 正式目录及七个已回读核验文件的记录 |

2.4.0 发布前的完整前端回归为 **210 项通过**；其中 WebAuthn 定向测试为 47 项，属于这 210 项的一部分。原生安全测试另有 10 项通过。这是 2.4.0 的验证记录，不是以后可以直接填入的新版本测试结果。

## 10. 以后再发布时，当前脚本需要适配哪些地方

`artifacts/releases/2.4.0/` 内的脚本是**这一次发布的专用快照**，目前没有一个可对任意版本直接使用的统一构建命令。未来版本复用时，必须核对实际源码与结果，并更新：

- 五个版本元数据文件中的应用版本，以及新发布目录和产物文件名。
- `verify_apk.py` 的版本、versionCode、SDK、ABI 和预期证书约束。
- `verify_windows.ps1` 的版本、内部版本匹配和实际签名状态。
- `assemble_manifest.py` 的版本、versionCode、文件名、实际测试结果及平台报告约束。
- `publish.py` 的版本、versionCode、文件白名单、签名状态与 AList 目标目录。
- 发布说明；若改变最终产物或说明，重新生成对应报告、manifest 和摘要。

保留应用 ID、MSI 升级标识和 Android 发布证书的连续性。脚本确认的是最终文件与实际校验结果，不能复制旧 JSON 报告来代替新版本的验证。
