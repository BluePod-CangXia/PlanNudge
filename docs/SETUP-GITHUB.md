# 维护者手册 ①：GitHub 仓库设置

> 这份文档是给维护者（你）照着做的操作清单，不是给普通用户看的。
> 官网相关操作见 [SETUP-WEBSITE.md](SETUP-WEBSITE.md)。

## 0. 主体信息（已替换为真实值，别再改回占位符）

仓库里现在没有占位符。下面是当前真实取值；将来换主体或换域名，下面每个位置都要一起改，否则安装包
属性、协议头和文档会互相矛盾：

| 项 | 取值 | 出现位置 |
| --- | --- | --- |
| GitHub 账号 | `BluePod-CangXia` | README、SECURITY、CONTRIBUTING、TRADEMARK、`package.json`（repository / bugs）、`.github/**` |
| 官网 / 下载页 | `https://bluepod.com.cn/plannudge.html` | README、PRIVACY、EULA、INSTALL-AND-SAFETY、`package.json`（homepage / author.url） |
| 版权持有人 | `Zhuo Wang` | `LICENSE`、`package.json` 的 `author.name`、`electron-builder.en.json` / `electron-builder.zh.json` 的 `copyright` |

自检（三条都应零输出；改动后重打包，安装包里的协议页才会跟着更新）：

```powershell
git grep -n -e 'plannudge\.com' -e 'github\.com/plannudge' -e '2026 PlanNudge'
```

产品名 `PlanNudge` 与 `appId` `com.plannudge.app` 保持原样：`appId` 是应用身份，改了等于换一款
软件，装过的机器上会并存两份、升级也接不上。

## 1. 首次推送前

```powershell
git status                       # 确认 dist/、node_modules/ 没被跟踪
git remote add origin https://github.com/BluePod-CangXia/PlanNudge.git
git branch -M main
git add -A
git commit -s -m "feat: initial open-source release with legal docs and English-first README"
git push -u origin main
```

检查项：

- `git ls-files | Select-String -Pattern '\.exe$|dist/'` **应该没有任何输出**（安装包不进仓库，
  走 Releases）。
- `git ls-files` 里应该有：`LICENSE`、`README.md`、`README.zh-CN.md`、`THIRD-PARTY-NOTICES.md`、
  `SECURITY.md`、`TRADEMARK.md`、`CONTRIBUTING.md`、`CODE_OF_CONDUCT.md`、`CHANGELOG.md`、
  `.gitattributes`、`electron-builder.en.json`、`electron-builder.zh.json`、`docs/` 下 8 个文档、
  `.github/` 下 6 个文件（3 个 issue 模板 + PR 模板 + 2 个 workflow）。
- 单文件 < 50 MB，仓库 < 100 MB（GitHub 硬限制；超出要上 Git LFS）。

## 2. 仓库 About 面板（决定别人第一眼看到什么）

点仓库右上角 ⚙️ **Edit repository details**：

- **Description**：
  `An offline Windows desktop reminder widget. No account, no network, no telemetry.`
- **Website**：`https://bluepod.com.cn/plannudge.html`
- **Topics**（逐个添加）：
  `electron` `windows` `reminder` `todo` `desktop-widget` `countdown` `offline` `privacy`
  `mit-license` `tray-icon` `chinese`
- ☑️ **Releases**、☑️ **Packages**（可选）、☑️ **Discussions**（推荐：把提问与 issue 分开）
- **Social preview**：上传一张 1280×640 的图（面板截图 + 名字），否则分享链接时是空白灰块。

## 3. License 徽标能不能显示

GitHub 通过仓库根目录的 `LICENSE` 文件识别协议。本仓库已有 `LICENSE`（MIT 全文），并且
`package.json` 里的 `"license": "MIT"` 与之一致，推送后仓库首页右侧会自动显示 **MIT license**。

如果没显示，通常是：文件名叫 `LICENSE.md` 以外的变体、文件不在根目录、或大小写写成 `License`。
保持 `LICENSE` 这个准确文件名即可。

## 4. 分支保护（防止自己手滑 force-push 到 main）

Settings → **Rules → Rulesets → New ruleset → New branch ruleset**：

- Target branches：`main`
- ☑️ Restrict deletions ☑️ Block force pushes
- ☑️ Require a pull request before merging（单人项目可以只在你想让 CI 跑通再合并时开启）
- ☑️ Require status checks to pass → 选 `CI / Syntax, metadata and smoke test`

## 5. 安全设置（社区版免费）

Settings → **Code security and analysis**：

| 开关 | 建议 | 理由 |
| --- | --- | --- |
| Dependabot alerts | 开 | Electron 出 CVE 时第一时间知道 |
| Dependabot security updates | 开 | 自动提 PR 升 `electron` |
| Dependabot version updates | 开 | 加 `.github/dependabot.yml` 更好控节奏 |
| Secret scanning | 开 | 免费公开仓库；防止误提交 token |
| Push protection | 开 | 提交时直接拦住密钥 |
| CodeQL / code scanning | 可不开 | 单人 Electron 项目收益有限，开了会长期刷告警 |
| Private vulnerability reporting | **必开** | `SECURITY.md` 里的私密报告链接依赖它生效 |

