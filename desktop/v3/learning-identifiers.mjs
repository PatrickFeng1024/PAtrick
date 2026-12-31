import { consentCopy, restrictsProcessing } from "./learning-consent.mjs";

// Search a normalized copy for refusals. Never compute a source range on it.
// A request not to remember applies even without a first-person pronoun.
// Keep the negative cue local to its clause. Do not generalize "save a file"
// into a preference to retain that conversation.
const refused =
  /(?:禁止|拒绝|不准|不许|不需要?|不用|不要|不想|不愿|不希望|不得|不可以?|不能|不必|不允许|别|勿|无需|避免|不用于|不供|不再|不予|不同意|不接受|不授权|没[有给]许可)[^。!?,;]{0,36}?(?:学(?:习|到|进|走|会|我|东西|我的|什么|了)|记(?:忆|住|录|下|在|到|入|为|进|着|成)|存(?:入|下|到|档|为|进|成)|(?:保存|保留|存储|收集|使用|提取|留存|当作|作为|视为|写入|列入|录入)[^。!?;,]{0,18}(?:这|对话|聊天|内容|会话|信息|消息|历史|资料|记录|明细|数据|隐私|正文|原话|原文|细节|文字|音频|转录|发言|长期|个人|标准|$)|训练|收录|留档|留痕|建档|留底|入库|用户画像|知识库|个人资料|档案|偏好|习惯|长期存储|改进|优化|微调|模型|留着|往里添)/u;
const briefRefusal =
  /(?:禁止|不准|不许|不需要?|不用|不要|不想|不愿|不希望|不得|不可以?|不能|不必|不允许|别|勿|无需|避免|不再|不同意)(?:给我|把它|拿[去来]|再|去|一直|偷偷|自动|继续|长期|永久|用来|用于|将其|主动|帮我|进行|自己|给它|让你|让它){0,4}(?:学|记|存|留|保存|保留|存储|收集|归档|留存|录入|写入|留作|留底|添加|记下|记忆|记录)(?:啊|呀|哦|哈|呢|嘛|啦|吧|喔|咯|了|下|这|它|我|本|起来|下来|[。!?,;]|$)/u;
// Contrast "exclude my data from training" with an affirmative
// reference to training material. Exclusion covers all fragments.
const exclude =
  /(?:排除|剔除|移除|删除|摘除|去掉|排在|隔离|屏蔽|跳过|略过).{0,24}(?:训练|记忆|学习|存储|使用记录|收集|用户档案|个人画像|知识库|留存)|(?:训练|记忆|学习|用户档案|知识库|留存).{0,22}(?:排除|剔除|移除|删除|去掉|之外|屏蔽|略过)/u;
const localOnly =
  /(?:不|无需)(?:做|作|去|放进|放入|被|计入|进入|用于|当作|当成|保存为|作为|供|留作|加入|添加到|需要|写入|写到|记录为|再)?(?:我的?|你的?|后续|日后|自动|长期|永久|个人|用户|本地){0,3}(?:记录|训练|记忆|偏好|档案|习惯|学习|入库|保存|收录|留痕|留档|留底|记住|归档|收集|留存)|(?:仅限|只限|只供|仅供|仅用于|只用于|只用来|仅用来|只用)(?:回答|处理|参考|解决)?(?:这次|本次|本轮|当次|当前|这回|眼前|眼下|现在|此刻)(?:的?(?:对话|交谈|消息|会话|问题|回答)|[。!?;,]|$)/u;
const forget =
  /(?:从|在|把).{0,28}记忆(?:库|中|里)?.{0,12}(?:删|移除|清除|抹去|抹掉)|(?:关闭|关掉|停用|禁用|暂停|关了|关上|取消|跳过|略过|忽略)(?:本轮|本次|这轮|这条|这次|这段|这次对话|对话|自动|长期|个人|的){0,4}(?:记忆|学习|保存)|(?:记忆|学习).{0,14}(?:关闭|暂停|照旧.{0,25}(?:别|不用|不再))|忘(?:记|掉)(?:本|这|刚才|刚刚|我说|以上|上面|下面)|(?:聊完|说完|阅后|读完|看完|回答完|回复完|答完)(?:后|就|即|请|直接|马上){0,3}(?:忘|删|清|丢|扔)/u;
