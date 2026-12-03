// ==UserScript==
// @name         U校园 自动答题
// @namespace    https://github.com/nai-xu/u-campus-auto-answer
// @version      0.8.2
// @description  U校园教材/单元测试/阶段检测：识别选择、选词填空、填空/写作、翻译、听力（音频转写后作答），调用大模型生成答案并填入
// @author       Nai Xu
// @match        https://ucontent.unipus.cn/*
// @match        https://uai.unipus.cn/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addStyle
// @grant        GM_notification
// @grant        GM_log
// @grant        GM_listValues
// @grant        window.onurlchange
// @connect      api.deepseek.com
// @connect      *
// @connect      127.0.0.1
// @connect      localhost
// @connect      birdflock.unipus.cn
// @connect      ucampus.cdn.unipus.cn
// @run-at       document-idle
// @noframes
// ==/UserScript==

/* ==UserConfig==
模型:
  endpoint:
    title: 接口地址（留空=DeepSeek 官方）
    description: 中转站填 OpenAI 兼容地址，如 https://xxx.com/v1/chat/completions
    default: ''
  apiKey:
    title: API Key
    description: 官方或中转站的 key，只存在本机脚本存储
    type: password
    default: ''
  model:
    title: 模型
    default: deepseek-chat
  temperature:
    title: 温度
    type: number
    min: 0
    max: 2
    default: 0.2
听力:
  asrUrl:
    title: 本地转写服务地址
    description: 听力题靠它把音频转成文字。先运行 scriptcat/asr_server.py，默认 http://127.0.0.1:8765
    default: http://127.0.0.1:8765
  asrTimeout:
    title: 单段音频转写超时(秒)
    description: 长音频用 base.en 大约 5 秒转完 80 秒素材，给足余量即可
    type: number
    min: 10
    max: 600
    default: 180
行为:
  autoSubmit:
    title: 生成后自动提交
    description: 关掉时只填入，由你检查后手动点「提 交」
    type: checkbox
    default: false
  delayMs:
    title: 每题间隔(毫秒)
    type: number
    min: 0
    max: 20000
    default: 600
==/UserConfig== */

