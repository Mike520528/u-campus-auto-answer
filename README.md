# U校园 自动答题

一个脚本猫（ScriptCat / Tampermonkey）用户脚本：在 U校园 教材页、单元测试、阶段检测页上**识别题目 → 让大模型生成答案 → 填进页面**，可选自动提交。

跑在你自己的浏览器里，用的是你自己的登录态和你自己的 API Key。

## 覆盖的题型（8 类）

| 题型 | 页面上的样子 | 脚本怎么处理 |
|---|---|---|
| 单项/多项选择 | `.question-common-abs-choice`，A/B/C/D 选项 | 让模型返回字母，脚本点 `.option.selected` |
| 选词填空（Banked cloze） | 词库 + 段落里若干 `span.fe-scoop > input` | 模型返回一空一个词，逐空填 `input` |
| 短语变形填空 | 同上结构，Directions 要求 "change the form" | 同上，模型按语境变形 |
| 填空 / 写作 / 翻译 | `textarea.question-inputbox-input` | 模型返回整句，写进 textarea |
| 段落匹配 | 每个空一个 antd 下拉，候选是 Para. 1~7 | 模型返回段落号，逐空选下拉 |
| 搭配 / 选词完形 | 每个空自带一份互不相同的候选 | 模型按空返回候选词 |
| 拖拽排序 / 配对 | react-sortable-hoc，左词右释 | 模型返回配对顺序，脚本逐条拖放 |
| 听力 | 先抓音频，本地 ASR 转成文字再作答 | 需本机跑 `asr_server.py`（可选） |

考卷里出现新题型时脚本会报「本页没有识别到题目」，不会乱填。

## API Key：必须你自己填

**仓库和脚本里没有任何 key。** 脚本默认 `模型.apiKey` 为空，不填 key 时脚本能识别题目但不会生成答案，面板会提示。

