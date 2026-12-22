# A7A Programmer 项目交接手册

> Last updated: 2026-12-22 15:53 +08:00
> Active workspace: `C:\Users\24443\Documents\ChatGPT\auto_flash\etcher`
> Canonical repo: `https://github.com/Pointer-Fly/etcher.git`
> Active branch: `codex/a7a-electron-emmc`
> Current deliverable: **A7A Programmer 0.6.1**

本文是当前 A7A Windows 上位机的交接入口。仓库里的旧 `handoff/` 文档、外层
`auto_flash/handoff.md` 和 `codex/multi-usb-flash` 分支属于旧 Etcher / A7TP
阶段；当前开发基线是本文对应的 Electron eMMC 上位机。

## 1. 项目目标与当前范围

项目目标是把 A7A（A733 + SKUFS 006 固件）做成类似 MIPITester Plus / SKUFS
的存储芯片编程器：在 Windows 上位机中完成 eMMC / UFS 的识别、健康检查、
读写、格式化、测速、镜像烧录和故障诊断。

当前实际交付范围：

- **eMMC 主流程可用**：识别、CID / EXT_CSD / GPT 解析、USB3 读写、擦除、
  格式化、镜像烧录、回读校验、总线故障诊断、测速与平滑取消。
- **UFS 尚未接入 Electron 数据面**。SKUFS 固件已有 UFS 控制接口，但当前
  Electron 页面只展示 eMMC 真实数据，不填充伪造的 UFS 数据。
- 当前 A7A Electron 是单设备实例；旧 `codex/multi-usb-flash` 分支中的
  多 USB 自动烧录调度尚未并入本分支。

## 2. 当前状态总览

### 2.1 代码与交付状态

- 功能代码基线提交：`d5dd2c1`（`fix: keep SKUFS session aligned after cancel`）。
- 本手册在该提交之后作为独立文档提交；不要用本手册推断功能代码 blob 哈希。
- `codex/a7a-electron-emmc` 已推送到 `origin`，远端仓库为
  `Pointer-Fly/etcher`。
- 工作树在写本手册前为干净状态；未提交的构建产物和临时调试脚本位于
  `.build-tools/`，不属于源码交付。
- 当前版本：**0.6.1**，版本号写在 `scripts/package-a7a.cjs`。

近期提交：

| 提交 | 内容 |
|---|---|
| `d5dd2c1` | 修复测速中被取消后的 SKUFS 会话错位、自动 USB reset 重连 |
| `0478534` | 256 MiB 默认测速、原生 CRC32、实时速度表、移除测速确认框 |
| `c6563ab` | 修正 eMMC 生产日期算法与厂家 ID 表 |
| `2d1294e` | 无芯片重新扫描时保持 USB3 会话稳定 |
| `20360c3` | eMMC 8-bit 失败后的 1-bit 降级诊断 |
| `9b6f780` | 增加格式化、测速、镜像烧录流程 |
| `b1416f6` | 用独立 Electron UI 和 node-usb 重建 A7A 上位机 |

### 2.2 当前实机

截至 2026-12-22 15:53，本机观察到：

- `A7A Programmer 0.6.1` 进程正在从 H: 盘交付目录运行。
- Windows 的 `node-usb` 能枚举到 1 台 SKUFS 设备（`1D6B:0107`）。
- 最近一次识别到的当前测试芯片：

| 项目 | 值 |
|---|---|
| 厂家 / 型号 | Foresee `C09G00` |
| 厂家 ID | `0xD6` |
| 容量 | `233.18 GiB`（489,019,392 × 512 B） |
| CID | `D62D0043303947303051280D85143B29` |
| 生产日期 | `03/2024` |
| 模式 | HS400 · 8 bit |
| EXT_CSD | eMMC 5.1，RPMB 4 MiB，健康 A=10% / B=10% |
| 固件 | SKUFS 006，维护版本 12 |

HaloHub MCP 最近一次会话的稳定标识：

- `deviceId`: `HUB-B31FF420781494D938BA6FBC70394835`
- A7A 供电：`port 2`
- A7A 调试串口：`UART3`，Windows `COM21`，115200 8N1

写手册时 `hub_list` 显示该 Hub `available=true, connected=false`，控制前需先
调用 `hub_connect`。USB 仍能枚举到 A7A，不能仅凭 Hub MCP 未连接判断板子掉电。
不要把 SSH 或登录密码写进文档；需要时向项目所有者获取。

### 2.3 已验证功能

当前 eMMC 基线已实机验证：

