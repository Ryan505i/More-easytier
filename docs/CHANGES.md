# 本仓库相对上游的全部改动

本文记录 `More-easytier` 相对上游 `EasyTier/EasyTier`（基点 `c97f36b`）做了什么、
为什么这么做、以及**哪些还没验证**。每条结论都标了依据，标「未验证」的请自己跑一遍再信。

仓库：`https://github.com/Ryan505i/More-easytier`，默认分支 `main`。

> 动态介绍页：[`docs/promo/long-code.html`](./promo/long-code.html)
> （可直接在 GitHub 预览，或下载后用浏览器打开；九场自动播放）。
全部改动集中在 `feat/holepunch-longcode` 分支，已快进合并进 `main`。

---

## 一、一句话概括

上游的 EasyTier 有三个缺口，本仓库逐一补上：

1. **新手填了网络名和密码仍然连不上** —— 上游没有任何内置共享节点，名称密码只是准入凭证，
   不是寻址手段。本仓库内置了实测可用的社区共享节点，并区分三种中转能力。
2. **长码（long code）只有格式和命令行，界面无入口，也没接进打洞** ——
   本仓库补了完整界面、绝对时间、自动探测，以及无信令打洞的内核实现。
3. **引导页只有一个入口，建出来必然是孤岛** —— 本仓库拆成创建/加入两个入口，
   并强制加入方回发自己的地址。

---

## 二、提交清单

```
9e57da4  ci: build the Windows installer on its own
825e79a  feat(gui): detect this device's address instead of asking for it
6240554  docs: record what the long code path now does, and what it does not
2c7b3fe  feat(hole-punch): punch at an address carried by hand, with no signalling
99d9926  feat(hole-punch): let a long code name a clock time, not only a countdown
ec9fa2e  feat(gui): give the long code a page, the only path with no third party
448af25  docs: record what the shared-node tests actually showed
e8ee01f  feat(gui): dial a shared node so a name and secret are enough
5a367b7  feat(gui): read and write the invite a friend is handed
2c4a983  fix(gui): make the guided card say what it cannot do
58895b8  feat(gui): guided first screen for creating and joining a network
ef45db7  feat(hole-punch): out-of-band long code and candidate ordering
ca6a5b4  fix(hole-punch): keep punch strategy symmetric, drop blacklist on network change
```

前 4 笔（`ca6a5b4`、`ef45db7`、`58895b8`、`2c4a983`）来自上一次交接，
记录了打洞策略对称化、长码格式、引导页雏形；后 9 笔是本轮工作。

统计：34 个文件，约 3929 行新增。

---

## 三、内核改动（Rust）

### 3.1 打洞策略对称化（`ca6a5b4`）
`udp/common.rs`、`udp/connector.rs`

旧逻辑 `get_punch_hole_method` 结果不对称：cone 看 hard_sym 返回 `None`，
hard_sym 看 cone 返回 `SymToCone`，导致一端认为"该打"、另一端"别打"，出现单向发包。
现改为按对判定，只有 `HardSymmetric × HardSymmetric` 返回 `None`。

黑名单语义已查清：唯一触发点是 `InvalidServiceKey`，含义是"对端 RPC 注册表查不到该服务"，
即版本不兼容，**不是密码错**。因此 3600s 保留是对的。真正问题是换网后旧条目残留，
现给条目记 STUN 指纹，指纹变化即清空。

### 3.2 长码格式（`ef45db7`）
`hole_punch/long_code.rs`（新增 434 行）、`docs/long-code.md`

40 字节 → 64 个 Crockford base32 字符（8 位一组，共 71 字符，无填充）。

| offset | size | 字段 |
|---|---|---|
| 0 | 1 | version = 1 |
| 1 | 1 | flags（bit0 = 带内网地址） |
| 2 | 4 | 公网 IPv4 |
| 6 | 2 | 公网端口 |
| 8 | 4 | 内网 IPv4 |
| 12 | 2 | 内网端口 |
| 14 | 8 | punch_at，绝对 UTC 毫秒 |
| 22 | 4 | CRC-32，覆盖 0..22 |
| 26 | 14 | HMAC-SHA256 截断，覆盖 0..26 |

签名密钥是**网络密码**。所以码里不带密码——带了等于自己给自己签名，没有意义。
解码顺序从便宜到贵：版本 → CRC → HMAC → flags → 公网地址有效性 → 内网地址 → 时间窗（±5 分钟）。

