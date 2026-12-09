# Waft 官网

这里是 [waftmail.app](https://waftmail.app/) 的源码。官网提供中英文产品介绍、交互式邮箱演示和五种桌面安装包。站点由 Vite 构建为静态文件，通过 Cloudflare Workers Static Assets 发布。

## 本地开发

使用仓库根目录 `.nvmrc` 指定的 Node.js 和 pnpm 10.32.0。从仓库根目录执行以下命令。

```sh
cd web
pnpm install --frozen-lockfile
pnpm dev
```

开发服务默认位于 `http://localhost:4319`。运行 `pnpm build` 会先做 TypeScript 检查，再把生产文件写入 `web/dist/`。在同一目录运行 `pnpm preview`，可在 `http://localhost:4320` 检查构建结果。

## 内容与入口

| 要修改的内容 | 文件 |
| --- | --- |
| 首页结构、中文文案和下载区 | `index.html` |
| 英文文案与语言切换 | `src/i18n.ts` |
| 页面布局和交互 | `src/styles.css`、`src/main.ts` |
| 邮箱演示、信件和背景动画 | `src/mock.ts`、`src/letter.ts`、`src/scene/` |
| 下载按钮、平台识别和发行信息 | `src/download.ts`、`vite.config.ts` |
| 隐私页、站点图和缓存策略 | `public/privacy.html`、`public/sitemap.xml`、`public/_headers` |

修改首页文字时，同时更新对应的英文翻译。修改下载区时，同时检查 Apple 芯片 Mac、Intel Mac、Windows x64、Linux DEB 和 Linux AppImage 五个入口。

## 下载与发版

构建时从仓库根目录的 `package.json` 读取桌面版版本号，作为接受下载信息的最低版本。浏览器获取 GitHub 最新正式版的完整资产列表后，下载区显示五个安装包直链、版本和发布日期。页面初次加载、脚本关闭或接口不可用时，五个入口都打开 GitHub 的最新正式版页面。

1. 确认桌面版已公开，GitHub Release 已包含两个 DMG、Windows 安装器、DEB 和 AppImage。[桌面发版手册](../docs/releasing.md)
2. 检出该版本的源码，在 `web/` 运行 `pnpm install --frozen-lockfile` 和 `pnpm build`。
3. 使用有权部署现有 `waftmail` Worker 的 Cloudflare 账户，在 `web/` 运行 `wrangler deploy --config wrangler.jsonc`。配置中的域名为 `waftmail.app` 和 `www.waftmail.app`。
4. 打开两个域名的下载区，核对显示的版本和五个安装包的标签、文件名，再与 Release 附带的 `SHA256SUMS.txt` 比对。另在 GitHub 发布接口不可用时核对五个入口均指向最新正式版页面。[官网下载区](https://waftmail.app/#download) · [GitHub 最新正式版](https://github.com/peng2132/WaftMail/releases/latest)