- USB3 PING、`info`、`firmware.status`、`power.status`、`emmc.discover`。
- CID / EXT_CSD / GPT / RPMB 信息读取与重新扫描绑定。
- 原始读写、擦除、CRC32 / SHA-256 校验、镜像读取和写入。
- 格式化：快速擦除、全盘清零、MBR + FAT32 单分区。
- Etcher 式镜像烧录与可选 SHA-256 回读校验。
- 8-bit 失败时自动尝试 1-bit 12 / 4 / 1 MHz / 400 kHz 的诊断序列。
- 无芯片或焊接异常时保持布局和 USB3 会话，不自动循环重新扫描。
- 256 MiB 测速、实时速度表和取消后的会话恢复。

历史功能验证有的在不同测试芯片（如 `Y2P032`、ATP）上完成；当前 `C09G00`
芯片最近一次验证覆盖识别、完整 256 MiB 测速、写入取消、读取取消和刷新。

## 3. 架构与代码地图

当前 Electron 进程不启动旧 Etcher sidecar，也不依赖 C# helper；主进程直接
通过 `node-usb` 走 SKUFS Bulk 数据面。

```text
Electron renderer (App.tsx)
  -> preload.ts / window.a7a 白名单 IPC
    -> main.ts (窗口、IPC、驱动安装、USB 插拔监听)
      -> service.ts (状态机、操作编排、进度、日志、范围校验)
        -> skufs-device.ts (USB Bulk 协议与传输)
        -> protocol.ts (CID / EXT_CSD / GPT / CRC32)
        -> fat32.ts (MBR + FAT32 元数据)
        -> bus-diagnosis.ts (1-bit 降级诊断结果)
```

| 文件 | 职责 |
|---|---|
| `lib/gui/a7a/main.ts` | BrowserWindow、IPC handler、破坏性操作确认、驱动安装、插拔监听、主题 |
| `lib/gui/a7a/preload.ts` / `api.ts` | `contextIsolation` 下只暴露 `window.a7a` 白名单接口 |
| `lib/gui/a7a/App.tsx` | 独立 A7A UI：检测、测速、格式化、烧录、工具、分区、寄存器 |
| `lib/gui/a7a/styles.css` | 跟随系统明暗主题的界面样式、速度表、响应式布局 |
| `lib/gui/a7a/service.ts` | `A7aService`：刷新、扫描、诊断、读写、格式化、测速、烧录、取消 |
| `lib/gui/a7a/skufs-device.ts` | PING/EXEC/READ/WRITE/ERASE/FLUSH/TEST_PUSH、Bulk IN/OUT、取消和重连 |
| `lib/gui/a7a/protocol.ts` | CID、EXT_CSD、GPT、MBR 解析、厂家表、原生 zlib CRC32 |
| `lib/gui/a7a/fat32.ts` | 规划并生成可读的 FAT32 MBR / BPB / FSInfo / FAT 元数据 |
| `lib/gui/a7a/bus-diagnosis.ts` | 把位宽/时钟尝试转换成焊接故障或降级诊断 |
| `scripts/build-a7a.cjs` | 用 Electron Forge webpack 配置构建 main 与 renderer |
| `scripts/package-a7a.cjs` | 组装 `out/A7A-Programmer-win32-x64`、asar、驱动和 runner |
| `tests/unit/a7a-protocol.test.ts` | 11 项协议纯函数测试 |

页面导航当前为：**检测、测速、格式化、烧录、工具、分区、寄存器**。
“工具”页对应镜像区间读取、写入、校验、擦除；“分区”页展示 GPT/MBR；
“寄存器”页展示 EXT_CSD 字段。

## 4. SKUFS 006 通信与关键实现约定

### 4.1 传输协议

- USB：`VID=0x1D6B`, `PID=0x0107`，自动选择含 Bulk 端点的接口。
- 请求头 32 字节：`<4sBBHIQQI>`，魔数 `SKUO`；包含版本、命令、flags、
  request_id、offset、length、name_length。
- 响应头 24 字节：`<4siIQI>`，魔数 `SKR1`；包含 status、request_id、
  data_length、message_length。
- 命令：PING、EXEC、READ、WRITE、ERASE、FLUSH、TEST_PUSH；
  控制面 EXEC 使用不超过 4096 B 的 JSON。
- eMMC 目标名：`emmc:mmcblk1:<32位小写CID>`；
  Boot 区为 `emmc:mmcblk1boot0:<CID>` / `boot1`。

固件提取源码参考（不是构建依赖）：

