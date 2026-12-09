// @astrojs/markdown-remark が同梱する Prism は Worker 内で message ハンドラを登録してしまうため、読み込み前に無効化する
globalThis.Prism = { disableWorkerMessageHandler: true };
