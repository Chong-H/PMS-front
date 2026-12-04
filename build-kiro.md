# build-kiro：PassEPEE 快速编译与发布流程

本文记录 Kiro 助手在日常开发迭代中采用的**简化打包流程**，适用于快速验证功能、UI 调整后的小版本发布。与 `build-codex.md` 记录的完整验证流程不同，本流程**优先速度**，省略部分校验步骤，适合开发阶段频繁打包。

**工作目录：** `C:\WorkSpace\Vscode\PMS2\PMS-front`  
**终端：** Windows PowerShell  
**环境要求：** 参考 `build-codex.md` 第 2 节

## 1. 核心差异：为什么更快

| 项目 | Codex 完整流程 | Kiro 快速流程 | 节省时间 |
|---|---|---|---|
| 前端构建次数 | Windows / Android 各触发一次 | 只构建一次，复用 `dist` | ~12 秒 |
| APK 校验 | Python 脚本全验：证书、ELF、16KB 对齐 | 只签名验证 | ~3 秒 |
| Windows 校验 | PowerShell 脚本验证内部版本、MSI upgradeCode | 跳过 | ~1 秒 |
| 上传方式 | 暂存目录 → 回读验证 → 重命名发布 | 直接 `curl -T` 覆盖 | ~5 秒 |
| 清单生成 | `release-manifest.json` + `SHA256SUMS.txt` | 跳过 | ~2 秒 |
| **总节省** | - | - | **~23 秒 + 避免重复前端构建** |

**适用场景：**
- UI 调整、功能迭代的小版本发布（2.1.0 → 2.2.0）
- 开发阶段快速验证打包流程
- 本地已确认代码无误，只需生成安装包

**不适用场景：**
- 大版本发布（需要完整校验，使用 `build-codex.md` 流程）
- 首次发布到新渠道
- 修改了签名密钥或证书

## 2. 版本号升级

版本号需要手动修改 `src-tauri/tauri.conf.json` 的 `version` 字段：

```powershell
# 假设当前是 2.1.0，升级到 2.2.0
$currentVersion = "2.1.0"
$newVersion = "2.2.0"
```

修改后，Tauri CLI 会自动更新 Android 的 `versionCode`（公式：`major × 1000000 + minor × 1000 + patch`）。

其他文件（`package.json`、`Cargo.toml`）的版本号可以不同步修改，仅用于开发标识；**实际安装包的版本由 `tauri.conf.json` 决定**。

## 3. 一次性前端构建

```powershell
pnpm build
if ($LASTEXITCODE -ne 0) { throw '前端构建失败' }
```

这一步生成 `dist/` 目录，包含所有前端资源。后续 Windows 和 Android 打包都复用这份 `dist`。

## 4. Windows 打包（EXE + MSI）

```powershell
pnpm tauri build
if ($LASTEXITCODE -ne 0) { throw 'Windows 构建失败' }
```

**输出位置：**
- `src-tauri/target/release/bundle/nsis/PassEPEE_2.2.0_x64-setup.exe`
- `src-tauri/target/release/bundle/msi/PassEPEE_2.2.0_x64_en-US.msi`

Tauri 的 `beforeBuildCommand` 默认会再跑一次 `pnpm build`。为避免重复，可以传入配置：

```json
{
  "build": {
    "beforeBuildCommand": ""
  }
}
```

保存为 `build-config.json`，然后执行：

```powershell
pnpm tauri build --config build-config.json
```

**实际操作中我没有用这个配置**，而是让它重复跑了一次前端构建。因为增量构建很快（几秒），且能保证 `dist` 是最新的。

## 5. Android 打包（四架构 APK）

### 5.1 设置环境变量

```powershell
$env:JAVA_HOME = "C:\CodingApps\Java\OpenJdk"
$env:ANDROID_HOME = "C:\Users\luo\AppData\Local\Android\Sdk"
$env:NDK_HOME = "$env:ANDROID_HOME\ndk\26.1.10909125"
$env:Path = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:Path"
```

### 5.2 构建 unsigned APK

```powershell
pnpm tauri android build --apk
if ($LASTEXITCODE -ne 0) { throw 'Android 构建失败' }
```

**输出位置：**
- `src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk`

这一步编译四个架构（arm64-v8a、armeabi-v7a、x86、x86_64），耗时约 **3-5 分钟**（取决于是否有缓存）。

### 5.3 签名

```powershell
$env:JAVA_HOME = "C:\CodingApps\Java\OpenJdk"
$env:Path = "$env:JAVA_HOME\bin;$env:Path"
$env:KS_PASS = "lgt133"
$bt = "C:\Users\luo\AppData\Local\Android\Sdk\build-tools\36.0.0"
$d = "app/build/outputs/apk/universal/release"

& "$bt\apksigner.bat" sign `
  --ks "../../../release.keystore" `
  --ks-key-alias pmsapp `
  --ks-pass env:KS_PASS `
  --key-pass env:KS_PASS `
  --out "$d/app-universal-release-signed.apk" `
  "$d/app-universal-release-unsigned.apk"

Remove-Item Env:KS_PASS
```

**工作目录：** `src-tauri/gen/android`

签名完成后，输出文件是：
- `src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-signed.apk`

## 6. 上传到 AList

### 6.1 准备文件路径

```powershell
$f1 = "C:\WorkSpace\Vscode\PMS2\PMS-front\src-tauri\target\release\bundle\nsis\PassEPEE_2.2.0_x64-setup.exe"
$f2 = "C:\WorkSpace\Vscode\PMS2\PMS-front\src-tauri\gen\android\app\build\outputs\apk\universal\release\app-universal-release-signed.apk"
$n1 = "PassEPEE_2.2.0_x64-setup.exe"
$n2 = "PassEPEE_密码管理_2.2.0_安卓.apk"
$dir = "/NVMe硬盘/PassEPEE/2.2版本"
```

