// Worker で Node 前提のモジュールを読み込む前の下準備。worker.js の最初に import する
// @astrojs/markdown-remark が同梱する Prism は Worker 内で message ハンドラを登録してしまうので無効化する
globalThis.Prism = { disableWorkerMessageHandler: true };
// @astrojs/markdown-remark はモジュールの読み込み時に process.env を読む（vite build では置換されるが dev では置換されない）
globalThis.process ??= { env: {} };
