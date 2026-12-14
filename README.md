# 油价看板

一个托管在 GitHub Pages 的静态油价查看器：全国 31 省 92 / 95 / 98 / 0 号汽油的**当前挂牌价**、**调价窗口阶梯走势**与**各省横向对比**，可按省份、标号、时间区间筛选，移动端友好。

**线上地址**：<https://zuoshiyue.github.io/oil-price-viewer/>

## 功能

- **当前油价**：四个标号的大数字卡片 + 最近一次调价幅度（涨红跌绿，带 ↑/↓）+ 最近调价日；「定位我的省份」按钮**显式点击后**才请求 ipinfo，不会自动发第三方请求
- **走势**：**阶梯线（step-after）**——价格在调价日跳变、期间保持不变，直线插值会画出不存在的中间价，所以不画；圆点标出各调价窗口的实际挂牌价
- **区间统计条**：区间涨跌（含涨跌幅）、最高价与日期、最低价与日期
- **交互式图例**：点击图例即增删标号，与标号 chips、曲线双向同步；Brent 叠加也可单独开关
- **叠加 Brent 国际原油日线**（右轴，美元/桶）——与油价单位不同，只看走势关系；右轴有独立刻度与单位标注
- **各省对比表**：31 省 + 全国参考均价同表，可按任一标号或「较全国」差额排序、可搜索、**点任意行即可把上方图表切到该省**，当前省高亮
- **图表键盘可用**：图表容器聚焦后用 ←/→ 逐窗口读数，Home / End 跳到首尾，Esc 关闭浮层
- **URL 可分享**：省份、标号、区间、叠加开关、搜索词与排序全部写进 hash，刷新与分享都能还原
- **深浅色主题**：跟随系统，可手动切换并记忆；两种主题共用同一套标号身份色

## 数据源与口径

| 项 | 说明 |
| --- | --- |
| 主价格源 | [金投网 cngold 城市油价](https://quote.cngold.org/oil/youjia.html)（`datacenter.cngold.org/city_oil/all_price_by_year/`），31 省 × 全部调价窗口 |
| 辅助源 | [腾讯财经外盘](https://qt.gtimg.cn/q=hf_CL,hf_OIL)（原油现价）、[金投网行情](https://quote.cngold.org/)（Brent 日 K） |
| 价格口径 | 发改委挂牌价，**生效日**口径（公告日 = 生效日 − 1 天），非加油站实际成交价 |
| 全国参考均价 | 31 省算术平均，某省某标号无值时不参与该标号均价；与实际零售价可能有差异 |
| 每吨幅度 | 只显示上游给出的元/吨，不做元/升折算（折算需要密度假设） |
| 89 号汽油 | 仅部分省份有（乙醇汽油区），无值省份显示 `—` |
| 不调价窗口 | 发改委"不作调整"的窗口数据源也写一行且涨跌为 0；"最近调价"一律取**最近一次价格实际变化**的窗口 |

## 数据更新机制

- **常驻调度每 15 分钟**抓一次上游 → 校验 → 合并历史 → 提交 `data/oil-prices.json` → 自动部署 Pages
  - `.github/workflows/keepalive.yml` 维持这条节奏：它在运行期间用 `workflow_dispatch` 接力唤醒自己，单次最长 5.5 小时、连续维持 20 小时
  - `schedule`（cron `7 */5 * * *`）只负责把链路重新点着 —— GitHub 的定时调度器对这个账号实测只有约 1.7 次/天（间隔 10~19.5 小时），靠它顶不住 15 分钟节奏
  - 目标工作流还在排队或执行时跳过当拍，避免运行堆积
- 快照在仓库里**累积合并**：上游只滚动保留最近约一年的窗口，历史窗口在仓库里不丢
- **失败保护**：上游回退、窗口数异常、数组长度不齐 → 不写文件、保留旧快照、Action 失败便于告警
- 浏览器首屏只读**同源快照**（约 60 KB）；仅当快照超过 6 小时或点击「刷新」时才直连上游做实时补齐，失败则保留快照并提示——**不会白屏**

## 技术约束

- **零运行时依赖、零构建步骤、无 CDN、无图表库**：纯静态 HTML / CSS / JS，图表是自绘 SVG
- 所有 `import` 带 `?v=` 版本参数，发版统一递增
- 前端逻辑拆成 `logic.js`（纯函数）/ `chart.js`（画图）/ `view-state.js`（URL 与表格状态）/ `app.js`（装配），node 与浏览器共用同一份实现
- 交互控件都是原生 `<select>` / `<button>` / `<input>`，可键盘操作、焦点环可见
- 深浅两套主题的所有文本/非文本配对满足 WCAG 对比度，由 `tools/check-contrast.mjs` 校验（同时校验 token 与样式表不漂移）

## 本地开发

```bash
npm test                                # 全部单元与契约测试（零依赖，node --test）
node tools/check-contrast.mjs           # 对比度 + token 一致性校验
python3 -m http.server 8899 --directory .   # 本地预览 http://localhost:8899/
node scripts/fetch-oil-prices.mjs       # 手动抓一次数据（--dry-run 只看不写）
```

## 部署

首次部署（已完成）：

```bash
gh repo create oil-price-viewer --public --source=. --remote=origin --push
gh api -X POST repos/zuoshiyue/oil-price-viewer/pages -f source[branch]=main -f source[path]=/
```

之后由 `.github/workflows/deploy.yml` 全自动：定时抓数据 → 有变化就提交 → 部署 Pages。

## 维护须知

- **CN 访问**：`*.github.io` 在国内访问可能偏慢，属 GitHub Pages 固有限制
- **schedule 停摆**：公开仓库 60 天无活动会静默停用定时任务；`keepalive.yml` 的自接力链路同样能兜住这类停摆。若整条链路也没了，手动触发一下即可：
  ```bash
  gh workflow run keepalive.yml --repo zuoshiyue/oil-price-viewer
  ```
- 仓库无任何密钥；抓取脚本只用 Node 20 内置模块，零第三方依赖

## 目录结构

```
.github/workflows/   ci.yml（测试）+ deploy.yml（抓取/提交/部署）+ keepalive.yml（常驻调度，每 15 分钟触发 deploy.yml）
scripts/             抓取 CLI 与纯函数库（含单测）
assets/              前端：logic.js / chart.js / view-state.js / app.js / styles.css（含单测）
data/                快照产物（入库，累积历史）
test/                快照数据契约测试
tools/               对比度与 token 一致性校验
docs/superpowers/    设计文档与实施计划
```
