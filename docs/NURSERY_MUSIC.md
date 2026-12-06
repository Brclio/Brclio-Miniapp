# 育儿栏目音乐接入

2026-10-24：`0.1.5` 加入登录后的儿歌收藏同步，以及账号密码登录后的微信一键绑定；新旧客户端同步能力保持兼容。发布版 `npm run build`、`npm test`（481/481）和 `npm run check:release` 均通过。GitHub、Pages、线上联调与微信开发版上传结果见 [SONG_SYNC_RELEASE.md](SONG_SYNC_RELEASE.md)，微信审核及正式发布分别记录。

## 0.1.25 视频切回音频与单击切歌（2026-12-06）

同一首 Super Simple Songs 从视频切回「听音频」时，微信后台音频管理器直接从视频当前进度播放独立 M4A。音轨从同作品的兼容视频无损提取，索引放在文件头。再次切回时，如果原生管理器仍持有这首歌的 M4A，就在已加载的音源上定位并继续播放。遇到错误或原生时钟持续不动时，播放器会从同一进度尝试原音源。列表切歌时也会忽略上一首迟到的回调，加载期间可以取消播放。

音轨由 `scripts/prepare-nursery-handoff-audio.py` 生成。它核对视频 SHA-256、音频包和时间戳，将 431 个 M4A 切成 1 MiB 分段，并生成 `web/nursery-soundtrack-sizes.json`。媒体发布目录为 `artifacts/nursery-handoff-audio-v1/edge`，对应 Pages 媒体分支 `nursery-soundtracks-v1`。微信从 `pocket.bornforthis.cn/nursery-soundtracks/v1/<work_id>.m4a` 请求音轨，服务只读取所需字节区间涉及的分段。

## 0.1.24 课堂版同步歌词（2026-12-05）

