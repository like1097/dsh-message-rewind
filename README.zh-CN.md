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

回退发生在**你当前这个会话里**：那一行、会话 id、输入框都不动。日志里的事件一条不少，所以什么都没被销毁——但界面记录和模型历史都从这条提问之前继续。

## 实现方式

回退**在原来的会话里完成**：同一个会话 id、同一行侧栏、同一个输入框。

```text
用户在某条提问 P（user/message, seq 41）上点 ↶
        │
        ├─ Host 静默会话：取消在跑的轮次、等 idle
        ├─ Host 在当前模型 surface 上定位这一段
        │     startSeq = 承载 P 的那个 surface 节点
        │     endSeq   = 当前最后一个 surface 节点
        ├─ Host 追加一条空 content 的 system/message
        │     surfaceOp: { op: 'replace', startSeq, endSeq }
        │     content: []  →  deriveEventMessage() 返回 null  →  下一次请求只剩前缀
        │
        └─ 客户端用 exclusive Conversation Definition 把同一段从 Chat target 摘走
              那些行不再产生节点；注册表变更触发全量重建
              然后通过输入框自己的草稿 API 把原文写回去
```

没有 `sessions.fork`，没有第二个会话 id，没有跳转。物理日志一条事件都不少——什么都不重写——但界面记录和模型历史都表现得像这条提问和它后面的一切从未发生过。

中文版的深入说明见 [`docs/architecture.md`](docs/architecture.md)（英文），设计判断见 [`docs/in-place-rewind.md`](docs/in-place-rewind.md)。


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
- **输入框里还有没发出去的草稿时会拒绝。** 回退要取消在跑的轮次，而取消会清空队列；宁可拒绝也不悄悄丢掉你还没发的消息。
- **已经被压缩（compaction）覆盖的提问回不了。** 替换必须从一个还活着的 surface 节点开始；这时候插件直接说明，而不是猜。
- **没有真的删除任何东西。** 物理日志里每条事件都还在，审计、搜索、导出仍然看得到；变的只有界面投影和模型 surface。
- **工具副作用不撤销。** 工具已经写下去的文件还在。
- **`@` 引用 chip 退化成纯文本。** 草稿是字符串，引用跨度不重建。

## 排障

| 现象 | 原因 | 处理 |
|---|---|---|
| 所有消息都没有图标 | 插件没在这个 profile 生效 | `--dump-config` 里应有 `message-rewind`；刷新页面 |
| 某条消息没有图标 | 那是 steer 消息或注入上下文，不是提问 | 正常 —— 只有 `source.kind === 'user'` 的行才有控件 |
| 「这条提问在已加载的记录里找不到」 | 这一轮比已加载窗口更早 | 往上滚加载更多历史再试 |
| 「这条提问已经不在当前模型历史里了」 | 这段已经被压缩或先前的回退遮蔽 | 换一条更靠前的提问 |
| 「输入框里还有没发出去的消息」 | 回退要取消在跑的轮次，取消会清空队列 | 先把草稿发出去或丢掉，再试 |
| 「Host 那一半没加载起来」 | 回退接口 404 | 重启 DSH；确认这个包装全了（`index.js` 在） |
| 回退了但输入框是空的 | 草稿写入 21 秒都没落地 | 文本已复制到剪贴板，粘贴即可 |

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
