# A7A Programmer 项目交接手册

> Last updated: 2026-12-22 17:08 +08:00
> Workspace: `C:\Users\24443\Documents\ChatGPT\auto_flash\etcher`
> Repository: `https://github.com/Pointer-Fly/etcher.git`
> Branch: `codex/a7a-electron-emmc`
> Current deliverable: **A7A Programmer 0.7.1**

这是当前交接入口。外层 `auto_flash/handoff.md`、旧 `handoff/` 和
`codex/multi-usb-flash` 分支属于旧 Etcher/A7TP 阶段。
原职责为 Codex 负责 Windows 上位机、架构与协调，DeepSeek 负责 Linux 下位机。
当前 Electron 已直接对接现有板端 USB3 Bulk 协议；本轮没有修改下位机。

## 当前任务与完成情况

用户要求优化界面、独立图标、移除第三方固件品牌在产品界面和业务代码中的命名，
保留未连接时的主界面，把固件卡片移到设置，合并重复功能，并补充 Boot 区域与文件访问。
文件访问范围已确认：**上位机内浏览目录、打开文件、导出文件**。

0.7.1 已实现：

- 原创 A7A 芯片图标，用于 EXE 资源和 BrowserWindow，替换 Etcher 图标。
- 主导航收敛为“检测、作业、分区、设置”；作业内切换“测速、格式化、烧录、区间读写”。
- “烧录”用于从 LBA 0 写整幅镜像并可回读校验；“区间读写”保留任意 LBA 读取、写入、校验、擦除。
- 默认始终进入检测主界面，设备未连接时数据为“—”，导航仍可浏览，设备操作禁用。
- 左下角仅显示 A7A 连接状态及连接/断开操作，不显示芯片型号。
- 固件信息、WinUSB 驱动安装放入设置；EXT_CSD 寄存器位于检测页的折叠卡片；标题栏右侧仅显示 USB3 状态。
- 传输类重命名为 `UsbDevice`，文件为 `usb-device.ts`，业务日志和代码使用 A7A 命名。
  **既有协议字节、VID/PID、握手保持兼容；第三方签名驱动原始文件与签名不修改。**
- 分区页显示 USER、独立硬件 Boot1/Boot2、USER 内 GPT/MBR 分区及 RPMB 状态。
  `mmcblk1boot0` 对应 Boot1，`mmcblk1boot1` 对应 Boot2；它们不在 USER 的 GPT/MBR 中。
- 文件浏览直接通过 USB3 读取原始块，支持 FAT16、FAT32、常见 ext4。
  点击目录进入；点击普通文件在应用中预览文本/十六进制，最多前 64 KiB；“导出”保存完整文件。
  不依赖 Windows 文件关联，不挂载 Linux 文件系统，不向芯片写入。
- 进入目录后自动收起区域列表，为文件列表留空间；可以展开切换区域。
- 修复日志达到 200 条后仍应跟随新条目自动滚动的问题。

当前基本 eMMC 流程继续包含：识别、健康信息、总线诊断、读写、擦除、FAT32 格式化、
全盘清零、测速、镜像烧录和校验。**UFS 和多 A7A 并发尚未实现。**

## 核验结果与限制

本轮结果：

- 严格 TypeScript 检查通过；23 项测试通过；Webpack 构建和 Windows 打包成功。
- 打包程序的未连接空态、导航、禁用作业、Boot 区显示、ext4 文件浏览通过自动 UI 回归。
- 浅色、深色及 980×680 窗口截图已检查，无页面横向溢出，无 JS 异常。
- 检查了 40 组主题文字/背景对比度，最低 4.81:1；禁用控件不计入正常文字对比度。
- 实机 USB3 读取：根目录 21 项，`/etc` 242 项；内置预览 `/etc/debian_version` 成功，
  内容 `forky/sid\n`；后端完整导出同一文件，10 字节。
- 本轮没有对当前芯片重新做破坏性测速、格式化或烧录；保留其现有 ext4 内容。

文件浏览的边界：

- 不支持 exFAT、NTFS、F2FS、EROFS、加密分区；不支持 ext4 bigalloc、inline_data、
  需要日志恢复或不支持的 incompat 功能。遇到这些情况显示错误，不伪造空目录。
- 符号链接会显示但不跟随，不导出特殊设备文件；目录最多解析 32 MiB，FAT 链有循环与数量保护。
- 原始 Boot 区通常没有文件系统，点“浏览”时会提示原始区域/不支持的文件系统。
- RPMB 需要认证访问，不能当作普通目录浏览；未实现文件写入、删除或 Windows 盘符挂载。
- ext4 解析有结构/范围检查，但不执行 fsck、不重放日志、不验证全部磁盘元数据校验和。
- 目前只交付单设备实例。操作日志仍只保存在内存，不自动写磁盘。

