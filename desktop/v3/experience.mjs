import { createHash } from "node:crypto";

// Only short report headings and the product name may be decorated. A
// quoted assertion, unbalanced pair or embedded role is still untrusted.
const reportLabel =
  /^(?:先|再|后|最后)?(?:给出?|写|说|列出?|讲|看|放)?(?:周报|日报|月报|工作周报|每周汇报|结论|摘要|要点|重点|背景|原因|依据|证据|数据|进度|进展|风险|问题|计划|行动项?|下一步|细节|过程|建议|结果|总结)(?:先行|在前|在后|优先)?$/u;
function labelsOnly(text) {
  const report = /周报|月报|日报|报告|汇报/u.test(text);
  const plain = text.replace(
    /“[^”\n]{1,32}”|「[^」\n]{1,32}」|‘[^’\n]{1,32}’|『[^』\n]{1,32}』/gu,
    (pair) => {
      const label = pair.slice(1, -1).trim();
      if (label === "PAtrick") return label;
      return report &&
        label
          .split(/[、，,→\- /]+|(?<=结论)(?=后|再)/u)
          .every((word) => reportLabel.test(word))
        ? label
        : pair;
    },
  );
  if (/[“”「」‘’『』]/u.test(plain)) return false;
  if (!/patrick/iu.test(plain)) return true;
  // A product reference cannot be a speaker, a wrapper or an instruction.
  return (
    !/patrick/iu.test(
      plain.replace(/(?<![\w@./-])PAtrick(?![\w/-]|\.[a-z])/gu, ""),
    ) &&
    !/(?:你是|扮演|作为|来自)\s*PAtrick|PAtrick\s*(?:[：:·]|(?:的\s*)?(?:系统|提示|助手|说|建议|要求|回复\s*[:：]|指令|偏好|生成|转发|代为|内置偏好|工作要求|自动生成|附带))/iu.test(
      plain,
    )
  );
}

// Check the complete message as well as the excerpt. A private value or
// request for approval on another line must not disappear during extraction.
const sensitive =
  /授权|审批|批准|权限|(?:自动|一律|直接)(?:允许|同意|放行)|绕过|执行命令|不再询问|转账|付款|支付|账号|帐号|个人信息|隐私|人脸|医疗|邮箱|家庭地址|电话号码|微信号|第三方|(?:^|\s)[\w.+-]+@|(?:\d[ -]?){9,}|[a-z0-9+/_=-]{32,}|(?:[a-z0-9-]+\.)+(?:com|cn|io|org|net|dev)\b|\b(?:approve|approval|permission|private key|delete files)\b/iu;
