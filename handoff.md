# A7A Programmer Electron Handoff

更新：2026-12-21

## 当前实现

- Electron 主进程直接通过 `node-usb` 访问 SKUFS 006 Bulk 设备
  `1D6B:0107`，不依赖 C# helper，也不启动旧 Etcher sidecar。
- `lib/gui/a7a/skufs-device.ts` 实现 PING、JSON EXEC、READ、WRITE、
  ERASE、FLUSH、TEST_PUSH，Bulk IN/OUT 使用独立请求队列并处理 ZLP。
- `lib/gui/a7a/protocol.ts` 解析 CID、512 B EXT_CSD、GPT 和 CRC32。
- `lib/gui/a7a/service.ts` 提供设备刷新、eMMC 重新绑定、镜像读取/写入/
  SHA-256 校验/擦除、RPMB 计数、取消与日志。
- `lib/gui/a7a/main.ts` 负责窗口、IPC、破坏性操作确认、原生文件选择、
  驱动安装、USB3 插拔监听和明暗主题同步。
- renderer 使用 contextIsolation，preload 只暴露 `window.a7a` 白名单 API。
- 新增“测速”：默认从 LBA 0 连续写入 256 MiB、回读 CRC32 校验并可自动擦除
  测试区；不再弹出测速确认框，测速中由速度表实时显示写入/读取瞬时吞吐。
- 测速写入帧与数据合并为一次 USB Bulk 提交，读取保留 4 个并发 Bulk IN
  请求；CRC32 改用 Node 原生 `zlib.crc32`，256 MiB 计算耗时约 48 ms。
- 测速平均吞吐按端到端持久化完成时间计算（含固件应答前的刷盘），速度表用
  500 ms 滑动窗口显示实时速度。
- 新增“格式化”：快速擦除、全盘清零、MBR + FAT32 单分区；FAT32 元数据由
  `lib/gui/a7a/fat32.ts` 生成，7-Zip 已验证识别为 FAT32-LBA。
- 新增 Etcher 式“烧录”：拖入/选择镜像，一键写入 LBA 0，可选 SHA-256 回读校验，
  显示写入速度、耗时和结果。
- 日志改为从旧到新自上而下追加，列表溢出时自动滚动到底部。
- 连接前清理旧 Bulk 响应并对 PING 失败自动重试一次；异常断连不会把旧响应
  错当成下一次应答。

## 界面

- `lib/gui/a7a/App.tsx` 与 `styles.css` 是独立的新界面，不再加载旧 Etcher UI。
- 页面：概览、GPT 分区、镜像操作、EXT_CSD 寄存器。
- 遵循已安装的 Apple design skill：系统字体、系统明暗模式、普通内容层、
  键盘焦点、文字+颜色双重状态表达、固定位置进度条和取消按钮。
- Windows 使用 `titleBarOverlay`，原生窗口按钮颜色与页面主题同步；窗口可缩放。

## 实机闭环

当前 eMMC：`Y2P032`，29.12 GiB，CID
`9b010059325030333200f3122075a977`，EXT_CSD 1.8，RPMB 16 MiB；固件
SKUFS 006 revision 12。

通过打包后的 `A7A Programmer.exe` 实测：

- USB3 PING、info、firmware.status、power.status、emmc.discover。
- CID/EXT_CSD/GPT/RPMB 识别；重新扫描绑定后列出 USER、BOOT1、BOOT2。
- 芯片末尾 1 MiB（LBA 61069312）读取：CRC32 `A738EA1C`。
- 同范围 SHA-256 校验通过。
- 写入 1 MiB 图案：写入 CRC32 `7F458493`，设备回读 SHA-256 与文件一致。
- 擦除后回读 1 MiB 全为 0。
- 写回备份并校验通过，测试区域恢复原状。
- 单位测试 `tests/unit/a7a-protocol.test.ts` 8 项通过。
- 0.2.0 新增功能实测：1 MiB 测速 15.3/16.2 MiB/s、4 MiB 测速
  18.3/20.4 MiB/s，写入与回读 CRC32 一致并自动清理测试区。
- 实机 FAT32 格式化成功：MBR 类型 0x0C、起始 LBA 2048、4096 B 簇、
  卷标 `A7A EMMC`；重启后自动识别为 `MBR · 1`，7-Zip 验证合成镜像可读。
- 1 MiB 镜像端到端烧录并 SHA-256 校验通过；日志按时间自上而下追加，
  限制列表高度后验证自动滚动 `atBottom=true`。
- 连接前会清理残留 Bulk 响应，PING 超时 3 秒并自动重试一次；遇到固件
  g_printer 被异常中止挂死时，需要用 HaloHub 或手动给 A7A 断电重启。
- 新增 eMMC 总线诊断：8-bit/200 MHz 失败后自动尝试 1-bit 12 MHz、4 MHz、
  1 MHz、400 kHz；每次尝试记录配置结果、USB 重置和枚举结果。