(function () {
  "use strict";

  const SEL = {
    reply: ".question-common-abs-reply",
    choiceWrap: ".question-common-abs-choice",
    stem: ".ques-title",
    option: ".option",
    caption: ".caption",
    optionText: ".content",
    inputbox: ".question-inputbox",
    inputboxBody: ".question-inputbox-body",
    inputHeader: ".question-inputbox-header",
    input: "textarea.question-inputbox-input, input.question-inputbox-input",
    bankedScope: ".question-abs-material-banked-cloze",
    bankedScoop: ".question-material-banked-cloze-scoop",
    bankedWord: ".question-material-banked-cloze-reply .option",
    scoop: ".fe-scoop",
    scoopNo: ".question-number",
    scoopInput: ".comp-abs-input input",
    scoopSelect: ".scoop-select-wrapper .ant-dropdown-trigger",
    scoopChoice: ".scoop-select-wrapper i",
    dropdown: ".scoop-select-dropdown",
    directions: ".layout-direction-container",
    passage: ".question-common-abs-material",
    submit: "footer a.btn",
    modalBtn: ".ant-modal button",
    // 拖拽排序 / 配对题（react-sortable-hoc）：左边一列词、右边一列可拖动的释义
    sequence: ".sequence-view",
    sequenceWrapper: ".sortable-list-wrapper",
    sequenceItem: ".sequence-reply-view-item-text",
    sequenceNo: ".sortable-list-question-no",
    // 听力题：一个 .question-basic 里既有长音频材料，又有若干道附带的单选题
    group: ".question-basic, .question-abs-basic-scoop-content",
    audioMaterial: ".question-common-abs-material",
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let stopRequested = false;

  /* ---------------- 面板 ---------------- */

  GM_addStyle(`
    #uca-panel{position:fixed;right:18px;bottom:18px;z-index:2147483000;width:290px;
      font:13px/1.5 -apple-system,"Microsoft YaHei",sans-serif;color:#e8e8e8;
      background:#1f2330;border:1px solid #333a4d;border-radius:10px;
      box-shadow:0 8px 24px rgba(0,0,0,.35);overflow:hidden}
    #uca-panel header{display:flex;align-items:center;justify-content:space-between;
      padding:8px 10px;background:#262b3b;cursor:pointer}
    #uca-panel header b{font-weight:600;font-size:13px}
    #uca-panel header span{opacity:.6;padding:0 4px}
    #uca-body{padding:10px}
    #uca-status{min-height:32px;margin-bottom:8px;color:#9fb0d0;word-break:break-all;white-space:pre-wrap}
    #uca-bankbar{font-size:12px;color:#8b98b3;margin:-4px 0 6px}
    #uca-bankbar b{color:#7dd3a0;font-weight:600}
    #uca-panel button{width:100%;margin-top:6px;padding:7px 8px;border:0;border-radius:6px;
      background:#3b82f6;color:#fff;font-size:13px;cursor:pointer}
    #uca-panel button.ghost{background:#333a4d;color:#c9d2e4}
    #uca-panel button:disabled{opacity:.45;cursor:not-allowed}
    #uca-log{max-height:120px;overflow:auto;margin-top:8px;font-size:12px;color:#8b98b3;
      border-top:1px solid #2c3242;padding-top:6px}
    #uca-log div{padding:1px 0;word-break:break-all}
  `);

  const panel = document.createElement("div");
  panel.id = "uca-panel";
  panel.innerHTML = `
    <header><b>U校园 自动答题</b><span data-act="toggle">—</span></header>
    <div id="uca-body">
      <div id="uca-status">准备就绪</div>
      <div id="uca-bankbar">题库 <b id="uca-bankcount">—</b> 条</div>
      <button data-act="run">识别并作答本页</button>
      <button data-act="submit" class="ghost">提交</button>
      <button data-act="bank" class="ghost">题库 · 统计/导出</button>
      <button data-act="stop" class="ghost">停止</button>
      <div id="uca-log"></div>
    </div>`;

  const statusEl = panel.querySelector("#uca-status");
  const logEl = panel.querySelector("#uca-log");

  const setStatus = (text) => (statusEl.textContent = text);
  // 题库条数常驻显示，不用点按钮才看得到；每次写库后刷新一次
  function refreshBankCount() {
    const el = document.getElementById("uca-bankcount");
    if (!el) return;
    try {
      el.textContent = String(Object.keys(bankLoad()).length);
    } catch (_) {
      el.textContent = "?";
    }
  }
  function log(text) {
    const line = document.createElement("div");
    line.textContent = text;
    logEl.appendChild(line);
    logEl.scrollTop = logEl.scrollHeight;
    GM_log("[U校园] " + text, "info");
  }
  function mount() {
    if (!document.getElementById("uca-panel")) document.body.appendChild(panel);
    refreshBankCount();
  }

  /* ---------------- 关闭遮挡弹窗 ---------------- */

  function dismissModals() {
    let n = 0;
    document.querySelectorAll(SEL.modalBtn).forEach((b) => {
      if (/我知道了|知道了|确定|关闭/.test(b.innerText || "")) {
        b.click();
        n++;
      }
    });
    return n;
  }

  /* ---------------- 通用工具 ---------------- */

  // 切页签后 React 会把旧页签的 DOM 留在文档里（只是 display:none），
  // 不过滤可见性就会把上一页的题重复算进来
  function visible(el) {
    return !!el && el.getClientRects().length > 0;
  }

  function readDirections() {
    for (const el of document.querySelectorAll(SEL.directions)) {
      if (!visible(el)) continue;
      const t = ((el.innerText || "") || "").trim();
      if (t) return t.slice(0, 1500);
    }
    return "";
  }

  // 阅读理解类页面在题目之外还有一篇共享正文（.question-common-abs-material），
  // 不带进 prompt 模型就没法答词义题和推断题
  function readPassage(exclude) {
    let best = "";
    document.querySelectorAll(SEL.passage).forEach((el) => {
      if (!visible(el) || (exclude && el.contains && exclude.has(el))) return;
      const t = ((el.innerText || "") || "").trim();
      if (t.length > best.length) best = t;
    });
    return best.slice(0, 3000);
  }

  // 把段落里的空替换成 __1__ 这样的标记（按 DOM 顺序编号，与页面上的 1) 2) 对得上，
  // 不用页面自己的 .question-number —— 实测它取到的是 0，会导致编号错位）
  function passageWithMarks(scope) {
    const clone = scope.cloneNode(true);
    clone.querySelectorAll(SEL.scoop).forEach((s, i) => {
      const holder = document.createElement("span");
      holder.textContent = " __" + (i + 1) + "__ ";
      s.replaceWith(holder);
    });
    return (clone.textContent || "").replace(/\s+/g, " ").trim().slice(0, 2600);
  }

  // 空位在页面上有三种形态，只能靠内部 DOM 分辨：
  //   input  —— 时间轴/表格类填空（Task 1），空本身是一个 <input>
  //   select —— 段落匹配（Task 3），空是一个 antd 下拉，候选藏在 scoop 内不可见的 <i> 里
  //   plain  —— Banked cloze，空是个被正文盖住的 span，交给原来的 banked 分支
  function scoopKind(s) {
    if (s.querySelector(SEL.scoopInput)) return "input";
    if (s.querySelector(SEL.scoopSelect)) return "select";
    return "plain";
  }

  // 候选列表写在 scoop 内部一个 visibility:hidden 的 div 里，textContent 照样能读到
  function scoopOptions(s) {
    return Array.from(s.querySelectorAll(SEL.scoopChoice))
      .map((i) => (i.textContent || "").trim())
      .filter(Boolean);
  }

  // 段落匹配的候选长成 Para. 1 / Paragraph 3 / 段落4 这样；搭配题的候选是普通单词。
  // 只用来区分「共用一套候选」和「每空各一套」，判错也不致命——下面还有 perScoop 是否相同兜着。
  function isParaOption(text) {
    const t = String(text || "").trim().toLowerCase();
    if (!t) return false;
    return /^(para(graph)?\s*[.\-:]?\s*\d+|段落\s*\d+|\d+)$/.test(t);
  }

  // 一串空位的最近公共祖先，就是承载题目的那块内容（Task 1 是时间轴表格）
  function commonAncestor(nodes) {
    if (!nodes.length) return null;
    let anc = [];
    for (let p = nodes[0].parentElement; p; p = p.parentElement) anc.push(p);
    for (let i = 1; i < nodes.length; i++) {
      const chain = new Set();
      for (let p = nodes[i].parentElement; p; p = p.parentElement) chain.add(p);
      anc = anc.filter((a) => chain.has(a));
      if (!anc.length) return null;
    }
    return anc[0];
  }

  // Task 1（时间轴填空）和 Task 3（段落匹配）这两类题落不进已有三条分支：
  // 它们既没有 .question-abs-material-banked-cloze，也没有 .question-inputbox，
  // 唯一的共同点是「一个 reply 容器里排着一串 .fe-scoop」。
  function scanScoopTasks(tasks, claimed) {
    document.querySelectorAll(SEL.reply).forEach((reply) => {
      if (!visible(reply)) return;
      const scoops = Array.from(reply.querySelectorAll(SEL.scoop)).filter(visible);
      if (!scoops.length) return;
      if (scoops.some((s) => claimed.has(s))) return;

      const kinds = scoops.map(scoopKind);
      if (kinds.some((k) => k === "plain")) return;

      const host = commonAncestor(scoops) || reply;
      const passage = passageWithMarks(host);
      const picks = scoops.map((s, i) => ({ no: String(i + 1), el: s }));

      if (kinds.every((k) => k === "select")) {
        // 同为「下拉选一个」，但有两类完全不同的题：
        //   match —— 段落匹配，所有空共用同一份候选（Para. 1 ~ Para. 7），题干是判断句；
        //   pick  —— 搭配/完形，每个空自带一份**互不相同**的候选（deserved|expressed），
        //            问的是「这里该填哪个词」。
        // 以前一律按 match 处理，模型被要求返回「段落号」，候选却是单词，
        // 于是整题填不进去（实测 6 空全落空）。
        const perScoop = scoops.map((s) => scoopOptions(s));
        const shared =
          perScoop.length > 0 &&
          perScoop.every((o) => o.join("|") === perScoop[0].join("|"));
        const paraLike =
          perScoop[0].length > 0 && perScoop[0].every((o) => isParaOption(o));
        if (shared && paraLike) {
          scoops.forEach((s) => claimed.add(s));
          tasks.push({ kind: "match", options: perScoop[0], scoops: picks, passage });
          return;
        }
        if (perScoop.every((o) => !o.length)) return;
        scoops.forEach((s) => claimed.add(s));
        tasks.push({ kind: "pick", optionsList: perScoop, scoops: picks, passage });
      } else if (kinds.every((k) => k === "input")) {
        const withInput = picks
          .map((p) => ({ no: p.no, input: p.el.querySelector(SEL.scoopInput) }))
          .filter((p) => p.input);
        if (!withInput.length) return;
        scoops.forEach((s) => claimed.add(s));
        tasks.push({ kind: "fillblank", scoops: withInput, passage });
      }
    });
  }

  /* ---------------- 拖拽排序 / 配对题 ---------------- */

  // 题型长这样（Exercise 2 Match each word with its correct definition）：
  //   .sortable-list-wrapper
  //     .sortable-list-question-no        ×7   1. beautification / 2. characterization ...
  //     .sequence-reply-view-item-text    ×7   A. the adaptation of ... / C. the act of ...
  // 右边这一列是**可拖动的**，用户要把它们拖成与左边单词一一对应的顺序。
  // DOM 里 item 与 no 交替排列（no,item,no,item...），item 靠顺序隐式对应第 n 个空，
  // 所以"答案"就是左边那一列当前自上而下的字母序列。
  function scanSequenceTasks(tasks, claimed) {
    document.querySelectorAll(SEL.sequence).forEach((view) => {
      if (!visible(view) || claimed.has(view)) return;
      const itemEls = Array.from(view.querySelectorAll(SEL.sequenceItem)).filter(visible);
      if (itemEls.length < 2) return;
      const noEls = Array.from(view.querySelectorAll(SEL.sequenceNo)).filter(visible);
      if (noEls.length !== itemEls.length) return; // 结构不认识就别抢
      if (itemEls.some((e) => claimed.has(e))) return;

      const words = noEls.map((e, i) => {
        const t = (e.innerText || "").trim();
        return t.replace(/^\s*\d+\s*[.、)]\s*/, "") || "第" + (i + 1) + "项";
      });
      const letters = itemEls.map((e) => {
        const m = (e.innerText || "").trim().match(/^([A-Z])\s*[.、)]/);
        return m ? m[1] : "";
      });
      const chain = itemEls.map((e) => (e.innerText || "").trim().replace(/\s+/g, " "));
      if (letters.some((x) => !x)) return;

      itemEls.forEach((e) => claimed.add(e));
      claimed.add(view);
      // 这一块没有共享阅读材料，题干就在 noEls 里，原样带过去
      tasks.push({
        kind: "sequence",
        view,
        words,
        letters,
        texts: chain,
        passage: noEls.map((e, i) => (i + 1) + ". " + words[i]).join("\n"),
      });
    });
  }

  /* ---------------- 听力音频分类 ---------------- */

  // 一组长音频里其实混着好几种音轨，只有 duration>20s 的才是素材，
  // 带 _数字 后缀的短音轨是「本题的提问」，question.mp3 是题号提示音。
  // 靠转写逐条验证过（p_10107722 那组）：
  //   bbgtcs_11161350507.mp3 4.35s → "How many subjects of the study were involved?"
  //   ojjpqn_11161350507.mp3 2.80s → "What are the findings of the study?"
  //   cjisuq_11161421635.mp3 5.38s → "...what are you advised to do when you feel angry?"
  // 门槛必须低到 1.5s —— 2.80s 那条一旦被漏掉，后面所有题的提问就整体错位。
  // 随机名（RiSo6pCw / wsfQ4Tg6 这类 5~6 秒）是「The following questions are based on…」
  // 引导语，不是任何一题的提问，靠「没有 _数字 后缀」把它们排除掉。
  function audioKind(a) {
    const name = ((a.currentSrc || a.src || "").split("?")[0].split("/").pop() || "").toLowerCase();
    const dur = Number(a.duration);
    if (!isFinite(dur) || dur <= 0) return "unknown";
    if (name === "question.mp3") return "sep";
    if (dur >= 20) return "material";
    if (/_\d+\.mp3$/.test(name) && dur >= 1.5) return "prompt";
    return "skip";
  }

  function audioUrl(a) {
    return a.currentSrc || a.src || "";
  }

  // 页面刚打开就点「识别并作答」时，<audio> 的 metadata 往往还没加载完，
  // duration 是 NaN —— 这时整组听力会被判成 unknown 而漏掉。
  // 先把每个音频的 metadata 逼出来再扫，最多等 5 秒。
  function ensureAudioMetadata(maxWaitMs) {
    const pending = Array.from(document.querySelectorAll("audio")).filter((a) => !isFinite(Number(a.duration)));
    if (!pending.length) return Promise.resolve(0);
    return new Promise((resolve) => {
      // 用 Set 去重：loadedmetadata 和 error 理论上只会来一个，但一旦两个都触发，
      // 用计数器就会少减一次而提前 resolve，Set 天然幂等
      const waiting = new Set(pending);
      let timer = null;
      const settle = () => {
        if (waiting.size === 0) {
          clearTimeout(timer);
          resolve(pending.length);
        }
      };
      timer = setTimeout(() => resolve(pending.length - waiting.size), maxWaitMs || 5000);
      pending.forEach((a) => {
        const done = () => {
          waiting.delete(a);
          settle();
        };
        a.addEventListener("loadedmetadata", done, { once: true });
        a.addEventListener("error", done, { once: true });
        try {
          if (a.readyState < 1) a.load();
        } catch (_) {
          done();
        }
      });
    });
  }

  /* ---------------- 扫描题目 ---------------- */

  function readChoiceOptions(wrap) {
    const stem = ((wrap.querySelector(SEL.stem) || {}).innerText || "").trim();
    const options = Array.from(wrap.querySelectorAll(SEL.option)).map((o) => ({
      cap: ((o.querySelector(SEL.caption) || {}).innerText || "").trim(),
      text: ((o.querySelector(SEL.optionText) || {}).innerText || "").trim(),
      el: o,
    }));
    return { stem, options };
  }

  // 听力题：题目本身只写在音频里，DOM 上只有「1.」这样的编号，
  // 所以扫出来的是「一组素材 + 若干道待答的单选题」，答案要靠转写文本推出来
  function scanListening(tasks, claimed) {
    document.querySelectorAll(SEL.group).forEach((group) => {
      if (!visible(group)) return;
      const auds = Array.from(group.querySelectorAll("audio"));
      const materials = auds.filter((a) => audioKind(a) === "material");
      if (!materials.length) return;

      const prompts = auds.filter((a) => audioKind(a) === "prompt").map(audioUrl).filter(Boolean);
      const wraps = Array.from(group.querySelectorAll(SEL.choiceWrap)).filter(visible);
      if (!wraps.length) return;

      const questions = [];
      wraps.forEach((w) => {
        const q = readChoiceOptions(w);
        if (q.options.length) {
          questions.push(q);
          claimed.add(w);
        }
      });
      if (!questions.length) return;

      tasks.push({
        kind: "listening",
        material: audioUrl(materials[0]),
        prompts: prompts.slice(0, questions.length),
        questions,
        directions: (group.innerText || "").slice(0, 400),
      });
    });
  }

  function scan() {
    const tasks = [];
    const claimed = new Set();

    scanListening(tasks, claimed);
    scanScoopTasks(tasks, claimed);
    scanSequenceTasks(tasks, claimed);

    document.querySelectorAll(SEL.reply).forEach((node) => {
      if (!visible(node)) return;
      const choice = node.querySelector(SEL.choiceWrap);
      if (choice) {
        if (claimed.has(choice)) return;
        const q = readChoiceOptions(choice);
        if (q.stem && q.options.length) tasks.push({ kind: "choice", stem: q.stem, options: q.options });
        return;
      }
      // 简答题（Task 2）里 .question-inputbox 那层常常整个不可见甚至不存在，
      // 真正在页面上的是 .question-inputbox-body 和里面的 textarea，
      // 所以取不到就往上退一层，最后退回 node 本身。
      const box = node.querySelector(SEL.inputbox) || node.querySelector(SEL.inputboxBody) || node;
      const input = box.querySelector(SEL.input) || node.querySelector(SEL.input);
      if (input) {
        const head =
          box.querySelector(SEL.inputHeader) || node.querySelector(SEL.inputHeader);
        const stem = ((head || {}).innerText || "").trim();
        if (stem) tasks.push({ kind: "text", stem, input });
      }
    });

    document.querySelectorAll(SEL.bankedScope).forEach((scope) => {
      if (!visible(scope)) return;
      const raw = document.querySelectorAll(SEL.bankedWord);
      const words = Array.from(raw).map((w) => (w.innerText || "").trim()).filter(Boolean);
      const scoops = Array.from(scope.querySelectorAll(SEL.scoop)).map((s, i) => ({
        no: (((s.querySelector(SEL.scoopNo) || {}).innerText || "").replace(/\D/g, "")) || String(i + 1),
        input: s.querySelector(SEL.scoopInput),
      })).filter((s) => s.input);
      if (scoops.length) {
        tasks.push({
          kind: "banked",
          words,
          scoops,
          passage: passageWithMarks(scope.querySelector(SEL.bankedScoop) || scope),
        });
      }
    });

    return tasks;
  }

  function describe(tasks) {
    // fillblank / match 用「组数 + 空数」两个 key，不能跟 c[t.kind] 共用，
    // 否则一组 6 空会报成 7。
    const c = {
      choice: 0, text: 0, banked: 0,
      listening: 0, listenQ: 0,
      fillblank: 0, fillblankQ: 0,
      match: 0, matchQ: 0,
      pick: 0, pickQ: 0,
      sequence: 0, sequenceQ: 0,
    };
    tasks.forEach((t) => {
      c[t.kind]++;
      if (t.kind === "listening") c.listenQ += t.questions.length;
      if (t.kind === "fillblank") c.fillblankQ += t.scoops.length;
      if (t.kind === "match") c.matchQ += t.scoops.length;
      if (t.kind === "pick") c.pickQ += t.scoops.length;
      if (t.kind === "sequence") c.sequenceQ += t.letters.length;
    });
    const parts = [];
    if (c.listening) parts.push(c.listening + " 组听力（" + c.listenQ + " 题）");
    if (c.choice) parts.push(c.choice + " 选择题");
    if (c.banked) parts.push(c.banked + " 选词填空");
    if (c.fillblank) parts.push(c.fillblankQ + " 空时间轴填空");
    if (c.match) parts.push("段落匹配 " + c.matchQ + " 空");
    if (c.pick) parts.push("点选 " + c.pickQ + " 空");
    if (c.sequence) parts.push("拖拽排序 " + c.sequenceQ + " 项");
    if (c.text) parts.push(c.text + " 填空/写作");
    return parts.join(" + ") || "无题";
  }

  // 浏览器的自动翻译会把英文原文整段替换成中文（DOM 里只剩译文，原文拿不回来），
  // 题干一旦被翻，词形辨析题和听力选项就没法做了，所以先拦一道
  function uiIsTranslated() {
    const tabs = Array.from(document.querySelectorAll(".pc-header-tab-default"))
      .map((e) => (e.innerText || "").trim()).join("|");
    return /[\u4e00-\u9fff]/.test(tabs);
  }

  /* ---------------- 写页面 ---------------- */

  function setNativeValue(el, value) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, "value");
    if (desc && desc.set) desc.set.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function applyChoice(task, answer) {
    const letters = new Set(String(answer || "").toUpperCase().replace(/[^A-Z]/g, "").split(""));
    let hit = 0;
    task.options.forEach((o) => {
      if (letters.has(o.cap.toUpperCase())) {
        o.el.click();
        hit++;
      }
    });
    return hit;
  }

  function applyBanked(task, answers) {
    let hit = 0;
    task.scoops.forEach((s, i) => {
      const w = answers[i];
      if (w) {
        setNativeValue(s.input, String(w).trim());
        hit++;
      }
    });
    return hit;
  }

  function clickSubmit() {
    dismissModals();
    const btn = Array.from(document.querySelectorAll(SEL.submit)).find((a) => /提\s*交/.test(a.innerText || ""));
    if (!btn) {
      log("没找到「提 交」按钮");
      return false;
    }
    btn.click();
    log("已点击提交");
    return true;
  }

  /* ---------------- 本地题库 ----------------
   *
   * 结构：GM_getValue("题库") = { "<key>": {a:<答案>, t:<时间戳>, n:<命中次数>, s:<最近得分>} }
   * 全站一份，不按教材分域 —— key 里已经是「题型 + 题干归一化 + 题干哈希」，
   * 不同教材的题干天然不会撞；按域分会在 ucontent/uai 之间切换时读出空库。
   * key 故意不含选项顺序 —— 平台重排选项时仍能命中，
   * 但选择题答案存的是「选项文本」而不是字母，套用时按文本重新定位。
   */
  const BANK_KEY = "题库";
  // 得分低于这个百分比就认为答案不可靠，下次遇到同题重答；满分继续复用。
  // 注意：平台只给整页得分率，定位不到具体是哪一题错，所以同一页所有题都会被重答一次
  // —— 代价是几十个 token，换来"错答案不会被永久固化"。
  const RETRY_BELOW = 100;
  // 同一题最多重答几次。1 就够了：重答后旧判分已清空，不会再被判定不可靠。
  const MAX_RETRY = 1;

  // 仅用于诊断日志；存储不再按它分域（v0.6.2 起全站单键 BANK_KEY）。
  function bankScope() {
    // 地址里常见的教材标识：bookId / bookVersion / courseId，没有就用域名兜底
    const q = new URLSearchParams(location.search);
    const pick = (k) => q.get(k) || q.get(k.toLowerCase()) || "";
    const bookId = pick("bookId") || pick("book_id") || pick("courseId") || "";
    const ver = pick("bookVersion") || pick("version") || "";
    if (bookId) return (bookId + "/" + ver).replace(/[^\w\-./]/g, "");
    // 再往 DOM 里找一次（目录接口渲染出来的书名）
    const nameEl = document.querySelector(".book-name, .course-name, .content-title");
    const name = nameEl ? ((nameEl.innerText || "").trim().slice(0, 40)) : "";
    return (name ? "name/" + name : "host/" + location.hostname).replace(/[^\w\u4e00-\u9fff\-./]/g, "");
  }

  // 题干归一化：全角转半角、NFC、压空白、去首尾题号。只保留稳定信息，别把选项顺序带进来。
  function normalizeText(s) {
    let t = String(s == null ? "" : s);
    try {
      t = t.normalize("NFKC");
    } catch (_) {}
    return t
      .replace(/\r/g, "")
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201c\u201d]/g, '"')
      .replace(/[\u2013\u2014]/g, "-")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  // 题干里常混着页码、进度、分值这些会变的东西，剔掉再当 key
  function bankKey(kind, text) {
    let t = normalizeText(text);
    t = t
      .replace(/^\d+[.、)]\s*/, "")
      .replace(/\(?\d+\s*(?:of|\/)\s*\d+\)?/g, "")
      // 全角括号已经被 NFKC 折成半角了，这里只管半角写法：分值、本题分值
      .replace(/[（(]\s*\d+\s*(?:分|points?|pts?)\s*[)）]/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    // 太短的题干（"1." 之类）不做缓存，容易撞
    if (t.length < 6) return "";
    let h = 0x811c9dc5;
    for (let i = 0; i < t.length; i++) {
      h ^= t.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return kind + ":" + h.toString(36) + ":" + t.slice(0, 48);
  }

  function bankLoad() {
    // 题库不跟页面走。同一本书会在 ucontent.unipus.cn 和 uai.unipus.cn 之间切，
    // URL 有时带 bookId 有时不带，DOM 里的书名也不是每页都渲染 ——
    // 只要分域一变，读到的就是空库，看起来就像"题库被清零了"。
    // 所以全站只用一份：key 里已经带了题干哈希，不同教材的题干不会撞。
    let raw = GM_getValue(BANK_KEY, "");
    if (!raw) {
      // 第一次跑：把 0.6.1 及以前按 scope 分开存的旧数据合并迁移过来
      const merged = migrateOldBanks();
      if (Object.keys(merged).length) {
        GM_setValue(BANK_KEY, merged);
        return merged;
      }
      return {};
    }
    try {
      const o = typeof raw === "string" ? JSON.parse(raw) : raw;
      return o && typeof o === "object" ? o : {};
    } catch (_) {
      return {};
    }
  }

  // 把旧的「题库.<scope>」逐份并成一份，同 key 取时间戳更新的
  function migrateOldBanks() {
    const out = {};
    let names = [];
    try {
      names = (typeof GM_listValues === "function" ? GM_listValues() : [])
        .filter((k) => k.indexOf("题库.") === 0);
    } catch (_) {
      names = [];
    }
    names.forEach((name) => {
      const raw = GM_getValue(name, "");
      if (!raw) return;
      let o;
      try {
        o = typeof raw === "string" ? JSON.parse(raw) : raw;
      } catch (_) {
        return;
      }
      if (!o || typeof o !== "object") return;
      Object.keys(o).forEach((k) => {
        const theirs = o[k];
        if (!theirs) return;
        const mine = out[k];
        if (!mine || (theirs.t || 0) >= (mine.t || 0)) out[k] = theirs;
      });
    });
    return out;
  }

  function bankSave(data) {
    const keys = Object.keys(data);
    // 单本教材上到 4000 条就够用了，超了丢最久没用的，避免存储告警
    if (keys.length > 4000) {
      keys
        .sort((a, b) => (data[a].t || 0) - (data[b].t || 0))
        .slice(0, keys.length - 4000)
        .forEach((k) => delete data[k]);
    }
    GM_setValue(BANK_KEY, data);
    return Object.keys(data).length;
  }

  // 选择题答案不能只存字母：平台可能重排选项。存"正确选项的文本"，用时反查字母。
  function choiceSignature(task, letters) {
    const want = new Set(String(letters || "").toUpperCase().replace(/[^A-Z]/g, "").split(""));
    const picked = task.options.filter((o) => want.has((o.cap || "").toUpperCase()));
    return {
      texts: picked.map((o) => normalizeText(o.text)),
      letters: picked.map((o) => o.cap),
    };
  }

  function choiceLookup(task, entry) {
    const texts = (entry && entry.texts) || [];
    if (!texts.length) return "";
    const letters = [];
    for (const t of texts) {
      const hit = task.options.find((o) => normalizeText(o.text) === t);
      if (!hit) {
        // 选项文本被改了（版本不同），宁可当没命中交给模型，也别乱点
        return "";
      }
      letters.push(hit.cap);
    }
    return letters.join("");
  }

  // 一次作答的读缓存 → 用缓存 → 没命中问模型 → 回写缓存
  function bankGet(bank, kind, sig, entryCheck) {
    if (!sig) return null;
    const e = bank[sig];
    if (!e || !e.a) return null;
    if (entryCheck && !entryCheck(e)) return null;
    // 判过分但不满意的答案不能当"正确答案"复用 —— 否则你答错过一次，
    // 之后每次遇到这题都会把同一个错误答案填回去（题库反而固化了错误）。
    // 规则：s 有值且低于阈值 → 当未命中，重新问模型；每题最多重答 MAX_RETRY 次，防止死循环。
    if (typeof e.s === "number" && e.s < RETRY_BELOW && (e.r || 0) < MAX_RETRY) {
      e.r = (e.r || 0) + 1;
      e.t = Date.now();
      try { bankSave(bank); } catch (_) {}
      log("  ↳ 旧答案只得 " + e.s + "%，重新作答（第 " + e.r + "/" + MAX_RETRY + " 次）");
      return null;
    }
    e.n = (e.n || 0) + 1;
    return e;
  }

  function bankPut(bank, sig, payload) {
    if (!sig || !payload) return;
    const old = bank[sig] || {};
    const merged = Object.assign({}, old, payload, { t: Date.now(), n: (old.n || 0) + 1 });
    // 换了新答案，旧的判分就作废了：不清掉的话，新答案会顶着旧答案的 s，
    // 下次又因为 s 低被判定"不可靠"→ 无谓地重答一轮。
    if (!("s" in payload)) delete merged.s;
    bank[sig] = merged;
  }

  // 本题库里**每一个**新答案的入口。必须走这里，不要各自 bankLoad() 拿副本再写 ——
  // 副本写完不落盘，答案就随函数返回一起蒸发了（v0.6.0 就踩了这个坑）。
  // GM_setValue 是同步写，一题写一次的量级（几千条 JSON 几十 KB）完全扛得住。
  let _bankRecent = [];
  let _pendingBank = [];
  function bankWriteNow(sig, payload) {
    if (!sig || !payload) return null;
    const bank = bankLoad();
    bankPut(bank, sig, payload);
    const total = bankSave(bank);
    _bankRecent.push(sig);
    if (_bankRecent.length > 200) _bankRecent = _bankRecent.slice(-200);
    // 面板可能还没挂载（或本函数被外部单独调用），刷新失败不能影响写库
    if (typeof refreshBankCount === "function") refreshBankCount();
    return total;
  }
  // 「全对才入库」开关（行为.gateOnScore，默认开）：答完先挂起，等判分确认满分才落盘。
  function bankWrite(sig, payload) {
    if (!sig || !payload) return null;
    if (GM_getValue("行为.gateOnScore", true)) {
      _pendingBank.push({ sig, payload });
      return null;
    }
    return bankWriteNow(sig, payload);
  }
  function flushPendingBank(verified) {
    if (!_pendingBank.length) return 0;
    const n = _pendingBank.length;
    if (!verified) {
      log("⛔ 本轮 " + n + " 条答案未验证全对，不入题库（下次重答）");
      _pendingBank = [];
      return 0;
    }
    for (const it of _pendingBank) bankWriteNow(it.sig, it.payload);
    log("✅ 本轮 " + n + " 条答案验证全对，已入题库");
    _pendingBank = [];
    return n;
  }

  // 判分是异步的（交卷后才出分），所以在 run() 结束后盯一段时间页面：
  // 一旦出现分数，就把本轮写进去的这些题标上得分率，满分的答案以后优先复用。
  let _scoreTimer = null;
  function watchScore(lastKeys, minutes) {
    if (!lastKeys || !lastKeys.length) return;
    if (_scoreTimer) clearInterval(_scoreTimer);
    const deadline = Date.now() + (minutes || 3) * 60 * 1000;
    _scoreTimer = setInterval(() => {
      if (Date.now() > deadline) {
        clearInterval(_scoreTimer);
        _scoreTimer = null;
        return;
      }
      if (harvestScore(lastKeys) != null) {
        clearInterval(_scoreTimer);
        _scoreTimer = null;
      }
    }, 5000);
  }

  // 门控守望：提交后盯着分数，连续两次读到满分就自动入库；
  // 读到非满分不立即丢（可能是提交前的中途分），一直等到超时。
  let _gateTimer = null;
  function watchGate(minutes) {
    if (!_pendingBank.length) return;
    if (_gateTimer) clearInterval(_gateTimer);
    const deadline = Date.now() + (minutes || 30) * 60 * 1000;
    let lastPct = null;
    let fullHits = 0;
    _gateTimer = setInterval(() => {
      if (!_pendingBank.length) {
        clearInterval(_gateTimer);
        _gateTimer = null;
        return;
      }
      const ratio = currentScoreRatio();
      if (ratio != null) {
        const pct = Math.round(ratio * 100);
        if (ratio >= 0.999) {
          fullHits++;
          // 连续两次满分才信，避开页面上残留的旧分数
          if (fullHits >= 2) {
            flushPendingBank(true);
            setStatus("判分 " + pct + "%，答案已自动入库（累计 " + Object.keys(bankLoad()).length + " 条）");
            log("✅ 判分 " + pct + "%，自动入库完成");
            clearInterval(_gateTimer);
            _gateTimer = null;
            return;
          }
        } else {
          fullHits = 0;
          if (lastPct !== pct) {
            lastPct = pct;
            log("当前判分 " + pct + "%，未满分不入库，继续等…");
          }
        }
      }
      if (Date.now() > deadline) {
        flushPendingBank(false);
        setStatus("等到超时未见满分，本轮答案未入库");
        clearInterval(_gateTimer);
        _gateTimer = null;
      }
    }, 4000);
  }

  /* ---------------- 大模型 ---------------- */

  function askModel(system, user) {
    const apiKey = (GM_getValue("模型.apiKey", "") || "").trim();
    const model = GM_getValue("模型.model", "deepseek-chat") || "deepseek-chat";
    // 端点可换：OpenAI 兼容服务都行（OpenAI: https://api.openai.com/v1/chat/completions）
    const endpoint = (GM_getValue("模型.endpoint", "") || "").trim() || "https://api.deepseek.com/chat/completions";
    const temperature = Number(GM_getValue("模型.temperature", 0.2));
    if (!apiKey) return Promise.reject(new Error("没填 API Key（脚本设置 → 模型）"));

    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: "POST",
        url: endpoint,
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
        data: JSON.stringify({
          model,
          temperature,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        }),
        timeout: 60000,
        onload(res) {
          if (res.status < 200 || res.status >= 300) {
            reject(new Error("HTTP " + res.status + " " + String(res.responseText).slice(0, 160)));
            return;
          }
          try {
            const data = JSON.parse(res.responseText);
            const text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
            if (!text) reject(new Error("返回里没有内容"));
            else resolve(text.trim());
          } catch (e) {
            reject(new Error("响应解析失败: " + e.message));
          }
        },
        onerror: () => reject(new Error("网络错误")),
        ontimeout: () => reject(new Error("请求超时")),
      });
    });
  }

  function parseJson(text) {
    const s = String(text).replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
    try {
      return JSON.parse(s);
    } catch (_) {}
    const m = s.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        return JSON.parse(m[0]);
      } catch (_) {}
    }
    return null;
  }

  /* ---------------- 音频转写 ---------------- */

  function askAsr(url) {
    const base = (GM_getValue("听力.asrUrl", "http://127.0.0.1:8765") || "").replace(/\/+$/, "");
    const timeout = (Number(GM_getValue("听力.asrTimeout", 180)) || 180) * 1000;
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: "POST",
        url: base + "/transcribe",
        headers: { "Content-Type": "application/json" },
        data: JSON.stringify({ url }),
        timeout,
        onload(res) {
          let data = null;
          try {
            data = JSON.parse(res.responseText);
          } catch (_) {}
          if (res.status !== 200) {
            reject(new Error((data && data.error) || "转写服务 HTTP " + res.status));
            return;
          }
          if (!data || !data.text) {
            reject(new Error("转写结果为空（这段可能只是提示音）"));
            return;
          }
          resolve(data.text);
        },
        onerror: () =>
          reject(new Error("连不上转写服务 " + base + "，先在本机运行 scriptcat/asr_server.py")),
        ontimeout: () => reject(new Error("转写超时（" + Math.round(timeout / 1000) + "s）")),
      });
    });
  }

  /* ---------------- 解题 ---------------- */

  async function solveChoice(directions, task, passage) {
    const sig = bankKey("choice", task.stem);
    const bank = bankLoad();
    const cached = bankGet(bank, "choice", sig, (e) => choiceLookup(task, e));
    if (cached) {
      const letters = choiceLookup(task, cached);
      if (letters) {
        log("  ↳ 题库命中（" + (cached.s ? "历史得分 " + cached.s + "%" : "未判分") + "）");
        return letters;
      }
    }
    const opts = task.options.map((o) => o.cap + ". " + o.text).join("\n");
    const out = await askModel(
      '你是英语教材助教。只输出 JSON，形如 {"answer":"B"}，不要解释。',
      (passage ? "阅读材料:\n" + passage + "\n\n" : "") +
        (directions ? "Directions:\n" + directions + "\n\n" : "") +
        "题目:\n" + task.stem + "\n\n选项:\n" + opts +
        "\n\n若为多选，answer 写成 \"AC\" 这样的字母串。"
    );
    const obj = parseJson(out);
    const answer = obj && obj.answer ? obj.answer : (out.match(/[A-D]/g) || []).join("");
    if (!answer) throw new Error("没解析出选项字母: " + out.slice(0, 60));
    const sig2 = choiceSignature(task, answer);
    if (sig2.texts.length) bankWrite(sig, { a: answer, texts: sig2.texts });
    return answer;
  }

  async function solveText(directions, task, passage) {
    const sig = bankKey("text", task.stem);
    const bank = bankLoad();
    const cached = bankGet(bank, "text", sig);
    if (cached && typeof cached.a === "string" && cached.a.trim()) {
      log("  ↳ 题库命中（填空/写作）");
      return cached.a.trim();
    }
    const out = await askModel(
      '你是英语教材的助教。只输出 JSON，形如 {"answer":"..."}，不要解释。',
      (passage ? "参考材料:\n" + passage + "\n\n" : "") +
        (directions ? "Directions:\n" + directions + "\n\n" : "") + "题目:\n" + task.stem +
        "\n\n要求：英文作答，只给最终答案本身；若题目要求翻译成中文，就给中文译文。"
    );
    const obj = parseJson(out);
    const answer = obj && obj.answer ? obj.answer : out;
    if (!answer) throw new Error("空答案");
    const v = String(answer).trim();
    bankWrite(sig, { a: v });
    return v;
  }

  async function solveBanked(directions, task) {
    const sig = bankKey("banked", task.passage);
    const bank = bankLoad();
    const cached = bankGet(bank, "banked", sig);
    if (cached && Array.isArray(cached.a) && cached.a.length) {
      log("  ↳ 题库命中（选词 " + cached.a.length + " 空）");
      return cached.a;
    }
    const out = await askModel(
      '你是英语教材的助教。只输出 JSON，形如 {"answers":["word1","word2"]}，按空号从小到大排列，每个空一个词，不要解释。',
      (directions ? "Directions:\n" + directions + "\n\n" : "") +
        "可选词库（每个词最多用一次）:\n" + task.words.join(", ") +
        "\n\n段落（__n__ 是第 n 个空）:\n" + task.passage +
        "\n\n共 " + task.scoops.length + " 个空，请给出 " + task.scoops.length + " 个答案。"
    );
    const obj = parseJson(out);
    let answers = obj && Array.isArray(obj.answers) ? obj.answers : null;
    if (!answers) answers = out.split(/[\n,]/).map((s) => s.replace(/[^A-Za-z'-]/g, "")).filter(Boolean);
    if (!answers || !answers.length) throw new Error("没解析出选词答案");
    bankWrite(sig, { a: answers.slice(0, task.scoops.length) });
    return answers;
  }

  // Task 1：时间轴填空。空格里往往要填词组（"a doctor" / "business school"），
  // 所以不给词库，让模型读正文自己推。
  async function solveFillBlank(directions, task, passage) {
    const sig = bankKey("fillblank", task.passage);
    const bank = bankLoad();
    const cached = bankGet(bank, "fillblank", sig);
    if (cached && Array.isArray(cached.a) && cached.a.length) {
      log("  ↳ 题库命中（时间轴 " + cached.a.length + " 空）");
      return cached.a;
    }
    const out = await askModel(
      '你是英语教材的助教。只输出 JSON，形如 {"answers":["...","..."]}，按空号从小到大排列，每个空给最贴切的英文答案，不要解释。',
      (passage ? "阅读材料:\n" + passage + "\n\n" : "") +
        (directions ? "Directions:\n" + directions + "\n\n" : "") +
        "题目（__n__ 是第 n 个空，答案要从上面的材料里找）:\n" + task.passage +
        "\n\n共 " + task.scoops.length + " 个空，请给出 " + task.scoops.length + " 个答案。" +
        "\n答案要简短（1~5 个词），直接抄材料里的原文片段，不要加句号。"
    );
    const obj = parseJson(out);
    let answers = obj && Array.isArray(obj.answers) ? obj.answers : null;
    if (!answers) {
      answers = out
        .split(/\n/)
        .map((x) => x.replace(/^[\s\d.、)）-]+/, "").trim())
        .filter(Boolean);
    }
    if (!answers || !answers.length) throw new Error("没解析出填空答案");
    bankWrite(sig, { a: answers.slice(0, task.scoops.length) });
    return answers;
  }

  // Task 3：段落匹配。候选就是段落号本身，让模型把每句题干对上段落。
  async function solveMatch(directions, task, passage) {
    const sig = bankKey("match", task.passage);
    const bank = bankLoad();
    const cached = bankGet(bank, "match", sig);
    if (cached && Array.isArray(cached.a) && cached.a.length === task.scoops.length) {
      log("  ↳ 题库命中（段落匹配 " + cached.a.length + " 项）");
      return cached.a;
    }
    const out = await askModel(
      '你是英语教材的助教。只输出 JSON，形如 {"answers":["Para. 3","Para. 5"]}，按题干顺序，每项必须严格取自候选列表，不要解释。',
      (passage ? "阅读材料（每段开头有段号）:\n" + passage + "\n\n" : "") +
        (directions ? "Directions:\n" + directions + "\n\n" : "") +
        "候选:\n" + task.options.join(" / ") +
        "\n\n题干（__S n__ 是第 n 项要判断的句子）:\n" + task.passage +
        "\n\n共 " + task.scoops.length + " 项，请给出 " + task.scoops.length + " 个段落号。" +
        "\n注意：某些题干与原文表述相反（原文说 may、题干说 always 之类），这种题按最接近的段落作答，不要留空。"
    );
    const obj = parseJson(out);
    let answers = obj && Array.isArray(obj.answers) ? obj.answers : null;
    if (!answers) answers = (out.match(/Para\.\s*\d+/gi) || []);
    if (!answers || !answers.length) throw new Error("没解析出段落答案");
    bankWrite(sig, { a: answers.slice(0, task.scoops.length) });
    return answers;
  }

  // 模型给的段落号和页面候选的写法常常不一致：「Para.3」「para 3」「PARA. 3」「3」
  // 都是同一项。逐字比较会把它们全判成没找到（实测 0/7 就是这么来的），
  // 所以先归一成 "para. 3" 这种唯一形式再比。
  function normPara(v) {
    let t = String(v == null ? "" : v).trim().toLowerCase();
    t = t.replace(/^paragraph/, "para").replace(/\s+/g, " ");
    // 纯数字补上 para 前缀
    if (/^\d+$/.test(t)) t = "para. " + t;
    // "para3" / "para-3" / "para.3" 统一成 "para. 3"
    t = t.replace(/^para[\s.\-:]*/, "para. ");
    return t.trim();
  }

  function findDropdownItem(panel, want) {
    const target = normPara(want);
    const lis = Array.from(panel.querySelectorAll("li"));
    const exact = lis.find((li) => normPara(li.innerText) === target);
    if (exact) return exact;
    // 退路：只比数字部分
    const num = (target.match(/\d+/) || [])[0];
    if (!num) return null;
    return lis.find((li) => {
      const n = (normPara(li.innerText).match(/\d+/) || [])[0];
      return n === num;
    }) || null;
  }

  // 拖拽排序：模型要给出「左边第 n 个词 → 右边哪个字母」的映射。
  // 页面最终要的是左边一列自上而下的 A~G 排列，所以先要求成对输出，
  // 让它把每个词的释义都比一遍，再折成排列。
  async function solveSequence(directions, task, passage) {
    const sig = bankKey("sequence", task.passage);
    const bank = bankLoad();
    const cached = bankGet(bank, "sequence", sig);
    if (cached && Array.isArray(cached.a) && cached.a.length === task.letters.length) {
      log("  ↳ 题库命中（拖拽排序 " + cached.a.length + " 项）");
      return cached.a;
    }
    const pairs = task.words.map((w, i) => (i + 1) + ". " + w).join("\n");
    const defs = task.letters
      .map((L, i) => L + ". " + task.texts[i].replace(/^[A-Z]\s*[.、)]\s*/, ""))
      .join("\n");
    const out = await askModel(
      '你是英语词汇助教。只输出 JSON，形如 {"pairs":[{"no":1,"letter":"C"},...]}，不要解释。',
      (directions ? "Directions:\n" + directions + "\n\n" : "") +
        "左边的词（按题号）:\n" + pairs +
        "\n\n右边的释义（字母 + 释义）:\n" + defs +
        "\n\n共 " + task.words.length + " 个词、同样多的释义，一一配对。" +
        "\n每个词给出唯一一个字母，不许重复；字母必须取自上面出现的字母。"
    );
    const obj = parseJson(out);
    let list = obj && Array.isArray(obj.pairs) ? obj.pairs : null;
    if (!list) {
      const m = out.match(/\{([\s\S]*)\}/);
      if (m) {
        try { const o2 = JSON.parse("{" + m[1] + "}"); if (Array.isArray(o2.pairs)) list = o2.pairs; } catch (_) {}
      }
    }
    let order = null;
    if (list && list.length) {
      const pool = task.letters.slice();
      order = list.map((it) => {
        const L = String((it && (it.letter || it.answer || it.value)) || "")
          .trim().toUpperCase().replace(/[^A-Z]/g, "");
        const k = pool.indexOf(L);
        if (k >= 0) { pool.splice(k, 1); return L; }
        return "";
      });
      if (order.some((x) => !x)) order = null;
    }
    if (!order) {
      // 退路：直接抓一排独立的大写字母
      const got = (out.match(/\b[A-Z]\b/g) || []).map((x) => x.trim());
      if (got.length >= task.letters.length) order = got.slice(0, task.letters.length);
    }
    if (!order || order.length !== task.letters.length) throw new Error("没解析出配对结果");
    bankWrite(sig, { a: order });
    return order;
  }

  // react-sortable-hoc 只认真实鼠标事件序列（mousedown → 多次 mousemove → mouseup），
  // 而且每次拖一格都要等 React 重排完再拖下一次，否则会错位。
  // 注意：不要在 MouseEvent 的 init 里传 view —— 沙箱里的 window 不是外层真正的 Window，
  // Chromium 会抛 "Failed to read the 'view' property from 'UIEventInit'"。
  function sequenceItems(task) {
    const view = task.view && task.view.isConnected ? task.view : document.querySelector(SEL.sequence);
    if (!view) return [];
    return Array.from(view.querySelectorAll(SEL.sequenceItem)).filter(visible);
  }

  function sequenceOrder(task) {
    return sequenceItems(task).map((e) => {
      const m = (e.innerText || "").trim().match(/^([A-Z])\s*[.、)]/);
      return m ? m[1] : "";
    });
  }

  function fireMouse(target, type, x, y) {
    target.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        button: 0,
        buttons: type === "mouseup" ? 0 : 1,
      })
    );
  }

  async function dragStep(task, from, dir) {
    const items = sequenceItems(task);
    const src = items[from];
    const dst = items[from + dir];
    if (!src || !dst) return false;
    const rs = src.getBoundingClientRect();
    const rd = dst.getBoundingClientRect();
    const sx = rs.left + rs.width / 2;
    const sy = rs.top + rs.height / 2;
    const dy = rd.top + rd.height / 2 + dir * rd.height * 0.2;
    const before = sequenceOrder(task).join("");
    fireMouse(src, "mousedown", sx, sy);
    for (let step = 1; step <= 10; step++) {
      fireMouse(document, "mousemove", sx, sy + ((dy - sy) * step) / 10);
      await sleep(25);
    }
    fireMouse(document, "mouseup", sx, dy);
    await sleep(320);
    return sequenceOrder(task).join("") !== before;
  }

  async function applySequence(task, want) {
    const target = want.map((x) => String(x || "").trim().toUpperCase()).filter(Boolean);
    if (target.length !== task.letters.length) return 0;
    for (let i = 0; i < target.length; i++) {
      if (stopRequested) break;
      const cur = sequenceOrder(task);
      const j = cur.indexOf(target[i]);
      if (j === -1) return 0;
      let pos = j;
      const dir = i > j ? 1 : -1;
      let guard = 0;
      while (pos !== i && guard++ < 14) {
        if (!(await dragStep(task, pos, dir))) return 0;
        pos += dir;
      }
    }
    const done = sequenceOrder(task);
    return done.join("") === target.join("") ? target.length : 0;
  }

  // 搭配 / 完形「点选」题：每个空各自一份候选，问的是词而不是段落号。
  // 和段落匹配共用下拉交互，但取答案的判据完全不同，所以单独立一类。
  async function solvePick(directions, task, passage) {
    const sig = bankKey("pick", task.passage);
    const bank = bankLoad();
    const cached = bankGet(bank, "pick", sig);
    if (cached && Array.isArray(cached.a) && cached.a.length === task.scoops.length) {
      log("  ↳ 题库命中（点选 " + cached.a.length + " 空）");
      return cached.a;
    }
    const candLines = task.optionsList
      .map((opts, i) => "第 " + (i + 1) + " 空候选：" + opts.join(" / "))
      .join("\n");
    const out = await askModel(
      '你是英语教材的助教。只输出 JSON，形如 {"answers":["word1","word2"]}，' +
        "按空号从小到大排列，每项必须**逐字**取自该空自己的候选列表，不要解释，不要加句号。",
      (passage ? "阅读材料:\n" + passage + "\n\n" : "") +
        (directions ? "Directions:\n" + directions + "\n\n" : "") +
        "题目（__n__ 是第 n 个空，答题要看上下文和搭配，注意斜体/加粗的那个词）：\n" +
        task.passage +
        "\n\n" + candLines +
        "\n\n共 " + task.scoops.length + " 空，请给出 " + task.scoops.length + " 个答案，" +
        "第 i 个答案必须来自第 i 空的候选。"
    );
    const obj = parseJson(out);
    let answers = obj && Array.isArray(obj.answers) ? obj.answers : null;
    if (!answers) {
      answers = out
        .split(/\n/)
        .map((x) => x.replace(/^[\s\d.、)）-]+/, "").trim())
        .filter(Boolean);
    }
    if (!answers || !answers.length) throw new Error("没解析出点选答案");
    answers = answers.slice(0, task.scoops.length);
    bankWrite(sig, { a: answers });
    return answers;
  }

  // 候选文本比较：大小写、首尾引号、多余空白都不该影响命中
  function normWord(v) {
    return String(v == null ? "" : v)
      .replace(/[\u2018\u2019\u201c\u201d"']/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  // 段落匹配的写入必须走真实的下拉交互：直接给 .ant-dropdown-trigger 派发
  // click 事件 React 不认，得点开再点候选项。点开是异步渲染，所以要等一下。
  // 打开某个空位的下拉面板。
  // 两个坑（都实测踩过）：
  //  1) 每个 .fe-scoop 内部常驻一个自己的 .scoop-select-dropdown（7 空就有 7 个），
  //     全局 querySelectorAll 取「最后一个可见的」会拿到别的空位的面板，点了不生效；
  //     所以优先在 scoop 自己内部找，找不到再退回全局。
  //  2) Antd 的入场动画要 300ms 左右，固定 sleep(220) 常常拿到还没布局的节点，
  //     结果 7 个空只有最后一个填上。改成轮询等 visible。
  async function openScoopDropdown(scoopEl) {
    const trigger = scoopEl.querySelector(SEL.scoopSelect);
    if (!trigger) return null;
    trigger.click();
    for (let t = 0; t < 24; t++) {
      await sleep(50);
      const local = Array.from(scoopEl.querySelectorAll(SEL.dropdown)).filter(visible);
      if (local.length) return local[local.length - 1];
      const global = Array.from(document.querySelectorAll(SEL.dropdown)).filter(visible);
      if (global.length && t >= 6) return global[global.length - 1];
    }
    const any = Array.from(scoopEl.querySelectorAll(SEL.dropdown)).filter(visible);
    return any.length ? any[any.length - 1] : null;
  }

  async function applyMatch(task, answers) {
    // 注意：不要在这里看 stopRequested。教材页切 Task 页签会触发 urlchange 把它置 true，
    // 结果段落匹配一个字都填不进去（实测 0/7）。这个函数只做机械点击，耗时以百毫秒计，
    // 没有可中断的价值，用户想停靠「停止」按钮改 stopRequested 后下一题自然不再开始。
    let hit = 0;
    for (let i = 0; i < task.scoops.length; i++) {
      const want = String(answers[i] || "").trim();
      if (!want) continue;
      const scoopEl = task.scoops[i].el;
      const panel = await openScoopDropdown(scoopEl);
      if (!panel) continue;
      const item = findDropdownItem(panel, want);
      if (item) {
        item.click();
        hit++;
      } else {
        document.body.click();
      }
      await sleep(150);
    }
    return hit;
  }

  // 从下拉面板里按**文字**找候选项（点选题用；段落匹配那套按段落号找，见 findDropdownItem）
  function findDropdownItemByText(panel, want) {
    const target = normWord(want);
    if (!target) return null;
    const lis = Array.from(panel.querySelectorAll("li"));
    const exact = lis.find((li) => normWord(li.innerText) === target);
    if (exact) return exact;
    // 退路 1：面板里文字包含目标（候选被加了序号或标点时）
    const loose = lis.find((li) => {
      const t = normWord(li.innerText);
      return t && (t.indexOf(target) >= 0 || target.indexOf(t) >= 0);
    });
    if (loose) return loose;
    // 退路 2：完全对不上时，若该空在 DOM 里只有一份候选且面板条目能唯一对上首词，就不用猜了
    return null;
  }

  async function applyPick(task, answers) {
    // 和 applyMatch 同理：这里只做机械点击，不看 stopRequested
    let hit = 0;
    for (let i = 0; i < task.scoops.length; i++) {
      const want = String(answers[i] || "").trim();
      if (!want) continue;
      const scoopEl = task.scoops[i].el;
      const panel = await openScoopDropdown(scoopEl);
      if (!panel) continue;
      const item = findDropdownItemByText(panel, want);
      if (item) {
        item.click();
        hit++;
      } else {
        document.body.click();
      }
      await sleep(150);
    }
    return hit;
  }

  // 听力题：素材音频 + 每题的提问音频都要转写。
  // 提问音频里就写着「第几题问的是什么」，不转就只能瞎猜。
  async function solveListening(task) {
    // 听力题的题干在音频里，DOM 上没有可比的原文，只能用「素材音轨的时长+文件名」当指纹。
    // 换一门课音轨不同，不会串；同一单元重做则能命中。
    const materialName = (String(task.material || "").split("?")[0].split("/").pop() || "").toLowerCase();
    const sig = materialName ? "listening:" + materialName + ":" + task.questions.length : "";
    const bank = bankLoad();
    const cached = bankGet(bank, "listening", sig);
    if (cached && Array.isArray(cached.a) && cached.a.length >= task.questions.length) {
      log("  ↳ 题库命中（听力 " + cached.a.length + " 题，素材 " + materialName + "）");
      return cached.a;
    }
    const lines = [];
    const script = await askAsr(task.material);
    log("  素材转写 " + script.length + " 字符");

    for (let i = 0; i < task.questions.length; i++) {
      const raw = task.prompts[i];
      if (!raw) continue;
      if (stopRequested) break;
      try {
        const q = await askAsr(raw);
        log("  第 " + (i + 1) + " 题提问：" + q.slice(0, 90));
        task.questions[i].prompt = q;
      } catch (e) {
        log("  第 " + (i + 1) + " 题提问转写失败：" + (e && e.message ? e.message : e));
      }
    }

    const blocks = task.questions.map((q, i) => {
      const opts = q.options.map((o) => "   " + o.cap + ". " + o.text).join("\n");
      return (
        "Q" + (i + 1) + ". " + (q.prompt || "（这段提问没转写出来，请根据上下文推断它可能问什么）") + "\n" + opts
      );
    });

    const out = await askModel(
      '你是英语听力考试的助教。根据听力原文回答每道题，只输出 JSON，形如 {"answers":["D","B"]}，按题号顺序，每题一个选项字母，不要解释。',
      "听力原文（自动转写，可能有少量识别错误，请按语义理解）:\n" + script +
        "\n\n题目:\n" + blocks.join("\n\n") +
        "\n\n共 " + task.questions.length + " 题，请给出 " + task.questions.length + " 个选项字母。"
    );

    const obj = parseJson(out);
    let answers = obj && Array.isArray(obj.answers) ? obj.answers : null;
    if (!answers) {
      answers = (out.match(/[A-D]/g) || []);
    }
    if (!answers || !answers.length) throw new Error("没解析出听力答案: " + out.slice(0, 80));
    bankWrite(sig, { a: answers.slice(0, task.questions.length) });
    return answers;
  }

  /* ---------------- 主流程 ---------------- */

  async function run() {
    stopRequested = false;
    logEl.textContent = "";
    dismissModals();
    if (uiIsTranslated()) {
      const msg = "页面被浏览器翻译成中文了，英文原文已被替换。点地址栏的翻译图标 →「显示原文」，再点一次。";
      setStatus(msg);
      GM_notification({ title: "U校园 自动答题", text: msg });
      return;
    }
    setStatus("读取音频信息…");
    await ensureAudioMetadata(5000);
    const tasks = scan();
    if (!tasks.length) {
      setStatus("本页没识别到题目。确认停在有题的页签（如 Exercise 1 / Banked cloze）。");
      return;
    }
    const directions = readDirections();
    const passage = readPassage();
    setStatus("识别到 " + describe(tasks) + "，开始作答…");
    log("识别：" + describe(tasks) + (passage ? "（含阅读材料 " + passage.length + " 字符）" : ""));
    const delay = Number(GM_getValue("行为.delayMs", 600)) || 600;

    let done = 0;
    let failed = 0;
    // 答题写库是逐题落盘的（bankWrite），这里不攒内存副本，只在开始前清空
    // 「本轮写过哪些」的记录，收尾时用它做判分回写和日志统计。
    _bankRecent = [];
    for (let i = 0; i < tasks.length; i++) {
      if (stopRequested) {
        setStatus("已停止（完成 " + done + " 题，本轮已入库 " + _bankRecent.length + " 题）");
        return;
      }
      const t = tasks[i];
      setStatus("作答 " + (i + 1) + "/" + tasks.length + "（" + describe([t]) + "）…");
      try {
        if (t.kind === "choice") {
          const ans = await solveChoice(directions, t, passage);
          const hit = applyChoice(t, ans);
          log("第 " + (i + 1) + " 题 选择 " + ans + "（点中 " + hit + " 项）");
          done++;
        } else if (t.kind === "text") {
          const ans = await solveText(directions, t, passage);
          setNativeValue(t.input, ans);
          log("第 " + (i + 1) + " 题：" + ans.slice(0, 70));
          done++;
        } else if (t.kind === "fillblank") {
          const ans = await solveFillBlank(directions, t, passage);
          let hit = 0;
          t.scoops.forEach((slot, k) => {
            if (ans[k]) {
              setNativeValue(slot.input, String(ans[k]).trim());
              hit++;
            }
          });
          log("第 " + (i + 1) + " 题 时间轴填空 " + hit + "/" + t.scoops.length + "：" + ans.slice(0, t.scoops.length).join(" | "));
          done++;
        } else if (t.kind === "match") {
          setStatus("作答段落匹配（" + t.scoops.length + " 项）…");
          const ans = await solveMatch(directions, t, passage);
          const hit = await applyMatch(t, ans);
          log("第 " + (i + 1) + " 题 段落匹配 " + hit + "/" + t.scoops.length + "：" + ans.slice(0, t.scoops.length).join("/"));
          done++;
        } else if (t.kind === "pick") {
          setStatus("作答点选题（" + t.scoops.length + " 空）…");
          const ans = await solvePick(directions, t, passage);
          const hit = await applyPick(t, ans);
          log("第 " + (i + 1) + " 题 点选 " + hit + "/" + t.scoops.length + "：" + ans.slice(0, t.scoops.length).join("/"));
          done++;
        } else if (t.kind === "sequence") {
          setStatus("作答拖拽排序（" + t.letters.length + " 项）…");
          const ans = await solveSequence(directions, t, passage);
          const hit = await applySequence(t, ans);
          log("第 " + (i + 1) + " 题 拖拽排序 " + hit + "/" + t.letters.length + "：" + ans.join("/"));
          done++;
        } else if (t.kind === "listening") {
          setStatus("转写听力素材（" + t.questions.length + " 题）…");
          const answers = await solveListening(t);
          let hit = 0;
          t.questions.forEach((q, k) => {
            if (answers[k]) hit += applyChoice(q, answers[k]);
          });
          log("第 " + (i + 1) + " 组听力：" + answers.slice(0, t.questions.length).join("/") + "（填入 " + hit + " 题）");
          done++;
        } else {
          const ans = await solveBanked(directions, t);
          const hit = applyBanked(t, ans);
          log("第 " + (i + 1) + " 题 选词 " + hit + "/" + t.scoops.length + "：" + ans.join(", "));
          done++;
        }
      } catch (err) {
        failed++;
        log("第 " + (i + 1) + " 题失败：" + (err && err.message ? err.message : String(err)));
        if (/API Key|转写服务/.test(String(err && err.message))) {
          setStatus(String(err.message));
          return;
        }
      }
      await sleep(delay);
    }

    setStatus("完成 " + done + " 题" + (failed ? "，失败 " + failed + " 题" : "") + "。检查后点「提交」。");
    const lastKeys = Array.from(new Set(_bankRecent));
    const bankTotal = Object.keys(bankLoad()).length;
    if (lastKeys.length) log("题库：本轮入库 " + lastKeys.length + " 题，累计 " + bankTotal + " 条");
    // 判分要等交卷后页面出分，所以不是当场读一次，而是盯 3 分钟
    if (lastKeys.length) watchScore(lastKeys, 3);
    const gate = GM_getValue("行为.gateOnScore", true);
    const autoSubmit = GM_getValue("行为.autoSubmit", false);
    if (done && autoSubmit) {
      await sleep(600);
      clickSubmit();
    }
    if (_pendingBank.length) {
      if (!gate) {
        flushPendingBank(true);
      } else {
        // 不管自动还是手动交卷，都后台盯分数：一旦满分自动入库
        watchGate(autoSubmit ? 10 : 40);
        log("⏳ 本轮 " + _pendingBank.length + " 条答案待判定：交卷后一旦满分会自动入库");
      }
    }
  }

  /* ---------------- 外部注入（无 Key 时用） ---------------- */

  async function fillFromExternal(detail) {
    // 切页签 / 外部注入都会让 stopRequested 留在 true，不重置的话 applyMatch 会直接跳过。
    stopRequested = false;
    const tasks = scan();
    if (!tasks.length) {
      setStatus("当前页没识别到题目");
      return;
    }
    const payload = detail || {};
    const byIndex = Array.isArray(payload.answers) ? payload.answers : null;
    let n = 0;
    for (let i = 0; i < tasks.length; i++) {
      const t = tasks[i];
      const item = byIndex ? byIndex[i] : null;
      if (item == null) continue;
      if (t.kind === "choice") n += applyChoice(t, item) ? 1 : 0;
      else if (t.kind === "text") {
        setNativeValue(t.input, String(item));
        n++;
      } else if (t.kind === "listening") {
        if (Array.isArray(item)) {
          t.questions.forEach((q, k) => {
            if (item[k]) n += applyChoice(q, item[k]) ? 1 : 0;
          });
        }
      } else if (t.kind === "fillblank") {
        if (Array.isArray(item)) {
          t.scoops.forEach((slot, k) => {
            if (item[k]) {
              setNativeValue(slot.input, String(item[k]).trim());
              n++;
            }
          });
        }
      } else if (t.kind === "match") {
        if (Array.isArray(item)) n += await applyMatch(t, item);
      } else if (t.kind === "pick") {
        if (Array.isArray(item)) n += await applyPick(t, item);
      } else if (t.kind === "sequence") {
        if (Array.isArray(item)) n += await applySequence(t, item);
      } else if (Array.isArray(item)) n += applyBanked(t, item) ? 1 : 0;
    }
    setStatus("外部注入：处理 " + n + "/" + tasks.length + " 题");
  }

  /* ---------------- 题库维护（手工喂来源 / 导出） ----------------
   *
   * 「导入」吃的就是这个脚本的题库条目，kind 与 bankKey 的前缀一一对应：
   *   choice（单选/多选）、text（填空/写作）、fillblank（时间轴，answers 数组）、
   *   match（段落匹配，answers 数组）、banked（选词填空，answers 数组）、
   *   listening（一组听力，answers 数组）。
   * 条目里 text 必须与页面题干原文一致（脚本会做 NFKC + 空白归一，不必逐字像素级对齐），
   * choice 的 answer 用选项字母，脚本会按当前页面选项文本再定位一次。
   */
  function bankImport(list) {
    const bank = bankLoad();
    let ok = 0;
    let skip = 0;
    (Array.isArray(list) ? list : []).forEach((it) => {
      if (!it || !it.kind || !it.text) {
        skip++;
        return;
      }
      const sig = bankKey(it.kind, it.text);
      if (!sig) {
        skip++;
        return;
      }
      const payload = { a: it.answer };
      if (it.kind === "choice" && Array.isArray(it.options) && typeof it.answer === "string") {
        // 导入时给了 options 就让这里就把文本指纹算好，之后页面重排也不怕
        const want = new Set(it.answer.toUpperCase().replace(/[^A-Z]/g, "").split(""));
        const texts = it.options
          .filter((o) => want.has(String(o.cap || "").toUpperCase()))
          .map((o) => normalizeText(o.text));
        if (texts.length) payload.texts = texts;
      }
      if (typeof it.score === "number") payload.s = it.score;
      bankPut(bank, sig, payload);
      ok++;
    });
    const total = bankSave(bank);
    refreshBankCount();
    const msg = "题库导入 " + ok + " 条（跳过 " + skip + "），当前共 " + total + " 条";
    log(msg);
    setStatus(msg);
    return { ok, skip, total };
  }

  function bankExport() {
    const bank = bankLoad();
    const out = {
      storeKey: BANK_KEY,
      exportedAt: new Date().toISOString(),
      entries: bank,
    };
    // 同时给一份可以再喂回 bankImport 的数组（只对 choice / text 这类能反推的题型有效）
    log("题库导出：" + Object.keys(bank).length + " 条，见下方 JSON");
    const s = JSON.stringify(out);
    log(s.length > 1200 ? s.slice(0, 1200) + " …（共 " + s.length + " 字符）" : s);
    setStatus("已导出到日志（" + Object.keys(bank).length + " 条）");
    return out;
  }

  function bankStats() {
    const bank = bankLoad();
    const keys = Object.keys(bank);
    const byKind = {};
    keys.forEach((k) => {
      const kind = k.split(":")[0];
      byKind[kind] = (byKind[kind] || 0) + 1;
    });
    const msg =
      "共 " + keys.length + " 条 " +
      Object.keys(byKind).map((k) => k + "=" + byKind[k]).join(" ") +
      " / 已判分回写 " + keys.filter((k) => typeof bank[k].s === "number").length + " 条";
    log(msg);
    setStatus(msg);
    return { total: keys.length, byKind };
  }

  // 判分结果回写：页面出现分数时，把本页用过的 key 打上 s 分，后面续做就优先用"满分答案"
  // 纯读当前页判分（不写库），供「全对才入库」流程用
  function currentScoreRatio() {
    // 先把日期挖掉：2026/11/26 会被 a/b 正则读成 2026/11 = 18418%
    const text = (document.body.innerText || "")
      .slice(0, 20000)
      .replace(/\d{4}\s*[-\/年.]\s*\d{1,2}\s*[-\/月.]\s*\d{1,2}\s*日?/g, " ");
    let ratio = null;
    let m;
    // 严格版：a/b 必须紧跟得分词才算。「Question 3/10」「Section 1/4」这类进度不能当分数。
    const withWord = /(?:得分|分数|成绩|总分|正确|答对|score|point|correct)[^\d\n]{0,10}(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/gi;
    while ((m = withWord.exec(text))) {
      const num = Number(m[1]), den = Number(m[2]);
      if (den > 0 && num >= 0 && num <= den) { ratio = num / den; break; }
    }
    // 反向写法：8/10 分、8 out of 10
    if (ratio == null) {
      const withUnit = /(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*(?:分|题|points?|questions?)/gi;
      while ((m = withUnit.exec(text))) {
        const num = Number(m[1]), den = Number(m[2]);
        if (den > 0 && num >= 0 && num <= den) { ratio = num / den; break; }
      }
    }
    if (ratio == null) {
      m = text.match(/(?:正确率|得分率|accuracy)[^\d\n]{0,6}(\d+(?:\.\d+)?)\s*%/i);
      if (m && Number(m[1]) <= 100) ratio = Number(m[1]) / 100;
    }
    return ratio;
  }

  function harvestScore(lastKeys) {
    if (!lastKeys || !lastKeys.length) return null;
    const ratio = currentScoreRatio();
    if (ratio == null) return null;
    const bank = bankLoad();
    lastKeys.forEach((k) => {
      if (bank[k]) bank[k].s = Math.round(ratio * 100);
    });
    bankSave(bank);
    log("判分回写：本页 " + lastKeys.length + " 条命中，得分率 " + Math.round(ratio * 100) + "%");
    return ratio;
  }

  // 给外部喂题库用：document.dispatchEvent(new CustomEvent("uca:bank", { detail: { list: [...] } }))
  document.addEventListener("uca:bank", (e) => {
    const d = (e && e.detail) || {};
    if (d.list) bankImport(d.list);
    else if (d.stats) bankStats();
    else if (d.export) bankExport();
    else if (d.clear) {
      const n = Object.keys(bankLoad()).length;
      GM_setValue(BANK_KEY, {});
      if (typeof refreshBankCount === "function") refreshBankCount();
      log("题库已清空，原有 " + n + " 条");
      setStatus("题库已清空（原 " + n + " 条）");
    }
    else setStatus("uca:bank 需要 detail.list / detail.stats / detail.export / detail.clear");
  });

  // 给外部拿转写文本用：document.dispatchEvent(new CustomEvent('uca:asr')) 后读 #uca-log
  async function asrAllVisible() {
    const tasks = scan().filter((t) => t.kind === "listening");
    if (!tasks.length) {
      setStatus("本页没有听力组");
      return;
    }
    for (const t of tasks) {
      try {
        const script = await askAsr(t.material);
        log("素材：" + script.slice(0, 300));
        for (const p of t.prompts) {
          try {
            log("提问：" + (await askAsr(p)).slice(0, 150));
          } catch (e) {
            log("提问转写失败：" + e.message);
          }
        }
      } catch (e) {
        log("素材转写失败：" + e.message);
      }
    }
    setStatus("转写完成，文本见下方日志");
  }

  document.addEventListener("uca:fill", (e) => {
    fillFromExternal(e && e.detail).catch((err) => {
      log("外部注入失败：" + (err && err.message ? err.message : String(err)));
      setStatus("外部注入失败：" + (err && err.message ? err.message : String(err)));
    });
  });
  document.addEventListener("uca:scan", async () => {
    setStatus("读取音频信息…");
    await ensureAudioMetadata(5000);
    const tasks = scan();
    setStatus("扫描结果：" + describe(tasks));
  });
  document.addEventListener("uca:asr", () => asrAllVisible());
  // 给外部（AI 代理 / 命令行）写设置用：
  // document.dispatchEvent(new CustomEvent("uca:set", { detail: { "模型.apiKey": "sk-..." } }))
  document.addEventListener("uca:set", (e) => {
    const d = (e && e.detail) || {};
    const keys = Object.keys(d);
    if (!keys.length) {
      setStatus("uca:set 没有收到 detail");
      return;
    }
    keys.forEach((k) => GM_setValue(k, d[k]));
    setStatus("已写入设置：" + keys.join("、"));
    log("已写入设置：" + keys.join("、"));
  });
  // 手动补入库：手动提交并看到满分后 dispatch，读当前判分，满分才把挂起的答案写进题库
  // document.dispatchEvent(new CustomEvent("uca:flush"))
  document.addEventListener("uca:flush", () => {
    if (!_pendingBank.length) {
      setStatus("没有挂起的答案（题库门控关闭或本轮已处理）");
      return;
    }
    const ratio = currentScoreRatio();
    flushPendingBank(ratio != null && ratio >= 0.999);
    setStatus("uca:flush 完成，当前判分=" + (ratio == null ? "未读到" : Math.round(ratio * 100) + "%"));
  });
  // 连通性自检：一次请求同时验证 endpoint / model / apiKey
  // document.dispatchEvent(new CustomEvent("uca:probe"))
  document.addEventListener("uca:probe", async () => {
    setStatus("自检中…");
    const t0 = Date.now();
    try {
      const out = await askModel("只回复 pong，不要任何其他内容。", "ping");
      const ms = Date.now() - t0;
      const ep = (GM_getValue("模型.endpoint", "") || "").trim() || "https://api.deepseek.com/chat/completions";
      const md = GM_getValue("模型.model", "deepseek-chat");
      setStatus("自检通过 " + ms + "ms · " + md);
      log("自检通过 " + ms + "ms endpoint=" + ep + " model=" + md + " 回复=" + String(out).slice(0, 40));
    } catch (err) {
      setStatus("自检失败：" + String(err.message).slice(0, 120));
      log("自检失败：" + String(err.message).slice(0, 300));
    }
  });
  // 把数据 dump 到 DOM，供主世界（sctl page eval）读取：
  // document.dispatchEvent(new CustomEvent("uca:dump", { detail: { what: "bank" } }))
  // 之后 document.documentElement.dataset.ucaDump
  document.addEventListener("uca:dump", (e) => {
    const d = (e && e.detail) || {};
    const what = d.what || "bank";
    let text = "";
    if (what === "bank") text = JSON.stringify(bankLoad());
    else if (what === "settings") {
      const o = {};
      ["模型.endpoint", "模型.model", "模型.temperature", "行为.autoSubmit", "行为.gateOnScore", "行为.delayMs", "听力.asrUrl"].forEach((k) => {
        o[k] = GM_getValue(k, null);
      });
      const key = GM_getValue("模型.apiKey", "") || "";
      o["模型.apiKey"] = key ? "len=" + key.length + " " + key.slice(0, 3) + "…" + key.slice(-4) : "(空)";
      text = JSON.stringify(o);
    }
    document.documentElement.dataset.ucaDump = text;
    setStatus("已 dump " + what + "，" + text.length + " 字符");
  });
  // 读回当前设置（apiKey 只回显长度，不回显明文）
  // document.dispatchEvent(new CustomEvent("uca:get")); 然后读 #uca-log
  // 只算不填：把第 index 组听力的模型答案和环境里的既有选择一起打到日志，用于校验
  // document.dispatchEvent(new CustomEvent("uca:preview", { detail: { index: 2 } }))
  document.addEventListener("uca:preview", async (e) => {
    const d = (e && e.detail) || {};
    await ensureAudioMetadata(5000);
    const list = scan().filter((t) => t.kind === "listening");
    const idx = typeof d.index === "number" ? d.index : 0;
    const t = list[idx];
    if (!t) {
      setStatus("没有第 " + idx + " 组听力（共 " + list.length + " 组）");
      return;
    }
    const picked = (t.questions || []).map((q) => {
      const wrap = q.options.length && q.options[0].el ? q.options[0].el.closest(".question-common-abs-choice") : null;
      const sel = wrap ? Array.from(wrap.querySelectorAll(".option.selected")) : [];
      return sel.map((o) => ((o.querySelector(".caption") || {}).innerText || "").trim()).join("") || "-";
    });
    setStatus("预览第 " + (idx + 1) + "/" + list.length + " 组（" + t.questions.length + " 题，不填）…");
    try {
      const answers = await solveListening(t);
      log("PREVIEW#" + idx + " 现有选择=" + picked.join("/") + " 模型答案=" + answers.slice(0, t.questions.length).join("/"));
      setStatus("预览完成：第 " + (idx + 1) + " 组，见日志");
    } catch (err) {
      log("PREVIEW#" + idx + " 失败：" + (err && err.message ? err.message : String(err)));
      setStatus("预览失败：" + (err && err.message ? err.message : String(err)));
    }
  });

  document.addEventListener("uca:get", () => {
    const key = (GM_getValue("模型.apiKey", "") || "");
    log(
      "apiKey 长度=" + key.length + " 前缀=" + (key ? key.slice(0, 3) + "…" + key.slice(-4) : "(空)") +
      " / model=" + GM_getValue("模型.model", "deepseek-chat") +
      " / endpoint=" + (GM_getValue("模型.endpoint", "") || "(默认 deepseek)") +
      " / temperature=" + GM_getValue("模型.temperature", 0.2) +
      " / asrUrl=" + GM_getValue("听力.asrUrl", "http://127.0.0.1:8765") +
      " / asrTimeout=" + GM_getValue("听力.asrTimeout", 180) +
      " / autoSubmit=" + GM_getValue("行为.autoSubmit", false) +
      " / gateOnScore=" + GM_getValue("行为.gateOnScore", true) +
      " / delayMs=" + GM_getValue("行为.delayMs", 600)
    );
    setStatus("设置已输出到日志");
  });

  /* ---------------- 事件 ---------------- */

  panel.addEventListener("click", (e) => {
    const act = e.target && e.target.dataset && e.target.dataset.act;
    if (!act) return;
    if (act === "toggle") {
      const body = panel.querySelector("#uca-body");
      const hidden = body.style.display === "none";
      body.style.display = hidden ? "" : "none";
      e.target.textContent = hidden ? "—" : "+";
      return;
    }
    if (act === "run") run();
    if (act === "bank") {
      bankStats();
      bankExport();
    }
    if (act === "stop") {
      stopRequested = true;
      setStatus("正在停止…");
    }
    if (act === "submit") clickSubmit();
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount, { once: true });
  else mount();

  window.addEventListener("urlchange", () => {
    stopRequested = true;
    setTimeout(mount, 800);
  });
})();