## 0.7.1 厂家识别修正

用户要求 EXT_CSD 放回检测页，已完成，设置页只保留固件和驱动。
新增 `docs/A7A-EMMC-IDENTIFICATION.md`，交付目录有同名副本，展示旧版完整 16 项表及公开手册依据。
旧版只是 MID 硬编码提示，没有完整型号库；0xD6 无条件映射 Foresee 造成当前样本误判。
本版删去 D6 通用映射，只对用户确认的完整 CID `d62d0043303947303051280d85143b29`
显示 HOSIN（宏芯宇）；其他 D6 显示 Unknown，未声称拥有官方宏芯宇注册表。
公开 FORESEE 手册确有 D6 产品，但 Bank/OID/PNM 与当前样本不同，详见对照文档。
OID 改为第三字节，Bank index 为第二字节高六位，检测页分开显示。
中等窗口摘要栏改两行，避免较长厂家名挤压容量/接口/寿命字段。

本轮通过严格类型检查、23 项测试、构建打包和实机只读 UI 检查：
检测页包含17项 EXT_CSD 已解析字段，设置页无寄存器，断开后无残留寄存器，
重新连接显示 HOSIN、Bank 11、OID 00。未更改芯片内容或下位机。
当前 EXT_CSD 显示的是已有解析字段，并非全部512字节逐项定义。
0.7.0 发布提交为 `78b3651`；本轮0.7.1提交以当前分支末尾发布提交为准。
## 当前实机与连接

2026-12-22 本轮读取到：

| 项目 | 值 |
|---|---|
| 厂家/型号 | HOSIN（宏芯宇）C09G00，厂家 ID `0xD6`，Bank 11；用户确认实物样本 |
| CID | `d62d0043303947303051280d85143b29` |
| USER | 250,377,928,704 B，233.18 GiB，489,019,392 × 512 B |
| Boot1/Boot2 | 各 4 MiB，固件报告只读 |
| RPMB | 4 MiB，计数 209 |
| 日期/序列号 | 03/2024，`0x280d8514` |
| 本轮模式 | HS200、8 bit、eMMC 5.1 |
| 分区 | MBR，Linux 分区起始 LBA 61440，大小 8,571,060,224 B，ext4 |
| 固件接口 | 006，protocol 1，维护版本先前为 12 |
| USB | `VID=1D6B` / `PID=0107` |

芯片可被用户更换，上述信息只代表本轮观察。上一轮性能测试在 HS400 下完成，
不能把当时模式填入当前设备数据。

HaloHub 历史稳定标识（本轮未操作 Hub）：

```text
deviceId: HUB-B31FF420781494D938BA6FBC70394835
A7A power: port 2
Serial: UART3 / COM21 / 115200 8N1
```

控制前先 `hub_list`，必要时 `hub_connect`，串口用完 `serial_close`。
板端此前 IP `192.168.3.141`，编译服务器 `192.168.3.60`；USB3 是正常通信通道，
网络仅用于调试，当前固件不保证联网。密码、私钥和 token 不放入文档或 Git。

## 架构与代码地图

```text
React renderer
 -> preload.ts / window.a7a 白名单 IPC
 -> main.ts (窗口、驱动、文件对话框、插拔监听)
 -> service.ts (状态、互斥、范围、操作进度、日志)
 -> usb-device.ts (Bulk 协议、数据传输、取消、恢复)
```

不启动旧 Etcher sidecar，不使用旧 C# helper，不依赖 SSH 传输数据。