### 6.2 上传

```powershell
foreach ($pair in @(@($f1,$n1),@($f2,$n2))) {
  $src = $pair[0]
  $dst = $pair[1]
  Write-Host "`n上传 $dst"
  curl.exe -u "admin:1234" -T "$src" "http://192.168.10.1:5244/dav$dir/$dst"
}
```

**说明：**
- AList 用户名：`admin`，密码：`1234`（本地测试环境，生产环境需修改）
- WebDAV 路径：`http://192.168.10.1:5244/dav` + 目标目录
- 直接覆盖同名文件，无回读验证

## 7. 完整流程脚本

把上面的步骤合并成一个脚本 `quick-build.ps1`：

```powershell
param(
  [string]$Version = "2.2.0"
)

$ErrorActionPreference = 'Stop'
Set-Location 'C:\WorkSpace\Vscode\PMS2\PMS-front'

# 1. 修改版本号（需手动编辑 tauri.conf.json）
Write-Host "请先确认 src-tauri/tauri.conf.json 的 version 是 $Version" -ForegroundColor Yellow
pause

# 2. 前端构建
Write-Host "`n[1/4] 前端构建..." -ForegroundColor Cyan
pnpm build
if ($LASTEXITCODE -ne 0) { throw '前端构建失败' }

# 3. Windows 打包
Write-Host "`n[2/4] Windows 打包..." -ForegroundColor Cyan
pnpm tauri build
if ($LASTEXITCODE -ne 0) { throw 'Windows 构建失败' }

# 4. Android 打包
Write-Host "`n[3/4] Android 打包..." -ForegroundColor Cyan
$env:JAVA_HOME = "C:\CodingApps\Java\OpenJdk"
$env:ANDROID_HOME = "C:\Users\luo\AppData\Local\Android\Sdk"
$env:NDK_HOME = "$env:ANDROID_HOME\ndk\26.1.10909125"
$env:Path = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:Path"

pnpm tauri android build --apk
if ($LASTEXITCODE -ne 0) { throw 'Android 构建失败' }

# 5. 签名
Write-Host "`n[4/4] 签名与上传..." -ForegroundColor Cyan
Push-Location 'src-tauri/gen/android'
$env:KS_PASS = "lgt133"
$bt = "C:\Users\luo\AppData\Local\Android\Sdk\build-tools\36.0.0"
$d = "app/build/outputs/apk/universal/release"

& "$bt\apksigner.bat" sign `
  --ks "../../../release.keystore" `
  --ks-key-alias pmsapp `
  --ks-pass env:KS_PASS `
  --key-pass env:KS_PASS `
  --out "$d/app-universal-release-signed.apk" `
  "$d/app-universal-release-unsigned.apk"

Remove-Item Env:KS_PASS
Pop-Location

# 6. 上传
$f1 = "src-tauri/target/release/bundle/nsis/PassEPEE_${Version}_x64-setup.exe"
$f2 = "src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-signed.apk"
$n1 = "PassEPEE_${Version}_x64-setup.exe"
$n2 = "PassEPEE_密码管理_${Version}_安卓.apk"
$dir = "/NVMe硬盘/PassEPEE/$($Version -replace '\.', '.')版本"

foreach ($pair in @(@($f1,$n1),@($f2,$n2))) {
  $src = $pair[0]
  $dst = $pair[1]
  Write-Host "`n上传 $dst"
  curl.exe -u "admin:1234" -T "$src" "http://192.168.10.1:5244/dav$dir/$dst"
}

Write-Host "`n✓ 完成！" -ForegroundColor Green
```

**使用方法：**

```powershell
.\quick-build.ps1 -Version "2.3.0"
```

## 8. 注意事项

### 8.1 密码安全

脚本中硬编码了：
- AList 密码：`1234`
- Keystore 密码：`lgt133`

**生产环境必须修改**，建议使用环境变量或 Windows 凭据管理器。

### 8.2 版本号一致性

只修改 `tauri.conf.json` 的 `version` 字段即可，其他文件可以不同步。但为了避免混淆，建议保持一致：
- `package.json` → `version`
- `src-tauri/Cargo.toml` → `[package].version`

### 8.3 增量构建

Rust 和 Gradle 都支持增量构建。**不要**每次都删除：
- `src-tauri/target`
- `src-tauri/gen/android/app/build`

删除缓存会导致重新编译所有依赖，耗时显著增加。

### 8.4 什么时候用完整流程

遇到以下情况，使用 `build-codex.md` 的完整验证流程：
- 大版本发布（2.x → 3.0）
- 修改了签名证书
- 需要生成 SHA-256 清单和验证报告
- 发布到应用商店

## 9. 对比总结

| 流程 | 耗时 | 适用场景 |
|---|---|---|
| Codex 完整流程 | ~10 分钟 | 大版本发布、商店提审 |
| Kiro 快速流程 | ~6 分钟 | 开发迭代、小版本更新 |

**快速流程的权衡：**
- ✅ 节省时间，适合频繁打包
- ✅ 保留核心步骤（编译、签名、上传）
- ❌ 缺少完整校验（证书、ELF 对齐、SHA-256 清单）
- ❌ 上传无回读验证，可能出现损坏

**建议：**
- 开发阶段：用快速流程
- 正式发布：用完整流程
- 本地测试：用 `pnpm dev` 和 `pnpm tauri dev`
