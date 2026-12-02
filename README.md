# PassEPEE
## About this  project
This is the front end for PassEPEE.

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