- 8-bit 失败而 1-bit 成功时，界面显示“1-bit 降级”诊断，提示检查
  DAT1–DAT7（重点 DAT4–DAT7）的虚焊、连锡、开路或信号完整性问题；
  所有位宽失败时提示检查供电短路及 CLK/CMD/DAT0。
- 异常模块实测：8-bit/200 MHz 报“重新初始化后未识别到芯片”，1-bit/12 MHz
  成功识别 `C09G00 / 233.18 GiB`；模块后续冷启动又曾 8-bit 成功，表现为
  间歇性焊接故障。1-bit 配置期间 SKUFS USB3 会短暂重置，连接层会等待
  重新枚举并继续读取。
- 0.4.0 将普通“重新扫描”和“1-bit 诊断”拆开：重新扫描只尝试一次
  8-bit/200 MHz，不会触发 1-bit 低速配置和 USB3 重置；只有用户明确点击
  “1-bit 诊断”时才运行降级序列。
- 启动和 USB 重连监听不再自动触发重新扫描，消除无芯片时的刷新循环。
  A7A 已连接但无 eMMC 时保留检测工作区、侧栏、日志和页面布局，芯片字段
  显示 `—`；设备摘要显示“未检测到 eMMC / USB3 已连接”。
- 无芯片实测：点击重新扫描后 155 次 USB3 设备轮询全部在线、0 次掉线、
  0 次重枚举，日志仅记录一次“扫描 eMMC · 8-bit”和一次未检测到芯片。
- CID 日期修正：现代 eMMC 的 MDT 字节高 4 位为月份、低 4 位为
  `年份 = 2013 + offset`。C09G00 的 `...3b29` 现解析为 `03/2024`，
  与板端 Linux `/sys/class/block/mmcblk1/device/date` 的 `03/2024` 一致。
- 厂家 ID 补齐：依据 TianoCore EDK2 `mMmcManufacturers` 映射，`0x9B` 为
  YMTC（Y2P032 现显示 `10/2022`），`0xD6` 为 Foresee（C09G00 现显示
  `03/2024`）；同时补充表内 SanDisk、Toshiba、Kingston、KingMax、ATP、
  Foresee、Micron 的其他已列条目。
- 0.6.0 测速实机（C09G00，HS400 8-bit，LBA 0，256 MiB）：端到端写入
  `144.7 MiB/s`、读取 `232.6 MiB/s`，回读 CRC32 `82B78E25` 一致，测试区
  擦除成功。实时速度表约稳定显示写 `155 MiB/s`、读 `224–238 MiB/s`。
- 同板 Linux 直接对照：缓冲写 + `fsync` 为 `151 MB/s`（约 `144 MiB/s`），
  O_DIRECT 写 `126 MB/s`，冷缓存缓冲读 `260 MB/s`，O_DIRECT 读
  `196 MB/s`。固件 `WRITE flags=3` 直写路径实测比缓冲写慢（约
  `117–137 MiB/s`），因此保留 `flags=1` 的批量缓冲写；当前速度已接近
  该芯片与板卡组合的实测上限。
- 修复 0.6.0 在测速写入/读取中点击取消后的 USB 流错位：写入取消现在发送
  SKUFS 协议规定的 `0xFFFFFFFF` 帧并等待 `SK_LUN_WRITE_CANCELLED` 应答；
  原始读取按 256 MiB 分段，取消时只静默排空当前段再抛出取消，不再遗留
  未读完的 Bulk IN 数据。取消后继续刷新/测速不会出现 `request_id` 或魔数
  不匹配。响应魔数/请求号不匹配归类为会话错误并自动关闭旧句柄，下一次
  连接会先尝试 USB bus reset 再重新枚举；实测写取消、读取消后板端
  `/tmp/skufs-agent-usb3.log` 保持 0 字节。

## 构建

```powershell
cd C:\Users\24443\Documents\ChatGPT\auto_flash\etcher
node scripts\build-a7a.cjs
node scripts\package-a7a.cjs
```

`package-a7a.cjs` 以现有 `out/Etcher-win32-x64` 的 Electron 44 运行时为基础，
生成 `out/A7A-Programmer-win32-x64/A7A Programmer.exe`。

- `driver/` 为官方签名驱动，随包进入 `resources/driver`。
- `native/usb` 为 `usb@2.12.1` 的 N-API Windows x64 prebuild；主进程设置
  `USB_PREBUILD`/`A7A_PROGRAMMER_PREBUILD` 指向 `resources/usb`，避免 asar
  内动态原生模块解析失败。
- 旧 `out/Etcher-win32-x64` 不能直接在当前带 AppContainer ACL 的 workspace
  目录运行；交付目录位于 `H:\Linux\Radxa\Cubie\A7A\Programmer\A7A-Codex\Electron`。

## 下一步

1. 保持 eMMC 页面作为稳定基线。
2. 做 UFS 前先确认 DCDC8 改线与 VCCQ 1.8 V 回读；当前先不混入 UFS 假数据。
3. 后续接 UFS 时复用主进程 IPC/进度/日志框架，新增 `ufs.inspect`、
   `ufs.descriptor`、`ufs.geometry`、`ufs.rpmb_unit` 与 LUN 数据面。