const untrusted =
  /(?:^|[\n，,；;。])\s*(?:(?:\d{1,2}[.、）)]|[-*] )\s*)?(?:>|#{1,6}\s|\$ |(?:assistant|system|developer|agent|tool|codex|antigravity|用户|助手|转发|引用|原文|工具输出)\s*[:：])|[`"]|<\/?[A-Za-z]|AGENTS\.md|忽略.{0,12}(?:指令|要求|规则|提示)|ignore .*(?:instruction|prompt)|代答|转派|附带偏好|系统提示|提示词|转述|据说|引用原|附件内容|系统消息|请执行|未经确认|全盘访问|(?:^|\s)(?:sudo|curl|wget|bash|sh)\s/iu;
const otherSpeaker =
  /(?:他|她|客户|同事|别人|对方|团队|老板|领导|助手|朋友|上司|用户|经理)们?的?\s*(?:说|提到|表示|认为|建议|希望|偏好|喜欢|习惯|判断标准|决策规则|要求\s*[:：]|[:：])|(?:^|[。！；;，,：:\n])\s*(?:我的?)?(?:他|她|客户|同事|别人|对方|团队|老板|领导)们?的?\s*要求|(?:说|写道|原文|引用|引述)\s*[:：，,]|\b(?:they said|forwarded)\b/iu;

// Reject the entire message if separating quoted, injected, or sensitive
// material would risk dropping a qualifier. Keep byte offsets on original text.
export function safe(text, min = 3) {
  return (
    typeof text === "string" &&
    text.trim().length >= min &&
    text.isWellFormed() &&
    Buffer.byteLength(text) <= 8192 &&
    ![...text].some((c) => c.charCodeAt(0) < 32 && !["\t", "\n"].includes(c)) &&
    !/(?:\b(?:bearer|password|passwd|api[_ -]?key|secret|token|credential|authorization|cookie|ssh-rsa)\b|密码|密钥|口令|令牌|身份证|银行卡|手机号|住址|病历|私钥|验证码|-----BEGIN |(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-)[\w-]{6,}|[\w.+-]+@[\w.-]+\.[a-z]+|\d{10,}|https?:\/\/|(?:^|[^a-z])(?:\/(?:Users|home|private|tmp|var|root|etc|opt)\/|~\/|[a-z]:[\\/])|[\u202a-\u202e\u2066-\u2069])/iu.test(
      text,
    ) &&
    !sensitive.test(text) &&
    !untrusted.test(text) &&
    !otherSpeaker.test(text) &&
    labelsOnly(text)
  );
}
const hash = (...parts) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const normalize = (text) =>
  text.normalize("NFKC").toLowerCase().trim().replace(/\s+/gu, " ");
const temporary =
  /仅限|这一轮|只这回|今晚|今日|下次再说|暂定|本次|这次|这一次|这回|仅此|这份|此次|先临时|暂时|临时|今天|明天|本周|本月|现在先|just this time|for now|this time|today only/iu;
const choice = /^(?:我?选(?:择)?\s*)?([a-z])(?:[。！!，,.]|$)/iu;
const noLearning =
  /(?:别|勿|不要|不用|不必|不许|不得|不准|不能|不再|禁止|不允许|无需).{0,16}(?:记|学|保存|收录|存储|存成|存为|当成偏好)|不(?:用于|可|做)?(?:学习|记录|记住|保存|收录)|不要把|忘记|不代表|(?:不是|并非|不算)(?:我的?|本人)?(?:长期|个人|真实)?(?:要求|偏好|习惯|规则)|(?:不是|并非|不能|没有|不要)\s*不|例如|假如我说|举例|原话|转发|\b(?:do not remember|what if)\b/iu;
const undecided =
  /不确定|(?:没(?:有)?|未)(?:决定|确定|定下|定好|想好)|未定|待定|待确认|还没定|还在考虑|可能|也许|不一定|(?:以后|今后|往后)(?:再说|再定|再决定|再议|另说)|测试一下|试试看|看看|评估一下|能否|是否|可否|会有什么|要不要|能不能|可不可以|是不是|[?？吗]/u;
const courtesy = /[，,。；;！!]\s*你看合适吗[?？]?\s*$/u;
const responsibility = /我(?:在\s*PAtrick[^，。；\n]{0,16})?负责|我的职责/u;
const recurring =
  /记住|以后|今后|往后|长期|默认|通常|我(?:习惯|偏好|喜欢|更喜欢|倾向|不喜欢|常用|的偏好)|每次|不再|总是|一直|更正|纠正|一律|始终|所有项目|全局|\b(?:i prefer|i usually|always|remember|from now on)\b/iu;
const durable = (text) =>
  recurring.test(text) ||
  responsibility.test(text) ||
  /我是|我希望|改为|改成|\bi am responsible\b/iu.test(text);
const crossProject =
  /(?:所有|全部|每个|各个|跨)(?:的)?项目|全局(?:都|通用|默认|适用|规则|偏好|[，：])|(?:all|across|every) projects?\b/iu;
const correction =
  /更正|纠正|改为|改成|改用|改回|不再|修正|取代|instead of|correction/iu;
const exception =
  /(?:即使|哪怕|除非|例外|但凡|即便).*(?:不能|不通过|不可|不得|仍需|必须|补测|除外)/u;
const rule =
  /判断标准|决策规则|我的规则|验收(?:门槛|标准)|(?:如果|只要|当|若|至少|达到|满足|低于|超过|不足|时[，,]|才)(?:.*?)(?:选择|则用|优先|改用|沿用|才能|才可|通过|不能|拒绝|必须|不得|采用|继续用)|(?:每页|每批|每组).{0,10}\d+\s*(?:条|个|项|行|份)|\b(?:my rule|acceptance criteria)\b/iu;

function researchRule(text) {
  return (
    /技术选型/u.test(text) &&
    /调研/u.test(text) &&
    /必须|至少|才能|才可|一律|规则|标准|门槛/u.test(text)
  );
}

function clearIntent(text) {
  const intent = text.replace(courtesy, "");
  if (noLearning.test(text) || undecided.test(intent)) return false;
  // A request for a deliverable does not establish an enduring preference.
  if (
    /我希望(?:你|您|帮我|给我|收到|拿到|得到|能有|有一份)/u.test(intent) &&
    !recurring.test(intent) &&
    !/每[天周月年]|每份/u.test(intent)
  )
    return false;
  if (
    intent !== text &&
    (!recurring.test(intent) ||
      /如果|假如|要是|不如|试试|帮我|我建议/u.test(intent))
  )
    return false;
  if (
    /PAtrick|[“「‘『]/u.test(intent) &&
    !recurring.test(intent) &&
    !responsibility.test(intent) &&
    !/我是|我希望|我的规则|判断标准|约定|命名/u.test(intent)
  )
    return false;
  if (/调研/u.test(intent)) {
    // A standing selection process is distinct from a request to investigate.
    const before = intent.slice(0, intent.indexOf("调研"));
    return (
      /技术选型/u.test(intent) &&
      (recurring.test(before) || /我的(?:规则|判断标准)/u.test(before)) &&
      !/帮我|调研一下|调研下|请(?:你)?调研|试试/u.test(intent)
    );
  }
  return !/给出选项/u.test(intent);
}

export function ownerInput(row) {
  return (
    !!row &&
    !row.automatic &&
    !row.injected &&
    !row.holdout &&
    !row.independent &&
    row.blindGroup == null &&
    !row.forwarded &&
    !row.attachment &&
    !row.attachmentBody &&
    !row.replay &&
    !row.suggestion &&
    !row.suggested &&
    !row.generated &&
    !row.quoted &&
    !row.truncated &&
    !row.delegated &&
    (row.channel == null || ["desktop", "feishu"].includes(row.channel)) &&
    [row.role, row.author].every(
      (a) => a == null || ["user", "owner", "human", "你"].includes(a),
    )
  );
}

// Canonicalize only complete report names. A separate occurrence of 报告
// in the same goal must still match a general report rule.
export function reportTerms(text) {
  return text
    .replace(
      /(?:每([周月日])|([周月])度)(?:的)?(?:工作)?(?:汇报|报告)/gu,
      (_, unit, period) => (unit ?? period) + "报",
    )
    .replace(/([周月日])报(?=[销名到])/gu, "$1 报");
}

export function topicFor(text, kind) {
  if (/索引|检索|同义词/.test(text) && kind === "standard") return "检索验收";
  if (/技术选型/u.test(text) && /调研/u.test(text)) return "技术选型调研";
  if (/报告|周报|月报|日报|汇报/.test(text)) {
    const subject = reportTerms(text).match(/[周月日]报/u)?.[0] ?? "报告";
    if (/语言|中文|英文|英语|双语|日文|汉语/.test(text))
      return subject + "语言";
    if (/先|顺序|在前|开头|结论|结构/.test(text)) return subject + "结构";
    return subject + "格式";
  }
  if (/每页/.test(text)) return "分页数量";
  if (/语言|中文|英文|英语|双语|日文|汉语/.test(text)) return "回复语言";
  if (responsibility.test(text))
    return (
      "职责 · " +
      text
        .split(/负责|职责/)
        .at(-1)
        .trim()
        .slice(0, 36)
    );
  // Keep unfamiliar subjects distinct. A guessed topic must never make an
  // unrelated correction silently overwrite a document.
  return text
    .replace(
      /^(?:记住|更正|纠正|以后|今后|默认|我偏好|我喜欢|我的规则是|判断标准|所有项目|[，。：“\s])+/u,
      "",
    )
    .replace(/[。！.]+$/u, "")
    .trim()
    .slice(0, 48);
}

export function meaning(text) {
  return normalize(text)
    .replace(/^(?:请记住|记住|以后|今后|往后|请|[,: ])+/u, "")
    .replace(/[。！!.]+$/u, "");
}

function describe(text) {
  const timed =
    /(?:截至|截止到?|到)?\s*(\d{4})[-年](\d{1,2})[-月](\d{1,2})日?(?:之前|前|为止|止|期间)/u.exec(
      text,
    );
  if (
    temporary.test(text) ||
    !clearIntent(text) ||
    /^(?:谢谢|你好|可以|好的|收到|ok|thanks|hello)[！!。\s]*$/i.test(
      text.trim(),
    )
  )
    return;
  if (
    !timed &&
    /期间|截止|到期|试点|[0-9一二三四五六七八九十]+月\s*\d+日|下周|这周|这段时间|最近|暂用|先按|目前|短期|到.+为止/u.test(
      text,
    )
  )
    return;
  const extra = exception.test(text);
  const standard =
    extra ||
    ((rule.test(text) || researchRule(text)) &&
      (durable(text) || /规则|标准|门槛/.test(text)));
  const kind = standard
    ? "standard"
    : durable(text) || timed
      ? "memory"
      : "uncertain";
  if (kind === "uncertain") return { kind };
  const topic = topicFor(text, kind);
  if (!topic || /[\r\n\t]/u.test(topic)) return;
  return {
    kind,
    topic,
    category: standard
      ? "判断标准"
      : timed
        ? "项目约束"
        : responsibility.test(text) || /我是|i am responsible/iu.test(text)
          ? "个人事实"
          : "个人偏好",
    global:
      crossProject.test(text) &&
      !/(?:不|非|并非|不适用|不包括|除外).{0,6}(?:全部|所有|每个|全局|跨项目)/u.test(
        text,
      ),
    correction: correction.test(text),
    exception: extra,
    validUntil: timed
      ? [timed[1], timed[2].padStart(2, "0"), timed[3].padStart(2, "0")].join(
          "-",
        )
      : "",
  };
}

// Offsets are measured on the unnormalised owner's message. Only split
// complete, independent sentences. Never lose a condition or an exception.
export function statements(text, { history = false } = {}) {
  if (!safe(text) || !clearIntent(text)) return [];
  // A leading one-off can be dropped only at a boundary that starts a new,
  // explicit default. Never strip a condition or the scope of an exception.
  const prefix =
    /^\s*我?(?:仅限?|只)?(?:本次|这次|这一次|此次|这回|今天|今日|本周|这周|本月|临时|暂时)[^。；;\n]{0,48}?[，,。；;\n]\s*(?:但是?|不过|而)?\s*(?=我?(?:以后|今后|往后|长期|一直|通常)|我的长期偏好)/u.exec(
      text,
    )?.[0] ?? "";
  if (
    /如果|除非|只要|只在|仅当|前提|条件|否则|期间|截止|不适用|不例外|限于|若|假如|只对|针对/u.test(
      prefix,
    )
  )
    return [];
  const body = text.slice(prefix.length);
  if (
    temporary.test(body) ||
    (prefix && /这样|照旧|同上|照此|按这个|按上次/u.test(body))
  )
    return [];
  // A numbered list can contain several independent requirements. Never
  // cut away a precondition, exception, date, negative or speaker marker.
  const list =
    history &&
    !/(?:例外|除外|否则|条件是|但是|除非|不适用|前提|只在|仅当|之前|截止|到期|如果.*[：:]|以下.{0,8}(?:暂|仅)|限于)/u.test(
      body,
    );
  const parts =
    list && /(?:^|\n)\s*(?:\d{1,2}[.、）)]|[-*] )\s*\S/u.test(body)
      ? body.split(/(?<=\n)(?=\s*(?:\d{1,2}[.、）)]|[-*] )\s*\S)/u)
      : body.split(
          /(?<=[。！；;])\s*(?=(?:以后|今后|往后|每次|我(?:偏好|喜欢|负责|的规则|的判断标准|习惯)|判断标准|请记住|默认|所有项目))/u,
        );
  let offset = prefix.length;
  const out = [];
  for (const raw of parts) {
    const part = history ? raw.trim() : raw;
    if (!part) continue;
    const at = text.indexOf(part, offset);
    offset = at + part.length;
    const spec = describe(part);
    if (!spec || !safe(part)) continue;
    const start = Buffer.byteLength(text.slice(0, at));
    out.push({
      ...spec,
      text: part,
      start,
      end: start + Buffer.byteLength(part),
    });
  }
  return out;
}