// Separate the cue from the action so inflections and passive voice
// are covered equally ("don't store" and "must not be stored").
const negative =
  /\b(?:(?:do|did|would|could|should|will|can|must|may|please|rather|prefer)\s+not|(?:do|did|would|could|should|wo|ca|must|have|is)n['’]?t|cannot|not|never|avoid|refrain from|no|without|decline|refuse|object to|opt(?:ing)? out|out of|outside|away from|off|skip|stop|disable|turn off|switch off|pause)\b/giu;
const retention =
  /\b(?:sav(?:e[ds]?|ing)|retain(?:ed|ing|s)?|retention|stor(?:e[ds]?|ing|age)|learn(?:t|s|ed|ing)?|remember(?:ed|ing|s)?|memori[sz](?:e[ds]?|ing|ation)|rememb(?:er|ering)|record(?:ed|ing|s)?|log(?:ged|ging|s)?|archiv(?:e[ds]?|ing)|keep(?:s|ing)?|kept|persist(?:ence|ed|ing)?|train(?:ing|ed)?|teach(?:ing)?|taught|fine[- ]?tun(?:e[ds]?|ing)|model improvement|improv(?:e|ing) (?:your |the )?model|use.{0,20}to improve|memor(?:y|ies)|profile|history|preserv(?:e[ds]?|ing)|notes?|data collection|collect(?:ed|ing)?|writ(?:e|ten|ing) down)\b/iu;
// A stated audience restriction is not permission to send the message
// to an external learning processor, even after names are replaced.
const audienceOnly =
  /\b(?:keep (?:this|it|that)(?: chat| conversation| data)? (?:within|off the (?:cloud|internet|record|server)|confidential|local|just between|offline)|for your eyes only|confidential(?: information| material)?\s*[:.]|not for (?:sharing|distribution)|do not share (?:it|this|my|that)|strictly confidential)\b|(?:本次|这段|这条|以上|以下|刚才|只许|仅限|只限).{0,16}(?:保密|内部传阅|本人可见|不外发|不外传|不能分享|不要分享|不上传|不上网|仅留本机|不出本机)|请保密|禁止外传|切勿外传|只许你看|只给你看|不要外传|不要告诉别人|仅供你参考|别告诉别人/iu;
// Retention and transfer are independent decisions. A local-only
// instruction still applies if the data could otherwise be masked.
const restrictTransfer =
  /(?:不得|禁止|别|不许|不准|不要|拒绝|不愿|不允许|不想|不可以|不能|不发|不传|勿)(?:(?:你|您|他|她|把|将|拿|让|给|对|有|在)[^，。!?;,\n]{0,24}|(?:这|本|对话|私密|内容|资料|消息|身份|信息|历史|本人|聊天|记录|笔记|文档|文件|数据|原文|段|条|次|的|整|直接|擅自|再|继续|进一步|随便|随意|拿去){0,8})(?:外传|外发|上传|上云|联网|(?:交给|传|发|送|给|同步|转|共享)[^，。!?;,\n]{0,15}(?:网络|网上|线上|云端|服务器|外部|第三方|别人|其他人|别的模型|互联网))|(?:仅|只)(?:同意|能|允许|可|限|给|授权|同意|许).{0,15}(?:本机|设备内|本地|给你看|你看|当前设备).{0,10}(?:处理|整理|保存|分析|可见|使用|阅读|访问|保留|存放|计算|核对|总结|查看|归纳|提取)|\b(?:keep|stay|leave|remain|only|must be)\b.{0,32}\b(?:on (?:my|this|the) (?:machine|computer|phone|device)|on[- ]device|locally|local only|offline)\b/iu;
const transmit =
  /\b(?:send|sent|send(?:ing)?|upload(?:ed|ing)?|share[ds]?|sharing|transmit(?:ted|ting)?|transferr?(?:ed|ing)?|sync(?:ed|ing)?|forward(?:ed|ing)?|disclos(?:e[ds]?|ing)|pass(?:ed|ing)?|leav(?:e|ing))\b.{0,55}\b(?:my (?:messages|data|information|conversation|words|chats?)|this (?:conversation|text|message|chat)|outside|device|online|cloud|server|externally|external|elsewhere|third[- ]part(?:y|ies)|provider|other people|anyone|model|internet|remote|service)\b/iu;
const discard =
  /\b(?:off the record|keep (?:it|this|that) (?:private|between us)|(?:only |just )?for (?:this|the current) (?:chat|conversation|response|answer|session|question|turn) only|(?:forget|discard|delete|erase|remove|clear|drop|purge|wipe|suppress|exclude|leave|omit)\b[^.!?;]{0,42}\b(?:it|this|that|what i|the chat|my|everything|from|me out)|between (?:us|you and me)|(?:one[- ]time|temporary|private) (?:chat|conversation|exchange))\b/iu;
function refusesInEnglish(text) {
  if (
    discard.test(text) ||
    audienceOnly.test(text) ||
    restrictTransfer.test(text)
  )
    return true;
  for (const match of text.matchAll(negative)) {
    const i = match.index + match[0].length;
    const clause = text.slice(i, i + 96).split(/[.!?;。！？；]/u, 1)[0];
    if (retention.test(clause) || transmit.test(clause)) return true;
  }
  return false;
}
const normalize = (text) =>
  text
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/\s+/gu, " ")
    .replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, "");
export function declined(text) {
  // A literal UI caption cannot turn the rest of the message into a
  // caption. Keep the guards for quoted, copied or untrusted sources.
  const plain = normalize(text)
    .replace(
      /\b(?:disable|hide|remove|move) (?:the )?(?:save|archive|record) (?:button|icon|control|menu|shortcut)\b/giu,
      "",
    )
    .replace(
      /'(?:do not|don['’]t|never) (?:learn|save|remember)(?: this (?:chat|conversation|message))?'(?= (?:button|toggle|checkbox|action|item|option|label)\b)/giu,
      "",
    )
    .replace(
      /((?:解释|比较|介绍|区分|了解)[^。!?;,]{0,24})(?:关闭|启用|取消|暂停)(?:长期|个人)?(?:记忆|学习)(?=(?:的)?(?:选项|默认值|功能|按钮|区别|有什么区别|有什么不同))/gu,
      "$1",
    );

  const checked = consentCopy(plain);
  return (
    restrictsProcessing(checked) ||
    refused.test(checked) ||
    briefRefusal.test(checked) ||
    exclude.test(checked) ||
    localOnly.test(checked) ||
    forget.test(checked) ||
    refusesInEnglish(checked)
  );
}

