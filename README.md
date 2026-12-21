# Nsight Systems Viewer for Orca and VS Code

Explore NVIDIA Nsight Systems reports in [Orca](https://github.com/stablyai/orca) and VS Code on Windows. The plugin supports local and SSH report analysis, uses installed NVIDIA tools and provides a Chinese UI. It is an independent project.

在 Orca 和 VS Code 中查看 `.nsys-rep`，从 CUDA Kernel 定位到启动它的 Runtime API 和对应的 NVTX 范围。支持按区间统计、识别 GPU 活动空隙和对比两份报告。VS Code 版跟随编辑器主题。

## 一次构建两个安装包

在仓库根目录使用 Node.js 22 或更高版本运行 `npm ci`，再运行 `npm run build`。版本号统一取自 `orca-plugin.json`。构建依赖只用于打包。可用 `npm test` 运行测试。

- **VS Code（Windows x64）** 在扩展面板选择“从 VSIX 安装”，选中 `dist/nsys-viewer-<版本>.vsix`。在可信工作区打开本地 .nsys-rep 或 .nsys-view，或从命令面板运行“Nsight Systems: 打开报告”。支持双击 Remote - SSH 文件树中的报告。
- **Orca** 将 `dist/nsys-viewer-<版本>-orca.zip` 解压到独立目录，在解压目录内运行 `orca plugin install . --json`，按照提示审核权限。
- 两端本地解析都需要下文所述的完整 NVIDIA Nsight Systems 安装。

## VS Code Remote - SSH

在 VS Code 本机端安装 VSIX，连接 Remote - SSH 后，在可信工作区的资源管理器里双击 .nsys-rep 即可加载。插件通过当前连接将完整报告复制到 Windows 临时目录，校验后用本机 Nsight Systems 解析，关闭标签页后清理临时副本。请预留报告和 SQLite 缓存所需的磁盘空间。若报告不能下载，请勿双击，改用命令面板打开插件，点 SSH 并选择「远端解析」，该模式使用独立的本机 OpenSSH。

## 从源码安装 Orca 版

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

## SSH Remote（Windows → Linux）

在 Orca 里打开已连接的 SSH 工作区，双击文件树中的 `.nsys-rep`。小报告直接在原标签中本地解析。前台辅助程序只在出现超限提示时接管，用当前工作区和主机列表核对路径。若桌面端仅报告本机工作区，则要求只有一台已连接 SSH 主机，且同名配对环境的工作区包含该路径。也可按 **Ctrl + Alt + N**。Orca 可能先显示超限消息，再切换到本地共享预览标签或该标签所在的工作区。无法确认主机时需手动选择，插件不会猜测主机。未超限且已由宿主交付完整内容的文件可直接本地解析。

在预览顶部点 **SSH**，从本机 `~/.ssh/config` 选择主机并填写 Linux 绝对路径，或输入 `ssh://主机别名/路径/报告.nsys-rep`。保留路径里的原始空格。可在双报告对比的 B 输入框使用同样的地址。

- **SSH 自动**　大于 64 MiB 优先远端解析，其余走下载。远端缺少工具、空间不足或导出失败时可能回退到本地，完整报告将写入本机。要求原文件留在服务器时请明确选「远端解析」。
- **下载到本地解析**　通过 Windows OpenSSH 流式读取，临时文件校验大小及远端元数据后才发布到本机缓存。需要 Linux GNU stat、cat 和本机 NVIDIA 工具。
- **远端解析**　通过 SSH 运行临时 Python 进程，使用远端 nsys 导出 SQLite 并按视口查询，全程不监听网络端口。需要 Python 3.9+、SQLite 3.35+、fcntl 和兼容的 nsys。优先使用 PATH 和常见 CUDA 安装目录中版本较新的 nsys。导出前检查可用空间，建议至少保留报告大小的六倍再加 1 GiB。远端缓存位于 `~/.cache/orca-nsys/v1`。本机保留主机名、路径、时间线元数据和统计摘要。
- **连接**　使用 Windows OpenSSH 独立连接，不复用 Orca 的密码或会话。需要 SSH config 中明确的 Host 别名与 Orca SSH 主机名称一致，已验证主机密钥且可非交互登录。仅信任自己的主机和报告。空闲后关闭查询通道，后续按需重连。取消按钮停止进行中的 SSH 任务，不移除已经完成的缓存。
- **缓存**　以主机别名、路径、设备、inode、大小、mtime 和 ctime 区分版本。下载缓存位于 `%LOCALAPPDATA%\OrcaNsys\v3\ssh-downloads`。本机及远端缓存不会自动清理，旧报告删除后缓存仍可能占用磁盘空间。

## 打开报告

**自动预览（默认开启）**　在前台 Orca 文件树双击本机 .nsys-rep。超过 64 MiB 时可能短暂显示文件过大，随后自动切换到共用时间线。单击打开或切回超限标签也能触发。点击状态栏 **NSYS · 自动** 可暂停，点击 **NSYS · 关** 恢复，选择保存在缓存目录。关闭预览退回原报告时暂停该次跳转，可用快捷键重新打开。

插件通过状态栏启动本机辅助进程，使用 Windows 自带的 .NET Framework 4.x 编译器和 UI Automation。在 Orca 位于前台时监听编辑器标题变化，辅以定时检查。发现报告路径再匹配中英文超限提示。仅将匹配的路径交给插件，不截屏、不读取剪贴板。暂停或退出插件会停止辅助进程。界面语言、布局、系统策略或 Orca 更新可能影响识别。仅打开可信的本地报告。

**时间线导航**　W / S 围绕指针缩放，A / D 左右平移，F 聚焦已选事件，0 返回全程。按 / 搜索，Enter 和 Shift + Enter 前后定位。按 ? 查看快捷键。顶部总览可以拖动窗口或边界，也可以在外部拖出新区间。通过「轨道」筛选显示的轨道，筛选不影响全体 Kernel 的统计。拖动分析面板上边缘可调整高度，右侧箭头可收起。右上角可切换明暗主题。

**查看微小 Kernel**　时间线只在宽度足够时显示完整名称和耗时。指针停在窄条上会显示局部放大图、相邻调用名称及耗时。在同一行的空隙中，指针会吸附到 5 像素以内的窄条。在密度图上悬停显示附近样本后，单击即可选中该调用。

**选中统计**　时间线上方显示当前区间内该 CUDA 符号的调用次数、总耗时、平均耗时和耗时占比。按开始时间落在区间内（含左端、不含右端）的调用累加完整耗时，分母为所有 GPU 和流上的 Kernel 累计耗时。并行调用分别计入。

**高亮同类调用**　单击时间线上的 Kernel，所有轨道上相同 CUDA 符号的调用会同时高亮，其他 Kernel 淡化。缩小到密度图后，高亮柱表示匹配调用的开始时间分布。按 Esc、点击空白处或工具栏的 × 可取消高亮。

**识别 Kernel**　悬停总览查看附近的调用。放大后点击「可见 Kernel」中的名称，可定位到当前视野内该符号耗时最长的调用。在详情中展开「完整 CUDA 符号」查看模板参数。精度标签根据符号推断。

**手动打开大报告**　在 Orca 工作区文件树中单击本机 .nsys-rep，按 **Ctrl + Alt + N**。即使显示 64 MB 限制也可以按。也可以运行命令 **Nsight Systems · 打开当前报告**。快捷键只在触发时通过 Orca CLI 查询 Orca 窗口中含 .nsys-rep 的无障碍文本，匹配活动编辑器路径和标签名。无需复制，不读取剪贴板，不截图。仅高亮而未切换到对应编辑器时，请先单击报告。多窗口或无法确定路径时请使用三色时间线入口。

自动预览和快捷键使用本机 Orca CLI 打开或复用缓存目录中的 `Nsight Systems.nsys-timeline`，标签文件只含随机标识。若当前工作区不包含缓存目录，Orca 可能切换到包含它的工作区或打开文件夹工作区。重启后可再次单击报告并使用快捷键。

### 其他打开方式

1. 从 Orca 文件树打开 `.nsys-rep`，编辑器会自动加载时间线。插件不提供右侧面板。
2. 大报告在 Orca 标签栏点击 **＋ → 打开 Nsight Systems 报告**（三色时间线图标），直接选择本地 `.nsys-rep`。Orca 会自动创建一个空的 `untitled.nsys-timeline` 标签文件。可反复打开同一个标签文件，点击 **打开报告** 切换报告，或通过 **路径** 粘贴绝对路径并按 Enter。无需创建 `.nsys-view`。
3. Orca 1.4.316 在向二进制编辑器交付文件前执行 64 MiB 限制。文件树双击受此限制。大报告入口由本地 worker 流式计算缓存键，调用 NVIDIA 工具导出 SQLite，按时间区间查询。标签文件不保存报告内容或路径。旧版 `.nsys-view` 仍需核对路径后加载。

## 分析流程

| 场景 | 操作 |
| --- | --- |
| 查看一次调用 | 滚轮优先上下滚动轨道，轨道全部可见时左右平移时间线。Ctrl + 滚轮缩放、拖动平移、双击聚焦。单击 Kernel 查看 Grid、Block、寄存器、共享内存和 Stream 等信息。 |
| 追踪 CPU 与 GPU 的关系 | 详情按钮可跳到同一进程、相同 correlation ID 的 CUDA Runtime API。NVTX 关联取该 API 开始时同一线程上的范围。 |
| 分析一段迭代 | 点击 **框选** 后拖动，或按住 Shift 拖动。按名称、Grid 和 Block 或 Stream 分组，点击统计行定位最慢事件。 |
| 查看空隙 | **GPU 空隙** 按设备合并各流记录的 Kernel、Memcpy、Memset 时间区间。点击行显示黄色标记。未记录活动不能单独证明硬件空闲。 |
| 比较两次采集 | **双报告对比** 中当前报告为 A，另选 B。每格从上到下为 A、B。差值为 B 减 A，按累计时长变化绝对值排序。先核对负载和调用次数。 |

区间统计计入开始时间位于左闭右开选区内的完整调用，并行或嵌套事件分别计时。P50 和 P99 采用最近秩。表格最多显示 100 组。双报告默认使用完整报告，默认不归一化。密集区域显示启动事件密度，放大后显示单次事件。

## 性能分析与双报告对比

在底部「性能分析」切换分析类型，图表跟随可见区间。点击表格可定位对应事件。首次全程查询可能需要数秒。

- **发射延迟**　按进程和 correlation ID 匹配 Runtime API。排队时间为 GPU 开始减 API 结束，负值记零。端到端从 API 开始算到二者都结束，三阶段可能重叠。选中 Kernel 后点击「查看发射链」可同时显示发射与执行。排队长不代表 GPU 空闲。
- **GPU 活动与并行度**　合并各 GPU 上 Kernel、Memcpy 与 Memset，裁剪越界部分。平均并发为累计 Kernel 时长除以窗口长度。空隙仅表示未记录上述活动。以拷贝覆盖时长为分母计算算拷重叠率，小于 5 µs 的计数按开始时间归属。
- **内存传输、同步等待**　按方向统计字节、耗时、带宽和小拷贝。Sync 轨道可跳转到 API，在记录支持时关联 CUDA Event 来源。Stream wait 代表流依赖。同步表只对最长的前 20 条回看 10 ms 内的活动空隙。
- **NVTX GPU 投影**　将同线程范围内完整发起的 Runtime 调用关联到 GPU 操作。每页最多 2,000 个含 API 的范围，模块汇总按本页计算。双轨图显示其中前 250 个有投影的范围，首末操作的跨度与累计执行时间分开显示。嵌套范围会重复包含子范围。也可以点击单个 NVTX 查看其投影。
- **硬件与调度**　GPU 曲线使用 GPU_METRICS 采样，支持切到单次选中事件。CPU 运行片段要求 SCHED_EVENTS 中成对的调入、调出记录。CUDA Graph 按节点统计带 graphId 的 Kernel，不推断未采集的拓扑或计数器。
- **双报告对比**　选择 B 并加载。全程模式各自按比例显示，切到「同步可见区间」可联动缩放。可用两边共同的 NVTX 名称子串和第几次出现对齐，否则按各自起点。最多显示 200 组，点击筛选新增、消失或耗时增加。按当前比较范围分别填入 Token、请求或 Batch 数量，可对累计耗时与次数归一化。均值和分位数始终按单次调用计算。比较前请核对负载、窗口和采样条件。

## 性能与缓存

[0.7.0 与 0.8.0 的本机对照测试](PERFORMANCE.md) 包含两份大报告的原始样本。

- 本地路径的首次读取按内容计算 SHA-256。后续读取先检查设备、文件标识、大小和纳秒级时间戳。文件变化或缓存引用损坏时重新校验。
- SQLite 只读连接按视口、预取和分析任务分开。每个线程最多保留两个数据库，空闲后释放。每份报告缓存最近 64 个轨道区间，视口稳定 280 毫秒后优先预取移动方向的相邻区间。
- 全程使用已有概览。后台为高密度轨道建立 32,768 段的累计计数索引，每条约 256 KiB。中间尺度按可见区间聚合为 128 或 256 柱，继续放大后显示 512 柱或事件明细。新增 .ref 与 .lod1-* 文件均可随缓存清除。

## 本地数据

首次读取通过 `nsys export` 生成 SQLite，并建立索引。缓存按源文件内容的 SHA-256 区分，存放于 `%USERPROFILE%\AppData\Local\OrcaNsys\v3`。大报告可能需要数倍于原文件的磁盘空间。缓存包含性能数据，不会自动过期。需要释放空间时，完全退出 Orca 后可移除该目录中不再需要的缓存。下次加载会重新生成。

插件本身不上传报告。通过二进制编辑器打开时，插件可能在系统临时目录创建报告副本。文件选择器使用 Windows PowerShell 和 Windows Forms。

## 开发与验证

```powershell
orca plugin check . --json
node --test tests/*.test.mjs
```

测试需要支持 `node:sqlite` 的 Node.js（建议 24 或更新版本），使用内存中的合成事件和临时标签文件。查询优先使用工作线程内的 node:sqlite。首次创建索引和兼容模式使用 NVIDIA 附带的 SQLite 命令行工具。

- `src/auto.mjs` 和 `src/watcher.mjs` 负责状态栏开关与前台窗口检测。
- `src/shortcut.mjs` 负责快捷键、当前报告路径识别和预览标签复用。
- `src/main.mjs` 负责文件选择、报告导出、缓存和 Orca 消息处理。
- `src/trace.mjs` 负责索引、可见区间查询、事件搜索和详情。
- `src/analysis.mjs` 负责统计、关联、空隙和报告差异。
- `src/editor.html`、`src/timeline.js` 提供时间线预览。

当前仅支持本地 Windows 路径及上述事件类型。跨版本导出格式差异可能影响可用字段。
