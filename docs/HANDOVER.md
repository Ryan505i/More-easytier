# 交接文档 · More-easytier（2026-12-10）

> 本文写给接手这个仓库的人。它记录**做了什么、为什么、以及哪些还没验证**。
> 标「实测」的有命令输出或日志为证；标「未验证」的请自己跑一遍再信。
>
> 仓库：`https://github.com/Ryan505i/More-easytier`（公开，fork 自 `EasyTier/EasyTier`）
> 分支：`main` 与 `feat/holepunch-longcode` 指向同一提交（`81fd212`）
> 基点：上游 `c97f36b`

---

## 一、先读这一段：现在能做什么，不能做什么

**能用的**
- 填网络名 + 密码就能组网（靠内置社区共享节点自动连通）
- 长码：生成 71 字符的码、解读对方的码、绝对时刻、自动探测公网 IP、密码可选
- 三步引导：我发码 → 对方回码 → 双方打洞
- Windows x64 安装包、Android arm64 APK 都已在 release 里

**不能用的**
- **跨机打洞从未实测。** 从内核 `punch_to_addr` 写完到现在，一次真机双端验证都没有。
  所有打洞相关结论都只是「按设计应当如此」，不是「已验证能通」。
- 三种中转能力是**社区标注**，不是我们测出来的（见第四节）。

**接手第一件事**：拿两台不同网络的手机装 release 包，走一遍三步引导，把结果补进本文
第六节。这是当前唯一的关键未知。

---

## 二、代码状态

### 2.1 提交历史（16 笔，前 4 笔来自上一次交接）

```
81fd212  ci: keep only the workflow that can actually run here
4c64a12  docs: publish the animated introduction and link it
476df02  feat(gui): lead the two-way exchange instead of offering two tabs
811a8e1  feat(gui): let the long code page stand on its own
31ced13  docs: drop the upstream author's donation codes
8521d6d  docs: make the readme point at this fork, not upstream
b95fc17  docs: one page covering every change against upstream
9e57da4  ci: build the Windows installer on its own
825e79a  feat(gui): detect this device's address instead of asking for it
6240554  docs: record what the long code path now does, and what it does not
2c7b3fe  feat(hole-punch): punch at an address carried by hand, with no signalling
99d9926  feat(hole-punch): let a long code name a clock time, not only a countdown
ec9fa2e  feat(gui): give the long code a page, the only path with no third party
448af25  docs: record what the shared-node tests actually showed
e8ee01f  feat(gui): dial a shared node so a name and secret are enough
5a367b7  feat(gui): read and write the invite a friend is handed
```

### 2.2 内核改动（Rust）

| 文件 | 内容 |
|---|---|
| `connectivity/hole_punch/long_code.rs` | 长码编解码（40 字节 / 64 base32 字符） |
| `connectivity/hole_punch/candidates.rs` | 地址分类：LAN / ULA / CGNAT / 公网 |
| `connectivity/hole_punch/udp/long_code_punch.rs` | **无信令打洞**：按码里的地址盲发 |
| `connectivity/hole_punch/udp/binding.rs` | 服务层新增 `punch_long_code`，保留 runtime 与 sink |
| `instance/management.rs` | 实例层 `punch_long_code(peer, punch_at_ms)` |
| `easytier-cli.rs` | `--at` 绝对时刻参数 |

**无信令打洞的三条设计约束**（改动前务必理解）：

1. **双方必须同时发。** 地址受限型 NAT 只放行「本机先发过包的 ip:port」，
   只发不收的一方必然失败。码里带时刻而非请求，就是这个原因。
2. **发包的 socket 就是连接用的 socket。** NAT 的放行规则绑在该 socket 的端口上，
   换 socket 收包等于把洞开在没人用的地方。
3. **失败返回 `false`，不假装成功。** 这个功能最危险的失败方式是「看着连上了、实际不通」。

### 2.3 前端改动

