// All positions on the evidence side refer to the original UTF-8 text.
// In particular, normalizing punctuation must never normalize the source.
import { safe } from "./experience.mjs";
import { privacyRanges } from "./learning-privacy.mjs";

const bytes = Buffer.byteLength;
export const publishable = (s) =>
  typeof s === "string" &&
  !/[\r\n]/u.test(s) &&
  safe(s, 1) &&
  privacyRanges(s)?.length === 0;

export const overlaps = (ranges, [lo, hi]) =>
  ranges == null || ranges.some(({ start, end }) => start < hi && end > lo);
export const cutsRange = (ranges, at) =>
  ranges.some(({ start, end }) => start < at && at < end);

const finalMarks = /[。.!！；;？?\s]+$/u;
export const core = (s) => s.trimStart().replace(finalMarks, "");

// Commas are not sentence boundaries in general. Split only before an
// independently identifiable subject/intent, never after a bare qualifier.
const startOfIntent =
  /^(?:我(?:的)?(?:负责|是|在|偏好|更?喜欢|习惯|倾向|常用|以后|今后|希望|通常|职责|规则|要求|判断标准)|习惯|偏好|用的是|本项目|这个项目|该项目|所有项目|跨项目|以后|今后|往后|默认|每次|长期|更正|纠正|请记住|这次|本次|这回|今天|上次|另外|还有|联系人|联系(?:方式|我)|邮箱|电话|地址|网址|链接|路径|邮件地址|能否|请问|是否|I (?:am|prefer|usually)|from now on|always|contact|email)/iu;
const dependency =
  /(?:除非|除外|例外|除了|以外|之外|只要|只在|仅在|仅当|只限|仅限|只对|仅对|只适用|仅适用|限于|前提|否则|但|不过|然而|除去|如果|假如|要是|即使|即便|哪怕|若|当.+时|才(?:能|可|用|允许|采用)|情况下|不适用|不包括|不包含|另议|另行|条件是|针对|只有|一旦|除.*外|[，,](?:\s*)(?:对外|外部|内部|客户|其[他它](?:项目|情况|场景|客户)|另有|仅|限|而|反之)|(?:交付|发布|评审|发送|上线)时[，,]|(?:情况下|的话)[，,]|\b(?:unless|except|only if|only for|provided that|if|otherwise|but)\b)/iu;