```text
..\.build-tools\skufs-rootfs\usr\local\sbin\skufs-bulk-agent.py
..\.build-tools\skufs-rootfs\usr\local\lib\skufs-security\v1\skufs-bulk-backend.py
```

### 4.2 读写实现约定

- `WRITE` 当前使用 `flags=1` 的批量缓冲路径；固件的 `flags=3` O_DIRECT
  直写在当前 C09G00 上实测更慢（117–137 MiB/s），不要仅根据“direct”名字
  就切回去。
- 写入帧是 4 字节小端长度 + 1 MiB 数据，当前合并为一个 Buffer 一次 Bulk
  提交。帧取消标记为 `0xFFFFFFFF`。
- 写入中取消必须发送取消帧，等待 `SK_LUN_WRITE_CANCELLED` 响应；不能只在
  本地停止发送，否则固件仍在等待帧并污染下一次请求。
- 原始读取不使用 framed 模式，主机保留 4 个并发 Bulk IN transfer。
  每条原始 READ 命令按最多 256 MiB 分段，使取消时能排空当前段并保持对齐。
- 读取中取消不会立刻关闭 USB：`readChunks()` 静默排空当前已提交的段，
  跳过回调和哈希，然后抛出 `CANCELLED`。默认 256 MiB 测速只有一个段。
- 测速写入和读取都使用 Node 原生 `zlib.crc32` 增量计算，禁止改回逐字节
  JS 位运算，后者是旧版约 24 MiB/s 的主要瓶颈。
- `响应魔数不匹配` / `request_id 不匹配` 归类为 `SESSION_ERROR`：服务层
  会关闭旧 reader，下一次 `connect()` 尝试一次 USB bus reset 后重新枚举。
- 固件 `g_printer` 在真正的 OUT 流残留场景下仍可能需要可靠冷重启；USB
  reset 能修复部分残留 IN 流，但不是所有 `g_printer` 队列状态的替代品。

### 4.3 测速定义

- 默认起点：LBA 0（芯片开头）。
- 默认大小：256 MiB。
- 不弹测速确认框；点击即测。
- 写入 + 回读 CRC32 校验 + 可选完成后擦除测试区（默认勾选）。
- 平均速度按包含固件刷盘和应答的端到端时间计算。
- 速度表用 500 ms 滑动窗口显示瞬时速度；测速完成后速度表显示上次读取速度，
  结果卡同时显示写入/读取平均速度。
- 如果中途取消，可能留下部分测试图案；取消不会自动擦除已经覆盖的范围。

## 5. 最近实机结果与性能边界

### 5.1 0.6.1 最终构建

版本 0.6.1，当前 `C09G00`，HS400 8-bit，LBA 0，256 MiB：

| 项目 | 结果 |
|---|---:|
| 完整测速写入 | 144.3 MiB/s（约 151 MB/s） |
| 完整测速读取 | 223.1 MiB/s（约 234 MB/s） |
| CRC32 | `82B78E25`，回读一致 |
| 完成后清理 | 成功 |

0.6.0 同芯片多次运行范围约为写 140–145 MiB/s、读 223–233 MiB/s，取决于
首次写入、闪存后台回收和链路状态。实时速度表通常显示写约 150–155 MiB/s、
读约 224–238 MiB/s。

### 5.2 为什么没有稳定达到 200+ / 300+ MB/s

在同一块 A7A 的 Linux 端直接对同一颗芯片执行 `dd`：

| 路径 | 结果 |
|---|---:|
| 缓冲写 + `fsync` | 151 MB/s（约 144 MiB/s） |
| O_DIRECT 写 | 126 MB/s |
| 冷缓存缓冲读 | 260 MB/s |
| O_DIRECT 读 | 196 MB/s |

上位机写入已达到板端缓冲写上限，读取达到板端冷缓存读取的约 94%（考虑
MiB/s 与 MB/s 换算）。当前瓶颈是芯片/板卡/SKUFS 固件组合，不是上位机
CRC32 或 JS 计算。若其他工具显示 200+/300+，先核对十进制 MB/s、热缓存、
不同芯片/固件状态，不能把理论上限当作当前实机承诺。

### 5.3 取消与恢复回归

0.6.1 打包程序实测：

1. 完整 256 MiB 测速成功，CRC 一致，测试区擦除。
2. 写入约 350 ms 后点击取消：记录“操作已取消”，`connected=true`，
   随后立即刷新成功。
