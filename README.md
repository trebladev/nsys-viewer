# Nsight Systems Viewer for Orca

Explore NVIDIA Nsight Systems reports inside [Orca](https://github.com/stablyai/orca) on Windows. The plugin runs locally, uses the installed NVIDIA tools and provides a Chinese UI. It is an independent project.

在 Orca 编辑器里查看 `.nsys-rep`，从 CUDA Kernel 定位到启动它的 Runtime API 和对应的 NVTX 范围。支持按区间统计、识别 GPU 活动空隙和对比两份报告。

## 安装

- Windows x64，Orca 桌面版 1.4.291 或更高版本，终端能运行 `orca`。
- 完整安装 NVIDIA Nsight Systems。已在 2026.2.1 上验证。插件在 `%ProgramFiles%\NVIDIA Corporation\Nsight Systems <版本>` 下查找 `nsys.exe`、`sqlite3.exe` 和 `nsys-ui.exe`。
- 无需构建，也不需要安装 npm 依赖。

```powershell
git clone https://github.com/trebladev/nsys-viewer.git
cd nsys-viewer
orca plugin inspect . --json
orca plugin install . --json
```

首次安装会要求授权。检查本地源码和 Orca 列出的权限，确认信任后运行返回的 `error.data.command`。插件的 `trusted-worker` 以当前用户身份运行，可访问本机文件并启动进程。只打开可信报告和入口文件。

## 打开报告

1. 小报告可以从 Orca 文件树直接打开。在测试环境中，自定义编辑器的文件上限为 64 MiB。
2. 大报告在右侧 **Nsight Systems** 面板中选择，点击 **保存时间线入口**，把生成的 `.nsys-view` 保存到当前项目。在 Orca 中打开入口，核对路径后点击 **加载时间线**。
3. 在已有时间线中也可以粘贴本机绝对路径并按 Enter。侧栏的 **分析报告** 提供快速摘要。完整原生视图可通过 **在 NVIDIA 中打开** 访问。

入口文件只记录原始报告的本机路径。移动报告后需要重新保存入口。请勿公开入口、原始报告、导出数据库或缓存。

## 分析流程

| 场景 | 操作 |
| --- | --- |
| 查看一次调用 | 滚轮缩放、拖动平移、双击聚焦。单击 Kernel 查看 Grid、Block、寄存器、共享内存和 Stream 等信息。 |
| 追踪 CPU 与 GPU 的关系 | 详情按钮可跳到同一进程、相同 correlation ID 的 CUDA Runtime API。NVTX 关联取该 API 开始时同一线程上的范围。 |
| 分析一段迭代 | 点击 **框选** 后拖动，或按住 Shift 拖动。按名称、Grid 和 Block 或 Stream 分组，点击统计行定位最慢事件。 |
| 查看空隙 | **GPU 空隙** 按设备合并各流记录的 Kernel、Memcpy、Memset 时间区间。点击行显示黄色标记。未记录活动不能单独证明硬件空闲。 |
| 比较两次采集 | **双报告对比** 中当前报告为 A，另选 B。每格从上到下为 A、B。差值为 B 减 A，按累计时长变化绝对值排序。先核对负载和调用次数。 |

区间统计计入开始时间位于左闭右开选区内的完整调用，并行或嵌套事件分别计时。P50 和 P99 采用最近秩。表格最多显示 100 组。对比使用完整报告，未按请求数归一化。密集区域显示启动事件密度，放大后显示单次事件。

## 本地数据

首次读取通过 `nsys export` 生成 SQLite，并建立索引。缓存按源文件内容的 SHA-256 区分，存放于 `%USERPROFILE%\AppData\Local\OrcaNsys\v3`。大报告可能需要数倍于原文件的磁盘空间。缓存包含性能数据，不会自动过期。需要释放空间时，完全退出 Orca 后可移除该目录中不再需要的缓存。下次加载会重新生成。

插件本身不上传报告。通过二进制编辑器打开时，插件可能在系统临时目录创建报告副本。文件选择器使用 Windows PowerShell 和 Windows Forms。

## 开发与验证

```powershell
orca plugin check . --json
node --test tests/analysis.test.mjs
```

测试需要支持 `node:sqlite` 的 Node.js（建议 24 或更新版本），仅使用内存中的合成事件。插件运行时使用 NVIDIA 附带的 SQLite 命令行工具。

- `src/main.mjs` 负责文件选择、报告导出、缓存和 Orca 消息处理。
- `src/trace.mjs` 负责索引、可见区间查询、事件搜索和详情。
- `src/analysis.mjs` 负责统计、关联、空隙和报告差异。
- `src/editor.html`、`src/timeline.js` 提供时间线，`src/view.html`、`src/view.js` 提供侧栏。

当前仅支持本地 Windows 路径及上述事件类型。跨版本导出格式差异可能影响可用字段。
