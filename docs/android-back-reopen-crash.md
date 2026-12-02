# Android 返回退出后重开闪退排查记录

记录日期为 2026-12-02，涉及 PassEPEE 2.1.0 的 Android 端。修复完成后，用户已在手机上确认再次打开应用时不再闪退。

## 现象与触发条件

用户最初反馈的发生概率约为 30%，操作路径如下。

1. 打开应用并进入首页。
2. 使用 Android 返回键或返回手势退出到桌面。
3. 在最近任务中保留应用卡片。
4. 再次点击应用图标，有时刚打开就退回桌面。

本次排查围绕这条返回退出后重开的路径展开。用户反馈中的 30% 是日常使用估计，后文的模拟器统计来自特意缩短重开间隔的复现操作。

## 原因分析

### 返回键触发了主 Activity 的销毁

前端的 `pmsHandleAndroidBack()` 会先处理浮层和子页面导航。首页以及尚未解锁的启动状态会返回 `false`，表示把剩余操作交给原生端。

修复前，`MainActivity` 在 JavaScript 返回未处理、WebView 尚未创建或执行脚本失败时调用 `finish()`。锁定页的“退出”还会通过 `StartupAuthPlugin.finishLocked()` 调用 `finishAndRemoveTask()`。这些路径都会销毁当前主 Activity。

项目使用单个主 Activity 承载 Tauri 窗口。当前依赖中，最后一个窗口销毁会继续触发事件循环退出，最终结束应用进程。如果用户在上一轮退出尚未完成时快速重开，新界面就可能与旧界面、WebView 和原生运行时的收尾过程重叠。

```mermaid
flowchart TD
    A[首页按返回键] --> B[前端返回未处理]
    B --> C[MainActivity 调用 finish]
    C --> D[Activity 销毁并通知 Rust]
    D --> E[最后一个 Tauri 窗口销毁]
    E --> F[事件循环退出并结束进程]
    C --> G[用户快速点击图标重开]
    G --> H[重开与旧退出流程重叠]
    F --> H
    H --> I[新界面消失或发生原生崩溃]
```

### 在锁定依赖源码中确认的退出链路

当时 `Cargo.lock` 锁定的相关版本如下。

| 组件 | 版本 |
| --- | --- |
| Tauri | 2.11.5 |
| tauri-runtime-wry | 2.11.4 |
| Tao | 0.35.3 |
| Wry | 0.55.1 |

源码中可以追到以下调用关系。

| 位置 | 相关行为 |
| --- | --- |
| 生成的 `WryActivity.kt` 中 `onDestroy()` | 调用 `Rust.onActivityDestroy()`，随后通知 WebView 销毁 |
| Tao 0.35.3 的 `src/platform_impl/android/ndk_glue.rs`，约第 678 行 | 正常结束 Activity 时发送 `WindowEvent::Destroyed`，配置变更另有处理 |
| tauri-runtime-wry 2.11.4 的 `src/lib.rs`，约第 4310 行 | 移除窗口，最后一个窗口销毁且退出请求未被阻止时，将控制流设为退出 |
| Tao 0.35.3 的 `src/platform_impl/android/mod.rs`，约第 215 行 | 事件循环返回后调用 `std::process::exit(exit_code)` |

这些源码位于本机 Cargo registry 和 Android 生成目录中。后续升级依赖时，应按新的锁定版本重新核对对应实现。

### 复现时观察到两类进程结束

旧版在 Android 15 模拟器上出现了两类记录。

- 一类记录为 `EXIT_SELF`、`status=0`，对应应用主动退出。快速重开后，用户仍可能看到新界面随进程结束一起消失。
- 另一类记录为 `reason=5 (APP CRASH(NATIVE))`、`status=6`，并出现 `SIGABRT`。日志中的线程名为 `hwuiTask0`，错误摘要为 `FORTIFY: pthread_mutex_lock called on a destroyed mutex`。

