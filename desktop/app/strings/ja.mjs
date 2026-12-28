// The desktop app's own texts in ja (see ../strings.mjs). Every key of en.mjs, the same {{placeholders}} and <tags>.
export default {
  open: '開く',
  openInBrowser: 'ブラウザーで開く',
  retryNow: '今すぐ再試行',
  startAtLogin: 'ログイン時に起動',
  quit: '終了',
  unsavedQuit: '保存していない文章があります。それでも終了しますか？',
  unsavedQuitDetail:
    '終了するとボードが止まります。キャンセルするとアプリとボードは動いたままで、文章はウィンドウに残ります。',
  cancel: 'キャンセル',
  openSettings: '設定ファイルを開く',
  openLogs: 'ログフォルダーを開く',
  chooseFolder: 'フォルダーを選択',
  openHome: 'アプリのフォルダーを開く',
  startAtLoginFailed: 'ログイン時の起動設定を変更できませんでした。',
  cannotStart: 'ボードを起動できません。',
  settingsInvalid: 'ボードの設定が正しくありません。',
  homeUnusable:
    'アプリのフォルダー {{home}} を使用できません: {{error}}\n\nAGENT_BOARD_HOME に書き込み可能なフォルダーを設定するか、削除して既定のフォルダーを使ってください。',
  homeLine: '{{error}}\n\nアプリのフォルダー: {{home}}',
  dataFolderUnusable:
    'データフォルダー {{dir}} を使用できません: {{error}}\n\n{{file}} または環境変数で別の DATA_DIR を設定してから、アプリを再起動してください。',
  logsLine: '{{detail}}\n\nログ: {{logs}}',
  stopped: 'ボードが停止しました。',
  restartedTimes_other: ' {{count}}回再起動されました。',
  noOutput: '(出力なし)',
  exitedSignal: '{{time}}に {{signal}} で強制終了されました。',
  exitedCode: '{{time}}に終了コード {{code}} で終了しました。',
  tooOld:
    'この Linux は CrossBoard には古すぎます。ボードには glibc {{needed}} 以降が必要ですが、このシステムの glibc は {{system}} なので、ここでは起動できません。glibc {{needed}} 以降を備えた新しい Linux のリリースに CrossBoard をインストールしてください。',
  exited: '{{time}}に終了しました。',
  reasonCode: '終了コード {{code}}',
  reasonSignal: 'シグナル {{signal}}',
  reasonNone: '終了コードなし',
  tipRestarting: '{{name}}: ボードを再起動中({{reason}})',
  tipRestarted: '{{name}}: {{url}}({{reason}}のため{{time}}に再起動)',
  notifyRestarted: 'ボードが再起動しました({{reason}})。',
  didNotStart: 'ボードが起動しませんでした。',
  didNotAnswer: '1分以内に {{url}} で応答がありませんでした。',
  unreachableHeading: '<code>{{address}}</code> のボードに接続できません。',
  unreachableBody:
    'ボードは別のマシンで動いています。このマシンがオンラインで、そちらでボードが動いているか確認してください。アプリは自動で再試行します。{{retry}}で今すぐ再試行できます。',
  updateAvailable: '{{name}} {{version}} が利用できます',
  updateNotifyLocal: '開いて変更点を確認し、「設定」の「アップデート」からインストールしてください。',
  updateNotifyDownload:
    'このコピーはアップデートを自分でインストールできません。リリースページから新しいバージョンをダウンロードしてください。',
  updateNotifyRemote:
    'リリースページを開いて変更点を確認してください。このアプリが表示しているボードは、それが動いている場所で更新します。',
}
