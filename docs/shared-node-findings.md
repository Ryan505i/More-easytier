# 共享节点实测记录（2026-12-02）

本文件纠正 `HANDOVER.md` 第 3.1 与 3.4 节的结论。所有数据都来自本轮实测，
命令与日志路径写在每节末尾，可复现。

## 一、被推翻的结论

旧文档 3.1 节写「同名同密 ≠ 相遇」，并由此推出「两节点没有任何路径能相遇」。
前半句仍然成立，**后半句不成立**。

实测：两个 `easytier-core` 实例，同网络名同密码，**彼此都不填对方地址**，
只各自 `-p` 同一个共享节点，30 秒内互相出现在对端表里，且是 `p2p` / `DIRECT`：

```
A: 10.155.155.2/24  p2p  lat=1.93ms  tunnel=tcp
B: 10.155.155.1/24  p2p  lat=1.69ms  tunnel=tcp
route: next_hop = DIRECT
stats: exchange_mapped_addr / select_punch_listener / send_punch_packet_cone 均 success
```

在第二个共享节点（`et-cn-02.kivotos.online:11010`）上复现，结论一致。

**所以：现有打洞机制本身是好的，它缺的只是一个双方都知道的汇合点。**
名称和密码是准入凭证，共享节点才是寻址手段——两者缺一不可，旧文档把
「凭证不能寻址」误当成了「无法相遇」。

## 二、被纠正的事实错误

旧文档 3.4 节称 `--external-node`「只有 CLI 帮助文本，内核无对应字段与实现」。
**错误**：`easytier/src/core.rs:805` 有完整实现，把 URI 追加进 `cfg.get_peers()`，
效果等同 `-p`。本轮用 `--external-node` 路径同样跑通。

但同一节的主结论仍然成立：**仓库里没有任何内置默认共享节点**。
`DEFAULT_NETWORK_CONFIG()` 的 `peer_urls` 仍是 `[]`。

## 三、必须保留的边界

本轮 A、B **在同一台主机、同一 NAT 下**。1.9ms 的 p2p 很可能走的是本机
内网地址，因此本实验证明的是：

- ✅ 共享节点能让两个互不填对方地址的节点**自动互相发现**并建立 p2p 连接
- ❌ **不能**证明「两端都在运营商 CGNAT 后面时打洞成功」

后者仍然只有真机（两台不同网络、不同运营商的手机）能验，按旧文档第十一节
第 3 条：只有用户能签字。

另外本机出口对 9 个不同目的地返回的公网 IP 一致但**映射端口每次不同**
（57773 / 58641 / 48266 / 38115 / 45409 …），即当前路径是**对称型 NAT**。
这印证了旧文档 5.1 的担忧：长码写死一个端口，在对称 NAT 下那个端口对别人无效。

## 四、默认 STUN 表的可达性（旧文档 T4）

逐个发 STUN Binding Request 并解析 XOR-MAPPED-ADDRESS：

| 服务器 | 结果 |
|---|---|
| `txt:stun.easytier.cn` | **DNS 解析失败**（确认已挂） |
| `stun.miwifi.com` | 可用 |
| `stun.chat.bilibili.com` | 可用 |
| `stun.hitv.com` | 可用 |
| `turn.cloudflare.com` | 可用 |
| `fwa.lifesizecloud.com` | 可用 |
| `stun.radiojar.com` | 可用 |
| `stun.hot-chilli.net` | 可用 |
| `stun.fitauto.ru` | 可用 |
| `stun.voip.blackberry.com` | **UDP 超时**（不通） |

结论：默认表**不是全体不可用**，只有 `stun.easytier.cn` 挂了。
`long-code show` 仍可自动填公网地址，只需把挂掉的那条移出默认表。

## 五、社区共享节点可用性实测

方法：起 A、B 两实例，各自只 `-p` 该节点，看 A 的对端表里是否出现 B。
`et1.fuis.top:11010` 首次验证后又交叉复测两次，结论稳定。

| 节点 | 结果 |
|---|---|
| `tcp://et1.fuis.top:11010` | ✅ 可发现 |
| `tcp://et-cn-02.kivotos.online:11010` | ✅ |
| `tcp://easytier.weiai.org.cn:11010` | ✅ |
| `tcp://225284.xyz:11010` | ✅ |
| `tcp://183.230.36.171:11010` | ✅ |
| `tcp://net.vpspersonxu.xyz:11010` | ✅ |
| `tcp://et.sumnight.top:11010` | ✅（但截图标注可用率 73.6%，不稳定） |
| `wss://et.chinokou.cn` | ✅ |
| `wss://et.w0m.top` | ✅ |
| `https://et-public.lctn.top/` | ✅ |
| `udp://us01.225284.xyz:11010` | ❌ connect timeout |
| `udp://et.basd1.de:11010` | ❌ handshake timeout |