### 3.3 地址分类（`ef45db7`）
`hole_punch/candidates.rs`（新增 195 行）

把候选地址分成 LAN / ULA(`fd00::/8`) / 运营商 CGNAT(`100.64.0.0/10`) / 公网四类，
按便宜优先排序。`miss_is_normal()` 判定 LAN 和 ULA 的失败不构成"对端不可达"的证据。

### 3.4 绝对时间（`99d9926`）
`easytier/src/easytier-cli.rs`

长码的 `punch_at_ms` 一直是绝对 UTC 毫秒，CLI 的 `--delay` 只是把它换算成倒计时。
倒计时的问题：从生成那一刻算起，对方粘贴慢就过期。新增 `--at` 支持绝对时刻：

```bash
easytier-cli long-code show --secret s1 --public-ip 203.0.113.7 --port 41234 \
  --at 2026-12-05T21:30:00+08:00
```

**要求带时区偏移**。不带的话两台设备上是不同时刻，而"双方不同时刻发包"
正是长码唯一活不下来的错误。

### 3.5 无信令打洞（`2c7b3fe`）
`hole_punch/udp/long_code_punch.rs`（新增 173 行）、`udp/binding.rs`、`instance/management.rs`

这是本轮最核心的内核改动。上游所有打洞路径第一步都是 `signaling.select_punch_listener(peer_id)`，
即"向对端问你的打洞端口是多少"。而长码存在的意义就是**没有信令**——没人可问。
所以这条路径必须绕开信令，按给定的地址盲发。

三条设计约束：

1. **双方必须同时发**。地址受限型 NAT（手机常见）只放行"本机先发过包的 ip:port"。
   所以只发不收的一方必然失败。码里带的是时刻而非请求，就是这个原因。
2. **发包的 socket 就是连接用的 socket**。NAT 的放行规则绑在那个 socket 的端口上，
   换 socket 收包等于把洞开在没人用的地方。这点照抄 `punch_cone_to_cone`。
3. **失败返回 `false`，不假装成功**。这个功能最危险的失败方式是"看着连上了、实际不通"。

调用链：

```
punch_to_addr()
  → CoreUdpHolePunchService::punch_long_code()
  → CoreInstance::punch_long_code()
  → Tauri command: punch_long_code
  → 界面「开始打洞」按钮
```

为让服务层能复用 runtime 与 transport sink，`CoreUdpHolePunchService` 新增两个字段保持它们。

---

## 四、界面改动（前端）

### 4.1 引导页拆成创建 / 加入（`5a367b7`、`58895b8`、`2c4a983`）
`easytier-gui/src/components/ConfigSimple.vue`（重写，506 行）、`composables/invite.ts`

| | 创建 | 加入 |
|---|---|---|
| 输入 | 名字 + 密码 + 对方地址（可选） | 粘贴整段邀请 |
| 解析 | — | 自动拆出名字/密码/地址，密码打码回显 |
| 强制产物 | 邀请文本 + 复制 | **回码 + 复制**，标题明写"发回给朋友" |

加入方的回码是主位强制出现的，只有真连上（`peerCount > 0`）才收起。

**为什么邀请是明文而不是长码**：长码的签名密钥就是网络密码，把密码放进码里等于
签名形同虚设。所以密码必须走明文文本，信任来自传输它的聊天通道。

`normalizePeerUri()` 会给裸地址补 `tcp://` 前缀——内核用 `url::Url` 解析，
裸写 `203.0.113.7:11010` 会被当成 scheme 而报错。这个坑不留给用户踩。

### 4.2 共享节点（`e8ee01f`）
`composables/shared_nodes.ts`、`ConfigSimple.vue`

建网时自动写入共享节点到 `peer_urls`。这是"填名字密码就能连"真正成立的原因——
上游的 `peer_urls` 默认为空，所以必然孤岛。

**三种中转能力必须区分**（本轮最重要的修正之一）：

| 能力 | 含义 | 直连打不通时 |
|---|---|---|
| 可中转 `relay` | 全速转发 | 仍能通 |
| 限速中转 `relay_limited` | 转发但限速 | 能通但慢 |
| 禁中转 `no_relay` | 只帮双方互相发现 | **不通** |

禁中转节点照样会让对端出现在对端表里，界面显示"已连接"却一个字节都过不去——
比连不上更糟。所以拨号顺序是 `relay → relay_limited → no_relay`，
且当清单里只剩禁中转时会明确警告（`shared_node_no_carrier`）。