| 文件 | 内容 |
|---|---|
| `components/ConfigSimple.vue` | 引导页：创建/加入分离 + 共享节点管理 |
| `components/LongCode.vue` | 长码页：三步引导、密码可选、自动探测 |
| `composables/invite.ts` | 明文邀请文本的生成与解析 |
| `composables/shared_nodes.ts` | 共享节点清单与三级中转能力 |
| `composables/long_code.ts` | 长码时间窗、绝对时刻、Tauri 桥接 |
| `composables/own_endpoint.ts` | 从运行实例读本机地址 |
| `src-tauri/src/lib.rs` | 四个命令：`make_long_code` / `read_long_code` / `probe_public_addr` / `punch_long_code` |

### 2.4 验证口径（当前地板）

```bash
cargo test -p easytier-core --lib --offline     # 期望 1022 passed / 0 failed / 1 ignored
cd easytier-gui && npx vue-tsc --noEmit          # 期望 0 错
cd easytier-gui && npx vitest run src/composables/   # 期望 113 passed
```

以上三项**任一变红，先修它，不要叠加新功能**。

---

## 三、几个关键设计决定（别改错）

### 3.1 邀请文本用明文，长码不用来带密码

长码的签名密钥**就是网络密码**。把密码放进码里，等于让它自己签自己，签名就没有意义。
所以：
- **邀请文本**（`invite.ts`）是明文三段式，携带名字 + 密码 + 地址，信任来自传输它的聊天通道。
- **长码**（`long_code.rs`）带地址和时刻，用密码签名，**永远不含密码**。

### 3.2 长码是地址交换格式，不是 NAT 穿透方案

这点容易误解。长码能做的是「在没有第三方的情况下把地址和时刻告诉对方」。
它能不能通，取决于两端 NAT 是否愿意放行——**这是物理事实，不是代码能解决的**。

### 3.3 三种中转能力不可互换

| 能力 | 含义 | 直连打不通时 |
|---|---|---|
| 可中转 `relay` | 全速转发 | 仍能通 |
| 限速中转 `relay_limited` | 转发但限速 | 能通但慢 |
| 禁中转 `no_relay` | 只帮双方互相发现 | **不通** |

**禁中转节点照样会让对端出现在对端表里**，界面显示「已连接」却过不去一个字节——
比连不上更糟。所以拨号顺序是 `relay → relay_limited → no_relay`，
且清单只剩禁中转时会明确警告。

### 3.4 `0.0.0.0` 不是地址

STUN 未完成时内核返回 `0.0.0.0`。只判「非空」会把它当成有效地址，生成一个
「看着像地址、实际谁也连不上」的码。`own_endpoint.ts` 的 `isUsablePublicIp()` 专门挡这个。

### 3.5 裸地址要补 `tcp://`

内核用 `url::Url` 解析对端地址，裸写 `203.0.113.7:11010` 会被当成 scheme 而报错。
`invite.ts` 的 `normalizePeerUri()` 负责补前缀。这个坑不留给用户。

---

## 四、上游文档中被纠正的错误

1. 上游称「两节点没有任何路径能相遇」。**错**。只要有一个共享节点，现有打洞路径就能
   让双方自动发现并直连。名称密码是凭证不能寻址，但这个推论比事实更宽。
2. 上游称 `--external-node`「只有 CLI 帮助文本，内核无实现」。**错**。
   `easytier/src/core.rs:805` 有完整实现，效果等同 `-p`。
3. **我本轮也犯过一次错并已纠正**：曾依据「每个新 socket 映射端口都不同」判定本机是对称型
   NAT，并据此说「长码在对称 NAT 下无解」。实际是**端口保留型**——同一 socket 连 5 个
   不同服务器，映射端口完全不变。该结论不成立。

---

## 五、环境与构建

### 5.1 本机（Android proot 环境）

