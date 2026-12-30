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
// Use the original event even if the next sentence is on another model
// page. An exception, withdrawal or expiry belongs to the preceding claim.
// A new independent request can follow a fact in the same message.
function limitsPrevious(after) {
  if (!after) return false;
  return (
    denial.test(after) ||
    dependency.test(after) ||
    negative.test(after) ||
    (oneOff.test(after) &&
      !/^(?:这次|本次|这份)(?:请|先|帮我|给我|要你)/u.test(after)) ||
    /(?:有效期|试行|有效至|截止|截至|仅供|时限|有效到|限本|过期|止于|为止|失效|仅.{0,12}有效)/u.test(
      after,
    )
  );
}
const correction =
  /(?:更正|纠正|改为|改成|改用|改回|不再|修正|取代|instead of|correction)/iu;

function spans(text, ranges) {
  const parts = [];
  let from = 0,
    offset = 0,
    last = 0,
    boundary = 0;
  function push(end) {
    const raw = text.slice(from, end);
    const part = raw.trim().replace(/^(?:\d{1,2}[.、）)]|[-*] )\s*(?=\S)/u, "");
    if (part) {
      const prefix = raw.slice(0, raw.indexOf(part));
      const start = boundary + bytes(prefix);
      parts.push({ text: part, start, end: start + bytes(part) });
    }
    boundary += bytes(raw);
    from = end;
  }
  for (const m of text.matchAll(/[。！？!?；;，,\n]+|\.(?=\s|$)/gu)) {
    const end = m.index + m[0].length;
    offset += bytes(text.slice(last, end));
    last = end;
    if (cutsRange(ranges, offset)) continue;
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

// Inspect both sides even for a quote on the very first/last page. A later
// veto or an introductory condition still belongs to the preceding decision.
export function locateStatement(text, range, ranges, basis) {
  if (basis) return projectPart(text, range, ranges);
  const parts = spans(text, ranges);
  const i = parts.findIndex((p) => range[0] >= p.start && range[0] < p.end);
  const part = parts[i];
  if (!part) return { complete: false, private: overlaps(ranges, range) };
  const before = parts[i - 1]?.text ?? "";
  const after = parts[i + 1]?.text ?? "";
  const s = part.text;
  const quote = Buffer.from(text)
    .subarray(...range)
    .toString("utf8");
  const complete =
    range[0] === part.start && range[1] <= part.end && core(s) === core(quote);
  const head =
    /[：:]$/u.test(before) ||
    bareContext.test(core(before)) ||
    /^(?:如果|假如|若|只有|除非|只在|仅当|当.+时|以下|本次仅|仅限|前提|条件|针对)/u.test(
      before,
    );
  const tail =
    limitsPrevious(after) ||
    continuation.test(after) ||
    /除非|除外|例外|不适用|不代表|别记|不要记|不同意|作废|仅限|仅此一次|这不是|这并非|不要当|不是真的/u.test(
      after,
    );
  return {
    complete,
    text: s,
    private:
      overlaps(ranges, [part.start, part.end]) ||
      (head && overlaps(ranges, [parts[i - 1].start, part.start])) ||
      (tail && overlaps(ranges, [part.end, parts[i + 1].end])),
    qualified:
      head ||
      tail ||
      dependency.test(s) ||
      /[：:]$/u.test(s) ||
      parts
        .slice(0, i)
        .some(
          (p) =>
            /以下|下列|这些/u.test(p.text) &&
            (oneOff.test(p.text) ||
              dependency.test(p.text) ||
              denial.test(p.text)),
        ),
  };
}

function expiry(s, at) {
  const date =
    /(?:截至|截止到?|到|有效期至|至)?\s*(\d{4})[-年](\d{1,2})[-月](\d{1,2})日?(?:之前|前|为止|止|期间)?/u.exec(
      s,
    );
  if (
    date &&
    /截止|截至|有效期至|到[ ]*\d{4}|之前|前|为止|止|期间/u.test(date[0])
  ) {
    const iso = [
      date[1],
      date[2].padStart(2, "0"),
      date[3].padStart(2, "0"),
    ].join("-");
    const end = Date.parse(iso);
    return Number.isFinite(end) && new Date(end).toISOString().startsWith(iso)
      ? end
      : NaN;
  }
  // Relative intervals are measured from the utterance, never from replay.
  if (
    /(?:本周|这周|本月|这个月|今天|今日)/u.test(s) &&
    !/从(?:今天|今日)起/u.test(s)
  ) {
    const d = new Date(at);
    d.setHours(0, 0, 0, 0);
    if (/本周|这周/u.test(s))
      d.setDate(d.getDate() + 7 - ((d.getDay() + 6) % 7));
    else if (/本月|这个月/u.test(s)) d.setMonth(d.getMonth() + 1, 1);
    else d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  if (
    date ||
    /期间|截止|截至|到期|试点|试行|[0-9一二三四五六七八九十]+月|下周|下月|这段时间|最近|暂用|近期|目前|短期|这几天|本季度|今年|明年|明天|今晚|上周|昨天|到.+为止|未来.{0,8}[天周月年]|(?:until|today|tomorrow|this week|next week)/iu.test(
      s,
    )
  )
    return NaN;
  return null;
}

export function qualified(text) {
  return dependency.test(text) || denial.test(text) || oneOff.test(text);
}

export function interpret(part, candidate, at) {
  const s = part.text ?? "";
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
    question.test(s) ||
    denial.test(s) ||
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

// A document sentence and a product clause have different boundaries. A
// project clause may start after a heading or a list of unrelated objects.
// Its original author and scope still have to be verified independently.
function projectPart(text, range, ranges) {
  const buffer = Buffer.from(text);
  const left = buffer.subarray(0, range[0]).toString().trimEnd();
  const s = buffer.subarray(...range).toString();
  const right = buffer.subarray(range[1]).toString().trimStart();
  const before = left
    .split(/[。！？!?；;\n]/u)
    .at(-1)
    .trim();
  const after = right
    .replace(/^[。！？!；;,，.\s]+/u, "")
    .split(/[。！？!?；;\n]/u)[0]
    .trim();
  const leftBoundary =
    !left ||
    /(?:[。.!！?？；;，,：:\n]|(?:^|\s)(?:\d{1,2}[、）)]|[-*]))$/u.test(left) ||
    /\n\s*$/u.test(buffer.subarray(0, range[0]).toString());
  const rightBoundary =
    !right ||
    /[。！!；;.]$/u.test(s) ||
    /^[。！!；;,.，]/u.test(right) ||
    /^\s*\n/u.test(buffer.subarray(range[1]).toString());
  const adjacent =
    /(?:除外|否决|仅此|别记|撤销|未定|并非|没同意|不代表|不同意|不要记|不适用|只是|例外|仅供|为例|当然要|暂定|限于|除非)/u;
  const preceding = left.split(/\n/u).at(-1).trim();
  const lead = before || (/[：:]$/u.test(preceding) ? preceding : "");
  const conditional =
    dependency.test(lead) ||
    denial.test(lead) ||
    oneOff.test(lead) ||
    negative.test(lead) ||
    /(?:除了|只有|仅|不|假设|建议|推荐|比如|[的对向为时在][，,：:]|试用|截止|到期|(?:之前|之后)[，,：:])\s*$/u.test(
      lead,
    ) ||
    /(?:推荐|建议|改为|不要|只要|请先|这份|当作|暂时|仅限|草案|可选|可能|还没有|先不|你说|他[的说]|目前|本[年月周]|今天|明[年天]|试行|草稿)/u.test(
      lead,
    ) ||
    adjacent.test(lead);
  const continuationRisk =
    limitsPrevious(after) ||
    continuation.test(after) ||
    adjacent.test(after) ||
    /^(?:若|否则|反之|外部|内部|对外|客户|其他|如果|或者|而|需经|才|不过|其实|请勿|禁止|除|至于|假如|有效期|项目外|要看|后才|限于|除去|时|之前|之后)/u.test(
      after,
    );
  // A header can scope multiple bullet points on subsequent lines.
  const limitedList = left
    .split(/\n/gu)
    .some(
      (line) =>
        /以下|下列|这些|[：:]\s*$/u.test(line) &&
        (oneOff.test(line) ||
          denial.test(line) ||
          dependency.test(line) ||
          adjacent.test(line)),
    );
  // A complete if/then may be stored verbatim. It must never be treated
  // as an unrestricted product default, even if the main clause says so.
  const completeIf =
    /(?:^|[，,])如果[^，,。]{2,}(?:[，,]|则)[^，,。]{2,}/u.test(s) &&
    !dependency.test(s.replace("如果", "")) &&
    (!right || /[。！!；;]$/u.test(s) || /^[。！!；;]/u.test(right));
  return {
    text: s,
    complete:
      leftBoundary && rightBoundary && !/[。！？!?；;\r\n]/u.test(core(s)),
    private: overlaps(ranges, range),
    qualified:
      conditional ||
      continuationRisk ||
      limitedList ||
      (dependency.test(s) && !completeIf) ||
      /[，,：:]$/u.test(s) ||
      /^[?？]/u.test(right) ||
      /[“”"'「」]/u.test(s) ||
      /^(?:并|且|而|也|所以|就|因此|故|再|然后|否则|此外|上述|这个(?:也|就)|它|其余|该项|其中|那么|此时)/u.test(
        s,
      ),
  };
}

const pureTask =
  /^(?:(?:先|再|然后|接着|请|请你|麻烦|现在|帮我|给我|你先|顺便|继续|只需|只要|本次|这次|一下|把|将|对此|完成|做一下|做一次|[，,\s])*)(?:测一下|验证|检查|查一下|分析|调研|搜索|对照|查阅|查看|打开|看一下|审阅|对比|总结|帮忙|解释|启动|运行|跑|测试|打包|合并|定位|排查|执行|提交|编译|构建|部署|重试|更新版本|review\b|run\b|test\b|check\b|please\b)/iu;
const deliberate =
  /(?:选择|采用|采纳|同意|接受|倾向|反对|换成|改用|改[成为]|不(?:再|要|用|同意)|例外|决定|拒绝|而非|优先|[AaBb][、，.]|(?:这次|本次|这份|临时).*(?:用|保持|按|保留|改为|换成|先给))/u;
export function noDecision(text, c) {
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
    .trim();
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
const continuingBehavior =
  /(?:自动|统一|必须|不得|始终|永远|一律|都(?:要|需|用|得|应)|每(?:当|次|个|一)|默认|固定|不应|只能|只允许|始终|应当|长期|持续|每逢|\b(?:must|automatically|always|default)\b)/iu;
function projectIntent(s, basis) {
  if (
    core(s).length < 5 ||
    core(s).length > 256 ||
    pureTask.test(s) ||
    denial.test(s) ||
    /(?:^(?:先|把|将|请|帮|给我|你|新增|增加|改为|调整|优化|支持一下|更新|修复|设置一下|当前这|本次|现在请)|也许|可能|建议|推荐|应该试|准备|讨论|提议|尝试|暂用|看起来|设想|考虑|好像|我(?:感觉|认为|喜欢|偏好|习惯)|他说|客户说|对方说)/u.test(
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