《Ten in the Bed (with six!)》收录 45 条同步歌词和口令，《Walking, Walking》收录 42 条。音频和视频共用校准后的时间轴，支持中文、中英对照和纯英文。两首均已补齐原有缺段，包括倒数到两人的唱段、第二轮游泳和加速前的课堂跟喊。[已核对的录音时间轴](https://github.com/Brclio/Brclio/releases/tag/v0.2.27)

## 0.1.22 音频续播修复（2026-12-05）

正式环境复测中，《10 Apples On My Head》从视频切回音频后，后台音频管理器连续 90.56 秒停在目标位置 24.488237 秒，未报告错误。此补丁在续播和拖动后继续检查实际音频时钟，直到时间向前推进。若原音轨在目标位置停住 8 秒，播放器保留当前位置改用同曲 AAC。本次会话中，只有实际走时成功的兼容声轨才会在下次切回同曲音频时复用。媒体清单、分段资源和页面布局沿用已验证的 0.1.21。

### 0.1.22 发布验收

- [GitHub Release v0.1.22](https://github.com/Brclio/Brclio-Miniapp/releases/tag/v0.1.22) 对应源码 `73247eb`，已推送到 main。正式域名报告版本 0.1.22，Cloudflare 部署为 [003577be](https://003577be.brclio-miniapp-wechat.pages.dev)。
- 739 项自动化测试、154 项发布检查通过。微信官方 CLI 预览和开发版上传成功，总包 12,986,048 字节、主包 1,591,518 字节，各分包预览与上传大小一致。上传前后核对了 532 份工程文件。管理员可在公众平台开发版本中选择 **0.1.22** 提交审核。
- 在 0.1.22 正式域名逐项回读 431 个兼容 MP4 的首尾区间，862 次均与对应成品一致。22 份 HLS 清单全文、2,337 个分片的非零偏移字节区间也全部吻合，7 次连接重试后恢复。门户与三个网页项目正常打开，88 张曲库图片与发布文件逐字节一致。
- 微信开发者工具在正式媒体域名上自然复测，《10 Apples On My Head》在视频 21.31 秒时切回音频，后台时钟继续走到 24.95 秒。在另一次独立故障复现中，只让原 WebM 停在 32.434573 秒，8.011 秒后播放器改用同曲 AAC，真实后台音频时钟继续到 37.09 秒，暂停、回拖和继续也通过。4K 样本《I'm Going On A Trip》从音频进入 HLS、向前和向后拖动、再返回原音频后继续播放。
- 375 像素宽的微信模拟器中，专辑位于播放器下方，刷新按钮在专辑标题右侧。实际切换三种歌词语言，全库搜索和跨专辑收藏切歌均通过。macOS 微信消费者端当时要求重新登录，本轮未取得 iOS 或 Android 实体手机的播放回执。

## 0.1.21 微信播放兼容

新客户端仍使用精选清单中每首歌的 `playback_url` 打开音频和视频。个别原始 MP4 的索引在文件末尾，音轨和画面数据相隔数十 MB。例如《I'm Going On A Trip》的原件约 90 MB，在微信开发者工具里等待 270 秒仍然没有首帧。单次 HTTP 206 只能确认字节可取，无法确认微信已出画。[官方配对清单](https://media.bornforthis.cn/tracks.json)

微信兼容文件由同一作品的原件生成。MP4 使用 H.264、AAC、音画交错和文件头索引，最长边限制为 1280×720，低分辨率源片按原尺寸处理。首次缓冲、解码或定位出错时，播放器可保留歌曲、时间与歌词位置，改读正式站点提供的兼容文件。后台音频可使用同曲 AAC 声轨。22 个大视频另将同一兼容版以每段约 6 秒的 HLS 提供，在视频模式先尝试分段续播。HLS 临时等待缓冲时保留播放位置。原版图片与歌词文件独立于媒体传输。

`scripts/prepare-nursery-compatible.py` 从本机精选清单和原件生成兼容资源，处理前核对原文件大小及 SHA-256，处理后验证首帧可解码、编码格式、声画时长、索引位置、数据交错与采样音轨。中断后可按验证记录续跑。成品 MP4 按 `<work_id>.mp4` 命名，存放在媒体专用仓库的独立 Release 中。正式网站以 `web/nursery-compatible-files.json` 固定可用作品与完整字节数，支持从同一作品中读取指定字节区间。[微信兼容媒体](https://github.com/BrclioData/brclio-sss-singles-431/releases/tag/wechat-playback-v1)

431 个兼容 MP4 总计 7,771,303,746 字节，约 20.87 小时。逐个核对 GitHub 发布资产与本地成品的字节数和 SHA-256，重新读取所有文件验证音视频编码、尺寸与时长。另对 22 份 HLS 清单、2,337 个分片逐项检查，分片时长、起始关键帧及音画内容均与对应的兼容 MP4 相符。[兼容文件与校验值](https://github.com/BrclioData/brclio-sss-singles-431/releases/download/wechat-playback-v1/wechat-playback.json)

在启用域名校验的微信开发者工具中，用同一部《I'm Going On A Trip》对照原始 MP4、兼容 MP4 和分段版本。通过播放器正常点击，音频在 17.107 秒切换，原视频等待后自动换到分段版本，第一条视频时钟为 17.185 秒。首次切片遇到临时缓冲，保留节点后继续播放到 39 秒。向前拖到 60 秒、向后拖到 12 秒均实际续播。首次点击至视频时钟推进的一次测量为 15.71 秒，受到网络和缓存状态影响。

### 0.1.21 发布验收（2026-12-05）

- GitHub 已发布 v0.1.21。正式站点部署 `da82e01d` 返回版本 0.1.21，实时精选配对目录与指定源一致；兼容旧版的两份目录各 431 条。门户、三个网页项目和 88 张播放器图片通过生产复验。[GitHub Release](https://github.com/Brclio/Brclio-Miniapp/releases/tag/v0.1.21) · [正式站点](https://pocket.bornforthis.cn/) · [固定部署](https://da82e01d.brclio-miniapp-wechat.pages.dev)
- 734 项自动化测试和 154 项发布检查通过。微信官方 CLI 预览、开发版上传成功，所有分包大小相同。总包 12,985,470 字节，主包 1,590,940 字节，育儿分包 1,804,049 字节。上传前后复验 532 份原生工程输入，标签源码与上传快照的原生文件一致。公众平台正式审核由管理员提交。
- 微信开发者工具使用上传包同源代码、正式域名并开启域名校验复测。《I'm Going On A Trip》在 13.340 秒切到视频，自动换到同曲 HLS 后第一帧为 13.540 秒，从点击到首帧用时 12.256 秒。向前拖到 60 秒及向后拖到 12 秒后均继续走时。切回音频后后台时钟从约 18 秒走到 21.79 秒。Mac 微信消费者客户端当时提示重新登录，iOS/Android 真机未覆盖。
- 原专辑 47 个 MP3 共 233,538,323 字节，逐首完整下载并对照固定来源 SHA-256。新包全部 19 份 WXML、20 份 WXSS 和 88 张儿歌图片与 0.1.19 相同。两张精选专辑仅显示单曲，因此只保留「全部」与「已收藏」筛选。
- 正式 pocket 域名上的 431 个兼容 MP4 各核验首尾两个区间，共 862 次，全部与本地对应字节一致。22 份 HLS 清单和 2,337 个分片也完成逐项线上比对，8 次连接异常重试后恢复。
- 另在《10 Apples On My Head》复现音频原件静止在 24.488237 秒的情况，播放器等待超过 90 秒。微信当次未返回错误码。后续补丁检查恢复位置后的真实走时。

## 0.1.20 精选单曲换源（2026-12-04）

「童谣点唱机」保留 47 首原版儿歌。「唱游电台」与「跟唱小剧场」采用同一份精选配对清单，各有 431 首单曲。播放器按作品 ID 读取原文件的 `playback_url`，已收藏的单曲、音视频切换和歌词定位沿用原作品 ID。旧版 308 部合集移出曲库。[配对清单](https://media.bornforthis.cn/tracks.json) · [音频清单](https://media.bornforthis.cn/singles-audio.json) · [视频清单](https://media.bornforthis.cn/singles-video.json)

首屏使用随包精选清单。刷新时优先读取正式网站的 `/api/nursery/tracks.json`，必要时直接读取上游。完整校验 431 个作品及其配对地址后再替换两张专辑，旧版曲库缓存独立存放。网站继续提供旧版可识别的两份目录，旧版通过已登记的 pocket 域名播放对应原件。

862 个播放入口都位于 `media.bornforthis.cn/originals/`。427 首音频为 WebM/Opus，4 首为 M4A/AAC。431 个视频均为 MP4，其中 409 个由媒体域名直接返回，22 个大文件经 GitHub Release 分发。正式网站的同域媒体接口可代为读取同一原件并转发字节区间。

四个 SSS 歌词分包现含 16,049 组双语时间条，47 首中文歌共 1,339 条。每个配对 ID 共用封面与歌词时间轴。两首课堂录音的部分段落仍显示覆盖提示。逐首核验了每对原件的 SHA-256 与三个有声采样点。

### 0.1.20 线上核查

- 正式网站部署 `ab200c9f` 已生效。线上配对目录与指定数据源逐项相同，两个旧版目录各 431 条。正式门户、三个网页项目均返回 200，88 张线上播放器图片与构建产物逐字节一致。[正式站点](https://pocket.bornforthis.cn/) · [部署快照](https://ab200c9f.brclio-miniapp-wechat.pages.dev)
- 862 个上游文件分别核对了首尾字节区间，1,724 次读取均符合对应原件。4 份 M4A、427 份 WebM、409 份静态 MP4 和 22 份经 GitHub Release 分发的 MP4 均匹配清单。正式域名的 862 个转发端点另逐项抽取非零偏移的 1 KiB，与原件逐字节一致；两次 TLS 握手在重试后成功。媒体入口的公共 DNS 已验证，旧版用到的 4、14、59 号域名返回 NXDOMAIN。
- 0.1.19 原样包在微信开发者工具中刷新到 47／431／431。实际点击播放后，音频定位到 8 秒、切到视频、拖至 15 秒、切回后台音频均继续走时。0.1.20 原包用指定直链实测，同曲从 13.26 秒的音频切到 13.43 秒的视频首帧，再次拖动和切回音频均可续播。
- 375 像素宽的微信模拟器实测播放器位于专辑上方，刷新按钮位于「专辑」标题右侧。紧凑歌词、展开歌词及三种语言选择均正常。上传快照的 19 份 WXML、20 份 WXSS 和 88 张播放器图片与 0.1.19 字节相同。
- 713 项测试和 151 项发布检查通过。微信官方预览和开发版上传成功。总包 12,983,527 字节，主包 1,588,997 字节，育儿分包 1,804,049 字节。预览和上传各分包大小一致，上传前后核对 531 个原生工程文件。源码已推送 GitHub，微信公众平台审核由管理员另行提交。[上传版本源码](https://github.com/Brclio/Brclio-Miniapp/commit/ca34f8c0c86bc6c243c594a619d6af1aa40ba46f)

## 0.1.19 三专辑播放器（2026-12-04）

原生播放器在首屏显示当前曲目、单句歌词和播放控制。播放器下方的三张专辑分别是「童谣点唱机」「唱游电台」「跟唱小剧场」。童谣点唱机收录原有的 47 首，保留睡前与蹦跳筛选及歌曲 ID。唱游电台与跟唱小剧场分别收录 Super Simple Songs 音频和视频，各 739 部作品，含 431 首单曲和 308 部合集。同一部作品共用收藏、封面和逐句歌词。「看视频」和「听音频」沿用当前作品和进度。分享的歌曲等待接收方点播。

从播放器内的搜索入口可按歌名搜索整个曲库。SSS 的音频和视频合并为一个搜索结果，点相应入口播放。点爱心将作品加入「我的最爱」，再点一次即可移除。最爱歌单可以连续播放不同专辑的歌，收藏发生变化时，播放队列随之更新。

微信小程序先显示随包曲库，再从已登记的 `pocket.bornforthis.cn` 并行读取 `/api/nursery/songs-audio.json`、`/api/nursery/songs-video.json`。网站服务从 59 号目录站读取这两份公开 JSON，缓存五分钟。生产站已提供这两份目录。客户端在同域请求失败时会重试两份上游清单。微信启用域名校验时，直接请求上游须有对应的合法域名配置。两份目录校验通过后一起替换本地缓存，失败时继续显示已有曲库。「专辑」右侧的刷新按钮可手动重试。有相同 `work_id` 的作品使用同一收藏与时间轴，媒体按原始 `playback_url` 播放。[上游音频目录](https://59.media.bornforthis.cn/songs-audio.json) · [上游视频目录](https://59.media.bornforthis.cn/songs-video.json)

原专辑歌词随播放器分包，SSS 按作品从四个歌词分包加载。英文歌可切换「仅中文」「仅英文」「中英文」，并在本机记住显示偏好。播放器按所选语言显示一行或两行歌词。点歌词可展开全屏、选择语言及跳到某一句，收起后继续原位置播放。有词的段落随播放进度高亮，来源仅有部分时间轴的作品会在歌词区标明。更新歌词数据的入口在 `scripts/prepare-nursery-lyrics.py`。SSS 的系统播放封面由网页构建复制到 `/assets/sss-covers/`，小程序内直接使用随包图片。新封面的逐张提示词、图片路径及校验值见[封面清单](../design/nursery-covers/sss-manifest.json)。

音频优先使用微信后台音频管理器。部分 HLS 音轨在该管理器中会报错，播放器会保留进度，自动交给页面内的原生媒体组件，并提示「当前微信仅支持前台播放」。音视频互切时，正在播放的作品续播，暂停的作品停在原处。

直链定位先交给当前微信播放器。若原生播放时钟无法到达用户选择的位置，配有 HLS 的 WebM 可切到同一作品的 HLS 音轨；其余直链可通过同域 `/api/nursery/media/<work_id>/<kind>.<format>` 重试。网页服务按内置清单读取原媒体，支持 HTTP 单段字节范围，拖动后的音视频仍使用同一作品。正式域名已启用该端点。若服务暂不可达，播放器提示并可从原链接开头继续。正常暂停和继续沿用当前播放源。

### 0.1.19 发布核查

- 原专辑 47 首共 1,339 条歌词，739 部 SSS 共 163,620 组双语时间条。两部木偶版《Uh-Huh!》的应答和间奏已对照两版录音与原片核实；《Ten in the Bed (with six!)》和《Walking, Walking | Teaching Action Verbs》各有 32 条，部分课堂叠声未能逐字对时，播放器保留局部覆盖提示。
- 逐词核对《Toodly Doodly Doo》三个演唱版本，用录音比对将校正结果同步到 36 部合集里的 42 个相同片段。微信开发者工具实测五个曾显示错译的位置，各显示一条高亮和对应的中英文。全部时间条经过结构、语言字段与时间边界检查，五个歌词包独立重建两次，SHA-256 一致。
- 将两份在线目录逐项与内置作品 ID 和媒体地址核对，1,478 条链接均通过实际 GET。731 份 HLS 列表可解析，覆盖 51 个域名的 54 个中段分片通过读取检查；747 条直链通过文件头校验。这些直链对本次 Range 请求均返回 HTTP 200，逐首真机拖动仍待验证。
- 原有 47 个 MP3 共 233,538,323 字节，逐文件与固定来源清单核对长度及 SHA-256，全部一致。
- 88 张内置 JPEG 均与生成用原图记录匹配，网页构建与小程序成品逐字节一致。原有 47 首各有独立封面，739 部 SSS 作品按题材共用 57 张插画，三个专辑各有一张专辑封面。
- 微信开发者工具在 320 和 375 像素宽度下验证了播放器和专辑的位置、操作热区与双语歌词。搜索覆盖 786 部不同作品，实测跨专辑收藏、连续播放，以及拖动后在音频和视频之间按原进度续播。

### 0.1.19 提交记录

- 微信上传版本通过 702 项测试。网站加入边缘缓存后，全仓 704 项测试和 151 项发布检查通过。上传包取自[版本源码 83e5fce](https://github.com/Brclio/Brclio-Miniapp/commit/83e5fced526525eff8d5631b305975410dda247e)，小程序文件和工程配置共 531 项，SHA-256 在上传前后逐一相同。
- 微信官方 CLI 预览、开发版上传均成功，两个回执的所有分包大小一致。总包 18,539,299 字节，主包 1,665,643 字节，育儿分包 1,803,983 字节。开发版上传回执保存在本机 `artifacts/wechat-upload-0.1.19.json`。本次未在微信公众平台提交审核或向用户发布正式版，iOS 和 Android 真机后台、锁屏与来电中断仍待实测。
- Cloudflare Pages 生产部署 `78d74464` 使用[网站源码 f083aa7](https://github.com/Brclio/Brclio-Miniapp/commit/f083aa7a36154f8e7b248cd415d79e9cd8285cee)。MP4 源站忽略区间请求时，服务将完整文件缓存到 Cloudflare 边缘节点，再按所需区间返回，缓存有效期为一天。正式域名的两份曲库各 739 条，与上游目录全文一致；88 张封面的 SHA-256 与随包图片全部一致。正式域名的 WebM、MP4 端点已对真实媒体验证 HTTP 206、字节内容、HEAD 长度及越界 416。门户与三个原有网页项目均返回 200。[生产健康检查](https://pocket.bornforthis.cn/api/health) · [固定部署](https://78d74464.brclio-miniapp-wechat.pages.dev)

- 在开启域名校验的微信开发者工具中清除缓存后，实测《See You Later, Alligator》从音频切换到视频。优化前一次出画耗时 77.7 秒，最终生产版本一次耗时 30.2 秒，从原进度约第 31 秒续播，拖回第 12 秒后播放进度继续推进。首次缓冲耗时随网络和边缘缓存状态变化。

## 0.1.18 入口文字（2026-11-09）

育儿页的播放器按钮显示单个半角 `*`，点击打开 `/nursery/pages/music-box/index`。微信开发版 0.1.18 已上传。上传报告为 `artifacts/wechat-upload-0.1.18.json`。

## 0.1.17 页面地址发布记录（2026-11-09）

- 新路径为 `/nursery/pages/music-box/index`。微信开发者工具模拟器使用分享场景 1007 从新路径打开《小星星》，并分别从两条历史路径打开《小白兔白又白》和《小星星》。三次页面读回均为新路径，歌曲与场景匹配，均保持等待用户点击播放。
- 播放器 WXML、WXSS 和页面配置与旧版逐字节一致。新分享卡片沿用原有文案、歌曲 ID 与封面；卡片内容通过代码回归验证。全量 651 项测试及 135 项发布检查通过，47 首音频的远程可用性检查全部通过。
- 源码提交 [f6ac961](https://github.com/Brclio/Brclio-Miniapp/commit/f6ac9613d9ad58f286e775ed569132facb1ca6cd) 已推送 `main`。微信官方预览、开发版上传成功，上传回执主包 1,486,086 字节、育儿分包 598,089 字节、总包 11,004,034 字节。上传前后 479 个原生文件 SHA-256 一致。
- 该路径属于原生小程序，网页维持已下线博客的 0.1.16。微信公众平台版本管理页面受浏览器访问策略限制，尚未取得 0.1.17 的提审、审核通过或正式发布回执。
- 本地证据为 `artifacts/nursery-route/0.1.17/` 中的 `native-simulator.json`、`tests.log`、`check.log`、`preview.json` 和 `upload.json`。

## 数据来源与远程资源

- 来源仓库：[Brclio/Erge-Duoduo](https://github.com/Brclio/Erge-Duoduo)。
- 固定来源提交：[`7de01bfb01e4893bff1299701861bf124f20957c`](https://github.com/Brclio/Erge-Duoduo/commit/7de01bfb01e4893bff1299701861bf124f20957c)。
- 原始元数据：该提交的 `歌曲清单.csv`，blob SHA 为 `195a7be165fc503dce6d1dee24a7f11875175aac`。
- 音频地址：`https://erge-duoduo.bornforthis.cn/` 加逐文件 `encodeURIComponent` 编码后的原始文件名。
- 静态目录在 `miniprogram/data/nursery-songs.js`，保留来源歌曲 ID、顺序、原名、歌手、精确时长、文件字节数、SHA256 与 Git blob SHA。小程序包不包含 MP3，也不在启动时请求远程目录。
- 来源共 50 条记录，只有 47 个已下载文件。“我是挖掘机”“健康歌”“小兔子乖乖”标记为待补充，未加入可播放列表。
- `sleep` 包含“小星星”“虫儿飞（哄睡版）”“小宝贝快快睡”“摇篮曲（哄睡版）”；其余为 `active`。场景是本栏目编辑分类，不是上游元数据。

站点根路径当前返回 404；这不影响原文件名对应的 MP3 直链。不要将根路径 HTML 或 M3U8 当作音乐目录。

## 原生播放与页面生命周期

0.1.17 的播放器页面为 `/nursery/pages/music-box/index`。首页和新发出的分享卡片直接打开该页面。旧地址 `/nursery/pages/player/index` 和 `/pages/parenting/index` 转接同一页面，保留合法的 `scene` 和 `song` 参数。播放器和 47 张封面仍在 `nursery` 分包内。

`miniprogram/lib/nursery-audio.js` 优先使用 `wx.getBackgroundAudioManager()`，原生管理器不可用时降级到 `wx.createInnerAudioContext()`。页面通过 `getNurseryAudio()` 取得应用内单例，通过 `subscribe()` 订阅；离页只取消订阅，避免停止背景播放。`inner` 降级不具备背景播放保证。

官方要求在赋 `src` 之前设置必填的 `title`；设置新的 `src` 会自动开始播放。因此恢复最近曲目、打开分享歌曲以及普通 `select()` 都只更新选择状态，不创建管理器、不赋 `src`。用户主动点击播放才加载远程音频。状态由原生 Play、Pause、Waiting、Ended、Stop、Error、TimeUpdate 等事件更新。

播放服务支持指定队列、上一首/下一首、顺序/随机/单曲循环、进度跳转与睡眠定时。手动下一首可以离开单曲循环，随机上一首返回本次播放历史；自然播放结束才执行单曲重复。顺序队列播放至末尾后回到第一首。

歌曲收藏独立存于 `brclio.nursery-favorites.v1`，内容为 `{favorites: [歌曲 ID]}`。访客收藏先保存在本机，首个登录账号接续一次；登录后使用现有 `/api/account/sync` 保存至指定私有 Data 仓库，操作后自动同步，断网后保留待同步增删操作。多设备合并按实际点击的歌曲收藏或取消意图处理，避免旧歌单快照恢复已取消的收藏。已有本机收藏在升级时迁移，已领取访客数据的账号仅由原账号接续。

最近歌曲、进度和模式仍存于本机 `brclio.nursery-music.v1`，按账号隔离，不上传云端；恢复后不自动播放。切换账号暂停旧账号播放，读取新账号本机状态；同一账号的云端收藏更新不会跳动歌曲、进度或播放模式。播放器进入前台时拉取收藏，离页仍可继续播放并提交待同步操作。存储失败不会中断播放，`storageNotice` 会提示进度/收藏可能无法跨次保留。

## 小程序后台与域名验收

1. `app.json` 需要 `requiredBackgroundModes: ["audio"]`。官方说明开发版、体验版可直接生效，正式版还需审核；本地声明不能证明审核通过。
2. 资源使用 HTTPS。原儿歌直接播放远程 MP3。SSS 目录通过 `wx.request` 刷新，目录域名需加入 request 合法域名。两类媒体均由微信原生媒体组件按需加载。
3. 当前核对的 BackgroundAudioManager API 页面没有明确说明 `src` 与服务器合法域名校验的对应关系，不能以桌面 HTTP 成功推导真机免配置。上线前在公众平台核对 `erge-duoduo.bornforthis.cn` 的域名配置，并关闭开发工具/手机的“跳过域名校验”后验收。网络文档对服务器域名另有 HTTPS、证书与 ICP 备案要求；本次未改动公众平台后台配置。
4. 官方明确：切到后台时已开始的音频可继续，但后台不能通过 API 操纵音频播放状态。因此后台自动换曲、锁屏操作、定时暂停的可用性不能由单元测试保证。定时器使用绝对截止时间，前台定时回调、原生进度事件和回前台事件都会检查是否到期；微信冻结 JavaScript 或限制后台 API 时，仍可能延迟到再次允许执行时才暂停。需要严格准点停止时应保持小程序前台。

官方参考：

- [wx.getBackgroundAudioManager](https://developers.weixin.qq.com/miniprogram/dev/api/media/background-audio/wx.getBackgroundAudioManager.html)
- [BackgroundAudioManager 属性与事件](https://developers.weixin.qq.com/miniprogram/dev/api/media/background-audio/BackgroundAudioManager.html)
- [app.json / requiredBackgroundModes](https://developers.weixin.qq.com/miniprogram/dev/reference/configuration/app.html#requiredBackgroundModes)
- [网络与服务器域名](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html)

## 验证记录与复跑

2026-10-23 14:13:43（Asia/Shanghai），47/47 个实际音频 URL 全部通过：

- HEAD 返回 200，`Content-Type: audio/mpeg`，`Content-Length` 与固定来源 CSV 的字节数一致。
- `Accept-Ranges: bytes`。
- `Range: bytes=0-15` 返回 206，`Content-Range` 为实际字节数，前 16 字节有 MP3/ID3 签名。
- 完整 GET 逐首流式计算 SHA256 与实际字节数，均与固定来源清单一致；没有保存或修改音频。

完整核验报告为本地 `artifacts/nursery-covers/audio-full-sha256.json`。默认网络检查仅请求响应头与前 16 字节；显式 `--full` 才检查全部音频字节。

```sh
node --test tests/nursery-audio.test.js tests/nursery-account-sync.test.js
node scripts/check-nursery-music.js
node scripts/check-nursery-music.js --full
```

自动化测试覆盖来源目录、恢复/分享不自动播放、原生状态/错误/重试、队列与随机历史、seek、绝对时钟定时、取消订阅后播放、存储失败、音频降级和释放。网络脚本是独立可选检查，不放入离线测试。

仍需使用实际 AppID 在 iOS 与 Android 保持域名校验开启时验证：播放/暂停、后台持续播放、自然跨曲、系统上一首/下一首、锁屏、耳机控制、网络断开/恢复、来电中断与恢复、后台定时到期、恢复最近进度、正式版背景音频审核状态。

## 独立歌曲封面

47 首歌曲各使用一次内置 `image_gen` 生成独立插画，没有使用 CLI/API 回退或网格切图。完整提示词、生成输出标识、原图和成品 SHA256 见 [封面清单](../design/nursery-covers/manifest.json)。原始 PNG 在本机 `artifacts/nursery-covers/originals/` 归档，不进入 Git 或小程序包。

成品为 `miniprogram/nursery/assets/covers/<ID>.jpg`，256×256 渐进式 JPEG，整套 570,808 字节，单张 6,718–17,167 字节。播放器、列表与底部小播放器读取分包图片；图片失败时显示占位，不影响音频。系统播放器按歌曲使用 `https://pocket.bornforthis.cn/assets/nursery-covers/<ID>.jpg`，网页构建复制完全相同的字节。选择歌曲和打开分享不会自动播放或请求远程音频。

可运行 `node scripts/check-nursery-covers.js` 核对 47 个唯一图片、歌曲映射、尺寸、预算、生成提示词和网页字节。构建直接使用已提交 JPEG，不依赖生成服务；保留本地原始归档时可用 `python3 scripts/prepare-nursery-covers.py` 重压。

## 本轮工程与界面验收

2026-10-23 本地执行 `npm run build`、`npm test`、`npm run check:release`，均通过；全仓 **455/455** 项测试、101 项发布检查通过。静态主包约 1492.2 KiB，育儿分包 584.6 KiB。官方微信 CLI `preview` 编译成功：主包 1,328,783 字节，育儿分包 597,328 字节，总计 8,239,388 字节。

在微信开发者工具 Stable 2.02.2608080、基础库 3.17.4 中实际进入育儿栏目和原生播放器，验证小白兔白又白、小星星成功播放并推进进度，暂停、睡前 4 首筛选、本机收藏与 15 分钟定时设置反馈正常；检查 390×844 和 320×568 模拟机布局。修正原生 button 默认宽度、320 宽主播放按钮比例及 WXSS 组件不支持的选择器。页面测试另覆盖长列表、搜索、过滤队列、分享不自动播放、拖动进度与切歌竞态。模拟器成功不替代手机端验收。

本次 GitHub、远程封面部署、微信上传与审核发布的实际状态统一记录于 [NURSERY_RELEASE.md](NURSERY_RELEASE.md)，不以本地构建或预览代替上线证明。
