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
- 单位测试 `tests/unit/a7a-protocol.test.ts` 5 项通过。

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
