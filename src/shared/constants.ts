/** 常量定义（移植自 rewards/constants.py，接口参数保持一致） */

export const APP_NAME = '微软积分助手'
export const APP_VERSION = '2.0.0'

// ---- OAuth / Token ----
export const CLIENT_ID = '0000000040170455'
export const SCOPE = 'service::prod.rewardsplatform.microsoft.com::MBI_SSL'
export const REDIRECT_URI = 'https://login.live.com/oauth20_desktop.srf'
export const AUTH_URL =
  `https://login.live.com/oauth20_authorize.srf?client_id=${CLIENT_ID}&response_type=code&scope=${SCOPE}&redirect_uri=${REDIRECT_URI}`
/** 添加账号专用：显示「选择帐户」页（含默认账户与「使用其他账户」入口）。
 *  不可用 prompt=login：本机存在 Windows Hello 时会优先弹设备验证，导致无法切换账号。 */
export const AUTH_URL_SELECT_ACCOUNT = `${AUTH_URL}&prompt=select_account`
export const TOKEN_URL = 'https://login.live.com/oauth20_token.srf'

// ---- 请求地址 ----
export const DAPI_ME = 'https://prod.rewardsplatform.microsoft.com/dapi/me'
export const DAPI_ACTIVITIES = 'https://prod.rewardsplatform.microsoft.com/dapi/me/activities'
export const REWARDS_EARN = 'https://rewards.bing.com/earn'
export const REWARDS_DASHBOARD = 'https://rewards.bing.com/dashboard'
export const REWARDS_ROOT = 'https://rewards.bing.com/'
export const GET_USERINFO = 'https://rewards.bing.com/api/getuserinfo'
export const REPORT_ACTIVITY_API = 'https://rewards.bing.com/api/reportactivity'

// ---- User-Agent 池 ----
export const UA_PC =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'
export const UA_MOBILE =
  'Mozilla/5.0 (Linux; Android 16; Redmi K20 Pro Build/BP4A.251205.006; ) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/144.0.7559.132 Mobile Safari/537.36 EdgA/131.0.0.0'
export const UA_APP =
  'Mozilla/5.0 (Linux; Android 16; Redmi K20 Pro Build/BP4A.251205.006; ) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/144.0.7559.132 Mobile Safari/537.36 BingSapphire/32.6.2110003560'

// 桌面专享任务（任务卡）请求头
export const DESKTOP_APP_HEADERS: Record<string, string> = {
  'user-agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) MSRewards/Desktop/1.4.56',
  'X-MSRewards-App': '1',
  'X-Rewards-Source': 'msrewards-desktop'
}

// ---- DAPI App 配置 ----
export const REWARDS_APP_ID = 'SAAndroid/32.6.2110003560'
export const CHANNEL = 'SAAndroid'
export const OFFER_IDS: Record<string, string> = {
  dailyCheckIn: 'Gamification_Sapphire_DailyCheckIn',
  readArticle: 'ENUS_readarticle3_30points'
}