注意 `et.sumnight.top` 最初用 TCP 端口探测得到 connection refused，但用内核
连却成功——**端口探测不能替代内核验证**，判断节点可用性必须跑双实例实验。

## 五·补、三个能力等级不能混为一谈

社区把这些节点分成三类，**这是本轮最重要的区分**，旧文档完全没有提到：

| 能力 | 含义 | 直连打不通时 |
|---|---|---|
| 可中转 | 全速转发 | 仍能通 |
| 限速中转 | 转发但限速 | 能通但慢 |
| 禁中转 | 只帮双方互相发现 | **不通** |

区别为什么致命：**禁中转节点照样会让对端出现在对端表里**，于是界面显示
「已连接」，但一个字节也过不去。这比连不上更糟——用户会以为通了，去排查别的地方。

### 实测：路由表不能用来判定中转能力

用 `--disable-p2p` 强制两端不走直连，看是否仍有到对方的路径：

```
tcp://et1.fuis.top:11010          → relay(2)  route via PublicServer_et2.fuis.top
wss://et.w0m.top                  → relay(2)  route via PublicServer_et.w0m.top
tcp://net.vpspersonxu.xyz:11010   → relay(2)  route via PublicServer_xu-server
tcp://et-cn-02.kivotos.online:11010 → relay(2)  route via PublicServer_aliyun-master
```

**包括社区标注为「禁中转」的两个节点，在路由表里也都有 relay(2) 跳。**
所以「route 里出现中继跳」**不能**证明该节点愿意转发数据——它只能说明
路由通告到头了。本轮没有找到能把「禁中转」与「可中转」用命令行结果区分开的
方法，因此 `shared_nodes.ts` 里的能力等级**采用社区标注，不是本轮实测得出**。
这是一个明确的未验证项，不要当成已证实。

### 产品上怎么处理

`RelayKind` 分三级，`pickSharedNodes` 按 `relay → relay_limited → no_relay` 排序拨号，
保证默认优先用真正能转发流量的节点。若用户把清单删到只剩「禁中转」，
卡片会明确警告「会显示已连接却不通」（`shared_node_no_carrier`），
而不是假装一切正常。

## 六、复现方式

```bash
cd /root/workspace/easytier
# A 与 B 用不同的 rpc-portal 与监听端口，否则会 Address already in use
./target/debug/easytier-core --no-tun -i 10.155.155.1 \
  --network-name t --network-secret s \
  -p tcp://<共享节点>:11010 --rpc-portal 127.0.0.1:16201 \
  -l tcp://0.0.0.0:30001 -l udp://0.0.0.0:30001
./target/debug/easytier-core --no-tun -i 10.155.155.2 \
  --network-name t --network-secret s \
  -p tcp://<共享节点>:11010 --rpc-portal 127.0.0.1:16202 \
  -l tcp://0.0.0.0:30002 -l udp://0.0.0.0:30002
# 判定：A 的对端表里出现 10.155.155.2/24 且 cost=p2p 即为可用
./target/debug/easytier-cli -p 127.0.0.1:16201 peer
./target/debug/easytier-cli -p 127.0.0.1:16201 route
```

两个常见坑：

1. **不指定监听端口时内核会用默认 11010**，同机起两个实例第二个必失败
   （`Address already in use`），而失败方不会写对端表，容易误读成「连不上」。
2. 用相对路径 `./target/debug/...` 在非仓库目录跑会得到
   `No such file or directory`，被判成节点不可用——本轮就踩过一次。

## 七、对产品方向的影响

旧计划 T3（运行时热插共享对端地址）的价值大幅下降：共享节点已能自动发现，
不需要用户手工交换地址。真正该做的是：

1. 给 UI 一个共享节点选择（已实现于 `easytier-gui/src/composables/shared_nodes.ts`），
   内置实测可用的节点，并允许换成自己的服务器。
2. 在界面上写明这是社区节点，运营者能看到连接元数据，且随时可能下线。
3. 长远仍需一台属于自己的常驻节点，社区节点只能当默认起点。
