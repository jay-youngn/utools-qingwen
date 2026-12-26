/* Built-in emoji palette for assistant avatars.
   Only single-code-point emoji with a default emoji presentation are used: no ZWJ
   sequences, no skin-tone modifiers and no variation selectors, which older Chromium
   builds can split into separate glyphs. Rendered with the system emoji font. */
export interface EmojiItem {
  char: string;
  name: string;
  keywords: string;
}
export interface EmojiCategory {
  id: string;
  label: string;
  icon: string;
  items: EmojiItem[];
}
/** [character, Chinese name, extra search keywords] */
type Entry = [string, string, string?];

const categories: {
  id: string;
  label: string;
  icon: string;
  entries: Entry[];
}[] = [
  {
    id: "faces",
    label: "笑脸与情绪",
    icon: "😀",
    entries: [
      ["😀", "笑脸", "开心 笑"],
      ["😃", "大笑", "开心"],
      ["😄", "开心", "笑"],
      ["😁", "露齿笑", "笑"],
      ["😆", "眯眼笑", "大笑"],
      ["😅", "苦笑", "汗"],
      ["😂", "笑哭", "眼泪"],
      ["🤣", "笑翻", "大笑"],
      ["😊", "微笑", "腼腆"],
      ["😇", "天使", "乖"],
      ["🙂", "微微一笑", "微笑"],
      ["🙃", "倒脸", "搞怪"],
      ["😉", "眨眼", "调皮"],
      ["😌", "安心", "放松"],
      ["😍", "花痴", "喜欢 爱心眼"],
      ["🥰", "爱心笑脸", "喜欢"],
      ["😘", "飞吻", "亲"],
      ["😋", "馋嘴", "好吃"],
      ["😎", "墨镜", "酷"],
      ["🤓", "书呆子", "眼镜"],
      ["🧐", "单片眼镜", "审视"],
      ["🤔", "思考", "想"],
      ["🤗", "拥抱脸", "抱抱"],
      ["😐", "面无表情", "平淡"],
      ["😑", "无语", "沉默"],
      ["😴", "睡觉", "困"],
      ["😭", "大哭", "哭"],
      ["😤", "不服气", "生气"],
      ["😡", "生气", "愤怒"],
      ["🥺", "恳求", "可怜"],
      ["😏", "得意", "坏笑"],
      ["🤩", "星星眼", "惊喜"],
      ["😬", "尴尬", "苦笑"],
      ["🙄", "翻白眼", "无语"],
      ["🥳", "派对", "庆祝"],
      ["😱", "尖叫", "惊讶"],
    ],
  },
  {
    id: "people",
    label: "人物与手势",
    icon: "👋",
    entries: [
      ["👋", "挥手", "你好 打招呼"],
      ["🤚", "举手", "手"],
      ["👌", "OK 手势", "好的"],
      ["🤌", "捏手指", "手势"],
      ["👍", "点赞", "赞 好"],
      ["👎", "点踩", "不好"],
      ["👏", "鼓掌", "掌声"],
      ["🙏", "合十", "谢谢 拜托"],
      ["🤝", "握手", "合作"],
      ["💪", "肌肉", "加油"],
      ["👀", "眼睛", "看"],
      ["👶", "婴儿", "宝宝"],
      ["👨", "男人", "人物"],
      ["👩", "女人", "人物"],
      ["🧑", "成人", "人物"],
      ["👴", "老爷爷", "老人"],
      ["👵", "老奶奶", "老人"],
      ["🧙", "法师", "魔法"],
      ["🕺", "跳舞", "舞"],
      ["💃", "跳舞的人", "舞"],
      ["🧘", "打坐", "冥想"],
    ],
  },
  {
    id: "nature",
    label: "动物与自然",
    icon: "🐶",
    entries: [
      ["🐶", "小狗", "狗"],
      ["🐱", "小猫", "猫"],
      ["🐭", "老鼠", "鼠"],
      ["🐹", "仓鼠", "鼠"],
      ["🐰", "兔子", "兔"],
      ["🦊", "狐狸", "狐"],
      ["🐻", "熊", "动物"],
      ["🐼", "熊猫", "动物"],
      ["🐨", "考拉", "动物"],
      ["🐯", "老虎", "虎"],
      ["🦁", "狮子", "动物"],
      ["🐮", "奶牛", "牛"],
      ["🐷", "小猪", "猪"],
      ["🐸", "青蛙", "蛙"],
      ["🐵", "猴子", "猴"],
      ["🐔", "小鸡", "鸡"],
      ["🐧", "企鹅", "动物"],
      ["🦆", "鸭子", "鸭"],
      ["🦉", "猫头鹰", "鸟"],
      ["🦄", "独角兽", "幻想"],
      ["🐝", "蜜蜂", "虫"],
      ["🦋", "蝴蝶", "虫"],
      ["🌸", "樱花", "花"],
      ["🌻", "向日葵", "花"],
      ["🌿", "叶子", "植物"],
      ["🍀", "四叶草", "幸运"],
      ["🌈", "彩虹", "天气"],
      ["🌙", "月亮", "夜"],
      ["⭐", "星星", "星"],
      ["🔥", "火", "热"],
      ["💧", "水滴", "水"],
      ["🌊", "海浪", "水"],
      ["🍎", "苹果", "水果"],
      ["🍉", "西瓜", "水果"],
    ],
  },
  {
    id: "work",
    label: "工作与学习",
    icon: "📚",
    entries: [
      ["📚", "书本", "学习 阅读"],
      ["📖", "打开的书", "阅读"],
      ["📝", "备忘录", "笔记 写作"],
      ["📌", "图钉", "固定"],
      ["📎", "回形针", "附件"],
      ["📐", "三角尺", "数学"],
      ["📏", "直尺", "测量"],
      ["💻", "笔记本电脑", "电脑 编程"],
      ["📱", "手机", "设备"],
      ["📷", "相机", "拍照"],
      ["🎧", "耳机", "听"],
      ["💡", "灯泡", "想法 灵感"],
      ["🧠", "大脑", "思考 智能"],
      ["🔬", "显微镜", "研究"],
      ["🔭", "望远镜", "探索"],
      ["🧪", "试管", "实验"],
      ["📊", "柱状图", "数据"],
      ["📈", "趋势图", "增长"],
      ["📅", "日历", "日期"],
      ["📁", "文件夹", "文件"],
      ["🎯", "靶心", "目标"],
      ["🧩", "拼图", "逻辑"],
      ["🚀", "火箭", "启动 快速"],
    ],
  },
  {
    id: "objects",
    label: "物品与符号",
    icon: "✨",
    entries: [
      ["✨", "四角星", "默认 sparkles 闪光 星"],
      ["🌟", "发光星星", "星 亮点"],
      ["💫", "彗星", "星"],
      ["💬", "对话气泡", "聊天 消息"],
      ["💭", "想法气泡", "想"],
      ["🔔", "铃铛", "提醒"],
      ["🎁", "礼物", "惊喜"],
      ["🎈", "气球", "庆祝"],
      ["🎉", "彩带", "庆祝"],
      ["🏆", "奖杯", "第一"],
      ["🥇", "金牌", "第一"],
      ["⚡", "闪电", "快"],
      ["💥", "爆炸", "冲击"],
      ["🔑", "钥匙", "密码"],
      ["🔒", "锁", "安全"],
      ["💚", "绿心", "爱心"],
      ["💙", "蓝心", "爱心"],
      ["💜", "紫心", "爱心"],
      ["🧡", "橙心", "爱心"],
      ["💛", "黄心", "爱心"],
      ["❌", "叉号", "错误"],
      ["⭕", "圆圈", "正确"],
      ["❓", "问号", "问题"],
      ["❗", "感叹号", "注意"],
      ["💯", "满分", "一百"],
      ["🔁", "循环", "重复"],
    ],
  },
  {
    id: "life",
    label: "出行与生活",
    icon: "🌍",
    entries: [
      ["🌍", "地球", "世界 全球"],
      ["🌏", "地球亚洲", "世界"],
      ["🏠", "房子", "家"],
      ["🏢", "办公楼", "公司"],
      ["🚗", "汽车", "出行"],
      ["🚕", "出租车", "出行"],
      ["🚌", "公交车", "出行"],
      ["🚲", "自行车", "骑行"],
      ["⛵", "帆船", "船"],
      ["🚁", "直升机", "飞行"],
      ["🎵", "音符", "音乐"],
      ["🎶", "双音符", "音乐"],
      ["🎨", "调色板", "绘画 设计"],
      ["🎬", "场记板", "电影"],
      ["🎮", "游戏手柄", "游戏"],
      ["🎲", "骰子", "随机"],
      ["⚽", "足球", "运动"],
      ["🏀", "篮球", "运动"],
      ["🏃", "跑步", "运动"],
      ["🍕", "披萨", "食物"],
      ["🍔", "汉堡", "食物"],
      ["☕", "咖啡", "饮品"],
      ["🍵", "茶", "饮品"],
      ["🍰", "蛋糕", "甜点"],
    ],
  },
];

export const EMOJI_CATEGORIES: EmojiCategory[] = categories.map(
  ({ entries, ...rest }) => ({
    ...rest,
    items: entries.map(([char, name, extra]) => ({
      char,
      name,
      keywords: `${name} ${char} ${extra || ""}`.trim(),
    })),
  }),
);
export const ALL_EMOJI: EmojiItem[] = EMOJI_CATEGORIES.flatMap(
  (category) => category.items,
);
export function searchEmoji(query: string): EmojiItem[] {
  const term = query.trim().toLowerCase();
  if (!term) return ALL_EMOJI;
  return ALL_EMOJI.filter((item) => item.keywords.toLowerCase().includes(term));
}

const RECENT_KEY = "ai-assistant:recent-avatars";
const RECENT_LIMIT = 8;
export function recentAvatars(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return [];
  }
}
export function rememberAvatar(char: string) {
  try {
    const next = [
      char,
      ...recentAvatars().filter((item) => item !== char),
    ].slice(0, RECENT_LIMIT);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* Storage unavailable: recent list stays in memory for this session. */
  }
}