- 无可用沙箱后端，`workspace-write` 一定被拒绝，所有命令需 `danger-full-access`
- Android 构建约 18 分钟：`bash /root/workspace/run_apk_build.sh`
- 成功标志：日志出现 `Finished 1 APK at:`
- 产物：`easytier-gui/src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk`

**踩过的坑**
- 默认监听端口 11010：同机起两个实例，第二个必然 `Address already in use`。
  失败方不写对端表，容易被误读成「连不上」。
- 用相对路径 `./target/debug/...` 在非仓库目录执行会 `No such file or directory`，
  被误判成节点不可用。
- `eslint --fix` 会重排整个文件（index.vue 曾因此产生 700 行无关 diff）。
  **改模板只用精确字符串替换，不要对整个文件跑 `--fix`。**

### 5.2 Windows 构建（GitHub Actions）

仓库 Actions → `Build Windows EXE` → Run workflow → 选 `main`。约 40 分钟。

- 该工作流是本仓库保留的**唯一**工作流（其余 13 个官方工作流在 fork 里必然失败，已删）
- 只构建 `x86_64-pc-windows-msvc`，只请求 NSIS 单个 bundler
- 产物：`easytier-gui_2.7.1_x64-setup.exe`
- 从 Actions 下载 artifact 时，直连 Azure 很慢（约 16 KB/s），
  用 `https://gh-proxy.com/<blob地址>` 可快约 7 倍；`ghfast.top` / `ghproxy.net` 对这个 blob 无效

### 5.3 fork 的仓库注意事项

- fork 仓库只从**默认分支**注册工作流。换默认分支后才能在 Actions 里看到它们。
- 上游自带的 macOS 签名检查（`APPLE_CERTIFICATE` 等）只有官方仓库持有，
  fork 里必然失败；不要试图修它，删掉即可。

---

## 六、验证记录

### 已验证
- 内核：1022 passed / 0 failed / 1 ignored（上游基线 1018，新增 4）
- 前端：113 passed
- 类型检查：0 错
- Android 打包：成功
- Windows 打包：GitHub Actions 成功（run `48310673283` 等多次）
- 共享节点相遇：两实例各自只连同一社区节点，互相出现在对端表（`p2p` / `DIRECT`）——**同机验证**
- STUN 默认表可达性：仅 `stun.easytier.cn` 挂（DNS 失败）、`stun.voip.blackberry.com` 超时，其余可用
- 社区节点可用性：10 个可发现，2 个 UDP 节点超时（详见 `docs/shared-node-findings.md`）

### 未验证
- **跨机打洞连通**（最重要）
- 三种中转能力的真实差异（用的是社区标注）
- Windows 安装包能否实际运行（只验证了编译）
- 长码在有防火墙/NAT 更严格的移动网络下的表现

---

## 七、下一步建议（按优先级）

1. **真机双端实测长码。** 两台不同运营商网络的手机，相同网络名密码建网，
   各生成码互发，同时点打洞。把结果写进第六节。这是唯一能把这个功能从
   「设计上应该行」变成「确实行」的办法。
2. 若实测不通，先确认是**时刻没对齐**（两边手机时钟偏差）还是 **NAT 不放行**。
   前者好修，后者是物理限制，应当在界面说清而不是假装能通。
3. 中转能力若能实测区分，把 `shared_nodes.ts` 里的标注换成实测结论。
4. 宣传片 `docs/promo/long-code.html` 目前按设计目标宣讲，**未标注未验证项**。
   若实测结果与页面不符，**先改页面**，不要让仓库留一个夸大的宣传。

---

## 八、回滚

```bash
# 只回滚某一项功能
git revert <commit> --no-edit

# 整支回到上游
git checkout c97f36b
```

提交是按功能拆的（邀请 / 共享节点 / 长码页 / 绝对时间 / 自动探测 / 打洞 / 文档 / CI），
可以单独回滚任意一项，互不牵连。