| 文件 | 职责 |
|---|---|
| `lib/gui/a7a/App.tsx` / `styles.css` | 检测、作业、设置、共享布局与日志 |
| `PartitionBrowser.tsx` | 区域列表、目录路径、文件预览与导出 |
| `state.ts` | 主进程与 renderer 共用的空状态工厂 |
| `volumes.ts` | 独立硬件区域与 USER 分区的模型，带 CID 的稳定 ID |
| `filesystem.ts` | 受限 ReadAt 数据源；FAT16/32、ext4 只读解析与流式导出 |
| `service.ts` | 识别、诊断、格式化、测速、烧录、文件访问与互斥状态机 |
| `usb-device.ts` | USB 端点、帧协议、读写队列、取消与 reset |
| `protocol.ts` | CID、厂家、日期、EXT_CSD、GPT/MBR、原生 CRC32 |
| `fat32.ts` / `bus-diagnosis.ts` | FAT32 格式元数据；1-bit 降级诊断解释 |
| `api.ts` / `preload.ts` / `main.ts` | 隔离 IPC、参数检查、本机保存对话框 |
| `assets/a7a/` | 独立 PNG/ICO 图标 |
| `scripts/generate-a7a-icon.ps1` | 可复现生成图标，无额外绘图库依赖 |
| `scripts/build-a7a.cjs` / `package-a7a.cjs` | Electron 构建、打包、版本信息与原生模块 |
| `tests/unit/a7a-protocol.test.ts` | 12 项协议/格式化/诊断测试 |
| `tests/unit/a7a-filesystem.test.ts` | 11 项文件读取、预览、损坏数据、Boot 和空状态测试 |

上表未写完整路径的 TS/TSX 文件均在 `lib/gui/a7a/`。
`firmware` 返回值保留固件真实版本；不能把产品重命名理解为自主固件已完成。

## 通信约定与取消缺陷修复

当前沿用 SKUFS 006 现有兼容接口，不能擅自改成历史 A7TP 报文：

- 请求 32 B：`<4sBBHIQQI>`，魔数 `SKUO`；响应 24 B：`<4siIQI>`，魔数 `SKR1`。
- PING/EXEC/READ/WRITE/ERASE/FLUSH/TEST_PUSH；EXEC JSON 上限 4096 B。
- eMMC 目标名 `emmc:mmcblk1:<lowercase CID>`，Boot 区 `emmc:mmcblk1boot0:<CID>` / `boot1`。
- 握手等原始字节用常量保存，产品名称调整不改变固件协议。
- WRITE 使用 flags=1、1 MiB 帧，4 字节长度和载荷合并一次提交；flags=3 曾实测更慢。
- 写取消：发送 `0xFFFFFFFF`，收完固件取消响应，再结束。
- 原始 READ 使用 4 个并发 IN transfer，命令按最多 256 MiB 分段。
  读取取消要静默排空当前段，不能直接关 USB。
- 魔数/request-ID 错位归为 SESSION_ERROR，关闭旧 reader，下次连接尝试一次 USB reset。
- CRC32 用 Node `zlib.crc32`，不能恢复为慢速 JS 逐字节位运算。

0.6.0 的取消可复现固件 `Invalid programmer request` 刷屏和超时；0.6.1 的修复已沿用。
0.6.1 曾验证完整测速、写取消、读取消及取消后刷新，板端 USB3 agent 日志保持 0 B。
但真正的部分 OUT 请求/g_printer 队列残留仍可能需要冷重启，USB reset 不是万能恢复。

## 测速约定与历史实测

- 默认 LBA 0、256 MiB，点击即测，不弹确认框。
- 写测试图案、回读 CRC32 校验、默认擦除测试区。
- 中途取消可能留下测试图案；取消不会自动清理已覆盖范围。
- 平均速度包含固件持久化应答，实时表使用 500 ms 滑动窗口。

0.6.1 在同型号 C09G00、HS400 8-bit 下：写 144.3 MiB/s、读 223.1 MiB/s，
CRC32 `82B78E25` 一致，清理成功。板端 dd 对照：缓冲写+fsync 151 MB/s、
O_DIRECT 写 126 MB/s、冷缓存缓冲读 260 MB/s、direct 读 196 MB/s。
这些是历史配置下的测量，不是当前所有芯片的上限。用户其他设备测到 200+/300+ MB/s，
进一步比较时要统一十进制/二进制单位、缓存、芯片和固件状态。

## 构建、测试和交付

在仓库根执行：

```powershell
node node_modules\typescript\bin\tsc --noEmit --strict --target es2019 `
  --module commonjs --moduleResolution node --jsx react `
  --allowSyntheticDefaultImports --esModuleInterop --types node `
  --lib dom,esnext --skipLibCheck lib/gui/a7a/global.d.ts `
  lib/gui/a7a/main.ts lib/gui/a7a/preload.ts lib/gui/a7a/renderer.tsx `
  tests/unit/a7a-filesystem.test.ts
