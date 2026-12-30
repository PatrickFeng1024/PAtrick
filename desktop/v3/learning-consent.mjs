// Used on a disposable NFKC copy by declined(). Never calculate a byte
// offset on this copy or feed it to the model, identifier matcher or store.
const variants = new Map(
  Array.from(
    "嚴严 許许 願愿 個个 該该 這这 剛刚 發发 訊讯 對对 資资 話话 會会 於于 錄录 義义 憶忆 記记 語语 說说 閱阅 給给 請请 讓让 別别 備备 則则 輸输 習习 學学 歷历 練练 訓训 書书 遞递 傳传 雲云 網网 聯联 線线 開开 權权 討讨 論论 認认 經经 參参 隱隐 檔档 採采 儲储 寫写 當当 處处 後后 轉转 從从 續续 連连 帶带 優优 進进 刪删 賽赛 電电 腦脑 體体 標标 準准 動动 應应 載载 設设 裝装 詞词 機机 間间 須须 長长 歸归 懇恳 僅仅 內内 諮咨 無无 將将 絕绝 過过 來来 誰谁 與与 遠远 複复 務务 達达 庫库 計计 組组 範范 選选 為为 質质 調调 閉闭 裡里 徵征 談谈 臺台".split(
      " ",
    ),
    (pair) => [pair[0], pair[1]],
  ),
);
const traditional = new RegExp(`[${[...variants.keys()].join("")}]`, "gu");
export function consentCopy(plain) {
  return plain.replace(traditional, (c) => variants.get(c));
}

// A restriction can precede the purpose, follow it or constrain the
// destination. A service named before "process" is also a destination.
const deny =
  /严禁|不同意|拒绝|不[得许准愿]|不希望|不可以|不肯|不打算|不接受|不授权|不允[许准]|不想|不能|不要|禁止|不予|没有许可|不可|勿|(?<![分别区类识级性特个])别|免于|谢绝|避免|杜绝|不该|不应|不需/u;
const transfer =
  /上传|上云|上网|网路|外[发传泄流]|共享|分享|外泄|公开|传播|转发|转交|透露|披露|扩散|抄送|发给|转给|[传发]出|联网|连网|出网|网上[搜查]|离开|(?:交|发|传|转|送|分享|提供|推送|同步|共享|披露|泄露|分发|公开|留给|让|给).{0,22}(?:外[面部界]|他人|其他|另[一外]|别[人家处的]|第三方|线上|平台|服务|网站|云|网络|网路|服务器|网上|互联网|在线|远端|远程|模型|厂商|系统|任何人|伙伴|同事)|(?:外部|云端|第三方|在线|外面|其他|远程).{0,16}(?:分析|处理|访问|看到|读取|使用|解析|加工|审阅)/u;
const retention =
  /学习|训练|记忆|记住|记录|记下|记入|留[存底档痕]|收录|存[储档取下入放]|保[存留]|存起|归档|入库|收集|采集|写入日志|写进日志|留下记录|建档|画像|留作|教给|微调|优化模型|模型优化|样本|语料|当作.{0,8}偏好/u;
const local =
  /(?:只|仅|全程|完全|限于|限在|必须在).{0,14}(?:本地|本机|离线|单机|这台|我的[手电]|设备[内上]|装置[内上]|自己电脑)|(?:本机|本地|离线|设备上|这台电脑).{0,8}(?:为限|即可|就好|就行|就够|范围内|到此为止)/u;
const own =
  /(?:我|本|这|刚|此|上[述面]|下[述面]|本轮|当前|本次|前面).{0,12}(?:字|话|言|聊|句|段|信息|消息|讯息|留言|会话|对话|往来|内容|原文|输入|回复|回答|文字|描述|提问|记录|建议|问题|数据|资料|意见|说明|评论|表达|要求|想法|咨询|讨论|交谈|说|写|发)|聊天|原话|原文|对话|私密|隐私|我说的|我写的|这一轮|我刚才|我刚刚/u;
const englishDeny =
  /\b(?:not|never|no(?!\.)|cannot|won['’]?t|\w+n['’]t|under no circumstances|forbid\w*|barred|prohibit\w*|refus\w*|declin\w*|reject\w*|withhold\w*|object to|off limits|off the|opt(?:ing)? out|without|avoid|prevent\w*|against|disallow\w*|refrain|ban(?:ned)?|exclude\w*|out of|away from)\b/iu;
const englishPurpose =
  /\b(?:(?:web|online|internet) (?:search\w*|lookup\w*)|upload\w*|transmi\w*|shar(?:e\w*|ing)|disclos\w*|forward\w*|send\w*|sent|sync\w*|pass\w*|distribut\w*|leav\w*|export\w*|releas\w*|relay\w*|transfer\w*|publish\w*|reus\w*|external\w*|out(?:side|bound)|third[ -]part(?:y|ies)|remote\w*|online|internet|network|cloud|server\w*|provider\w*|elsewhere|else|outsourc\w*|train\w*|learn\w*|memori\w*|remember\w*|retain\w*|retention|stor\w*|sav(?:e\w*|ing)|record\w*|collect\w*|archive\w*|logged|logging|memory|dataset\w*|profiles?|corpus|keep\w*|kept|fine[- ]?tun\w*)\b/iu;
