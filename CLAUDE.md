# uTools NPM Search 插件

## 项目概述
uTools 模板插件（list 模式），通过子输入框实时搜索 npm 包，展示包名、版本、描述、周下载量。
点击搜索结果项，用系统默认浏览器打开对应 npm 包页面，然后隐藏 uTools 窗口。

## 技术约束
- 模板插件模式（`mode: "list"`），由 uTools 原生渲染列表，无自定义 HTML
- preload.js 中可使用 Node.js API（uTools 基于 Electron，preload 环境支持 CommonJS + Node.js 16.x）
- 代码注释用中文

## 文件结构
```
utools-npm-search/
├── plugin.json   # 插件配置（无 main 字段，使用模板模式）
├── preload.js    # 预加载脚本，通过 window.exports 导出列表模式
├── logo.png      # 插件图标（256x256 占位）
└── CLAUDE.md
```

## 模板插件架构

通过 `window.exports` 导出功能，uTools 原生管理列表渲染、窗口高度、键盘导航、深色模式：

```js
window.exports = {
  'npm-search': {
    mode: 'list',
    args: {
      placeholder: '搜索 npm 包...',
      enter: (action, callbackSetList) => { /* 进入时清空列表 */ },
      search: (action, searchWord, callbackSetList) => { /* 搜索回调 */ },
      select: (action, itemData) => { /* 选中回调 */ },
    },
  },
};
```

列表项格式：`{ title, description, data }` —— `data` 会原样传递给 `select` 回调。

## npm Registry API

### 搜索包
```
GET https://registry.npmjs.org/-/v1/search?text={keyword}&size=10
```
响应：`{ objects: [{ package: { name, version, description, links: { npm } } }] }`

### 获取周下载量（可选，失败静默跳过）
```
GET https://api.npmjs.org/downloads/point/last-week/{packageName}
```
响应：`{ downloads: 12345678 }`

## 编码要求
- 搜索输入做 debounce（300ms），避免频繁请求
- 用 searchSeq 序列号丢弃过期异步结果，防止竞态
- 两阶段渲染：先展示包信息，再异步补充下载量
- 下载量请求失败时静默跳过，不影响主流程
- 下载量数字做千分位格式化（如 12,345,678）