1. 去 [platform.deepseek.com](https://platform.deepseek.com) 申请一个 DeepSeek key（几块钱能用很久）。
2. 脚本猫管理面板 → 「U校园 自动答题」→「设置」→「模型」分组 → 填进 `apiKey`。
3. 默认模型 `deepseek-chat`，温度 0.2，一般不用改。用中转站的话把 `endpoint` 填成 OpenAI 兼容地址。

Key 只存在你自己浏览器的脚本存储里（`GM_setValue`），不上传到任何地方，请求只发给你填的接口地址。**别把 key 贴进 issue、聊天或任何文件里。**

## 题库机制：做得越多，正确率越高

脚本自带一个**本地题库**（存在脚本存储的 `题库` 键里，脚本分发时**是空的**——不含任何现成题目）。

工作方式是**边做题边攒库**：

1. 每道题先用题干+选项去题库里查（`bankGet`）。**命中就直接填，零 token、零等待**，这题等于秒答。
2. 没命中才调大模型生成答案，填进页面。
3. 交卷后脚本读页面判分（`currentScoreRatio`）。**只有判分 ≥99.9% 的页面**，脚本才把这一页的题目+答案写进题库（`watchGate`）；判分没拿满就不入库——**答错的答案永远不会固化**。
4. 库里已有的条目如果所在页面判分 <100%，下次遇到会自动重答（重新调模型），不会死守旧答案。

所以：**你做得越多，题库越满，命中率越高，答题越快越省 token**——第一遍每题都调模型，之后同样的题越来越多直接命中。这也是为什么别人拿到的脚本是空题库：每个人的题库都是自己做题攒出来的，带着别人的题库等于替别人做了题，还可能混入没验证过的答案。

题库可以导出/导入（面板「题库」按钮，或控制台 `uca:bank export` / `uca:bank import`），换浏览器时把自己的库搬过去即可。

## 听力（可选）

听力题靠本地 ASR 转写音频：

```
pip install faster-whisper
python asr_server.py --model base.en --port 8765
```

设置里 `听力.asrUrl` 默认 `http://127.0.0.1:8765`。不开 ASR 听力题会跳过，其余 7 类题型不受影响。

## 安装

### 方式一：脚本猫（推荐）

1. 装 [脚本猫](https://scriptcat.org/)（v1.5.0+ 才认 `==UserConfig==` 配置块）。
2. 把 `u-campus-auto-answer.user.js` 拖进浏览器窗口，或在脚本猫管理面板里「导入脚本」。
3. 首次安装会让你确认权限：`GM_xmlhttpRequest`（调模型）、`GM_getValue`/`GM_setValue`（存设置）、`GM_addStyle`（面板样式）、`GM_notification`、`GM_log`、`window.onurlchange`。

### 方式二：用 sctl 命令行装

```bash
sctl install "<仓库目录>/u-campus-auto-answer.user.js"
```

会弹出脚本猫的安装确认页，需要你本人点一下「安装 / 更新」（这一步不能自动化，扩展页面不允许脚本注入）。

### 方式三：Tampermonkey

同样拖入即可，配置项会显示成原始变量名（Tampermonkey 不认 `==UserConfig==`），在「设置」里手填。

## 配置

脚本猫管理面板 → 「U校园 自动答题」→「设置」：

| 分组 | 项 | 说明 |
|---|---|---|
| 模型 | `endpoint` | 留空 = DeepSeek 官方；中转站填 OpenAI 兼容地址 |
| 模型 | `apiKey` | **你自己填**，脚本不带 key |
| 模型 | `model` | 默认 `deepseek-chat` |
| 模型 | `temperature` | 默认 0.2，越低越稳 |
| 听力 | `asrUrl` | 本地 ASR 地址，默认 `http://127.0.0.1:8765` |
| 行为 | `autoSubmit` | 关（默认）时只填入，你检查完手动点「提 交」；开则填完自动提交 |
| 行为 | `delayMs` | 每题间隔，默认 600 ms |
| 行为 | `gateOnScore` | 交卷后判分 ≥99.9% 才把答案写进题库（默认开，防错答案固化） |

## 使用

打开 U校园 的教材页或单元测试页，右下角会出现一个小面板：

1. **识别并作答本页** —— 扫描当前可见页签上的题目，逐题调模型、填答案（命中题库的直接填）。
2. **提交** —— 点页面底部的「提 交」（两个汉字之间有空格，脚本用 `/提\s*交/` 匹配）。
3. **停止** —— 中途叫停。

一道题填完会在面板日志里留一行「第 n 题：B ✓」之类。填错了可以直接在页面上改，脚本不会覆盖你已经手改过的输入。

## 几个坑

- **浏览器翻译会毁掉英文原文**。Edge/Chrome 自动翻译后，题干元素的 `innerHTML` 变成中文译文加 `_msttexthash`，英文原文在 DOM 里已经不存在，词形辨析题直接失去意义。脚本会检测这种状态并拒绝执行，提示你先点地址栏的「文A」图标 →「显示原文」。
- **切换题型页签后，上一页的 DOM 还在文档里（只是 `display:none`）**。脚本用 `getClientRects().length > 0` 过滤可见性，只处理当前页签的题。
- **刷新不丢答案**。U校园 把已填内容存在服务端草稿里，刷新后题目里仍是上次的内容。
- **答案需要你自己核对**。模型生成的主观题（翻译、写作）尤其要读一遍再提交。
- **只用你自己的账号**。脚本不改任何成绩判定逻辑，只填答案。

## 给其他 agent 用

这个仓库同时是一个 skill，`SKILL.md` 里写了「怎么装、怎么验证、怎么调试」的操作流程。给 agent 接：

```bash
git clone https://github.com/Mike520528/u-campus-auto-answer ~/.agents/skills/u-campus-auto-answer
```

私有仓库需要先认证：`gh auth login`，或用 `https://<token>@github.com/Mike520528/u-campus-auto-answer` 拉。

## 文件

| 文件 | 说明 |
|---|---|
| `u-campus-auto-answer.user.js` | 脚本本体，单文件，无依赖，**自带空题库** |
| `asr_server.py` | 听力题的本地 ASR 转写服务（可选） |
| `SKILL.md` | 给 AI agent 看的操作手册 |
| `安装说明.md` | 给同学看的一页纸 |

## 现状

版本 0.8.2。本机实测：Vocabulary Exercise 1/2、Banked cloze、Reading comprehension、Translation、Task 改写、段落匹配、拖拽配对、时间轴填空八类页面全部识别正确，填入值与注入值逐项一致。本机题库 200+ 条（判分验证后入库），**仓库分发的是空题库，不含任何题目数据**。

**未验证**：真实提交后的判分回写在全部题型上的稳定性、`currentScoreRatio` 判分正则对异常页面的鲁棒性、DeepSeek 接口在同学机器上的连通性。

## 关于 `@namespace`

脚本头部写的是 `https://github.com/nai-xu/u-campus-auto-answer`，是早期地址。脚本猫用「`@name` + `@namespace`」生成脚本 UUID，改这个值会让升级变成「另装一个新脚本」。保持原值不动——如果你之前在别的地址装过同名脚本，两者会并存，删掉旧的那个即可。