const englishOwn =
  /\b(?:this|these|our|my|the (?:current|present|above|following))\b.{0,38}?\b(?:words?|messages?|notes?|inputs?|interactions?|requests?|prompts?|questions?|answers?|replies|reply|text|chats?|conversation\w*|exchange\w*|discussion\w*|sessions?|communication\w*|turns?|remarks?|data|details?|information|contents?|comments?|submission\w*|dialogue\w*|post|entry|response|line|feedback|sentence|paragraph|transcript\w*|story|instructions?)\b|\b(?:what|anything|everything) i\b|\bi (?:wrote|said|typed|sent|just|am (?:writing|saying))\b/iu;
const onDevice =
  /\b(?:on (?:my|the|this|your) (?:own )?(?:computer|machine|phone|laptop|device)|on[- ]device|locally|local(?: (?:use|processing|analysis))?|offline|in this chat|in this conversation|in this session)\s+(?:only|alone|exclusively)\b|\b(?:only|solely|strictly|exclusively|entirely|remain|stays?|must be|confined to|limited to)\b.{0,44}\b(?:offline|on[- ]device|local(?:ly)?|(?:my|this) (?:computer|machine|device|phone|laptop))\b/iu;

// With no explicit object, require a complete prohibition. In particular
// "do not upload" differs from "do not upload empty files".
const direct =
  /(?:严禁|禁止|不同意|不允[许准]|不可以|不许|不准|不得|不要|不想|不愿|勿|别|不接受|拒绝)(?:再|将其|将它|拿去|用于|往外|自动|被|随便|对外|以任何形式|给我|用来|去){0,3}(?:学习|训练|记忆|记住|上传|外传|联网|外发|上网|转发|上云|出网|发给|送交|传给|同步|留存|收录|存储|归档|保留|保存|记录|存档|共享|分享|外泄|公开|传播|发送|转交|透露|披露|扩散)(?=这|该|本次|此次|此段|原文|我|到|给|出去|它|了|哦|呀|啊|吧|[,、.]|$)/u;
const directEn =
  /\b(?:do not|don['’]?t|never|must not|no|should not|please avoid)\s+(?:ever |automatically )?(?:upload(?:ing|s)?|transmit(?:ting)?|forward(?:ing)?|send(?:ing)?|shar(?:e|ing)|post(?:ing)?|export(?:ing)?|pass(?:ing)? on|sync(?:ing)?|disclos(?:e|ing)|publish(?:ing)?|distribut(?:e|ing)|store|remember|learn|train|save)(?=\s+(?:anything|it|this|that|me|these|any of|outside|to|online|at all|externally|elsewhere|please)\b|\s*[.,]|$)/iu;
const limited =
  /^(?:请)?(?:仅|只)(?:在|限|用|供|能在|允许在)?(?:本机|本地|离线)(?:[处整]理|分析|保存|使用|计算|完成|操作|$)|^(?:please )?(?:process |keep |use )?(?:it |this )?(?:on (?:this|my) device|locally|local|offline)(?: only| exclusively)[.]?$/iu;
const purpose = (clause) =>
  transfer.test(clause) ||
  retention.test(clause) ||
  englishPurpose.test(clause);
const shortReply =
  /^(?:我|本人)?(?:可|也|绝对|明确)?(?:不同意|不接受|不允许|不可以|不许|不准|拒绝|不行|禁止|不愿意|不要)$|^(?:no|i (?:refuse|decline|do not agree|don['’]t agree))\.?$/iu;

// Each expression runs once per clause. Scanning a window for every
// negative word is expensive on repeated commands. A short refusal may
// refer to the immediately preceding question, e.g. "Upload this? No."
export function restrictsProcessing(text) {
  let prior = false;
  for (const part of text.split(/[。！？!?;；\n]/u)) {
    const clause = part.trim();
    if (!clause) continue;
    if (prior && shortReply.test(clause)) return true;
    prior = false;
    // A rule about what a report or a file can do has an explicit
    // object. Exclude just that operation from the omitted-object test.
    // Restrictions on this conversation still see the original clause.
    const implicit = clause.replace(
      /(?:报告|报表|文件|文档|附件|草稿|发票|图片)(?:不得|不应|禁止|不能)自动(?:外发|上传|发送|同步)(?=[,.]|$)/gu,
      " ",
    );
    if (direct.test(implicit) || directEn.test(clause) || limited.test(clause))
      return true;
    if (!(own.test(clause) || englishOwn.test(clause))) continue;
    if (local.test(clause) || onDevice.test(clause)) return true;
    // Ignore a control name, never the rest of the instruction.
    const target = clause.replace(
      /(?:修改|调整|移动|更改|设计|隐藏|禁用|点击|显示)(?:上传|保存|学习|发送|共享|分享|下载|同步)(?:按钮|图标|菜单|入口|控件|开关|选项)/gu,
      " ",
    );
    prior = purpose(target);
    if (!prior) continue;
    if (
      englishDeny.test(target) ||
      /不同意|不接受|拒绝|不允许|严禁|不愿意|禁止|不授权/u.test(target)
    )
      return true;
    const cue = deny.exec(target);
    if (cue && purpose(target.slice(cue.index + cue[0].length))) return true;
  }
  return false;
}