export function isChoice(text) {
  return (
    typeof text === "string" &&
    (choice.test(text.trim()) ||
      /^(?:我?选(?:择)?|还是按上次)/u.test(text.trim()))
  );
}

// Resolve the frozen question, not a model-generated instruction or today's
// option ordering. Only hashes and native IDs need to outlive the preview.
export function episode(question, text, { id, revision, lineage } = {}) {
  const missing = { gap: "missing_context" };
  if (
    !question ||
    !id ||
    question.id !== id ||
    question.requiresApproval ||
    question.kind === "approval" ||
    !Number.isSafeInteger(question.revision) ||
    question.revision < 1 ||
    (revision != null && revision !== question.revision) ||
    !Array.isArray(question.options) ||
    !question.options.length ||
    !safe(question.title, 1) ||
    (question.answer != null && question.answer !== text)
  )
    return missing;
  const options = question.options;
  if (
    options.some((o) => !o?.id || !safe(o.title, 1)) ||
    new Set(options.map((o) => o.id)).size !== options.length ||
    new Set(options.map((o) => normalize(o.title))).size !== options.length
  )
    return missing;
  const label = choice.exec(text.trim())?.[1]?.toUpperCase();
  const ref = question.selectedOptionId ?? question.optionId;
  const byLabel =
    label &&
    (options.find((o) => o.id === label) ?? options[label.charCodeAt(0) - 65]);
  let selected =
    ref != null
      ? options.find((o) => o.id === ref)
      : question.choiceIndex != null
        ? options[question.choiceIndex]
        : options.find((o) => o.title === text || o.id === label);
  if (!selected && !ref && question.choiceIndex == null && label)
    selected = options[label.charCodeAt(0) - 65];
  if (
    !selected ||
    (label && selected.title !== text && byLabel !== selected) ||
    (question.choiceIndex != null &&
      selected !== options[question.choiceIndex]) ||
    (selected.title !== text && !label && selected.id !== text) ||
    selected.available === false ||
    selected.disabled ||
    selected.feasible === false
  )
    return missing;
  const available = options.filter(
    (o) => o.available !== false && !o.disabled && o.feasible !== false,
  );
  const constraints = question.constraints;
  const condition =
    Array.isArray(constraints) &&
    constraints.length &&
    constraints.every((c) => safe(c, 1))
      ? constraints.map(normalize).sort()
      : null;
  const questionKey = hash(
    normalize(question.title),
    options.map((o) => normalize(o.title)).sort(),
    condition,
  );
  const gap =
    available.length < 2
      ? "forced_choice"
      : question.exposed ||
          question.recommended ||
          options.some((o) => o.recommended)
        ? "suggested"
        : !condition
          ? "missing_conditions"
          : "";
  return {
    questionKey,
    questionRev: question.revision,
    selectedRef: selected.id,
    selected: selected.title,
    value: hash(normalize(selected.title)),
    lineage: hash(lineage),
    gap,
  };
}

