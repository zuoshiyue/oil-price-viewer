# 油价看板 · Oil Price Viewer

> 发改委 92/95/98/0 号挂牌价看板：31 省对比、Brent 原油走势叠加，数据由 GitHub Actions 常驻调度自动校验，**内容有变化才写入快照**。纯静态站点，零依赖、零构建。

🔗 在线站点：<https://zuoshiyue.github.io/oil-price-viewer/> · 源码：<https://github.com/zuoshiyue/oil-price-viewer>

## ✨ 核心能力

- 31 省挂牌价对比 + Brent 原油走势叠加 + 最近调价记录，按「先看结论 → 再看走势 → 最后查明细」排列
- 图表自绘 SVG、键盘可用；省份 / 标号 / 区间 / 叠加 / 搜索 / 排序全部写进 URL hash，可分享还原
- 常驻调度抓取 → 校验 → 合并历史 → 内容指纹判定变化才提交快照 → 自动部署，快照累积不丢
- 首屏只读同源快照（约 60 KB），不白屏；过期或手动刷新才直连上游补齐
- 深浅双主题，所有文本/非文本配对满足 WCAG 对比度

## 🧩 页面与交互

- **图表**：时间区间切换，←/→ 逐窗口读数，Home / End 跳首尾，Esc 关闭浮层
- **省份对比表**：点任意行即可把上方图表切到该省，当前省高亮；可按任一标号或「较全国」差额排序、可搜索
- **最近调价记录**：列出各标号最近 8 次实际调价（跳过不调价窗口）的元/吨幅度，数据源只给单边幅度时按标号分列展示
- **复制链接**：顶栏一键复制当前视图（含筛选与省份）的分享 URL；深链同样可从地址栏直接还原
- **深浅主题**：跟随系统，可手动切换并记忆；两套主题共用同一套标号身份色

## 🔧 数据源与口径

| 项 | 说明 |
| --- | --- |
| 主价格源 | [金投网 cngold 城市油价](https://quote.cngold.org/oil/youjia.html)（`datacenter.cngold.org/city_oil/all_price_by_year/`），31 省 × 全部调价窗口 |
| 辅助源 | [腾讯财经外盘](https://qt.gtimg.cn/q=hf_CL,hf_OIL)（原油现价）、[金投网行情](https://quote.cngold.org/)（Brent 日 K） |
| 备用源 | [新浪财经外盘](https://hq.sinajs.cn/list=hf_CL,hf_OIL)（原油现价，腾讯解析失败时自动回退） |
| 价格口径 | 发改委挂牌价，**生效日**口径（公告日 = 生效日 − 1 天），非加油站实际成交价 |
| 全国参考均价 | 31 省算术平均，某省某标号无值时不参与该标号均价；与实际零售价可能有差异 |
| 每吨幅度 | 只显示上游给出的元/吨，不做元/升折算（折算需要密度假设） |
| 89 号汽油 | 仅部分省份有（乙醇汽油区），无值省份显示 `—` |
| 不调价窗口 | 数据源也写一行且涨跌为 0；「最近调价」一律取最近一次价格实际变化的窗口 |
| 定位省份 | 「定位我的省份」按钮**显式点击后**才请求 ipinfo，不自动发第三方请求 |
| 走势画法 | **阶梯线（step-after）**——价格在调价日跳变、期间保持不变，直线插值会画出不存在的中间价，所以不画 |

## 🔄 数据更新机制

- **常驻调度**抓上游 → 校验 → 合并历史 → **内容指纹判定是否需要写盘** → 自动部署 Pages
  - `.github/workflows/deploy.yml` 抓取步骤失败自动重试（最多 3 次、间隔 20 秒）
  - `.github/workflows/keepalive.yml` 维持节奏：约每 30 分钟用 `workflow_dispatch` 接力触发一次；数据没变时只刷新 `checkedAt`（校验心跳），`generatedAt` 只在数据真正变化时更新，避免每轮抓取都产生数据 commit
  - `schedule`（cron `7 */5 * * *`）只负责把链路重新点着 —— GitHub 定时调度器对这个账号实测约 1.7 次/天，靠它顶不住短间隔节奏
  - 目标工作流还在排队或执行时跳过当拍，避免堆积
- 快照在仓库里**累积合并**：上游只滚动保留约一年窗口，历史窗口在仓库里不丢
- **失败保护**：上游回退（字段/日期/品种名校验不通过）、省份数不足、窗口数异常、数组长度不齐 → 主表失败时不写文件、保留旧快照、Action 失败便于告警；原油现价腾讯解析失败自动回退新浪，Brent 日线清洗乱序与脏值
- **数据源降级可见**：各源状态写入快照 `meta.sourceStatus`，页面底部与元信息栏会标注「数据源降级」与沿用旧值的项
- 浏览器首屏只读同源快照；仅当快照校验时间超过 6 小时或点击「刷新」时才直连上游补齐，失败保留快照并提示

## 🏗 项目结构

```
.github/workflows/   ci.yml（测试）+ deploy.yml（抓取/提交/部署）+ keepalive.yml（常驻调度）
scripts/             抓取 CLI 与纯函数库（含单测）
assets/              logic.js / chart.js / view-state.js / app.js / styles.css（含单测）
data/                快照产物（入库，累积历史）
test/                快照数据契约测试
tools/               对比度与 token 一致性校验
docs/superpowers/    设计文档与实施计划
```

## 🚀 快速开始

```bash
npm test                                # 全部单元与契约测试（零依赖，node --test）
node tools/check-contrast.mjs           # 对比度 + token 一致性校验
python3 -m http.server 8899 --directory .   # 本地预览 http://localhost:8899/
node scripts/fetch-oil-prices.mjs       # 手动抓一次数据（--dry-run 只看不写）
```

## 📦 部署

仓库 Settings → Pages → Source 选 GitHub Actions。之后由 `.github/workflows/deploy.yml` 全自动：定时抓数据 → 有变化就提交 → 部署 Pages。

公开仓库 60 天无活动会静默停用定时任务，`keepalive.yml` 的自接力链路能兜住；若整条链路也没了，手动触发：

```bash
gh workflow run keepalive.yml --repo zuoshiyue/oil-price-viewer
```

## 🛠 技术约束

- **零运行时依赖、零构建步骤、无 CDN、无图表库**：纯静态 HTML / CSS / JS，图表自绘 SVG
- 所有 `import` 带 `?v=` 版本参数，发版统一递增
- 前端逻辑拆成 `logic.js`（纯函数）/ `chart.js`（画图）/ `view-state.js`（URL 与表格状态）/ `app.js`（装配），node 与浏览器共用同一份实现
- 交互控件都是原生 `<select>` / `<button>` / `<input>`，可键盘操作、焦点环可见
- 仓库无任何密钥；抓取脚本只用 Node 20 内置模块
- CN 访问 `*.github.io` 在国内可能偏慢，属 GitHub Pages 固有限制
