// All positions on the evidence side refer to the original UTF-8 text.
// In particular, normalizing punctuation must never normalize the source.
import { safe } from "./experience.mjs";
import { originalNumber, inNumberedLine } from "./learning-units.mjs";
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

export function locateStatement(
  text,
  range,
  ranges,
  basis,
  separateOffer = false,
) {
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
  if (basis)
    return projectPart(buffer, range, ranges, quote, basis, separateOffer);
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

function projectPart(buffer, [lo, hi], ranges, s, basis, separateOffer) {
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
  const previous = spans(left, ranges, false);
  const subsequent = spans(right, ranges, false, hi);
  if (
    separateOffer &&
    rule &&
    !ranges.length &&
    !part.qualified &&
    part.complete &&
    independentAfterOffer(previous, subsequent, s)
  ) {
    part.afterOffer = true;
    return part;
  }
  return inspectContext(part, previous, subsequent, ranges);
}

const pureTask =
  /^(?:(?:先|再|然后|接着|请|请你|麻烦|现在|帮我|给我|你先|顺便|继续|只需|只要|本次|这次|一下|把|将|对此|完成|做一下|做一次|[，,\s])*)(?:测一下|验证|检查|查一下|分析|调研|搜索|对照|查阅|查看|打开|看一下|审阅|对比|总结|帮忙|解释|启动|运行|跑|测试|打包|合并|定位|排查|执行|提交|编译|构建|部署|重试|更新版本|review\b|run\b|test\b|check\b|please\b)/iu;
const deliberate =
  /(?:选择|采用|采纳|同意|接受|倾向|反对|换成|改用|改[成为]|不(?:再|要|用|同意)|例外|决定|拒绝|而非|优先|[AaBb][、，.]|(?:这次|本次|这份|临时).*(?:用|保持|按|保留|改为|换成|先给))/u;
// Filter an imperative even when the extractor calls it a project fact.
// A named product behaviour or a deliberate choice needs its own reading.
const operation =
  /^(?:请你?|麻烦|帮我|替我|给我|你先|然后|接着|现在|直接|继续|顺便|先|再|把|将|并|去|\s){0,6}(?:清空|清理|复制|删除|备份|关闭|移动|上传|导出|导入|安装|卸载|重启|读取|替换|修复|修改|整理|更新|补充|撰写|优化|新建|恢复|生成|拉取|推送|检出)|^(?:请|帮我|替我)(?:把|将).+(?:清空|清理|删除|备份|导出)$|(?:推送|提交|部署)到(?:远程|服务器|主分支)|^把.+(?:清除|删除|备份|导出)$|^从.+(?:检索|查找|搜索|下载)|^按照.+(?:执行|处理)$|^用完.+(?:还原|恢复)$|(?:执行|清除|提交|尝试)一次$/u;
// Require both an action form and a bound object or attempt. A date,
// number of copies or time window can also be a product parameter.
const briefRequest =
  /^(?:请|帮我|给我|现在|先|再|顺便|直接|麻烦|\s){0,4}(?:把(?!手|柄|关|控|握)|给[这那]|([\p{Script=Han}])一\1|([看查算读找试测])\2|[\p{L}]{1,3}一下|[\p{L}]{1,2}一[张份段遍][这那本现今昨刚当]|(?:单独.{1,3}|\p{Script=Han}[出掉回走])[^，,。]{0,6}(?:刚|昨|上个|这|那))|^\p{Script=Han}[出掉回走]到.{1,24}那一|^(?:在|用|对|从|给|替)[这那].{1,36}(?:一下|一遍|给我)|^[\p{L}]{1,2}几[\p{Script=Han}].{1,16}(?:出来|给我|过来)$|^.{1,20}(?:给我看|给我发来|给我听)$/u;
// The first word can name a feature ("导出记录禁止显示姓名").
// Preserve its prohibition or separate predicate for ordinary review.
const featureState =
  /^(?!请|帮|给我|替我|把(?!手|柄)|将|现在|先)[\p{L}\d_-]{3,24}(?:禁止|不得|必须|不应|沿|放在|位于|呈现|隐藏|展示|显示|提供|配有|保存(?:半|\d|[一二三四五六七八九十])|不可|不能|不允许)/u;
function operationOnly(s) {
  return (
    (operation.test(core(s)) || briefRequest.test(core(s))) &&
    !featureState.test(s) &&
    !/^把.+(?:作为|用作|当作|当成|定为|设为|选为)/u.test(s) &&
    !retentionSubject(s) &&
    !deliberate.test(s) &&
    !recurring.test(
      s.replaceAll("默认", "").replace(/往后(?=挪|移|推迟)/u, ""),
    ) &&
    !namedBehavior(s) &&
    !preference.test(s) &&
    !personalFact.test(s) &&
    !suggestion.test(s) &&
    !circumstance.test(s) &&
    !dependency.test(s)
  );
}
// A role in a single offer does not establish a recurring duty. Check the
// sentence around the selected bytes, not just a model-selected clause.
// This is a veto only. Returning false never supplies positive evidence.
export function assistanceOffer(text, c) {
  if (
    c.kind !== "standard" ||
    c.scope !== "project" ||
    !text.includes("我") ||
    !/(?:可以|随时|尽管)/u.test(text)
  )
    return false;
  const [start, end] = c.quote;
  const sentence = spans(text, [], false).find(
    (p) => p.start <= start && end <= p.end,
  );
  if (!sentence) return false;
  return assistanceLine(sentence.text);
}

function assistanceLine(s) {
  const line = s.replace(/[。！!；;.]+$/u, "");
  const parts = line.split(/[，,]/u);
  if (
    parts.length !== 2 ||
    recurring.test(line) ||
    continuingBehavior.test(line)
  )
    return false;
  const [condition, permission] = parts.map((v) => v.trim());
  if (
    !condition ||
    !/^(?:你|我)?(?:可以|尽管|随时)/u.test(permission) ||
    /[。！？；;?!\n\r“”「」"]|约定|规定|分工|规矩|职责|惯例|一向|习惯|偏好|规程|流程|负责|照旧|照常|归我|由我|每|系统|工具|插件|编辑器|浏览器|程序|服务端|机器人|助手|应用|界面|页面|功能|按钮|软件|平台|客户端|文案|都|务必|禁止|不得|不需要/u.test(
      line,
    )
  )
    return false;
  return (
    (/需要我(?!们)/u.test(condition) && /我(?!们)/u.test(permission)) ||
    /^(?:你)?(?:可以|随时|尽管)(?:直接|先|随时|来|主动)?(?:找|叫|问|联系|敲|喊|拉)我(?!们)/u.test(
      permission,
    ) ||
    /我(?:可以)?帮你/u.test(permission)
  );
}

// "看看" can close an offer of help. Only remove that ambiguity from
// the neighbouring context check, never from the text or its evidence.
function independentAfterOffer(before, after, claim) {
  if (
    before.length !== 1 ||
    after.length ||
    !/^(?:以后|今后|往后).+(?:都要|必须|一律).+/u.test(claim)
  )
    return false;
  const first = before[0].text;
  return (
    /看看。$/u.test(first) &&
    assistanceLine(first) &&
    !limitsNext(claim, first.slice(0, -3) + "。", true, false) &&
    !/仅|限|以下|只|如果|若|例子|比如|例如|假设|至于|参考|前提|一并|适用|[：:]/u.test(
      first,
    )
  );
}

function instructionFor(text, c) {
  const b = Buffer.from(text);
  const lead = b
    .subarray(0, c.quote[0])
    .toString()
    .split(/[。！？!?；;，,\n]/u)
    .at(-1);
  const excerpt = b
    .subarray(...c.quote)
    .toString()
    .trim()
    .replace(heading, "");
  return (lead + excerpt).trim().replace(heading, "").replace(ordering, "");
}

// A declaration cannot be manufactured by trimming away a question mark.
// Apply this even if a later, permissive review would accept the item.
const collective =
  /(?:这份|本|整份|该|此|整张|这张)?清单.{0,12}(?:条件|批准|通过|适用|生效|无效|限|等|待|暂|撤|才)|(?:否决|撤[回销]|拒绝|收回|反对|作废|不(?:同意|采纳|执行|接受|学|适用|生效|通过)).{0,8}(?:清单|要求|约定|规则|规定|方案)|(?:本|该|此|这|整|上述|前面|以上|两个|以下|上一)(?:份|项|条|个|些|一|的|一组){0,2}(?:组|条|项|规则|要求|约定|清单|规定|方案|条件|标准).{0,10}(?:只|仅|限|不|无效|才|待|尚|例外|除外|取消|撤|作废)|(?:只|仅)(?:发|提供|展示|开放|给|用于|供).{0,18}(?:用|看|参考|生效|可见)[。.!！\s]*$|有条件才|才成立|(?:判断|选择|练习|考试|测试|示例|模拟)题(?:[：:。.!！\s]|$)/u;
const tentativeTail =
  /^[，,、:：。；;！!\s]*(?:这样|上面|上述|这一条|以上|这么做|这样做)?(?:是否可行|能行吗|合理吗|可以吗|行不行|可以不|可行吗|好不好|好吗|是否合适|可以么|如何|对吗|行吗|对不对)(?:[？?。．!\s]|$)/u;
// A review can't turn an unresolved action into a standing instruction,
// or detach an otherwise complete sentence from a later exemption.
// Inspect adjacent original text, never a normalized or truncated copy.
const onHold =
  /还(?:在|没|未|需|得|拿不准|悬着)|没(?:有)?定[。！\s]*$|尚无(?:结论|定论)|暂缓|暂不(?:采用|实施|确定|上线|执行|通过)|(?:还没|尚未|未曾|尚待|暂未|仍未|没能)(?:敲定|定下|选定|定案|定好|决定|确定|拍板)|(?:仍|还|正)在(?:考虑|评估|讨论|商议|商讨|研究)|(?:还[要得需]|仍需)等.{0,36}(?:定|再|确认|结论)|待(?:讨论|确定|决定|商定|确认|斟酌|评估|核实|审核|定夺|复议|敲定|研究|批准|评审)|(?:还要|还需|需要|再行|还得)再?(?:商量|商定|讨论|决定|评估|确认)|\b(?:on hold|postponed|undecided|pending approval)\b/iu;
const exemption =
  /免[除于]|无需|不必|不受.{0,64}(?:约束|限制)|不(?:予|采用|执行|采纳|再要求|适用|显示|保留|提供)|去掉|只(?:在|给|限|对|按|适用|展示)|仅(?:在|限|用|对|供)|取消|撤[回销]|否决|例外|除外|作废|\b(?:waived|exempt from|does not apply)\b/iu;
// ICU may tokenize an entire product name as single Han characters.
// A literal overlap can only withhold a decision, never grant one.
function overlappingSubject(s, item) {
  if (sharesName(s, item)) return true;
  for (const [, pair] of item.matchAll(/(?=(\p{Script=Han}{2}))/gu))
    if (!filler.has(pair) && s.includes(pair)) return true;
  return false;
}
// Compare the object *before* the exception, not a common predicate
// such as "显示". An omitted subject or a variant alone cannot prove
// that the amendment belongs to something else.
function qualificationOutside(b, [from, to], s) {
  // An amendment can restate the object far away from its changed
  // action, as in "公告板 ...，改为 ...". Keep both pieces together.
  const literal = b.subarray(from, to).toString().trim().replace(ordering, "");
  const topic = /^[\p{L}\d_-]{3}/u.exec(literal)?.[0];
  // A shared object in two different predicates alone is insufficient.
  // A weak polarity cue must qualify the repeated topic, not another
  // subject mentioned before it. Explicit withdrawals are checked below.
  function revises(line) {
    const item = line.trim().replace(ordering, "");
    const at = item.indexOf(topic);
    if (at < 0) return false;
    const after = item.slice(at + topic.length);
    return (
      /改[用成为作]|不[再用必]|撤[回销]|别再|转为|仅|只|除外|取消|放弃|掉了|没通过/u.test(
        after,
      ) ||
      ((at === 0 || item[at - 1] === "的") &&
        /[不未没限改别先撤停删弃替才]/u.test(after))
    );
  }
  for (const side of [b.subarray(0, from), b.subarray(to)]) {
    const text = side.toString();
    if (
      topic &&
      !/^(?:本项目|该项目|每次|所有|我们|当|如果|以后|默认)/u.test(topic) &&
      text.split(/[\r\n。；;]/u).some(revises)
    )
      return true;
    if (!onHold.test(text) && !exemption.test(text)) continue;
    for (const { text: item } of spans(text, [], false)) {
      const mark = onHold.exec(item) ?? exemption.exec(item);
      if (!mark) continue;
      const subject = item.slice(0, mark.index).trim();
      if (
        subject.length < 2 ||
        /^(?:原来?的?|旧|此|上述|当初|之前|刚才|前面|其他|其余|本条)(?:设计|方案|要求|决定|规则|那条|内容|约定)?$|(?:版|款|型号|场景|期间|阶段|状态下)$/u.test(
          subject,
        ) ||
        bareContext.test(subject) ||
        overlappingSubject(s, subject) ||
        reference.test(item) ||
        unresolvedNumber.test(item) ||
        continuation.test(item) ||
        !distinctTopic(s, subject)
      )
        return true;
    }
  }
  return false;
}
export function statementVeto(text, c, additive = false) {
  const s = instructionFor(text, c);
  const b = Buffer.from(text);
  const tail = b.subarray(c.quote[1]).toString();
  return (
    question.test(s) ||
    /需不需要|应不应该|适不适合|([\p{Script=Han}])不\1|要多(?:久|长)|几(?:天|次|秒)合适/u.test(
      s,
    ) ||
    (onHold.test(s) &&
      !(additive && core(s) === core(b.subarray(...c.quote).toString()))) ||
    qualificationOutside(b, c.quote, s) ||
    tentativeTail.test(tail) ||
    collective.test(text) ||
    /^[\p{Zs}\t]*[？?]/u.test(tail) ||
    operationOnly(s) ||
    (pureTask.test(s) && !deliberate.test(s) && !namedBehavior(s)) ||
    (inNumberedLine(text, c.quote) &&
      /^(?:我的)?(?:个人)?(?:偏好|要求|职责)[：:。]?$|选择第[一二三四五六七八九十0-9]+项|设(?:置)?为默认$/u.test(
        core(s),
      ))
  );
}

export function noDecision(text, c) {
  // A literal option label can look like a command. The decision path
  // must validate its question, options, version and owner independently.
  if (c.kind === "choice" && c.questionLinked && c.optionHash) return false;
  const instruction = instructionFor(text, c);
  if (operationOnly(instruction)) return true;
  if (
    !c.questionLinked &&
    !c.influenced &&
    !c.optionHash &&
    standaloneHeading(instruction) &&
    !c.reason
  )
    return true;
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
  const s = Buffer.from(text)
    .subarray(...c.quote)
    .toString()
    .trim()
    .replace(heading, "");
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

// Only unscoped labels can be omitted. A suffix like “要求” on its
// own says nothing about the scope or speaker of the preceding words.
const neutral =
  /^(?:产品|项目|系统|业务|研发|开发|设计|功能|需求){0,2}(?:描述|说明|要求|需求|规则|规范|约定|概述)\s*[：:]\s*/u;

export function contextReviewEligible(
  text,
  candidate,
  part,
  spec,
  checkList = false,
) {
  if (!part.complete || part.private || spec.once || spec.suggested)
    return false;
  const buffer = Buffer.from(text);
  const [lo, hi] = candidate.quote;
  if (checkList && itemContext(text, lo, hi) === null) return false;
  const left = buffer.subarray(0, lo).toString();
  const right = buffer.subarray(hi).toString();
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

// Keep the raw, open-ended reading of confirmed proofs from older
// protocols. A new project fact must describe an existing state. An
// implementation plan or a title is not evidence of that state.
function intendedProjectFact(quote) {
  const claim = core(quote).replace(heading, "").replace(ordering, "");
  return /(?:计划(?:在|将|做|把|于|使用|推出|采用)|我(?:们)?想|想要|想在|想通过|打算|希望|准备|拟(?:在|用|做|增加|采用)|预计|要(?:在|做|用|把|增加|完成)|将(?:要|会|在|于|使用|采用)|需要(?:在|做|用|把|增加|完成)|^需(?:要)?|^要|^(?:wish|plan)|\b(?:want|planning|hope|would like) to\b)/iu.test(
    claim,
  );
}
export function presentProjectFact(quote) {
  const claim = core(quote).replace(heading, "").replace(ordering, "");
  return (
    !intendedProjectFact(quote) &&
    /(?:是|用于|面向|服务于|定位|负责|采用|使用|基于|运行|属于|已有|支持|包含|包括|由|在用|设在|设有|现有|现在|目前|当前|默认|主要|提供|分为|构成|组成|搭建|部署|叫作|名为|名称为|为.{1,24}(?:系统|工具|项目|平台|产品)|\b(?:is|are|uses|provides|supports|targets)\b)/iu.test(
      claim,
    )
  );
}

// A parameter of the product is not a lifetime for the owner's statement.
// Do not remove a calendar value or an expiry elsewhere in the sentence.
function sharesName(claim, other) {
  // ICU can merge a conjunction and part of the next short name. Check
  // separately enumerated objects before falling back to word boundaries.
  if (
    other
      .split(/和|与|及|、|或|跟|听|按|采用|建议|推荐|你的/u)
      .some((part) => part.trim().length > 1 && claim.includes(part.trim()))
  )
    return true;
  for (const { segment, isWordLike } of segmenter.segment(other)) {
    if (
      isWordLike &&
      segment.length > 1 &&
      !filler.has(segment) &&
      claim.includes(segment)
    )
      return true;
  }
  return false;
}
const periodSetting =
  /(?:保存|保留|归档|留存)(?:期限|周期|时长)(?:设为|应为|为|是)\s*(?:[1-9]\d{0,2}|[一二三四五六七八九十百]{1,4})\s*(?:个?月|年|日|天)(?=[，,。；;！!.\s]|$)/gu;
const ordering = /^\s*(?:\d{1,2}[.、）)]|[-*] )\s*/u;
// Keep the recorded clause intact. Only the subject key can ignore a
// leading enumeration, an optional possessive and the parameter's value.
// Unsupported or compound values cannot bypass the add-only check.
export function retentionSubject(raw) {
  const value = core(raw).replace(ordering, "");
  const match = Array.from(value.matchAll(periodSetting));
  if (!match.length) return;
  if (
    match.length !== 1 ||
    match[0].index + match[0][0].length !== value.length
  )
    return null;
  const subject = value
    .slice(0, match[0].index)
    .trim()
    .replace(/的$/u, "")
    .trim();
  return /^[\p{L}\d_-]{2,32}$/u.test(subject) ? subject : null;
}
const provisional =
  /例子|比如|示例|没定|还没|另定|待讨论|示意|演示|设想|试验|打算|准备|先做|考虑|说过|听说|建议如下|按建议|以下均|以上均|限用|限在|用于测试|范围为|从未|原先|曾经|原来|旧版|已经|当前默认|例外|除外|撤回|不成立|不想|不学/u;
const detached =
  /^(?:只|限|也|还|或|再|和|跟|并|且|则|而|其次|接着|所以|另外|此外|因此|那么|此时|这时|以便|从而|以及|以下|下列|同样|同理|对此|这种|那种|这个|这类|其[他它]|该(?:组件|功能|模块|列表|页面|界面|服务|任务|操作)|如上|如前|[，,：:])/u;

// A neutral introduction may contain presentation words, never a free-form
// audience, speaker, date or condition. Inspect all text again in the review.
function listHeading(raw) {
  const line = raw.trim();
  if (line.length > 45 || !/[：:，,]$/u.test(line)) return false;
  const atoms = line
    .slice(0, -1)
    .replace(
      /补充|新增|增加|优化|改动|更新|修改|调整|改进|更改|变更|完善|实现|变动|具体|详细|主要|一下|内容|功能|业务|用户界面|项目|系统|产品|设计|文档|界面|页面|需要|如下|下列|以下|这些|下面|新的|相关|要求|需求|规则|约定|规范|说明|意见|方面|问题|细节|任务|事项|作出|做出|提出|[0-9一二三四五六七八九十几两]+[个项条点]|再|我|有|的|做|请|还有|还|另外|以及|点|些|个|\s/gu,
      "",
    );
  return (
    !atoms &&
    /调整|改动|修改|更改|变更|增加|新增|优化|要求|需求|规则|规范|约定|如下|补充|另外|还有/u.test(
      line,
    )
  );
}

// Independent enumerated siblings need not all use the same modality.
// Keep common headings and the complete current item under strict checks.
// A withdrawal, shared limit, or reference across items still wins.
function itemContext(text, at, end, fact = false) {
  const items = [];
  let previous = 0,
    offset = 0;
  for (const m of text.matchAll(/^[ \t]*(?:\d{1,2}[.、）)]|[-*] )[ \t]*/gmu)) {
    if (items.length >= 40) return null;
    offset += bytes(text.slice(previous, m.index));
    items.push(offset);
    previous = m.index;
  }
  if (items.length < 2) return;
  const i = items.findLastIndex((start) => start <= at);
  if (i < 0) return;
  const next = items[i + 1] ?? bytes(text);
  if (end > next) return null;
  const b = Buffer.from(text);
  const head = b.subarray(0, items[0]).toString();
  // Keep an independent, punctuated suggestion in the review context;
  // no other free-form line can be discarded as a list introduction.
  const prefix = head.trim().split(/\r?\n/u);
  if (
    listHeading(prefix.at(-1)) ||
    (fact && /^(?:当前|项目)?现状[：:]$/u.test(prefix.at(-1)))
  )
    prefix.pop();
  if (prefix.length > 1) return null;
  const lead = prefix[0]?.trim() ?? "";
  if (
    lead &&
    (!suggestion.test(lead) ||
      !/[。.!！]$/u.test(lead) ||
      /[，,：:；;]|客户|同事|甲方|仅|限于|如果|只有|暂|以下|以上|适用|本次|针对|[。.!！]./u.test(
        lead,
      ) ||
      dependency.test(lead) ||
      reference.test(lead))
  )
    return null;
  const others = [
    b.subarray(items[0], items[i]).toString(),
    b.subarray(next).toString(),
  ].join("\n");
  if (
    /(?:以上|以下|下列|前面|所有|上述|这[些几]|其[他它余]|前[一两]条|每条|均|整[组段]|一概|一律|各项|另外还|例外|除外|不适用|撤回|撤销|作废|取消|否决|不算|记住|学[习会]|忘记|试用期|试行期|整[体个]|全部|同样|同上|适用于|适用范围|仅限|只对|仅对|并非|全局|统一要求|第[一二三四五六七八九十0-9]+[条项点])/u.test(
      others,
    ) ||
    reported.test(others) ||
    sharedLimit.test(others) ||
    denial.test(others) ||
    reserved(others) ||
    /(?:试行|截止|有效期|为止|施行|设想|演示|以下仅|暂不|举例|暂时|不再|不确定|没定|不定|待定|另定|还没|不同意|不采纳|反悔|不接受|另议|建议如下|确认过)/u.test(
      others,
    ) ||
    /^(?:按|根据|采用|听)[^\n。]{0,12}(?:推荐|建议)[^\n。]*[：:]$/mu.test(
      others,
    )
  )
    return null;
  const focus = b.subarray(at, end).toString();
  for (const line of others.split("\n")) {
    if (suggestion.test(line) && sharesName(focus, line)) return null;
    if (
      /^(?:但|例外|暂|只有|仅|除|针对|并非|不同意|从现在|以上|这些|前述|本组|这个|这条|前者|后者|前面|此项|刚才|前一|按你|听你|你的建议)/u.test(
        line.trim().replace(ordering, ""),
      )
    )
      return null;
  }
  return {
    lead,
    before: b.subarray(items[i], at).toString(),
    after: b.subarray(end, next).toString(),
  };
}

// The extractor already classified a project behaviour. Here the host
// decides only whether it is safe to request a second, independent reading.
// This path never takes a vote, infers a default action or joins subspans.
export function projectReviewEligible(text, candidate, part, spec) {
  if (
    !part.complete ||
    part.private ||
    spec.suggested ||
    spec.validUntil != null
  )
    return false;
  const source = Buffer.from(text);
  const [lo, hi] = candidate.quote;
  const quote = source.subarray(lo, hi).toString();
  const left = source.subarray(0, lo).toString();
  const right = source.subarray(hi).toString();
  const s = core(quote.replace(ordering, ""));
  const sibling = itemContext(text, lo, hi);
  if (sibling === null) return false;
  const bad = (v) =>
    provisional.test(v) ||
    oneOff.test(v) ||
    reported.test(v) ||
    reserved(v) ||
    denial.test(v) ||
    sharedLimit.test(v) ||
    prerequisite.test(v) ||
    crossProject.test(v);
  if (
    quote !== part.text ||
    !publishable(quote) ||
    s.length < 5 ||
    s.length > 256 ||
    /[\r\n：“”:"「」]/u.test(quote) ||
    /[，,]$/u.test(s) ||
    /^\s*[？?，,]/u.test(right) ||
    (left.trim() &&
      !/[。；;.!！?？\n]\s*$/u.test(left) &&
      !listHeading(left) &&
      !/^\s*(?:\d{1,2}[.、）)]|[-*] )\s*$/u.test(sibling?.before ?? "X")) ||
    (right.trim() &&
      !/[。；;.!！]\s*$/u.test(quote) &&
      !/^\s*[。；;.!！]/u.test(right) &&
      !/^\s*\n/u.test(right)) ||
    bad(s) ||
    continuation.test(s) ||
    question.test(quote) ||
    suggestion.test(s) ||
    request.test(s) ||
    pureTask.test(s) ||
    detached.test(s) ||
    reference.test(s) ||
    preference.test(s) ||
    personalFact.test(s) ||
    /^(?:我|你|请|能否|想|建议|先|帮|把|将|修改|调整|改为|设置|更新|查看|增加|新增|创建|生成|设计|优化|重写|执行|打开|选择|点击|按照|现在|确认|同意|采用|用|给出)|(?:想要|计划|准备|希望|打算|原来|之前|已改|试试|讨论|改一下|一下吧)/u.test(
      s,
    )
  )
    return false;
  if (spec.once || retentionSubject(s) !== undefined) {
    const residual = s.replace(periodSetting, "");
    if (residual === s || expiry(residual) !== null) return false;
  }
  // No guessing missing subjects after an exception, command or trigger.
  if (
    /(?:除非|只有|除了|不适用|除.*外|以下简称|仅当|仅在|仅限|否则|例外)/u.test(
      s,
    )
  )
    return false;
  const triggered =
    /^(?:(?:如果|若|当)|[^，,]+(?:时|前|后|期间|状态下)[，,])/u.test(s);
  const outcome = triggered ? s.replace(/^[^，,]+?[，,]\s*则?\s*/u, "") : s;
  if (
    (triggered && outcome === s) ||
    detached.test(outcome) ||
    pureTask.test(outcome) ||
    request.test(outcome) ||
    /^(?:必须|不能|不可|不得|应当|要|请|不|需|显示|展示|默认|隐藏|支持|提供|返回|新增|打开|记录|保存|按|以|可|采用)/u.test(
      outcome,
    )
  )
    return false;
  // Test for a subject plus a predicate. Domain words stay in the source;
  // the reviewer, not a string substitution, must identify the obligation.
  const predicate =
    /显示|展示|隐藏|支持|返回|保留|记录|导出|导入|保存|允许|禁止|提供|生成|采用|包含|按|为|以|使用|不|是|由|用|可|会|有|将|需|应|要|分组|排序/u;
  if (
    !continuingBehavior.test(outcome) &&
    !predicate.test(core(outcome).slice(2, -1))
  )
    return false;
  const context = (row) => {
    const v = row.text.trim().replace(heading, "");
    if (!v || listHeading(v)) return true;
    // A complete postponement with its own named object is local to
    // that object. A bare time heading or a shared subject still blocks.
    const deferred =
      /^([\p{L}\d_-]{2,16})暂时不(?:做|改|处理|调整|上线)$/u.exec(core(v))?.[1];
    if (
      deferred &&
      !bad(deferred) &&
      !detached.test(deferred) &&
      !reference.test(deferred) &&
      !/^(?:本|这|该|其|所有|全部|以上|以下|相关)/u.test(deferred) &&
      !s.includes(deferred) &&
      !sharesName(s, deferred)
    )
      return true;
    if (
      bad(v) ||
      timeHeading(core(v)) ||
      continuation.test(v) ||
      detached.test(v) ||
      /(?:设想|示例|试用|期间|截至|截止|以后再说|以下|下列|以上|如上|说[：:]|[：:]$)/u.test(
        v,
      ) ||
      (row.ownLine && !/[，,]/u.test(v)) ||
      bareContext.test(core(v))
    )
      return false;
    if (question.test(v)) return independentQuestion(s, v);
    if (suggestion.test(v)) {
      // "按你推荐的方案" is never an independent object. Require a
      // specific separate subject or a numbered sibling, not an assent.
      if (
        /(?:如下|按此|上面|上述|下面|以下|全部|这些|方案|同样|都按|都用)/u.test(
          v,
        )
      )
        return false;
      const other = core(v)
        .replace(suggestion, "")
        .replace(
          /(?:你|的|采纳|同意|采用|听|按|照|说|就用|建议|推荐|方式|就行|好|是|了|这个)/gu,
          "",
        );
      if (other.length < 2 || !distinctTopic(s, other) || sharesName(s, other))
        return false;
    }
    return !/^[^，,]{1,32}(?:设置|场景|模式|条件|环境|阶段|地区|范围|要求|版本|适用|用户|人群|方案|说明|如下)[。；;]*$/u.test(
      v,
    );
  };
  return (
    (!sibling?.lead || context({ text: sibling.lead })) &&
    spans(sibling?.before ?? left, [], false).every(context) &&
    spans(sibling?.after ?? right, [], false, hi).every(context)
  );
}

// A heading alone does not assert an existing state or an ongoing policy.
// Exclude only short, standalone labels, never an answer or a prohibition.
function standaloneHeading(raw) {
  const s = core(raw).replace(/[：:]$/u, "");
  return (
    /^[\p{L}\d_-]{2,24}(?:方案|概述|简介|需求清单|展示页面|设计稿|效果图|说明文档|示意图|需求说明|功能介绍|实施计划|功能列表|使用手册)$/u.test(
      s,
    ) &&
    !/(?:采用|支持|使用|生成|[为是]|已经|已于|目前|不|没有|选择|决定|按|所有|统一|沿用|提供|分为|优先|默认|必须|一律|(?:方案|计划)[A-C])/u.test(
      s,
    )
  );
}

// A proposed design can describe the same thing as a present-tense fact.
// Do not let a short action phrase or the presence of a familiar verb
// override an explicit plan, common restriction or withdrawal.
const proposed =
  /(?:明年规划|未来规划|规划中|实施计划|建设目标|验收目标|设想|预期目标|愿景|规划如下|仅做演示|只是例子|尚未决定|还没定|稍后再定|先不决定|尚未确定|(?:稍后|以后|后续|回头|之后|日后)?再(?:决定|定夺|确定|确认|考虑|作决定|做决定|讨论|定)|待核实|试行期间|计划[：:]|规划[：:])/u;
const unresolvedNumber =
  /(?:第[一二三四五六七八九十0-9]+[条项点个]|前[两一三]条|[上下]一?[条项点]|后者|前者|如上|同上|这[一几两]条|整组|这几项).{0,16}(?:撤|改|待|暂|除外|没|未|再|不|仅|例外|限定|照|相同|作废|取消|试|限)/u;
// A reference to an unselected alternative cannot stand alone. These are
// explicit limits, not unresolved evidence that a second opinion can repair.
const deferredDecision =
  /(?:还没|没有|尚未|未曾)(?:正式)?(?:表态|选定|选好|选过|选[。！\s]|核过|核实|核对|定稿)|记不清.{0,12}(?:哪[种条个版项]|最终|最后)|(?:之后|再|才)(?:拍板|做决定|作决定)|(?:这几|这两|这三|以上|下列|以下).{0,6}(?:只管|只针对|仅针对|仅适用)/u;
const singleOrUnresolved =
  /破例|^(?:这|本)(?:趟|批|单|回|一次)(?!位|据)|(?:那|这|前|后)一(?:种|条|版|项)|(?:按|用|留|照|选|采用)(?:上|下)一(?:种|条|版|项)/u;
export function projectIntentHeld(text, c, part) {
  const claim = core(part.text ?? "").replace(ordering, "");
  if (
    standaloneHeading(claim) ||
    proposed.test(claim) ||
    /(?:结论|方案|此事|事项|决定|结果|选择)?未决|(?:禁止|不允许|不准|不要|不得|别)(?:自动)?学习|(?:不?允许|不?授权|不?同意)(?:你|助手|智能体|代理|Agent|PAtrick|Codex|Antigravity).{0,18}(?:访问|删除|读|写|改|看|保存|发|执行|运行|操作)/iu.test(
      text,
    ) ||
    unresolvedNumber.test(text.normalize("NFKC").replace(/[\t\p{Zs}]/gu, "")) ||
    deferredDecision.test(text) ||
    singleOrUnresolved.test(claim) ||
    /(?:^|[。\n；;])\s*(?:以上|这些|这条|本条|后续|之后|以后|之后再|稍后|回头|日后)?\s*(?:先不定|待讨论|待核实|再(?:作|做)?(?:决定|定夺|确认|考虑|讨论|定)|仅做演示|只是例子)\s*(?:[，,。！\n；;：:]|$)/u.test(
      text,
    )
  )
    return true;
  if (c.projectBasis === "projectFact" && intendedProjectFact(claim))
    return true;
  if (
    c.projectBasis === "projectFact" &&
    /希望|计划|拟定|预计|打算|将要|将会|未来|想要|准备|考虑|验收要求|规划|目标是/u.test(
      claim,
    )
  )
    return true;
  const prefix = Buffer.from(text).subarray(0, c.quote[0]).toString();
  return /(?:^|[。\n；])\s*(?:以下(?:为|是)?|仅|作为|用作)?(?:未来|明年|本期|产品|项目|下阶段|功能|验收|建设|年度)?(?:规划|计划|设想|目标|愿景|演示|草案|示例|待办)(?:如下)?\s*[：:，,。\n]/u.test(
    prefix,
  );
}

// A neighbour can have a trigger of its own. Require an entire, named
// main clause on that same row, not just a condition for what follows.
function independentTrigger(focus, item) {
  const [trigger, body, ...more] = core(item).split(/[，,]\s*/u);
  return (
    !more.length &&
    !!body &&
    body.length >= 5 &&
    /^(?:当|如果|若).{3,}|^.{4,}时$/u.test(trigger) &&
    !overlappingSubject(focus, item) &&
    !oneOff.test(item) &&
    !timeHeading(trigger) &&
    !continuation.test(body) &&
    !bareContext.test(body) &&
    !detached.test(body) &&
    !dependency.test(body) &&
    !prerequisite.test(body) &&
    !pureTask.test(body) &&
    !operationOnly(body) &&
    !request.test(body) &&
    !/^(?:则|会|由|按|要|需要|必须|可|不|请|对|在|将|把|应|才|这|该|其|优先)|(?:如下|前提|之前|期间|以后|后|时|才|则|再做|再定|有效|适用)$/u.test(
      body,
    )
  );
}

// A boundary inferred from the list needs an affirmative relationship
// within the line. Look for a topic followed by a relational marker
// (location, frequency, manner, capability, obligation or condition).
// Never infer intent just from an action verb, or reuse this as evidence
// for a previously unsupported fact. Independent review is still required.
function itemAssertion(s) {
  if (
    /^(?:在|给|帮|请|用|把|将|先|再|等到|依照|根据|帮忙)|[这那哪几]|一下|昨[晚天]|刚才|(?<!按|以|取)上个|还[要没得在]|暂|未定|待定|之[前后]再/u.test(
      s,
    )
  )
    return false;
  return (
    namedBehavior(s) ||
    featureState.test(s) ||
    completeConditional(s) ||
    /^[\p{L}\d_-]{2,18}(?:按|沿|随|在|向|把|以|由|给|从|对|为|配有|设有|置于|于|有|是|应|将|可|会|能|要|需|不得|禁止|每|只|均|都|时|必须|自动|允许|支持).{2,}$/u.test(
      s,
    )
  );
}

// Read a narrowly scoped additive construction before looking for "只是"
// or "还得". The return value binds the proof to the spoken subject and
// the full obligation. It cannot be used as a proposed action or a grant.
export function additiveObligation(raw) {
  if (typeof raw !== "string" || !raw.includes("不只是")) return;
  const s = core(raw);
  if (
    s.length > 256 ||
    !/^[\p{L}\d_，, -]+$/u.test(s) ||
    /[我你他她旧那试想拟暂]|这[批单轮份]|过去|以前|上个项目|上一个项目|别的项目|别处|据称|据说|传闻|据悉|转述|别家|竞品|友商|别人|其他|第三方|曾经|昨天|举例|比如|希望|计划|考虑|建议|决定|授权|讨论|审批|通过|等|反馈|批准|确认|拍板|未|没|前提|方案|请|麻烦|签[字批名]|才[能可]|[待再]定|同意|商量|评估|过会|弄清|核准|研究|保留意见|作罢|主管|老板|领导|客户|上级|负责人/u.test(
      s,
    )
  )
    return;
  const [prefix, tail, duplicate] = s.split("不只是");
  if (!tail || duplicate !== undefined || reserved(prefix + " " + tail)) return;
  const [first, second, remainder] = tail.split(/[，,]\s*/u);
  if (!second || remainder !== undefined || first.trim().length < 2) return;
  const obligation =
    /^([\p{L}\d_-]{0,16}?)(?:还必须|还得|还需(?:要)?|还要|也(?:需(?:要)?|要)|必须|需要|应当|应该|都要)(?!先|再|问|找|由|靠|听|看|去|待|让)([\p{L}\d_-]{3,64})$/u.exec(
      second,
    );
  if (!obligation) return;
  const [, later, action] = obligation;
  // One named subject. A hold word anywhere except the verb of the
  // second obligation is still a veto. Do not match across a sentence.
  if (onHold.test([prefix, first, later, action].join(" "))) return;
  if (prefix) {
    const name = prefix.replace(
      /^(?:以后|往后|今后|从现在起|每(?:次|当)[^，,]{2,22}[，,]\s*)/u,
      "",
    );
    if (
      later ||
      !/^[\p{L}\d_-]{1,14}(?:系统|平台|工具|日志|台账|页面|模块|记录表|编辑器|播放器|日历|界面|程序|看板|屏)上?$/u.test(
        name,
      ) ||
      /[的说据]|[引举]例|当时|去年|原有|原来|历史|上代|上一|另一|[某对]方|规定|提出/u.test(
        name,
      )
    )
      return;
    return {
      subject: name.replace(/上$/u, ""),
      predicate: s.slice(prefix.length),
    };
  }
  if (
    later.length >= 2 &&
    !/个别|别的|另一|曾经|之前|上家|别处|原先|原来|某家/u.test(later)
  )
    return { subject: later, predicate: second.slice(later.length) };
}

// Fail closed on free-standing qualifications and unsupported amendments
// even when a verifier is overly confident about the selected sentence.
function independentBeside(raw) {
  const body = core(raw);
  return (
    !body ||
    (/^[\p{L}\d_，, -]{6,96}$/u.test(body) &&
      !/[我你那这仅只曾待没未]|本人|保留|作罢|叫停|主管|例子|另定|条件|试行|撤|取消|作废|再说|[限做用]一次|拒绝|例外|有限|上[述文]|不|补充|限制|前提/u.test(
        body,
      ) &&
      /^[\p{L}\d_-]{3,24}[，,]\s*(?:也|还)(?:必须|需要|要|得|应当|都要).{3,}/u.test(
        body,
      ))
  );
}

// Used only for a new, project-local entry. A positive answer permits
// one ordinary verification, never a write or an inferred restriction.
export function witnessEligible(
  text,
  c,
  part,
  spec,
  listRule = false,
  additive = false,
) {
  if (
    !part.complete ||
    part.private ||
    spec.once ||
    spec.validUntil != null ||
    spec.suggested ||
    spec.global ||
    spec.correction
  )
    return false;
  const b = Buffer.from(text),
    [lo, hi] = c.quote;
  const s = part.text,
    claim = core(s).replace(ordering, "");
  if (
    s !== b.subarray(lo, hi).toString() ||
    !publishable(s) ||
    claim.length < 5 ||
    claim.length > 256 ||
    /[。！？!?；;\n\r“”「」：:]/u.test(claim) ||
    /^(?:我[打想要先]|请|帮|给我|你|先|打开|点击|新增|创建|执行|试|考虑|采用|同意|建议|撤回|从未|检查|确认|批[准复]|授权|设想|举例|好像|据说|如果说)/u.test(
      claim,
    ) ||
    /(?:授权|凭据|批准|审批|未决|取决于|允许我|打算|计划|希望|示例|尚未|同意|采纳|听说|曾经|暂用|批准后|之前的|上次|这一次)/u.test(
      claim,
    ) ||
    bareContext.test(claim) ||
    reference.test(claim) ||
    continuation.test(claim) ||
    detached.test(claim) ||
    personalFact.test(claim) ||
    preference.test(claim) ||
    question.test(claim) ||
    pureTask.test(claim) ||
    request.test(claim) ||
    prerequisite.test(claim) ||
    (reserved(claim) && !additive) ||
    sharedLimit.test(claim) ||
    denial.test(claim) ||
    reported.test(claim) ||
    suggestion.test(claim) ||
    crossProject.test(claim) ||
    projectIntentHeld(text, c, part)
  )
    return false;
  const fact = c.projectBasis === "projectFact";
  if (
    fact &&
    (!spec.explicit ||
      /^(?:必须|需要|要求|想|要|将|应|可否|拟)|以后|必须|一律|每次|应该|需[要在]|不得|应当/u.test(
        claim,
      ))
  )
    return false;
  const before = b.subarray(0, lo).toString(),
    after = b.subarray(hi).toString();
  if (additive && (!independentBeside(before) || !independentBeside(after)))
    return false;
  const openingFact = fact && !part.qualified && !before.trim();
  const commaBoundary = openingFact && /^\s*[,，]/u.test(after);
  if (
    after.trim() &&
    !commaBoundary &&
    !/[。.!！；;]\s*$/u.test(s) &&
    !/^\s*[。.!！；;]/u.test(after) &&
    !/^[ \t]*[\r\n]/u.test(after)
  )
    return false;
  if (itemContext(text, lo, hi, fact) === null) return false;
  // Reuse the exact reverse mapping. A number near a partial clause,
  // a second heading, an ambiguous cross-reference or a repeated row
  // never proves a missing period. This does not apply to facts.
  const confirmedRow = listRule && !fact && !!originalNumber(text, c.quote);
  const wholeRow = confirmedRow && itemAssertion(claim);
  if (
    confirmedRow &&
    /(?:^|\n)[ \t]*\d{1,2}[、.）)]\s*(?:等(?:到|待|.{0,32}(?:通过|确认|审批|同意|明确|后再|再做|结束))|待(?:到|定|.{0,32}(?:通过|确认|同意|明确|再做|后再))|未经|经过|只有|必须先|在此之前|前[一二三四五六七八九十\d]+天|依照|根据|若非|除非)/u.test(
      text,
    )
  )
    return false;
  const left = before
    .trimEnd()
    .replace(/(?:^|\s)(?:\d{1,2}[.、）)]|[-*])$/u, "")
    .trimEnd();
  if (
    left &&
    !/[。.!！?？；;]$/u.test(left) &&
    !wholeRow &&
    !listHeading(left.split(/\r?\n/u).at(-1)) &&
    !(fact && /(?:^|[。\r\n])(?:当前|项目)?现状[：:]$/u.test(left))
  )
    return false;

  // A deadline in another complete, named instruction is evidence about
  // that instruction. A header, shared limit or unresolved reference stays
  // a veto. All neighbours, even separate ones, reach the same verifier.
  const eligibleNeighbor = ({ text: line }) => {
    const item = line.trim().replace(ordering, "");
    if (!item || listHeading(item) || /^(?:当前|项目)?现状[：:]$/u.test(item))
      return true;
    if (
      continuation.test(item) ||
      bareContext.test(core(item)) ||
      reported.test(item) ||
      sharedLimit.test(item) ||
      reserved(item) ||
      prerequisite.test(item) ||
      proposed.test(item) ||
      crossProject.test(item) ||
      /(?:撤回|待定|前提|例外|除外|仅在|仅限|试行|试用|暂不|演示|尚未|未定|不适用|只限|只在|不同意|截止|过期|条件是|为止|全部|以上|前述|同上|未经|不再|另议|第[一二三四五六七八九十0-9]+[条项点]|[：:]$)/u.test(
        item,
      )
    )
      return false;
    if (openingFact && question.test(item)) return true;
    if (
      !denial.test(item) &&
      !oneOff.test(item) &&
      !suggestion.test(item) &&
      !timeHeading(core(item)) &&
      !dependency.test(item) &&
      !circumstance.test(item) &&
      !question.test(item) &&
      !reference.test(item) &&
      !provisional.test(item)
    )
      return true;
    // Require a complete independent sentence with a different concrete
    // subject. A dangling "this week" or a bare recommendation never fits.
    if (
      denial.test(item) ||
      suggestion.test(item) ||
      reference.test(item) ||
      provisional.test(item)
    )
      return false;
    if (question.test(item)) return independentQuestion(s, item);
    if (wholeRow && independentTrigger(s, item)) return true;
    return (
      !sharesName(s, item) &&
      /[。！!;；.]$/u.test(item) &&
      /[\p{L}\d]{2,18}(?:显示|提醒|要求|保存|排序|隐藏|列出|提交|导出|处理|检查|核对|只讲|同步|放在|放到|放中间|改用|写成|亮起|展示|使用|生成|提供|采用|需要|发布|发送|计算)/u.test(
        item,
      ) &&
      !/以下|上述|本组|本项目|本次|这几|这些|下面|只用|只限|仅|都|全部|适用/u.test(
        item,
      )
    );
  };
  return (
    spans(before, [], false).every(eligibleNeighbor) &&
    spans(commaBoundary ? after.trimStart().slice(1) : after, [], false).every(
      eligibleNeighbor,
    )
  );
}

