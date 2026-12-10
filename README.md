# 自选行情助手（股息 / 基金）

一个无需构建的 Chrome MV3 扩展：跟踪自选股行情与 TTM 股息率，管理自选基金的盘中预测、历史净值与定投批次。同一份网页代码也可作为 H5 使用，并附带 Capacitor Android 壳工程。

## 功能

- **股票**：实时行情、TTM 股息率、持仓市值 / 年股息 / 平均股息率 / 浮动盈亏、分组与批量管理、全列排序
- **基金**：预测涨跌（按重仓股实时涨跌自算，前十大之外的仓位用基准指数回归补足；ETF 联接按跟踪标的计算）、分时估值、历史净值、累计收益、预测准确率核对
- **定投**：按历史净值自动记录批次、单笔 / 持仓均价止盈提醒、定投回测
- **图表**：分时、日 / 周 / 月 K、BOLL，支持 5 / 15 / 30 分钟周期与 MACD / KDJ / RSI 副图
- **通用**：股票与基金各一套分组、列显隐、列排序、`chrome.storage.sync` 多设备同步
- **刷新**：工作日 09:15–15:35 交易时段自动刷新，休市后停止

## 界面预览

自选股行情与股息：

![自选股列表](docs/screenshots/stock-list.png)

自选基金与定投批次：

![自选基金列表](docs/screenshots/fund-list.png)

![定投批次](docs/screenshots/dca-panel.png)

个股详情（BOLL + MACD / KDJ / RSI 副图）：

![个股详情](docs/screenshots/stock-detail.png)

## 安装（Chrome / Edge）

1. 下载仓库 ZIP 并完整解压
2. 打开 `chrome://extensions`，右上角开启「开发者模式」
3. 点击「加载已解压的扩展程序」，选择包含 `manifest.json` 的目录
4. 固定扩展图标即可使用，首次打开是空的，自行添加股票 / 基金

不需要 `npm install` 或任何构建步骤。

## 目录结构

```
manifest.json        扩展清单（MV3）
popup.html/css/js    弹窗界面与主逻辑
background.js        后台定时任务、定投批次同步与通知
js/                  行情接口、图表、定投模型、存储等模块
icons/               扩展图标
scripts/sync-www.mjs 将网页代码同步到 app/www
app/                 Capacitor Android 壳工程与 H5 副本
```

## H5 与 Android

- `node scripts/sync-www.mjs` 会把根目录网页代码复制到 `app/www`
- Android 工程位于 `app/android`，包名 `com.stockdiv.helper`，用 Android Studio 或 Gradle 构建
- 签名密钥、`local.properties` 等本机文件已被 `.gitignore` 排除，需自行配置

## 数据来源

行情、分时与 K 线来自腾讯（`qt.gtimg.cn`、`ifzq.gtimg.cn` 等）；分红、基金信息与历史净值来自东方财富（`datacenter.eastmoney.com`、`fundmobapi.eastmoney.com`、`fund.eastmoney.com`）。以上均为公开接口，可能随时调整；本扩展与上述平台无关联。

## 隐私

自选、分组与设置仅保存在浏览器 `chrome.storage`；登录 Chrome 后通过账号同步，不经过任何自建服务器。扩展不包含统计或追踪代码。

## 说明

本项目仅供个人学习与自用，不构成任何投资建议；行情数据可能存在延迟或缺失，请以官方数据为准。