`SECURITY.md` 里写的是 GitHub Security Advisories 链接
（`/security/advisories/new`），它只有在上面「Private vulnerability reporting」开启后才是有效入口。

## 6. Releases：发布一个版本（英文版为主）

### 方式 A：让 GitHub Actions 打包（推荐，第一次用最好先本地验证一遍）

```powershell
git tag -a v1.1.0 -m "PlanNudge 1.1.0"
git push origin v1.1.0
```

`.github/workflows/release.yml` 会在 windows-latest 上 `npm ci` → `npm run dist:en -- --publish never`，
产物是 `dist/PlanNudge-1.1.0-Setup.exe` 和同名 `.sha256`；同一个 step 里还会生成
`dist/RELEASE-NOTES.md`（正文里的 SHA-256 是从刚打好的 exe 现算的，不会和附件对不上），随后
`softprops/action-gh-release` 创建 Release 并附上 exe + `.sha256`，正文取自那个文件。

`--publish never` 不能省：不带它时 electron-builder 一看到 tag 就会自己先建 Release（正文为空），
后面的 step 只能补文件、补不回正文。正文模板在 workflow 的 build step 里，发版前按 CHANGELOG
把「新增 / 修复」几段手动补到 Release 描述里即可（模板本身只保证下载、校验和文档链接部分正确）。

前置条件：Settings → **Actions → General → Workflow permissions** 选
**Read and write permissions**（否则创建 Release 会 403）。

### 方式 B：本地打包后手动上传

```powershell
$env:ELECTRON_MIRROR = 'https://registry.npmmirror.com/-/binary/electron/'
$env:ELECTRON_CUSTOM_DIR = '{{ version }}'
$env:ELECTRON_BUILDER_BINARIES_MIRROR = 'https://registry.npmmirror.com/-/binary/electron-builder-binaries/'
npm run dist:en
Get-FileHash .\dist\PlanNudge-1.1.0-Setup.exe -Algorithm SHA256 | Format-List
```

`npm run dist:en` 用的是 `electron-builder.en.json`（英文界面 + 英文许可页 + 英文产品名
`PlanNudge`）；官网的中文版用 `npm run dist:zh`（`npm run dist` 只是它的别名）。这两个配置文件是
打包设置的**唯一真源**——根目录 `package.json` 里已经**没有** `build` 段，免得出现「改了配置、
打包却仍按旧设置」的情况。发 GitHub Release 时只上传英文包；中文包文件名带 `-zh-CN-` 后缀，容易区分。

然后在 Releases → Draft a new release：tag `v1.1.0`、标题 `PlanNudge 1.1.0`、正文模板：

```markdown
## PlanNudge 1.1.0

English build (default UI language: English). 中文版请到官网下载：https://bluepod.com.cn/plannudge.html

### Download
- `PlanNudge-1.1.0-Setup.exe` (Windows 10/11 x64, ~250 MB installed)

### Verify (unsigned build — SmartScreen will warn)
SHA-256: <粘贴上面的哈希>
```powershell
Get-FileHash .\PlanNudge-1.1.0-Setup.exe -Algorithm SHA256
```

### Changes
- ...
```

**每个 Release 都必须带 SHA-256**：这是「无签名安装包」唯一可验证的完整性凭据，README 和官网
都指向它。

## 7. 让仓库「像个正经项目」的其余小事

- **Pin 仓库**到个人主页（Profile → Customize your pins）。
- **Discussions** 开启后发一条置顶公告：「How to verify your download」。
- **`.github/dependabot.yml`**（可选）：
  ```yaml
  version: 2
  updates:
    - package-ecosystem: npm
      directory: "/"
      schedule: { interval: monthly }
      open-pull-requests-limit: 3
  ```
- **不要**给仓库加 `npm publish` 工作流：`package.json` 是 `"private": true`，本项目不做 npm 包。
- **不要**开启 GitHub Pages 放安装包（Pages 有 1 GB/站点与流量限制，且违反「只有 Releases 与
  官网是官方渠道」的承诺）。文档站如需，只放 Markdown 渲染。

## 8. 开源后要守的几条自律

1. 任何 PR 合并前必须 `npm run smoke` 通过（CI 里的 smoke 是 advisory，别把它当唯一凭据）。
2. 动到 `src/`、`assets/`、`build/` 的提交，发布前在干净目录克隆一次重新打包，确认「源码能构建」。
3. 收了外部贡献就保持 DCO（`git commit -s`）；**不要**引入 CLA——CLA 会让「以后想换协议」变复杂，
   而 MIT + DCO 已经够用。
4. 商标不在 MIT 授权范围内，看到有人用 PlanNudge 名义发布改动版，先友好沟通、要求改名，别直接
   上升到投诉；`TRADEMARK.md` 已经把规则写清楚了。