3. 读取超过 8 MiB 后取消：静默排空当前段，记录“操作已取消”，随后刷新成功。
4. 上述取消测试后板端 `/tmp/skufs-agent-usb3.log` 仍为 0 字节，没有
   `Invalid programmer request`。

### 5.4 其他历史实机验证

- 1 MiB 备份 / 写图案 / 回读 SHA-256 / 擦除 / 恢复闭环通过。
- FAT32 格式化产物被 7-Zip 识别为 FAT32-LBA；MBR 类型 0x0C、起始 LBA
  2048、簇 4096 B。
- 1 MiB 镜像端到端烧录与 SHA-256 校验通过。
- 焊接异常模块：8-bit/200 MHz 失败，1-bit/12 MHz 可识别，符合 DAT1–DAT7
  虚焊/连锡/信号完整性故障特征。
- 无芯片时点击普通重新扫描，USB3 连续轮询在线，不重枚举、不刷屏。
- 生产日期 `03/2024` 与板端 Linux sysfs 一致；`0xD6=Foresee`、
  `0x9B=YMTC`。

## 6. 构建、打包与交付

### 6.1 类型检查与单元测试

在 `etcher` 目录执行严格 TypeScript 检查：

```powershell
node node_modules\typescript\bin\tsc --noEmit --strict --target es2019 `
  --module commonjs --moduleResolution node --jsx react `
  --allowSyntheticDefaultImports --esModuleInterop --types node `
  --lib dom,esnext --skipLibCheck `
  lib\gui\a7a\global.d.ts lib\gui\a7a\bus-diagnosis.ts `
  lib\gui\a7a\fat32.ts lib\gui\a7a\main.ts lib\gui\a7a\api.ts `
  lib\gui\a7a\preload.ts lib\gui\a7a\renderer.tsx lib\gui\a7a\App.tsx `
  lib\gui\a7a\protocol.ts lib\gui\a7a\skufs-device.ts lib\gui\a7a\service.ts
```

```powershell
node -r ts-node/register/transpile-only --test tests\unit\a7a-protocol.test.ts
```

最近一次结果：类型检查通过，11 项单元测试全部通过，`git diff --check` 通过。

### 6.2 构建与打包

```powershell
cd C:\Users\24443\Documents\ChatGPT\auto_flash\etcher
node scripts\build-a7a.cjs
node scripts\package-a7a.cjs
```

产物：`out\A7A-Programmer-win32-x64\A7A Programmer.exe`。

打包依赖与注意点：

- `package-a7a.cjs` 以现有 `out/Etcher-win32-x64` 的 Electron 44 运行时为
  基础；清理工作区时不要误删这个基础目录，否则打包脚本找不到 `Etcher.exe`。
- `driver/` 是官方签名驱动，打包到 `resources/driver`。
- `native/usb` 是 `usb@2.12.1` Windows x64 N-API prebuild，打包到
  `resources/usb`；主进程通过 `USB_PREBUILD` /
  `A7A_PROGRAMMER_PREBUILD` 指过去，避免 asar 内原生模块解析失败。
- 打包脚本当前写入版本 **0.6.1**。
- 工作区的 `out` 目录可能受 AppContainer ACL 影响，不保证可直接启动；最终
  验收必须从 H: 盘交付目录运行。

### 6.3 当前交付物

目录：

```text
H:\Linux\Radxa\Cubie\A7A\Programmer\A7A-Codex\A7A-Programmer-0.6.1
H:\Linux\Radxa\Cubie\A7A\Programmer\A7A-Codex\A7A-Programmer-Electron-0.6.1-win32-x64.zip
H:\Linux\Radxa\Cubie\A7A\Programmer\A7A-Codex\A7A-Programmer-Electron-SHA256.txt
```

SHA-256：

```text
A7A Programmer.exe
8BCBD7587083FC24E208802AEA1E9CC63772F0BA4849421878914DDDCD537F9C

resources/app.asar
6618894D7C44B6DFA70147C97966FB34A889DD3D01443A13C6843CD56CB60119

