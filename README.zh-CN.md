# Message Rewind · 消息回退（DSH 插件）

> 改掉或撤回已经发出去的提问，会话同时回退到发这条消息之前。

`dsh-message-rewind` 是给 [DeepSeek Harness](https://github.com/deepseek-ai) 补的一个会话插件：DSH 自带的会话控制里没有「把一句话收回来」这件事，这个插件补上。每条你自己发的提问下面多两个图标按钮，按一下，会话就回到发这条消息之前，原文回到输入框、未发送、可编辑。

```
 ┌──────────────────────────────────────────────┐
 │                    怎么让这个脚本在 Mac 上跑起来 │
 │                                    12:04  ⧉ ✎ ↶│
 └──────────────────────────────────────────────┘
```

| 图标 | 动作 | 效果 |
|:--:|---|---|
| `↶` | **撤回** | 会话回退到这条提问之前，原文回到输入框，不发送 |
| `✎` | **编辑** | 先在这条消息下面改文本，改完回退并把改后的版本放进输入框 |
| `⧉` | 复制 | 复制提问原文（宿主原有能力，接管后一并复刻） |

这条提问之后的所有回答、工具调用、注入上下文，从界面记录和模型历史里一起消失。

---

## 为什么要它

一句话说错，代价是一整条会话：后面每一轮都建立在它上面，手动修只能删会话或者忍着被污染的上下文。DSH 的会话日志是 append-only 的唯一真相来源，所以本插件**不重写日志**，走宿主自己的分支原语。

## 安装

需要 DSH **0.2.1-rc.2** 或更新，以及一个可以加 bundle 的 profile。

### 从仓库克隆（推荐）

```bash
git clone https://github.com/like1097/dsh-message-rewind.git
```

然后让 DSH 装上它，三种任选：

```bash
# 1. CLI
dsh plugin --profile <profile> add /absolute/path/to/dsh-message-rewind

# 2. 在 DSH 会话里直接让 Agent 装
#    「安装 /absolute/path/to/dsh-message-rewind 这个 bundle」
#    （它会调 plugin_manager 的 install_bundle）

# 3. 从 DSH 插件管理界面添加本地目录
```

装完刷新一次浏览器页面。插件对该 profile 下所有会话立即生效，重启后依然在。

### 手工安装（`pnpm install` 跑不动时）

如果 profile 里有一个任何 registry 都解析不了的依赖，`plugin_manager` 会在碰到本包之前就失败。这时手工链接：

```bash
# 1. 让 profile 能解析到这个包
#    Windows
mklink /J "%USERPROFILE%\.dsh\profiles\<profile>\node_modules\dsh-message-rewind" "<克隆路径>"
#    macOS / Linux
ln -s "<克隆路径>" ~/.dsh/profiles/<profile>/node_modules/dsh-message-rewind

# 2. 在 profiles/<profile>/package.json 里登记为 bundle
#    "dependencies":        { "dsh-message-rewind": "file:<克隆路径>" }
#    "dsh.profile.bundles": [ ..., "dsh-message-rewind" ]
```

重启一次 DSH，再刷新页面。

### 确认装上了

```bash
dsh --profile <profile> --dump-config | grep message-rewind
```

或者让 Agent 用 `cordis_inspect_query` 查 `Config.listConfigs`（`name = dsh-message-rewind`），应该能看到 `include:message-rewind` 这一行。

## 用法

1. 正常发一条提问。
2. 鼠标移到这条提问上，动作行出现（最后一条提问常显）。
3. 点 `↶` 撤回，或点 `✎` 编辑。

**撤回**：原文进输入框，什么都不发。
**编辑**：消息下面展开一个小编辑器，`Ctrl`/`Cmd`+`Enter` 或点「回退并填入」提交，`Esc` 取消。两种方式最终都是把文本放进输入框，所以你还可以在输入框里用完整能力（附件、`@` 引用、历史）继续改，再按 Enter 发。

回退是一次**分支**，不是删除：父会话一个事件都没少，只是标题加了 ` (rewound)` 后缀，免得侧栏出现两个同名会话。想还原就改名，不想要就归档。

## 实现方式

```text
用户在某条提问 P（事件 seq 41）上点 ↶
        │
        ├─ 定位切点：seq ≤ 41 的最近一个 turn/start，再往回跳过紧贴它的入队事件  → seq 12
        ├─ 若前缀会把「还没处理的 P 副本」或任何会自跑的排队消息带进子会话，拒绝
        │
        ├─ session.fork({ sessionId, atSeq: 12 })      → 子会话
        │     界面记录 + 模型历史 = P 之前的全部，P 之后的一条都没有
        ├─ uiWorkspace.openSession(child)              → 你看到的就是回退后的会话
        └─ conversation.input.requestDraftInitialization(binding, { prompt: P.text })
              → 原文回到输入框，未发送
```

没有 DOM 隐藏，没有补 `deriveMessages`，没有新事件类型。父日志 append-only 且不被改写；对它唯一的持久改动是改名产生的一条 `session/title` 事件。

完整的切点两条不变量、以及为什么它们承重：见 [`docs/architecture.md`](docs/architecture.md)。

### 它接管的那一格

DSH 没有给用户消息留动作位，所以插件接管 keyed 槽位 `conversation.chat.node` 的 `user` 这一格（`priority: -1`）。这就是槽位系统自己的遮蔽机制：一个 key 只有一个活着的占用者，priority 小的赢，宿主那个渲染器报 `active: false`，不会被同时调用。

接管后**只重写行外壳和动作行**。气泡本身仍然是宿主的 `conversation.chat.user.content` Factory（通过渲染器给的 `renderFactorySlot` prop 调用），所以正文、`@` 引用 chip、图片、附件、富文本全部还是宿主在渲染。

## 兼容性

| DSH | 状态 |
|---|---|
| `0.2.1-rc.2` | 已验证 —— 槽位遮蔽、fork 切点、草稿初始化、实时注册都对着这个版本核过 |
| 更早 | 未测；keyed 槽位的 `priority` 规则和 `requestDraftInitialization` 可能不存在 |
| 更新 | 只要 `conversation.chat.node`、`sessions.fork`、`uiWorkspace.openSession`、`conversation.input.requestDraftInitialization` 形状不变就还能用 |

插件只通过公开的 `SessionBinding.eventSource` 窗口读事件，不碰任何内部服务。形状变了也是降级而不是抛错：拿不到 `renderFactorySlot` 就退化成纯文本气泡，节点形状不认识就不渲染控件。

## 已知限制

- **带图片/附件的提问会被拒绝。** 输入框的草稿初始化只吃文本，硬回退会把它悄悄变成纯文本提问，所以直接拒绝并提示。
- **切点处有排队消息时拒绝。** 子会话打开时 driver 看到 `inbox.hasPending` 就会立刻开一轮，等于把旧提问又发了出去。插件检测到就拒绝，让你先清队列。
- **很长会话里最靠前那一轮可能拒绝。** 历史窗口不是完整日志时，队列折叠没有可信基线；切点离窗口开头不到 3 个事件时选择拒绝而不是猜。
- **`@` 引用 chip 退化成纯文本。** 草稿是字符串，引用跨度不重建。
- **工具副作用不撤销。** 回退的是界面记录和模型历史；工具已经写下去的文件还在。

## 排障

| 现象 | 原因 | 处理 |
|---|---|---|
| 所有消息都没有图标 | 插件没在这个 profile 生效 | `--dump-config` 里应有 `message-rewind`；刷新页面 |
| 某条消息没有图标 | 那是 steer 消息或注入上下文，不是提问 | 正常 —— 只有 `source.kind === 'user'` 的行才有控件 |
| 「这条提问在已加载的记录里找不到」 | 这一轮比已加载窗口更早 | 往上滚加载更多历史再试 |
| 「这条提问附近还有排队中的消息」 | 切点处有未处理队列 | 清空输入框队列再试 |
| 「…带图片或附件」 | 多媒体提问 | 手动撤回 |
| 回退了但输入框是空的 | 草稿写入 21 秒都没落地 | 文本已复制到剪贴板，粘贴即可 |
| 侧栏出现两个相似标题 | fork 继承了标题 | 父会话带 ` (rewound)` 后缀，不需要就归档 |

更多细节：[`docs/troubleshooting.md`](docs/troubleshooting.md)。

## 卸载

```bash
plugin_manager set_bundle target=dsh-message-rewind enabled=false   # 或：
dsh plugin --profile <profile> remove dsh-message-rewind
```

会话日志不需要清理：插件不写自己的事件类型。卸载后 `user` 那一格回到宿主自己的渲染器。

## 安全

无网络访问、无遥测、没有 Host 半。只读你已经打开的那个会话窗口，调用四个公开客户端 API，往页面里写一张本地样式表。见 [`SECURITY.md`](SECURITY.md)。

## 参与

Issue 和 PR 都欢迎，见 [`CONTRIBUTING.md`](CONTRIBUTING.md)。插件刻意做成零依赖纯 JavaScript，一次能从头读到尾。

## License

[MIT](LICENSE)

---

[English](README.md)