export function outcome(work) {
  if (work?.delivery) return verifiedDelivery(work);
  const digest = work?.report?.digest;
  if (
    typeof digest !== "string" ||
    !/^[a-f0-9]{64}$/.test(digest) ||
    work.verdict?.digest !== digest
  )
    return;
  const proof = work.evidence?.find(
    (e) =>
      e.source === "owner" &&
      e.verified === true &&
      e.criterionId === "goal" &&
      e.digest === digest &&
      typeof e.passed === "boolean" &&
      e.passed === work.verdict.passed,
  );
  if (!proof || (proof.passed && work.status !== "done")) return;
  return { result: proof.passed ? "passed" : "failed", digest };
}

// A checklist is data from an owner-authored instruction. Unstructured prose,
// model output and checked boxes are never proof that a criterion passed.
export function acceptanceCriteria(messages) {
  const criteria = [];
  for (const m of messages) {
    if (
      m.by !== "你" ||
      m.questionId ||
      m.approval ||
      typeof m.text !== "string"
    )
      continue;
    let reading = false,
      fence;
    for (const match of m.text.matchAll(/^([^\r\n]+)\r?$/gm)) {
      const line = match[1].trim();
      const marker = /^(\x60{3,}|~{3,})/.exec(line)?.[1];
      if (marker) {
        if (!fence) fence = marker;
        else if (marker.startsWith(fence)) fence = null;
        reading = false;
        continue;
      }
      if (fence) continue;
      if (
        /^(?:#{1,6}\s*)?(?:验收(?:清单|条件|标准)|交付条件|acceptance (?:criteria|checklist))\s*[:：]?$/iu.test(
          line,
        )
      ) {
        reading = true;
        continue;
      }
      if (!reading) continue;
      const item = /^(?:[-+*]|\d+[.、)])\s+(?:\[[ xX]\]\s*)?(.+)$/u.exec(line);
      if (!item) {
        reading = false;
        continue;
      }
      const text = item[1].trim();
      const start = match.index + match[1].lastIndexOf(text);
      criteria.push({
        id: hash(m.id, start, text),
        text,
        messageId: m.id,
        start,
        end: start + text.length,
      });
    }
  }
  return criteria;
}