// Context-dependent identifiers need a label as well as an unambiguous end.
// A label alone in a product description is not a person's name or address.
const field =
  /(?<name>(?:收件|签收|收货|收信|联系|联络|接洽|寄件|发件|紧急联系|收包裹|接收|收寄|收款|领件|取件|收件联系)人(?:的?(?:姓名|名字))?(?!的?地址)|姓名|本名|真名|实名|我叫|我姓|全称姓名|我的称呼|我的真名|(?:我的?|本人(?:的)?)(?:中文名|英文名|全名|名字)|名字(?:是|叫|为)|(?:名字|中文名|英文名|全名)(?=\s*[：:＝=])|称呼我|\b(?:my name(?: is|'s|’s)?|(?:full|first|last|contact|customer|recipient|legal|given|family)[ _-]?name|recipient|addressee|recipient of record|name|surname|given names?|(?:emergency |project |primary |point of )?contact(?: person)?|consignee|attention to|ship to|deliver to|addressed to|call me|i go by)\b)|(?<street>(?:上门|收货|收件人?的?|签收|寄件|邮寄|通信|家庭|公司|居住|联系|通讯|送达|送货|快递|住宅|详细|配送|发货|寄送|回邮|退货|取件|收信|邮政|送件|住宅|现居|居家)地址|(?<!邮箱|邮件|网址|链接|网络|IP|项目|代码|网页)地址|住址|居住在|我住在|我家在|我住|家住|我的住处|住处是|门牌号|寄往|寄到|送到|寄至|送至|我的地址|家庭所在地|\b(?:(?:home|street|residential|delivery|mailing|postal|shipping|billing|office)[ _-]?)?address\b)|(?<id>车牌(?:号码?|照)?|号牌(?:号码?)?|牌照(?:号码?)?|护照(?:号码?|编号)?|车号|驾驶证(?:号码?)?|驾照(?:号码?)?|证件号码?|身份证号码?|工号|学号|(?:借阅|读者|借书|会员|会员卡|就诊|图书证|工作证|员工卡|证书|客户)编?号|医保卡号|社保号|纳税人识别号|\b(?:licen[cs]e plate|registration plate|number plate|plate(?: number)?|passport|drivers?['’]?s? licen[cs]e|driving licen[cs]e|licen[cs]e(?=[ _-]+(?:number|id|no|num|#))|vehicle registration|social security|national id|(?:staff|student|employee|personnel|worker|member|pupil|client)[ _-]?(?:ids?|no|numbers?|codes?|badges?)|photo id|identification number|national insurance number|(?:library|loyalty|membership|member|insurance|benefits?|health|student|employee|identification|identity|access)[ _-]?(?:card|id)|badge number|customer id)(?:[ _-]?(?:numbers?|num|no|id|#))?\b)|(?<handle>微信(?:号|ID)|QQ号|钉钉号|微信联系|联系方式|联系电话|\b(?:wechat|whatsapp|telegram|contact details)(?:[ _-]?id)?\b)/giu;
const independent =
  /(?:[冀鲁豫晋苏浙京沪粤闽渝川鄂湘皖黑吉辽陕甘宁新云贵桂藏青蒙琼津赣][A-Z][ ·.-]?[A-Z0-9]{5,6}|\b(?:[EG]\d{8}|E[A-Z]\d{7}|\d{3}-\d{2}-\d{4})\b)/iu;
// A secondary check on the remainder of the message. A street or a
// handover can introduce private information without a standard label.
const handoff =
  /(?:签收|交接|转交|取件|收货|寄件|代收|收件|派送|收信|转寄|提货|接收)(?:时|请|再|先|可以|麻烦|直接|就|由){0,4}(?:找|联系|交给|请找)[\p{L}]{2,}|(?:寄给|请找|交给|转给|转寄给|转交给|快递给|收件写|让|由)[\p{Script=Han}·]{2,6}(?:代签|签收|收下|接收|收货|取件|转交|代收|收件)|(?:寄给|快递给|转寄给|收件写|收货找|收货填|签收填)(?:[\p{Script=Han}·]{2,6}|[A-Za-z '-]{3,40})(?:[（(,，;；。、]|$)|\b(?:care of|c\/o|attn\.?|signed for by|handed to|accepted by|collected by|send (?:it|the \w+|this) to|address it to|ship (?:it|this) to)\b\s*[:=]?\s*[\p{L}'-]{2,}\s+[\p{L}'-]{2,}/iu;
const residual =
  /(?:[\p{Script=Han}]{1,16}(?:省|市|县|镇|区|村|街道).{0,32}(?:街|巷|路|道|弄|镇|里|小区|小巷|社区|公寓|大厦|楼|室|栋).{0,22}[一二三四五六七八九十百\d]+(?:号|弄|座|栋|层|楼|室|幢|单元)|(?:路|街|巷|道|弄|里|楼|栋|幢|小区|大厦)[甲乙丙丁一二三四五六七八九十百\d]{1,8}(?:号|室|弄|楼|单元|栋|幢|公寓)|(?:收件|收货|联系人|签收|接洽|交给|送给|寄给|送往|快递|寄件).{1,24}(?:街道|门牌|街|巷|小区|交接人|胡同|里弄|路|签收|收货|接收|代收|收取)|(?:由|给|找|叫|发往|寄给|寄给我的|写给|交由|请找)[\p{Script=Han}·]{2,8}(?:签收|收件|收货|收取|代收|领取|收包裹)|[\p{Script=Han}][a-z][· -][a-z0-9]{4,7}\b)/iu;
const residualEN =
  /\b(?:\d{1,6}[a-z]?\s+(?:[\p{L}.'-]+\s+){1,5}(?:way|street|st|drive|dr|road|rd|avenue|ave|boulevard|blvd|walk|court|terrace|square|lane|ln|trail|row|close|crescent|circle|path|rise|place|plaza|gardens?|mews|grove|highway|loop|hill|alley|parkway|quay|park|rue)|(?:apartment|flat|suite|apt\.?|bldg\.?|p\.?o\.? box)\s*#?\s*\d{1,6}|(?:driver|courier|parcel|package|deliver(?:y)?|consignee|signed by|received by|hand (?:this|it) to|send (?:this|it) to|recipient)\b.{0,44}\b(?:at|for|to)\s+[\p{L}'-]+\s+[\p{L}'-]+\s*(?:,|\d|at\b)|(?:emergency|contact|courier|ship(?:ping)?|mail(?:ing)?)\s+details\s*[:=]|date of birth\s*[:=])\b/iu;
// A label can belong to another person, including the person in the
// preceding column. A lone place or name without context is not reliable.
const parties =
  /(?:亲属|家属|同学|同事|同行人|监护人|孩子|女儿|儿子|朋友|父母|爸爸|妈妈|家长|配偶|爱人|妻子|丈夫|同组|同桌|同车|同班|同住|受益人|代理人)(?:的)?(?:叫做?|名(?:字)?是|是|为|[：:])[\p{Script=Han}·]{2,8}|(?:同组|同事|同学|同班|同车|同住|同桌|朋友|同伴|客户|员工|同事|成员)(?:的)?[\p{Script=Han}·]{2,8}(?:的)?(?:工号|学号|电话|证件|护照|登记|住在|住址|车牌)(?!按|作为|当作|列|字段|栏|输入框|表头|列表|页面|选项|设置|组件)|\b(?:parent|guardian|children|spouse|next of kin|dependents?|emergency contact|relatives?|signatory)\b[^\n\r]{0,32}(?:[:=]|\r?\n)\s*\p{L}{2,}|\b(?:names?|badge|register|roster|spreadsheet|column|tab|record|row|spelling|certificate|first entry|second entry)\b[^,.?!;\n]{0,55}\b(?:read|spell|say|list|show|record|note)(?:s|ed)?\s+[\p{L}'-]{2,}\s+[\p{L}'-]{2,}/iu;
const familyOrForm =
  /\b(?:my|her|his|our|your|their)\s+(?:sisters?|brothers?|siblings?|parents?|grand(?:ma|pa|mother|father)|mom|mum|mother|father|dad|cousins?|daughter|son|child|kids?|friend|neighbou?r|uncle|aunt|spouse|wife|husband|partner|manager|assistant|coworker|colleague|guardian|emergency contact)\s+(?:(?:is|called|named) )?[\p{L}'-]{2,}\s+[\p{L}'-]{2,}|\b(?:pick[- ]?up|collected|received|signed|delivered|authorized|confirmed|approved)\s+(?:by|for|to)\s*[:=\r\n]\s*[\p{L}'-]{2,}/iu;
const fleet =
  /(?:车牌|车号|车辆|停车|车主|辆车|车库|登记证|驾照|行驶证).{0,60}[\p{Script=Han}][a-z][ .·-]?(?=[a-z0-9]{0,5}\d)[a-z0-9]{5,6}\b/iu;
// If an event combines a signature or a roster with contact details,
// masking the phones alone cannot establish all the other identities.
const documentBlock =
  /(?:名片|签名档?|名录|通讯录|登记[表单]|个人资料|通讯簿|联系表|个人简历|家长群|\b(?:signature|business cards?|contact cards?|contact info|contact details|contact list|phone numbers?|phone book|directory|roster|address list|directory|resume|personal details)\b)/iu;
const sensitiveRecord =
  /(?:生日|生辰|出生[年日时]|病历|病案|医保号|就医卡|社保卡|银行卡|工资卡|银行卡号|客户编号|社会保障|户口本|身份证|病人编号|患者编号|纳税编号|税务号|银行账户|信用卡|储蓄卡|家庭成员)[^。！？;]{0,34}[\d一二三四五六七八九零〇]{2,}|\b(?:born|dob|date of birth|birth(?:day|date)|medical record|insurance id|medical id|patient id|account number|bank account|credit card|health card|tax id|appointment id|social security)\b[^;?!]{0,35}\d{2,}/iu;
// A field heading can introduce a list across subsequent lines.
// Question punctuation does not establish the end of a form or signature.
// Separate rows containing a person and another detected identifier
// cannot be uncovered just by replacing the second half of each line.
const contactRow =
  /(?:^|[\n\r\u2028\u2029])\s*(?:[\p{Script=Han}·]{2,8}|[\p{Script=Latin}'-]+(?: +[\p{Script=Latin}'-]+){1,4})(?:[ \t]*[-|:：,，—–·/][ \t]*|[ \t]+)(?:\+?\d{1,3} )?(?:○|\0)/u;
const unlabelledCode =
  /(?:^|[^\p{L}\p{N}_])(?:[a-z]{1,6}[- ]?)?\d{3,10}[a-z0-9-]{0,16}(?!\w)/iu;
const contactNarrative =
  /(?:代收|签收|代领|转交|转寄|送件|交接|收件|收货|我爸|我妈|同事|家属|同伴|好友|同学|同事|同组|同桌|家人|爸妈|伴侣).{0,50}(?:叫|名为|姓名为|名字是|写的|本人是|写他|写她)[\p{Script=Han}·]{2,10}|(?:叫|名叫|名为|称呼是)[\p{Script=Han}·]{2,8}(?:[，。；、,.!]|$)/u;
// Operational requests may describe two people or contact channels
// without using a "Name:" label. Do not attempt to pair them by order.
// Only suppress a potential human list when both objects are complete
// product nouns. Do not exempt "give [person] and [team] ...".
const artifact =
  "(?:产品|技术|界面|功能|测试|系统|软件|验收|开发|配置|设计|工作|项目|架构|实现|应用|需求|方案|计划|文档|页面|代码|模型|清单|列表|任务|知识|记忆|案例|数据|工具|模块|服务|版本|报告|进度|标准|分支|程序|原型|脚本|文件|接口|流程|建议|说明|团队|组|目录){1,3}";
const productPair = new RegExp(
  "(?:请|再|分别)?(?:给出?|交给|提供|写出?|请)" +
    artifact +
    "(?:和|或|或者|以及|、)" +
    artifact +
    "(?=[。！；、，,.!;]|$)",
  "gu",
);
const multiplePeople =
  /(?:写|填|请|由|给|交|寄|送|叫)[\p{Script=Han}·]{2,6}(?:收|代领|领取|接手|来取)(?:件|货|下|走|了|包裹)?(?:[。！；、，,.!;\s]|$)|(?:找|问|给|联系|交给|通知|请|喊|写|叫)[\p{Script=Han}·]{2,5}(?:或者|或是|还是|和|或|跟|以及|、)[\p{Script=Han}·]{2,5}(?:都|对接|接手|联系|来|谁|哪|中|去|处理|负责|确认|签|拿|选|[。！；，,.!;]|$)|\b(?:[Cc]all|[Aa]sk|[Cc]ontact|[Ee]mail|[Rr]each|[Tt]ell|[Tt]ry|[Nn]otify|[Ii]nform)\s+(?:[Mm]y\s+)?\p{Lu}[\p{L}'-]+\s+\p{Lu}[\p{L}'-]{1,}/u;
// More than one party may be associated with a list of otherwise
// clear values. If the parties are not separately labelled, hold the row.
const roster =
  /(?:[^\p{Script=Han}]|^)[\p{Script=Han}·]{2,6}(?:负责|带队|签到|代收|代取|驾驶|开车|领取|签收|报到|轮班|值班).{0,28}[\p{Script=Han}·]{2,6}(?:负责|带队|签到|代收|代取|驾驶|开车|领取|签收|报到|轮班|值班)|(?:名单|名册|分工|值班表|排班表|通讯录|人员表).{0,80}(?:两|几|好几|多|三个|四个)(?:个|组|条)?(?:人名|名字|姓名|签名)|\b\p{Lu}[\p{L}'-]{1,28}\s+\p{Lu}[\p{L}'-]{1,28}\s+(?:is|was|drives|manages|leads|took|takes|works|driving|will|owns|handles)\b/u;
const ui =
  /^(?:字段|输入框|卡片|编辑页|详情页|录入页|变更记录|变更历史|修改记录|换行|[这那](?:一|两|几)?(?:列|栏|行|个控件|个框|个输入框)|列(?:表|名)?|键盘|对象|旁边|录入框|视图|清单|下拉|表格|选择框|一列|栏位|这一栏|上传页|上传组件|缩略图|这一列|栏|相关字段|控件|一栏|选择器|表单|模块|页|组件|菜单|图标|按钮|设置|识别|校验|验证|显示|格式|长度|排序|信息项|管理|选项|类型|标签|占位|为空|可选|必填|不允许|不显示|脱敏|可编辑|搜索框|模板|控件|分组|面板|功能|单元格|下拉框|弹窗|(?:entry|display|details|upload|validation|list|history|search|input|drop[- ]?down) (?:page|view|button|screen|column|panel|field|element|menu|box|bar|component|control|widget|dialog)\b|(?:picker|selector|page|importer|exporter|component|placeholder|pattern|validator|parser|control|form|validation|field|entry|column|box|list|button|label|format|icon|tab|screen|panel|input|link|property|element|attribute|section|template|layout|dropdown|header|menu|dialog|table|widget|card|toggle|badge|tooltip|option|view|preview|error|banner|hint|helper|check|length|row|line|search|filter|sort)s?\b)/iu;
// A display property can have a value ("width = 80px"). It does not
// authorize the contents of a field. Inspect only the surrounding clause.
const component =
  /字段|分栏|详情|勾选|相同|界面|标题|布局|挤在|切换|选填|尾号|顺序|展开|录入页|换行|表单|校验|列表|页面|提示|文案|文字|验证|显示|长度|为空|必填|可选|报错|错误|按钮|组件|控件|截断|折叠|格式|太长|过长|选择器|输入框|排序|一列|滚动|筛选|功能|单元格|宽度|高度|预览|样式|占位|操作栏|下拉|键盘|选择框|弹窗|表头|列名|模板|字段名|首行|\b(?:inputs?|forms?|fields?|controls?|columns?|headers?|widgets?|tabs?|sections?|selectors?|labels?|picker|layout|list|box|menu|page|buttons?|sort|search|filter|preview|format|validation|placeholders?|template|parser|component|alignment)\b/iu;
const fieldAction =
  /^(?:都|按|应|要|那|的|在|各|分别|同时|统一)?(?:设为|设成|改成|调整为|设置为)?(?:选填|必填|可选)|^(?:视角|(?:拆成|分为|分开显示为)(?:一|两|三|四|五|多|几)(?:列|栏|行)|(?:导入|导出|校验|解析|录入|验证)(?:失败|成功|报错|错误|时|后)|(?:默认)?(?:打码|遮挡|隐藏|脱敏)|可以换行|相同(?:时|的)|带过去|自动带出|的修改|(?:分别)?(?:会)?用在|录入(?:能|要|时|后|页|支持|默认|能否)|(?:搜索|查找|检索|查询|排序|筛选|验证|校验|显示|分组)(?:的入口|时|栏|页|框|功能|速度|引擎|条件|结果|方式)|里[的面](?:空格|多音字|字符|间隔号|生僻字|特殊符号|符号|分隔符)|(?:当(?:作|成)?|按|作为)(?:文本|字符串|数字|日期)(?:处理|读取|读|解析|保存|格式|排序|来|导入|导出|类型)|(?:要|可|能|需要)(?:以|能)?(?:添加|加|选|支持)(?:多|好几|几|若干|两|三|四|五)(?:个|位|项|条)|缺省|选择时|录入时|录入页|变更时|(?:的)?(?:手机|电话|号码|邮箱)(?:默认|只|仅|显示|展示|验证|输入框)|(?:输完|录入后|输入后|输入完|填写后|填写完)(?:后|以后|时|就|自动))|^(?:e-?mail|phone|number|address)(?:s|es)?[.?! ]*$/iu;
const subject =
  /^(?:[这那]?(?:一|二|两|三|四|几)?(?:个|项|列|栏|行|种)|的|本身|太|过|很|显示|校验|输入|超出|文字|有效期|长度|共用|共用同一|如果|为空|缺失|选中|不完整|状态|怎么|如何|需要|能否|不能|应该|支持|应当|要|能|可不可以|无效|不合法|未填|是否|没有|重复|检测|为必填|在|放在|相关|标题|留空|下方|右侧|左侧|旁的|后面|字数|排名|首字|排序|展示|对于|[和与及或、/]|(?:and|or|&|in|on|when|as|under)\b)/iu;
const property =
  /^(?:选择器|组件|按钮|菜单|图标|键盘|输入框|字段|表头|列名|标题|单元格|栏位|控件|field\b|column\b)(?:(?:的)?(?:宽度|高度|字号|间距|长度|width|height)\s*(?:为|设为|固定为|设置为|改为|=|:|：|is)?\s*\d{1,4}\s*(?:px|em|rem|pt|%|像素|个字符)?\s*$|命名为\s*[A-Za-z][a-zA-Z0-9_-]*(?:Picker|Component|Button|Field|Icon)$|[^:：=＝@\d]{0,18}(?:布局|对齐|全屏|禁用|隐藏|置顶|高亮|换行|变灰|放大|展示)$)/iu;
const entered =
  /[:：=＝@]|\d{4}|(?<![大小])写(?:着|为|成|上|了|入|的)|填(?:着|写|入|上|了|作|有|的)|内容(?:为|是)|示例(?:为|是)|设置为|改(?:为|成)|指定为|输入了|显示的是|请用|包含|(?<![选必])填(?!空)|(?:是|为)(?!空|必填|可选)|\b(?:filled with|contains?|reads?|says?|spells?|set to|entered|change to|typed|value is|currently has)\b/iu;
// A control name can be followed by the value being edited. Do not
// exempt a field and its contents as one UI noun. Check for assignment
// and unlabelled cell values before interpreting surrounding layout words.
const controlCell =
  /^(?:字段|输入框|单元格|[这那]?(?:一|两|几)?(?:栏|列|行)|栏位|(?:input|form|text|display|entry|name|address|edit|selection)?\s*(?:fields?|inputs?|box(?:es)?|rows?|columns?|cells?)\b)/iu;
function possibleContents(clause) {
  const cell = controlCell.exec(clause);
  if (!cell) return false;
  const tail = clause.slice(cell[0].length);
  if (!tail.trim() || /^\s*[.?!]/u.test(tail)) return false;
  if (
    /^(?:中|里|内|里面|上)?(?:有|保存|存着|放着|为(?!空|必填|可选)|实值|内容|输入了|现在有|还留有|留着|录入了|记录了|显示的|可见的)/u.test(
      tail,
    )
  )
    return true;
  if (!/^\s/u.test(tail)) return false;
  if (
    /^\s+(?:(?:is|are|has|have|with|shows?|as|display(?:s)?)\s+)?(?:looks? (?:numeric|empty|blank)|complete|incomplete|optional|required|mandatory|empty|blank|hidden|missing|invalid|disabled|enabled|visible|aligned|validation|truncated|labels?|spacing|layout|a placeholder|a (?:clear |submit |delete |reset )?button|the icon|icons?)\b/iu.test(
      tail,
    )
  )
    return false;
  return !/^\s+(?:and|or|of|when|in|on|at|for|by|before|after|below|above|under|underneath|into|sortable|accepts?|should|needs?|must|can|may|takes?|to|width|height|that|which|without|next to|inside|beside|style|too|defaults?)\b/iu.test(
    tail,
  );
}
function fieldMention(label, prior, clause) {
  if (!clause) return false;
  if (property.test(clause)) return true;
  if (possibleContents(clause)) return false;
  if (
    /^(?:留空|为空)(?:后|时|则|就把|会|应当|应该|可以|不能|要)/u.test(clause) &&
    component.test(clause)
  )
    return true;
  if (
    /^(?:里|中)(?:要是|如果|可能|可以|允许)?(?:有|包含|输入)(?:空格|撇号|单引号|双引号|间隔号|短横线|连字符|生僻字|特殊符号|特殊字符|符号|分隔符)$/u.test(
      clause,
    )
  )
    return true;
  if (
    /^with or without (?:the |a |an )?(?:dot|hyphen|space|prefix|dash|period|separator)s?\b/iu.test(
      clause,
    ) &&
    !entered.test(clause) &&
    component.test(prior)
  )
    return true;
  if (
    /^(?:e-?mail|phone|number|address)(?: field)? (?:optional|required|mandatory) (?:if|when|unless) (?:a |the )?(?:phone number|contact|e-?mail|address) (?:has (?:already )?been entered|is (?:provided|available|present|missing))\.?$/iu.test(
      clause,
    )
  )
    return true;
  if (
    /^(?:时|后|之后|以后)$/u.test(clause) &&
    /(?:选择|切换到|切到|选择了|选了|选中|改为|切换为)$/u.test(prior)
  )
    return true;
  if (
    !entered.test(clause) &&
    ((/^(?:时|时把|时将|的时候)/u.test(clause) &&
      /(?:新增|添加|编辑|创建|新建|修改|选中|勾选|切换)$/u.test(prior)) ||
      (/^(?:and|or) (?:given|family|full|display|first|last) names?[.?!]*$/iu.test(
        clause,
      ) &&
        /\b(?:choose|sort|group|format|filter|order|list|index|by)\b/iu.test(
          prior,
        )))
  )
    return true;
  // Design requirements describe the role of a field. Match a complete
  // property or a control verb, never an assignment followed by a noun.
  if (
    /^是(?:[\p{Script=Han}]{0,10}(?:中|里|里的|中的|的))?(?:必填|可选|选填)(?:字段|项|栏位|信息)?$/u.test(
      clause,
    ) ||
    /^[和及与或](?:昵称|姓名|姓氏|名字|手机|电话|邮箱)(?:能不能|可不可以|是否可以|是否允许|需要)?(?:只|至少|必须)?填(?:一个|一项|一栏|一个就行)$/u.test(
      clause,
    ) ||
    (/^as well as (?:by |the )?[a-z ]+(?:[.?!]|$)/iu.test(clause) &&
      /\b(?:search|filter|group|sort) by\s+$/iu.test(prior))
  )
    return true;
  if (
    !entered.test(clause) &&
    (/^(?:挤在|排在|放在|显示在|放到|排到|位于)(?:同一|一|两|每|第[一二三])(?:个)?(?:行|页|列|屏|处|格|栏)|^(?:的)?(?:尾号|首字母|后缀|后几位|末位)?(?:筛选|过滤|匹配|排序|查询|搜索)|^(?:之间|来回|左右|自动|支持)?(?:切换|转换|联动)|^(?:默认|平时|通常)?(?:只|仅|应当|可以|需要|应该)?(?:显示|露出|展示|保留|遮盖|隐藏)(?:尾|首|前|末|后|最后)[一二三四五六七八九十几\d]{1,2}位|^(?:应该|才|点了|点击后|点按后|就|后|应当|才会|可以|需要)(?:进|打开|进入|跳到|触发|展开|跳转|显示|联动|切换|跳出|弹出)/u.test(
      clause,
    ) ||
      /^(?:names?\s+)?(?:should|must|can|will|needs? to|starts?|ends?|wraps?|appears?|aligns?|fits?)\b/iu.test(
        clause,
      ) ||
      (/^(?:first|last|apart)[.?!]?$/iu.test(clause) &&
        /\b(?:same|given|family|display)\s+$/iu.test(prior)))
  )
    return true;
  if (
    !entered.test(clause) &&
    ((/^(?:之前|之后|以前|以后|时|后|前)$/u.test(clause) &&
      /(?:合并|输入|选择|添加|导入|导出|编辑|新建|更改|选择|搜索|点击|创建|保存|查看|展示|删除)(?:重复|多位|新增|多条|多个|选中|新的?|该|修改|全部|真实|更改|了)?$/u.test(
        prior,
      )) ||
      (/\bnames?$/iu.test(label) &&
        /^(?:first|last)(?:[.?!]|$)/iu.test(clause) &&
        /\b(?:shows?|showing|order|sort|display|directory|choose)\b/iu.test(
          prior,
        )) ||
      (/^(?:next to|under|below|when)\b/iu.test(clause) &&
        /\b(?:show|display|place|keep|put|move)\b/iu.test(prior)))
  )
    return true;
  if (
    /address$/iu.test(label) &&
    /^as (?:home|work|billing|shipping|office|business|personal)(?: or (?:home|work|billing|shipping|office|business|personal))?(?: and (?:filter|sort|group|label|hide|display)\b|[.!?]|$)/iu.test(
      clause,
    ) &&
    /\b(?:labels?|types?|switch|tags?|categorize|select|classify)\b/iu.test(
      prior,
    ) &&
    !entered.test(clause)
  )
    return true;
  if (
    /^(?:before|after|when)\s+(?:the|they|you|we|I|it|a|an)\b/iu.test(clause) &&
    !entered.test(clause)
  )
    return true;
  if (entered.test(clause) || /^(?:is|as|are|of)\b/iu.test(clause))
    return false;
  if (ui.test(clause) || fieldAction.test(clause)) return true;
  if (
    /^(?:before|after|prior to|from|for each)\b/iu.test(clause) &&
    /\b(?:select|pick|choose|require|show|hide|format|sort|validate|display)\b/iu.test(
      prior,
    )
  )
    return true;
  if (/address$/iu.test(label) && /^books?\b/iu.test(clause)) return true;
  const formatted =
    /^[a-z]+[A-Z]/u.test(label) &&
    /^(?:各自|怎么|是什么|如何|用于|表示|区别|负责)/u.test(clause);
  if (formatted) return true;
  if (!component.test(clause) && !component.test(prior)) return false;
  return (
    subject.test(clause) ||
    /^(?:that|this|tooltip|should|needs?|must|is|are|does|can|may)\b/iu.test(
      clause,
    )
  );
}
const startsValue =
  /^[\p{Zs}\t]*(?:(?:填(?:写)?(?:为)?|叫做?|应为|为|是|用|is\b|as\b|of\b|are\b|改成|改为|写作|设为|就是|如下)[\p{Zs}\t]*)?(?:[:：=＝][\p{Zs}\t]*)?/iu;
const risky =
  /例外|只对|只给|只要|今后|默认|必须|不得|仅限|除外|允许|一律|审批|条件|密码|[^a-z](?:except|only|unless|if|and|or)\b/iu;
function valid(type, s) {
  if (!s || risky.test(s)) return false;
  if (type === "name")
    return /^(?:[\p{Script=Han}·]{2,8}|[\p{Script=Latin}][\p{Script=Latin}\p{M}'’-]{0,25}(?: [\p{Script=Latin}][\p{Script=Latin}\p{M}'’-]{0,25}){0,4})$/u.test(
      s,
    );
  if (type === "street")
    return /^[\p{L}\p{N}][\p{L}\p{N}\p{M} #.·'-]{3,119}$/u.test(s);
  return (
    /^[\p{Script=Han}a-zA-Z0-9_+.-][\p{Script=Han}a-zA-Z0-9._ ·-]{2,29}$/u.test(
      s,
    ) && /\d/u.test(s)
  );
}

const anyField = new RegExp(field.source, "iu");
export function dependsOnLabel(text) {
  return typeof text === "string" && anyField.test(text);
}
export const identifierKey = (text) => normalize(text).toLowerCase();
export function identifiers(text, addresses = []) {
  const spans = [];
  const normalized = normalize(text);
  const matches = Array.from(text.matchAll(field));
  if (
    matches.length > 64 ||
    [...normalized.matchAll(field)].length !== matches.length ||
    (independent.test(normalized) && !matches.length)
  )
    return null;
  for (const m of matches) {
    const type = Object.keys(m.groups).find((k) => m.groups[k]);
    let from = m.index + m[0].length;
    // A period in "No." does not end a sentence, even before ":" or "=".
    if (type === "id" && /no$/iu.test(m[0]) && text[from] === ".") from++;
    // A normal e-mail or URL may contain a label in its path or local part.
    if (addresses.some((v) => v.start <= m.index && from <= v.end)) continue;
    const tail = text.slice(from, from + 170);
    const left = tail.trimStart();
    if (
      /^[，,]/u.test(left) &&
      left.slice(1).trimStart().search(anyField) === 0 &&
      !/[\n\r]/u.test(tail) &&
      /[:=：＝]/u.test(left)
    )
      continue;
    // Digital destinations do not describe a physical delivery. The URL,
    // phone and path checks still apply, as do all remaining labels.
    if (
      /^送[到至]$/u.test(m[0]) &&
      /[发推传转输]/u.test(text[m.index - 1] ?? "") &&
      /^(?:本机|本地|远程|当前|指定|这个|该|同一|新的?|测试|生产|代码|项目|个人|聊天|企业|微信|飞书|GitHub|GitLab|[a-z]{1,10} ){0,4}(?:仓库|分支|代码库|主干|服务器|页面|客户端|终端|目录|工作区|聊天框|对话框|群聊|机器人|应用|平台|项目|文件夹|本机|线上|GitHub|GitLab)(?:[。！？；;,.，\s]|$)/iu.test(
        left,
      )
    )
      continue;
    const clause = left.split(/[，。！？；;,\n\r]/u, 1)[0];
    // A list of field titles or a label at the end of a UI directive.
    // No following field value or assignment is permitted.
    const prior = text.slice(Math.max(0, m.index - 64), m.index);
    const words = left.split(/[。！？；;.\n\r]/u, 1)[0];
    if (
      /^[，,。.!?]/u.test(left) &&
      (/(?:类型|类别|证件|格式|选项).{0,8}(?:选择|选|选中|切换为|选了|设为|改成|切到|换成)$/u.test(
        prior,
      ) ||
        (/\b(?:edits?|changes?|validates?|updates?|displays?|shows?)\s+(?:their|the|my|a|an|his|her)\s+$/iu.test(
          prior,
        ) &&
          /^[,]\s*(?:show|display|how|what|which|keep|refresh|check)\b/iu.test(
            left,
          )))
    )
      continue;
    if (
      /^(?:[,，]\s*(?:切换|返回|勾选|取消|区分|校验|验证|展示|隐藏|禁用|输入|编辑))/u.test(
        left,
      ) &&
      /(?:输入框|页面|选择器|兼容|控件|设置|选完|切换|展开|表单|列名|同一列|勾选)/u.test(
        prior,
      )
    )
      continue;
    if (
      /^[、和及与或,，]/u.test(left) &&
      !entered.test(words) &&
      /(?:拆成|分为|排序|顺序|选填|必填|表头|列名|显示顺序|筛选|隐藏|分栏|排版)/u.test(
        words,
      )
    )
      continue;
    if (
      /^[.?!](?:\s|$)/u.test(left) &&
      /\b(?:form|fields?|inputs?|labels?|columns?|box|icons?|layout|display|search|filter|sort|show|directory|under each)\b/iu.test(
        prior,
      ) &&
      !/[:=@\d]/u.test(prior.split(/[.?!]/u).at(-1))
    )
      continue;
    if (
      fieldMention(m[0], text.slice(Math.max(0, m.index - 40), m.index), clause)
    )
      continue;
    if (
      /^[\t\p{Zs}]*\r?\n[ \t]*\d{1,2}[、.)）]/u.test(tail) &&
      /(?:显示|隐藏|填写|移到|切换到|选中|跳到|放在|导出|录入|校验|展示|输入)(?:客户|用户|访客|人员|真实|完整)?$/u.test(
        text.slice(Math.max(0, m.index - 10), m.index),
      )
    )
      continue;
    if (
      /^(?:[.,，]\s*\S|[:：=＝]\s*$)/u.test(left) &&
      !/(?:显示|隐藏|填写|移到|切换到|选中|跳到|放在|导出|录入|校验|展示|输入)(?:客户|用户|访客|人员|真实|完整)?$/u.test(
        text.slice(Math.max(0, m.index - 10), m.index),
      )
    )
      return null;
    if (!left || /^[。！？；;,.，]/u.test(left)) {
      if (
        !text.slice(0, m.index).trim() ||
        /^(?:我的?|本人|实际|客户|用户|真实|对方|请填)$/u.test(
          text.slice(0, m.index).trim(),
        )
      )
        return null;
      continue;
    }
    if (ui.test(clause) && entered.test(clause)) return null;
    const prefix = tail.match(startsValue)[0];
    const start = from + prefix.length;
    // A name, a caption and a separate piece of text on another line
    // cannot be resolved to one reliable span.
    if (/^[\n\r\u2028\u2029]/u.test(text.slice(start, start + 1))) return null;
    if (addresses.some((v) => v.start === start)) continue;
    if (matches.length > 1 && /[\r\n]/u.test(text) && /[|\t]/u.test(text))
      return null;

    if (
      !prefix &&
      !/我叫|名字(?:是|叫|为)|住在|我家在|寄往|寄到|送到|寄至|送至|称呼我|my name/i.test(
        m[0],
      )
    )
      return null;
    const rest = tail.slice(prefix.length);
    let endMark = rest.search(/[。！？；;，,!\n\r\u2028\u2029]|\.(?=\s|$)/u);
    // Keep a clear, standalone English street line together, including
    // the unit number and town. Never strip a condition after a comma.
    if (
      type === "street" &&
      /^\d{1,6}[a-z]?\s+[A-Za-z .'-]{2,42}(?:,\s*[A-Za-z0-9 .'-]{1,32}){1,4}\.?$/u.test(
        rest,
      ) &&
      !/\b(?:and|or|if|unless|but|only|after|when|then|also|please|always)\b/iu.test(
        rest,
      )
    )
      endMark = rest.endsWith(".") ? rest.length - 1 : rest.length;
    if (
      type === "id" &&
      /^[a-z0-9-]*\d[a-z0-9-]* (?:for|on|to|at)\s+(?:the|this|my) /iu.test(rest)
    )
      endMark = rest.indexOf(" ");
    if (
      type === "name" &&
      /^[a-z'-]+(?: [a-z'-]+){1,3} on (?:the|this|my) /iu.test(rest)
    )
      endMark = rest.toLowerCase().indexOf(" on ");
    const piece = endMark < 0 ? rest : rest.slice(0, endMark);
    if (endMark < 0 && from + tail.length < text.length) return null;
    const value = piece.trimEnd();
    const end = start + value.length;
    if (
      !valid(type, value) ||
      /^[\n\r\u2028\u2029]/u.test(rest.slice(piece.length))
    )
      return null;
    const next = rest.slice(piece.length);
    if (/^[,，]/u.test(next)) {
      // One label may introduce a list. A continuation without another
      // label cannot be cut off just because the first value looks valid.
      const tail = next.slice(1).trimStart();
      if (
        !/^(?:以后|今后|默认|周报|务必|每次|本项目|从现在起|(?:麻烦|顺便|请再|请你|帮忙)(?:你|您|把|给|先|将|核对|确认|检查|帮我|改成|安排)|(?:今天|明天|现在|下午)(?:是否|能|可以|还有)|(?:请|先)?帮我(?:写|查|处理|看|整理|改|约|预约|安排)|(?:填完|填写后|登记后|填好)(?:先|请|给|帮|记得)|(?:信封|胸牌|表格|名片)上(?:也|同样|使用|请)|(?:信封|包裹|名片)(?:上|的)|(?:放在|印在)(?:信封|包裹|名片)|记得(?:给|要|先|把|告诉|通知)|请帮忙|我(?:喜欢|偏好|习惯)|请(?:将|把|先|给|用|在|顺手|帮我|同时|根据)|and (?:the|my|I|please|we)\b|from now on|always\b)/iu.test(
          tail,
        ) &&
        tail.search(anyField) !== 0
      )
        return null;
    }
    if (
      spans.at(-1)?.end > start ||
      addresses.some((a) => a.start < end && a.end > start)
    )
      return null;
    spans.push({ start, end, contextual: true });
  }
  // If a second unlabelled number is present, do not assume it is public.
  const rest =
    addresses.length || spans.length
      ? uncovered(
          text,
          [...addresses, ...spans].sort((a, b) => a.start - b.start),
        )
      : normalized;
  if (
    independent.test(rest) ||
    (matches.some((m) => m.groups.id) &&
      /[\n\r]/u.test(text) &&
      unlabelledCode.test(rest)) ||
    (addresses.length > 0 && contactNarrative.test(rest)) ||
    multiplePeople.test(text.replace(productPair, "○")) ||
    (addresses.length > 0 &&
      /[\n\r\u2028\u2029]/u.test(text) &&
      contactRow.test(
        plainLines(
          text,
          addresses.filter(({ start, end }) =>
            /^(?:[+\d(]|[\w.+-]+@)/u.test(text.slice(start, end)),
          ),
        ),
      )) ||
    ((spans.length > 0 || addresses.length > 0) && roster.test(text)) ||
    sensitiveRecord.test(normalized) ||
    (addresses.length > 0 &&
      documentBlock.test(normalized) &&
      /[\r\n]/u.test(text)) ||
    handoff.test(rest) ||
    parties.test(rest) ||
    familyOrForm.test(rest) ||
    (/[\r\n]/u.test(text) && (parties.test(text) || familyOrForm.test(text))) ||
    fleet.test(rest) ||
    residual.test(rest) ||
    residualEN.test(rest)
  )
    return null;
  return spans;
}
function plainLines(text, ranges) {
  let cursor = 0,
    result = "";
  for (const { start, end } of ranges) {
    result += text.slice(cursor, start) + "\0";
    cursor = end;
  }
  return result + text.slice(cursor);
}
export function uncovered(text, ranges) {
  return identifierKey(plainLines(text, ranges));
}

// V3.4 narrowed opt-out classifier: detects explicit 1st-person session vs turn
// refusal (ambiguous phrasing fails closed to turn opt-out / session pause).
const V34_SESSION_OPTOUT_RE =
  /(?:别|不要|禁止|拒绝|不准|不许|停止|暂停)(?:再)?(?:学习|记住|收录|分析)(?:这[个段条]|本|当前)?(?:整个?|全部)?(?:会话|对话|聊天)(?:记录|历史)?|\b(?:do not|don['’]t|never|stop)\s+(?:learn|remember|memorize)\s+(?:this|the entire|this whole)\s+(?:chat|session|conversation)\b/iu;
const V34_TURN_OPTOUT_RE =
  /(?:别|不要|禁止|拒绝|不准|不许)(?:记|学|存|录)(?:这[条句段个]|刚才|下面|上面)|\b(?:do not|don['’]t|never)\s+(?:learn|remember|save|memorize)\s+(?:this|that)\b/iu;

export function detectV34OptOut(text) {
  const s = normalize(String(text ?? ""));
  if (!s) return { optOut: false, scope: null, ambiguous: false };
  if (V34_SESSION_OPTOUT_RE.test(s)) return { optOut: true, scope: "session", ambiguous: false };
  if (V34_TURN_OPTOUT_RE.test(s)) return { optOut: true, scope: "turn", ambiguous: false };
  if (declined(s)) return { optOut: true, scope: "turn", ambiguous: true };
  return { optOut: false, scope: null, ambiguous: false };
}

// V3.4 labeled PII span detector: covers 2+ char Chinese labeled names and
// word-boundary + path/quote/@ context-gated ASCII usernames so `mark`/`user`
// never collides with `markdown`/`username`.
const V34_ZH_LABEL_NAME_RE =
  /(?:姓名|名字是|我叫|联系人|收件人|签收人)\s*[：:=]?\s*([\u4e00-\u9fff·]{2,8})/g;
const V34_ASCII_USER_RE =
  /(?:\/(?:Users|home)\/|(?<=@)|(?:username|user|login|owner)\s*[=:]\s*["']?)\b([a-zA-Z][a-zA-Z0-9._-]{2,31})\b/gi;
const V34_COMMON_WORDS = new Set(["markdown", "username", "localhost", "shared", "public", "default", "users", "home", "admin", "root"]);

export function detectLabeledPiiSpans(text) {
  const s = String(text ?? "");
  const spans = [];
  for (const m of s.matchAll(V34_ZH_LABEL_NAME_RE)) {
    const value = m[1];
    const start = m.index + m[0].lastIndexOf(value);
    spans.push({ start, end: start + value.length, kind: "labeled_name_zh", value });
  }
  for (const m of s.matchAll(V34_ASCII_USER_RE)) {
    const value = m[1];
    if (V34_COMMON_WORDS.has(value.toLowerCase())) continue;
    const prefix = m[0].slice(0, m[0].length - value.length);
    const start = m.index + prefix.length;
    const end = start + value.length;
    // Reject partial prefix inside longer identifier words (e.g. `mark` in `markdown`).
    if (/[a-zA-Z0-9_]/.test(s[end] || "") && !/[/'"@]/.test(prefix)) continue;
    if (/[a-zA-Z0-9_]/.test(s[start - 1] || "") && !/[/'"@=:\s]/.test(s[start - 1] || "")) continue;
    spans.push({ start, end, kind: "ascii_user", value });
  }
  return spans.sort((a, b) => a.start - b.start);
}