node -r ts-node/register/transpile-only --test tests\unit\a7a-protocol.test.ts tests\unit\a7a-filesystem.test.ts
node scripts\build-a7a.cjs
$env:A7A_PACKAGE_DIR='out/A7A-Programmer-0.7.1-win32-x64'
node scripts\package-a7a.cjs
```

打包版本号是 0.7.1。`A7A_PACKAGE_DIR` 可避开旧输出目录 app.asar 被占用的问题，
目标必须位于 `out/`；未设置时仍输出 `out/A7A-Programmer-win32-x64`。
不要删除 `out/Etcher-win32-x64`，打包脚本依赖该 Electron 44 基础运行时。
原生 USB prebuild 复制到 `resources/usb`；签名驱动复制到 `resources/driver`；
新图标复制到 `resources/a7a-icon.png`。从 H: 交付目录验收，workspace out 有过 ACL 启动问题。

交付文件：

```text
H:\Linux\Radxa\Cubie\A7A\Programmer\A7A-Codex\A7A-Programmer-0.7.1\A7A Programmer.exe
H:\Linux\Radxa\Cubie\A7A\Programmer\A7A-Codex\A7A-Programmer-Electron-0.7.1-win32-x64.zip
H:\Linux\Radxa\Cubie\A7A\Programmer\A7A-Codex\A7A-Programmer-Electron-SHA256.txt
H:\Linux\Radxa\Cubie\A7A\Programmer\A7A-Codex\A7A-Programmer-Handoff.md
```

SHA-256：

```text
EXE   79D18F06703174659C167DFCD13430DF05EDAAF2DA295627E82A23CA781B1760
ASAR  F3C6ACE9EBE9AB80DC2346980F0F486501B24A2738E6B4E47490521590DD3719
ZIP   66592926CF97AECDBDBDF66B42F39D0F661EF6F26B314E46ABA652CE0F60A06F
```

0.6.1 功能基线提交为 `d5dd2c1`，上次交接为 `f3d2b68`；本轮变更以 0.7.1 发布提交为准。
上述 EXE、ZIP、校验文件和交接手册已同步到 H: 交付目录并核对哈希。
调试实例已正常断开并关闭，已从 H: 启动正式实例，不带远程调试参数。
推送：`git -c http.sslBackend=openssl push origin codex/a7a-electron-emmc`。
Git push、H: 写入通常要提升工具权限；默认 schannel 曾失败。

## 调试与故障恢复

板端日志：

```text
/tmp/skufs-agent-usb3.log
/tmp/skufs-agent.log
/tmp/skufs-usb-watchdog.log
/tmp/messages
/run/skufstools-usb/
```

调试实例可用 `--remote-debugging-port=9222` 和独立 `--user-data-dir`；正式启动不带调试端口。
`.build-tools/` 保存本轮 UI 截图、CDP 回归脚本、只读实机导出测试，均不打入发布包。
其中便携 Python 用于编辑辅助脚本，项目运行/构建不依赖它。

恢复顺序：

1. 确认旧程序空闲，正常断开并退出，避免多个客户端争抢同一 USB 接口。
2. 重启当前版本并连接；SESSION_ERROR 后会尝试 reset。
3. 仍失败时 HaloHub port 2 断电 2 秒，再上电，等待约 12 秒，然后连接。
4. 串口检查日志、dmesg 和运行任务，完成后关闭串口路由。

普通重新扫描仅做 8-bit/200 MHz，不循环尝试低位宽；“1-bit 诊断”才会尝试
12/4/1 MHz/400 kHz 等降级序列，可能短暂 USB 重枚举。
8-bit 失败、1-bit 成功是焊接或信号完整性的线索，不能仅凭软件断定短路；所有模式失败应检查供电/CLK/CMD/DAT0。

## 当前状态与下一步

本轮界面与只读文件访问无已知阻塞；特殊文件系统、文件修改、Windows 盘符挂载均未承诺支持。
后续建议：

1. 收集用户对 0.7.1 布局的反馈，使用不同拆机 eMMC 检查分区/目录兼容性。
2. 对当前不支持的格式逐一决定是否增加成熟库或板端只读服务；不要把不支持显示成空分区。
3. 持久化操作日志，继续改善真实部分 OUT 残留的固件侧恢复。
4. 大镜像及更多芯片做有明确范围授权的读写/取消回归，保留 0.6.1 已修复的帧对齐逻辑。
5. UFS 阶段先核对 A6/MCSI0-MCLK 飞线、DCDC8 与 VCCQ 1.8 V，再接入 UFS 控制和数据面。
6. 多 A7A 并发需按序列号/端口隔离 Service 和 UsbDevice，不能复用当前单例。

避坑：不伪造芯片/UFS 数据，不在取消时直接释放活动端点，不将 flags=3 或理论速度视为更快，
不改动第三方签名驱动内容，不删除 Electron 基础运行时，不把日志/密码/固件提取物打入正式源码交付。