A7A-Programmer-Electron-0.6.1-win32-x64.zip
0FCF2B93EB7A76197F9F6A1C18E1088B943D970BF19194A58CDE1C5A04687A5F
```

H: 盘还有旧的 `A7A-Programmer-0.6.0`；它包含取消后会话错位缺陷，不要再作为
当前版本交付。

### 6.4 Git 提交与推送

当前分支：

```powershell
git -c http.sslBackend=openssl push origin codex/a7a-electron-emmc
```

Windows 上 push 和写 H: 盘通常需要提升权限。默认 schannel 可能失败，使用
`-c http.sslBackend=openssl`。

## 7. 调试与故障恢复手册

### 7.1 查看日志

上位机日志目前保存在 renderer/main 进程内存中，只显示在“操作日志”区域，
不会自动写磁盘文件。需要屏幕内容时可通过 Electron UI 辅助功能树读取；
调试实例可用 `--remote-debugging-port=9222` 和独立 `--user-data-dir`。

板端日志在 `/tmp`（`/var/log -> ../tmp`）：

```text
/tmp/skufs-agent-usb3.log       当前 WinUSB/Bulk 3.0 agent 日志
/tmp/skufs-agent.log            另一个 g_printer/控制 agent
/tmp/skufs-usb-watchdog.log     UDC 重建看门狗日志
/tmp/messages                   内核 + syslog
/run/skufstools-usb/            当前活动操作 marker 目录
```

通过 HaloHub MCP 读取串口：

1. `hub_list` 找到设备；必要时 `hub_connect`。
2. `serial_open(deviceId, route="UART3", baudRate=115200)`（Windows COM21）。
3. `serial_write` 发送 `\n` 确认 `#` 提示符。
4. 查看例如：

```sh
stat -c %s /tmp/skufs-agent-usb3.log; echo END
tail -80 /tmp/skufs-agent-usb3.log
ps w
dmesg | tail -80
```

读完务必 `serial_close`，避免占用 COM21。

### 7.2 常见症状与处理

| 症状 | 原因 | 处理 |
|---|---|---|
| 日志反复 `Invalid programmer request` | 主机/固件 Bulk OUT 流错位，常见于旧版取消或中途断开 | 确认是否旧 0.6.0；换 0.6.1。若队列已污染，HaloHub 断电重启 port 2 |
| `LIBUSB_TRANSFER_TIMED_OUT` / 一直连不上 | 旧 reader 句柄或 `g_printer` 流残留 | 关闭重启客户端；仍失败则断电重启 A7A |
| `响应 request_id 不匹配` / 魔数不匹配 | 上一请求响应串线或残留 IN 数据 | 0.6.1 会关闭 reader 并在下次连接尝试 USB reset；仍失败则冷重启 |
| 无芯片点重新扫描一直刷 | 旧逻辑把 1-bit 诊断当普通扫描，触发 USB 重枚举 | 普通“重新扫描”只做 8-bit/200 MHz；只有明确需要才点“1-bit 诊断” |
| 8-bit 失败但 1-bit 成功 | DAT1–DAT7（尤其 DAT4–DAT7）虚焊、连锡、开路或信号完整性问题 | 使用诊断提示修焊，不把 1-bit 成功当成正常高速结果 |
| 所有位宽失败 | 供电短路、CLK/CMD/DAT0 异常或未插好 | 先查供电/电流与焊点，再冷重启测试 |
| 从 `out` 直接启动失败 | workspace AppContainer ACL | 从 H: 盘 0.6.1 交付目录运行 |
| 写入速度只有 100–150 MiB/s | 当前芯片/板卡/固件的实测持久写上限 | 用板端 dd 对照；不要误开 flags=3，也不要归咎于 CRC |

### 7.3 HaloHub 冷重启流程

1. `hub_list`，确认并连接 `HUB-B31FF420781494D938BA6FBC70394835`。
2. `hub_set_port_power(deviceId, port=2, enabled=false)`。
3. 等待 2 秒。
4. `hub_set_port_power(deviceId, port=2, enabled=true)`。
5. 等待约 12 秒让 U-Boot/Linux/USB3 gadget 枚举。
6. 检查 `node -e` 枚举 `VID_1D6B/PID_0107` 数量为 1，再启动/刷新上位机。

若只是恢复旧客户端状态，先退出旧的 `A7A Programmer` 进程，再启动 0.6.1，
避免旧进程仍占用 WinUSB 接口。

### 7.4 已知网络与开发环境

- 板端 Linux 此前网络地址：`192.168.3.141`（仅在系统启动联网时可用；
  SKUFS 编程器固件不一定启动网络）。
- 编译服务器：`192.168.3.60`（root 账号；密码由项目所有者保管，不写入文档）。
- 旧 `.build-tools/` 保留了 SKUFS 镜像提取、固件源、测试工具、调试脚本和
  多份 Electron profile，可用于对照；不要把它们打进正式交付。

## 8. 当前阻塞、风险与下一步

### 8.1 当前阻塞