默认节点清单、实测方法与结论见 [`docs/shared-node-findings.md`](./shared-node-findings.md)。

### 4.3 长码界面（`ec9fa2e`）
`easytier-gui/src/components/LongCode.vue`（387 行）、`composables/long_code.ts`

生成 / 解读两个页签，带实时倒计时（"还有 1:05" / "已过期"）、复制、返回。
入口在引导卡底部「长码（不依赖服务器）」。

### 4.4 自动探测（`825e79a`）
`composables/own_endpoint.ts`

打开长码页时自动读取本机的实例 ID、公网 IP、端口、内网地址，无需手填。
按运行实例逐个探测，优先用户刚建的那个；STUN 还没回来的实例暂不当选。

**`0.0.0.0` 陷阱**：探测未完成时内核返回 `0.0.0.0`，若只判非空会被当成有效地址，
生成一个"看着像地址、实际谁也连不上"的码。`isUsablePublicIp()` 拒绝
`0.0.0.0`、`127.x`、`10.x`、`172.16-31.x`、`192.168.x`、`169.254.x`、组播段。

### 4.5 滚动修复（`2c7b3fe`）
`easytier-gui/src/pages/index.vue`

引导页和长码页缺 `overflow-y-auto`，展开后超出屏幕无法滚动。

---

## 五、CI

`.github/workflows/windows-exe.yml`（新增）

上游 `gui.yml` 一次跑 7 个目标，且依赖只有上游才有的 macOS 签名 secret 和
阿里云 bucket，从 fork 跑十有八九在前面的 job 就失败。新工作流只跑
`x86_64-pc-windows-msvc`，构建步骤与原版一致，只请求 NSIS 单个 bundler
（`bundle.targets` 是 `"all"`，不指定会连 MSI 一起打，需要 WiX）。

实测：run `47659264573` 成功，产出 `easytier-gui_2.7.1_x64-setup.exe`（11.6 MB）。

---

## 六、已验证 / 未验证

### 已验证
- 内核全量测试：**1022 passed / 0 failed / 1 ignored**（上游基线 1018，新增 4）
- 前端类型检查 `vue-tsc --noEmit`：**0 错**
- 前端测试：**113 passed**（settings、invite、shared_nodes、long_code、own_endpoint 等）
- Android 目标 `cargo check` 通过
- Windows x64 打包：GitHub Actions 成功出包

### 未验证（重要）
- **跨机打洞从未实测**。所有打洞验证都在同一台机器、同一 NAT 下做的，
  同机 1.9ms 的 p2p 很可能走本机内网地址，证明不了跨运营商 CGNAT。
  这条结论只有两台真实手机能给。
- **三种中转能力用的是社区标注，不是实测**。试过用 `--disable-p2p` 强制走中继
  来区分，结果连标着「禁中转」的节点在路由表里也有 `relay(2)` 跳，
  所以"路由表里有中继跳"不能证明它会转发数据。这点见 `shared-node-findings.md`。
- **Windows 版只验证了能编译，没验证能运行**。

---

## 七、上游文档中被纠正的三处错误

1. 上游交接文档称「两节点没有任何路径能相遇」。**错**：只要有一个共享节点，
   现有打洞路径就能让双方自动发现并直连。名称密码是凭证不能寻址，但这个推论
   比事实更宽。
2. 上游交接文档称 `--external-node` 「只有 CLI 帮助文本，内核无实现」。**错**：
   `easytier/src/core.rs:805` 有完整实现，效果等同 `-p`。
   但「仓库没有内置默认共享节点」这句仍然成立。
3. 本轮我自己也犯过一次错并已纠正：曾依据「每个新 socket 映射端口都不同」
   判定本机是对称型 NAT。实际是**端口保留型**——同一 socket 连 5 个不同服务器，
   映射端口完全不变（见 `shared-node-findings.md`）。据此推得的
   「长码在对称 NAT 下无解」结论不成立。

---

## 八、复现

```bash
# 内核测试：期望 1022 passed
cargo test -p easytier-core --lib --offline

# 前端
cd easytier-gui && npx vue-tsc --noEmit && pnpm build

# 长码往返
cd easytier
./target/debug/easytier-cli long-code show --secret s1 --public-ip 203.0.113.7 --port 41234 --delay 30
./target/debug/easytier-cli long-code parse '<上一步输出>' --secret s1
```

Windows 安装包：仓库 Actions → `Build Windows EXE` → Run workflow → 选 `main`。