// Position proves what was said, not whether the statement stands alone.
// Inspect both sides. A title or a clarification can outlive a line break.
const sharedScope =
  /(?:适用|专[供用为指]|独有|(?<![一二两几多每])只|仅|才(?:照|用|按|换|需|对|能)|前提|限[定于]|特[指例]|照旧|还是按|(?:忘|漏)了|这[样么条话句套]|那一?[份张版]|看这里|\b(?:only|restricted to)\b)/iu;
const opensScope =
  /(?:以下|下列|如下|下[面边]|先说|说[定好]?的?是|\b(?:below|following)\b)/iu;
const narrowsScope =
  /(?:以上|上述|上[句文面]|前[句文]|(?:^|[\s。；：，:、;！【〔])本[条段页]|这[一几两]?[条项句]|这[个种份]|(?:我|特|只|专)指|[说讲指管]的是|有.{0,3}条件|碰上|遇到|范围|另[按有作行排列算]|不一样|仍按|改按|保留原|沿用原|不在此列|例外|除外|破.{0,2}例|\b(?:above|except|i mean)\b)/iu;
const terminal = /[。！？!?；;.]$/u;

// Compare the entity being sorted, not a shared UI suffix ("列表").
function competingOrder(quote, other) {
  if (
    !/(?:排序|[升降倒正逆]序)/u.test(quote) ||
    !/(?:[升降倒正逆顺]序|排[序法列]|重排|怎么排|(?:放|排|提|挪)(?:在|到)?最?[前后]|(?:[按依以]|照(?!片|相))[^。！？\n]{1,32}(?:排|为序)|(?:仍|还|就|才|要)(?:照|按|看|跟|改))/u.test(
      other,
    )
  )
    return false;
  const entity = (s) =>
    productDefault(s)?.object.replace(/(?:清单|列表|明细表|记录表|表格)$/u, "");
  const a = entity(quote),
    b = entity(other);
  return !a || !b || a.includes(b) || b.includes(a) || sharesName(a, b);
}

