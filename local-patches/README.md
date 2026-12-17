# 本仓库的修改说明

本仓库是 [flizzywine/dsh-tavern](https://github.com/flizzywine/dsh-tavern)（DSH-Tavern）的**非官方修改版**，不是原作者发布的版本。
原项目以 GNU AGPL-3.0 发布（见根目录 `LICENSE`），本修改版同样以 AGPL-3.0 发布，完整源码即本仓库。

## 怎么运作

`main` 分支 = 上游最新 `main` + 本目录里的补丁，由工作流 `.github/workflows/follow-upstream.yml` 自动生成：

1. 每小时（第 41 分）检查一次上游，有新提交就取最新上游。GitHub 的定时经常推迟或直接丢掉（2026-12-13 连续 5 个整点没跑），所以另有一个 Linux 兜底脚本，见下面「定时兜底」；
2. 运行 `node local-patches/apply.mjs . --ci` 打上全部修改，再用 `check.mjs` 检查；
3. 通过后强推到本仓库 `main`，再单独触发上游自带的 `publish-runtime-manifest.yml`（用新提交里的工作流定义）发布更新包到 `runtime-archive-main`，并等它跑完；
4. 任何一步失败都不推送、不发布，并开 issue 通知。

本仓库的 DSHT 会从本仓库检查和下载更新（补丁「更新地址改成我们的仓库」），所以装好后更新到的都是带着这些修改的版本。

`local-patches/UPSTREAM` 记录当前 `main` 基于的上游提交。每次生成的提交说明里有补丁日志。

## 定时兜底

`local-patches/kick-follow-upstream.sh` 放在一台常开的 Linux 机器上，每小时运行一次：上游 `main` 的最新提交和 `local-patches/UPSTREAM` 不一样，且工作流不在运行、50 分钟内也没启动过时，就手动触发「跟随上游」（不勾 force）。已经是最新时只做两次只读的 API 调用。

- 依赖 bash、curl、jq；
- 令牌：fine-grained PAT，只授权本仓库，Actions 读写、Contents 只读，写进 `~/.config/dsh-follow-upstream.env`（`GH_TOKEN=...`，权限 600）；
- 先跑 `./kick-follow-upstream.sh --dry-run` 确认，再用 cron（`55 * * * *`）或脚本末尾注释里的 systemd 用户定时器定时运行；
- 日志在 `~/.local/state/dsh-follow-upstream.log`。

工作流自己的定时保留，和脚本互为兜底：脚本看到 50 分钟内刚跑过就跳过，工作流也设了同一时间只跑一个，不会重复。

## 修改清单（AGPL-3.0 第 5 条要求的修改声明）

修改自 2026-12-12 起，详见 `apply.mjs` 里每个补丁的说明：

| 修改 | 涉及文件 |
| --- | --- |
| 「游戏准备」窗口在有开局表单时加宽到 970px | `tavern-plugin/lib/client-assets/tavern.css`、`tavern-plugin/lib/client.js` |
| 后台变量结算：模型把文本多包一层 JSON 引号时去掉这一层 | `tavern-plugin/lib/domain/mvu-background-settlement.js` |
| 开局表单模板可以运行卡片脚本（仅在「信任人物卡」打开时），并提供 `window.dshOpening` 接口 | `tavern-plugin/lib/domain/opening-setup.js`、`card-opening-previews.js`、`card-opening-runtime.js`、`tavern-plugin/lib/client.js`、`tavern-plugin/src/client/features/opening-setup-template.js`、`opening-setup-form.js` |
| 更新检查、更新包下载、按提交号取资源改到本仓库 | `tavern-plugin/lib/application-updater.js`、`install.ps1`、`install.sh`、`bin/launcher-environment.mjs`、`bin/install-next-plugin.ps1`、`bin/application-update.mjs`、`tavern-plugin/lib/domain/tavern-runtime-assets.js`、`full-prompt-template-assets.js` |
| 发布工作流只由同步工作流触发，发布序号高于上游，不部署 GitHub Pages（本仓库没开 Pages，DSHT 读不到 `dist-latest.json` 时按分支取清单）；上游其他工作流（发布启动器、网站等）在本仓库删除 | `.github/workflows/` |

`lib/client.js` 是直接按位置修改的构建产物；`src/` 里同步做了同样的修改，方便阅读，但 `lib/client.js` 并不是从修改后的 `src/` 重新构建的。

## 开局表单脚本接口

模板里的 `<script>` 在「信任人物卡」打开时运行，可以用：

- `dshOpening.fields`、`values`、`shown`、`busy`：只读；
- `dshOpening.set(key, value)`：写字段值；
- `dshOpening.start()`：开局，走 DSHT 自己的校验和开局流程；
- 事件 `dsh-opening-ready`（接口装好）、`dsh-opening-change`（值或状态变化）。

脚本不运行时（原版 DSHT，或关了「信任人物卡」），卡片应退回 `<dsh-field>` / `<dsh-start>` 版本。

## 改补丁

1. 改 `apply.mjs`（每个补丁 = 找到上游的一段代码 → 换成我们的版本，必须恰好匹配一处）；
2. 在一份最新上游上运行 `node local-patches/apply.mjs <目录> --ci` 和 `node local-patches/check.mjs <目录>` 确认通过；
3. 推送到 `main` 后，在 Actions 里手动运行「跟随上游」并勾选 force，重新生成并发布。

本机 `G:\DSH-Tavern\local-patches` 有一份副本，只作手动备用（`重新打补丁.cmd`）。那里的 `kick-follow-upstream.ps1` 是早先的 Windows 兜底，没有注册计划任务，已由上面的 Linux 脚本代替。
