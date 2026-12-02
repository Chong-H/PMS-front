# AList 前端 UI 资料访问与使用教程

本教程用于访问现有 AList 中的 UI 参考图、背景素材、配色卡片和开屏实现教程，适合手动浏览，也适合交给其它 AI 或本地脚本读取。

以下地址和目录已于 2026-12-03 实际核对。

## 1. 访问地址

| 项目 | 当前配置 |
| --- | --- |
| AList 服务地址 | `http://192.168.10.1:5244` |
| UI 资料根目录 | `/NVMe硬盘/UI模板` |
| 开屏教程目录 | `/NVMe硬盘/UI模板/开屏/盾牌撕裂开屏动画` |
| WebDAV 服务地址 | `http://192.168.10.1:5244/dav/` |
| 登录信息 | 使用现有 AList 账号和密码 |

浏览器可直接打开 [AList 首页](http://192.168.10.1:5244)、[UI 模板目录](http://192.168.10.1:5244/NVMe%E7%A1%AC%E7%9B%98/UI%E6%A8%A1%E6%9D%BF) 和 [盾牌撕裂开屏动画教程](http://192.168.10.1:5244/NVMe%E7%A1%AC%E7%9B%98/UI%E6%A8%A1%E6%9D%BF/%E5%BC%80%E5%B1%8F/%E7%9B%BE%E7%89%8C%E6%92%95%E8%A3%82%E5%BC%80%E5%B1%8F%E5%8A%A8%E7%94%BB)。

`192.168.10.1` 是内网地址，访问设备需要接入能连通该地址的局域网或 VPN。其它 AI 使用的执行环境也需要具备这条网络连接。

## 2. 在网页中浏览和下载

1. 打开上面的 UI 模板目录链接。
2. 页面要求登录时，使用现有 AList 账号登录。目录另外设置了访问密码时，按页面提示输入目录密码。
3. 按需要进入子目录，点击图片、视频或 Markdown 文件预览。
4. 通过文件操作中的下载入口，将所需素材保存到电脑。
5. 开屏教程先阅读 `README.md`，再按顺序阅读原理、实现和排错文档。

当前 UI 模板根目录包含以下目录。

```text
/NVMe硬盘/UI模板/
├── wise提取/
├── wise配色卡片/
├── 开屏/
│   └── 盾牌撕裂开屏动画/
│       ├── README.md
│       ├── 01-原理与几何.md
│       ├── 02-Vue3完整实现.md
│       └── 03-调参与排错.md
└── 黑绿与白绿/
```

这份目录树展示的是资料入口。各素材目录中的具体文件以网页或 API 返回的列表为准。

### 上传自己的文档和素材

进入准备存放文件的目录，使用当前账号可用的上传入口选择本地文件。上传完成后刷新目录，再打开文件确认内容。需要归档一组教程时，可以先建立文件夹，再上传对应的 Markdown 和配图。

上传到相同路径的同名文件可能替换已有内容，执行前确认目标目录和文件名。

## 3. 把 UI 资料用于前端项目

使用参考图时，先确定需要复用的配色、布局、字号、圆角和间距，再落实到当前项目的组件和样式中。使用背景图片时，把原图下载到项目静态资源目录，并通过项目内路径引用。

例如，在 Vue / Vite 项目中，将背景保存为 `public/backgrounds/ui-background.png`，CSS 可以这样引用。

```css
.page-background {
  background: url('/backgrounds/ui-background.png') center / cover no-repeat;
}
```

`public` 下的文件从网站根路径提供，所以这里的引用路径以 `/backgrounds/` 开头。[Vite 静态资源说明](https://vite.dev/guide/assets.html#the-public-directory)

当前 PassEPEE 项目的开屏背景由 `src/preferences.ts` 管理，`src/components/AppSplash.vue` 读取选中的背景。需要复用盾牌撕裂动画时，可以结合 AList 上的教程和项目中的 [本地开屏教程](splash-animation/README.md) 阅读。

## 4. 用 API 列出文件，用 WebDAV 下载原文

本地脚本可以先登录取得 token，再列出目录。获取文件详情时，可调用 `POST /api/fs/get` 读取文件信息和 `raw_url`。下面示例使用到的登录与文件接口均有官方文档说明。[登录 API](https://alist-repo.github.io/docs/guide/api/auth.html), [文件 API](https://alist-repo.github.io/docs/guide/api/fs.html)

| 操作 | 请求方式和路径 | 认证与参数 |
| --- | --- | --- |
| 登录 | `POST /api/auth/login` | JSON 中传 `username`、`password` |
| 列出目录 | `POST /api/fs/list` | `Authorization` 请求头放 token，JSON 中传目录 `path` 等参数 |
| 获取文件信息 | `POST /api/fs/get` | `Authorization` 请求头放 token，JSON 中传文件 `path` 和目录 `password` |
| 下载 Markdown 原文 | `GET /dav/完整文件路径` | 使用 AList 账号和密码进行 HTTP Basic 认证 |

`Authorization` 的值直接使用登录结果中的 `data.token`。接口返回后，既要检查 HTTP 状态，也要检查 JSON 中的业务 `code` 是否为 `200`。

目录接口里的 `password` 表示目录访问密码。示例中的目标目录使用空字符串，登录账号的密码在登录请求中传入。

### 当前服务读取 Markdown 的处理方法

本次实测中，`README.md` 对应的 `raw_url` 返回了 `text/html`。通过 WebDAV 下载同一文件时，返回了 `text/markdown`，取得的字节与本地原文一致。因此，脚本或 AI 需要阅读、保存完整 Markdown 时，可直接使用 `/dav/` 加完整文件路径。

WebDAV 使用与网页相同的账号和密码。当前版本中，读取还取决于账号的 WebDAV 读取权限。[AList WebDAV 说明](https://alist-repo.github.io/docs/guide/webdav.html)

### 可复制运行的 Python 示例

先安装依赖。

```powershell
python -m pip install requests
```

将下面代码保存为 `alist_ui_demo.py`。运行时输入账号和密码，脚本会列出 UI 根目录，并把开屏教程的 `README.md` 原文下载到当前目录下的 `alist-ui-downloads` 文件夹。

```python
import getpass
from pathlib import Path, PurePosixPath
from urllib.parse import quote

import requests


BASE_URL = 'http://192.168.10.1:5244'
UI_ROOT = '/NVMe硬盘/UI模板'
REMOTE_FILE = UI_ROOT + '/开屏/盾牌撕裂开屏动画/README.md'

username = input('AList 用户名: ').strip()
password = getpass.getpass('AList 密码: ')

session = requests.Session()
session.trust_env = False


def post_api(endpoint, payload):
    response = session.post(
        BASE_URL + endpoint,
        json=payload,
        timeout=(5, 30),
    )
    response.raise_for_status()
    result = response.json()
    if result.get('code') != 200:
        raise RuntimeError(
            f"AList 请求失败，业务码 {result.get('code')}，"
            f"消息 {result.get('message')}"
        )
    return result['data']


login = post_api('/api/auth/login', {
    'username': username,
    'password': password,
})
session.headers['Authorization'] = login['token']

listing = post_api('/api/fs/list', {
    'path': UI_ROOT,
    'password': '',
    'page': 1,
    'per_page': 100,
    'refresh': False,
})
for item in listing.get('content') or []:
    kind = '目录' if item['is_dir'] else '文件'
    print(f"[{kind}] {item['name']}")

# WebDAV 单独使用账号密码认证，并对完整路径进行 URL 编码。
with requests.Session() as webdav:
    webdav.trust_env = False
    response = webdav.get(
        BASE_URL + '/dav' + quote(REMOTE_FILE, safe='/'),
        auth=(username, password),
        timeout=(5, 30),
    )
    response.raise_for_status()
    if 'text/html' in response.headers.get('Content-Type', '').lower():
        raise RuntimeError('服务器返回了 HTML，请检查 WebDAV 地址与账号权限。')

    output_dir = Path('alist-ui-downloads')
    output_dir.mkdir(exist_ok=True)
    output_file = output_dir / PurePosixPath(REMOTE_FILE).name
    output_file.write_bytes(response.content)
    print(f'已下载到 {output_file.resolve()}')
```

执行脚本。

```powershell
python alist_ui_demo.py
```

读取其它资料时，修改 `REMOTE_FILE` 为对应的完整文件路径即可。目录文件超过一页时，继续增加 `page` 并读取后续列表。示例中的 `trust_env = False` 让请求直接连接内网服务，适用于本机已有代理环境变量的情况。

## 5. 通过 WebDAV 客户端访问

需要用文件管理工具浏览资料时，选择支持 WebDAV 的客户端，填写以下信息。

| 字段 | 填写内容 |
| --- | --- |
| 完整服务器地址 | `http://192.168.10.1:5244/dav/` |
| 主机，适用于分开填写的客户端 | `192.168.10.1` |
| 协议 | HTTP |
| 端口 | `5244` |
| 路径 | `/dav/` |
| 用户名和密码 | 现有 AList 账号和密码 |

连接后进入 `NVMe硬盘/UI模板`。如果客户端支持完整远程路径，也可以直接定位到 `/dav/NVMe硬盘/UI模板`。[AList WebDAV 配置说明](https://alist-repo.github.io/docs/guide/webdav.html)

## 6. 交给其它 AI 的使用说明

可将下面内容连同需要完成的前端任务一起提供给其它 AI。

```text
前端 UI 参考资料位于内网 AList。
服务地址为 http://192.168.10.1:5244
资料根目录为 /NVMe硬盘/UI模板
开屏教程位于 /NVMe硬盘/UI模板/开屏/盾牌撕裂开屏动画

先确认执行环境可以连通该内网地址，再使用已提供的 AList 账号登录。
通过 /api/fs/list 查看实际目录和文件名，再选择与本次任务相关的资料。
需要读取 Markdown 原文时，使用 /dav/ 加完整路径，以账号密码进行 Basic 认证。
本服务的 Markdown raw_url 实测会返回 HTML，读取时检查响应内容类型。
将选定的图片下载到当前项目，再结合参考图和教程实现组件与样式。
```

## 7. 常见问题

| 现象 | 处理方法 |
| --- | --- |
| 浏览器或脚本连接超时 | 检查当前设备到 `192.168.10.1:5244` 的内网连接和 AList 服务状态 |
| API 的 HTTP 状态正常，但操作失败 | 查看 JSON 中的 `code` 和 `message`，核对登录状态、路径和目录权限 |
| 账号可登录，却看不到 UI 目录 | 检查账号允许访问的根路径，以及当前是否进入 `/NVMe硬盘/UI模板` |
| WebDAV 返回 401 或 403 | 核对账号密码和 WebDAV 读取权限 |
| 中文文件名访问失败 | 先通过目录接口取得准确名称，再对 URL 路径编码，例如 `quote(path, safe='/')` |
| 下载 Markdown 后得到 HTML | 使用 WebDAV 原文读取方式，检查路径中的 `/dav/` 前缀和响应类型 |
| 上传后列表暂未更新 | 在网页刷新目录，或为目录接口传入 `refresh: true` 后重新读取 |

## 本次核对记录

- 现有账号登录成功，能够列出 UI 模板根目录及开屏教程目录。
- 开屏教程目录包含 `README.md` 和 3 篇实现文档。
- 同一篇 Markdown 的 `raw_url` 返回 HTML，WebDAV 返回原文，下载内容的 SHA-256 与本地文件一致。

本文中的网页导航采用通用操作描述，具体按钮位置以当前部署的 AList 页面为准。