function separateClause(quote, lead) {
  // An event that already happened may end in a comma. A bare shift,
  // audience or heading cannot be separated this way.
  return (
    lead.length >= 6 &&
    !/^(?:等|待|要是|当|到|假定|在|一旦|若|如果)|(?:以后|之后|之前|为止|再说|再定)/u.test(
      lead,
    ) &&
    (/(?:了[\p{L}\d]{0,4}|过一遍|就好)$/u.test(lead) ||
      /^(?:[\p{L}\d]{2,16})(?:用|加|补|已经|设置|设为|提供|保留|放在|改成).{2,}$/u.test(
        lead,
      )) &&
    !/(?:中|时|期间|之前|之后|以后|的|则|才|场景|情况|版本)$/u.test(lead) &&
    !/[这那](?:个|些|部分|边|块|条|种|类|一组)/u.test(lead) &&
    !constrained(lead) &&
    !reference.test(lead) &&
    distinctTopic(quote, lead) &&
    !lead.includes(core(quote).split("默认")[0])
  );
}

export function missingRuleContext(text, [lo, hi], numbered = false) {
  const b = Buffer.from(text);
  const marker = numbered ? originalNumber(text, [lo, hi]) : "";
  const left = b
    .subarray(0, lo - bytes(marker))
    .toString()
    .trimEnd();
  const right = b.subarray(hi).toString().trimStart();
  const quote = b.subarray(lo, hi).toString().trimEnd();
  if (
    sharedScope.test(left) ||
    opensScope.test(left) ||
    sharedScope.test(right) ||
    narrowsScope.test(right)
  )
    return true;
  // An alternative ordering can be an exception for a subset.
  if (
    [left, right].some((s) =>
      s.split(/[。！？!?；;\r\n]+/u).some((row) => competingOrder(quote, row)),
    )
  )
    return true;
  for (const line of left.split(/[\r\n]+/u)) {
    const prefix = line.trim().replace(heading, "").replace(neutral, "");
    if (!prefix || terminal.test(prefix)) continue;
    if (!/[，,]$/u.test(prefix)) return true;
    const lead = prefix
      .slice(0, -1)
      .split(/[。！？!?；;]/u)
      .at(-1)
      .trim();
    if (!separateClause(quote, lead)) return true;
  }
  if (right && !terminal.test(quote) && !/^[。！？!?；;.]/u.test(right)) {
    const next = right.replace(/^[，,]\s*/u, "");
    if (!/^[，,]/u.test(right)) return true;
    if (question.test(next) && independentQuestion(quote, next)) return false;
    const additionalRequest =
      /^(?:另外|还有|顺便)/u.test(next) && distinctTopic(quote, next);
    return (
      (!additionalRequest && !separateClause(quote, core(next))) ||
      constrained(next) ||
      negative.test(next)
    );
  }
  return false;
}