// ---- 搜索词池（offline 模式）----
export const SEARCH_POOL: string[] = [
  'what is the weather forecast tomorrow',
  'how do I make sourdough bread at home',
  'where can I find cheap flights to tokyo',
  'why is the sky blue scientific explanation',
  'how to learn rust programming in 2026',
  'what time does the world cup final start',
  'how to fix a leaky kitchen faucet step by step',
  'what are the best vr games of 2026',
  'how to start a vegetable garden in spring',
  'where to watch new movies this week',
  'how to take care of a bonsai tree',
  'what is the difference between python async and threading',
  'how to meditate properly for beginners',
  'what is the origin of halloween traditions',
  'how do solar panels actually work',
  'what is the best mechanical keyboard for typing',
  'how to tie a windsor knot tie',
  'what causes northern lights aurora borealis',
  'how to brew the perfect espresso at home',
  'what are the symptoms of vitamin d deficiency',
  'how to sleep better naturally tonight',
  'why do cats purr when they are happy',
  'best coffee shops in san francisco downtown',
  'italian restaurants near times square',
  'tokyo cherry blossom season 2026 forecast',
  'rtx 5070 ti benchmark vs rtx 4080 super',
  'iphone 17 release date and features',
  'tesla stock price today nasdaq',
  'best noise cancelling headphones under 300',
  'fastest electric cars 0 to 60 mph',
  'vintage camera brands collectors guide',
  'budget gaming laptop with rtx 4070 2026',
  'easy chocolate chip cookies recipe from scratch',
  '30 minute home workout routine no equipment',
  'stretching exercises for lower back pain relief',
  'easy origami crane folding instructions',
  'git rebase vs merge which one to use',
  'markdown cheat sheet with examples',
  'japanese hiragana chart pronunciation',
  'ancient rome history quick overview',
  'pomodoro technique for focus and productivity',
  'healthy breakfast ideas under 10 minutes',
  '天气预报',
  '今日新闻热点',
  '美食食谱家常菜',
  '旅游攻略',
  '健康养生知识',
  '科技资讯',
  '电影推荐',
  '股票行情',
  '体育赛事',
  '历史上的今天'
]

// 兜底搜索关键词（热搜接口失败时使用）
export const FALLBACK_KEYWORDS: string[] = [
  '天气预报',
  '今日新闻',
  '体育赛事',
  '股票行情',
  '电影推荐',
  '科技资讯',
  '美食食谱',
  '旅游攻略',
  '历史上的今天',
  '健康常识'
]

// ---- 热搜接口配置（api 模式；offline 为默认随机词）----
export interface HotApiEntry {
  name: string
  url: string
  sources: string[]
}

export const HOT_API_CONFIG: HotApiEntry[] = [
  {
    name: 'hot.baiwumm.com',
    url: 'https://hot.baiwumm.com/api/',
    sources: ['weibo', 'douyin', 'baidu', 'toutiao', 'thepaper', 'qq', 'netease', 'zhihu']
  },
  {
    name: 'hot.cnxiaobai.com',
    url: 'https://cnxiaobai.com/DailyHotApi/',
    sources: ['weibo', 'douyin', 'baidu', 'toutiao', 'thepaper', 'qq-news', 'netease-news', 'zhihu']
  },
  {
    name: 'hot.nntool.cc',
    url: 'https://hotapi.nntool.cc/',
    sources: ['weibo', 'douyin', 'baidu', 'toutiao', 'thepaper', 'qq-news', 'netease-news', 'zhihu']
  }
]

// ---- 卡片类型中文标签 ----
export const KIND_TEXT: Record<string, string> = {
  image_creator: '图片创作',
  explore_search: '探索搜索',
  daily: '每日任务',
  streak: '连续打卡',
  desktop_app: '桌面专享',
  open_only: '内容访问',
  quiz: 'Quiz 答题',
  puzzle: '每日拼图',
  quest_child: '任务卡子项'
}

// ---- 跳过过滤 ----
export const SKIP_PATTERNS: string[] = [
  'referral',
  'refer and earn',
  'sweepstake',
  'entries',
  'install the',
  'set bing as your default',
  'bing wallpaper',
  'punch card',
  'ancient coin',
  'sea of thieves',
  'rewards extension',
  'redemption goal',
  'order history',
  'claim your gift',
  'shop to earn',
  'set goal',
  'Available tomorrow',
  'Offer is Locked',
  'Earn -1 points'
]
export const SKIP_HREFS: string[] = [
  'sweepstakes/',
  'referandearn',
  'aka.ms/win',
  'workinprogress',
  'punchcard',
  'microsoft-store',
  'goal/all',
  'orderhistory',
  '/redeem',
  '/redeemgoal',
  'xbox.com/rewards'
]

// ---- 任务默认值 ----
export const READ_MAX = 30 // 阅读任务上限（按服务端实际为准，此为兜底）
export const READ_PER_DAY_LIMIT = 10 // 每天最多阅读上报次数
export const SEARCH_MAX = 90 // PC 搜索上限兜底（以服务端实际为准）
