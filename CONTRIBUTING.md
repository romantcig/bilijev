如果您向 BiliJev 贡献代码，代表您同意您的贡献也以 GPL-3.0 协议开源。

# 构建项目

BiliJev 基于 [BilibiliSponsorBlock](https://github.com/BilibiliSponsorBlock/plugin) 与 [SponsorBlock](https://github.com/ajayyy/SponsorBlock) 改写，保留其播放器交互与跳过引擎，识别部分改为本地调用 Jev。

## 环境和准备

1. 安装 Node.js 22 或以上版本。
2. 了解 Git、Node.js、npm 和命令行工具的基本使用方法。

## 构建

1. 下载源代码。

    ```bash
    git clone https://github.com/romantcig/bilijev.git
    cd bilijev
    ```

2. 复制 `config.json.example` 为 `config.json`：

    ```bash
    cp config.json.example config.json
    ```

3. 安装依赖：

    ```bash
    npm ci
    ```

4. 构建扩展产物（输出到 `dist/`）：

    ```bash
    # Chrome / Chromium
    npm run build

    # Microsoft Edge
    npm run build:edge
    ```

5. 在 Chrome 的 `chrome://extensions/` 或 Edge 的 `edge://extensions/` 开启开发者模式，选择“加载已解压的扩展程序”，选中 `dist/` 文件夹。

   扩展首次使用需要在设置页的 Jev 标签页填写自己的 TypeSafe API 密钥。

## 开发与检查

```bash
# 代码规范检查
npm run lint

# 开发模式（自动构建并启动带扩展的浏览器）
npm run dev
```

## 提交贡献

- 改动前先确认要改变的行为与涉及范围，避免顺手加入需求之外的防御分支或开关。
- 提交前运行 `npm run lint` 并确认构建通过。
- 涉及界面或交互的改动，在 Pull Request 描述里说明用户能感知到的变化。