const denial =
  /(?:不同意|不赞同|不希望|不愿意|不接受|不认可|不支持|不采纳|不确定|拒绝|否决|并非|不是|不代表|不算|没(?:有)?同意|没(?:有)?说|别记|不要记|禁止记|不(?:要|能|准|许|必|得|可|用|再)?(?:把.*)?(?:学[习会]|记住|记录|保存|收录|当成|存为)|忘记|撤销|作废|取消|当我没说|收回|说错了|不对|未定|待定|待确认|没(?:有)?(?:想好|决定|确定)|不一定|也许|可能|大概|再议|试试看|试试|看看|举例|例如|假设|假如|就好了|原话|转述|转发|(?:不|没|非)\s*(?:是|能|得|要|可|会)?\s*不|\b(?:what if|maybe|disagree|do not remember|don't remember)\b)/iu;
const continuation =
  /^(?:但|而是|只有|只限|仅限|仅在|只在|仅对|只对|仅此|限于|前提|否则|这只是|以上|上述|此条|这条|刚才|刚刚|前面|前一句|也不|不(?:要|能|行|适用|一定|是|对)|别|我(?:并)?不(?:同意|接受|认可|赞同|支持|确定)|并非|并不|除|例外|条件|特别是|注意[：:]|截止|截至|有效期|到期|暂时|不过|其实|更准确地说|不算|不代表|作废|收回|取消|撤销|忘记|unless\b|except\b|but\b|only\b)/iu;
const question =
  /[?？]|是否|能否|要不要|能不能|可以吗|可不可以|可否|是不是|怎么|如何|为什么|哪个|哪些|哪种|要不然|不如|请问|[吗么呢嘛](?:[。！\s]|$)|^(?:what|why|how|can|could|would|should)\b/iu;
const bareContext =
  /^(?:更正|纠正|修正|本项目|这个项目|该项目|所有项目|以后|今后|默认|我希望|我的要求|这次|仅此一次|本次|今天|本周|本月|这周|临时|暂时|这份|仅限本次|在.+(?:中|里)|[^，,。]{1,24}(?:(?<!小)时|之前|之后|期间|情况下|的话))$/u;
const oneOff =
  /(?:本次|这次|这一次|此次|这回|这一轮|仅此|仅这|只这|这份|这篇|本轮|当前任务|这一个|立即|马上|赶紧|这项任务|这张|本篇|先临时|临时|暂时|暂定|现在先|先按|下次再说|就这|这次例外|this time|for now|just once|one.off)/iu;
const recurring =
  /(?:以后|今后|往后|从今(?:天)?起|从现在起|默认|一律|始终|长期|每次|每(?:份|篇|天|周|月|年|次|个版本)|总是|通常|固定(?:用|为|使用|采用)|一直|惯例(?:是|为|[：:])|(?:约定|规范|规则|验收标准|验收门槛)(?:是|为|[：:])|我的(?:规则|判断标准)|请?记住|全局(?:通用|都|规则)|所有项目|跨项目|\b(?:always|from now on|default|every time|as a rule)\b)/iu;
const project =
  /(?:本|这(?:个)?|当前|该|我们(?:的)?)项目|项目(?:的?(?:文档|报告|周报|内部|对外)|内|里|中|约定|惯例|规范|规则)|(?:this|current) project\b/iu;
const crossProject =
  /(?:所有|全部|每个|各个|跨)(?:的)?项目|全局(?:都|通用|默认|适用|规则|偏好|[，：])|\b(?:all|across|every) projects?\b/iu;
const preference =
  /(?:我(?:的)?(?:更?喜欢|偏好|习惯|倾向|常用|通常|一直|不喜欢|不习惯)|^(?:习惯|偏好)|\bI (?:prefer|usually|like)\b)/iu;
const personalFact =
  /我(?:是|(?:在[^，,。]{0,32})?负责|的(?:职责|职位|岗位|职业|工作|母语|身份|团队|角色)|常用|使用的是|用的是|常驻|主要做)|^用的是|\bI (?:am|work|use)\b/iu;
const request =
  /(?:^(?:请(?!以后|今后|记住)|把|将|用|按|打开|生成|导出|设置|查看|给出|修改|改动|检查|修复|更新|切换|整理|恢复).{0,12}默认(?:值|方案|设置|配置|参数|选项|模式|模板|语言)|帮我|替我|给我(?:一|个)|请(?:你|您)?(?:先|帮|把|将|给|写|做|分析|调研|检查|生成|输出|整理)|我希望(?:你|您|能|得到|收到|有一份)(?!以后|今后|往后|每次|一直)|调研一下|一下吧|这(?:份|个任务|段)|给出选项|帮忙|先帮|试一下|请先|\bplease (?:write|create|give|make)\b)/iu;
const negative =
  /(?:禁止|禁用|而非|改掉|取代|代替|不(?:再|能|准|许|要|可|得|用|允许|使用|选|采用|写|发|做|放|加|保留|喜欢|习惯)|从不|绝不|别用|勿用|杜绝|避免|\b(?:never|don't|do not|must not)\b)/iu;
// Strip a label only for interpretation. Never rewrite the selected evidence
// or strip arbitrary text before a colon (it could be the scope of a list).
const heading =
  /^(?:新增|增加|新的?|具体|产品|项目|功能|详细|主要|补充)?(?:功能|要求|需求|背景|规则|说明|约定|设计)\s*[：:]\s*/u;
const suggestion = /建议|推荐|你说|按你|听你|提议|recommend|suggest/iu;
// These are someone else's decision or a withheld decision. No semantic
// receipt can substitute for the owner's assent. Match assertions, not a
// named product operation such as "客户确认按钮默认隐藏".
const reported =
  /(?:客户|甲方|乙方|同事|他人|对方|用户|领导|老板|团队|经理|第三方)(?:已经?|刚刚?|曾经|刚才|明确|仍未|尚未|还没|没有)?(?:确认|批准|同意|认可|决定|要求|表示|说)(?=了|过|如下|使用|采用|我们|将|要|应|默认|[，,。.！!：:；;“”\s]|$)|(?:我|本人)?(?:并|还|暂|尚)?(?:没(?:有)?|未|不)(?:正式|明确|亲自)?(?:确认|批准|认可|同意)|(?:我|本人)(?:暂|尚|还)?不确定|\b(?:the (?:client|customer) (?:approved|confirmed|said)|I (?:have not|did not|haven't|didn't) (?:approve|confirm)(?:d|ed)?)\b/iu;
const sharedLimit =
  /(?:下列|以下|这些|上述|以上|本组|本节|本段).{0,18}(?:仅|只|适用|限于|限用)|(?:仅|只)(?:用(?:于|在)|适用|允许|限于|供)/u;
const reservation =
  /撤回|撤掉|撤消|驳回|反对|否认|不认同|不成立|不生效|没同意|未确认|仅供|只是|为例|当然要|草案|草稿(?=[，,：:。]|$)|可选|举例|尚未|先不|试用|试运行|还有待|还没有|他的|他说/u;
// A named secondary field can be informational without making the
// primary selection provisional. Never remove a qualification from the
// proposed quote or apply this exception to a free-standing remark.
function reserved(s) {
  if (!reservation.test(s)) return false;
  const pair =
    /^(.+(?:按|以|采用|选用|使用)([^，,]{1,24}))[，,]\s*([\p{L}\d_-]{0,12}(?:字段|列|栏|编号|名称|日期|时间|金额|价格|单位))仅供参考$/u.exec(
      core(s),
    );
  if (!pair) return true;
  const [, primary, , field] = pair;
  return (
    !recurring.test(primary) ||
    reservation.test(primary) ||
    primary.includes(field) ||
    /^(?:这|该|此|同|其|前|上|所选)/u.test(field)
  );
}
const reference =
  /它|其(?:中|余|本身)|上述|前述|上面|前面|上条|上句|刚才|前一|同上|照旧|如此|前者|后者|(?:按|和|照|跟)(?:之前|上次|原来)|这(?:样|些|条|项|点|个(?:还|先|不|需|等|待|得))|此(?:项|条|事|类|处|前|结论)|\b(?:it|this|that|those|these)\b/iu;
const circumstance =
  /(?:^|[，,])\s*[^，,]+(?:时|前|后|状态下|模式下|阶段|期间)\s*[，,]/u;
const prerequisite =
  /(?:需经|需征得|有待|取决于|依赖|要看|才(?:生效|执行|算|适用)|后才|如有|不然|反之)/u;
const correction =
  /(?:更正|纠正|改为|改成|改用|改回|不再|修正|取代|instead of|correction)/iu;

function spans(text, ranges, splitIntents = true, startByte = 0) {
  const parts = [];
  let from = 0,
    offset = startByte,
    last = 0,
    boundary = startByte;
  function push(end) {
    const raw = text.slice(from, end);
    const part = raw.trim().replace(/^(?:\d{1,2}[.、）)]|[-*] )\s*(?=\S)/u, "");
    if (part) {
      const prefix = raw.slice(0, raw.indexOf(part));
      const start = boundary + bytes(prefix);
      // Trimming would otherwise make a line heading indistinguishable
      // from the opening words of a regular sentence.
      const ownLine =
        (from === 0 || text[from - 1] === "\n") &&
        raw.endsWith("\n") &&
        core(part) === part &&
        !/[，,]/u.test(part);
      parts.push({ text: part, start, end: start + bytes(part), ownLine });
    }
    boundary += bytes(raw);
    from = end;
  }
  for (const m of text.matchAll(/[。！？!?；;，,\n]+|\.(?=\s|$)/gu)) {
    const end = m.index + m[0].length;
    offset += bytes(text.slice(last, end));
    last = end;
    if (cutsRange(ranges, offset)) continue;
    if (!splitIntents && /^[，,]+$/u.test(m[0])) continue;
    const left = text.slice(from, m.index).trim();
    if (/^[，,]+$/u.test(m[0])) {
      const right = text.slice(end, end + 80).trimStart();
      if (
        !startOfIntent.test(right) ||
        bareContext.test(left) ||
        dependency.test(left) ||
        denial.test(left) ||
        /建议|推荐|按你|听你|同意|别记|只限|截至|之前|之内|[：:]\s*$/u.test(
          left,
        ) ||
        /^(?:当|在|对|只有|由于|为了|请|如果|只要)/u.test(left)
      )
        continue;
      push(m.index);
      boundary += bytes(m[0]);
      from = end;
    } else if (!(m[0] === "." && /^\d{1,2}$/u.test(left))) push(end);
  }
  push(text.length);
  return parts;
}

// A weak question is not evidence for the selected claim. Require another
// explicit topic and ask the reviewer to check the *whole* event. Word
// segmentation is used only as a veto / evidence of a topic, never to
// generate an object, a paraphrase, or an answer.
const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const filler = new Set(
  (
    "吗 呢 么 嘛 吧 的 是 要 能 有 都 会 也 再 改 换 讲 说 想 看 请 你 我 了 还 很 真 好 得 " +
    "真的 应该 是否 能否 可以 请问 如何 怎么 什么 需要 重新 再次 一下 还是 还有 之前 以后 方式 你的 " +
    "合适 适合 妥当 考虑 讨论 调整 修改 改变 更改 换掉 反过来 确认 确定 问题 按照 使用 采用 解释 介绍 再说 想想"
  ).split(" "),
);
const audience = /面向|受众|人群|目标用户|使用者|服务对象|用户群|^用户/u;
function distinctTopic(claim, neighbor) {
  if (audience.test(claim) && audience.test(neighbor)) return false;
  let last = "";
  for (const { segment, isWordLike } of segmenter.segment(neighbor)) {
    if (!isWordLike || filler.has(segment)) {
      last = "";
      continue;
    }
    // ICU can split a short name or noun into single characters.
    const word = segment.length === 1 ? last + segment : segment;
    last = segment.at(-1);
    if (word.length >= 2 && !claim.includes(word)) return true;
  }
  return false;
}

function constrained(s, title = false) {
  return (
    reported.test(s) ||
    sharedLimit.test(s) ||
    denial.test(s) ||
    reserved(s) ||
    dependency.test(s) ||
    prerequisite.test(s) ||
    circumstance.test(s) ||
    (title ? timeHeading(s) : expiry(s) !== null) ||
    /仅.{0,12}有效|限本|有效期|时限|过期|止于|失效|为止/u.test(s)
  );
}

const weakModal =
  /是否|能否|能不能|可不可以|要不要|会不会|是不是|可能|也许|大概|可选/gu;
function independentQuestion(claim, s) {
  if (
    reference.test(s) ||
    /这|那|其|此|(?<!应)该|之前/u.test(s) ||
    suggestion.test(s) ||
    oneOff.test(s) ||
    correction.test(s)
  )
    return false;
  // Only remove weak modal words and interrogative forms for this check.
  // A veto, date, exception, or qualifier in the same question still wins.
  const [topic] = s.split(weakModal, 1);
  const rest = s.replace(weakModal, " ").trim();
  if (
    constrained(rest) ||
    negative.test(rest) ||
    continuation.test(rest) ||
    /不(?!同)|没/u.test(rest)
  )
    return false;
  // The same product can be context for a question about a different
  // property. A repeated focus immediately before a modal is still a veto.
  const focus = topic
    .split(/[，,的]/u)
    .at(-1)
    .trim();
  if (focus.length >= 2 && claim.includes(focus)) return false;
  const target = core(rest)
    .replace(/[吗么呢嘛吧]$/u, "")
    .trimEnd();
  const value = core(claim)
    .split(/面向|用于|默认|必须|不得/u)
    .at(-1);
  if (value.length >= 2 && target.endsWith(value)) return false;
  return distinctTopic(claim, rest);
}

// A location alone can restrict the claim. A new subject acting at a
// location, or a task with its own location, can instead be reviewed.
function separateScene(claim, s) {
  const [first] = s.split(/[，,]/u, 1);
  const at = first.indexOf("在");
  if (at >= 2) return distinctTopic(claim, first.slice(0, at));
  if (at !== 0) return false;
  const scene = /^在(.+)[里中内上](.+)$/u.exec(first);
  return (
    scene &&
    (addition.test(scene[2]) || pureTask.test(scene[2])) &&
    distinctTopic(claim, scene[1])
  );
}

// Headers can scope a whole list. For other introductory text distinguish
// a completed previous action from a condition that still needs its subject.
function limitsNext(claim, raw, adjacent, ownLine) {
  const lead = raw.replace(heading, "");
  if (!lead) return false;
  if (/[：:]$/u.test(lead)) return true;
  const inline = adjacent && /[，,]$/u.test(lead);
  // A standalone line can govern the following list without a colon.
  // Its layout alone never qualifies a claim. Require an actual limit.
  const title = ownLine && !pureTask.test(lead) && !request.test(lead);
  const scoped =
    title || /以下|下列|这些|[：:]|仅|只限|有效|为止|截至|截止/u.test(lead);
  if (reported.test(lead) || sharedLimit.test(lead)) return true;
  if ((adjacent || scoped) && (constrained(lead, title) || negative.test(lead)))
    return true;
  if (adjacent && (bareContext.test(core(lead)) || reference.test(lead)))
    return true;
  if (
    oneOff.test(lead) &&
    (inline || scoped || (adjacent && /限|演示|试验/u.test(lead)))
  )
    return true;
  if (suggestion.test(lead)) {
    const topic = lead.replace(
      /(?:按|听|依|照|采纳|接受|同意|采用|就用)?你?的?(?:推荐|建议)的?/gu,
      " ",
    );
    if (inline || scoped || !distinctTopic(claim, topic)) return true;
  }
  if (!inline) return false;
  const last = lead.slice(0, -1).split(/[，,]/u).at(-1).trim();
  if (last.startsWith("在")) return !separateScene(claim, last);
  return /(?:[的对向为时在不下]|改为|当作|比如|目前|仅|只|先不)$/u.test(last);
}

function limitsPrevious(s) {
  return (
    constrained(s) ||
    negative.test(s) ||
    continuation.test(s) ||
    reference.test(s) ||
    suggestion.test(s) ||
    (oneOff.test(s) &&
      !/^(?:这次|本次|这份)(?:请|先|帮我|给我|要你)/u.test(s)) ||
    /^(?:外部|内部|对外|客户|其他|或者|而|才|请勿|禁止|至于|项目外|时|之前|之后|仅|这并非)/u.test(
      s,
    )
  );
}

// Inspect the entire event, including withdrawn or private qualifications
// beyond a sentence or page break. No context text leaves this module.
function inspectContext(part, before, after, ranges) {
  function block(row) {
    part.qualified = true;
    if (overlaps(ranges, [row.start, row.end])) part.private = true;
  }
  function check(row, preceding, adjacent) {
    const s = row.text.replace(/^[，,\s]+/u, "");
    if (!core(s)) return;
    if (question.test(s)) {
      if (
        overlaps(ranges, [row.start, row.end]) ||
        !independentQuestion(part.text, s)
      )
        block(row);
      else part.needsContext = true;
    } else if (preceding) {
      if (limitsNext(part.text, s, adjacent, row.ownLine)) block(row);
    } else if (limitsPrevious(s)) block(row);
    else if (adjacent && /^[，,]/u.test(row.text)) {
      // A comma cannot sever the rest of an action. Require a separate
      // request, field, or statement with its own subject.
      if (
        pureTask.test(s) ||
        request.test(s) ||
        (startOfIntent.test(s) && !recurring.test(s))
      )
        return;
      if (
        separateScene(part.text, s) ||
        (namedBehavior(s) &&
          distinctTopic(part.text, s.split(continuingBehavior)[0]))
      )
        part.needsContext = true;
      else block(row);
    }
  }
  before.forEach((row, i) => check(row, true, i === before.length - 1));
  after.forEach((row, i) => check(row, false, i === 0));
  return part;
}

export function locateStatement(text, range, ranges, basis) {
  const buffer = Buffer.from(text);
  const [lo, hi] = range;
  if (
    !ranges ||
    range.length !== 2 ||
    lo >= hi ||
    lo < 0 ||
    hi > buffer.length ||
    range.some(
      (n) =>
        !Number.isSafeInteger(n) ||
        (buffer[n] & 0xc0) === 0x80 ||
        cutsRange(ranges, n),
    )
  )
    return { complete: false, private: true };
  const quote = buffer.subarray(lo, hi).toString();
  if (basis) return projectPart(buffer, range, ranges, quote, basis);
  const parts = spans(text, ranges);
  const i = parts.findIndex((p) => lo >= p.start && lo < p.end);
  const part = parts[i];
  if (!part) return { complete: false, private: overlaps(ranges, range) };
  const title = part.text.match(heading)?.[0] ?? "";
  const start = lo === part.start ? part.start : part.start + bytes(title);
  const s = start === part.start ? part.text : part.text.slice(title.length);
  return inspectContext(
    {
      complete: lo === start && hi <= part.end && core(s) === core(quote),
      text: s,
      private: overlaps(ranges, [part.start, part.end]),
      qualified:
        dependency.test(s) ||
        prerequisite.test(s) ||
        circumstance.test(s) ||
        /[：:]$/u.test(s),
    },
    parts.slice(0, i),
    parts.slice(i + 1),
    ranges,
  );
}

// An unsupported date is a limit, never an indefinite permission. Resolve
// only one unambiguous upper bound, measured from the original utterance.
const calendarDate =
  /(?<!\d)(\d{4})(?:-(\d{1,2})-(\d{1,2})|年(\d{1,2})月(\d{1,2}))[日号]?(?!\d)/u;
const relative = /本周|这周|本月|这个月|今天|今日/u;
const otherTime =
  /期间|截止|截至|到期|有效[期至到]|试点|试行|[0-9一二三四五六七八九十]+[年月日号]|周[一二三四五六日天末]|下周|下月|这段时间|最近|暂用|近期|目前|短期|这几天|本季度|今年|明年|明天|今晚|上周|昨天|到.+为止|未来.{0,8}[天周月年]|\d{4}[-/.]\d|until|today|tomorrow|this week|next week/iu;
// A date or an explicit period can head a list. Relative adjectives
// inside an ordinary section name alone do not give the list an expiry.
function timeHeading(s) {
  return (
    calendarDate.test(s) ||
    relative.test(s) ||
    otherTime.exec(s)?.[0] === s ||
    /期间|截止|截至|到期|有效期|试点|试行/u.test(s)
  );
}
function expiry(s, at) {
  const date = calendarDate.exec(s);
  if (date) {
    const before = s.slice(0, date.index);
    const after = s.slice(date.index + date[0].length);
    const from = before.replace(/(?:截至|截止|有效期?)?(?:至|到)?\s*$/u, "");
    const to = after.replace(/^\s*(?:之前|前|为止|止|期间)/u, "");
    if (
      (!/(?:截至|截止|到|至)\s*$/u.test(before) && to === after) ||
      otherTime.test(from + to) ||
      relative.test(from + to) ||
      /^\s*(?:以后|之后|后|起|开始|\d)/u.test(after)
    )
      return NaN;
    const iso = [
      date[1],
      (date[2] ?? date[4]).padStart(2, "0"),
      (date[3] ?? date[5]).padStart(2, "0"),
    ].join("-");
    const end = Date.parse(iso);
    return Number.isFinite(end) && new Date(end).toISOString().startsWith(iso)
      ? end
      : NaN;
  }
  // A weekday selected as a calendar setting is a value, not a deadline.
  // Leave all other date markers, including a separate expiry, intact.
  const period = s
    .replace(/从(?:今天|今日)起/gu, "")
    .replace(
      /(使用|采用|选择|以|将|用|把)周[一二三四五六日天](?=(?:作为|为|当作)(?:起点|周首|起始日|第一天|每周的?第一天))/gu,
      "$1",
    );
  if (otherTime.test(period)) return NaN;
  if (!relative.test(period)) return null;
  if (!Number.isFinite(at) || relative.test(period.replace(relative, "")))
    return NaN;
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  if (/本周|这周/u.test(period))
    d.setDate(d.getDate() + 7 - ((d.getDay() + 6) % 7));
  else if (/本月|这个月/u.test(period)) d.setMonth(d.getMonth() + 1, 1);
  else d.setDate(d.getDate() + 1);
  return d.getTime();
}

export function qualified(text) {
  return constrained(text) || oneOff.test(text) || addition.test(text);
}

export function interpret(part, candidate, at) {
  const s = (part.text ?? "").replace(heading, "");
  const end = expiry(
    candidate.projectBasis === "projectFact"
      ? s.replace(/目前(?=默认)/u, "")
      : s,
    at,
  );
  const timed =
    Number.isFinite(end) && end > at && candidate.duration === "limited";
  const once =
    oneOff.test(s) ||
    candidate.duration === "once" ||
    ((end !== null || candidate.duration === "limited") && !timed);
  const global =
    crossProject.test(s) &&
    !/(?:不|非|并非|不适用|不包括|除外).{0,8}(?:全部|所有|每个|全局|跨项目)/u.test(
      s,
    );
  const suggested =
    /(?:按|听|依|照|采纳|接受|同意|采用|就用|赞同).{0,8}(?:推荐|建议|你说|你的|你选)|推荐的|你建议|你推荐|as (?:you )?(?:recommended|suggested)/iu.test(
      s,
    );
  const uncertain =
    !part.complete ||
    bareContext.test(core(s)) ||
    part.qualified ||
    reported.test(s) ||
    question.test(s) ||
    denial.test(s) ||
    reserved(s) ||
    /^(?:同意|不同意|好的?|可以|没问题|行|是的?|嗯|收到|ok|yes|no)[。！!.]*$/iu.test(
      s,
    ) ||
    /(?:都这样|按上次|和之前一样|照旧|就这样|照此|就按这个|同上|按原来|按这个来|以后再说|以后再定|以后再议|我建议)/u.test(
      s,
    );
  const durable =
    recurring.test(s) ||
    (project.test(s) &&
      /(?:都(?:用|要|写|使用|采用|遵循)|统一|固定|始终|一律|通用|标准是|惯用|约定|惯例|规定|默认|必须(?:用|使用|采用|遵循))/u.test(
        s,
      ));
  // A dated deliverable still is a single task. A bounded convention
  // needs a recurring object and a verifiable way of handling it.
  const boundedRule =
    timed &&
    /(?:文档|报告|周报|月报|日报|汇报|回复|记录|说明).{0,16}(?:用|采用|保持|先写|先列|统一|遵循|不得|禁止)/u.test(
      s,
    );
  const isCorrection = correction.test(s);
  const habit = preference.test(s);
  const fact =
    personalFact.test(s) || (timed && /我在|我(?:目前)?住|我驻/u.test(s));
  const choice = candidate.kind === "choice";
  const command =
    /^(?:请|帮我|把|将|先|给我|检查|修复|生成|提取|设置|调整|更新|修改|整理|输出|使用默认|按默认|用默认)/u.test(
      s,
    ) && !/以后|今后|往后|从现在起|每次|一律|长期|始终|记住/u.test(s);
  const explicitIntent = candidate.projectBasis
    ? candidate.scope === "project" &&
      candidate.duration === "long" &&
      projectIntent(s, candidate.projectBasis)
    : candidate.kind === "fact"
      ? fact
      : candidate.kind === "preference"
        ? habit || (durable && /(?:我|个人|偏好|喜欢|习惯|prefer)/iu.test(s))
        : candidate.kind === "correction"
          ? isCorrection && (durable || /更正|纠正|修正/u.test(s))
          : candidate.kind === "standard" &&
            !habit &&
            !fact &&
            (durable || boundedRule);
  return {
    once,
    global,
    suggested,
    uncertain,
    project:
      /本项目|这(?:个)?项目|当前项目|该项目|我们(?:的)?项目|(?:this|current) project\b/iu.test(
        s,
      ),
    negative: negative.test(s),
    validUntil: timed ? end : null,
    correction: isCorrection,
    explicit:
      !choice &&
      explicitIntent &&
      !(
        candidate.kind === "standard" &&
        /(?:目前|当前|现在|原本|过去|以前|现有)(?:的)?默认|默认(?:值|选项|设置|配置)?已(?:经|改|更新|切换)/u.test(
          s,
        )
      ) &&
      !command &&
      !request.test(s) &&
      (candidate.duration === "long" || timed) &&
      core(s).length >= 3,
  };
}

// Only a complete conditional can be considered, with the original
// consequence and optional alternative still in the same quote. Remaining
// dependencies (exceptions, approvals, nested conditions) stay local.
function completeConditional(s) {
  const [prefix, condition, extra] = core(s).split(
    /如果|若(?!干)|当(?=[^，,]+时[，,])/u,
  );
  if (!condition || extra != null) return false;
  const [main, alternative, more] = condition.split("否则");
  if (more != null || (alternative != null && alternative.trim().length < 2))
    return false;
  const pieces = main.replace(/[，,]\s*$/u, "").split(/[，,]\s*则?|则/u);
  return (
    pieces.length >= 2 &&
    pieces.every((x) => x.trim().length >= 2) &&
    !dependency.test([prefix, ...pieces, alternative].join(" "))
  );
}

const addition = /^(?:新增|增加)/u;
const continuingBehavior =
  /(?:自动|统一|必须|不得|始终|永远|一律|都(?:要|需|用|得|应)|每(?:当|次|个|一)|默认|固定|不应|只能|只允许|应当|长期|持续|每逢|\b(?:must|automatically|always|default)\b)/iu;
function namedBehavior(s) {
  const clauses = core(s)
    .split(/[，,]/u)
    .map((x) => x.trim());
  return clauses.some((body, i) => {
    const verb = continuingBehavior.exec(body);
    if (!verb || verb.index + verb[0].length >= body.length) return false;
    // A coordinated predicate may borrow its subject from the previous
    // clause, but never reach outside the selected interval.
    const subject = verb.index ? body.slice(0, verb.index) : clauses[i - 1];
    return (
      subject?.length >= 2 &&
      !addition.test(subject) &&
      !pureTask.test(subject) &&
      !request.test(subject) &&
      !bareContext.test(subject) &&
      !/^(?:如果|否则|然后|再|需要|它|其中|这样|这个也|请|先|把|将)/u.test(
        subject,
      )
    );
  });
}

function projectPart(buffer, [lo, hi], ranges, s, basis) {
  const left = buffer.subarray(0, lo).toString();
  const right = buffer.subarray(hi).toString();
  const before = left.trimEnd();
  const after = right.trimStart();
  const leftBoundary =
    !before ||
    /(?:[。.!！?？；;，,：:]|(?:^|\s)(?:\d{1,2}[、）)]|[-*]))$/u.test(before) ||
    /\n\s*$/u.test(left);
  const rightBoundary =
    !after ||
    /[。！!；;.]$/u.test(s) ||
    /^[。！!；;,.，]/u.test(after) ||
    /^\s*\n/u.test(right);
  const body = s.replace(heading, "");
  const rule = basis === "projectRule";
  const conditional = rule && completeConditional(body);
  const comma = /[，,]$/u.test(before) && !/\n\s*$/u.test(left);
  const complex =
    comma || /[，,]/u.test(body) || conditional || addition.test(body);
  const part = {
    text: s,
    complete:
      leftBoundary &&
      rightBoundary &&
      !!core(body) &&
      !/[。！？!?；;\r\n]/u.test(core(s)),
    private: overlaps(ranges, [lo, hi]),
    qualified:
      (dependency.test(body) && !conditional) ||
      prerequisite.test(body) ||
      (rule &&
        (addition.test(body) || comma || conditional) &&
        !namedBehavior(body)) ||
      /[，,]$/u.test(s) ||
      /^[?？]/u.test(after) ||
      /[：:“”"'「」]/u.test(body) ||
      /^(?:并|且|而|也|所以|就|因此|故|再|然后|否则|此外|上述|这个(?:也|就)|它|其余|该项|其中|那么|此时)/u.test(
        body,
      ),
    ...(complex && { needsContext: true }),
  };
  return inspectContext(
    part,
    spans(left, ranges, false),
    spans(right, ranges, false, hi),
    ranges,
  );
}

const pureTask =
  /^(?:(?:先|再|然后|接着|请|请你|麻烦|现在|帮我|给我|你先|顺便|继续|只需|只要|本次|这次|一下|把|将|对此|完成|做一下|做一次|[，,\s])*)(?:测一下|验证|检查|查一下|分析|调研|搜索|对照|查阅|查看|打开|看一下|审阅|对比|总结|帮忙|解释|启动|运行|跑|测试|打包|合并|定位|排查|执行|提交|编译|构建|部署|重试|更新版本|review\b|run\b|test\b|check\b|please\b)/iu;
const deliberate =
  /(?:选择|采用|采纳|同意|接受|倾向|反对|换成|改用|改[成为]|不(?:再|要|用|同意)|例外|决定|拒绝|而非|优先|[AaBb][、，.]|(?:这次|本次|这份|临时).*(?:用|保持|按|保留|改为|换成|先给))/u;
export function noDecision(text, c) {
  const buffer = Buffer.from(text);
  const s = buffer
    .subarray(...c.quote)
    .toString()
    .trim()
    .replace(heading, "");
  // Check the actual imperative even if only its object was selected.
  // A model-supplied kind or reason cannot create a decision.
  const lead = buffer
    .subarray(0, c.quote[0])
    .toString()
    .split(/[。！？!?；;，,\n]/u)
    .at(-1);
  const instruction = (lead + s).trim().replace(heading, "");
  if (
    (pureTask.test(instruction) || addition.test(instruction)) &&
    !deliberate.test(instruction) &&
    !preference.test(instruction) &&
    !personalFact.test(instruction) &&
    !suggestion.test(instruction) &&
    !recurring.test(instruction.replaceAll("默认", "")) &&
    !namedBehavior(instruction)
  )
    return true;
  if (
    c.questionLinked ||
    c.optionHash ||
    c.influenced ||
    c.reason ||
    c.projectBasis ||
    !["fact", "preference", "standard", "choice"].includes(c.kind)
  )
    return false;
  return (
    !deliberate.test(s) &&
    !recurring.test(s) &&
    !personalFact.test(s) &&
    !preference.test(s) &&
    (pureTask.test(s) ||
      /[？?]$/u.test(s) ||
      /^(?:如何|为什么|哪些|能否|可否|是否|怎么|有什么|请问|what|how|can you|could you)/iu.test(
        s,
      ))
  );
}
export function productDefault(raw) {
  const statement = core(raw).replace(
    /^(?:(?:本项目|这个项目|该项目|今后|以后|从现在起|往后|定下来|统一|[，, ])+)/u,
    "",
  );
  // Literal object + atomic action. No widening one list to another, no
  // implicit waiver of time, condition, privacy, or human approval.
  const match =
    /^([\p{Script=Han}a-z0-9_-]{2,32})默认(?:采用|使用|为)?((?:按|以|用|显示|开启|关闭|隐藏|保存为|导出为|选择|选中|保留|启用|禁用)[\p{L}\d _-]{1,36})$/iu.exec(
      statement,
    );
  if (
    !match ||
    qualified(raw) ||
    denial.test(statement) ||
    negative.test(statement) ||
    /(?:内部|对外|外部|仅|[全部各此某该]项目|用户组|角色|暂|现在|目前|只|之后|之前|今天|今年|尚未|例外|时$)/u.test(
      match[1],
    ) ||
    /(?:或者|除|否则|而|时候|以外|仅|以及|同时|如果|之[前后])/u.test(match[2])
  )
    return null;
  return { object: match[1], action: match[2] };
}
function projectIntent(s, basis) {
  if (
    core(s).length < 5 ||
    core(s).length > 256 ||
    pureTask.test(s) ||
    (addition.test(s) && basis !== "projectRule") ||
    denial.test(s) ||
    reserved(s) ||
    suggestion.test(s) ||
    /(?:^(?:先|把|将|请|帮|给我|你|改为|调整|优化|支持一下|更新|修复|设置一下|当前这|本次|现在请)|应该试|准备|讨论|尝试|暂用|看起来|设想|考虑|好像|我(?:感觉|认为|喜欢|偏好|习惯)|客户说|对方说)/u.test(
      s,
    )
  )
    return false;
  if (basis === "projectFact")
    return !/(?:以后|今后|一律|明确要求|必须|不得|应该|应当|希望|需要你|务必|请记得|请做)/u.test(
      s,
    );
  return (
    basis === "projectRule" &&
    (recurring.test(s) || continuingBehavior.test(s)) &&
    !/(?:原来|原本|当前是|现在|现有|现状|之前|此前|上次|曾经|目前|目前是|已经|本来|当前默认|当前的|旧版|之前版本|检查默认|使用默认(?:值|参数|设置)|默认配置是什么)/u.test(
      s,
    )
  );
}

export function contextReviewEligible(text, candidate, part, spec) {
  if (!part.complete || part.private || spec.once || spec.suggested)
    return false;
  const buffer = Buffer.from(text);
  const [lo, hi] = candidate.quote;
  const left = buffer.subarray(0, lo).toString();
  const right = buffer.subarray(hi).toString();
  // Only unscoped labels can be omitted. A suffix like “要求” on its
  // own says nothing about the scope or speaker of the preceding words.
  const neutral =
    /^(?:产品|项目|系统|业务|研发|开发|设计|功能|需求){0,2}(?:描述|说明|要求|需求|规则|规范|约定|概述)\s*[：:]\s*/u;
  const body = (s) => s.trim().replace(heading, "").replace(neutral, "");
  const claim = body(part.text);
  const veto = (s) =>
    reported.test(s) ||
    sharedLimit.test(s) ||
    denial.test(s) ||
    reserved(s) ||
    prerequisite.test(s) ||
    oneOff.test(s) ||
    /设想|如下|尚待|例外|除外|截至|截止|有效期|为止|再定|别定|说[，,：:]|^(?:限|只供|仅供)/u.test(
      s,
    );
  const dependent = /^(?:该项|并|且|也|再|然后|因此|那么|此时)/u;
  if (
    buffer.subarray(lo, hi).toString() !== part.text ||
    /[\r\n]/u.test(part.text) ||
    !safe(claim) ||
    /^\s*[?？]/u.test(right) ||
    /[，,]$|[：:“”"'「」]/u.test(claim) ||
    dependent.test(claim) ||
    veto(claim) ||
    question.test(claim) ||
    suggestion.test(claim) ||
    (dependency.test(claim) && !completeConditional(claim)) ||
    reference.test(claim) ||
    request.test(claim) ||
    crossProject.test(claim)
  )
    return false;

  // A trigger cannot supply a missing subject for its consequence.
  function consequence(s) {
    const [first] = s.split(/[，,]/u, 1);
    if (!/^(?:如果|若)/u.test(first) && !circumstance.test(first + "，"))
      return s;
    return s.replace(/^[^，,]+?(?:[，,]\s*则?|则)/u, "");
  }
  function subject(s) {
    const [main] = core(s).split(/[，,]/u, 1);
    if (
      !main ||
      pureTask.test(main) ||
      request.test(main) ||
      continuation.test(main)
    )
      return;
    const verb =
      continuingBehavior.exec(main) ??
      /禁止|不允许|不能|不可|显示|展示|包含|保留|保存|生成|支持|提供|允许|返回|出现|需要|应该|可以|按(?=.+(?:排序|分组|汇总))/u.exec(
        main,
      );
    if (
      !verb ||
      verb.index < 2 ||
      !/^[^的]/u.test(main.slice(verb.index + verb[0].length))
    )
      return;
    const name = main.slice(0, verb.index).trim();
    if (
      bareContext.test(name) ||
      addition.test(name) ||
      reference.test(name) ||
      dependent.test(name) ||
      /^(?:我|你|请|先|把|将|需要|调整|修改|更新|设置|整理|输出|生成|使用|按|用)|已经|现有|原本|现在|考虑|尝试|一下/u.test(
        name,
      )
    )
      return;
    return name;
  }
  const action = consequence(claim);
  const own = subject(action);
  // Preserve rejections of commands and descriptions of the current default.
  if (continuingBehavior.test(action)) {
    if (
      !namedBehavior(action) ||
      (!spec.explicit &&
        (claim === action || !projectIntent(action, "projectRule")))
    )
      return false;
  } else if (!own) {
    // Some recurring behaviours describe a complete interaction and its
    // outcome instead of using a word like "always". The first classifier
    // already selected a long-lived product obligation. Only defer complete,
    // declarative cases to the independent semantic check.
    const [object, ...outcome] = core(action).split(/[，,]/u);
    if (
      !/[。！!.]$/u.test(action) ||
      !outcome.length ||
      !outcome.every((clause) => clause.trim().length >= 2) ||
      object.length < 4 ||
      bareContext.test(object) ||
      pureTask.test(action) ||
      continuation.test(action) ||
      /^(?:请|先|帮|你|我|把|将|修改|调整|设置|生成|创建|打开|选择|执行|添加|新增)|目前|已经|原来|之前|现有|过去|考虑|尝试|计划|一下/u.test(
        action,
      ) ||
      !/(?:需要|应该|允许|可以|支持|必须|不得|显示|展示|返回|保存|提供|记录|禁止)/u.test(
        action,
      )
    )
      return false;
  }

  // Recheck every other row at the verified occurrence. Only a complete
  // action on a separate subject can own its own trigger or subfield.
  function allows(row, preceding) {
    const s = body(row.text.replace(/^[，,\s]+/u, ""));
    if (!s) return true;
    if (question.test(s)) return independentQuestion(claim, s);
    if (veto(s) || dependent.test(s) || /以下|下列/u.test(s)) return false;
    // A short change heading can name a different feature. It stays in
    // owner for a mandatory scope check, never in a rule inferred locally.
    if (
      preceding &&
      /^(?:新增|增加|修改|更改|调整|更新|优化|删除|添加)[\p{L}]{1,16}[：:，,]$/u.test(
        s,
      ) &&
      !constrained(s, true) &&
      !suggestion.test(s) &&
      !negative.test(s)
    )
      return true;
    if (/[：:]$/u.test(s)) return false;
    if (
      preceding &&
      row.ownLine &&
      body(s + "：") &&
      !pureTask.test(s) &&
      !request.test(s) &&
      !subject(s)
    )
      return false;
    if (suggestion.test(s)) {
      const target = core(s).split(suggestion).at(-1);
      if (target && !distinctTopic(claim, target)) return false;
    }
    if (
      preceding
        ? !limitsNext(claim, s, true, row.ownLine)
        : !inspectContext({ text: claim }, [], [row], []).qualified
    )
      return true;
    if (
      preceding &&
      separateScene(claim, s) &&
      /[。！!.]$/u.test(s) &&
      !suggestion.test(s) &&
      !negative.test(s) &&
      !reference.test(s)
    )
      return true;
    if (
      suggestion.test(s) ||
      continuation.test(s) ||
      reference.test(s.split(/[，,]/u, 1)[0]) ||
      (dependency.test(s) && !completeConditional(s)) ||
      (own && s.includes(own))
    )
      return false;
    const clauses = core(s)
      .split(/[，,]/u)
      .map((v) => v.trim())
      .filter(Boolean);
    const last = clauses.at(-1);
    if (
      !last ||
      bareContext.test(last) ||
      circumstance.test(last + "，") ||
      /[：:]$/u.test(last)
    )
      return false;
    if (
      preceding &&
      /[，,]$/u.test(s) &&
      !last.startsWith("其中") &&
      limitsNext(claim, last + "，", true, false)
    )
      return false;
    const other = subject(consequence(s));
    if (other) return distinctTopic(claim, other);
    return (
      clauses.length >= 2 &&
      !dependency.test(s) &&
      !pureTask.test(last) &&
      !negative.test(last) &&
      (preceding || !/^[，,]/u.test(row.text)) &&
      distinctTopic(claim, last) &&
      last.length >= 4
    );
  }
  return (
    spans(left, [], false).every((row) => allows(row, true)) &&
    spans(right, [], false, hi).every((row) => allows(row, false))
  );
}