前一条退出链路可以从源码直接确认。后者说明渲染相关线程访问了已销毁的互斥量，结合触发时机和修复结果，支持生命周期收尾与重开重叠的判断。本次记录保留了日志摘要，具体互斥量所属对象及完整原生调用栈尚未完成符号级定位。

## 解决方案

修复采用保留主 Activity、结束当前网页会话、下次进入时重新建立会话的方式。

Android 12 起，根启动 Activity 的系统返回行为本身就会将任务移到后台。当前应用通过显式的 `moveTaskToBack(true)` 实现这一行为，并补上账号库需要的会话重新验证流程。[Android 任务与返回栈说明](https://developer.android.com/guide/components/activities/tasks-and-back-stack#back-press-behavior)

### 退出时统一进入 leaveTask

`MainActivity.leaveTask()` 处理主动退出。

1. 清除待处理的返回键请求，设置 `parked`，递增 `launchNumber`。
2. 保存本地应用入口地址。
3. 在入口已经可用时，将 WebView 设为 `INVISIBLE`，再加载 `about:blank`，释放旧网页会话。
4. 调用 `moveTaskToBack(true)` 将任务移到后台。移动失败时，立即走重新打开流程。

`about:blank` 用于重置 WebView 页面状态并释放页面资源，包括正在运行的 JavaScript。任务转入后台则通过 Activity API 完成。[WebView 页面资源重置说明](https://developer.android.com/reference/android/webkit/WebView#clearView()), [moveTaskToBack API](https://developer.android.com/reference/android/app/Activity#moveTaskToBack(boolean))

首页返回、WebView 尚未就绪时的返回，以及锁定页的“退出”都调用这一个方法。

### 重开时重新加载开屏和身份验证

`MainActivity.onResume()` 调用 `reopenTask()`。只有此前主动退出设置了 `parked`，才会重新加载应用入口。普通按 Home、应用切换，以及系统身份验证界面引起的暂停与恢复沿用各自的生命周期流程。

重开入口加载的是新的网页文档，因此 Vue、路由、Pinia 和 `startup.ts` 中的启动状态会重新初始化。开屏完成后重新调用 `verifyStartup()`，按原有设备验证规则决定是否放行。验证通过或设备明确返回未配置验证时，才恢复账号配置并放行工作区路由。

前端的 `workspaceReady` 是每个网页会话内的一次性 Promise。重新加载文档让这道启动门重新建立，配合保留的原生 Activity 完成再次进入。

### 等待新页面可绘制后再显示

重开时 WebView 继续保持不可见，避免短暂显示上一轮账号画面。

1. 原生端在入口 URL 上附加 `pmsLaunch` 参数，值为当前 `launchNumber`。
2. Rust 插件收到 `PageLoadEvent::Finished` 后读取该参数，调用 Kotlin 的 `launchPageLoaded`。
3. `onLaunchPageLoaded()` 比对序号，忽略旧页面的迟到通知。
4. `postVisualStateCallback()` 确认新页面状态可以绘制后显示 WebView，再清理旧的前进、后退历史。

页面加载完成与画面可以绘制之间存在时序差异，显示时机使用 WebView 的可视状态回调。[postVisualStateCallback API](https://developer.android.com/reference/android/webkit/WebView#postVisualStateCallback(long,%20android.webkit.WebView.VisualStateCallback))

### 修复重开入口的路由编码

Vue 使用 hash 路由，首页地址需要保留字面量 `#/`。入口构造使用以下代码。

```kotlin
uri.buildUpon().encodedFragment("/").build()
```

调试中发现 `fragment("/")` 会得到编码后的 `#%2F`，导致重开时路由匹配失败。最终修复使用 `encodedFragment("/")`，并检查了完整首页是否真正出现。

### 处理异步回调与验证时机

- `backRequest` 标识当前返回请求，防止连续按键重复操作。`onPause()` 清除该标识，使之前的 JavaScript 回调失效。
- `launchNumber` 标识当前重开轮次，页面加载和绘制回调都校验该值。
- WebView 在按返回之后才附着或取得入口地址时，恢复流程会再次尝试获取入口。
- `canPromptForUnlock` 同时检查任务标志、Activity 存活状态和 `RESUMED` 状态，验证插件据此决定能否发起系统身份验证。

## 涉及文件

| 文件 | 本次修复中的职责 |
| --- | --- |
| [MainActivity.kt](../src-tauri/gen/android/app/src/main/java/com/pc/pmsdev/MainActivity.kt) | 返回键处理、任务移入后台、文档重新加载、显示时机和异步请求校验 |
| [StartupAuthPlugin.kt](../src-tauri/gen/android/app/src/main/java/com/pc/pmsdev/StartupAuthPlugin.kt) | 锁定页退出复用 `leaveTask()`，转发加载完成通知，校验验证发起时机 |
| [Android 启动桥接](../src-tauri/src/startup/android.rs) | 监听新页面完成加载，并将重开序号传回 Kotlin |
| [前端返回键处理](../src/androidBack.ts) | 浮层和子页面处理完成后，将退出交给原生端 |
| [前端启动验证](../src/startup.ts) 与 [路由入口](../src/router/index.ts) | 每次新文档启动时重新建立验证状态和路由门禁 |
| [重开回归脚本](../scripts/test-android-reopen.py) | 自动执行返回、确认到桌面、重新打开，并检查完整首页、PID 和根 Activity |

本次代码修改集中在表中的前 3 个文件，并新增了回归脚本。前端返回与启动代码用于接入现有行为。

## 验证记录

模拟器环境为 Android 15 / API 35、x86_64，系统 WebView 为 124.0.6367.219。快速重开间隔在约 50 毫秒至 1 秒之间轮换。

| 阶段 | 操作次数 | 结果 |
| --- | --- | --- |
| 修复前快速重开 | 12 次 | 8 次未保持前台，记录到 4 次原生崩溃，各轮 PID 发生变化 |
| 修复后第一轮压力回归 | 20 次 | 进程保持运行，Java 和原生崩溃计数均为 0 |
| 完成路由编码修正后的最终检查 | 1 次 | 确认完整首页出现，PID 与根 Activity 保持一致 |
| 项目已有单元测试 | 26 项 | 全部通过 |
| 前端与 Android 构建 | 构建检查 | 类型检查、前端生产构建及 Android 原生编译通过 |
| 用户手机反馈 | 修复后实际使用 | 用户确认“ok了不闪退了” |

第一轮压力回归中的页面检测范围较宽，能够验证前台和进程存活情况。最终检查改为匹配首页正文“你的账号库”或 “Your account vault”，补上了完整首页可用性的验证。

本次自动化回归使用空账号库及无需交互身份验证的环境。额外的系统 PIN、指纹和最近任务卡片操作测试按用户要求结束。用户手机的机型、Android 版本和实际重开次数未记录。

## 后续复查方法

项目保留的脚本适合在已安装应用、空账号库、无需人工完成身份验证的测试设备上检查返回重开。以下 PowerShell 命令只执行 1 轮，设备序列号替换为实际值。

```powershell
$sdkAdb = Join-Path $env:LOCALAPPDATA 'Android\Sdk\platform-tools\adb.exe'
python scripts/test-android-reopen.py --adb $sdkAdb --serial emulator-5554 --package com.pc.pmsdev --rounds 1
```

命令从项目根目录执行。脚本检查到桌面后再启动应用，重点验证完整首页出现、原生进程 PID 与根 Activity 保持一致。调试包的应用 ID 为 `com.pc.pmsdev.debug`。

如果后续再次遇到相同现象，可以在设备上查看退出原因和崩溃记录，并结合当时的应用及 WebView 版本分析。

```powershell
& $sdkAdb -s emulator-5554 shell dumpsys activity exit-info com.pc.pmsdev
& $sdkAdb -s emulator-5554 logcat -b crash -d
```

维护返回键逻辑时，应同时保留任务转入后台、旧网页会话释放、重新验证和新页面显示这几部分。依赖升级或重新生成 Android 工程后，可对照上述 3 个原生文件检查接入，并按实际需要执行回归脚本。