当前 eMMC 基线无阻塞；最新 0.6.1 已打包、推送并实机验证。
UFS 不是“差一个页面”，而是需要重新确认硬件供电/参考时钟与下位机数据面。

### 8.2 已知风险

- 真正的 Bulk OUT 残留如进入 `g_printer` 不完整请求循环，单靠 USB reset
  不一定清除；当前可靠兜底是 HaloHub 冷重启。后续可研究固件侧重建 gadget
  或提供受控恢复命令。
- 写/读取消、格式化、烧录都是破坏性操作；测速按要求不弹确认框，但会覆盖
  LBA 范围，取消时可能留下部分测试图案。
- 上位机操作日志不持久化，现场排障应优先读取板端 `/tmp` 日志并尽快保存。
- 没有多 A7A 并发调度；旧多 USB 分支不能直接视为当前 Electron 功能。
- 当前性能结论只对 `C09G00` 及这套 A7A/固件链路成立，换芯片需重新测量。

### 8.3 下一步计划

1. **固化 eMMC 回归基线**：保留 256 MiB 默认测速、完整 CRC/清理、写取消、
   读取消、取消后刷新、无芯片扫描六个用例；每次发布 0.6.x 前在实机跑。
2. **完善恢复机制**：若 USB reset 后仍无法连接，评估固件侧清空 `g_printer`
   队列或主机侧引导 HaloHub 断电；目标是用户无需手工拔插即可恢复。
3. **扩展多芯片兼容性**：对更多拆机 eMMC 测试 HS400/HS200 降速、健康值、
   厂家表、坏块/读写错误、格式化与 Windows 端识别结果。
4. **完善镜像烧录体验**：大镜像流式 SHA-256、进度/速度、取消后的重试提示、
   烧录日志持久化。
5. **UFS 接入**：先确认 A6/MCSI0-MCLK 飞线、DCDC8 与 VCCQ 1.8 V 回读；
   再复用当前 IPC/进度/日志框架接入 `ufs.inspect`、`ufs.descriptor`、
   `ufs.geometry`、`ufs.rpmb_unit`、PWM/HS 切换和 LUN 数据面。
6. **多设备并发（如后续需要）**：为每台 A7A 建独立 `A7aService`/`SkufsDevice`
   实例并按 USB 序列号或端口隔离任务，不能共享当前单例状态。

## 9. 避坑清单

- **不要把 0.6.0 当最新包**：0.6.0 在测速取消后会留下错位数据；当前必须用
  0.6.1。
- **不要只设置本地取消标志**：写入取消要发 `0xFFFFFFFF` 并收取消应答；
  原始读取取消要排空当前段，禁止直接释放仍有 pending transfer 的端点。
- **不要把 `flags=3` 当作更快的直写**：当前实测更慢；改动前先用实机
  对比 256 MiB 端到端写入。
- **不要恢复 JS 逐字节 CRC32**：使用 `zlib.crc32`，否则速度会跌回几十 MiB/s。
- **不要用 300+ MB/s 作为验收承诺**：先核对单位、缓存和芯片；以板端 dd
  与当前 256 MiB 端到端实测为准。
- **不要伪造 UFS 数据**：UFS 数据面未接入前，界面应继续只显示真实 eMMC。
- **不要把普通重新扫描和 1-bit 诊断混在一起**：前者只做 8-bit/200 MHz；
  后者会尝试低速降级并触发 USB 重枚举。
- **不要在旧进程中反复重试**：旧 reader 仍占 WinUSB 时重启客户端；板端
  agent 已污染时先冷重启。
- **不要直接删除 `out/Etcher-win32-x64`**：它是 `package-a7a.cjs` 的 Electron
  运行时基础。
- **不要用 `git push` 默认 schannel**：使用 `-c http.sslBackend=openssl`。
- **不要把密码、私钥、token 写进文档或仓库**。

## 10. 交接检查清单

接手的开发者开始时按顺序确认：

1. 能读出当前分支 `codex/a7a-electron-emmc`、提交 `d5dd2c1` 或其后继。
2. 能运行 TypeScript 检查和 11 项协议单测。
3. 能运行 0.6.1 打包程序并从 H: 盘启动。
4. 能识别 `C09G00 / Foresee / HS400 8-bit`。
5. 能跑通一次 256 MiB 测速，CRC 一致并清理成功。
6. 能分别复现写入取消、读取取消，并在取消后刷新仍保持连接。
7. 会通过 HaloHub MCP 查看 COM21 日志并断电重启 port 2。
8. 明确当前只交付 eMMC；UFS 与多 A7A 并发是后续阶段。
