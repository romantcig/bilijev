<div align="center">
  <a href="https://github.com/romantcig/bilijev">
    <img src="public/icons/LogoSponsorBlocker.svg" width="140" height="140" alt="BiliJev Logo" />
  </a>

  <h1>BiliJev</h1>

  <p>
    <strong>B 站商业赞助 AI 识别与跳过扩展</strong><br />
    基于 TypeSafe Jev 识别恰饭片段，复用空降助手的进度条着色与跳过引擎。
  </p>

  <p>
    <a href="LICENSE">
      <img src="https://img.shields.io/github/license/romantcig/bilijev?style=flat-square" alt="LICENSE" />
    </a>
  </p>
</div>

> [!IMPORTANT]
> **使用门槛与适用范围（国内 IP 不可用）**
>
> 本项目为个人自用兼实验性开源仓库，**没有开箱即用服务**：
> 1. **网络环境限制**：识别接口由 TypeSafe AI 提供，**国内 IP 访问会直接返回 HTTP `451`**，需自行具备可用的非国内 IP 网络环境。
> 2. **需自备 API 密钥（BYOK）**：扩展不内置公共额度或中转服务，使用前需在扩展设置页手动填入你自己的 TypeSafe API 密钥。

## 这是什么

**BiliJev** 基于 [BilibiliSponsorBlock](https://github.com/BilibiliSponsorBlock/plugin) 改写，使用 **TypeSafe Jev** 结构化决策模型进行商业赞助识别：

- **字幕优先主链路**：旁路复用网页播放器的字幕列表（优先中文轨道），按 6 分钟分块结合线索弹幕进行粗判、扩边与逐句细判，流式生成可跳过片段。
- **全片推广判定**：在高频商单弹幕共识或高密度命中时触发全片推广检测，命中后在视频标题旁展示全片推广徽章。
- **纯弹幕兜底链路**：视频无可用字幕时，解码 B 站分段弹幕（`/x/v2/dm/web/seg.so`）识别广告区间与评论区跳转路标，生成分级片段（带路标锚定自动跳过，无路标仅进度条标注不强跳）。
- **页面隔离与白名单**：仅在 UP 主投稿视频与合集页触发（跳过番剧、嵌入式等页面），并遵循 UP 主白名单规则。
- **本地缓存与现场导出**：识别结果与日志保存在扩展 IndexedDB（`bili-jev`）中，支持 7 天缓存、手动重检、精简摘要 JSON 与完整现场 `.zip` 导出。

## 本地构建与使用

> 环境要求：Node.js `>= 22`

1. 克隆仓库并安装依赖：

```bash
git clone https://github.com/romantcig/bilijev.git
cd bilijev
npm install
```

2. 构建浏览器扩展产物（输出至 `dist/` 目录）：

```bash
# Chrome / Chromium
npm run build

# Microsoft Edge
npm run build:edge

# Firefox
npm run build:firefox
```

3. 在浏览器中加载扩展：
   - 打开 `chrome://extensions/` 或 `edge://extensions/`，开启 **开发者模式**。
   - 点击 **加载已解压的扩展程序**，选择项目根目录下的 `dist/` 文件夹。
   - Firefox 打开 `about:debugging#/runtime/this-firefox`，点击 **临时载入附加组件**，选择 `dist/manifest.json`。
4. 配置密钥：
   - 打开扩展设置页的 **Jev** 标签页，填入你的 TypeSafe API Key。

## 开发与检查

```bash
# 代码规范检查
npm run lint
```

## 问题反馈

如在使用或复现过程中遇到问题，欢迎提交 [GitHub Issues](https://github.com/romantcig/bilijev/issues)。

## 致谢与开源协议

- 感谢 [ajayyy](https://github.com/ajayyy) 创造并开源了 [SponsorBlock](https://github.com/ajayyy/SponsorBlock)。
- 感谢 [BilibiliSponsorBlock](https://github.com/BilibiliSponsorBlock/plugin) 为 B 站交互与播放器集成打下的开源基础。
- 感谢 [PiliPlus](https://github.com/bggRGjQaUbCoE/PiliPlus) 提供的接口字段参考与全片推广徽章的设计思路。
- 本项目遵循 [GNU GPL v3](LICENSE) 开源协议。
