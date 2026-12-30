// Offsets are UTF-16 indices so slices can be joined without re-encoding.
export function appendFlow(current, packet, rev) {
  if (!packet || packet.rev !== rev) return current;
  const same = current?.stream === packet.stream;
  if (current && !same && packet.stream < current.stream) return current;
  const text = same ? current.text : "";
  if (packet.offset > text.length) return null; // resynchronise a missing prefix
  const overlap = text.length - packet.offset;
  if (overlap >= packet.delta.length) return current;
  return {
    rev,
    stream: packet.stream,
    agent: packet.agent,
    text: text + packet.delta.slice(overlap),
  };
}

export function windowUsage(value) {
  const used = value?.last?.totalTokens,
    limit = value?.modelContextWindow;
  if (
    !Number.isSafeInteger(used) ||
    used < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1
  )
    return;
  return { used, limit };
}

const optionLine = /^(?:[-*+]\s+|[A-F0-9][.、)]\s*)/u;
const skipped =
  /^\s*(?:>|[“「‘"『]|(?:tool|log|stderr|stdout|进度|日志|引用|工具输出)\s*[:：])/iu;

const directive =
  /^(?:请(?:确认|选择|提供|指定|告诉|回复|输入)|please (?:choose|confirm|provide|select))/iu;
const label =
  /(?:^(?:如|例|问|Q|debug|tool|log|stderr|stdout)|示例|例如|比如|举例|例子|样例|范例|反例|用例|例句|样本|问法|示意|示范|引用|引文|引述|原话|原文|原句|问句|测试问题|用户问题|日志|进度|工具输出|example|quote)(?:问题|问句|问法|文本|内容|输出)?(?:如下|是)?[\s\d*】。.:：]*$/iu;
const reported =
  /转述|原样(?:输出|重复|打印)|反问|(?:无需|不用|不必|不需要|别)(?:回?答|回复)|(?:(?<!其)他|她|用户|对方)(?:曾|在)?(?:说(?!明)|问(?!题)|提问|提到|询问)|有提到|被问到|写着|(?:he|she|they) (?:asked|said)\b/iu;
const rhetorical =
  /难道|难不成|岂|何尝|何必|何须|何苦|谁不|哪(?:里)?(?:还|用)|还用(?:得着)?问|不就|不是.{0,80}吗[？?]|怎么(?:可能|会需要)|这还(?:需)?要我?(?:说|问)|rhetorical/iu;

function nonQuestion(ask, before = "") {
  if (rhetorical.test(ask) || reported.test(ask) || ask.startsWith("'"))
    return true;
  // An example can also be the object of a genuine confirmation.
  if (
    !directive.test(ask) &&
    !ask.startsWith("请问") &&
    /例如|比如|比方说|举例|举个例子|复述|\bfor example\b/iu.test(ask)
  )
    return true;
  const prefix = /^([^：:，,】\s]+)[：:，,】\s]./u.exec(ask)?.[1];
  if (prefix && label.test(prefix)) return true;

  // Inspect the adjacent source line, not the previous visible line. A quote,
  // fence or paragraph break ends the scope of a preceding example.
  const lead = before.trim();
  if (skipped.test(lead)) return !lead.replace(skipped, "");
  if (reported.test(lead) || lead.includes("复述")) return true;
  return (
    label.test(lead) &&
    (!lead.endsWith("。") || /^(?:以下|下面|这是)/u.test(lead))
  );
}

// Keep the original line positions even when removing fenced or quoted text.
// The automatic path accepts trailing options, the manual path never does.
function questionBody(text) {
  const lines = text.trimEnd().split(/\r?\n/u);
  const visible = [];
  let fence,
    start,
    index = -1;
  for (const [i, line] of lines.entries()) {
    const marker = /^\s*(```+|~~~+)/u.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = undefined;
      continue;
    }
    if (fence || skipped.test(line)) continue;
    if (line.trim() && !optionLine.test(line.trim())) {
      index = i;
      start = visible.length;
    }
    visible.push(line);
  }
  if (index < 0 || visible.slice(start).join("\n").trim().length > 16384)
    return;
  const line = lines[index];
  if (
    /^(?: {4}| *\t)/u.test(line) ||
    nonQuestion(line.trim(), lines[index - 1])
  )
    return;
  return {
    line,
    last: index === lines.length - 1,
    tail: visible.join("\n").trim().slice(-16384),
  };
}

export function terminalQuestion(text) {
  if (typeof text !== "string") return;
  const body = questionBody(text);
  if (!body) return;
  const ask = body.line.trim();
  if (/正在|进度汇报/u.test(ask)) return;
  if (
    !/(?:请(?:问|确认|选择|提供|指定|告诉|回复|输入)|能否|可否|是否|需不需要|可以.{0,20}吗|要不要|你.{0,24}(?:想|希望|选|确认|吗|呢)|哪个|哪[一种天项位里个些]|什么|多少|几[个行条天]|怎么|如何|怎样|还是|选[谁哪]|何时|\b(?:which|would you|do you|can you|could you|should I|what|how many|please (?:choose|confirm|provide|select))\b)/iu.test(
      ask,
    )
  )
    return;
  if (!/[?？]\**$/u.test(ask) && !directive.test(ask)) return;
  return body.tail;
}

// Called only after terminalQuestion misses. Never feed this result back into
// automatic routing. String lengths here and in the stream are UTF-16 units.
export function manualFollowup(text) {
  if (typeof text !== "string" || text.length > 512) return;
  const body = questionBody(text);
  if (!body?.last) return;
  const last = body.line;
  // Retention is a duration, not the lifetime of a standing instruction.
  // Keep this short literal question on the optional desktop-only route.
  const duration =
    /^(?!.*(?:据说|传闻|已经|了多久|提到|复述|说过|问过|谁|曾经|有人|原来|过去|例子|示例|反例|刚才))[\p{Script=Han}A-Za-z0-9][\p{Script=Han}A-Za-z0-9 ]{1,48}(?:保留|保存|留存|归档)(?:多久|多长时间|几年|几周)[?？]$/u.test(
      last,
    );
  if (
    last.length > 86 ||
    (!duration &&
      !/^[\p{Script=Han}A-Za-z0-9][\p{Script=Han}A-Za-z0-9 ]*吗[？?]$/u.test(
        last,
      )) ||
    /工具输出|日志|进度|正在|(?<!其)[他她]还?(?:需|要|应该)|无需|不用|不需|不应该/u.test(
      last,
    ) ||
    /权限|审批|批准|授权|许可|密码|口令|凭据|凭证|[密秘私]钥|验证码|令牌|token|password|api ?key|登录/iu.test(
      text,
    ) ||
    /支付|付款|转账|汇款|删除|清空|清除|销毁|覆盖|注销|恢复出厂|格式化|重置|卸载|执行.*命令/u.test(
      text,
    )
  )
    return;

  if (duration) return last;
  // Distinguish modal verbs from compounds such as 纪要, 要素 and 需求.
  if (
    /(?:需要|应该|(?<![重主摘必概纲纪提简次首只不需])要(?![求点素旨紧领件])|(?<![刚供])需(?![要求]))\p{Script=Han}.*吗[？?]$/u.test(
      last,
    )
  )
    return last;
}

export function repeatsQuestion(text, previous) {
  if (typeof text !== "string" || typeof previous !== "string") return false;
  const normalize = (s) =>
    s
      .trim()
      .replace(/\r\n?/gu, "\n")
      .replace(/[?？。.!！:：,，;；…]+$/u, "")
      .trimEnd();
  const reply = normalize(text);
  const question = normalize(previous);
  if (!question || !reply) return false;
  if (reply === question || reply.endsWith("\n" + question)) return true;

  // A shared option or sign-off is not evidence of a shared question.
  const last = previous.trim().split(/\r?\n/u).at(-1).trim();
  return (
    /[？?]$/u.test(last) &&
    !optionLine.test(last) &&
    normalize(last) === reply.split("\n").at(-1).trim()
  );
}

// Shared by the desktop and mobile projections. A real approval never falls
// back to an older business card on the same work.
export function activeQuestion(work) {
  if (
    !work ||
    work.uncertain ||
    work.stopping ||
    work.revoked ||
    !["waiting", "active"].includes(work.status)
  )
    return;
  const q = work.request ?? work.question;
  if (q && !q.closed && !q.answer && !q.dispatch) return q;
}