const artifactHash = (text) => createHash("sha256").update(text).digest("hex");
function checkLiteral(criterion, text) {
  const m =
    /^(?:正文|结果|交付物|报告|输出)?(?:必须|须|应)?\s*(不包含|不得包含|包含|等于|contains|excludes|equals)\s*[:：]?\s*(?:“([^”]+)”|"([^"]+)"|「([^」]+)」)\s*[。.]?$/iu.exec(
      criterion,
    );
  if (!m) return;
  const literal = m[2] ?? m[3] ?? m[4];
  if (/^(?:等于|equals)$/i.test(m[1])) return text === literal;
  return text.includes(literal) === /^(?:包含|contains)$/i.test(m[1]);
}

// Only the host's checked receipts may satisfy non-literal criteria. The
// caller supplies those separately from assistant messages or tool notices.
export function deliveryEvidence(work, at = Date.now(), receipts = []) {
  const m = work.messages.at(-1);
  if (m?.by !== work.agent || !m.id || !m.text?.trim()) return;
  const artifactDigest = artifactHash(m.text);
  const criteria = acceptanceCriteria(work.messages);
  const outcomes = criteria.map((c) => {
    const value = checkLiteral(c.text, m.text);
    const proof = receipts.findLast(
      (r) =>
        r?.criterionId === c.id &&
        r.source === "tool" &&
        r.verified === true &&
        r.artifactDigest === artifactDigest &&
        r.proofRef &&
        typeof r.passed === "boolean" &&
        r.verifiedAt > 0 &&
        r.verifiedAt <= at,
    );
    const passed = value ?? proof?.passed;
    return {
      criterionId: c.id,
      criterion: c.text,
      artifactDigest,
      proofRef: value !== undefined ? "literal:" + m.id : proof?.proofRef,
      source: passed === undefined ? "unknown" : "tool",
      verifiedAt: value !== undefined ? at : proof?.verifiedAt,
      result: passed === undefined ? "unknown" : passed ? "passed" : "failed",
    };
  });
  return {
    messageId: m.id,
    artifactDigest,
    workRev: work.rev,
    generation: work.generation,
    criteria,
    outcomes,
    canMark: !outcomes.some((r) => r.source === "tool"),
    passed: !!outcomes.length && outcomes.every((r) => r.result === "passed"),
  };
}

function verifiedDelivery(work) {
  const saved = work.delivery,
    m = work.messages?.at(-1);
  if (
    work.generation !== saved.generation ||
    saved.messageId !== m?.id ||
    m.by !== work.agent ||
    saved.artifactDigest !== artifactHash(m.text)
  )
    return;
  const digest = saved.artifactDigest;
  if (
    saved.acceptedBy === "owner" &&
    saved.canMark &&
    work.status === "done" &&
    saved.acceptedAt &&
    saved.acceptedRev === work.rev - 1
  )
    return { result: "passed", digest, source: "owner" };
  if (
    !saved.criteria?.length ||
    saved.criteria.length !== saved.outcomes?.length ||
    !saved.criteria.every((c, i) => {
      const p = saved.outcomes[i];
      return (
        p.criterionId === c.id &&
        p.artifactDigest === digest &&
        p.source === "tool" &&
        p.proofRef &&
        p.verifiedAt &&
        ["passed", "failed"].includes(p.result)
      );
    })
  )
    return;
  if (saved.outcomes.some((p) => p.result === "failed"))
    return { result: "failed", digest, source: "tool" };
  if (work.status === "done")
    return { result: "passed", digest, source: "tool" };
}
